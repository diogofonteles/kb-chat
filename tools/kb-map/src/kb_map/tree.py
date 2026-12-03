"""KBC-140: the subject tree of a topic, with synonyms, and every section placed in it.

- The roots are kb's concepts (`wiki/concepts/*.md`); subjects below them come from grouping
  the sections' propositions (the model names each group and gives its description,
  synonyms and criterion). A collection with no concept (UDV, one made on the screen) gets
  one root that is the collection itself (`origin: collection`, its id the slug of its
  title): every section is placed in it by code, and the first split names the subjects
  below it, so such a collection still gets a whole map.
- A node holds 3 to `MAX_SIZE` sections (BR-2): a larger node is split, a smaller one merged
  into its largest sibling, unless the owner pinned it. A node whose dossier is cut at the
  model's answer limit is split too, on the spot (`split_nodes`, KBC-197).
- Every `ok` section is in at least one leaf, or `review` (a-revisar) on the nearest node, with
  a new-node proposal in the review queue (BR-1).
- Ids are stable: a group the model proposes again is matched to the node it became (by every
  name that node ever had), so a rebuild never renames ids (NFR-1) and the owner's edits,
  kept in `owner-edits.json`, are re-applied on every build (BR-3).
- Synonyms are only expressions found in the node's own sections (BR-4).
"""

import random
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from typing import Any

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
from .sectionsdb import SectionRef, load_sections
from .textutil import contains_folded, fold, slugify
from .vault import Topic, split_frontmatter

MIN_SIZE = 3
# The most sections per node: what one dossier answer holds (KBC-197, measured on UDV with
# kb.toml's deepseek-v4-flash: 100 fit in 32000 tokens, 300 were cut).
MAX_SIZE = 100
ASSIGN_BATCH = 40
REFINE_SAMPLE = 600
MAX_DEPTH = 5
# A split's answer budget, and the larger one when the first is cut before its JSON closes.
REFINE_TOKENS = 12000
REFINE_TOKENS_MAX = 32000

SYSTEM = (
    "You organise the subjects of a study collection of Hermetic and esoteric teachings in "
    "Brazilian Portuguese. You only use what the given sections say."
)

ASSIGN_INSTRUCTIONS = """Place each section in the subjects it treats.

- `subjects` lists the candidate subjects (id, path, description, criterion, synonyms).
- For each section give the ids of every subject it really treats (prefer the most specific).
- When none fits, give `subjects: []`, the id of the `closest` subject, and a `proposal` for a
  new subject (name, description, criterion, synonyms found in the section, in pt-BR).

Answer: {"assignments": [{"key": str, "subjects": [str], "closest": str|null,
"proposal": {"name": str, "description": str, "criterion": str, "synonyms": [str]}|null}]}"""

REFINE_INSTRUCTIONS = """Split a subject into finer subjects from its sections' propositions.

- Group the sections by what they teach. Each group becomes a child subject with a short
  `name`, a one-line `description`, a `criterion` (what belongs to it) and `synonyms`:
  expressions that occur in the sections and mean the subject (never free translations).
- Aim for groups of at least `min` and at most `max` sections; reuse the names of
  `existing_children` when a group is the same subject.
- Every section goes to at least one group; a section may go to more than one.
- Write in Portuguese (pt-BR).

Answer: {"children": [{"name": str, "description": str, "criterion": str,
"synonyms": [str], "sections": [str]}]}"""


@dataclass
class Node:
    id: str
    name: str
    description: str = ""
    criterion: str = ""
    synonyms: list[str] = field(default_factory=list)
    parent: str | None = None
    concept: str | None = None  # wiki/concepts/<file> for a root
    match_names: list[str] = field(default_factory=list)
    # "collection" for the root of a collection with no concept; None otherwise.
    origin: str | None = None


@dataclass
class Assignment:
    nodes: list[str]
    review: bool = False


