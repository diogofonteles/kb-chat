"""KBC-143: mapping the collection that already exists, on the Mac, resumable and paused by itself.

- **Steps.** Sections per source, then the tree, then the dossiers, entity pages, index and
  status, each holding the topic's map lock only while it writes (one source at a time for the
  sections), so the transcriber's update can run between them (NFR-1).
- **Resumable (BR-4).** Progress is kept per source in `map/backfill.json`; a source already cut
  is never sent again (its body hash), the windows of a half-cut book are kept
  (`map/partial/`), the tree saves as it places and finished dossiers are skipped.
- **Usage limits (FR-1).** When the subscription CLI reports its usage limit, the run records a
  pause, sleeps until the window opens again and retries the same step.
- **The pilot first (BR-2).** `--pilot` maps a sample (the first sources of one subject) and
  writes `map/pilot-report.md`; the whole collection is refused until the owner approves it.
- **Never production (BR-1).** Nothing here sends anything: the sync sends the map once its
  check passes.
"""

import threading
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Any

from .check import run_check
from .dossier import compile_dossiers
from .entities import compile_entities, write_affects
from .extract import STATUS_OK, extract_safely
from .index_md import write_index
from .layout import FORMAT_VERSION, MapLayout, ReviewQueue, now, read_json, write_json
from .lock import map_lock
from .log import append_log
from .providers import BudgetExceeded, Ledger, Reply, Request, UsageLimit
from .sectionsdb import load_document_sections, load_sections
from .status import MapStatus
from .textutil import fold
from .titles import page_titles
from .tree import Tree, TreeBuilder
from .update import REASON_AWAITS_BACKFILL, REASON_BUILDING
from .vault import Topic

# What a job left waiting for the backfill: resolved when the backfill has placed it.
WAITED = (REASON_BUILDING, REASON_AWAITS_BACKFILL)
PILOT_DOCS = 50
DEFAULT_WAIT_S = 30 * 60
WAIT_MARGIN_S = 60
MAX_WAIT_S = 6 * 3600
MAX_PAUSES = 48
LOCK_WAIT_S = 3600.0
TREE_CHECKPOINT_EVERY = 10
# Sources per worker in one hold of the map lock (`backfill --workers`): few holds, short waits
# for the transcriber's update between them.
SOURCES_PER_HOLD = 8

# Claude Code's aliases: the fastest model cuts sections, the strongest builds the tree and
# writes the dossiers (KBC-143 scope). Codex and OpenRouter keep their own defaults.
TASK_MODELS = {"claude": ("haiku", "opus")}

Sleep = Callable[[float], None]
Say = Callable[[str], None]


class PilotNotApproved(Exception):
    """The whole collection waits for the owner's approval of the pilot (BR-2)."""


class TaskRouter:
    """One provider per kind of task: `sections` to the fast one, the rest to the strong one."""

    def __init__(self, fast: Any, strong: Any) -> None:
        self.fast = fast
        self.strong = strong
        self.name = fast.name

    def ask(self, request: Request) -> Reply:
        return (self.fast if request.task == "sections" else self.strong).ask(request)


@dataclass
class BackfillState:
    layout: MapLayout
    data: dict[str, Any] = field(default_factory=dict)

    @staticmethod
    def load(layout: MapLayout) -> "BackfillState":
        data = read_json(layout.backfill_file, default=None) or {
            "format": FORMAT_VERSION,
            "started_at": now(),
            "docs": {},
            "pauses": [],
            "runs": [],
            "totals": {"calls": 0, "usd": 0.0, "prompt_chars": 0, "seconds": 0.0},
            "pilot": {},
        }
        return BackfillState(layout, data)

    def save(self) -> None:
        self.data["updated_at"] = now()
        write_json(self.layout.backfill_file, self.data)

    @property
    def pilot(self) -> dict[str, Any]:
        return self.data.setdefault("pilot", {})

    def record_doc(self, doc: str, state: str, seconds: float) -> None:
        self.data["docs"][doc] = {"state": state, "at": now(), "seconds": round(seconds, 2)}

    def record_pause(self, stage: str, reason: str, wait_s: float) -> None:
        pause = {"at": now(), "stage": stage, "reason": reason[:200], "wait_s": round(wait_s)}
        self.data["pauses"].append(pause)


