"""KBC-141: one dossier per node, written as a wiki article, with its exact set of sections.

The machine sidecar `map/dossiers/<node>.json` holds the node's exact section set and the
aspects; the article is its readable version. The rule (BR-1): the aspects cite exactly the
node's sections, not one less and not one more. The tool enforces it: citations of sections
outside the node are dropped, statements left without a citation are dropped (BR-2), and the
sections the model forgot are sent back once to be placed in an aspect before anything is
written (FR-1). Mestre Laércio's teaching and other authors' are kept apart (BR-3): a
statement is filed under the group of the sections it cites, and one that mixes both groups
is dropped (comparisons go to agreements and divergences).

A dossier cut at the model's answer limit twice (KBC-197) splits its node by itself (the tree's
split, stable ids, the owner's pins kept) and compiles the children in the same run. A node that
cannot be split is compiled in parts, `PART_SIZE` sections per call, merged by aspect into one
article; the sidecar remembers it (`parts`, the batch that fit as `part_size`, and why it was
not split as `unsplit`), so the next compilation of a node that still cannot be split goes by
parts at once, in batches that fit, with no cut answer paid again. A split whose call failed
proves nothing: an outage leaves the node unavailable (asked again next run), an answer with
nothing usable is the node's failure; neither is compiled in parts.
"""

from collections.abc import Collection
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Any

from .authorship import GROUP_LABELS, MAIN_GROUP, OTHERS_GROUP
from .layout import FORMAT_VERSION, MapLayout, ReviewQueue, now, read_json, write_json
from .providers import (
    BudgetExceeded,
    Ledger,
    ProviderError,
    ProviderUnavailable,
    Request,
    TruncatedAnswer,
    UsageLimit,
)
from .sectionsdb import SectionRef, load_document_sections, load_sections
from .textutil import fold
from .titles import page_titles
from .tree import MAX_SIZE, SPLIT_NO_EFFECT, OwnerEdits, Tree, TreeBuilder, splittable
from .wiki import PageWrite, cite, link, source_link, write_page

# The answer's budget, doubled once when a large subject's dossier is cut before its JSON closes.
DOSSIER_TOKENS = 16000
DOSSIER_TOKENS_MAX = 64000
# Sections per call when a node too large for one answer is compiled in parts (KBC-197): what
# one answer was measured to hold.
PART_SIZE = MAX_SIZE

SYSTEM = (
    "You compile a study wiki from a collection of Hermetic and esoteric teachings in Brazilian "
    "Portuguese. Every sentence you write says only what the cited sections say."
)

DOSSIER_INSTRUCTIONS = """Write the dossier of one subject from ALL of its sections.

- Find the aspects of the subject (for example: definition, how it manifests, how to work with
  it, relation to other principles). Every section goes to at least one aspect: list its key in
  the aspect's `sections`, and mark the most important ones in `central`.
- For each aspect write short `statements`; each one cites the keys of the sections that say it
  (`cites`). Never cite a section that does not say it; never write without a citation.
- Keep the groups apart: a statement cites sections of one group only (`group` of each
  section: "mestre-laercio" or "outros-autores").
- `agreements` and `divergences`: where the authors agree or differ, each citing the sections.
- Write in Portuguese (pt-BR).

Answer: {"aspects": [{"name": str, "sections": [str], "central": [str],
"statements": [{"text": str, "cites": [str]}]}], "agreements": [{"text": str, "cites": [str]}],
"divergences": [{"text": str, "cites": [str]}]}"""

FILL_INSTRUCTIONS = """These sections of the subject were left out of its dossier. Place each
one in an aspect (one of `aspects`, or a new aspect name) and write the statements they add,
each citing the sections that say it. Write in Portuguese (pt-BR).

Answer: {"placements": [{"key": str, "aspect": str}],
"statements": [{"aspect": str, "text": str, "cites": [str]}]}"""


