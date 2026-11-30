"""Track documents into the vault, through kb (KBC-099, ADR 0035 §3).

A kb-publish job carries the rendered Markdown of a collection's tracks, and the documents to
take out of it (KBC-100: archived, deleted or moved). On this Mac, under a
lock in the vault, each file is written where the API said (`<vault>/<topic>/raw/media/…`,
never anywhere else), keeping the keys kb already wrote into it, then kb runs the steps a
text gets, over the whole topic: `classify`, `index`, `link`, `index`. kb is reached through
`KbPort`, so tests use a fake kb and no model is ever called by them; `KbCli` is the binary.

After `link` and before the last `index` (and so before the sync), the collection map is updated
for the job's documents (KBC-142 FR-2, ADR 0039), exactly as for a text (BR-5): `kb-map update`
through `MapPort`. It never fails the job: a document it cannot map goes on marked "pending in
the map" (BR-3), which the API reads from the vault, and the next update maps it.

The flags and receipts below are the ones the owner's spike verified on kb 0.0.12
(2026-11-06): `--budget` exists on `classify` and `link` only (`kb index --topic <t>` is
local and refuses it; with `--embed=false` QMD then embeds only this topic); the spend is the
`decisions:` and `generation:` receipt lines; a budget reached leaves documents "undecided"
with exit 0, which is reported as incomplete.
"""

import fcntl
import json
import logging
import os
import re
import shutil
import subprocess
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, TextIO

from .watched import POLL_S, STALL_S, StepEnded, StepStopped, run_watched

# index before link gives link its vector neighbours; the last index makes link's keys
# searchable (spike, item 7).
STEPS = ("classify", "index", "link", "index")
# Only these steps call a model, so only they take `--budget`.
BUDGETED = ("classify", "link")
LOCK_FILE = ".kb-chat-publish.lock"
# The end of kb's output is what tells why it failed; the API keeps 2,000 characters.
OUTPUT_CHARS = 2_000
FACET_KEYS = ("genre", "depth", "relevance", "summary")
# The frontmatter keys the app's renderer writes (track-document.ts `headerOf`, plus every
# `kb_chat_*`): on a rewrite they come from the new render; every other key is kb's and stays.
APP_KEYS = frozenset(
    {
        "title",
        "type",
        "stage",
        "source_kind",
        "source_path",
        "author_group",
        "author",
        "domain",
        "scraped",
        "tags",
    }
)
# The collection map's tool (tools/kb-map, ADR 0039), in this checkout unless KB_MAP_PROJECT says.
KB_MAP_PROJECT = Path(__file__).resolve().parents[3] / "kb-map"
# The map waits this long for a backfill holding it; then the documents go on pending.
MAP_LOCK_WAIT_S = 60
MAP_OUTPUT_CHARS = 500
# A collection's vault folder, as the contract's topic slug (`hermetismo`, `a/b`).
TOPIC = re.compile(r"^[a-z0-9][a-z0-9-]*(/[a-z0-9][a-z0-9-]*)*\Z")
log = logging.getLogger("transcriber")
UNDECIDED_ERROR = "kb left it undecided (budget reached): re-run"


@dataclass(frozen=True)
class KbRun:
    """What one kb step did: whether it exited 0, its output and what its receipts spent."""

    ok: bool
    output: str
    spend_usd: float = 0.0


class KbPort(Protocol):
    def run(self, step: str, topic: str, budget_usd: float) -> KbRun: ...

    def new_topic(self, slug: str, title: str, domain: str) -> KbRun:
        """`kb topic new`: the collection's folder in the vault (KBC-114)."""
        ...

    def refusals(self, topic: str) -> KbRun:
        """What kb refused in the collection and waits for a person, as JSON."""
        ...

    def accept(self, topic: str, item: str) -> KbRun:
        """`kb review accept`: what was refused goes into the collection."""
        ...

    def reject(self, topic: str, item: str) -> KbRun:
        """`kb review reject`: the item is closed and nothing moves."""
        ...


@dataclass(frozen=True)
class MapRun:
    """What one map update did: the documents left pending (with why) and what it spent."""

    pending: dict[str, str]
    output: str = ""
    spend_usd: float = 0.0
    # The catch-up's spend (kb-map's own ceiling, CATCH_UP_MAX_USD): never booked on the job,
    # its documents or an inclusion; only logged.
    catch_up_usd: float = 0.0
    # Real progress (a source mapped or removed, a dossier written anew): decides the wait.
    changed: bool = False
    # Any file of the map written, progress or not: decides the sync (QA R-1).
    wrote: bool = False