def _concepts(data: dict[str, Any]) -> set[str]:
    names = set()
    for raw in data.get("concepts") or []:
        inner = str(raw).strip().strip("[]").split("|")[0]
        names.add(fold(inner.rsplit("/", 1)[-1]))
    return names


def pilot_sample(
    topic: Topic, subject: str | None, count: int, pinned: Sequence[str] = ()
) -> list[str]:
    """The pilot's sources: the `pinned` ones the owner named first, then the first that kb
    classified under `subject` (or the first of the topic), in the catalog's order, up to
    `count`, so a rerun picks the same ones."""
    known = set(topic.documents())
    chosen = [doc for doc in dict.fromkeys(pinned) if doc in known][:count]
    wanted = fold(subject) if subject else None
    for doc in topic.documents():
        if len(chosen) >= count:
            break
        if doc in chosen:
            continue
        if wanted is None or wanted in _concepts(topic.read(doc).data):
            chosen.append(doc)
        if len(chosen) >= count:
            break
    return chosen


def is_mapped(layout: MapLayout, topic: Topic, doc: str) -> bool:
    data = load_document_sections(layout, doc)
    return bool(data) and data.get("body_sha256") == topic.read(doc).body_sha256


class Backfill:
    def __init__(
        self,
        topic: Topic,
        ledger: Ledger,
        *,
        sleep: Sleep = time.sleep,
        say: Say = print,
        max_pauses: int = MAX_PAUSES,
        workers: int = 1,
        window_workers: int = 1,
    ) -> None:
        self.workers = max(1, workers)
        self.window_workers = max(1, window_workers)
        self.topic = topic
        self.layout = MapLayout(topic)
        self.ledger = ledger
        self.sleep = sleep
        self.say = say
        self.max_pauses = max_pauses
        self.state = BackfillState.load(self.layout)
        self.queue = ReviewQueue(self.layout)
        self.pauses_now = 0

    # ---- the run ---------------------------------------------------------------------------

    def run(
        self,
        *,
        pilot: bool,
        subject: str | None,
        pilot_docs: int = PILOT_DOCS,
        pinned: Sequence[str] = (),
        groups: Sequence[str] = (),
    ) -> int:
        started, clock = now(), time.monotonic()
        self.layout.root.mkdir(parents=True, exist_ok=True)
        if pilot:
            docs = self._pilot_docs(subject, pilot_docs, pinned)
            mode = "pilot"
        else:
            if not self.state.pilot.get("approved_at"):
                raise PilotNotApproved(
                    "the whole collection waits for the owner's approval of the pilot: "
                    f"read {self.layout.pilot_report_file} and run `kb-map backfill "
                    f"{self.topic.slug} --approve-pilot`"
                )
            docs = self.topic.documents()
            mode = "full"
            if groups:
                docs, left = self._by_group(docs, set(groups))
                mode = f"full ({', '.join(sorted(groups))})"
        try:
            self._sections(docs)
            if not pilot:
                self._mark_left_out(docs, left if groups else [], groups)
            self._tree()
            nodes = self._subject_nodes(self.state.pilot.get("subject")) if pilot else None
            self._dossiers(nodes)
            problems = self._finish()
        finally:
            self._close_run(mode, started, time.monotonic() - clock)
        summary = (
            f"{mode}: {len(docs)} sources, {len(problems)} check problems, "
            f"{len(self.state.data['pauses'])} pauses so far"
        )
        append_log(self.layout, "map", f"kb-map backfill {summary}", self.ledger.summary())
        if pilot:
            self.state.pilot["finished_at"] = now()
            self.state.save()
            write_pilot_report(self, docs, problems)
            self.say(f"pilot report: {self.layout.pilot_report_file}")
        self.say(f"kb-map backfill {summary} · {self.ledger.summary()}")
        return 0

    def _by_group(self, docs: list[str], groups: set[str]) -> tuple[list[str], list[str]]:
        """The sources of the given author groups first (a budget can map Mestre Laércio's
        teaching before the other authors' books); a source already mapped stays in."""
        chosen: list[str] = []
        left: list[str] = []
        for doc in docs:
            group = str(self.topic.read(doc).data.get("author_group") or "")
            if group in groups or is_mapped(self.layout, self.topic, doc):
                chosen.append(doc)
            else:
                left.append(doc)
        return chosen, left

    def _mark_left_out(self, docs: list[str], left: list[str], groups: Sequence[str]) -> None:
        """`map/status.json`: what this run mapped is no longer pending; the other groups'
        sources are pending until their own run, so the check accepts them (KBC-142 BR-3)."""
        with map_lock(self.topic, LOCK_WAIT_S):
            status = MapStatus.load(self.layout)
            for doc in docs:
                if is_mapped(self.layout, self.topic, doc):
                    status.resolve(doc)
            reason = (
                "o backfill mapeou primeiro o grupo "
                f"{', '.join(sorted(groups))}; esta fonte espera a próxima execução"
            )
            for doc in left:
                status.mark_pending(doc, reason)
            status.save(self.topic)

    def _pilot_docs(self, subject: str | None, count: int, pinned: Sequence[str]) -> list[str]:
        pilot = self.state.pilot
        if pilot.get("docs") and pilot.get("subject") == subject:
            return list(pilot["docs"])
        docs = pilot_sample(self.topic, subject, count, pinned)
        self.state.data["pilot"] = {"subject": subject, "docs": docs, "started_at": now()}
        self.state.save()
        return docs

    # ---- steps -----------------------------------------------------------------------------

    def _sections(self, docs: list[str]) -> None:
        total = len(docs)
        todo = [
            (number, doc)
            for number, doc in enumerate(docs, start=1)
            if not (
                self.state.data["docs"].get(doc, {}).get("state") == "done"
                and is_mapped(self.layout, self.topic, doc)
            )
        ]
        if self.workers > 1:
            size = self.workers * SOURCES_PER_HOLD
            for start in range(0, len(todo), size):
                batch = todo[start : start + size]
                self._retrying("sections", lambda batch=batch: self._batch(batch, total))
            return
        for number, doc in todo:
            begun = time.monotonic()
            outcome = self._retrying("sections", lambda doc=doc: self._extract(doc))
            self._record(number, total, doc, outcome, time.monotonic() - begun)

    def _record(self, number: int, total: int, doc: str, outcome, seconds: float) -> None:
        state = {"written": "done", "unchanged": "done"}.get(outcome.state, outcome.state)
        self.state.record_doc(doc, state, seconds)
        self.state.save()
        detail = f" ({outcome.detail})" if outcome.detail else ""
        self.say(f"[{number}/{total}] {outcome.state:9} {doc}{detail}")

    def _batch(self, batch: list[tuple[int, str]], total: int) -> None:
        """`workers` sources cut at once from a queue: a worker that ends takes the next source,
        so one long book holds one worker, not the others (the model calls are what takes the
        time). One hold of the map lock per batch, so the transcriber's update can run between
        batches (NFR-1). A usage limit or the budget lets no new source leave; the ones in
        flight end and are kept, then the stop goes up and the batch is asked again."""
        halt = threading.Event()

        def cut(doc: str):
            if halt.is_set():
                return None  # never left: the retry asks it
            begun = time.monotonic()
            return (
                extract_safely(
                    self.topic,
                    self.ledger,
                    self.queue,
                    doc,
                    window_workers=self.window_workers,
                ),
                begun,
            )

        stop: BaseException | None = None
        with map_lock(self.topic, LOCK_WAIT_S):
            try:
                with ThreadPoolExecutor(max_workers=min(self.workers, len(batch))) as pool:
                    futures = {pool.submit(cut, doc): (number, doc) for number, doc in batch}
                    for future in as_completed(futures):
                        number, doc = futures[future]
                        try:
                            done = future.result()
                        except (UsageLimit, BudgetExceeded) as err:
                            halt.set()
                            stop = stop or err
                            continue
                        if done is None:
                            continue
                        outcome, begun = done
                        self._record(number, total, doc, outcome, time.monotonic() - begun)
            finally:
                self.queue.save()
        if stop is not None:
            raise stop

    def _extract(self, doc: str):
        with map_lock(self.topic, LOCK_WAIT_S):
            try:
                return extract_safely(
                    self.topic, self.ledger, self.queue, doc, window_workers=self.window_workers
                )
            finally:
                self.queue.save()

    def _tree(self) -> None:
        failures = len(self.ledger.failures)

        def build() -> None:
            with map_lock(self.topic, LOCK_WAIT_S):
                builder = TreeBuilder(
                    self.topic,
                    self.ledger,
                    self.queue,
                    checkpoint_every=TREE_CHECKPOINT_EVERY,
                    workers=self.workers,
                )
                try:
                    report = builder.build()
                finally:
                    self.queue.save()
            self.say(
                f"tree: {report.nodes} nodes, {report.assigned_now} sections placed now, "
                f"{report.review} to review"
            )

        self._retrying("tree", build)
        failed = len(self.ledger.failures) - failures
        if failed:
            self.say(f"tree: {failed} model calls failed (see map/review-queue.json)")

    def _subject_nodes(self, subject: str | None) -> set[str] | None:
        if not subject:
            return None
        tree = Tree.load(self.layout)
        root = next((n for n in tree.roots() if fold(n.name) == fold(subject)), None)
        return set(tree.descendants(root.id)) if root else set()

    def _dossiers(self, nodes: set[str] | None) -> None:
        def compile_all() -> None:
            with map_lock(self.topic, LOCK_WAIT_S):
                try:
                    report = compile_dossiers(
                        self.layout, self.ledger, self.queue, nodes=nodes, workers=self.workers
                    )
                finally:
                    self.queue.save()
            self.say(
                f"dossiers: {len(report.written)} compiled, {len(report.unchanged)} current, "
                f"{len(report.review)} to review"
            )

        self._retrying("dossiers", compile_all)

    def _finish(self) -> list:
        with map_lock(self.topic, LOCK_WAIT_S):
            tree = Tree.load(self.layout)
            refs = load_sections(self.layout)
            titles = page_titles(self.layout, tree)
            _pages, entities = compile_entities(self.layout, refs, tree, titles)
            write_affects(self.layout, refs, titles, entities)
            write_index(self.layout, tree, titles, refs, self.queue)
            status = MapStatus.load(self.layout)
            # What waited for this backfill (a job's source while there was no tree) and is now
            # cut and placed is mapped, in the pilot as in the whole run.
            placed = set(tree.assignments)
            for doc, entry in list(status.pending.items()):
                if entry.get("reason") in WAITED and self._placed(doc, placed):
                    status.resolve(doc)
            status.save(self.topic)
            return run_check(self.topic)

    def _placed(self, doc: str, placed: set[str]) -> bool:
        if doc not in set(self.topic.documents()) or not is_mapped(self.layout, self.topic, doc):
            return False
        data = load_document_sections(self.layout, doc) or {}
        ok = {f"{doc}#{s['id']}" for s in data.get("sections", []) if s.get("status") == STATUS_OK}
        return ok <= placed

    # ---- pauses ----------------------------------------------------------------------------

    def _retrying(self, stage: str, step: Callable[[], Any]) -> Any:
        while True:
            try:
                return step()
            except UsageLimit as limit:
                self._pause(stage, limit)

    def _pause(self, stage: str, limit: UsageLimit) -> None:
        self.pauses_now += 1
        wait = limit.resume_after_s if limit.resume_after_s is not None else DEFAULT_WAIT_S
        wait = min(MAX_WAIT_S, max(0.0, wait) + WAIT_MARGIN_S)
        self.state.record_pause(stage, str(limit), wait)
        self.state.save()
        if self.pauses_now > self.max_pauses:
            raise limit
        self.say(f"paused ({stage}): {limit}; resuming in {round(wait / 60)} min")
        self.sleep(wait)

    def _close_run(self, mode: str, started: str, seconds: float) -> None:
        totals = self.state.data["totals"]
        run = {
            "mode": mode,
            "started_at": started,
            "ended_at": now(),
            "seconds": round(seconds, 1),
            "calls": self.ledger.calls,
            "usd": round(self.ledger.spent_usd, 6),
            "prompt_chars": self.ledger.prompt_chars,
            "provider": self.ledger.provider.name,
            "pauses": self.pauses_now,
        }
        self.state.data["runs"].append(run)
        totals["calls"] += self.ledger.calls
        totals["usd"] = round(totals["usd"] + self.ledger.spent_usd, 6)
        totals["prompt_chars"] += self.ledger.prompt_chars
        totals["seconds"] = round(totals["seconds"] + seconds, 1)
        self.state.save()


