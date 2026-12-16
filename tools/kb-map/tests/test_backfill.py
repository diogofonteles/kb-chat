"""KBC-143: the backfill pauses at usage limits, resumes without repeating, pilot first."""

import json
import subprocess
import threading

import pytest

from conftest import TOPIC, write_concept, write_doc
from corpus import ML, OTHER
from fakes import Model
from kb_map import cli
from kb_map.backfill import Backfill, BackfillState, PilotNotApproved
from kb_map.check import run_check
from kb_map.commands import _common
from kb_map.extract import extract_document
from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.providers import BudgetExceeded, Ledger, Request, UsageLimit, usage_limit_in
from kb_map.providers.cli_agents import ClaudeCliProvider, CodexCliProvider
from kb_map.providers.fake import FakeProvider
from kb_map.vault import Vault

SUBJECTS = ("ritmo", "polaridade", "vibração")


def _collection(vault, count: int):
    write_concept(vault, "Sete Princípios", "Os sete princípios herméticos.")
    for n in range(count):
        subject = SUBJECTS[n % 3]
        body = f"# Aula {n}\n\nA lei da {subject} aparece aqui, parte {n}.\n"
        concepts = '\nconcepts:\n  - "[[Sete Princípios]]"' if n % 2 == 0 else ""
        write_doc(
            vault,
            f"raw/articles/aula-{n:02d}.md",
            body,
            title=f"Aula {n}" + concepts,
            **ML,
        )
    return Vault(vault).topic(TOPIC)


class LimitOnce:
    """The model, but the sections call number `at` answers the subscription's usage limit."""

    def __init__(self, model: Model, at: int) -> None:
        self.inner = model.provider()
        self.at = at
        self.sections = 0
        self.name = "claude"
        self.limited = False

    def ask(self, request: Request):
        if request.task == "sections":
            self.sections += 1
            if self.sections == self.at and not self.limited:
                self.limited = True
                raise UsageLimit("Claude AI usage limit reached", resume_after_s=120)
        return self.inner.ask(request)

    def docs_asked(self) -> list[str]:
        return [c.payload["document"]["id"] for c in self.inner.calls if c.task == "sections"]


def _approve(topic):
    state = BackfillState.load(MapLayout(topic))
    state.data["pilot"] = {"docs": [], "finished_at": "x", "approved_at": "2026-11-16"}
    state.save()


def test_ac1_a_usage_limit_at_the_30th_source_pauses_resumes_and_repeats_nothing(vault):
    topic = _collection(vault, 35)
    _approve(topic)
    provider = LimitOnce(Model(), at=30)
    slept: list[float] = []
    said: list[str] = []

    code = Backfill(topic, Ledger(provider), sleep=slept.append, say=said.append).run(
        pilot=False, subject=None
    )

    assert code == 0
    assert slept == [180]  # what the CLI said (120 s) plus the margin
    asked = provider.docs_asked()
    assert len(asked) == len(set(asked)) == 35  # every source once, the 30th after the pause
    state = read_json(MapLayout(topic).backfill_file)
    assert len(state["pauses"]) == 1 and state["pauses"][0]["stage"] == "sections"
    assert all(d["state"] == "done" for d in state["docs"].values())
    assert any("paused (sections)" in line for line in said)
    assert MapLayout(topic).status_file.exists()


def test_a_stopped_run_resumes_where_it_stopped(vault):
    topic = _collection(vault, 6)
    _approve(topic)
    model = Model()
    first = model.provider(usd_per_call=0.01)
    with pytest.raises(BudgetExceeded):
        Backfill(topic, Ledger(first, max_usd=0.025), say=lambda _l: None).run(
            pilot=False, subject=None
        )
    done_first = [c.payload["document"]["id"] for c in first.calls if c.task == "sections"]
    assert 0 < len(done_first) < 6

    second = model.provider()
    Backfill(topic, Ledger(second), say=lambda _l: None).run(pilot=False, subject=None)

    again = [c.payload["document"]["id"] for c in second.calls if c.task == "sections"]
    assert set(again).isdisjoint(done_first)
    assert set(again) | set(done_first) == set(topic.documents())


