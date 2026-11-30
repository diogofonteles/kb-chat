"""KBC-142: a source that comes in, changes or goes away updates the map, touching only its nodes.

In order, for the sources given:
1. a deleted source leaves the tree and every dossier, by code (BR-4);
2. a new or changed source is cut into sections (a changed one first loses its old sections);
3. its sections are placed in the tree, new nodes going to the owner's review;
4. only the nodes whose sections changed get their dossier compiled again (BR-2), with the
   pages around them (the parent lists its children); every other dossier stays byte for byte;
5. entity pages, `affects.json`, `index.md`, `status.json`, the check and an entry in `log.md`.

A track is a source like a text (BR-5): the same steps, cut at its time anchors.

When a step cannot finish for a source (the model is down, the budget ran out, another run
holds the map), the source is left out of the tree and the dossiers and marked pending in
`status.json`. The map then says nothing about it rather than something old, the check still
passes, and the next update tries it again.

Nothing waits for a person, and nothing is paid for ever:
- the transcriber's job maps its own sources with the job's budget, then a catch-up maps at most
  `CATCH_UP_MAX_DOCS` other sources (those left pending first, then whatever the map is behind
  on) within `CATCH_UP_MAX_SECONDS` and a ceiling of its own (`run_catch_up`); what is left
  waits for the next job;
- a collection with no tree is built by the update only when it has at most
  `BOOTSTRAP_MAX_SOURCES` sources (a collection just made on the screen); a larger one waits
  for the backfill, its sources pending with why, and so do all while a backfill builds it;
- what a run paid is kept: sections per source, the tree saved after every placement batch,
  every dossier compiled before a stop; the next run goes on from there;
- one source that fails (its sections, its placement, its node's dossier) is pending with why;
  after `MAX_ATTEMPTS` failures on the same content it is no longer retried by itself.
"""

import hashlib
import json
import time
from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .check import Problem, run_check
from .dossier import DossierIncomplete, DossierReport, compile_dossiers
from .entities import MIN_MENTIONS, compile_entities, write_affects
from .extract import STATUS_OK, extract_safely
from .index_md import write_index
from .layout import MapLayout, ReviewQueue, read_json, write_json
from .providers import BudgetExceeded, Ledger, UsageLimit
from .retract import doc_of, retract
from .sectionsdb import load_document_sections, load_sections
from .status import MAX_ATTEMPTS, MapStatus
from .textutil import slugify
from .titles import page_titles
from .tree import Tree, TreeBuilder
from .vault import EXCLUDED_SEGMENT, Topic, VaultError

REASON_BUILDING = "o mapa ainda está sendo construído (backfill): entra quando ele terminar"
REASON_AWAITS_BACKFILL = "o acervo espera o mapeamento completo (backfill)"
# A job's catch-up: at most this many other sources, for at most this long (KBC-142).
CATCH_UP_MAX_DOCS = 20
CATCH_UP_MAX_SECONDS = 10 * 60
# Its own ceiling, never taken from the job's (an inclusion's) budget, and a ceiling of calls
# for a model that reports no cost.
CATCH_UP_MAX_USD = 0.05
CATCH_UP_MAX_CALLS = 100
# A collection with no tree is built by an update only up to this size; a larger one is the
# backfill's (KBC-143).
BOOTSTRAP_MAX_SOURCES = CATCH_UP_MAX_DOCS
REASON_GAVE_UP = "falhou {n} vezes com este conteúdo: espera uma nova versão ou --doc"