class MapPort(Protocol):
    def update(self, topic: str, docs: list[str], budget_usd: float) -> MapRun: ...


class KbStepFailed(Exception):
    """A kb step exited with an error: the job fails with kb's output (AC-4) and what kb
    spent on the way, so it is booked on the media ledger (ADR 0035 §11)."""

    def __init__(self, step: str, output: str, spent: float = 0.0) -> None:
        self.step = step
        self.spent = spent
        # The step's name first and the end of kb's words (why is last): a long output never
        # cuts "kb <step>:" away (KBC-191 review F3).
        head = f"kb {step}: "
        self.output = head + output[-(OUTPUT_CHARS - len(head)) :]
        super().__init__(self.output)


class VaultBusy(Exception):
    """Another publication holds the vault's lock: the job goes back to the queue."""


class UnsafePath(Exception):
    """A document path that would land outside its collection's folder."""


# kb 0.0.12's receipts: "decisions: 6 calls, 0 cache hits, US$ 0.0014" and the same for
# "generation:". The "budget: US$ 0.0003 limit reached" line is the cap, never a spend.
SPEND = re.compile(r"^(?:decisions|generation):.*?US\$\s*([0-9]+(?:\.[0-9]+)?)", re.MULTILINE)
UNDECIDED_DOCUMENTS = re.compile(r"^undecided documents \(\d+[^)]*\):(.*)$", re.MULTILINE)
UNDECIDED_COUNT = re.compile(r"^undecided:\s*[1-9]", re.MULTILINE)


def spend_of(output: str) -> float:
    """What one kb step spent, from its receipt lines."""
    return sum(float(found) for found in SPEND.findall(output))


def review_item_of(output: str, document: str) -> str | None:
    """The refused document's item in `kb review --format json` (kb's notes may follow it)."""
    start = output.find("{")
    if start < 0:
        return None
    try:
        listing, _end = json.JSONDecoder().raw_decode(output[start:])
    except ValueError:
        return None
    for item in listing.get("items") or []:
        if item.get("subject") == document and (item.get("action") or {}).get("quarantined"):
            return str(item["id"])
    return None


# kb holds its lock for a write at a time.
LOCK_TRIES = 60
LOCK_WAIT_S = 0.5
BY_A_PERSON = "a person, in the app"
# What kb writes on what a person took out (`triage_reason`).
REMOVED = "removed_by_person"


LEDGER = "quarantine-ledger.jsonl"


def taken_out_by_person(folder: Path, apart: str) -> bool:
    """kb's own record of its quarantine says a person put it there, and it was not brought back.
    Not the document's `triage_reason`: kb keeps the one it had judged before."""
    ledger = folder / ".decisions" / LEDGER
    if not ledger.is_file():
        return False
    last: dict = {}
    for line in ledger.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        moved = row.get("op") == "move" and row.get("file") == apart
        back = row.get("op") == "restore" and row.get("original") == apart
        if moved or back:
            last = row
    return last.get("op") == "move" and last.get("reason") == REMOVED


def locked_soon(lock: TextIO) -> None:
    for _try in range(LOCK_TRIES):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            time.sleep(LOCK_WAIT_S)
    raise VaultBusy("kb is writing the collection's decisions")


def pending_item_of(review: str, document: str, queue: str) -> str | None:
    """The app's own item that waits for this document in kb's queue, if any."""
    waiting = None
    for line in review.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get("evidence") != BY_A_PERSON:
            continue
        if row.get("subject") == document and row.get("queue") == queue:
            waiting = str(row["id"]) if row.get("status") == "pending" else None
    return waiting


def undecided_in(output: str) -> tuple[set[str], bool]:
    """The documents a step left undecided by name, and whether it left some unnamed."""
    named = {path for line in UNDECIDED_DOCUMENTS.findall(output) for path in line.split()}
    named = {path.strip(",;") for path in named}
    unnamed = bool(UNDECIDED_COUNT.search(output)) and not named
    return named, unnamed


