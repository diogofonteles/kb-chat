"""KBC-142: a source that comes in, changes or goes away updates the map, touching only its nodes.

In order, for the sources given (plus those an earlier run left pending, BR-3):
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

Nothing waits for a person:
- the sources named come first, then those left pending, then (with `catch_up`) every source
  the map is behind on, so a source a crashed or skipped run never recorded is found again;
- a collection with no map yet, and no backfill building one, gets its whole map from its
  first update (sections of every source, the tree, every dossier) within the budget; what
  does not fit stays pending and the next update goes on. While a backfill builds the map
  (`map/backfill.json` and no tree yet) the sources wait for it;
- one source that breaks is marked pending with why and the others go on; after
  `MAX_ATTEMPTS` failures on the same content it is no longer retried by itself;
- a node whose dossier is missing or no longer exact is compiled again on every update.
"""

from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .check import Problem, run_check
from .dossier import compile_dossiers
from .entities import MIN_MENTIONS, compile_entities, write_affects
from .extract import STATUS_OK, extract_safely
from .index_md import write_index
from .layout import MapLayout, ReviewQueue, read_json
from .providers import BudgetExceeded, Ledger, UsageLimit
from .retract import doc_of, retract
from .sectionsdb import load_document_sections, load_sections
from .status import MAX_ATTEMPTS, MapStatus
from .titles import page_titles
from .tree import Tree, TreeBuilder
from .vault import EXCLUDED_SEGMENT, Topic, VaultError