# ---- status and reports --------------------------------------------------------------------


@dataclass(frozen=True)
class Progress:
    done: int
    pending: int
    pending_chars: int
    seconds: float
    seconds_per_doc: float | None
    usd: float
    usd_per_char: float | None
    pauses: int
    calls: int

    @property
    def eta_s(self) -> float | None:
        return None if self.seconds_per_doc is None else self.seconds_per_doc * self.pending

    @property
    def usd_left(self) -> float | None:
        if self.usd_per_char is None:
            return None
        return self.usd_per_char * self.pending_chars * 1.5  # the ledger's own margin


def progress(topic: Topic) -> Progress:
    layout = MapLayout(topic)
    state = BackfillState.load(layout).data
    done = pending = pending_chars = 0
    for doc in topic.documents():
        if is_mapped(layout, topic, doc):
            done += 1
        else:
            pending += 1
            pending_chars += len(topic.read(doc).body)
    timed = [d["seconds"] for d in state["docs"].values() if d.get("seconds")]
    totals = state["totals"]
    usd_per_char = totals["usd"] / totals["prompt_chars"] if totals["usd"] > 0 else None
    return Progress(
        done=done,
        pending=pending,
        pending_chars=pending_chars,
        seconds=totals["seconds"],
        seconds_per_doc=sum(timed) / len(timed) if timed else None,
        usd=totals["usd"],
        usd_per_char=usd_per_char,
        pauses=len(state["pauses"]),
        calls=totals["calls"],
    )