@dataclass
class UpdateReport:
    mapped: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)
    pending: dict[str, str] = field(default_factory=dict)
    nodes: list[str] = field(default_factory=list)
    aspects: dict[str, dict[str, list[str]]] = field(default_factory=dict)
    problems: list[Problem] = field(default_factory=list)
    skipped: str = ""
    stopped: BudgetExceeded | UsageLimit | None = None
    # Sources this run marked pending, or whose reason changed (what the log says).
    newly_pending: dict[str, str] = field(default_factory=dict)
    # Any file of the map written (tree, status, dossiers, pages, index, queue): what the sync
    # must take, progress or not (QA R-1).
    wrote: bool = False

    @property
    def progress(self) -> bool:
        return bool(self.mapped or self.removed or self.nodes)

    def as_json(self, ledger: Ledger) -> dict[str, Any]:
        return {
            "mapped": self.mapped,
            "unchanged": self.unchanged,
            "removed": self.removed,
            "pending": self.pending,
            "nodes": self.nodes,
            "aspects": self.aspects,
            "problems": [str(p) for p in self.problems],
            "skipped": self.skipped or None,
            "newly_pending": self.newly_pending,
            # Real progress: a source mapped or removed, a dossier written differently. What an
            # idle round judges by (QA U-1), never the mere presence of keys.
            "progress": self.progress,
            "wrote": self.wrote,
            "spent_usd": round(ledger.spent_usd, 6),
            "calls": ledger.calls,
        }


def target_id(topic: Topic, given: str) -> str:
    """A source to update, by topic-relative id or path; a deleted one need not exist."""
    candidate = Path(given)
    if candidate.is_absolute():
        resolved = candidate.resolve()
    else:
        bases = (topic.dir, topic.vault, Path.cwd())
        found = next((b / candidate for b in bases if (b / candidate).exists()), None)
        resolved = (found or topic.dir / candidate).resolve()
    if not resolved.is_relative_to(topic.dir.resolve()):
        raise VaultError(f"{given} is not under the topic {topic.slug}")
    doc_id = resolved.relative_to(topic.dir.resolve()).as_posix()
    parts = Path(doc_id).parts
    if not doc_id.endswith(".md") or parts[0] != "raw" or EXCLUDED_SEGMENT in parts:
        raise VaultError(f"{given} is not a source under {topic.slug}/raw/")
    return doc_id


def _known_docs(layout: MapLayout, tree: Tree) -> set[str]:
    return set(layout.section_docs()) | {doc_of(k) for k in tree.assignments}


def _changed_docs(topic: Topic, layout: MapLayout, tree: Tree) -> set[str]:
    """Every source the map is behind on: new, changed (hash), unplaced or deleted."""
    documents = set(topic.documents())
    changed = _known_docs(layout, tree) - documents
    placed = {doc_of(key) for key in tree.assignments}
    for doc in documents:
        data = load_document_sections(layout, doc)
        if not data:
            changed.add(doc)
            continue
        try:
            current = topic.read(doc).body_sha256
        except OSError:
            continue  # gone since it was listed
        ok = any(s.get("status") == STATUS_OK for s in data.get("sections", []))
        if data.get("body_sha256") != current or (ok and doc not in placed):
            changed.add(doc)
    return changed


def _body_sha(topic: Topic, doc: str) -> str | None:
    try:
        return topic.read(doc).body_sha256
    except OSError:
        return None


def _aspect_names(layout: MapLayout, node_ids: Collection[str]) -> dict[str, list[str]]:
    names = {}
    for node_id in node_ids:
        dossier = read_json(layout.dossier_file(node_id)) or {}
        names[node_id] = [a.get("name", "") for a in dossier.get("aspects", [])]
    return names


@dataclass(frozen=True)
class _Snapshot:
    confirmed: dict[str, list[str]]
    parents: dict[str, str | None]


def _snapshot(tree: Tree) -> _Snapshot:
    return _Snapshot(
        {node_id: tree.confirmed(node_id) for node_id in tree.nodes},
        {node_id: node.parent for node_id, node in tree.nodes.items()},
    )


