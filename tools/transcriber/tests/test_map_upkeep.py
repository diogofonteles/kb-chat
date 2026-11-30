"""KBC-142 (QA F-2): with no job, the worker brings every behind map up to date by itself."""

import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from transcriber.api import ApiClient
from transcriber.kb_publish import KbMapCli, KbPublisher, MapRun
from transcriber.map_upkeep import MAP_UPKEEP_RETRY_S, MapUpkeep
from transcriber.vault_sync import pending_marker
from transcriber.worker import Worker

from .conftest import TOKEN, FakeModel
from .test_kb_publish import FakeKb


class FakeMap:
    """kb-map's `behind` and catch-up, as a script: what is behind, and what a round changes."""

    def __init__(self, behind: dict[str, bool], changes: bool = True) -> None:
        self.state = dict(behind)
        self.changes = changes
        self.asked: list[str] = []
        self.caught: list[str] = []

    def behind(self, topic: str) -> bool:
        self.asked.append(topic)
        return self.state.get(topic, False)

    def catch_up(self, topic: str) -> MapRun:
        self.caught.append(topic)
        if self.changes:
            self.state[topic] = False
        return MapRun({}, changed=self.changes)


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def a_vault(tmp_path: Path, *topics: str) -> Path:
    for topic in topics:
        (tmp_path / topic / "map").mkdir(parents=True)
        (tmp_path / topic / "topic.yaml").write_text(f"slug: {topic}\n", encoding="utf-8")
    (tmp_path / "sem-mapa").mkdir()
    (tmp_path / "sem-mapa" / "topic.yaml").write_text("slug: sem-mapa\n", encoding="utf-8")
    return tmp_path


def test_each_behind_map_gets_a_round_and_the_vault_is_marked_for_the_sync(tmp_path):
    vault = a_vault(tmp_path, "hermetismo", "udv", "udv/palavra-do-mestre")
    fake = FakeMap({"udv": True, "udv/palavra-do-mestre": True})
    upkeep = MapUpkeep(vault, fake, clock=Clock())

    ran = [upkeep.run_one(), upkeep.run_one(), upkeep.run_one()]

    assert ran == [True, True, False]
    assert fake.caught == ["udv", "udv/palavra-do-mestre"]
    assert "sem-mapa" not in fake.asked  # a collection with no map/ is not asked
    assert pending_marker(vault).exists()


def test_a_round_that_changed_nothing_is_not_tried_again_too_soon(tmp_path):
    vault = a_vault(tmp_path, "udv")
    fake = FakeMap({"udv": True}, changes=False)  # an outage: still behind, nothing changed
    clock = Clock()
    upkeep = MapUpkeep(vault, fake, clock=clock, state_file=tmp_path / "upkeep.json")

    assert upkeep.run_one() is True
    assert upkeep.run_one() is False  # no hot loop
    assert not pending_marker(vault).exists()
    # A restart keeps the time of the last try.
    again = MapUpkeep(vault, fake, clock=clock, state_file=tmp_path / "upkeep.json")
    again.load()
    assert again.run_one() is False
    clock.now += MAP_UPKEEP_RETRY_S
    assert again.run_one() is True
    assert fake.caught == ["udv", "udv"]


def test_a_map_not_behind_is_asked_again_only_after_the_window_or_a_job_in_it(tmp_path):
    vault = a_vault(tmp_path, "udv")
    fake = FakeMap({"udv": False})
    clock = Clock()
    upkeep = MapUpkeep(vault, fake, clock=clock)

    assert upkeep.run_one() is False
    assert upkeep.run_one() is False
    assert fake.asked == ["udv"]  # checked once in the window
    upkeep.touched("udv")  # a job published into it
    fake.state["udv"] = True
    assert upkeep.run_one() is True


def test_the_map_tool_asks_behind_and_runs_a_bounded_catch_up(tmp_path, monkeypatch):
    from transcriber import kb_publish

    commands = []

    def fake_run(command, **kwargs):
        commands.append(command)
        if "behind" in command:
            out = json.dumps({"behind": True, "why": "2 check problems"})
        else:
            out = json.dumps({"mapped": [], "catch_up": {"mapped": ["raw/a.md"], "nodes": []}})
        return subprocess.CompletedProcess(command, 0, out + "\n", "")

    monkeypatch.setattr(kb_publish, "run_watched", fake_run)
    cli = KbMapCli(tmp_path, "/usr/bin/uv", tmp_path / "kb-map")

    assert cli.behind("udv") is True
    run = cli.catch_up("udv")

    assert run.changed is True
    behind, caught = commands
    assert behind[-2:] == ["behind", "udv"]
    assert caught[caught.index("update") + 1] == "udv"
    assert "--catch-up" in caught and "--doc" not in caught