REASON_BUILDING = "o mapa ainda está sendo construído (backfill): entra quando ele terminar"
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
    def __init__(self, topic: Topic, ledger: Ledger, min_mentions: int = MIN_MENTIONS) -> None:
        self.topic = topic
        self.layout = MapLayout(topic)
        self.ledger = ledger
        self.queue = ReviewQueue(self.layout)
        self.status = MapStatus.load(self.layout)
        self.min_mentions = min_mentions
        self.report = UpdateReport()
        self.touched: set[str] = set()

    # ---- the run ---------------------------------------------------------------------------

    def run(
        self,
        docs: Collection[str] | None,
        prune_only: bool = False,
        catch_up: bool = False,
    ) -> UpdateReport:
        if prune_only and not self.layout.has_map():
            self.report.skipped = "this topic has no map yet"
            return self.report
        tree = Tree.load(self.layout)
        building = not tree.nodes and self.layout.backfill_file.exists()
        documents = set(self.topic.documents())
        given = list(dict.fromkeys(docs)) if docs is not None else []
        if prune_only:
            known = set(given) | _known_docs(self.layout, tree)
            if docs is None:
                known |= _changed_docs(self.topic, self.layout, tree)
            targets = [d for d in sorted(known) if d not in documents]
        else:
            # Named first, then what waits, then whatever else the map is behind on: with a
            # budget, the job's own sources are the ones mapped before it ends.
            later = [d for d in sorted(self.status.pending) if d not in given]
            if docs is None or catch_up or not tree.nodes:
                behind = _changed_docs(self.topic, self.layout, tree)
                later += sorted(behind - set(later) - set(given))
            named = set(given)
            targets = given + [d for d in later if not self._gave_up(d, named)]
        removed = [d for d in targets if d not in documents]
        present = [d for d in targets if d in documents]
        if building:
            # A backfill is still cutting sections: the sources wait for it to finish.
            for doc in present:
                self._pending(doc, REASON_BUILDING)
            self.status.save(self.topic)
            self.report.pending = {d: str(v["reason"]) for d, v in self.status.pending.items()}
            self.report.skipped = "the map has no tree yet (a backfill is building it)"
            return self.report
        before = _snapshot(tree)
        aspects_before = _aspect_names(self.layout, tree.nodes)
        self._remove(tree, removed)
        to_place = self._extract(tree, present)
        if self.report.stopped is not None:
            for doc in to_place:
                self._leave_out(tree, doc, f"parou antes de mapear: {self.report.stopped}")
            tree.save(self.layout)
        elif to_place:
            self._place(to_place)
        self._compile(before)
        self._finish(aspects_before)
        return self.report

    # ---- steps -----------------------------------------------------------------------------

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

    def _gave_up(self, doc: str, named: set[str]) -> bool:
        """A source that failed by itself too often on this content is left alone, unless the
        caller names it (a person, or the job that brought a new version)."""
        entry = self.status.pending.get(doc) or {}
        if doc in named or int(entry.get("attempts") or 0) < MAX_ATTEMPTS:
            return False
        sha = _body_sha(self.topic, doc)
        if sha is None or not self.status.gave_up(doc, sha):
            return False
        self.report.pending[doc] = str(self.status.pending[doc]["reason"])
        return True

    def _extract(self, tree: Tree, present: list[str]) -> list[str]:
        """Cuts the sources; returns those whose sections now wait to be placed."""
        to_place: list[str] = []
        for index, doc in enumerate(present):
            try:
                outcome = extract_safely(self.topic, self.ledger, self.queue, doc)
            except (BudgetExceeded, UsageLimit) as err:
                self.report.stopped = err
                for left in present[index:]:
                    self._leave_out(tree, left, f"parou antes de mapear: {err}")
                break
            if outcome.state == "review":
                self._leave_out(tree, doc, f"as seções falharam: {outcome.detail}", failed=True)
                continue
            if outcome.state == "written":
                # The old sections of a changed source leave before the new ones are placed.
                self.touched |= retract(self.layout, tree, {doc})
            ok_keys = self._ok_keys(doc)
            if outcome.state == "unchanged" and ok_keys <= set(tree.assignments):
                self.status.resolve(doc)
                self.report.unchanged.append(doc)
                continue
            to_place.append(doc)
        tree.save(self.layout)
        return to_place

    def _place(self, docs: list[str]) -> None:
        self.queue.save()
        tree_file = self.layout.tree_file
        saved_tree = tree_file.read_bytes() if tree_file.exists() else None
        failures = len(self.ledger.failures)
        try:
            builder = TreeBuilder(self.topic, self.ledger, self.queue)
            built = builder.build()
        except (BudgetExceeded, UsageLimit) as err:
            self.report.stopped = err
            built = None
        failed = self.ledger.failures[failures:]
        if built is None or failed:
            # The tree ran without the model: put it back and leave these sources out.
            if saved_tree is not None:
                tree_file.write_bytes(saved_tree)
            self.queue = ReviewQueue(self.layout)
            tree = Tree.load(self.layout)
            why = failed[0] if failed else str(self.report.stopped)
            for doc in docs:
                self._leave_out(tree, doc, f"a árvore falhou: {why}")
            tree.save(self.layout)
            return
        tree = Tree.load(self.layout)
        for doc in docs:
            unplaced = self._ok_keys(doc) - set(tree.assignments)
            if unplaced:
                self._leave_out(tree, doc, f"{len(unplaced)} trechos sem lugar na árvore")
            else:
                self.status.resolve(doc)
                self.report.mapped.append(doc)
        tree.save(self.layout)

    def _compile(self, before: _Snapshot) -> None:
        tree = Tree.load(self.layout)
        after = _snapshot(tree)
        old, new = before.confirmed, after.confirmed
        changed = {n for n in old.keys() | new.keys() if old.get(n) != new.get(n)}
        changed |= self.touched
        # A node left without an exact dossier by an earlier run (its compile failed, the run
        # stopped) is compiled again now: nothing waits for a person to ask.
        changed |= {n for n in tree.nodes if not self._exact(tree, n)}
        pages = {n for n in changed if n in tree.nodes}
        for node_id in changed:
            # The parent's article lists its children and their counts.
            parent = after.parents.get(node_id) or before.parents.get(node_id)
            if parent in tree.nodes:
                pages.add(parent)
        if not pages:
            return
        self.report.nodes = sorted(changed)
        report = None
        if self.report.stopped is None:
            try:
                report = compile_dossiers(self.layout, self.ledger, self.queue, nodes=pages)
            except (BudgetExceeded, UsageLimit) as err:
                self.report.stopped = err
        failed = list(report.review) if report else []
        if report is None:
            # No model: the touched nodes keep their dossier only if it is still exact.
            failed = [n for n in sorted(pages) if not self._exact(tree, n)]
        if not failed and report is not None:
            return
        self._undo_new(tree, failed)
        # The stripped dossiers' pages are re-rendered from them, with no model call; a node
        # still inexact is left as it is, and the check names it (the sync then holds the map).
        tree = Tree.load(self.layout)
        for node_id in sorted(pages):
            # An exact dossier, or a node left with no section, needs no model call.
            if node_id in tree.nodes and (
                self._exact(tree, node_id) or not tree.confirmed(node_id)
            ):
                try:
                    compile_dossiers(self.layout, _NoModel(self.ledger), self.queue, node_id)
                except BudgetExceeded:
                    continue

    def _undo_new(self, tree: Tree, failed: list[str]) -> None:
        """A node whose dossier could not be compiled: the sources this run placed in it are
        taken out again and left pending, so its previous dossier is exact once more."""
        new_docs = set(self.report.mapped)
        culprits = {
            doc_of(key)
            for node_id in failed
            if node_id in tree.nodes
            for key in tree.confirmed(node_id)
            if doc_of(key) in new_docs
        }
        for doc in sorted(culprits):
            self.report.mapped.remove(doc)
            self._leave_out(tree, doc, "o dossiê não pôde ser compilado agora")
        for node_id in failed:
            self.queue.drop("dossier", node_id)
        tree.save(self.layout)

    def _exact(self, tree: Tree, node_id: str) -> bool:
        dossier = read_json(self.layout.dossier_file(node_id))
        return bool(dossier) and dossier.get("sections") == tree.confirmed(node_id)

    def _finish(self, aspects_before: dict[str, list[str]]) -> None:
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
        self.report.pending = {d: str(v["reason"]) for d, v in self.status.pending.items()}
        self.report.problems = run_check(self.topic)

    # ---- helpers ---------------------------------------------------------------------------

    def _ok_keys(self, doc: str) -> set[str]:
        data = load_document_sections(self.layout, doc) or {}
        return {
            f"{doc}#{s['id']}" for s in data.get("sections", []) if s.get("status") == STATUS_OK
        }

    def _leave_out(self, tree: Tree, doc: str, reason: str, failed: bool = False) -> None:
        """The map says nothing about `doc`: out of the tree and the dossiers, pending."""
        self.touched |= retract(self.layout, tree, {doc})
        data = load_document_sections(self.layout, doc)
        sha = _body_sha(self.topic, doc)
        if data and data.get("body_sha256") != sha:
            self.layout.sections_file(doc).unlink()  # sections of an older content
        failed_on = sha if failed and sha is not None else None
        self.status.mark_pending(doc, reason, failed_on=failed_on)
        if failed_on and self.status.gave_up(doc, failed_on):
            note = REASON_GAVE_UP.format(n=MAX_ATTEMPTS)
            self.status.pending[doc]["reason"] = f"{note} · {' '.join(reason.split())}"[:300]

    def _pending(self, doc: str, reason: str) -> None:
        self.status.mark_pending(doc, reason)


class _NoModel(Ledger):
    """A ledger that refuses every call: re-renders pages from dossiers that are current."""

    def __init__(self, ledger: Ledger) -> None:
        super().__init__(ledger.provider, max_usd=0.0)

    def ask_json(self, request):
        raise BudgetExceeded("no model call while re-rendering")