class Updater:
    def __init__(
        self,
        topic: Topic,
        ledger: Ledger,
        min_mentions: int = MIN_MENTIONS,
        *,
        deadline: float | None = None,
    ) -> None:
        self.topic = topic
        self.layout = MapLayout(topic)
        self.ledger = ledger
        self.queue = ReviewQueue(self.layout)
        self.status = MapStatus.load(self.layout)
        self.min_mentions = min_mentions
        self.report = UpdateReport()
        self.touched: set[str] = set()
        # time.monotonic() after which no other source is started (the catch-up's limit).
        self.deadline = deadline
        self.prune_only = False
        self.targets: list[str] = []
        # What the status said before this run: a reason is "new" only against it.
        self._start_reasons = {d: e.get("reason") for d, e in self.status.pending.items()}
        # Each node's dossier as it was: a node counts as touched only if it is written anew.
        self._dossiers_before = self._dossier_bytes()
        # The sections placed in the tree before this run: never this run's fault.
        self._placed_before: set[str] = set()
        # Nodes whose own sections failed before (KBC-197), as the queue says at the start.
        self._node_failures = {
            str(item.get("node")): item
            for item in self.queue.items("dossier")
            if item.get("attempts")
        }
        self._files_before = map_files(topic)

    # ---- the run ---------------------------------------------------------------------------

    def run(
        self,
        docs: Collection[str] | None,
        prune_only: bool = False,
        catch_up: bool = False,
        exclude: Collection[str] = (),
    ) -> UpdateReport:
        """`docs`: these sources only. None: what waits and what the map is behind on (all of
        it, or, with `catch_up`, at most `CATCH_UP_MAX_DOCS` of it, `exclude` left out)."""
        self.prune_only = prune_only
        if prune_only and not self.layout.has_map():
            self.report.skipped = "this topic has no map yet"
            return self.report
        tree = Tree.load(self.layout)
        documents = set(self.topic.documents())
        if catch_up and not tree.nodes and self._backfill_reason(documents):
            # The catch-up never builds a whole map, nor marks a whole collection pending:
            # the job's own sources say why they wait.
            self.report.skipped = "the collection waits for the backfill"
            return self.report
        targets = self._targets(tree, documents, docs, catch_up, exclude)
        self.targets = targets
        removed = [d for d in targets if d not in documents]
        present = [d for d in targets if d in documents]
        reason = None if tree.nodes or prune_only else self._backfill_reason(documents)
        if reason is not None:
            # No model call: the backfill maps them. A source it already cut is not marked.
            waiting = present
            if reason == REASON_AWAITS_BACKFILL:
                # Every source not mapped yet waits for it, said once (ADR 0039 §12).
                waiting = sorted(documents)
            for doc in waiting:
                if _is_cut(self.topic, self.layout, doc):
                    continue
                if (self.status.pending.get(doc) or {}).get("reason") == reason:
                    continue  # already said: the file is not written again
                self._mark(doc, reason)
            self.status.save(self.topic)
            self.report.wrote = map_files(self.topic) != self._files_before
            self.report.pending = self._pending_of(targets)
            self.report.skipped = f"the map has no tree yet ({reason})"
            return self.report
        before = _snapshot(tree)
        self._placed_before = {k for keys in before.confirmed.values() for k in keys}
        aspects_before = _aspect_names(self.layout, tree.nodes)
        self._remove(tree, removed)
        to_place = self._extract(tree, present)
        if self.report.stopped is not None:
            for doc in to_place:
                self._mark(doc, f"parou antes de mapear: {self.report.stopped}")
            tree.save(self.layout)
        elif to_place:
            self._place(to_place)
        self._compile(before, catch_up or docs is None)
        self._finish(aspects_before)
        return self.report

    # ---- steps -----------------------------------------------------------------------------

    def _backfill_reason(self, documents: set[str]) -> str | None:
        """Why a collection with no tree waits instead of being built by this update."""
        if self.layout.backfill_file.exists():
            return REASON_BUILDING
        if len(documents) > BOOTSTRAP_MAX_SOURCES:
            return REASON_AWAITS_BACKFILL
        return None

    def _targets(
        self,
        tree: Tree,
        documents: set[str],
        docs: Collection[str] | None,
        catch_up: bool,
        exclude: Collection[str],
    ) -> list[str]:
        if self.prune_only:
            known = set(docs or ()) | _known_docs(self.layout, tree)
            if docs is None:
                known |= _changed_docs(self.topic, self.layout, tree)
            return [d for d in sorted(known) if d not in documents]
        if docs is not None:
            return list(dict.fromkeys(docs))
        waiting = [d for d in self.status.pending if not self._gave_up(d)]
        behind = _changed_docs(self.topic, self.layout, tree) - set(waiting)
        behind = {d for d in behind if not self._gave_up(d)}
        left_out = set(exclude)

        def last_try(doc: str) -> tuple[str, str]:
            # Never tried first, then the oldest try: a head that keeps failing never holds
            # the rest back (round robin), and a source no run recorded is reached.
            return (str((self.status.pending.get(doc) or {}).get("tried") or ""), doc)

        ordered = sorted([*waiting, *behind], key=last_try)
        targets = [d for d in ordered if d not in left_out]
        return targets[:CATCH_UP_MAX_DOCS] if catch_up else targets

    def _remove(self, tree: Tree, removed: list[str]) -> None:
        if not removed:
            return
        self.touched |= retract(self.layout, tree, set(removed))
        tree.save(self.layout)
        for doc in removed:
            self.layout.sections_file(doc).unlink(missing_ok=True)
            self.layout.partial_file(doc).unlink(missing_ok=True)
            self.queue.drop("sections", doc)
            self.status.resolve(doc)
            self.report.removed.append(doc)

    def _gave_up(self, doc: str) -> bool:
        """A source that failed too often on this content is not retried by itself; naming it
        (`--doc`: a person, or the job that brought a new version) tries it again."""
        entry = self.status.pending.get(doc) or {}
        if int(entry.get("attempts") or 0) < MAX_ATTEMPTS:
            return False
        sha = _body_sha(self.topic, doc)
        return sha is not None and self.status.gave_up(doc, sha)

    def _extract(self, tree: Tree, present: list[str]) -> list[str]:
        """Cuts the sources; returns those whose sections now wait to be placed."""
        to_place: list[str] = []
        for index, doc in enumerate(present):
            if self.deadline is not None and time.monotonic() >= self.deadline:
                # The catch-up's time is over: the rest is untouched, for the next job.
                self.targets = [d for d in self.targets if d not in set(present[index:])]
                break
            try:
                outcome = extract_safely(self.topic, self.ledger, self.queue, doc)
            except (BudgetExceeded, UsageLimit) as err:
                self.report.stopped = err
                for left in present[index:]:
                    self._mark(left, f"parou antes de mapear: {err}")
                break
            if outcome.state == "review":
                self._leave_out(tree, doc, f"as seções falharam: {outcome.detail}", failed=True)
                continue
            if outcome.state == "unavailable":
                # An outage: pending, not counted; the next job or catch-up asks again.
                self._leave_out(tree, doc, f"o provedor não respondeu: {outcome.detail}")
                continue
            if outcome.state == "written":
                # The old sections of a changed source leave before the new ones are placed.
                self.touched |= retract(self.layout, tree, {doc})
            ok_keys = self._ok_keys(doc)
            if outcome.state == "unchanged" and ok_keys <= set(tree.assignments):
                # Pending until now (a run stopped before its dossier): mapped by this run.
                was_pending = self.status.is_pending(doc)
                self.status.resolve(doc)
                (self.report.mapped if was_pending else self.report.unchanged).append(doc)
                continue
            to_place.append(doc)
        tree.save(self.layout)
        return to_place

    def _place(self, docs: list[str]) -> None:
        self.queue.save()
        keys = {key for doc in docs for key in self._ok_keys(doc)}
        # Only this run's sections, saved after every placement batch: what a run paid for
        # stays when it stops, and no other source is placed at this run's expense.
        builder = TreeBuilder(self.topic, self.ledger, self.queue, checkpoint_every=1, only=keys)
        try:
            built = builder.build()
        except (BudgetExceeded, UsageLimit) as err:
            # Stopped: the batches placed so far are kept; the sources wait, not failed.
            self.report.stopped = err
            builder.tree.save(self.layout)
            self.queue.save()
            for doc in docs:
                self._mark(doc, f"parou antes de mapear: {err}")
            return
        tree = Tree.load(self.layout)
        why = (self.ledger.failures or ["sem resposta do modelo"])[-1]
        for doc in docs:
            unplaced = self._ok_keys(doc) - set(tree.assignments)
            if not unplaced:
                self.status.resolve(doc)
                self.report.mapped.append(doc)
            elif unplaced & built.failed_keys:
                # A batch of its own got an answer that cannot be used: its content, counted.
                self._leave_out(tree, doc, f"a árvore falhou: {why}", failed=True)
            elif unplaced <= built.unavailable_keys:
                # Only an outage: pending, not counted; the next job or catch-up asks again.
                self._leave_out(tree, doc, f"a árvore falhou: o provedor não respondeu: {why}")
            else:
                reason = f"{len(unplaced)} trechos sem lugar na árvore"
                self._leave_out(tree, doc, reason, failed=True)
        tree.save(self.layout)

    def _compile(self, before: _Snapshot, inexact_too: bool) -> None:
        tree = Tree.load(self.layout)
        after = _snapshot(tree)
        old, new = before.confirmed, after.confirmed
        changed = {n for n in old.keys() | new.keys() if old.get(n) != new.get(n)}
        changed |= self.touched
        if inexact_too and not self.prune_only:
            # A node an earlier run left without an exact dossier (it stopped) is compiled now,
            # by the catch-up: never with a job's budget.
            changed |= {
                n
                for n in tree.nodes
                if not self._exact(tree, n) and not self._node_gave_up(tree, n)
            }
        pages = {n for n in changed if n in tree.nodes}
        for node_id in changed:
            # The parent's article lists its children and their counts.
            parent = after.parents.get(node_id) or before.parents.get(node_id)
            if parent in tree.nodes:
                pages.add(parent)
        if not pages:
            return
        report = None
        if self.report.stopped is None and not self.prune_only:
            try:
                report = compile_dossiers(self.layout, self.ledger, self.queue, nodes=pages)
            except (BudgetExceeded, UsageLimit) as err:
                # What was compiled before the stop is written; the rest waits for the next
                # run (the check holds this collection's map back until then). What failed
                # before the stop is counted all the same.
                self.report.stopped = err
                report = getattr(err, "report", None)
        # Compiling may have split a node too large for one answer (KBC-197): the tree on disk
        # is the one to roll back from, never the one loaded before.
        tree = Tree.load(self.layout)
        if report is not None:
            self._settle(tree, report)
        if self.report.stopped is not None:
            self._wait_for_dossiers()
        # A node split by this run (KBC-197) and its children: a child emptied by a rollback
        # still gets its empty dossier with no model call.
        pages |= _split_nodes(report)
        # The pages of exact dossiers (and of nodes left with no section) are re-rendered with
        # no model call.
        tree = Tree.load(self.layout)
        for node_id in sorted(pages):
            if node_id in tree.nodes and (
                self._exact(tree, node_id) or not tree.confirmed(node_id)
            ):
                try:
                    compile_dossiers(self.layout, _NoModel(self.ledger), self.queue, node_id)
                except BudgetExceeded:
                    continue

    def _settle(self, tree: Tree, report: DossierReport) -> None:
        """What the compilation could not close, also when it stopped at a ceiling."""
        if report.review:
            self._undo_new(tree, list(report.review), failures=report.failures)
        if report.unavailable:
            self._undo_new(tree, list(report.unavailable), counted=False)
        if report.interrupted:
            self._count_interrupted(tree, report.interrupted)

    def _undo_new(
        self,
        tree: Tree,
        failed: list[str],
        *,
        counted: bool = True,
        failures: dict[str, DossierIncomplete] | None = None,
    ) -> None:
        """A node whose dossier could not be compiled: the sources not in its last dossier are
        taken out again, failed, so the node is exact once more (or empty)."""
        culprits: set[str] = set()
        for node_id in failed:
            if node_id not in tree.nodes:
                continue
            if node_id in self._dossiers_before:
                dossier = read_json(self.layout.dossier_file(node_id)) or {}
                kept = set(dossier.get("sections") or [])
            else:
                # A node with no dossier before this run (a child of a split, KBC-197): its
                # sections were in the map before (in a dossier, or placed), so only this run's
                # are to blame.
                kept = self._sections_before()
            culprits |= {doc_of(k) for k in tree.confirmed(node_id) if k not in kept}
        for doc in sorted(culprits):
            if doc in self.report.mapped:
                self.report.mapped.remove(doc)
            if doc in self.report.unchanged:
                self.report.unchanged.remove(doc)
            reason = "o dossiê não pôde ser compilado" if counted else "o provedor não respondeu"
            self._leave_out(tree, doc, reason, failed=counted)
        for node_id in failed:
            if counted and node_id in tree.nodes and not self._exact(tree, node_id):
                # Still with no exact dossier (a split's child whose own sections fail): it
                # stays in the queue, counted against its sections, and after `MAX_ATTEMPTS`
                # it gives up: what did not close goes to review, so the check is green.
                failure = (failures or {}).get(node_id)
                if self._count_node_failure(tree, node_id, failure) >= MAX_ATTEMPTS:
                    self._give_up(tree, node_id)
                continue
            # Exact again (its last dossier, or empty): nothing waits for a person there.
            self.queue.drop("dossier", node_id)
        tree.save(self.layout)

    def _count_node_failure(
        self, tree: Tree, node_id: str, failure: DossierIncomplete | None = None
    ) -> int:
        """Counts a failure of the node's own sections and keeps, with the count, what did not
        close and the rest's dossier (from this failure, or from the last one counted on the
        same sections when a stop cut this one short)."""
        signature = _signature(tree.confirmed(node_id))
        last = self._node_failures.get(node_id) or {}
        same = last.get("signature") == signature
        attempts = int(last.get("attempts") or 0) + 1 if same else 1
        item = next(
            (i for i in self.queue.items("dossier") if i["key"] == f"dossier:{node_id}"), {}
        )
        if failure is not None:
            unclosed, partial = failure.unclosed, failure.partial
        elif same:
            unclosed, partial = last.get("unclosed") or [], last.get("partial")
        else:
            unclosed, partial = [], None
        self.queue.put(
            "dossier",
            node_id,
            node=node_id,
            reason=item.get("reason") or last.get("reason") or "o dossiê não pôde ser compilado",
            attempts=attempts,
            signature=signature,
            **({"unclosed": unclosed} if unclosed else {}),
            **({"partial": partial} if partial else {}),
        )
        return attempts

    def _count_interrupted(self, tree: Tree, nodes: list[str]) -> None:
        """A node that already failed by itself, on these very sections, and that a stop cut
        short again after it had paid for calls, counts as failing again: a node whose
        compilation needs more than a round's ceiling is never paid for round after round."""
        for node_id in nodes:
            last = self._node_failures.get(node_id) or {}
            if (
                node_id not in tree.nodes
                or self._exact(tree, node_id)
                or not last.get("attempts")
                or last.get("signature") != _signature(tree.confirmed(node_id))
            ):
                continue
            if self._count_node_failure(tree, node_id) >= MAX_ATTEMPTS:
                self._give_up(tree, node_id)
        tree.save(self.layout)

    def _give_up(self, tree: Tree, node_id: str) -> None:
        """A node whose own sections failed `MAX_ATTEMPTS` times never holds the collection's
        map back (the sync sends it only with the check green). With the record of its failures
        (what did not close, the rest's dossier): only what did not close goes to review on the
        node, as the tree does with a section that fits nowhere, and the rest's dossier, built
        with no further call, is written when it is still exact (else the rest, a set changed,
        is compiled by the next run). What closed never goes to review. With no record, or when
        nothing closed, the whole node goes to review on its parent and gets an empty dossier."""
        record = next(
            (i for i in self.queue.items("dossier") if i["key"] == f"dossier:{node_id}"), {}
        )
        confirmed = tree.confirmed(node_id)
        unclosed = set(record.get("unclosed") or []) & set(confirmed)
        rest = [k for k in confirmed if k not in unclosed]
        node = tree.nodes[node_id]
        if unclosed and rest:
            for key in sorted(unclosed):
                _to_review(tree, key, node_id, at=node_id)
            partial = record.get("partial")
            if partial and partial.get("sections") == rest and self._hashes_current(partial):
                write_json(self.layout.dossier_file(node_id), partial)
            self._propose(node_id, None, sorted(unclosed))
        else:
            parent = node.parent or node_id
            for key in confirmed:
                _to_review(tree, key, node_id, at=parent)
            self._propose(parent, node.name, confirmed)
        self.queue.drop("dossier", node_id)
        tree.save(self.layout)

    def _hashes_current(self, dossier: dict[str, Any]) -> bool:
        """The dossier was compiled from the sources as they are now."""
        for doc, digest in (dossier.get("source_hashes") or {}).items():
            if (load_document_sections(self.layout, doc) or {}).get("body_sha256") != digest:
                return False
        return True

    def _propose(self, closest: str, name: str | None, keys: list[str]) -> None:
        """A proposal in the review queue for sections waiting on `closest` (as KBC-140)."""
        queue_key = f"{slugify(name) if name else 'sem-nome'}@{closest}"
        current = next(
            (i for i in self.queue.items("node") if i["key"] == f"node:{queue_key}"), None
        )
        self.queue.put(
            "node",
            queue_key,
            name=name,
            parent=closest,
            description="o dossiê não fechou com estes trechos (KBC-197)",
            criterion="",
            synonyms=[],
            sections=sorted({*(current or {}).get("sections", []), *keys}),
        )

    def _node_gave_up(self, tree: Tree, node_id: str) -> bool:
        """A node whose own sections failed `MAX_ATTEMPTS` times as they are now."""
        last = self._node_failures.get(node_id) or {}
        return int(last.get("attempts") or 0) >= MAX_ATTEMPTS and last.get(
            "signature"
        ) == _signature(tree.confirmed(node_id))

    def _sections_before(self) -> set[str]:
        """Every section some dossier cited, or the tree placed, before this run."""
        kept: set[str] = set(self._placed_before)
        for raw in self._dossiers_before.values():
            try:
                kept.update(json.loads(raw).get("sections") or [])
            except (ValueError, AttributeError):
                continue
        return kept

    def _wait_for_dossiers(self) -> None:
        """Placed, but a node they are in was not compiled before the stop: these sources are
        pending (kept in the tree, nothing paid is lost) until a run compiles it."""
        tree = Tree.load(self.layout)
        inexact = {n for n in tree.nodes if not self._exact(tree, n)}
        for doc in [*self.report.mapped, *self.report.unchanged]:
            nodes = {n for k in self._ok_keys(doc) for n in tree.assignments.get(k, _NO).nodes}
            if nodes & inexact:
                self._mark(doc, f"parou antes de compilar o dossiê: {self.report.stopped}")
        self.report.mapped = [d for d in self.report.mapped if d not in self.status.pending]
        self.report.unchanged = [d for d in self.report.unchanged if d not in self.status.pending]

    def _exact(self, tree: Tree, node_id: str) -> bool:
        dossier = read_json(self.layout.dossier_file(node_id))
        return bool(dossier) and dossier.get("sections") == tree.confirmed(node_id)

    def _dossier_bytes(self) -> dict[str, bytes]:
        folder = self.layout.dossiers_dir
        if not folder.is_dir():
            return {}
        return {path.stem: path.read_bytes() for path in folder.glob("*.json")}

    def _finish(self, aspects_before: dict[str, list[str]]) -> None:
        # The nodes this run really wrote (compiled, or changed by a source leaving): a node
        # only listed as inexact, and not compiled, is no change.
        after_bytes = self._dossier_bytes()
        self.report.nodes = sorted(
            n
            for n in self._dossiers_before.keys() | after_bytes.keys()
            if self._dossiers_before.get(n) != after_bytes.get(n)
        )
        tree = Tree.load(self.layout)
        refs = load_sections(self.layout)
        titles = page_titles(self.layout, tree)
        _pages, entities = compile_entities(self.layout, refs, tree, titles, self.min_mentions)
        write_affects(self.layout, refs, titles, entities)
        self.queue.save()
        write_index(self.layout, tree, titles, refs, self.queue)
        after = _aspect_names(self.layout, self.report.nodes)
        for node_id in self.report.nodes:
            old, new = set(aspects_before.get(node_id, [])), set(after.get(node_id, []))
            if old != new:
                self.report.aspects[node_id] = {
                    "added": sorted(new - old),
                    "removed": sorted(old - new),
                }
        self.status.save(self.topic)
        self.report.pending = self._pending_of(self.targets)
        self.report.problems = run_check(self.topic)
        self.report.wrote = map_files(self.topic) != self._files_before

    # ---- helpers ---------------------------------------------------------------------------

    def _pending_of(self, docs: Collection[str]) -> dict[str, str]:
        return {d: str(self.status.pending[d]["reason"]) for d in docs if d in self.status.pending}

    def _ok_keys(self, doc: str) -> set[str]:
        data = load_document_sections(self.layout, doc) or {}
        return {
            f"{doc}#{s['id']}" for s in data.get("sections", []) if s.get("status") == STATUS_OK
        }

    def _mark(self, doc: str, reason: str, failed_on: str | None = None) -> None:
        """Pending with why; a reason new for this source is what the log says (not the list
        of every pending source again)."""
        before = self._start_reasons.get(doc)
        self.status.mark_pending(doc, reason, failed_on=failed_on)
        if failed_on and self.status.gave_up(doc, failed_on):
            note = REASON_GAVE_UP.format(n=MAX_ATTEMPTS)
            self.status.pending[doc]["reason"] = f"{note} · {' '.join(reason.split())}"[:300]
        after = self.status.pending[doc]["reason"]
        if after != before:
            self.report.newly_pending[doc] = str(after)
        else:
            self.report.newly_pending.pop(doc, None)

    def _leave_out(self, tree: Tree, doc: str, reason: str, failed: bool = False) -> None:
        """The map says nothing about `doc`: out of the tree and the dossiers, pending."""
        self.touched |= retract(self.layout, tree, {doc})
        data = load_document_sections(self.layout, doc)
        sha = _body_sha(self.topic, doc)
        if data and data.get("body_sha256") != sha:
            self.layout.sections_file(doc).unlink()  # sections of an older content
        self._mark(doc, reason, sha if failed and sha is not None else None)