def worker(api, vault: Path, upkeep: MapUpkeep, kb: FakeKb) -> Worker:
    return Worker(
        api=ApiClient(api.url, lambda: TOKEN, "mac-test"),
        model=FakeModel(),
        find_speech=lambda _: [(0.0, 9.0)],
        decode=lambda path: np.zeros(16000, dtype=np.float32),
        poll_s=0.01,
        error_backoff_s=0.01,
        publisher=KbPublisher(vault, kb),
        upkeep=upkeep,
    )


def test_an_idle_worker_runs_the_rounds_before_it_goes_off(fake_api, tmp_path):
    vault = a_vault(tmp_path, "udv", "hermetismo")
    fake = FakeMap({"udv": True, "hermetismo": True})
    fake_api.jobs.clear()
    one = worker(fake_api, vault, MapUpkeep(vault, fake, clock=Clock()), FakeKb(vault))
    one.idle_grace_s = 0

    assert one.run(exit_when_idle=True) == 0

    assert sorted(fake.caught) == ["hermetismo", "udv"]
    # A lease between rounds: a job that arrives comes first.
    assert len(fake_api.bodies("lease")) >= 3


def test_with_the_vault_busy_the_round_waits_for_the_next_turn(fake_api, tmp_path):
    vault = a_vault(tmp_path, "udv")
    fake = FakeMap({"udv": True})
    fake_api.jobs.clear()
    upkeep = MapUpkeep(vault, fake, clock=Clock())
    one = worker(fake_api, vault, upkeep, FakeKb(vault))
    with one.publisher.locked():
        # Another app this Mac serves holds the vault (its own lock, another process).
        assert one._upkeep_map() is False
    assert fake.caught == []
    assert one._upkeep_map() is True


@pytest.fixture(autouse=True)
def _no_real_kb_map(monkeypatch):
    from transcriber import kb_publish

    def refuse(command, **kwargs):
        raise AssertionError(f"a test ran {command[:3]}")

    monkeypatch.setattr(kb_publish, "run_watched", refuse, raising=True)


def test_the_rounds_come_with_kb_map_on_this_mac_only(tmp_path):
    from transcriber.cli import upkeep_of

    vault = a_vault(tmp_path, "udv")
    assert upkeep_of(None) is None
    assert upkeep_of(KbPublisher(vault, FakeKb(vault))) is None
    mapped = KbPublisher(vault, FakeKb(vault), map=FakeMap({}))
    upkeep = upkeep_of(mapped, state_file=tmp_path / "s.json")
    assert upkeep is not None and upkeep.vault == vault


# ---- QA (upkeep): no hot loop, the sync between rounds, mutations M3 and M5 --------------------


class StuckMap(FakeMap):
    """A catch-up that reports progress but leaves the map behind (a huge backlog)."""

    def catch_up(self, topic: str) -> MapRun:
        self.caught.append(topic)
        return MapRun({}, changed=True)


def test_rounds_that_never_reach_current_wait_after_a_few_whatever_they_report(tmp_path):
    from transcriber.map_upkeep import MAP_UPKEEP_MAX_ROUNDS

    vault = a_vault(tmp_path, "udv")
    fake = StuckMap({"udv": True})
    clock = Clock()
    upkeep = MapUpkeep(vault, fake, clock=clock)

    ran = [upkeep.run_one() for _ in range(MAP_UPKEEP_MAX_ROUNDS + 3)]

    assert ran.count(True) == MAP_UPKEEP_MAX_ROUNDS  # then the 30 minutes
    clock.now += MAP_UPKEEP_RETRY_S
    assert upkeep.run_one() is True


@pytest.mark.parametrize(
    ("caught", "changed"),
    [
        ({"progress": True, "mapped": [], "nodes": ["ritmo"]}, True),
        ({"mapped": [], "removed": ["raw/b.md"]}, True),
        ({"progress": False, "nodes": ["ritmo"], "newly_pending": {"raw/a.md": "x"}}, False),
        ({"mapped": [], "removed": [], "nodes": [], "newly_pending": {"raw/a.md": "x"}}, False),
        ({"mapped": ["raw/a.md"]}, True),
    ],
)
def test_a_round_changed_the_map_only_with_real_progress(tmp_path, monkeypatch, caught, changed):
    """Mutation M5 and QA U-1: progress, a source mapped or removed; never a key's presence."""
    from transcriber import kb_publish

    def fake_run(command, **kwargs):
        out = json.dumps({"mapped": [], "catch_up": caught})
        return subprocess.CompletedProcess(command, 0, out + "\n", "")

    monkeypatch.setattr(kb_publish, "run_watched", fake_run)
    cli = KbMapCli(tmp_path, "/usr/bin/uv", tmp_path / "kb-map")
    assert cli.catch_up("udv").changed is changed


class CountingSync:
    def __init__(self) -> None:
        self.runs = 0
        self.pending = True

    def mark_pending(self) -> None:
        self.pending = True

    def run_if_due(self):
        self.runs += 1


