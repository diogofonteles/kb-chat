"""KBC-142 FR-4: `kb-map add` runs every step for a text and stops at the first one that fails."""

import subprocess

import pytest

from conftest import TOPIC, write_doc
from corpus import ML, build_corpus, build_tree, extract_all
from fakes import Model
from kb_map import cli
from kb_map.commands import _common
from kb_map.commands import add as command
from kb_map.dossier import compile_dossiers
from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.providers import Ledger, ProviderError

NEW = "# O ritmo no corpo\n\nO ritmo do coração é o pêndulo do corpo.\n"


class FakeSteps:
    """kb and the sync: `ingest` writes the source kb would write; `fail` makes one step fail."""

    def __init__(self, vault, fail: str | None = None, writes: bool = True) -> None:
        self.vault = vault
        self.fail = fail
        self.writes = writes
        self.commands: list[list[str]] = []

    def step_of(self, command: list[str]) -> str:
        if command[0].endswith("sync-vault.sh"):
            return "sync"
        return command[3]

    def __call__(self, command, **_kwargs):
        self.commands.append(command)
        step = self.step_of(command)
        if step == self.fail:
            return subprocess.CompletedProcess(command, 2, "", f"{step} broke: HTTP 502")
        if step == "ingest" and self.writes:
            write_doc(self.vault, "raw/articles/ritmo-corpo.md", NEW, title="Corpo", **ML)
        return subprocess.CompletedProcess(command, 0, f"{step} ok\n", "")

    def steps(self) -> list[str]:
        return [self.step_of(c) for c in self.commands]


@pytest.fixture
def mapped(vault, monkeypatch):
    topic = build_corpus(vault, with_recipe=False)
    model = Model()
    extract_all(topic, model)
    build_tree(topic, model)
    layout = MapLayout(topic)
    compile_dossiers(layout, Ledger(model.provider()), ReviewQueue(layout))
    model.fake = model.provider()
    monkeypatch.setattr(_common, "provider_factory", lambda args, v: model.fake)
    source = vault.parent / "livro.pdf"
    source.write_bytes(b"%PDF-1.4 fake")
    return topic, layout, model, source


def _add(vault, source, *extra):
    return cli.main(["--vault", str(vault), "add", TOPIC, str(source), *extra])


def test_ac5_every_step_runs_in_order_and_the_text_is_in_the_map(vault, mapped, monkeypatch):
    _topic, layout, _model, source = mapped
    steps = FakeSteps(vault)
    monkeypatch.setattr(command, "run_command", steps)

    assert _add(vault, source, "--sync-host", "ubuntu@vm", "--sync-dry-run") == 0

    assert steps.steps() == ["ingest", "classify", "link", "index", "sync"]
    assert steps.commands[0][-6:-2] == ["file", str(source), "--topic", TOPIC]
    assert steps.commands[-1][-1] == "--dry-run"
    assert "raw/articles/ritmo-corpo.md" in read_json(layout.status_file)["mapped"]
    ritmo = read_json(layout.dossier_file("ritmo"))
    assert any(k.startswith("raw/articles/ritmo-corpo.md") for k in ritmo["sections"])


@pytest.mark.parametrize("failing", ["ingest", "classify", "link", "index", "sync"])
def test_the_first_failing_step_stops_the_run_and_is_named(
    vault, mapped, monkeypatch, capsys, failing
):
    _topic, _layout, _model, source = mapped
    steps = FakeSteps(vault, fail=failing)
    monkeypatch.setattr(command, "run_command", steps)

    assert _add(vault, source, "--sync-host", "ubuntu@vm") == 1

    assert steps.steps()[-1] == failing
    assert f"stopped at {failing}: exit 2: {failing} broke" in capsys.readouterr().out


def test_a_source_kb_refused_stops_at_ingest(vault, mapped, monkeypatch, capsys):
    _topic, _layout, _model, source = mapped
    monkeypatch.setattr(command, "run_command", FakeSteps(vault, writes=False))

    assert _add(vault, source, "--no-sync") == 1
    assert "stopped at ingest: kb wrote no new source" in capsys.readouterr().out


def test_the_map_failing_does_not_stop_the_text_it_goes_on_pending(
    vault, mapped, monkeypatch, capsys
):
    _topic, layout, model, source = mapped
    steps = FakeSteps(vault)
    monkeypatch.setattr(command, "run_command", steps)

    def down(_request):
        raise ProviderError("OpenRouter could not be reached")

    model.fake.handlers["sections"] = down

    assert _add(vault, source, "--no-sync") == 0

    assert steps.steps() == ["ingest", "classify", "link", "index"]
    assert "raw/articles/ritmo-corpo.md" in read_json(layout.status_file)["pending"]
    assert "pending in the map: raw/articles/ritmo-corpo.md" in capsys.readouterr().out


def test_the_sync_needs_a_host_or_no_sync(vault, mapped, monkeypatch, capsys):
    _topic, _layout, _model, source = mapped
    monkeypatch.delenv("KB_CHAT_HOST", raising=False)
    steps = FakeSteps(vault)
    monkeypatch.setattr(command, "run_command", steps)

    assert cli.main(["--vault", str(vault), "add", TOPIC, str(source)]) == 1
    assert steps.commands == []
    assert "--sync-host" in capsys.readouterr().out