class Tree:
    def __init__(self) -> None:
        self.nodes: dict[str, Node] = {}
        self.assignments: dict[str, Assignment] = {}

    @staticmethod
    def load(layout: MapLayout) -> "Tree":
        tree = Tree()
        data = read_json(layout.tree_file, default={}) or {}
        for raw in data.get("nodes", []):
            node = Node(**raw)
            tree.nodes[node.id] = node
        for key, raw in (data.get("assignments") or {}).items():
            tree.assignments[key] = Assignment(list(raw["nodes"]), bool(raw.get("review")))
        return tree

    def save(self, layout: MapLayout) -> None:
        """Writes `tree.json`; a tree equal to the one on disk is not written again, so a rollback
        stays byte for byte and the sync does not send an unchanged file."""
        content = {
            "nodes": [asdict(node) for node in self.ordered()],
            "assignments": {
                key: {"nodes": a.nodes, **({"review": True} if a.review else {})}
                for key, a in sorted(self.assignments.items())
            },
        }
        current = read_json(layout.tree_file, default=None) or {}
        if (
            current.get("format") == FORMAT_VERSION
            and current.get("nodes") == content["nodes"]
            and current.get("assignments") == content["assignments"]
        ):
            return
        write_json(layout.tree_file, {"format": FORMAT_VERSION, "updated": now(), **content})

    def roots(self) -> list[Node]:
        return [node for node in self.nodes.values() if node.parent is None]

    def children(self, node_id: str) -> list[Node]:
        return [node for node in self.nodes.values() if node.parent == node_id]

    def ordered(self) -> list[Node]:
        """Depth-first, children by name: the order of the review file and the index."""
        out: list[Node] = []

        def walk(nodes: Iterable[Node]) -> None:
            for node in sorted(nodes, key=lambda n: fold(n.name)):
                out.append(node)
                walk(self.children(node.id))

        walk(self.roots())
        return out

    def depth(self, node_id: str) -> int:
        depth, node = 0, self.nodes[node_id]
        while node.parent:
            depth, node = depth + 1, self.nodes[node.parent]
        return depth

    def path(self, node_id: str) -> str:
        names, node = [], self.nodes.get(node_id)
        while node:
            names.append(node.name)
            node = self.nodes.get(node.parent) if node.parent else None
        return " → ".join(reversed(names))

    def descendants(self, node_id: str) -> list[str]:
        out, stack = [], [node_id]
        while stack:
            current = stack.pop()
            out.append(current)
            stack.extend(child.id for child in self.children(current))
        return out

    def members(self, node_id: str) -> list[str]:
        """Sections placed directly on the node, confirmed or to review."""
        return sorted(k for k, a in self.assignments.items() if node_id in a.nodes)

    def confirmed(self, node_id: str) -> list[str]:
        """Sections placed on the node and not waiting for review: its dossier's exact set.
        A section to review counts as placed (the check), but no article is compiled from it
        until a person confirms where it belongs."""
        return [k for k in self.members(node_id) if not self.assignments[k].review]

    def total(self, node_id: str) -> set[str]:
        ids = set(self.descendants(node_id))
        return {k for k, a in self.assignments.items() if ids.intersection(a.nodes)}

    def review_count(self, node_id: str) -> int:
        return sum(1 for a in self.assignments.values() if a.review and node_id in a.nodes)

    def new_id(self, name: str, parent: str | None) -> str:
        base = slugify(name)
        candidates = [base, f"{parent}--{base}" if parent else base]
        for candidate in candidates:
            if candidate not in self.nodes:
                return candidate
        number = 2
        while f"{base}-{number}" in self.nodes:
            number += 1
        return f"{base}-{number}"

    def place(self, key: str, node_ids: list[str], review: bool = False) -> None:
        self.assignments[key] = Assignment(sorted(dict.fromkeys(node_ids)), review)

    def move_members(self, source: str, target: str) -> None:
        for assignment in self.assignments.values():
            if source in assignment.nodes:
                assignment.nodes = sorted(
                    {target if node == source else node for node in assignment.nodes}
                )

    def merge(self, absorbed: str, survivor: str) -> None:
        if absorbed == survivor or absorbed not in self.nodes or survivor not in self.nodes:
            return
        gone, kept = self.nodes[absorbed], self.nodes[survivor]
        self.move_members(absorbed, survivor)
        for child in self.children(absorbed):
            child.parent = survivor
        kept.match_names = sorted({*kept.match_names, *gone.match_names, gone.name})
        kept.synonyms = list(dict.fromkeys([*kept.synonyms, gone.name, *gone.synonyms]))
        del self.nodes[absorbed]

    def remove(self, node_id: str) -> None:
        """Deletes a node: its children and sections go up to its parent, marked for review."""
        node = self.nodes.pop(node_id)
        for child in self.children(node_id):
            child.parent = node.parent
        for key, assignment in list(self.assignments.items()):
            if node_id in assignment.nodes:
                rest = [n for n in assignment.nodes if n != node_id]
                if node.parent:
                    self.place(key, [*rest, node.parent], review=not rest or assignment.review)
                elif rest:
                    self.place(key, rest, assignment.review)
                else:
                    del self.assignments[key]