def _duration(seconds: float | None) -> str:
    if seconds is None:
        return "sem medida ainda"
    hours, rest = divmod(int(seconds), 3600)
    return f"{hours} h {rest // 60:02d} min"


def status_lines(topic: Topic) -> list[str]:
    p = progress(topic)
    layout = MapLayout(topic)
    state = BackfillState.load(layout).data
    pilot = state.get("pilot") or {}
    usd_left = "sem medida ainda" if p.usd_left is None else f"US$ {p.usd_left:.2f}"
    lines = [
        f"kb-map backfill {topic.slug}",
        f"  fontes mapeadas: {p.done}; pendentes: {p.pending} ({p.pending_chars:,} caracteres)",
        f"  tempo de execução: {_duration(p.seconds)}; chamadas: {p.calls}; US$ {p.usd:.4f}",
        f"  pausas pelo limite de uso: {p.pauses}",
        f"  estimativa do que falta: {_duration(p.eta_s)}; custo: {usd_left}",
    ]
    if pilot:
        approved = pilot.get("approved_at") or "não (kb-map backfill --approve-pilot)"
        lines.append(
            f"  piloto: {len(pilot.get('docs', []))} fontes, assunto "
            f"{pilot.get('subject') or '(todos)'}, terminado: {pilot.get('finished_at') or 'não'}"
            f", aprovado: {approved}"
        )
    for pause in state["pauses"][-3:]:
        lines.append(f"  pausa {pause['at']} ({pause['stage']}): {pause['reason']}")
    return lines