def test_too_many_pauses_stop_the_run_with_the_usage_limit(vault):
    topic = _collection(vault, 3)
    _approve(topic)

    def always_limited(_request):
        raise UsageLimit("5-hour limit reached", resume_after_s=60)

    provider = FakeProvider({"sections": always_limited})
    with pytest.raises(UsageLimit):
        Backfill(
            topic, Ledger(provider), sleep=lambda _s: None, say=lambda _l: None, max_pauses=2
        ).run(pilot=False, subject=None)
    assert len(read_json(MapLayout(topic).backfill_file)["pauses"]) == 3


def test_ac2_the_pilot_reports_and_the_whole_collection_waits_for_the_owner(
    vault, monkeypatch, capsys
):
    topic = _collection(vault, 12)
    model = Model()
    provider = model.provider()
    monkeypatch.setattr(_common, "provider_factory", lambda args, v: provider)
    run = ["--vault", str(vault), "backfill", TOPIC]

    assert cli.main([*run]) == 1
    assert "approval of the pilot" in capsys.readouterr().out
    assert provider.calls == []

    assert (
        cli.main([*run, "--pilot", "--pilot-docs", "4", "--pilot-subject", "Sete Princípios"]) == 0
    )
    layout = MapLayout(topic)
    state = read_json(layout.backfill_file)
    assert state["pilot"]["docs"] == [
        "raw/articles/aula-00.md",
        "raw/articles/aula-02.md",
        "raw/articles/aula-04.md",
        "raw/articles/aula-06.md",
    ]
    asked = {c.payload["document"]["id"] for c in provider.calls if c.task == "sections"}
    assert asked == set(state["pilot"]["docs"])
    report = layout.pilot_report_file.read_text(encoding="utf-8")
    for heading in ("## Execução", "## Cobertura", "## Precisão no gabarito", "## Aprovação"):
        assert heading in report
    assert "Fontes do piloto: 4" in report

    assert cli.main([*run]) == 1  # still not approved
    assert cli.main([*run, "--approve-pilot"]) == 0
    assert cli.main([*run]) == 0
    asked = [c.payload["document"]["id"] for c in provider.calls if c.task == "sections"]
    assert len(asked) == len(set(asked)) == 12  # the pilot's sources were not cut again

    capsys.readouterr()
    assert cli.main([*run, "--status"]) == 0
    out = capsys.readouterr().out
    assert "fontes mapeadas: 12; pendentes: 0" in out
    assert "aprovado: 2026" in out


def test_one_author_group_first_leaves_the_others_pending_and_the_check_passes(vault, monkeypatch):
    topic = _collection(vault, 6)
    for n in range(3):
        body = f"# Livro {n}\n\nO autor fala da lei da polaridade, parte {n}.\n"
        write_doc(vault, f"raw/articles/livro-{n}.md", body, title=f"Livro {n}", **OTHER)
    model = Model()
    provider = model.provider()
    monkeypatch.setattr(_common, "provider_factory", lambda args, v: provider)
    run = ["--vault", str(vault), "backfill", TOPIC]
    assert cli.main([*run, "--pilot", "--pilot-docs", "2"]) == 0
    assert cli.main([*run, "--approve-pilot"]) == 0

    assert cli.main([*run, "--group", "mestre-laercio"]) == 0

    asked = {c.payload["document"]["id"] for c in provider.calls if c.task == "sections"}
    others = {f"raw/articles/livro-{n}.md" for n in range(3)}
    assert asked == set(topic.documents()) - others
    status = read_json(MapLayout(topic).status_file)
    assert set(status["pending"]) == others
    assert "mestre-laercio" in status["pending"]["raw/articles/livro-0.md"]["reason"]
    assert run_check(topic) == []

    assert cli.main(run) == 0  # the rest, later: nothing is pending any more
    status = read_json(MapLayout(topic).status_file)
    assert status["pending"] == {}
    assert set(status["mapped"]) == set(topic.documents())
    assert run_check(topic) == []


