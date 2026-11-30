"""KBC-142 FR-2: kb-publish updates the collection map after link, never failing the job."""

import logging
from pathlib import Path

import pytest

from transcriber.kb_publish import (
    KbMapCli,
    KbPublisher,
    MapRun,
    kb_map_or_none,
    map_run_of,
)

from .test_kb_publish import JOB, FakeKb


class FakeMap:
    """Records each update in the same timeline as kb's steps."""

    def __init__(
        self,
        kb: FakeKb,
        pending: dict[str, str] | None = None,
        spend: float = 0.002,
        crash: bool = False,
    ) -> None:
        self.kb = kb
        self.pending = pending or {}
        self.spend = spend
        self.crash = crash
        self.calls: list[tuple[str, list[str], float]] = []

    def update(self, topic: str, docs: list[str], budget_usd: float) -> MapRun:
        self.calls.append((topic, list(docs), budget_usd))
        self.kb.calls.append(("kb-map update", topic, budget_usd))
        if self.crash:
            raise RuntimeError("kb-map is broken")
        return MapRun(dict(self.pending), spend_usd=self.spend)


@pytest.fixture
def vault(tmp_path: Path) -> Path:
    (tmp_path / "hermetismo" / "raw").mkdir(parents=True)
    (tmp_path / "hermetismo" / "topic.yaml").write_text("slug: hermetismo\n", encoding="utf-8")
    return tmp_path


def test_ac2_the_map_is_updated_after_link_and_before_the_last_index(vault):
    kb = FakeKb(vault)
    mapper = FakeMap(kb)

    result = KbPublisher(vault, kb, map=mapper).publish(JOB)

    assert [step for step, _, _ in kb.calls] == [
        "classify",
        "index",
        "link",
        "kb-map update",
        "index",
    ]
    topic, docs, budget = mapper.calls[0]
    assert (topic, docs) == ("hermetismo", ["raw/media/rec/track-1.md", "raw/media/rec/track-2.md"])
    assert budget == pytest.approx(0.5 - 0.0004 - 0.0004)
    # The map's spend is booked with kb's on the documents (ADR 0035 §11).
    assert [d["spendUsd"] for d in result["documents"]] == pytest.approx([0.0014, 0.0014])
    assert all(d["ok"] for d in result["documents"])


def test_ac3_a_map_that_cannot_map_leaves_the_track_pending_and_the_job_succeeds(vault, caplog):
    kb = FakeKb(vault)
    why = "as seções falharam: OpenRouter answered HTTP 502"
    mapper = FakeMap(kb, pending={"raw/media/rec/track-1.md": why})

    with caplog.at_level(logging.WARNING, logger="transcriber"):
        result = KbPublisher(vault, kb, map=mapper).publish(JOB)

    assert all(d["ok"] for d in result["documents"])
    assert "pending in the map: hermetismo/raw/media/rec/track-1.md" in caplog.text
    assert [step for step, _, _ in kb.calls][-1] == "index"


def test_a_crashing_map_never_fails_the_publication(vault, caplog):
    kb = FakeKb(vault)
    with caplog.at_level(logging.WARNING, logger="transcriber"):
        result = KbPublisher(vault, kb, map=FakeMap(kb, crash=True)).publish(JOB)

    assert all(d["ok"] for d in result["documents"])
    assert caplog.text.count("pending in the map") == 2
    assert [step for step, _, _ in kb.calls][-1] == "index"


def test_ac4_removed_documents_go_to_the_map_too(vault):
    kb = FakeKb(vault)
    mapper = FakeMap(kb)
    job = {
        **JOB,
        "items": [{"op": "remove", "path": "raw/media/rec/track-9.md"}],
    }

    KbPublisher(vault, kb, map=mapper).publish(job)

    assert mapper.calls[0][1] == ["raw/media/rec/track-9.md"]