def test_the_due_sync_runs_between_upkeep_rounds(fake_api, tmp_path):
    vault = a_vault(tmp_path, "udv", "hermetismo")
    fake = FakeMap({"udv": True, "hermetismo": True})
    fake_api.jobs.clear()
    one = worker(fake_api, vault, MapUpkeep(vault, fake, clock=Clock()), FakeKb(vault))
    one.sync = CountingSync()

    assert one.step() == "upkeep"
    assert one.sync.runs == 1  # not only once the rounds are over


def test_a_job_published_into_a_collection_opens_its_window_again(fake_api, tmp_path):
    """Mutation M3: the job path itself tells the upkeep, not only `touched` alone."""
    from transcriber.doc_ingest import DocIngester

    from .test_doc_ingest import URL_JOB, FakeKbMap

    vault = a_vault(tmp_path, "hermetismo")
    (vault / "hermetismo" / "raw").mkdir()
    clock = Clock()
    upkeep = MapUpkeep(vault, FakeMap({"hermetismo": False}), clock=clock)
    assert upkeep.run_one() is False  # current: waits 30 min
    assert "hermetismo" in upkeep.waits
    kb = FakeKb(vault)
    one = worker(fake_api, vault, upkeep, kb)
    one.docs = DocIngester(one.publisher, FakeKbMap(vault))
    fake_api.jobs[:] = [dict(URL_JOB)]

    assert one.step() == "job"

    assert "hermetismo" not in upkeep.waits


# ---- QA re-check R-1 / R-2 ----------------------------------------------------------------------


def test_a_round_that_wrote_the_map_without_progress_is_for_the_sync_and_still_waits(tmp_path):
    """QA R-1: progress decides the wait; any file of the map written decides the sync."""

    class WroteOnly(FakeMap):
        def catch_up(self, topic: str) -> MapRun:
            self.caught.append(topic)
            return MapRun({}, changed=False, wrote=True)

    vault = a_vault(tmp_path, "udv")
    fake = WroteOnly({"udv": True})
    upkeep = MapUpkeep(vault, fake, clock=Clock())

    assert upkeep.run_one() is True
    assert pending_marker(vault).exists()  # the map that turned valid goes to production
    assert upkeep.run_one() is False  # and no progress: it waits


@pytest.mark.parametrize(
    ("caught", "wrote"),
    [
        ({"progress": False, "wrote": True}, True),
        ({"progress": False, "wrote": False}, False),
        ({"mapped": ["raw/a.md"]}, True),  # an older kb-map: its progress is a change
    ],
)
def test_the_map_tool_reads_whether_the_map_was_written(tmp_path, monkeypatch, caught, wrote):
    from transcriber import kb_publish

    def fake_run(command, **kwargs):
        return subprocess.CompletedProcess(command, 0, json.dumps({"catch_up": caught}) + "\n", "")

    monkeypatch.setattr(kb_publish, "run_watched", fake_run)
    run = KbMapCli(tmp_path, "/usr/bin/uv", tmp_path / "kb-map").catch_up("udv")
    assert run.wrote is wrote


def test_a_transcript_published_into_a_collection_opens_its_window_again(fake_api, tmp_path):
    """QA R-2 (mutation M3 on the kb-publish path, `worker.py` _kb_publish)."""
    from .test_kb_publish import JOB

    vault = a_vault(tmp_path, "hermetismo")
    (vault / "hermetismo" / "raw").mkdir()
    upkeep = MapUpkeep(vault, FakeMap({"hermetismo": False}), clock=Clock())
    assert upkeep.run_one() is False
    assert "hermetismo" in upkeep.waits
    one = worker(fake_api, vault, upkeep, FakeKb(vault))
    fake_api.jobs[:] = [dict(JOB)]

    assert one.step() == "job"

    assert "hermetismo" not in upkeep.waits


def test_a_collection_that_got_current_starts_its_rounds_afresh(tmp_path):
    """QA R-2 (mutation N6): reaching current resets the count of rounds in a row."""
    from transcriber.map_upkeep import MAP_UPKEEP_MAX_ROUNDS

    vault = a_vault(tmp_path, "udv")
    fake = StuckMap({"udv": True})
    clock = Clock()
    upkeep = MapUpkeep(vault, fake, clock=clock)
    for _ in range(MAP_UPKEEP_MAX_ROUNDS - 1):
        assert upkeep.run_one() is True
    fake.state["udv"] = False  # current now
    assert upkeep.run_one() is False
    clock.now += MAP_UPKEEP_RETRY_S
    fake.state["udv"] = True  # behind again later

    ran = [upkeep.run_one() for _ in range(MAP_UPKEEP_MAX_ROUNDS + 1)]

    assert ran.count(True) == MAP_UPKEEP_MAX_ROUNDS