@dataclass
class OwnerEdits:
    """The owner's corrections: fixed, re-applied on every rebuild (BR-3)."""

    renamed: dict[str, str] = field(default_factory=dict)
    merged: dict[str, dict[str, str]] = field(default_factory=dict)  # id -> {into, name}
    deleted: dict[str, str] = field(default_factory=dict)  # id -> name
    moved: dict[str, str] = field(default_factory=dict)  # id -> parent id
    pinned: list[str] = field(default_factory=list)

    @staticmethod
    def load(layout: MapLayout) -> "OwnerEdits":
        data = read_json(layout.owner_edits_file, default={}) or {}
        return OwnerEdits(**{k: v for k, v in data.items() if k in OwnerEdits.__annotations__})

    def save(self, layout: MapLayout) -> None:
        write_json(layout.owner_edits_file, asdict(self))

    def resolve(self, node_id: str) -> str | None:
        """Where a node id lives now: through merges, None once deleted."""
        seen = set()
        while node_id in self.merged and node_id not in seen:
            seen.add(node_id)
            node_id = self.merged[node_id]["into"]
        return None if node_id in self.deleted else node_id

    def target_of_name(self, name: str) -> tuple[str, str | None] | None:
        """A proposed name the owner already decided on: ("deleted", None) or ("merged", id)."""
        folded = fold(name)
        for node_id, old in self.deleted.items():
            if fold(old) == folded:
                return ("deleted", node_id)
        for node_id, merge in self.merged.items():
            if fold(merge["name"]) == folded:
                return ("merged", self.resolve(node_id))
        return None


def apply_owner_edits(tree: Tree, edits: OwnerEdits) -> None:
    for absorbed in edits.merged:
        survivor = edits.resolve(absorbed)
        if survivor and absorbed in tree.nodes and survivor in tree.nodes:
            tree.merge(absorbed, survivor)
    for node_id in edits.deleted:
        if node_id in tree.nodes and tree.nodes[node_id].parent is not None:
            tree.remove(node_id)
    for node_id, parent in edits.moved.items():
        if (
            node_id in tree.nodes
            and parent in tree.nodes
            and node_id not in _ancestry(tree, parent)
        ):
            tree.nodes[node_id].parent = parent
    for node_id, name in edits.renamed.items():
        if node_id in tree.nodes:
            node = tree.nodes[node_id]
            if node.name != name:
                node.match_names = sorted({*node.match_names, node.name})
                node.name = name


def _ancestry(tree: Tree, node_id: str) -> set[str]:
    out, current = set(), tree.nodes.get(node_id)
    while current:
        out.add(current.id)
        current = tree.nodes.get(current.parent) if current.parent else None
    return out


def concept_roots(topic: Topic) -> list[Node]:
    folder = topic.dir / "wiki" / "concepts"
    roots = []
    for page in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        data = split_frontmatter(page.read_text(encoding="utf-8")).data
        title = str(data.get("title") or page.stem)
        aliases = [str(alias) for alias in data.get("aliases") or [] if alias]
        roots.append(
            Node(
                id=slugify(title),
                name=title,
                criterion=str(data.get("criterion") or ""),
                synonyms=aliases,
                concept=page.relative_to(topic.dir).as_posix(),
                match_names=[title],
            )
        )
    return roots


COLLECTION_ORIGIN = "collection"


def collection_root(topic: Topic) -> Node:
    """The root of a collection with no concept: the collection itself, its id stable (the
    slug of its title, kept in `tree.json` once made)."""
    return Node(
        id=slugify(topic.title) or slugify(topic.slug),
        name=topic.title,
        description=f"Tudo o que o acervo {topic.title} reúne",
        criterion=f"Qualquer trecho do acervo {topic.title}",
        origin=COLLECTION_ORIGIN,
        match_names=[topic.title],
    )


@dataclass
class BuildReport:
    sections: int = 0
    assigned_now: int = 0
    review: int = 0
    unplaced: list[str] = field(default_factory=list)
    splits: int = 0
    merges: int = 0
    nodes: int = 0
    # Placement batches the model never answered (every retry failed): a retry that answered
    # is not a failure.
    failed_calls: int = 0
    # Batches the provider never answered at all (an outage): no fault of the sources.
    unavailable_calls: int = 0
    # The sections of those batches, left out of the tree (never sent to review on a guess).
    failed_keys: set[str] = field(default_factory=set)
    unavailable_keys: set[str] = field(default_factory=set)


# A split answered that took nothing from the node: it cannot be split, as much as a pinned one.
SPLIT_NO_EFFECT = "no-effect"


def splittable(tree: Tree, edits: OwnerEdits, node_id: str, min_size: int = MIN_SIZE) -> bool:
    """Whether a node may be split by itself: not pinned by the owner, above `MAX_DEPTH`, and
    with sections enough for two children of the minimum size."""
    return (
        node_id in tree.nodes
        and node_id not in edits.pinned
        and tree.depth(node_id) < MAX_DEPTH
        and len(tree.confirmed(node_id)) >= 2 * min_size
    )