def _to_review(tree: Tree, key: str, node_id: str, *, at: str) -> None:
    """`key` leaves `node_id`: still confirmed in its other nodes, or to review on `at`."""
    assignment = tree.assignments[key]
    others = [n for n in assignment.nodes if n != node_id]
    if others:
        tree.place(key, others, assignment.review)
    else:
        tree.place(key, [at], review=True)


def _signature(keys: list[str]) -> str:
    return hashlib.sha256("\n".join(sorted(keys)).encode("utf-8")).hexdigest()[:16]


def _split_nodes(report: DossierReport | None) -> set[str]:
    if report is None:
        return set()
    return {node for parent, kids in report.split.items() for node in (parent, *kids)}


def map_files(topic: Topic) -> dict[str, tuple[int, int]]:
    """Every file kb-map may write in the topic, by size and time: `map/`, the wiki, `index.md`
    (cheap: a walk, no read). A file written with the same content keeps its time."""
    found: dict[str, tuple[int, int]] = {}
    index = topic.dir / "index.md"
    roots = [topic.dir / "map", topic.dir / "wiki"]
    paths = [p for root in roots if root.is_dir() for p in root.rglob("*") if p.is_file()]
    for path in [*paths, *([index] if index.is_file() else [])]:
        info = path.stat()
        found[str(path)] = (info.st_size, info.st_mtime_ns)
    return found