def test_approving_without_a_pilot_is_refused(vault, capsys):
    _collection(vault, 2)
    assert cli.main(["--vault", str(vault), "backfill", TOPIC, "--approve-pilot"]) == 1
    assert "no finished pilot" in capsys.readouterr().out


def test_a_paid_model_needs_the_owners_yes_and_a_ceiling(vault, capsys):
    _collection(vault, 2)
    assert cli.main(["--vault", str(vault), "backfill", TOPIC, "--provider", "openrouter"]) == 1
    out = capsys.readouterr().out
    assert "--yes-paid" in out and "Estimated cost" in out


def test_the_fast_model_cuts_and_the_strong_one_compiles(monkeypatch, vault):
    from kb_map.commands import backfill as command

    made = []

    def fake_build(name, config, model=None):
        made.append((name, model))
        return FakeProvider({})

    monkeypatch.setattr(command, "build_provider", fake_build)
    ledger = command._ledger(
        type(
            "A",
            (),
            {"provider": "claude", "sections_model": None, "compile_model": None, "max_usd": None},
        )(),
        Vault(vault),
    )
    assert made == [("claude", "haiku"), ("claude", "opus")]
    assert ledger.provider.name == "fake"


def test_half_a_long_source_is_kept_when_a_run_stops(vault):
    paragraphs = "".join(f"# Parte {n}\n\n{'A lei do ritmo. ' * 600}\n\n" for n in range(3))
    write_doc(vault, "raw/articles/livro.md", paragraphs, title="Livro", **ML)
    topic = Vault(vault).topic(TOPIC)
    (topic.dir / "map").mkdir()
    model = Model()
    calls = {"n": 0}

    def limited_after_one(request):
        calls["n"] += 1
        if calls["n"] == 2:
            raise UsageLimit("usage limit reached")
        return model.sections(request)

    queue = ReviewQueue(MapLayout(topic))
    with pytest.raises(UsageLimit):
        extract_document(
            topic,
            Ledger(FakeProvider({"sections": limited_after_one})),
            queue,
            "raw/articles/livro.md",
        )
    assert MapLayout(topic).partial_file("raw/articles/livro.md").exists()

    second = FakeProvider({"sections": model.sections})
    outcome = extract_document(topic, Ledger(second), queue, "raw/articles/livro.md")

    assert outcome.state == "written"
    assert len(second.calls) == 2  # three windows, the first one kept from the stopped run
    assert not MapLayout(topic).partial_file("raw/articles/livro.md").exists()


@pytest.mark.parametrize(
    ("output", "wait"),
    [
        ("Claude AI usage limit reached|1763290800", 1763290800 - 1763280000),
        ("You've hit your usage limit. Try again in 2 hours.", 7200),
        ("Error: rate_limit_error: try again in 30 minutes", 1800),
        ("usage_limit_reached", None),
    ],
)
def test_usage_limits_are_recognised_with_when_they_reset(output, wait):
    limit = usage_limit_in(output, now=1763280000)
    assert limit is not None
    assert limit.resume_after_s == wait


def test_a_reset_hour_is_read_as_the_next_such_hour():
    limit = usage_limit_in("5-hour limit reached ∙ resets 3pm", now=0)
    assert limit is not None and 0 < limit.resume_after_s <= 24 * 3600


def test_an_ordinary_failure_is_not_a_usage_limit():
    assert usage_limit_in("Error: connection reset by peer") is None


def _done(code: int, stdout: str = "", stderr: str = ""):
    return lambda *a, **k: subprocess.CompletedProcess(a[0], code, stdout, stderr)


def test_the_cli_providers_raise_a_usage_limit_instead_of_failing():
    request = Request("sections", "s", "i", {})
    claude = ClaudeCliProvider(
        runner=_done(0, json.dumps({"is_error": True, "result": "Claude AI usage limit reached|1"}))
    )
    with pytest.raises(UsageLimit):
        claude.ask(request)
    codex = CodexCliProvider(runner=_done(1, stderr="You've hit your usage limit."))
    with pytest.raises(UsageLimit):
        codex.ask(request)


