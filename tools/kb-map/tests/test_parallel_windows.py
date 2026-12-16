"""KBC-199: the windows of one long source are read at once, with the same result."""

import contextlib
import threading

import pytest

from conftest import TOPIC, write_doc
from corpus import ML
from fakes import Model
from kb_map import cli
from kb_map.commands import _common
from kb_map.extract import extract_document
from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.providers import Ledger, UsageLimit
from kb_map.providers.fake import FakeProvider
from kb_map.splitter import blocks_of, windows_of
from kb_map.vault import Vault

DOC = "raw/articles/livro.md"


def _book(vault, parts: int = 6):
    body = "".join(f"# Parte {n}\n\n{'A lei do ritmo. ' * 600}\n\n" for n in range(parts))
    write_doc(vault, DOC, body, title="Livro", **ML)
    topic = Vault(vault).topic(TOPIC)
    (topic.dir / "map").mkdir(exist_ok=True)
    return topic


def _windows(topic) -> int:
    return len(windows_of(blocks_of(topic.read(DOC).body)))


def test_windows_in_parallel_give_the_same_sections_in_order(vault):
    topic = _book(vault)
    assert _windows(topic) >= 4
    queue = ReviewQueue(MapLayout(topic))
    one = extract_document(topic, Ledger(Model().provider()), queue, DOC)
    alone = read_json(MapLayout(topic).sections_file(DOC))["sections"]

    many = extract_document(
        topic, Ledger(Model().provider()), queue, DOC, force=True, window_workers=4
    )
    together = read_json(MapLayout(topic).sections_file(DOC))["sections"]

    assert one.state == many.state == "written"
    assert [(s["start"], s["end"]) for s in together] == [(s["start"], s["end"]) for s in alone]
    assert [s["id"] for s in together] == [s["id"] for s in alone]


def test_windows_of_one_source_are_asked_at_once(vault):
    topic = _book(vault)
    model = Model()
    in_flight = {"now": 0, "most": 0}
    lock = threading.Lock()
    gate = threading.Barrier(3, timeout=5)

    def sections(request):
        with lock:
            in_flight["now"] += 1
            in_flight["most"] = max(in_flight["most"], in_flight["now"])
        try:
            if in_flight["most"] < 3:
                with contextlib.suppress(threading.BrokenBarrierError):
                    gate.wait()  # three calls must be in flight together to pass
            return model.sections(request)
        finally:
            with lock:
                in_flight["now"] -= 1

    outcome = extract_document(
        topic,
        Ledger(FakeProvider({"sections": sections})),
        ReviewQueue(MapLayout(topic)),
        DOC,
        window_workers=3,
    )
    assert outcome.state == "written"
    assert in_flight["most"] == 3


def test_a_bad_window_sends_the_source_to_review_and_keeps_the_others(vault):
    topic = _book(vault)
    windows = _windows(topic)
    model = Model()

    def sections(request):
        if request.payload["blocks"][0]["start"] == 0:
            return {"sections": "not a list"}
        return model.sections(request)

    queue = ReviewQueue(MapLayout(topic))
    first = FakeProvider({"sections": sections})
    outcome = extract_document(topic, Ledger(first), queue, DOC, window_workers=4)

    assert outcome.state == "review"
    assert [i["doc"] for i in queue.items("sections")] == [DOC]
    kept = read_json(MapLayout(topic).partial_file(DOC))["windows"]
    assert len(kept) == windows - 1

    second = FakeProvider({"sections": model.sections})
    again = extract_document(topic, Ledger(second), queue, DOC, window_workers=4)
    assert again.state == "written"
    assert len(second.calls) == 1  # only the window that failed is paid again


def test_a_usage_limit_keeps_the_windows_done_for_the_next_run(vault):
    topic = _book(vault)
    windows = _windows(topic)
    model = Model()
    calls = {"n": 0}
    lock = threading.Lock()

    def limited(request):
        with lock:
            calls["n"] += 1
            n = calls["n"]
        if n == 2:
            raise UsageLimit("usage limit reached")
        return model.sections(request)

    queue = ReviewQueue(MapLayout(topic))
    with pytest.raises(UsageLimit):
        extract_document(
            topic, Ledger(FakeProvider({"sections": limited})), queue, DOC, window_workers=2
        )
    kept = read_json(MapLayout(topic).partial_file(DOC))["windows"]
    assert 1 <= len(kept) < windows
    assert calls["n"] < windows  # no new window left after the limit

    second = FakeProvider({"sections": model.sections})
    outcome = extract_document(topic, Ledger(second), queue, DOC, window_workers=2)
    assert outcome.state == "written"
    assert len(second.calls) == windows - len(kept)


def test_the_backfill_passes_its_window_workers(vault, monkeypatch):
    _book(vault, parts=2)
    seen = []
    from kb_map import backfill as backfill_module

    real = backfill_module.extract_safely

    def spy(*args, **kwargs):
        seen.append(kwargs.get("window_workers"))
        return real(*args, **kwargs)

    monkeypatch.setattr(backfill_module, "extract_safely", spy)
    provider = Model().provider()
    monkeypatch.setattr(_common, "provider_factory", lambda args, v: provider)
    code = cli.main(
        [
            "--vault",
            str(vault),
            "backfill",
            TOPIC,
            "--window-workers",
            "3",
            "--pilot",
            "--pilot-docs",
            "1",
        ]
    )
    assert code == 0
    assert seen and all(w == 3 for w in seen)


def test_a_window_cut_at_its_output_budget_is_asked_again_with_more_room(vault):
    topic = _book(vault, parts=2)
    model = Model()
    model.cut_below["sections"] = 12_000  # 8,000 tokens are not enough for these windows
    asked: list[int] = []
    provider = model.provider()
    answer = provider.ask

    def spy(request):
        asked.append(request.max_tokens)
        return answer(request)

    provider.ask = spy
    queue = ReviewQueue(MapLayout(topic))

    outcome = extract_document(topic, Ledger(provider), queue, DOC)

    assert outcome.state == "written"
    assert 8_000 in asked and max(asked) >= 12_000
    assert asked.count(8_000) == _windows(topic)  # a cut is never asked again at the same size