def run_catch_up(
    topic: Topic,
    ledger: Ledger,
    exclude: Collection[str] = (),
    seconds: float = CATCH_UP_MAX_SECONDS,
) -> UpdateReport:
    """The job's catch-up: at most `CATCH_UP_MAX_DOCS` other sources, for at most `seconds`,
    with its own ledger (never the job's)."""
    deadline = time.monotonic() + seconds
    # Every phase (cutting, placing, compiling) stops at the deadline and the call ceiling: the
    # ledger refuses the next call, as at its budget.
    ledger.deadline = deadline
    ledger.max_calls = CATCH_UP_MAX_CALLS
    updater = Updater(topic, ledger, deadline=deadline)
    return updater.run(None, catch_up=True, exclude=exclude)


class _NoAssignment:
    nodes: tuple[str, ...] = ()


_NO = _NoAssignment()


def _is_cut(topic: Topic, layout: MapLayout, doc: str) -> bool:
    data = load_document_sections(layout, doc)
    return bool(data) and data.get("body_sha256") == _body_sha(topic, doc)


class _NoModel(Ledger):
    """A ledger that refuses every call: re-renders pages from dossiers that are current."""

    def __init__(self, ledger: Ledger) -> None:
        super().__init__(ledger.provider, max_usd=0.0)

    def ask_json(self, request):
        raise BudgetExceeded("no model call while re-rendering")