class DossierIncomplete(Exception):
    """The model left sections out twice: nothing is written for the node.

    `unclosed`: the sections that did not close (left out twice, or one that alone does not
    fit), when known; `partial`: the dossier of every other section of the node, built with no
    further call, for a node that gives up (KBC-197)."""

    def __init__(
        self,
        message: str,
        unclosed: list[str] | None = None,
        partial: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.unclosed = unclosed or []
        self.partial = partial


class DossierTooLarge(DossierIncomplete):
    """The answer was cut at the model's limit on both tries: the node holds too much for one
    answer (KBC-197). Split, or compiled in parts; never queued as such."""


class DossierUnavailable(DossierIncomplete):
    """The provider never answered (an outage): nothing is written, and it is no fault of the
    node's sources nor anything for a person."""


@dataclass
class Aspect:
    name: str
    sections: set[str] = field(default_factory=set)
    central: set[str] = field(default_factory=set)
    statements: list[dict[str, Any]] = field(default_factory=list)


def _aspect(aspects: dict[str, "Aspect"], name: str) -> "Aspect":
    """The aspect of this name, whatever its case and accents (answers of different parts name
    the same aspect differently); the first name seen is the one written."""
    name = name.strip()
    return aspects.setdefault(fold(name), Aspect(name))


def _keys(value: Any, allowed: set[str]) -> list[str]:
    return [str(k) for k in value or [] if str(k) in allowed] if isinstance(value, list) else []


def _statement(raw: Any, allowed: set[str]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    text = " ".join(str(raw.get("text") or "").split())
    cites = sorted(set(_keys(raw.get("cites"), allowed)))
    return {"text": text, "cites": cites} if text and cites else None


def _statements(raw: Any, allowed: set[str]) -> list[dict[str, Any]]:
    items = raw if isinstance(raw, list) else []
    return [s for s in (_statement(item, allowed) for item in items) if s]


class DossierBuilder:
    def __init__(self, topic_layout: MapLayout, ledger: Ledger, refs: dict[str, SectionRef]):
        self.layout = topic_layout
        self.ledger = ledger
        self.refs = refs

    def build(
        self, tree: Tree, node_id: str, parts: int | None = None, unsplit: str | None = None
    ) -> dict[str, Any]:
        """The node's dossier from one answer, or, with `parts` (a batch size), from one answer
        per batch merged by aspect name (a batch still cut is halved). `unsplit`: why the node
        is compiled in parts, kept in the sidecar."""
        node = tree.nodes[node_id]
        members = tree.confirmed(node_id)
        allowed = set(members)
        aspects: dict[str, Aspect] = {}
        agreements: list[dict[str, Any]] = []
        divergences: list[dict[str, Any]] = []
        answered = 0
        fit = 0
        unfit: list[str] = []
        problem = ""
        if members:
            subject = {
                "name": node.name,
                "path": tree.path(node_id),
                "description": node.description,
                "criterion": node.criterion,
            }
            size = parts or len(members)
            batches = [members[start : start + size] for start in range(0, len(members), size)]
            while batches:
                batch = batches.pop(0)
                try:
                    answer = self._ask(
                        "dossier",
                        DOSSIER_INSTRUCTIONS,
                        {"subject": subject, "sections": [self.refs[k].brief() for k in batch]},
                    )
                except DossierTooLarge as err:
                    if not parts:
                        raise
                    if len(batch) < 2:  # the other parts go on: this one does not close
                        unfit.append(batch[0])
                        problem = f"one section alone does not fit: {err}"
                        continue
                    half = len(batch) // 2
                    batches[:0] = [batch[:half], batch[half:]]
                    continue
                answered += 1
                fit = max(fit, len(batch))
                self._take(answer, aspects, agreements, divergences, allowed)
            missing = allowed - self._covered(aspects) - set(unfit)
            if missing:
                try:
                    self._fill(subject, aspects, sorted(missing), allowed, parts)
                except DossierTooLarge as err:
                    if not parts:
                        raise
                    problem = problem or str(err)  # already in parts: nothing smaller to try
            missing = allowed - self._covered(aspects) - set(unfit)
            if missing and not problem:
                problem = (
                    f"{len(missing)} sections left out twice: {', '.join(sorted(missing)[:5])}"
                )
            unclosed = set(unfit) | missing
            if unclosed:
                partial = self._assemble(
                    tree,
                    node_id=node_id,
                    members=[k for k in members if k not in unclosed],
                    aspects=aspects,
                    agreements=agreements,
                    divergences=divergences,
                    parts=answered if parts and answered > 1 else 0,
                    part_size=fit,
                    unsplit=unsplit,
                )
                raise DossierIncomplete(problem, unclosed=sorted(unclosed), partial=partial)
        return self._assemble(
            tree,
            node_id=node_id,
            members=members,
            aspects=aspects,
            agreements=agreements,
            divergences=divergences,
            parts=answered if parts and answered > 1 else 0,
            part_size=fit,
            unsplit=unsplit,
        )

    def _take(
        self,
        answer: dict[str, Any],
        aspects: dict[str, Aspect],
        agreements: list[dict[str, Any]],
        divergences: list[dict[str, Any]],
        allowed: set[str],
    ) -> None:
        for raw in answer.get("aspects") or []:
            if not isinstance(raw, dict) or not str(raw.get("name") or "").strip():
                continue
            aspect = _aspect(aspects, str(raw["name"]))
            aspect.sections.update(_keys(raw.get("sections"), allowed))
            aspect.central.update(_keys(raw.get("central"), allowed))
            for item in raw.get("statements") or []:
                statement = _statement(item, allowed)
                if statement:
                    aspect.statements.append(statement)
        agreements.extend(_statements(answer.get("agreements"), allowed))
        divergences.extend(_statements(answer.get("divergences"), allowed))

    def _ask(self, task: str, instructions: str, payload: dict[str, Any]) -> dict[str, Any]:
        problem = ""
        outage = cut = False
        max_tokens = DOSSIER_TOKENS
        for _attempt in range(2):
            try:
                return self.ledger.ask_json(
                    Request(task, SYSTEM, instructions, payload, max_tokens)
                )
            except UsageLimit:
                raise
            except TruncatedAnswer as err:
                # Too large only once the larger budget was cut too.
                problem, outage, cut = str(err), False, max_tokens > DOSSIER_TOKENS
                max_tokens = min(max_tokens * 2, DOSSIER_TOKENS_MAX)  # a large subject
                continue
            except ProviderUnavailable as err:
                problem, outage, cut = str(err), True, False
                continue
            except ProviderError as err:
                problem = str(err)
            outage = cut = False
        if cut:
            raise DossierTooLarge(f"the model failed twice: {problem}")
        if outage:
            raise DossierUnavailable(f"the provider did not answer: {problem}")
        raise DossierIncomplete(f"the model failed twice: {problem}")

    def _covered(self, aspects: dict[str, Aspect]) -> set[str]:
        """What the aspects will cite once mixed-group statements are dropped (BR-3)."""
        covered: set[str] = set()
        for aspect in aspects.values():
            covered |= aspect.sections
            for statement in aspect.statements:
                if self._group_of(statement["cites"]) is not None:
                    covered.update(statement["cites"])
        return covered

    def _fill(
        self,
        subject: dict[str, Any],
        aspects: dict[str, Aspect],
        missing: list[str],
        allowed: set[str],
        parts: int | None = None,
    ) -> None:
        size = parts or len(missing)
        for start in range(0, len(missing), size):
            answer = self._ask(
                "dossier-fill",
                FILL_INSTRUCTIONS,
                {
                    "subject": subject,
                    "aspects": [aspect.name for aspect in aspects.values()],
                    "sections": [self.refs[k].brief() for k in missing[start : start + size]],
                },
            )
            for placement in answer.get("placements") or []:
                if not isinstance(placement, dict):
                    continue
                key, name = str(placement.get("key")), str(placement.get("aspect") or "").strip()
                if key in allowed and name:
                    _aspect(aspects, name).sections.add(key)
            for item in answer.get("statements") or []:
                statement = _statement(item, allowed)
                name = str(item.get("aspect") or "").strip() if isinstance(item, dict) else ""
                if statement and name:
                    _aspect(aspects, name).statements.append(statement)

    def _group_of(self, cites: list[str]) -> str | None:
        groups = {self.refs[k].group for k in cites}
        return groups.pop() if len(groups) == 1 else None

    def _assemble(
        self,
        tree: Tree,
        *,
        node_id: str,
        members: list[str],
        aspects: dict[str, Aspect],
        agreements: list[dict[str, Any]],
        divergences: list[dict[str, Any]],
        parts: int = 0,
        part_size: int = 0,
        unsplit: str | None = None,
    ) -> dict[str, Any]:
        out_aspects = []
        dropped = 0
        for aspect in aspects.values():
            sections = set(aspect.sections)
            views: dict[str, list[dict[str, Any]]] = {MAIN_GROUP: [], OTHERS_GROUP: []}
            for statement in aspect.statements:
                group = self._group_of(statement["cites"])
                if group not in views:
                    dropped += 1
                    continue
                views[group].append(statement)
                sections.update(statement["cites"])
            if not sections:
                continue
            out_aspects.append(
                {
                    "name": aspect.name,
                    "sections": sorted(sections),
                    "central": sorted(aspect.central & sections),
                    "views": views,
                }
            )
        node = tree.nodes[node_id]
        docs = sorted({self.refs[k].doc for k in members})
        hashes = {}
        for doc in docs:
            data = load_document_sections(self.layout, doc) or {}
            hashes[doc] = data.get("body_sha256")
        return {
            "format": FORMAT_VERSION,
            "node": node_id,
            "name": node.name,
            "description": node.description,
            "generated_at": now(),
            "provider": self.ledger.provider.name,
            "sections": members,
            "source_hashes": hashes,
            "aspects": out_aspects,
            "agreements": agreements,
            "divergences": divergences,
            "dropped_mixed_statements": dropped,
            # Compiled in this many parts, the largest batch that fit, and why the node was not
            # split (a node too large for one answer, KBC-197).
            **({"parts": parts, "part_size": part_size, "unsplit": unsplit} if parts else {}),
        }


# ---- pages ---------------------------------------------------------------------------------


def _statement_line(statement: dict[str, Any], refs: dict[str, SectionRef]) -> str:
    cites = ", ".join(cite(refs[k]) for k in statement["cites"] if k in refs)
    return f"- {statement['text']} — {cites}"


def _facts(
    tree: Tree, node_id: str, dossier: dict[str, Any], refs: dict[str, SectionRef], titles: dict
) -> list[str]:
    node = tree.nodes[node_id]
    facts = []
    if node.synonyms:
        facts.append(f"**Sinônimos:** {', '.join(node.synonyms)}")
    if node.criterion:
        facts.append(f"**Critério:** {node.criterion}")
    if node.parent:
        facts.append(f"**Parte de:** {link(titles[node.parent][0])}")
    children = tree.children(node_id)
    if children:
        facts.append("**Subassuntos:** " + " · ".join(link(titles[c.id][0]) for c in children))
    members = dossier["sections"]
    docs = {refs[k].doc for k in members if k in refs}
    central = {k for aspect in dossier["aspects"] for k in aspect["central"]}
    facts.append(
        f"**Cobertura:** {len(members)} trechos de {len(docs)} fontes ({len(central)} centrais)"
    )
    waiting = tree.review_count(node_id)
    if waiting:
        facts.append(
            f"**A revisar:** {waiting} trechos ainda fora deste artigo (`map/tree-review.md`)"
        )
    return [f"{fact}  " for fact in facts]


def render_article(
    tree: Tree,
    node_id: str,
    dossier: dict[str, Any],
    refs: dict[str, SectionRef],
    titles: dict[str, tuple[str, str]],
) -> str:
    node = tree.nodes[node_id]
    lines: list[str] = []
    if node.description:
        lines += [f"> {node.description}", ""]
    members = dossier["sections"]
    docs = sorted({refs[k].doc for k in members if k in refs})
    lines += [*_facts(tree, node_id, dossier, refs, titles), ""]
    for aspect in dossier["aspects"]:
        lines += [f"## {aspect['name']}", ""]
        for group in (MAIN_GROUP, OTHERS_GROUP):
            statements = aspect["views"].get(group) or []
            if statements:
                lines += [f"### {GROUP_LABELS[group]}", ""]
                lines += [_statement_line(s, refs) for s in statements] + [""]
        lines += ["**Trechos** (★ central):", ""]
        for key in aspect["sections"]:
            ref = refs.get(key)
            if ref:
                star = "★ " if key in aspect["central"] else ""
                lines.append(f"- {star}{cite(ref)} — {ref.context} _({ref.speaker})_")
        lines.append("")
    for heading, items in (
        ("Onde os autores concordam", dossier.get("agreements") or []),
        ("Onde os autores divergem", dossier.get("divergences") or []),
    ):
        if items:
            lines += [f"## {heading}", ""] + [_statement_line(s, refs) for s in items] + [""]
    if docs:
        lines += ["## Fontes", ""]
        for doc in docs:
            count = sum(1 for k in members if k in refs and refs[k].doc == doc)
            lines.append(f"- {source_link(doc)} ({count} trechos)")
    return "\n".join(lines)


@dataclass
class DossierReport:
    written: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    review: list[str] = field(default_factory=list)
    # The provider never answered: not queued for a person; the next run compiles them.
    unavailable: list[str] = field(default_factory=list)
    pages: list[PageWrite] = field(default_factory=list)
    # Nodes whose dossier was cut at the answer limit (KBC-197): split, with their children
    # now, or compiled in parts.
    split: dict[str, list[str]] = field(default_factory=dict)
    parts: list[str] = field(default_factory=list)
    # Why each node in `review` failed, with what did not close and the rest's dossier.
    failures: dict[str, DossierIncomplete] = field(default_factory=dict)
    # Nodes a stop cut short after they had paid for some calls.
    interrupted: list[str] = field(default_factory=list)


def _is_current(
    previous: dict[str, Any] | None, tree: Tree, node_id: str, layout: MapLayout
) -> bool:
    if not previous:
        return False
    node = tree.nodes[node_id]
    if previous.get("sections") != tree.confirmed(node_id) or previous.get("name") != node.name:
        return False
    for doc, digest in (previous.get("source_hashes") or {}).items():
        data = load_document_sections(layout, doc) or {}
        if data.get("body_sha256") != digest:
            return False
    return True


def compile_dossiers(
    layout: MapLayout,
    ledger: Ledger,
    queue: ReviewQueue,
    only: str | None = None,
    force: bool = False,
    *,
    nodes: Collection[str] | None = None,
    workers: int = 1,
) -> DossierReport:
    """Compiles each node's dossier and article; `only` or `nodes` limit it to some nodes
    (the update recompiles only the nodes it touched, KBC-142 BR-2). With `workers`, the
    stale dossiers are built that many at a time (a build only reads and asks the model); they
    and their pages are written here, in order. A usage limit or the budget stops the run after
    every dossier already built is written."""
    tree = Tree.load(layout)
    refs = load_sections(layout)
    titles = page_titles(layout, tree)
    builder = DossierBuilder(layout, ledger, refs)
    report = DossierReport()
    ordered = [n.id for n in tree.ordered() if nodes is None or n.id in nodes]
    targets = [only] if only else ordered
    for node_id in targets:
        if node_id not in tree.nodes:
            raise KeyError(node_id)
    current = {
        node_id: read_json(layout.dossier_file(node_id))
        for node_id in targets
        if not force and _is_current(read_json(layout.dossier_file(node_id)), tree, node_id, layout)
    }
    stale = [node_id for node_id in targets if node_id not in current]
    built, stop = _build_all(
        builder,
        tree,
        stale,
        workers,
        by_parts=_known_parts(layout, tree, stale),
        interrupted=report.interrupted,
    )
    if stop is None and any(isinstance(d, DossierTooLarge) for d in built.values()):
        tree, stop = _resolve_too_large(
            layout, ledger, queue, builder, built=built, workers=workers, report=report
        )
        titles = page_titles(layout, tree)
        wanted = set(targets) | {kid for kids in report.split.values() for kid in kids}
        targets = [n.id for n in tree.ordered() if n.id in wanted]
        # What was current before the split may not be now (a child that existed got sections),
        # and what was built anew is never the old dossier.
        current = {
            node_id: old
            for node_id, old in current.items()
            if node_id not in built and _is_current(old, tree, node_id, layout)
        }
    for node_id in targets:
        if node_id in current:
            dossier = current[node_id]
            report.unchanged.append(node_id)
        elif node_id not in built:
            continue  # stopped before it was built: the next run builds it
        else:
            dossier = built[node_id]
            if isinstance(dossier, DossierTooLarge) and stop is not None:
                continue  # stopped before it was split: the next run goes on, not a person
            if isinstance(dossier, DossierUnavailable):
                report.unavailable.append(node_id)
                continue
            if isinstance(dossier, DossierIncomplete):
                queue.put("dossier", node_id, node=node_id, reason=str(dossier))
                report.review.append(node_id)
                report.failures[node_id] = dossier
                continue
            queue.drop("dossier", node_id)
            write_json(layout.dossier_file(node_id), dossier)
            report.written.append(node_id)
        title, page = titles[node_id]
        docs = sorted({refs[k].doc for k in dossier["sections"] if k in refs})
        report.pages.append(
            write_page(
                layout,
                layout.topic.dir / page,
                title,
                render_article(tree, node_id, dossier, refs, titles),
                owned={"sources": [source_link(d) for d in docs], "kb_map_node": node_id},
                new_keys={"synonyms": tree.nodes[node_id].synonyms}
                if tree.nodes[node_id].parent
                else None,
            )
        )
    if stop is not None:
        # What was compiled, and what failed, before the stop: the update counts it too.
        stop.report = report  # type: ignore[attr-defined]
        raise stop
    _remove_stale_dossiers(layout, tree)
    return report


Built = dict[str, "dict[str, Any] | DossierIncomplete"]
# Nodes to compile in parts: the batch size, and why the node is not split.
Parts = dict[str, tuple[int, str | None]]
UNSPLIT_ONCE = "split-once"


def _known_parts(layout: MapLayout, tree: Tree, stale: list[str]) -> Parts:
    """The nodes whose last dossier was compiled in parts and that still cannot be split: by
    parts at once, in the batch that fit, with no cut answer paid again. A node that can be
    split now (unpinned, it grew) tries one answer first, and is split if it is cut."""
    edits = OwnerEdits.load(layout)
    known: Parts = {}
    for node_id in stale:
        last = read_json(layout.dossier_file(node_id)) or {}
        if not last.get("parts"):
            continue
        reason = last.get("unsplit")
        if reason == SPLIT_NO_EFFECT or not splittable(tree, edits, node_id):
            size = min(PART_SIZE, int(last.get("part_size") or PART_SIZE))
            known[node_id] = (max(1, size), reason)
    return known


def _resolve_too_large(
    layout: MapLayout,
    ledger: Ledger,
    queue: ReviewQueue,
    builder: DossierBuilder,
    *,
    built: Built,
    workers: int,
    report: DossierReport,
) -> tuple[Tree, BaseException | None]:
    """Each node whose dossier was cut at the answer limit is split and compiled again with its
    children; a node that cannot be split (pinned, at `MAX_DEPTH`, too few sections, or the
    split took nothing from it), or that was split once already in this run, is compiled in
    parts. A split whose call failed proves nothing: an outage leaves the node unavailable (no
    review, no attempt counted, split again next run), an answer with nothing usable is the
    node's failure. A child still cut goes round again one level deeper, so the loop ends.
    Every call goes through the run's ledger: its budget, call ceiling and deadline hold here
    too."""
    while True:
        large = [n for n, d in built.items() if isinstance(d, DossierTooLarge)]
        if not large:
            return Tree.load(layout), None
        fresh = [n for n in large if n not in report.split]
        try:
            outcome = TreeBuilder(layout.topic, ledger, queue).split_nodes(fresh)
        except (UsageLimit, BudgetExceeded) as err:
            return Tree.load(layout), err
        tree = Tree.load(layout)
        split = outcome.split
        report.split.update(split)
        for node_id, why in outcome.unavailable.items():
            built[node_id] = DossierUnavailable(why)
        for node_id, why in outcome.failed.items():
            built[node_id] = DossierIncomplete(why)
        again = [n for n in large if n in split]
        again += [kid for n in again for kid in split[n] if not _current_on_disk(layout, tree, kid)]
        in_parts: Parts = {
            n: (PART_SIZE, outcome.unsplittable.get(n, UNSPLIT_ONCE))
            for n in large
            if n not in split and n not in outcome.unavailable and n not in outcome.failed
        }
        report.parts.extend(n for n in in_parts if n not in report.parts)
        more, stop = _build_all(
            builder,
            tree,
            [*again, *in_parts],
            workers,
            by_parts=in_parts,
            interrupted=report.interrupted,
        )
        for node_id in [*again, *in_parts]:
            built.pop(node_id, None)
        built.update(more)
        if stop is not None:
            return tree, stop


def _current_on_disk(layout: MapLayout, tree: Tree, node_id: str) -> bool:
    return _is_current(read_json(layout.dossier_file(node_id)), tree, node_id, layout)


def _build_all(
    builder: DossierBuilder,
    tree: Tree,
    stale: list[str],
    workers: int,
    *,
    by_parts: Parts | None = None,
    interrupted: list[str] | None = None,
) -> tuple[Built, BaseException | None]:
    """Builds the stale nodes; `interrupted` gets each node a stop cut short after it had paid
    for some calls (the update counts it against a node that already fails by itself)."""
    by_parts = by_parts or {}
    built: Built = {}

    def one(node_id: str) -> "dict[str, Any] | DossierIncomplete":
        calls = builder.ledger.attempts
        try:
            size, why = by_parts.get(node_id, (None, None))
            return builder.build(tree, node_id, parts=size, unsplit=why)
        except DossierIncomplete as err:
            return err
        except (UsageLimit, BudgetExceeded):
            if interrupted is not None and builder.ledger.attempts > calls:
                interrupted.append(node_id)
            raise
        except Exception as err:
            # One node that breaks in a way nobody foresaw goes to the review queue with why;
            # the other nodes are compiled (and the update compiles it again next time).
            return DossierIncomplete(f"{type(err).__name__}: {err}")

    if workers <= 1:
        for node_id in stale:
            try:
                built[node_id] = one(node_id)
            except (UsageLimit, BudgetExceeded) as err:
                return built, err
        return built, None
    stop: BaseException | None = None
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(one, node_id): node_id for node_id in stale}
        for future in as_completed(futures):
            try:
                built[futures[future]] = future.result()
            except (UsageLimit, BudgetExceeded) as err:
                stop = stop or err
                for other in futures:
                    other.cancel()
    return built, stop


def _remove_stale_dossiers(layout: MapLayout, tree: Tree) -> None:
    """A node that no longer exists (merged, deleted) has no dossier: the check would fail."""
    if not layout.dossiers_dir.is_dir():
        return
    for path in layout.dossiers_dir.glob("*.json"):
        if path.stem not in tree.nodes:
            path.unlink()
