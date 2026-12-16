"""KBC-139: each source cut into sections with context, propositions, entities and speaker.

The cut points come from the splitter (headings, time anchors, paragraphs); the model only
chooses which of them to use and annotates each section. Its answer is validated before
anything is written (FR-3): positions on block edges inside the window, contiguous coverage
from the window's first to its last character, every heading honoured. One retry per window (an
answer cut at its output budget is first asked again with more room);
a second failure sends the document to the review queue and writes nothing for it.
"""

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from typing import Any

from .authorship import default_speaker, group_of
from .convert.converters import GENERATED_HEADING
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
from .splitter import Block, Window, blocks_of, windows_of
from .textutil import one_line
from .vault import Document, Topic

EXTRACTOR_VERSION = 1
STATUS_OK = "ok"
STATUS_OUT = "fora-do-mapa"
STATUSES = (STATUS_OK, STATUS_OUT)
NO_TEACHING = "sem ensinamento"
# KBC-148 BR-4: a model's description of an image is never the author's teaching.
GENERATED_REASON = "descrição gerada por modelo, não é texto do autor"
ATTEMPTS = 2
# A window's answer cut at its output budget is asked again with twice the room, up to the
# ceiling, before it counts as a failed try: a dense window's propositions outgrow 8,000 tokens.
SECTIONS_TOKENS = 8_000
SECTIONS_TOKENS_MAX = 32_000

SYSTEM = (
    "You index a study collection of Hermetic and esoteric teachings written in Brazilian "
    "Portuguese. You never add knowledge from outside the text you are given."
)

INSTRUCTIONS = """Split the window of a document into sections and annotate each one.

Rules:
- The window is given as numbered blocks with their `start` and `end` positions. A section is a
  run of consecutive blocks: its `start` is the `start` of its first block and its `end` the
  `end` of its last block. Use only those numbers.
- The sections cover the whole window, in order, with no gap and no overlap: the first starts at
  the first block's start, each next one starts where the previous ended, the last ends at the
  last block's end.
- Every position in `must_start_at` (a heading) starts a section.
- Aim for sections of about 1 to 3 pages (1500 to 6000 characters); keep a chapter whole when it
  is short.
- `status` is "ok" for teaching content, or "fora-do-mapa" for parts with no teaching (table of
  contents, index, catalogue card, bibliography, blank or garbled text) with a short `reason`.
- For an "ok" section: `context` is one line saying where it comes from and what it is about;
  `propositions` are the teachings it affirms, short and self-contained, in the document's own
  words when possible, nothing that the section does not say; each proposition has a `speaker`
  (who affirms it: the document's author, or the author it quotes); `entities` are the people,
  works, places and named concepts it mentions; `speaker` is who mainly speaks in the section.
- Write `context` and `propositions` in Portuguese (pt-BR).

Answer: {"sections": [{"start": int, "end": int, "status": "ok"|"fora-do-mapa", "reason": str,
"context": str, "propositions": [{"text": str, "speaker": str}], "entities": [str],
"speaker": str}]}"""


class InvalidSections(Exception):
    """The model's sections cannot be written: the message names the first problem."""


@dataclass(frozen=True)
class DocOutcome:
    doc: str
    state: str  # "written" | "unchanged" | "review" | "empty" | "unavailable"
    detail: str = ""


def _payload(doc: Document, window: Window) -> dict[str, Any]:
    return {
        "document": {
            "id": doc.id,
            "title": doc.title,
            "author": doc.author,
            "author_group": doc.author_group,
        },
        "must_start_at": sorted(window.unit_starts),
        "blocks": [
            {
                "start": block.u16_start,
                "end": block.u16_end,
                **({"heading": block.heading} if block.heading else {}),
                **({"at": block.at} if block.at else {}),
                **({"speaker": block.speaker} if block.speaker else {}),
                "text": block.text.strip(),
            }
            for block in window.blocks
        ],
    }


def _text(value: Any) -> str:
    return one_line(str(value)) if isinstance(value, str | int | float) else ""


def validate_window(window: Window, answer: dict[str, Any], doc: Document) -> list[dict[str, Any]]:
    """The window's sections, normalised, or InvalidSections with the first problem found."""
    raw = answer.get("sections")
    if not isinstance(raw, list) or not raw:
        raise InvalidSections("no sections in the answer")
    starts = {block.u16_start for block in window.blocks}
    ends = {block.u16_end for block in window.blocks}
    expected = window.u16_start
    sections = []
    for item in raw:
        if not isinstance(item, dict):
            raise InvalidSections("a section is not an object")
        start, end = item.get("start"), item.get("end")
        if not isinstance(start, int) or not isinstance(end, int):
            raise InvalidSections("a section has no integer start/end")
        if start < window.u16_start or end > window.u16_end:
            raise InvalidSections(f"section {start}-{end} is outside the window")
        if start != expected:
            raise InvalidSections(f"coverage broken at {expected} (section starts at {start})")
        if start >= end or start not in starts or end not in ends:
            raise InvalidSections(f"section {start}-{end} is not on block edges")
        sections.append(_normalise(item, doc))
        expected = end
    if expected != window.u16_end:
        raise InvalidSections(f"coverage stops at {expected}, the window ends at {window.u16_end}")
    section_starts = {section["start"] for section in sections}
    missing = sorted(window.unit_starts - section_starts)
    if missing:
        raise InvalidSections(f"a heading at {missing[0]} does not start a section")
    return sections