def test_without_kb_map_the_steps_are_kbs_alone(vault):
    kb = FakeKb(vault)
    KbPublisher(vault, kb).publish(JOB)
    assert [step for step, _, _ in kb.calls] == ["classify", "index", "link", "index"]


def test_the_update_answer_is_read_from_its_json():
    docs = ["raw/media/a.md", "raw/media/b.md"]
    ok = map_run_of(
        docs, 0, 'log line\n{"pending": {"raw/media/b.md": "x"}, "spent_usd": 0.01}\n', ""
    )
    assert ok.pending == {"raw/media/b.md": "x"} and ok.spend_usd == pytest.approx(0.01)
    budget = map_run_of(docs, 3, '{"pending": {"raw/media/a.md": "budget"}, "spent_usd": 0.5}', "")
    assert budget.pending == {"raw/media/a.md": "budget"}
    crashed = map_run_of(docs, 1, "", "Traceback: boom")
    assert set(crashed.pending) == set(docs)
    assert "exited 1" in crashed.pending["raw/media/a.md"]
    # The catch-up pays from its own ceiling: only the job's own spend is booked.
    caught = map_run_of(
        docs, 0, '{"pending": {}, "spent_usd": 0.01, "catch_up": {"spent_usd": 0.04}}', ""
    )
    assert caught.spend_usd == pytest.approx(0.01)
    assert caught.catch_up_usd == pytest.approx(0.04)
    garbled = map_run_of(docs, 0, "not json", "")
    assert set(garbled.pending) == set(docs)


def test_the_command_names_each_document_and_the_budget(tmp_path):
    cli = KbMapCli(tmp_path, "/usr/bin/uv", tmp_path / "kb-map")
    command = cli.command("hermetismo", ["raw/media/a.md", "raw/media/b.md"], 0.25)
    assert command[:6] == [
        "/usr/bin/uv",
        "run",
        "--quiet",
        "--project",
        str(tmp_path / "kb-map"),
        "kb-map",
    ]
    assert command[command.index("update") + 1] == "hermetismo"
    assert command[command.index("--max-usd") + 1] == "0.2500"
    assert command.count("--doc") == 2 and "--json" in command
    # What an earlier run never recorded is found again by the next job (BR-3).
    assert "--catch-up" in command


def test_a_stuck_update_leaves_the_documents_pending_and_a_stopped_job_stops_it(
    tmp_path, monkeypatch
):
    from transcriber import kb_publish
    from transcriber.watched import StepEnded, StepStopped

    cli = KbMapCli(tmp_path, "/usr/bin/uv", tmp_path / "kb-map")

    def stuck(command, **kwargs):
        raise StepEnded("stalled for 20 min", stdout="cutting raw/media/a.md")

    monkeypatch.setattr(kb_publish, "run_watched", stuck)
    run = cli.update("hermetismo", ["raw/media/a.md"], 0.1)
    assert "stalled" in run.pending["raw/media/a.md"]

    def stopped(command, **kwargs):
        raise StepStopped("the job stopped")

    monkeypatch.setattr(kb_publish, "run_watched", stopped)
    with pytest.raises(StepStopped):
        cli.update("hermetismo", ["raw/media/a.md"], 0.1)


def test_kb_map_is_used_only_when_uv_and_the_tool_are_there(tmp_path, monkeypatch):
    project = tmp_path / "kb-map"
    project.mkdir()
    monkeypatch.setenv("KB_MAP_PROJECT", str(project))
    monkeypatch.setattr("shutil.which", lambda name: "/usr/bin/uv")
    assert kb_map_or_none(tmp_path) is None  # no pyproject.toml
    (project / "pyproject.toml").write_text("[project]\nname='kb-map'\n", encoding="utf-8")
    found = kb_map_or_none(tmp_path, {"OPENROUTER_API_KEY": "k" * 20})
    assert found is not None and found.project == project
    monkeypatch.setattr("shutil.which", lambda name: None)
    assert kb_map_or_none(tmp_path) is None