@dataclass
class SplitOutcome:
    split: dict[str, list[str]] = field(default_factory=dict)
    unsplittable: dict[str, str] = field(default_factory=dict)
    # The split's call failed: an outage (asked again next run, never counted) or an answer
    # with nothing usable (the node's failure, counted like any dossier that does not close).
    unavailable: dict[str, str] = field(default_factory=dict)
    failed: dict[str, str] = field(default_factory=dict)


# An assignment cut at its output budget is asked again once with more room.
ASSIGN_TOKENS = 6_000
ASSIGN_TOKENS_MAX = 16_000


class TreeBuilder:
    def __init__(
        self,
        topic: Topic,
        ledger: Ledger,
        queue: ReviewQueue,
        *,
        min_size: int = MIN_SIZE,
        max_size: int = MAX_SIZE,
        seed: int = 0,
        checkpoint_every: int = 0,
        workers: int = 1,
        only: Iterable[str] | None = None,
    ) -> None:
        self.topic = topic
        # The update places only its own sources' sections (KBC-142): another source's sections
        # out of the tree (one that gave up, one an outage left out) are never paid for here.
        self.only = set(only) if only is not None else None
        # Placement batches asked at once (the backfill's --workers); answers apply in order.
        self.workers = max(1, workers)
        # Saves the tree every n batches of the first placement, so a long build stopped by a
        # usage limit resumes with what it placed (KBC-143 BR-4); 0 saves only at the end.
        self.checkpoint_every = checkpoint_every
        self.layout = MapLayout(topic)
        self.ledger = ledger
        self.queue = queue
        self.min_size = min_size
        self.max_size = max_size
        self.rng = random.Random(seed)  # noqa: S311 (reproducible sampling, not security)
        self.tree = Tree.load(self.layout)
        self.edits = OwnerEdits.load(self.layout)
        self.sections: dict[str, SectionRef] = {}
        self.report = BuildReport()
        self._folded: dict[str, str] = {}
        self._bodies: dict[str, bytes] = {}
        self.refine_error: ProviderError | None = None

    # ---- the build -------------------------------------------------------------------------

    def build(self) -> BuildReport:
        self.sections = load_sections(self.layout)
        self.report.sections = len(self.sections)
        self._sync_roots()
        apply_owner_edits(self.tree, self.edits)
        self._clean_assignments()
        pending = [
            key
            for key in self.sections
            if key not in self.tree.assignments and (self.only is None or key in self.only)
        ]
        self.report.assigned_now = len(pending)
        self._assign(
            pending, [node.id for node in self.tree.nodes.values()], fallback=None, checkpoint=True
        )
        try:
            self._refine_all()
        except (UsageLimit, BudgetExceeded):
            # Every split already applied leaves each section placed: a pause keeps them, so
            # the run after it goes on from there instead of splitting everything again.
            self.tree.save(self.layout)
            raise
        self._enforce_min_size()
        apply_owner_edits(self.tree, self.edits)
        self._filter_synonyms()
        self.report.review = sum(1 for a in self.tree.assignments.values() if a.review)
        self.report.nodes = len(self.tree.nodes)
        self.tree.save(self.layout)
        return self.report

    def _sync_roots(self) -> None:
        concepts = concept_roots(self.topic)
        for root in concepts:
            existing = self.tree.nodes.get(root.id)
            if existing is None:
                self.tree.nodes[root.id] = root
            else:
                existing.concept = root.concept
                existing.criterion = existing.criterion or root.criterion
                existing.synonyms = list(dict.fromkeys([*existing.synonyms, *root.synonyms]))
        if not concepts and not self.tree.roots():
            root = collection_root(self.topic)
            self.tree.nodes[root.id] = root

    def _clean_assignments(self) -> None:
        for key in list(self.tree.assignments):
            assignment = self.tree.assignments[key]
            if key not in self.sections:
                del self.tree.assignments[key]
                continue
            nodes = [self.edits.resolve(n) for n in assignment.nodes]
            nodes = [n for n in nodes if n and n in self.tree.nodes]
            if nodes:
                self.tree.place(key, nodes, assignment.review)
            else:
                del self.tree.assignments[key]

    # ---- placing sections ------------------------------------------------------------------

    def _catalog(self, node_ids: Iterable[str]) -> list[dict[str, Any]]:
        return [
            {
                "id": node.id,
                "path": self.tree.path(node.id),
                "description": node.description,
                "criterion": node.criterion,
                "synonyms": node.synonyms[:12],
            }
            for node in (self.tree.nodes[i] for i in node_ids)
        ]

    def _assign(
        self, keys: list[str], candidates: list[str], fallback: str | None, checkpoint: bool = False
    ) -> None:
        """Places sections among `candidates`; what fits none goes to review on the closest
        candidate (or `fallback`), with a proposal in the queue."""
        if not keys or not candidates:
            for key in keys:
                self._unplaced(key, fallback, None)
            return
        if len(candidates) == 1 and self.tree.nodes[candidates[0]].origin == COLLECTION_ORIGIN:
            # The collection itself holds every one of its sections: no model to ask.
            for key in keys:
                self.tree.place(key, candidates)
            return
        allowed = set(candidates)
        batches = [
            keys[start : start + ASSIGN_BATCH] for start in range(0, len(keys), ASSIGN_BATCH)
        ]
        placed_before = len(self.tree.assignments)
        for number, (batch, answers) in enumerate(self._answers(batches, candidates), start=1):
            due = checkpoint and self.checkpoint_every and number % self.checkpoint_every == 0
            # Only once something was placed: a run that placed nothing leaves the file as it was.
            if due and len(self.tree.assignments) != placed_before:
                self.tree.save(self.layout)
                placed_before = len(self.tree.assignments)
            for key in batch:
                if (
                    key not in answers
                    and key in self.report.failed_keys | self.report.unavailable_keys
                ):
                    continue  # its batch never got a usable answer: left as it was
                answer = answers.get(key) or {}
                chosen = [self.edits.resolve(str(i)) for i in answer.get("subjects") or []]
                chosen = [i for i in chosen if i in allowed]
                if chosen:
                    self.tree.place(key, chosen)
                    continue
                closest = self.edits.resolve(str(answer.get("closest") or ""))
                proposal = (
                    answer.get("proposal") if isinstance(answer.get("proposal"), dict) else None
                )
                self._unplaced(key, closest if closest in allowed else fallback, proposal)

    def _answers(
        self, batches: list[list[str]], candidates: list[str]
    ) -> Iterator[tuple[list[str], dict[str, dict[str, Any]]]]:
        """Each batch with its answers, in order; with workers, asked `workers` at a time, and
        a usage limit or the budget surfaces only after the batches before it were applied."""
        if self.workers <= 1:
            for batch in batches:
                yield batch, self._ask_assign(batch, candidates)
            return
        with ThreadPoolExecutor(max_workers=self.workers) as pool:
            futures = [pool.submit(self._ask_assign, batch, candidates) for batch in batches]
            try:
                for batch, future in zip(batches, futures, strict=True):
                    yield batch, future.result()
            finally:
                for future in futures:
                    future.cancel()

    def _ask_assign(self, batch: list[str], candidates: list[str]) -> dict[str, dict[str, Any]]:
        answers: dict[str, dict[str, Any]] = {}
        missing = list(batch)
        errors = 0
        outages = 0
        max_tokens = ASSIGN_TOKENS
        for _attempt in range(2):
            payload = {
                "subjects": self._catalog(candidates),
                "sections": [self.sections[key].brief() for key in missing],
            }
            try:
                reply = self.ledger.ask_json(
                    Request("assign", SYSTEM, ASSIGN_INSTRUCTIONS, payload, max_tokens=max_tokens)
                )
            except UsageLimit:
                raise
            except ProviderUnavailable:
                outages += 1
                continue
            except TruncatedAnswer:
                errors += 1
                max_tokens = ASSIGN_TOKENS_MAX  # the second try gets room for the whole batch
                continue
            except ProviderError:
                errors += 1
                continue
            for item in reply.get("assignments") or []:
                if isinstance(item, dict) and item.get("key") in missing:
                    answers[item["key"]] = item
            missing = [key for key in missing if key not in answers]
            if not missing:
                break
        if outages and outages + errors == 2:
            self.report.unavailable_calls += 1
            self.report.unavailable_keys.update(missing)
        elif errors == 2:
            self.report.failed_calls += 1
            self.report.failed_keys.update(missing)
        return answers

    def _unplaced(self, key: str, closest: str | None, proposal: dict[str, Any] | None) -> None:
        name = str((proposal or {}).get("name") or "").strip()
        if closest:
            self.tree.place(key, [closest], review=True)
        else:
            self.tree.assignments.pop(key, None)
            self.report.unplaced.append(key)
        queue_key = f"{slugify(name) if name else 'sem-nome'}@{closest or '-'}"
        current = next(
            (item for item in self.queue.items("node") if item["key"] == f"node:{queue_key}"), None
        )
        sections = sorted({*(current or {}).get("sections", []), key})
        self.queue.put(
            "node",
            queue_key,
            name=name or None,
            parent=closest,
            description=str((proposal or {}).get("description") or ""),
            criterion=str((proposal or {}).get("criterion") or ""),
            synonyms=[str(s) for s in (proposal or {}).get("synonyms") or []],
            sections=sections,
        )

    # ---- splitting and merging -------------------------------------------------------------

    def _refine_all(self) -> None:
        """Splits what grew too large, level by level from the roots: the splits of one level
        are asked `workers` at a time (each touches only its own node), then applied in order."""
        level = [node.id for node in self.tree.roots()]
        while level:
            due = [node_id for node_id in level if self._due_split(node_id)]
            payloads = [self._refine_payload(n, self.tree.confirmed(n)) for n in due]
            replies = self._refine_replies(payloads)
            try:
                for node_id in level:
                    reply = next(replies)[0] if node_id in due else None
                    if node_id not in self.tree.nodes:
                        continue
                    members = self.tree.confirmed(node_id)
                    kids = self.tree.children(node_id)
                    if node_id in due:
                        self._apply_split(node_id, members, reply)
                    elif kids and members:
                        # New sections that landed on a parent go down to its children.
                        self._assign(members, [k.id for k in kids], fallback=node_id)
            finally:
                replies.close()
            level = [
                child.id
                for node_id in level
                if node_id in self.tree.nodes
                for child in self.tree.children(node_id)
            ]

    def _due_split(self, node_id: str) -> bool:
        if node_id not in self.tree.nodes or self.tree.depth(node_id) >= MAX_DEPTH:
            return False
        members = self.tree.confirmed(node_id)
        is_root = self.tree.nodes[node_id].parent is None
        first_split = not self.tree.children(node_id) and is_root
        first_split = first_split and len(members) >= 2 * self.min_size
        return self._grew_past_limit(node_id, members) or first_split

    def _refine_replies(
        self, payloads: list[dict[str, Any]]
    ) -> Iterator[tuple[dict[str, Any] | None, ProviderError | None]]:
        """Each split's answer, in order (see `_answers`)."""
        if self.workers <= 1:
            for payload in payloads:
                yield self._refine_reply(payload)
            return
        with ThreadPoolExecutor(max_workers=self.workers) as pool:
            futures = [pool.submit(self._refine_reply, payload) for payload in payloads]
            try:
                for future in futures:
                    yield future.result()
            finally:
                for future in futures:
                    future.cancel()

    def _grew_past_limit(self, node_id: str, members: list[str]) -> bool:
        """Over `max_size`, not pinned by the owner, and, in an update, holding some of its own
        sections: a node the update never touched is not split at the job's expense."""
        if len(members) <= self.max_size or node_id in self.edits.pinned:
            return False
        return self.only is None or not self.only.isdisjoint(members)

    def splittable(self, node_id: str) -> bool:
        """Whether a node may be split by itself (see `splittable`)."""
        return splittable(self.tree, self.edits, node_id, self.min_size)

    def split_nodes(self, node_ids: Iterable[str]) -> "SplitOutcome":
        """Splits the nodes whose dossier did not fit in the model's answer (KBC-197), whatever
        their size, aiming at half of each node's sections per child. Says, per node, whether
        it was split (with its children now), cannot be split (pinned, at `MAX_DEPTH`, too few
        sections, or a split answered that took nothing from it), or whether the split's call
        failed (an outage, or an answer with nothing usable), which proves nothing about the
        node. The tree is saved, also when a usage limit or the budget stops it halfway (every
        section is still placed)."""
        self.sections = load_sections(self.layout)
        outcome = SplitOutcome()
        try:
            for node_id in node_ids:
                if not self.splittable(node_id):
                    outcome.unsplittable[node_id] = "cannot be split"
                    continue
                members = self.tree.confirmed(node_id)
                most = max(self.min_size, min(self.max_size, len(members) // 2))
                self.refine_error = None
                self._split(node_id, members, most=most)
                if node_id in self.tree.nodes and len(self.tree.confirmed(node_id)) < len(members):
                    outcome.split[node_id] = [child.id for child in self.tree.children(node_id)]
                elif isinstance(self.refine_error, ProviderUnavailable):
                    outcome.unavailable[node_id] = f"the split did not answer: {self.refine_error}"
                elif self.refine_error is not None:
                    outcome.failed[node_id] = f"the split failed: {self.refine_error}"
                else:
                    outcome.unsplittable[node_id] = SPLIT_NO_EFFECT
        finally:
            self._filter_synonyms([kid for kids in outcome.split.values() for kid in kids])
            self.tree.save(self.layout)
        return outcome

    def _split(self, node_id: str, members: list[str], most: int | None = None) -> None:
        reply = self._ask_refine(self._refine_payload(node_id, members, most))
        self._apply_split(node_id, members, reply)

    def _refine_payload(
        self, node_id: str, members: list[str], most: int | None = None
    ) -> dict[str, Any]:
        node = self.tree.nodes[node_id]
        sample = members
        if len(members) > REFINE_SAMPLE:
            sample = sorted(self.rng.sample(members, REFINE_SAMPLE))
        return {
            "subject": {
                "name": node.name,
                "description": node.description,
                "criterion": node.criterion,
            },
            "existing_children": [child.name for child in self.tree.children(node_id)],
            "min": self.min_size,
            "max": most or self.max_size,
            "sections": [self.sections[key].brief() for key in sample],
        }

    def _apply_split(self, node_id: str, members: list[str], reply: dict[str, Any] | None) -> None:
        if reply is None:
            return
        groups = [g for g in reply.get("children") or [] if isinstance(g, dict) and g.get("name")]
        if len(groups) < 2:
            return
        member_set = set(members)
        created: list[str] = []
        given: dict[str, set[str]] = {}
        for group in groups:
            child_id = self._child_for(node_id, group)
            if child_id is None:
                continue
            if child_id not in created:
                created.append(child_id)
            keys = {str(k) for k in group.get("sections") or []} & member_set
            for key in keys:
                given.setdefault(key, set()).add(child_id)
        if len(created) < 2:
            for child_id in created:
                if not self.tree.members(child_id) and not self.tree.children(child_id):
                    del self.tree.nodes[child_id]
            return
        self.report.splits += 1
        for key, child_ids in given.items():
            others = [n for n in self.tree.assignments[key].nodes if n != node_id]
            self.tree.place(key, [*others, *child_ids])
        rest = [key for key in members if key not in given]
        self._assign(rest, created, fallback=node_id)
        self._merge_small(node_id)

    def _ask_refine(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        """The split's groups, or None when the model fails (the node stays as it is, and
        `refine_error` says why)."""
        reply, self.refine_error = self._refine_reply(payload)
        return reply

    def _refine_reply(
        self, payload: dict[str, Any]
    ) -> tuple[dict[str, Any] | None, ProviderError | None]:
        """The split's groups and no error, or None and why the model failed."""
        error: ProviderError | None = None
        for max_tokens in (REFINE_TOKENS, REFINE_TOKENS_MAX):
            try:
                reply = self.ledger.ask_json(
                    Request("refine", SYSTEM, REFINE_INSTRUCTIONS, payload, max_tokens=max_tokens)
                )
            except UsageLimit:
                raise
            except TruncatedAnswer as err:
                error = err
                continue  # many sections: once more with room for every group
            except ProviderError as err:
                return None, err
            return reply, None  # a later try answered: an earlier cut is no failure
        return None, error

    def _child_for(self, parent: str, group: dict[str, Any]) -> str | None:
        name = str(group["name"]).strip()
        decided = self.edits.target_of_name(name)
        if decided and decided[0] == "deleted":
            return None
        if decided and decided[0] == "merged" and decided[1] in self.tree.nodes:
            return decided[1]
        folded = fold(name)
        for child in self.tree.children(parent):
            if folded in {fold(n) for n in [child.name, *child.match_names]}:
                return child.id
        node = Node(
            id=self.tree.new_id(name, parent),
            name=name,
            description=str(group.get("description") or ""),
            criterion=str(group.get("criterion") or ""),
            synonyms=[str(s) for s in group.get("synonyms") or [] if str(s).strip()],
            parent=parent,
            match_names=[name],
        )
        self.tree.nodes[node.id] = node
        return node.id

    def _merge_small(self, parent: str) -> None:
        while True:
            kids = [k for k in self.tree.children(parent) if k.id not in self.edits.pinned]
            small = [k for k in kids if len(self.tree.total(k.id)) < self.min_size]
            siblings = self.tree.children(parent)
            if not small or len(siblings) < 2:
                break
            victim = min(small, key=lambda k: (len(self.tree.total(k.id)), k.id))
            others = [s for s in siblings if s.id != victim.id]
            survivor = max(others, key=lambda s: (len(self.tree.total(s.id)), s.id))
            self.tree.merge(victim.id, survivor.id)
            self.report.merges += 1
        kids = self.tree.children(parent)
        if len(kids) == 1 and kids[0].id not in self.edits.pinned:
            only = kids[0]
            for child in self.tree.children(only.id):
                child.parent = parent
            self.tree.move_members(only.id, parent)
            del self.tree.nodes[only.id]

    def _enforce_min_size(self) -> None:
        for node in list(self.tree.nodes.values()):
            if node.id in self.tree.nodes and node.parent is None:
                self._merge_small(node.id)
        for node in list(self.tree.nodes.values()):
            if node.id in self.tree.nodes and node.parent is not None:
                self._merge_small(node.id)

    # ---- synonyms --------------------------------------------------------------------------

    def _folded_text(self, key: str) -> str:
        if key not in self._folded:
            ref = self.sections[key]
            self._folded[key] = fold(ref.text() + "\n" + self._body_slice(ref))
        return self._folded[key]

    def _body_slice(self, ref: SectionRef) -> str:
        if ref.doc not in self._bodies:
            try:
                self._bodies[ref.doc] = self.topic.read(ref.doc).body.encode("utf-16-le")
            except OSError:
                self._bodies[ref.doc] = b""
        encoded = self._bodies[ref.doc]
        return encoded[ref.start * 2 : ref.end * 2].decode("utf-16-le", errors="ignore")

    def _filter_synonyms(self, node_ids: Iterable[str] | None = None) -> None:
        chosen = self.tree.nodes if node_ids is None else set(node_ids)
        for node in (n for n in self.tree.nodes.values() if n.id in chosen):
            keys = sorted(self.tree.total(node.id))
            kept = []
            for synonym in dict.fromkeys(s.strip() for s in node.synonyms if s.strip()):
                if fold(synonym) == fold(node.name):
                    continue
                if any(contains_folded(self._folded_text(key), synonym) for key in keys):
                    kept.append(synonym)
            node.synonyms = kept


def apply_corrections(
    topic: Topic, corrections: list[dict[str, Any]]
) -> tuple[list[str], list[str]]:
    """Applies the owner's corrections to the tree and fixes them for every rebuild (FR-2).

    Returns (done, refused): each a list of human-readable lines.
    """
    layout = MapLayout(topic)
    tree = Tree.load(layout)
    edits = OwnerEdits.load(layout)
    done: list[str] = []
    refused: list[str] = []
    for index, raw in enumerate(corrections, start=1):
        if not isinstance(raw, dict) or len(raw) != 1:
            refused.append(f"#{index}: each correction is one of rename/merge/move/delete/pin")
            continue
        ((op, args),) = raw.items()
        args = args if isinstance(args, dict) else {"node": args}
        try:
            done.append(_correct(tree, edits, op, args))
        except ValueError as err:
            refused.append(f"#{index} {op}: {err}")
    tree.save(layout)
    edits.save(layout)
    return done, refused


def _need(tree: Tree, node_id: Any) -> str:
    if not isinstance(node_id, str) or node_id not in tree.nodes:
        raise ValueError(f"no node {node_id!r}")
    return node_id


def _correct(tree: Tree, edits: OwnerEdits, op: str, args: dict[str, Any]) -> str:
    if op == "rename":
        node_id = _need(tree, args.get("node"))
        name = str(args.get("name") or "").strip()
        if not name:
            raise ValueError("a new name is required")
        edits.renamed[node_id] = name
        apply_owner_edits(tree, OwnerEdits(renamed={node_id: name}))
        return f"renamed {node_id} to {name!r}"
    if op == "merge":
        nodes = [_need(tree, n) for n in args.get("nodes") or []]
        into = _need(tree, args.get("into") or (nodes[0] if nodes else None))
        absorbed = [n for n in nodes if n != into]
        if not absorbed:
            raise ValueError("name at least two nodes")
        for node_id in absorbed:
            edits.merged[node_id] = {"into": into, "name": tree.nodes[node_id].name}
            tree.merge(node_id, into)
        return f"merged {', '.join(absorbed)} into {into}"
    if op == "move":
        node_id = _need(tree, args.get("node"))
        parent = _need(tree, args.get("parent"))
        if node_id in _ancestry(tree, parent):
            raise ValueError(f"{parent} is inside {node_id}")
        edits.moved[node_id] = parent
        tree.nodes[node_id].parent = parent
        return f"moved {node_id} under {parent}"
    if op == "delete":
        node_id = _need(tree, args.get("node"))
        if tree.nodes[node_id].parent is None:
            raise ValueError("a root is a kb concept: change it with kb, not here")
        edits.deleted[node_id] = tree.nodes[node_id].name
        tree.remove(node_id)
        return f"deleted {node_id} (its sections went up for review)"
    if op == "pin":
        node_id = _need(tree, args.get("node"))
        if node_id not in edits.pinned:
            edits.pinned.append(node_id)
        return f"pinned {node_id}"
    raise ValueError("unknown correction (rename, merge, move, delete, pin)")