def _normalise(item: dict[str, Any], doc: Document) -> dict[str, Any]:
    status = item.get("status")
    if status not in STATUSES:
        raise InvalidSections(f"unknown status {status!r}")
    fallback = default_speaker(doc.author, doc.author_group)
    speaker = _text(item.get("speaker")) or fallback
    section: dict[str, Any] = {"start": item["start"], "end": item["end"], "status": status}
    if status == STATUS_OUT:
        section["reason"] = _text(item.get("reason")) or NO_TEACHING
        return section
    propositions = []
    for raw in item.get("propositions") or []:
        text = _text(raw.get("text") if isinstance(raw, dict) else raw)
        if not text:
            continue
        said_by = _text(raw.get("speaker")) if isinstance(raw, dict) else ""
        said_by = said_by or speaker
        propositions.append(
            {
                "text": text,
                "speaker": said_by,
                "group": group_of(said_by, doc.author, doc.author_group),
            }
        )
    context = _text(item.get("context"))
    if not propositions or not context:
        # An `ok` with nothing to teach (a title and a "Gravação: …" line, seen with a cheap
        # model): out of the map, the rest of the source mapped; never a failure of the source.
        section["status"] = STATUS_OUT
        section["reason"] = NO_TEACHING
        return section
    entities = sorted({_text(entity) for entity in item.get("entities") or [] if _text(entity)})
    section |= {
        "context": context,
        "propositions": propositions,
        "entities": entities,
        "speaker": {"name": speaker, "group": group_of(speaker, doc.author, doc.author_group)},
    }
    return section


def _decorate(sections: list[dict[str, Any]], blocks: list[Block]) -> list[dict[str, Any]]:
    """Ids, the heading in force and the first time anchor of each section. A heading always
    starts a section (validated), so the heading in force is the last one at or before it."""
    out = []
    for number, section in enumerate(sections, start=1):
        inside = [b for b in blocks if section["start"] <= b.u16_start < section["end"]]
        before = [b for b in blocks if b.u16_start <= section["start"] and b.heading is not None]
        heading = before[-1].heading if before else None
        at = next((block.at for block in inside if block.at), None)
        kept = _out_of_map(section, GENERATED_REASON) if heading == GENERATED_HEADING else section
        out.append(
            {"id": f"s{number:03d}", **kept}
            | ({"heading": heading} if heading else {})
            | ({"at": at} if at else {})
        )
    return out


def _out_of_map(section: dict[str, Any], reason: str) -> dict[str, Any]:
    return {
        "start": section["start"],
        "end": section["end"],
        "status": STATUS_OUT,
        "reason": reason,
    }


def extract_document(
    topic: Topic,
    ledger: Ledger,
    queue: ReviewQueue,
    doc_id: str,
    *,
    force: bool = False,
    window_workers: int = 1,
) -> DocOutcome:
    layout = MapLayout(topic)
    doc = topic.read(doc_id)
    target = layout.sections_file(doc_id)
    previous = read_json(target)
    if (
        not force
        and previous
        and previous.get("body_sha256") == doc.body_sha256
        and previous.get("extractor_version") == EXTRACTOR_VERSION
    ):
        return DocOutcome(doc_id, "unchanged")
    blocks = blocks_of(doc.body)
    partial = _Partial(layout, doc)
    windows = windows_of(blocks)
    results: dict[int, _WindowResult] = {}
    todo: list[int] = []
    for n, window in enumerate(windows):
        done = partial.window(window)
        if done is not None:
            results[n] = _WindowResult(done)
        else:
            todo.append(n)

    def read(n: int) -> _WindowResult:
        result = _read_window(ledger, doc, windows[n])
        if result.sections is not None:
            partial.save(windows[n], result.sections)
        return result

    if window_workers <= 1:
        for n in todo:
            results[n] = read(n)
            if results[n].sections is None:
                break  # one at a time, as before: the source stops at its first bad window
    else:
        results.update(_read_at_once(todo, read, window_workers))
    failed = [results[n] for n in sorted(results) if results[n].sections is None]
    content = [r for r in failed if not r.outage]
    if content:
        problem = content[0].problem
        queue.put("sections", doc_id, doc=doc_id, reason=problem, body_sha256=doc.body_sha256)
        return DocOutcome(doc_id, "review", problem)
    if failed:
        return DocOutcome(doc_id, "unavailable", failed[0].problem)
    sections: list[dict[str, Any]] = []
    for n in range(len(windows)):
        sections.extend(results[n].sections or [])
    queue.drop("sections", doc_id)
    write_json(
        target,
        {
            "format": FORMAT_VERSION,
            "doc": doc_id,
            "title": doc.title,
            "author": doc.author,
            "author_group": doc.author_group,
            "body_sha256": doc.body_sha256,
            "length": blocks[-1].u16_end if blocks else 0,
            "extractor_version": EXTRACTOR_VERSION,
            "provider": ledger.provider.name,
            "extracted_at": now(),
            "sections": _decorate(sections, blocks),
        },
    )
    partial.clear()
    return DocOutcome(doc_id, "written" if blocks else "empty")