@dataclass
class KbCli:
    """The real kb binary, run in the vault (ADR 0035 §3); never called by the tests."""

    vault: Path
    binary: str = "kb"
    # The kb's AI keys (KBC-117): only in kb's own environment, never in the worker's.
    env: dict[str, str] = field(default_factory=dict, repr=False)
    # QMD's own binary: embeds one collection; without it, kb embeds them all.
    qmd: str | None = None
    # A step runs as long as it works; one stuck this long ends, so the lock and the queue
    # are not held for ever (KBC-190: a fixed 30 min made a long `kb link` start over).
    stall_s: float = STALL_S
    poll_s: float = POLL_S
    _version: str | None = field(default=None, init=False, repr=False, compare=False)

    def command(self, step: str, topic: str, budget_usd: float) -> list[str]:
        if step in BUDGETED:
            return [self.binary, step, topic, "--budget", f"{budget_usd:.4f}"]
        command = [self.binary, step, "--topic", topic]
        return [*command, "--embed=false"] if self._embeds_apart(step) else command

    def run(self, step: str, topic: str, budget_usd: float) -> KbRun:
        done = self._run(self.command(step, topic, budget_usd))
        if not done.ok or not self._embeds_apart(step):
            return done
        # `kb index` embeds every collection's pending documents, not only this one's: after
        # a reconversion that is thousands, and this document would wait an hour for them.
        embedded = self._run([str(self.qmd), "embed", "-c", topic, "--timeout", "0"])
        output = f"{done.output}\n{embedded.output}".strip()
        return KbRun(ok=embedded.ok, output=output, spend_usd=done.spend_usd)

    def _embeds_apart(self, step: str) -> bool:
        return step == "index" and self.qmd is not None

    def topic_command(self, slug: str, title: str, domain: str) -> list[str]:
        """Each value its own argument: a title with spaces or a colon is never split."""
        # `--` ends kb's flags: a title that starts with "-" is still a title.
        return [self.binary, "topic", "new", "--", slug, title, domain]

    def new_topic(self, slug: str, title: str, domain: str) -> KbRun:
        """Scaffolds the folder (kb 0.0.12: local, spends nothing; refuses an existing one)."""
        return self._run(self.topic_command(slug, title, domain))

    def refusals(self, topic: str) -> KbRun:
        return self._run([self.binary, "review", topic, "--queue", "gate", "--format", "json"])

    def reject(self, topic: str, item: str) -> KbRun:
        return self._run([self.binary, "review", "reject", item, "--topic", topic, "--budget", "0"])

    def accept(self, topic: str, item: str) -> KbRun:
        """Local (kb 0.0.12): restoring a document asks no model."""
        command = [self.binary, "review", "accept", item, "--topic", topic, "--budget", "0"]
        return self._run(command)

    def version(self) -> str | None:
        """`kb version`'s first line ("0.0.12 (commit=…)"), for the status; None if it fails."""
        if self._version is None:
            try:
                done = subprocess.run(
                    [self.binary, "version"],
                    env=self._env(),
                    capture_output=True,
                    text=True,
                    timeout=10,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                return None
            lines = done.stdout.strip().splitlines()
            if done.returncode != 0 or not lines:
                return None
            self._version = lines[0][:100]
        return self._version

    def _env(self) -> dict[str, str]:
        return {**os.environ, **self.env}

    def _run(self, command: list[str]) -> KbRun:
        try:
            done = run_watched(
                command,
                cwd=self.vault,
                env=self._env(),
                stall_s=self.stall_s,
                poll_s=self.poll_s,
            )
        except StepStopped:
            # The job stopped (a shutdown, a lost lease): no failure of the step.
            raise
        except StepEnded as err:
            # Stuck: what kb said before (where it was, what it spent) goes with why.
            return KbRun(ok=False, output=err.output, spend_usd=spend_of(err.output))
        output = (done.stdout + done.stderr).strip()
        spend = spend_of(output)
        return KbRun(ok=done.returncode == 0, output=output, spend_usd=spend)


@dataclass
class KbMapCli:
    """`kb-map update` through uv, on this Mac (KBC-142); never called by the tests.

    Any failure of the tool itself (not installed, crashed, timed out) leaves every document of
    the job pending: the map is behind, never wrong, and the publication goes on.
    """

    vault: Path
    uv: str
    project: Path = KB_MAP_PROJECT
    env: dict[str, str] = field(default_factory=dict, repr=False)

    def command(self, topic: str, docs: list[str], budget_usd: float) -> list[str]:
        command = [self.uv, "run", "--quiet", "--project", str(self.project), "kb-map"]
        # --catch-up: after these, whatever the map is behind on (a source an earlier run never
        # recorded, one it left pending), so nothing waits for a person (KBC-142 BR-3).
        command += ["--vault", str(self.vault), "update", topic, "--json", "--catch-up"]
        command += ["--max-usd", f"{budget_usd:.4f}", "--lock-wait", str(MAP_LOCK_WAIT_S)]
        for doc in docs:
            command += ["--doc", doc]
        return command

    def _base(self) -> list[str]:
        return [self.uv, "run", "--quiet", "--project", str(self.project), "kb-map"]

    def behind(self, topic: str) -> bool:
        """`kb-map behind`: whether the map needs a catch-up (no model call). Unknown → no."""
        answer = self._json([*self._base(), "--vault", str(self.vault), "behind", topic])
        return bool(answer and answer.get("behind"))

    def catch_up(self, topic: str) -> MapRun:
        """The idle worker's round (QA F-2): only the bounded catch-up, on its own ceiling."""
        command = [*self._base(), "--vault", str(self.vault), "update", topic, "--json"]
        command += ["--catch-up", "--lock-wait", str(MAP_LOCK_WAIT_S)]
        answer = self._json(command) or {}
        caught = answer.get("catch_up") if isinstance(answer.get("catch_up"), dict) else {}
        # Real progress only (QA U-1): kb-map says it; an older one, a source mapped or removed.
        if isinstance(caught.get("progress"), bool):
            changed = caught["progress"]
        else:
            changed = bool(caught.get("mapped") or caught.get("removed"))
        wrote = caught.get("wrote")
        return MapRun(
            {},
            catch_up_usd=_usd(caught.get("spent_usd")),
            changed=changed,
            wrote=wrote if isinstance(wrote, bool) else changed,
        )

    def _json(self, command: list[str]) -> dict | None:
        try:
            done = run_watched(command, cwd=self.vault, env={**os.environ, **self.env})
        except StepStopped:
            raise
        except (StepEnded, OSError) as err:
            log.warning("kb-map: %s", str(err)[-300:])
            return None
        lines = [line for line in done.stdout.splitlines() if line.startswith("{")]
        try:
            answer = json.loads(lines[-1]) if lines else None
        except json.JSONDecodeError:
            return None
        return answer if isinstance(answer, dict) else None

    def update(self, topic: str, docs: list[str], budget_usd: float) -> MapRun:
        try:
            done = run_watched(
                self.command(topic, docs, budget_usd),
                cwd=self.vault,
                env={**os.environ, **self.env},
            )
        except StepStopped:
            # The job stopped (a shutdown, a lost lease): no failure of the map.
            raise
        except StepEnded as err:
            return all_pending(docs, f"kb-map update was ended: {err.output[-300:]}")
        except OSError as err:
            return all_pending(docs, f"kb-map could not run: {err}")
        return map_run_of(docs, done.returncode, done.stdout, done.stderr)


def all_pending(docs: list[str], why: str) -> MapRun:
    return MapRun({doc: why for doc in docs}, output=why[-MAP_OUTPUT_CHARS:])


def map_run_of(docs: list[str], code: int, stdout: str, stderr: str) -> MapRun:
    """`kb-map update --json`'s answer (exit 0, or 3 when its budget ran out)."""
    lines = stdout.strip().splitlines()
    try:
        result = json.loads(lines[-1]) if lines and code in (0, 3) else None
    except json.JSONDecodeError:
        result = None
    if not isinstance(result, dict):
        return all_pending(docs, f"kb-map update exited {code}: {stderr.strip()[-300:]}")
    pending = {str(d): str(why) for d, why in (result.get("pending") or {}).items()}
    caught = result.get("catch_up") if isinstance(result.get("catch_up"), dict) else {}
    return MapRun(
        pending,
        output=(stdout + stderr).strip()[-MAP_OUTPUT_CHARS:],
        spend_usd=_usd(result.get("spent_usd")),
        catch_up_usd=_usd(caught.get("spent_usd")),
    )


def _usd(value: object) -> float:
    return float(value) if isinstance(value, int | float) else 0.0


def kb_map_or_none(vault: Path, env: dict[str, str] | None = None) -> KbMapCli | None:
    """The map's update when uv and the tool are on this Mac (else documents publish unmapped,
    which the API reads as pending until the map is made)."""
    project = Path(os.environ.get("KB_MAP_PROJECT") or KB_MAP_PROJECT)
    uv = shutil.which("uv")
    if not uv or not (project / "pyproject.toml").is_file():
        return None
    return KbMapCli(vault, uv, project, env=dict(env or {}))


def kb_or_none(vault: str | None, env: dict[str, str] | None = None) -> KbCli | None:
    """kb on this Mac when a vault is configured and the binary is on PATH; else None. `env`
    is the kb's AI keys (KBC-117), for kb's environment only."""
    if not vault or not Path(vault).is_dir():
        return None
    binary = shutil.which("kb")
    if not binary:
        return None
    return KbCli(Path(vault), binary, env=dict(env or {}), qmd=shutil.which("qmd"))


def _scalar(value: str) -> str | int | float:
    text = value.strip().strip('"').strip("'").strip()
    for kind in (int, float):
        try:
            return kind(text)
        except ValueError:
            pass
    return text


def facets_of(markdown: str) -> dict:
    """The kb facets a document has now, read from its frontmatter (no YAML library here)."""
    match = re.match(r"^---\n(.*?)\n---\n", markdown, re.DOTALL)
    if not match:
        return {}
    facets: dict = {}
    lines = match.group(1).splitlines()
    for index, line in enumerate(lines):
        key, _, value = line.partition(":")
        if key in FACET_KEYS and value.strip():
            facets[key] = _scalar(value)
        elif key == "concepts":
            items = []
            for item in lines[index + 1 :]:
                # kb indents its list items by 4 spaces; the app's YAML by 2.
                if not item.lstrip().startswith("- "):
                    break
                items.append(str(_scalar(item.lstrip()[2:])).strip("[]"))
            facets["concepts"] = items
    return facets


FRONTMATTER = re.compile(r"^---\n(.*?\n)---\n", re.DOTALL)
TOP_KEY = re.compile(r"^([A-Za-z_][\w-]*):")


def _blocks(header: str) -> list[tuple[str, str]]:
    """The top-level keys of a frontmatter, each with its lines verbatim (lists included)."""
    blocks: list[tuple[str, str]] = []
    for line in header.splitlines(keepends=True):
        key = TOP_KEY.match(line)
        if key:
            blocks.append((key.group(1), line))
        elif blocks:
            blocks[-1] = (blocks[-1][0], blocks[-1][1] + line)
    return blocks


def _is_apps(key: str) -> bool:
    return key in APP_KEYS or key.startswith("kb_chat_")


def keep_kb_keys(old: str, new: str) -> str:
    """The new render with the keys kb wrote into the old file (spike, item 5).

    kb classify and link skip a document whose body did not change, so a rewrite that only
    drops their keys would lose them for good; when the body changed, kb replaces them.
    """
    old_header, new_header = FRONTMATTER.match(old), FRONTMATTER.match(new)
    if not old_header or not new_header:
        return new
    present = {key for key, _ in _blocks(new_header.group(1))}
    kept = [
        text
        for key, text in _blocks(old_header.group(1))
        if key not in present and not _is_apps(key)
    ]
    if not kept:
        return new
    merged = new_header.group(1) + "".join(
        line if line.endswith("\n") else line + "\n" for line in kept
    )
    return f"---\n{merged}---\n{new[new_header.end() :]}"


@dataclass
class KbPublisher:
    """Writes a job's documents and runs kb over their collection (ADR 0035 §3)."""

    vault: Path
    kb: KbPort
    # The collection map (KBC-142): None when kb-map is not on this Mac.
    map: MapPort | None = None

    def file_of(self, topic: str, path: str) -> Path:
        """Where a document goes: inside `<vault>/<topic>/raw/media`, or nowhere."""
        if not TOPIC.match(topic):
            raise UnsafePath(f"{topic}/{path}")
        vault = self.vault.resolve()
        media = (vault / topic / "raw" / "media").resolve()
        target = (media.parent.parent / path).resolve()
        if vault not in media.parents or media not in target.parents:
            raise UnsafePath(f"{topic}/{path}")
        return target

    def busy(self) -> bool:
        """Whether another publication holds the vault now (the lock is let go at once)."""
        with open(self.vault / LOCK_FILE, "a+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
            fcntl.flock(lock, fcntl.LOCK_UN)
            return False

    @contextmanager
    def locked(self) -> Iterator[None]:
        with open(self.vault / LOCK_FILE, "a+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as err:
                raise VaultBusy("another publication holds the vault") from err
            try:
                yield
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)

    def write(self, topic: str, items: list[dict]) -> list[Path]:
        files = []
        for item in items:
            if item.get("op", "write") != "write":
                continue
            target = self.file_of(topic, item["path"])
            target.parent.mkdir(parents=True, exist_ok=True)
            markdown = item["markdown"]
            if target.exists():
                markdown = keep_kb_keys(target.read_text(encoding="utf-8"), markdown)
            partial = target.with_suffix(".md.partial")
            partial.write_text(markdown, encoding="utf-8")
            os.replace(partial, target)
            files.append(target)
        return files

    def remove(self, topic: str, items: list[dict]) -> None:
        """Takes out the documents the API no longer wants (KBC-100 BR-2): an archived, deleted
        or moved track. A file already gone is fine; the recording's folder goes when empty."""
        for item in items:
            if item.get("op") != "remove":
                continue
            target = self.file_of(topic, item["path"])
            target.unlink(missing_ok=True)
            folder = target.parent
            if folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()

    def quarantine(self, topic: str, document: str) -> None:
        """A document out of the collection (KBC-187): kb moves it to its quarantine, with what
        it needs to bring it back, by an item of its own review queue that says a person did."""
        self._decide(topic, document, queue="remove", action={"reason": REMOVED})

    def restore(self, topic: str, document: str) -> None:
        """And back: by the item kb may have for it, or by one that says a person did."""
        listed = self.kb.refusals(topic)
        if listed.ok and review_item_of(listed.output, document):
            self.accept(topic, document)
            return
        action = {"quarantined": True, "reason": "manual", "stage": "manual"}
        self._decide(topic, document, queue="gate", action=action)

    def _decide(self, topic: str, document: str, *, queue: str, action: dict) -> None:
        item = self._item_for(topic, document, queue=queue, action=action)
        done = self.kb.accept(topic, item)
        if done.ok:
            return
        # Left pending, a bulk `kb review accept` would do later what nobody asks any more.
        # (A `gate` item rejected means "keep it apart" to kb: what failed half-way is set right
        # by the next attempt, which finds the file where it is.)
        self.kb.reject(topic, item)
        raise KbStepFailed("review accept", done.output)

    def _item_for(self, topic: str, document: str, *, queue: str, action: dict) -> str:
        """The person's decision in kb's own queue: the one a crash left there, or a new one."""
        folder = self.vault / topic / ".decisions"
        folder.mkdir(exist_ok=True)
        # kb writes its state under this lock (flock); its queue it only appends to. Taken here,
        # what is added never lands in the middle of one of kb's writes.
        with open(folder / "state.jsonl.lock", "a+") as lock:
            locked_soon(lock)
            review = folder / "review.jsonl"
            # A row cut in the middle of a character is skipped, as kb does.
            text = review.read_text(encoding="utf-8", errors="replace") if review.is_file() else ""
            waiting = pending_item_of(text, document, queue)
            if waiting:
                return waiting
            item = f"rv-{uuid.uuid4().hex[:10]}"
            row = {
                "id": item,
                "queue": queue,
                "purpose": "manual",
                "subject": document,
                "question": "manual",
                "probability": 1,
                "receipt_key": "",
                "evidence": BY_A_PERSON,
                "action": action,
                "status": "pending",
                "created": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            # A file cut half-way has no end of line: the two rows would be lost as one.
            gap = "" if text in ("", None) or text.endswith("\n") else "\n"
            with review.open("a", encoding="utf-8") as rows:
                rows.write(gap + json.dumps(row, ensure_ascii=False) + "\n")
        return item

    def forget(self, topic: str, document: str, queue: str) -> None:
        """The person's decision that waits and is not wanted any more: closed in kb's queue."""
        review = self.vault / topic / ".decisions" / "review.jsonl"
        if not review.is_file():
            return
        text = review.read_text(encoding="utf-8", errors="replace")
        item = pending_item_of(text, document, queue)
        if item:
            self.kb.reject(topic, item)

    def reindex(self, topic: str) -> None:
        """The search index as the collection is now: local, spends nothing."""
        run = self.kb.run("index", topic, 0.0)
        if not run.ok:
            raise KbStepFailed("index", run.output)

    def accept(self, topic: str, document: str) -> None:
        """The document kb refused, back in the collection, by its item in kb's review queue."""
        listed = self.kb.refusals(topic)
        if not listed.ok:
            raise KbStepFailed("review", listed.output)
        item = review_item_of(listed.output, document)
        if item is None:
            # kb's own item is gone (decided in the terminal, or it was a person's removal):
            # a person's decision does the same.
            self.restore(topic, document)
            return
        done = self.kb.accept(topic, item)
        if not done.ok:
            raise KbStepFailed("review accept", done.output)

    def run_kb(
        self,
        topic: str,
        budget_usd: float,
        docs: list[str] | None = None,
        before_map: Callable[[], None] | None = None,
    ) -> tuple[float, set[str], bool]:
        """The steps in order, classify and link within what is left of the budget, and the
        map's update of `docs` after `link` (KBC-142 FR-2).

        Returns the spend, the documents left undecided by name, and whether some were left
        undecided without a name (then every document of the job is incomplete).
        """
        spent = 0.0
        named: set[str] = set()
        unnamed = False
        for number, step in enumerate(STEPS):
            run = self.kb.run(step, topic, max(0.0, budget_usd - spent))
            spent += run.spend_usd
            if not run.ok:
                raise KbStepFailed(step, run.output, spent)
            undecided, anonymous = undecided_in(run.output)
            named |= undecided
            unnamed = unnamed or anonymous
            if step == "link" and STEPS[number + 1 :] == ("index",):
                if self.map is not None and docs and before_map is not None:
                    before_map()
                spent += self.update_map(topic, docs or [], max(0.0, budget_usd - spent))
        return spent, named, unnamed

    def update_map(self, topic: str, docs: list[str], budget_usd: float) -> float:
        """The map's update; whatever happens the job goes on (BR-3). Returns its spend."""
        if self.map is None or not docs:
            return 0.0
        try:
            run = self.map.update(topic, docs, budget_usd)
        except Exception as err:  # the map never fails a publication (BR-3)
            run = all_pending(docs, f"{type(err).__name__}: {err}")
        for doc, why in sorted(run.pending.items()):
            log.warning("pending in the map: %s/%s (%s)", topic, doc, why)
        if run.catch_up_usd > 0:
            log.info("map catch-up in %s: US$ %.4f (its own ceiling)", topic, run.catch_up_usd)
        # Only the job's own documents: the catch-up never comes out of the job's budget.
        return max(0.0, run.spend_usd)

    def publish(self, job: dict) -> dict:
        """The kb-result body; raises KbStepFailed with kb's output (the files stay)."""
        topic = job["topic"]
        items = job["items"]
        writes = [item for item in items if item.get("op", "write") == "write"]
        # Checked before anything changes: one unsafe path refuses the whole job.
        for item in items:
            self.file_of(topic, item["path"])
        from .topic import ensure_topic

        with self.locked():
            # A collection created on the screen gets its folder first (KBC-114).
            made = ensure_topic(self.vault, topic, job.get("collection"), self.kb)
            if made:
                log.info("kb topic new: %s", ", ".join(made))
            written = self.write(topic, writes)
            files = dict(zip((item["path"] for item in writes), written, strict=True))
            self.remove(topic, items)
            # kb runs after a removal too: its index drops the file (spike, "Remoção").
            docs = [item["path"] for item in items]
            spent, undecided, unnamed = self.run_kb(topic, float(job["budgetUsd"]), docs)
        # kb's spend goes to what it judged: the written documents (all, when none is).
        payers = len(files) or len(items)
        share = min(round(spent / payers, 6) if payers else 0.0, float(job["budgetUsd"]))
        documents = []
        for item in items:
            file = files.get(item["path"])
            if file is None:
                documents.append(
                    {"path": item["path"], "ok": True, "spendUsd": 0.0 if files else share}
                )
                continue
            document = {
                "path": item["path"],
                "ok": True,
                "facets": facets_of(file.read_text(encoding="utf-8")),
                "spendUsd": share,
            }
            if unnamed or item["path"] in undecided:
                document.update(ok=False, error=UNDECIDED_ERROR)
            documents.append(document)
        return {"documents": documents}