def write_pilot_report(backfill: Backfill, docs: list[str], problems: list) -> None:
    """The pilot's report for the owner (FR-3): time, quota, coverage, the dossier to read."""
    layout, topic = backfill.layout, backfill.topic
    state = backfill.state.data
    run = state["runs"][-1]
    refs = load_sections(layout, only_ok=False)
    pilot_refs = [r for r in refs.values() if r.doc in set(docs)]
    ok = [r for r in pilot_refs if r.status == STATUS_OK]
    tree = Tree.load(layout)
    placed = [r for r in ok if r.key in tree.assignments]
    review = [r for r in placed if tree.assignments[r.key].review]
    subject = state["pilot"].get("subject")
    nodes = backfill._subject_nodes(subject) or set()
    titles = page_titles(layout, tree)
    in_dossiers = set()
    for node_id in nodes:
        in_dossiers |= set((read_json(layout.dossier_file(node_id)) or {}).get("sections", []))
    mapped = sum(1 for d in docs if is_mapped(layout, topic, d))
    lines = [
        f"# Piloto do mapa — {topic.title}",
        "",
        f"Gerado em {now()} por `kb-map backfill --pilot` (KBC-143).",
        "",
        "## Execução",
        "",
        f"- Fontes do piloto: {len(docs)} (assunto: {subject or 'todos'}); mapeadas: {mapped}",
        f"- Tempo: {_duration(run['seconds'])}; pausas pelo limite de uso: {run['pauses']}",
        f"- Cota usada: {run['calls']} chamadas, {run['prompt_chars']:,} caracteres enviados, "
        f"US$ {run['usd']:.4f} ({run['provider']}; na assinatura o valor é nominal)",
        "",
        "## Cobertura",
        "",
        f"- Seções: {len(pilot_refs)} ({len(ok)} com ensinamento, "
        f"{len(pilot_refs) - len(ok)} fora do mapa)",
        f"- Na árvore: {len(placed)} de {len(ok)} ({len(review)} a revisar)",
        f"- Nos dossiês do assunto: {len(in_dossiers & {r.key for r in ok})} seções",
        f"- Problemas do `kb-map check`: {len(problems)} "
        "(no piloto, os nós fora do assunto ainda não têm dossiê)",
        "",
        "## Precisão no gabarito (KBC-138)",
        "",
        "A medida antes e depois vem do gabarito do KBC-138, rodado fora do kb-map: registre "
        "aqui a cobertura e a precisão das respostas sem o mapa e com ele.",
        "",
        "## Para o dono conferir",
        "",
    ]
    for node_id in sorted(nodes, key=tree.path):
        if node_id in titles:
            lines.append(f"- [[{titles[node_id][0]}]] — `{titles[node_id][1]}`")
    lines += [
        "",
        "## Aprovação",
        "",
        f"Aprovado o dossiê, o acervo inteiro começa com `kb-map backfill {topic.slug} "
        f"--approve-pilot` e depois `kb-map backfill {topic.slug}`.",
        "",
    ]
    layout.pilot_report_file.write_text("\n".join(lines), encoding="utf-8")


def approve_pilot(topic: Topic) -> str:
    layout = MapLayout(topic)
    state = BackfillState.load(layout)
    if not state.pilot.get("finished_at"):
        raise PilotNotApproved("there is no finished pilot to approve: run it with --pilot")
    state.pilot["approved_at"] = now()
    state.save()
    append_log(layout, "map", "kb-map backfill: the owner approved the pilot")
    return state.pilot["approved_at"]