@dataclass
class _WindowResult:
    sections: list[dict[str, Any]] | None
    problem: str = ""
    outage: bool = False


def _read_window(ledger: Ledger, doc: Document, window: Window) -> _WindowResult:
    """One window with its tries: its sections, or why not (an outage is no fault of the
    source and nothing for a person). A usage limit or the budget goes up to the run."""
    problem, outage = "", False
    max_tokens, attempt = SECTIONS_TOKENS, 0
    while attempt < ATTEMPTS:
        request = Request("sections", SYSTEM, INSTRUCTIONS, _payload(doc, window), max_tokens)
        try:
            return _WindowResult(validate_window(window, ledger.ask_json(request), doc))
        except UsageLimit:
            raise
        except ProviderUnavailable as err:
            problem, outage = str(err), True
        except TruncatedAnswer as err:
            problem, outage = str(err), False
            if max_tokens < SECTIONS_TOKENS_MAX:
                max_tokens = min(max_tokens * 2, SECTIONS_TOKENS_MAX)
                continue  # more room, not another try
        except (InvalidSections, ProviderError) as err:
            problem, outage = str(err), False
        attempt += 1
    return _WindowResult(None, problem, outage)


def _read_at_once(
    todo: list[int], read: Callable[[int], _WindowResult], workers: int
) -> dict[int, _WindowResult]:
    """The windows of one long source asked at once (KBC-199): each is independent and kept
    as soon as it is valid. A usage limit or the budget lets no new window leave; the ones in
    flight end and are kept, then the stop goes up and the next run resumes."""
    results: dict[int, _WindowResult] = {}
    stop: BaseException | None = None
    halt = threading.Event()

    def one(n: int) -> _WindowResult | None:
        return None if halt.is_set() else read(n)  # nothing new leaves after a stop

    with ThreadPoolExecutor(max_workers=min(workers, max(1, len(todo)))) as pool:
        futures = {pool.submit(one, n): n for n in todo}
        for future in as_completed(futures):
            if future.cancelled():
                continue  # never left: the next run asks it
            try:
                result = future.result()
            except BaseException as err:
                halt.set()
                for other in futures:
                    other.cancel()
                # A usage limit or the budget wins over another window's bug: the run pauses.
                if stop is None or (
                    isinstance(err, (UsageLimit, BudgetExceeded))
                    and not isinstance(stop, (UsageLimit, BudgetExceeded))
                ):
                    stop = err
                continue
            if result is not None:
                results[futures[future]] = result
    if stop is not None:
        raise stop
    return results


def extract_safely(
    topic: Topic,
    ledger: Ledger,
    queue: ReviewQueue,
    doc_id: str,
    *,
    force: bool = False,
    window_workers: int = 1,
) -> DocOutcome:
    """`extract_document`, where one source that breaks in any unforeseen way (a file gone, an
    answer of a shape nobody expected) goes to the review queue with why, and the run goes on
    with the next one. A usage limit or the budget still stops the run: they are not the
    source's fault, and the next run resumes."""
    try:
        return extract_document(
            topic, ledger, queue, doc_id, force=force, window_workers=window_workers
        )
    except (UsageLimit, BudgetExceeded):
        raise
    except Exception as err:
        detail = one_line(f"{type(err).__name__}: {err}")[:300]
        queue.put("sections", doc_id, doc=doc_id, reason=detail)
        return DocOutcome(doc_id, "review", detail)


class _Partial:
    """The windows of a long source already validated, kept until the source is written
    (KBC-143 BR-4): a run stopped by the budget or a usage limit in the middle of a book
    resumes at the next window instead of paying for the done ones again. Keyed by the body
    hash and the extractor version, so a changed source starts over."""

    def __init__(self, layout: MapLayout, doc: Document) -> None:
        self._path = layout.partial_file(doc.id)
        self._stamp = {"body_sha256": doc.body_sha256, "extractor_version": EXTRACTOR_VERSION}
        data = read_json(self._path) or {}
        same = all(data.get(key) == value for key, value in self._stamp.items())
        self._windows: dict[str, list[dict[str, Any]]] = data.get("windows", {}) if same else {}
        self._lock = threading.Lock()  # windows read at once save here at once (KBC-199)

    @staticmethod
    def _key(window: Window) -> str:
        return f"{window.u16_start}-{window.u16_end}"

    def window(self, window: Window) -> list[dict[str, Any]] | None:
        return self._windows.get(self._key(window))

    def save(self, window: Window, sections: list[dict[str, Any]]) -> None:
        with self._lock:
            self._windows[self._key(window)] = sections
            write_json(self._path, {**self._stamp, "windows": dict(self._windows)})

    def clear(self) -> None:
        self._path.unlink(missing_ok=True)