def test_pilot_not_approved_is_refused_in_code(vault):
    topic = _collection(vault, 1)
    with pytest.raises(PilotNotApproved):
        Backfill(topic, Ledger(FakeProvider({}))).run(pilot=False, subject=None)


def test_the_owners_sources_come_first_in_the_pilot_and_the_subject_fills_the_rest(
    vault, monkeypatch
):
    topic = _collection(vault, 8)
    provider = Model().provider()
    monkeypatch.setattr(_common, "provider_factory", lambda args, v: provider)
    run = ["--vault", str(vault), "backfill", TOPIC, "--pilot", "--pilot-docs", "3"]
    pinned = ["--pilot-doc", "raw/articles/aula-05.md", "--pilot-doc", "raw/articles/aula-05.md"]

    assert cli.main([*run, "--pilot-subject", "Sete Princípios", *pinned]) == 0

    state = read_json(MapLayout(topic).backfill_file)
    # aula-05 is not under the subject but the owner named it (twice counts once).
    assert state["pilot"]["docs"] == [
        "raw/articles/aula-05.md",
        "raw/articles/aula-00.md",
        "raw/articles/aula-02.md",
    ]


def test_workers_cut_several_sources_at_once_and_a_limit_repeats_nothing(vault):
    topic = _collection(vault, 20)
    _approve(topic)
    provider = LimitOnce(Model(), at=9)
    slept: list[float] = []

    code = Backfill(
        topic, Ledger(provider), sleep=slept.append, say=lambda _l: None, workers=4
    ).run(pilot=False, subject=None)

    assert code == 0
    assert slept == [180]
    asked = provider.docs_asked()
    assert len(asked) == len(set(asked)) == 20  # the wave's other sources were kept
    state = read_json(MapLayout(topic).backfill_file)
    assert len(state["docs"]) == 20
    assert all(d["state"] == "done" for d in state["docs"].values())
    assert run_check_ok(topic)


def run_check_ok(topic) -> bool:
    from kb_map.check import run_check

    return run_check(topic) == []


def test_a_slow_source_does_not_hold_the_other_workers(vault):
    topic = _collection(vault, 8)
    _approve(topic)
    inner = Model().provider()
    others = threading.Semaphore(0)
    waited: list[bool] = []

    class SlowFirst:
        name = "claude"

        def ask(self, request: Request):
            if request.task == "sections":
                doc = request.payload["document"]["id"]
                if doc.endswith("aula-00.md"):
                    # Ends only after the other 7 sources were asked: a wave of 2 would wait.
                    waited.append(all(others.acquire(timeout=5) for _ in range(7)))
                else:
                    others.release()
            return inner.ask(request)

    code = Backfill(
        topic, Ledger(SlowFirst()), sleep=lambda _s: None, say=lambda _l: None, workers=2
    ).run(pilot=False, subject=None)

    assert code == 0
    assert waited == [True]
    state = read_json(MapLayout(topic).backfill_file)
    assert all(d["state"] == "done" for d in state["docs"].values())


@pytest.mark.parametrize(
    ("said", "within_a_day"),
    [
        ("You've hit your 5-hour limit · resets 12:50pm (America/Sao_Paulo)", True),
        ("You've hit your weekly limit · resets Dec 8, 9am (America/Sao_Paulo)", False),
    ],
)
def test_the_cli_s_named_limits_are_usage_limits(said, within_a_day):
    # Seen 2026-12-02 (claude 2.1.334): the tree and the dossiers failed on it, never paused.
    limit = usage_limit_in(said, now=0)
    assert limit is not None
    if within_a_day:
        assert 0 < limit.resume_after_s <= 24 * 3600
    claude = ClaudeCliProvider(runner=_done(1, json.dumps({"is_error": True, "result": said})))
    with pytest.raises(UsageLimit):
        claude.ask(Request("dossier", "s", "i", {}))
