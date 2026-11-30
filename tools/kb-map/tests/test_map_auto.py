"""KBC-142: the map follows every insert by itself, for any collection, and one bad file never
stops a run (the owner's request of 2026-11-29)."""

import json

import pytest

from conftest import TOPIC, write_doc
from corpus import ML, OTHER, POLARIDADE, RITMO, VIBRACAO, build_corpus
from fakes import Model
from kb_map import cli
from kb_map.backfill import Backfill, BackfillState
from kb_map.check import run_check
from kb_map.commands import _common
from kb_map.layout import MapLayout, read_json
from kb_map.lock import map_lock
from kb_map.providers import Ledger, Request
from kb_map.status import MAX_ATTEMPTS
from kb_map.tree import COLLECTION_ORIGIN, Tree
from kb_map.vault import Vault

LATE = """# O ritmo tardio

O ritmo volta: o pêndulo não para.
"""


@pytest.fixture
def model(monkeypatch):
    scripted = Model()
    scripted.fake = scripted.provider(usd_per_call=0.001)
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: scripted.fake)
    return scripted


class Breaks:
    """The model, but the sections of the sources named break in a way nobody foresaw."""

    def __init__(self, inner, docs: set[str], error: Exception) -> None:
        self.inner = inner
        self.docs = docs
        self.error = error
        self.name = inner.name
        self.calls = inner.calls

    def ask(self, request: Request):
        if request.task == "sections" and request.payload["document"]["id"] in self.docs:
            self.inner.calls.append(request)
            raise self.error
        return self.inner.ask(request)


def _update(vault, *args, topic=TOPIC):
    return cli.main(["--vault", str(vault), "update", topic, *args])


def _json(capsys):
    return json.loads(capsys.readouterr().out.strip().splitlines()[-1])


def _sections_asked(model, doc):
    return [
        c for c in model.fake.calls if c.task == "sections" and c.payload["document"]["id"] == doc
    ]


def _without_concepts(vault):
    write_doc(vault, "raw/articles/ritmo-ml.md", RITMO, title="Aula sobre o ritmo", **ML)
    write_doc(vault, "raw/articles/polaridade.md", POLARIDADE, title="O Caibalion", **OTHER)
    write_doc(vault, "raw/articles/vibracao-ml.md", VIBRACAO, title="Aula sobre a vibração", **ML)
    return Vault(vault).topic(TOPIC)


# ---- a collection with no concept ---------------------------------------------------------------


def test_a_collection_without_concepts_gets_a_whole_map_from_its_first_update(vault, model, capsys):
    topic = _without_concepts(vault)
    first, *others = topic.documents()

    # As a job does it: its own source, then the catch-up (a small collection is built whole).
    assert _update(vault, "--doc", first, "--catch-up", "--json") == 0

    result = _json(capsys)
    assert result["mapped"] == [first]
    assert sorted(result["catch_up"]["mapped"]) == others
    assert result["pending"] == {} and result["catch_up"]["pending"] == {}
    layout = MapLayout(topic)
    tree = Tree.load(layout)
    roots = tree.roots()
    assert [(r.id, r.origin, r.concept) for r in roots] == [("hermetismo", COLLECTION_ORIGIN, None)]
    assert {c.name for c in tree.children("hermetismo")} == {"Ritmo", "Polaridade", "Vibração"}
    # Every section placed by code in the collection, then split by the model: no assign call
    # was needed while the collection was the only node.
    assert "assign" not in model.fake.tasks()
    assert run_check(topic) == []
    page = vault / TOPIC / "wiki/subjects/Hermetismo.md"
    assert "kb_map" in page.read_text(encoding="utf-8")
    assert cli.main(["--vault", str(vault), "paths", TOPIC]) == 0
    assert "wiki/subjects/Hermetismo.md" in capsys.readouterr().out


def test_the_collection_root_keeps_its_id_and_new_sources_find_their_subject(vault, model, capsys):
    topic = _without_concepts(vault)
    assert _update(vault, "--json") == 0
    capsys.readouterr()
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)

    assert _update(vault, "--doc", doc, "--json") == 0

    assert doc in _json(capsys)["mapped"]
    tree = Tree.load(MapLayout(topic))
    assert [r.id for r in tree.roots()] == ["hermetismo"]
    placed = {n for k, a in tree.assignments.items() if k.startswith(doc) for n in a.nodes}
    assert placed == {"ritmo"}
    assert run_check(topic) == []


def test_a_collection_with_concepts_keeps_them_as_its_roots(vault, model, capsys):
    topic = build_corpus(vault, with_recipe=False)

    assert _update(vault, "--json") == 0

    roots = Tree.load(MapLayout(topic)).roots()
    assert {r.id for r in roots} == {"sete-principios", "cabala"}
    assert all(r.origin is None and r.concept for r in roots)


# ---- nothing waits for a person -----------------------------------------------------------------


def test_catch_up_maps_what_an_earlier_run_never_recorded_after_the_named_source(
    vault, model, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    missed = write_doc(vault, "raw/articles/perdido.md", LATE, title="Perdido", **ML)
    named = write_doc(
        vault, "raw/articles/novo.md", LATE.replace("tardio", "novo"), title="Novo", **ML
    )
    capsys.readouterr()
    model.fake.calls.clear()

    assert _update(vault, "--doc", named, "--catch-up", "--json") == 0

    result = _json(capsys)
    assert result["mapped"] == [named]
    assert result["catch_up"]["mapped"] == [missed]
    asked = [c.payload["document"]["id"] for c in model.fake.calls if c.task == "sections"]
    assert asked == [named, missed]
    assert run_check(topic) == []


def test_without_catch_up_a_named_update_leaves_the_others_alone(vault, model, capsys):
    build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    missed = write_doc(vault, "raw/articles/perdido.md", LATE, title="Perdido", **ML)
    named = write_doc(
        vault, "raw/articles/novo.md", LATE.replace("tardio", "novo"), title="Novo", **ML
    )
    capsys.readouterr()

    assert _update(vault, "--doc", named, "--json") == 0

    assert _json(capsys)["mapped"] == [named]
    assert not _sections_asked(model, missed)


def test_a_budget_that_ends_in_the_first_build_leaves_the_rest_pending_and_the_next_finishes(
    vault, model, capsys
):
    topic = _without_concepts(vault)

    assert _update(vault, "--max-usd", "0.0015", "--json") == 3

    first = _json(capsys)
    assert first["pending"] and not Tree.load(MapLayout(topic)).nodes
    assert run_check(topic) == []  # pending sources are accepted: the map can still go

    assert _update(vault, "--json") == 0

    assert _json(capsys)["pending"] == {}
    assert run_check(topic) == []


# ---- one bad file -------------------------------------------------------------------------------


def test_a_source_that_breaks_is_pending_with_why_and_the_others_are_mapped(
    vault, model, monkeypatch, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    bad = "raw/articles/polaridade.md"
    broken = Breaks(model.fake, {bad}, KeyError("sections"))
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: broken)

    assert _update(vault, "--json") == 0

    result = _json(capsys)
    assert set(result["mapped"]) == set(topic.documents()) - {bad}
    assert "KeyError" in result["pending"][bad]
    queue = read_json(MapLayout(topic).review_queue_file)
    assert any(item["key"] == f"sections:{bad}" for item in queue)
    assert run_check(topic) == []


def test_a_source_that_keeps_failing_is_left_alone_until_it_changes_or_is_named(
    vault, model, monkeypatch, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    bad = "raw/articles/polaridade.md"
    broken = Breaks(model.fake, {bad}, RuntimeError("the converter left garbage"))
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: broken)
    for _ in range(MAX_ATTEMPTS):
        assert _update(vault, "--catch-up", "--json") == 0
    status = read_json(MapLayout(topic).status_file)
    assert status["pending"][bad]["attempts"] == MAX_ATTEMPTS
    assert "falhou 3 vezes" in status["pending"][bad]["reason"]
    tried = len(_sections_asked(model, bad))
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0
    assert len(_sections_asked(model, bad)) == tried  # not again by itself
    assert bad not in _json(capsys)["catch_up"]["pending"]
    assert bad in read_json(MapLayout(topic).status_file)["pending"]

    assert _update(vault, "--doc", bad, "--json") == 0
    assert len(_sections_asked(model, bad)) > tried  # named, it is tried

    write_doc(vault, bad, POLARIDADE + "\nMais um parágrafo.\n", title="O Caibalion", **OTHER)
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: model.fake)
    assert _update(vault, "--catch-up", "--json") == 0
    assert bad in _json(capsys)["catch_up"]["mapped"]  # a new content: tried and mapped


def test_a_file_with_bytes_that_are_not_utf8_never_stops_the_update(vault, model, capsys):
    topic = build_corpus(vault, with_recipe=False)
    path = vault / TOPIC / "raw/articles/latin1.md"
    path.write_bytes(
        "---\ntitle: Latin\n---\n# Ritmo\n\nO ritmo e o p\xeandulo.\n".encode("latin-1")
    )

    assert _update(vault, "--json") == 0

    result = _json(capsys)
    assert set(result["mapped"]) == set(topic.documents())
    assert run_check(topic) == []


def test_a_dossier_that_breaks_is_compiled_again_by_the_next_update(
    vault, model, monkeypatch, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    calls = {"n": 0}
    real = model.dossier

    def breaks_once(request):
        if request.payload["subject"]["name"] == "Ritmo" and calls["n"] == 0:
            calls["n"] += 1
            raise ValueError("an answer of a shape nobody expected")
        return real(request)

    model.fake.handlers["dossier"] = breaks_once
    assert _update(vault, "--json") == 0
    capsys.readouterr()
    layout = MapLayout(topic)
    assert run_check(topic) == []  # the sources it held are pending, the rest is exact

    assert _update(vault, "--json") == 0

    assert _json(capsys)["pending"] == {}
    assert read_json(layout.dossier_file("ritmo"))
    assert run_check(topic) == []


def test_a_sub_collection_has_a_lock_of_its_own(vault):
    nested = vault / "udv" / "palavra-do-mestre"
    (nested / "raw").mkdir(parents=True)
    (vault / "udv" / "topic.yaml").write_text("slug: udv\ntitle: UDV\n", encoding="utf-8")
    (nested / "topic.yaml").write_text(
        "slug: udv/palavra-do-mestre\ntitle: Palavra do Mestre\n", encoding="utf-8"
    )
    topic = Vault(vault).topic("udv/palavra-do-mestre")

    with map_lock(topic, 0):
        assert (vault / ".kb-map.udv__palavra-do-mestre.lock").exists()


def test_the_backfill_marks_a_source_that_breaks_and_maps_the_others(vault, model):
    topic = build_corpus(vault, with_recipe=False)
    bad = "raw/articles/polaridade.md"
    state = BackfillState.load(MapLayout(topic))
    state.data["pilot"] = {"docs": [], "finished_at": "x", "approved_at": "2026-11-29"}
    state.save()
    said: list[str] = []

    for workers in (1, 2):
        broken = Breaks(model.provider(), {bad}, KeyError("boom"))
        code = Backfill(topic, Ledger(broken), say=said.append, workers=workers).run(
            pilot=False, subject=None
        )
        assert code == 0

    docs = read_json(MapLayout(topic).backfill_file)["docs"]
    assert docs[bad]["state"] == "review"
    assert all(docs[d]["state"] == "done" for d in topic.documents() if d != bad)
    assert any("KeyError" in line for line in said)


def test_the_sections_command_marks_a_source_that_breaks_and_goes_on(
    vault, model, monkeypatch, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    bad = "raw/articles/polaridade.md"
    broken = Breaks(model.fake, {bad}, KeyError("boom"))
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: broken)

    assert cli.main(["--vault", str(vault), "sections", TOPIC]) == 0

    out = capsys.readouterr().out
    assert f"review    {bad} (KeyError" in out
    layout = MapLayout(topic)
    assert set(layout.section_docs()) == set(topic.documents()) - {bad}


def test_what_waited_for_the_backfill_is_mapped_when_it_ends(vault, model, capsys):
    topic = build_corpus(vault, with_recipe=False)
    layout = MapLayout(topic)
    state = BackfillState.load(layout)
    state.data["pilot"] = {"docs": [], "finished_at": "x", "approved_at": "2026-11-29"}
    state.save()
    doc = "raw/articles/ritmo-ml.md"
    model.fake.calls.clear()
    # The transcriber, mid-backfill: its own source waits, the catch-up touches nothing.
    assert _update(vault, "--doc", doc, "--catch-up", "--json") == 0
    result = _json(capsys)
    assert "backfill" in result["pending"][doc]
    assert result["catch_up"]["skipped"] and result["catch_up"]["pending"] == {}
    assert model.fake.calls == []

    Backfill(topic, Ledger(model.provider()), say=lambda _line: None).run(pilot=False, subject=None)

    status = read_json(layout.status_file)
    assert status["pending"] == {}
    assert set(status["mapped"]) == set(topic.documents())
    assert run_check(topic) == []


def test_the_pilot_never_leaves_a_source_it_mapped_pending(vault, model, capsys):
    topic = build_corpus(vault, with_recipe=False)
    layout = MapLayout(topic)
    doc = "raw/articles/ritmo-ml.md"
    # The pilot has cut this source and has no tree yet when a job asks for it.
    BackfillState.load(layout).save()
    from kb_map.extract import extract_document
    from kb_map.layout import ReviewQueue

    extract_document(topic, Ledger(model.provider()), ReviewQueue(layout), doc)
    assert _update(vault, "--doc", doc, "--json") == 0
    assert doc not in _json(capsys)["pending"]  # already cut: not marked
    other = "raw/articles/polaridade.md"
    assert _update(vault, "--doc", other, "--json") == 0
    assert "backfill" in _json(capsys)["pending"][other]

    Backfill(topic, Ledger(model.provider()), say=lambda _line: None).run(
        pilot=True, subject=None, pilot_docs=3
    )

    status = read_json(layout.status_file)
    assert other not in status["pending"]  # the pilot mapped it: no longer pending
    assert set(status["mapped"]) == set(topic.documents())


# ---- the review's round 1: what a job pays, and for how long ------------------------------------


def _many(vault, count, start=0):
    return [
        write_doc(
            vault,
            f"raw/articles/extra-{n:02d}.md",
            f"# Extra {n}\n\nO ritmo e o pêndulo, parte {n}.\n",
            title=f"Extra {n}",
            **ML,
        )
        for n in range(start, start + count)
    ]


def test_a_retry_that_answers_is_no_failure_of_the_tree(vault, model, capsys):
    build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    calls = {"n": 0}
    real = model.assign

    def once_down(request):
        calls["n"] += 1
        if calls["n"] == 1:
            from kb_map.providers import ProviderError

            raise ProviderError("OpenRouter answered HTTP 502")
        return real(request)

    model.fake.handlers["assign"] = once_down
    capsys.readouterr()

    assert _update(vault, "--doc", doc, "--json") == 0

    result = _json(capsys)
    assert result["mapped"] == [doc] and result["pending"] == {}


def _bad_answer(task, model):
    """What the model answers wrong for this content (not an outage): counted."""
    if task == "assign":
        return lambda _request: "not json at all"
    if task == "dossier":
        real = model.dossier

        def forgets(request):
            answer = real(request)
            for aspect in answer["aspects"]:
                aspect["sections"] = [k for k in aspect["sections"] if "tardio" not in k]
                aspect["statements"] = [
                    st for st in aspect["statements"] if not any("tardio" in c for c in st["cites"])
                ]
            return answer

        model.fill_forgets = True
        return forgets
    return lambda _request: {"sections": [{"start": 0, "end": 1, "status": "ok"}]}


@pytest.mark.parametrize("task", ["sections", "assign", "dossier"])
def test_a_source_whose_content_keeps_failing_stops_being_paid_for(vault, model, capsys, task):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    model.fake.handlers[task] = _bad_answer(task, model)
    assert _update(vault, "--doc", doc, "--json") == 0  # the job
    for _ in range(MAX_ATTEMPTS - 1):
        assert _update(vault, "--catch-up", "--json") == 0  # the next jobs' catch-up
    status = read_json(MapLayout(topic).status_file)["pending"][doc]
    assert status["attempts"] == MAX_ATTEMPTS
    model.fake.calls.clear()

    assert _update(vault, "--catch-up", "--json") == 0

    assert model.fake.calls == []  # never paid for again by itself
    assert run_check(topic) == []


@pytest.mark.parametrize("task", ["sections", "assign", "dossier"])
@pytest.mark.parametrize(
    "error",
    [
        "OpenRouter could not be reached: timed out",
        "OpenRouter answered HTTP 429: rate limited",
        "OpenRouter answered HTTP 402: insufficient credits",
        "OpenRouter answered HTTP 503",
    ],
)
def test_an_outage_never_counts_and_the_next_job_tries_again(vault, model, capsys, task, error):
    # The provider tells an outage apart (test_providers.py); here it says so.
    from kb_map.providers import ProviderUnavailable

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    real = model.fake.handlers[task]

    def down(_request):
        raise ProviderUnavailable(error)

    model.fake.handlers[task] = down
    assert _update(vault, "--doc", doc, "--json") == 0
    for _ in range(MAX_ATTEMPTS + 2):
        assert _update(vault, "--catch-up", "--json") == 0
    entry = read_json(MapLayout(topic).status_file)["pending"][doc]
    assert "attempts" not in entry  # an outage is no fault of the content
    assert entry["reason"]

    model.fake.handlers[task] = real  # the provider is back
    capsys.readouterr()
    assert _update(vault, "--catch-up", "--json") == 0
    assert doc in _json(capsys)["catch_up"]["mapped"]
    assert run_check(topic) == []


def test_a_missing_key_is_an_outage_not_a_fault_of_the_content(vault, model, capsys, monkeypatch):
    from kb_map.providers.keys import KeyMissing

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    real = model.fake.handlers["sections"]

    def no_key(_request):
        raise KeyMissing("no OpenRouter key: store one with `transcriber keys set`")

    model.fake.handlers["sections"] = no_key
    for _ in range(MAX_ATTEMPTS + 1):
        assert _update(vault, "--doc", doc, "--json") == 0
    entry = read_json(MapLayout(topic).status_file)["pending"][doc]
    assert "attempts" not in entry
    model.fake.handlers["sections"] = real
    assert _update(vault, "--catch-up", "--json") == 0
    assert doc in read_json(MapLayout(topic).status_file)["mapped"]


def test_the_catch_up_takes_a_few_sources_per_job_and_leaves_the_rest_untouched(
    vault, model, capsys
):
    from kb_map.update import CATCH_UP_MAX_DOCS

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    extra = _many(vault, CATCH_UP_MAX_DOCS + 5)
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    caught = _json(capsys)["catch_up"]
    assert len(caught["mapped"]) == CATCH_UP_MAX_DOCS
    status = read_json(MapLayout(topic).status_file)
    assert not set(extra) & set(status["pending"])  # the rest is untouched, not marked
    assert _update(vault, "--catch-up", "--json") == 0
    assert len(_json(capsys)["catch_up"]["mapped"]) == 5


def test_the_catch_up_starts_nothing_once_its_time_is_over(vault, model):
    from kb_map.update import run_catch_up

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    _many(vault, 3)
    model.fake.calls.clear()

    report = run_catch_up(topic, Ledger(model.fake), seconds=0)

    assert model.fake.calls == []
    assert report.mapped == [] and report.pending == {}


def test_a_large_collection_without_a_map_is_never_built_by_a_job(vault, model, capsys):
    from kb_map.update import BOOTSTRAP_MAX_SOURCES, REASON_AWAITS_BACKFILL

    _without_concepts(vault)
    extra = _many(vault, BOOTSTRAP_MAX_SOURCES)
    doc = extra[0]
    model.fake.calls.clear()

    assert _update(vault, "--doc", doc, "--catch-up", "--json") == 0
    assert _update(vault, "--doc", doc, "--catch-up", "--json") == 0  # the next job

    result = _json(capsys)
    assert result["pending"] == {doc: REASON_AWAITS_BACKFILL}
    assert result["catch_up"]["skipped"]
    assert model.fake.calls == []
    log = (vault / TOPIC / "log.md").read_text(encoding="utf-8")
    assert log.count(f"- pendente: {doc}") == 1  # said once, not on every job


def test_the_catch_up_pays_from_its_own_ceiling_never_the_jobs(vault, model, capsys):
    build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    named = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    _many(vault, 10)
    capsys.readouterr()

    code = _update(vault, "--doc", named, "--catch-up", "--catch-up-max-usd", "0.003", "--json")

    assert code == 0  # the catch-up's ceiling never makes the job's update fail
    result = _json(capsys)
    assert result["mapped"] == [named]
    named_calls = 3  # sections, assign, one dossier
    assert result["spent_usd"] == pytest.approx(0.001 * named_calls)
    assert 0 < result["catch_up"]["spent_usd"] <= 0.004
    assert len(result["catch_up"]["mapped"]) < 10


def test_a_first_build_stopped_by_the_budget_keeps_what_it_placed(vault, model, monkeypatch):
    from kb_map import tree as tree_module

    monkeypatch.setattr(tree_module, "ASSIGN_BATCH", 2)
    topic = build_corpus(vault, with_recipe=False)
    layout = MapLayout(topic)
    sections = 3  # one call per source
    assert _update(vault, "--max-usd", f"{0.001 * (sections + 2):.4f}") == 3

    placed = set(Tree.load(layout).assignments)
    assert placed  # the batches paid for are kept
    model.fake.calls.clear()

    assert _update(vault) == 0

    asked = {
        s["key"] for c in model.fake.calls if c.task == "assign" for s in c.payload["sections"]
    }
    assert not asked & placed  # never paid for twice
    assert run_check(topic) == []


# The same file hashed here and by the API (apps/api/src/modules/catalog/map-status.test.ts):
# CRLF and decomposed accents. Change both or neither.
BODY_HASH_GOLDEN = "6d631a29c9cdbb097198049d6373bacb5e67e23513900d713337e9ac747e5736"


def test_the_body_hash_is_the_one_the_api_computes_for_the_same_file(vault):
    from pathlib import Path

    source = Path(__file__).parent / "fixtures" / "body-hash-golden.md"
    assert b"\r\n" in source.read_bytes()  # kept as it is by .gitattributes
    target = vault / TOPIC / "raw" / "golden.md"
    target.parent.mkdir(parents=True)
    target.write_bytes(source.read_bytes())

    assert Vault(vault).topic(TOPIC).read("raw/golden.md").body_sha256 == BODY_HASH_GOLDEN


def test_the_sync_prune_never_asks_the_model_nor_drops_what_waits_for_the_owner(vault, model):
    from kb_map.layout import ReviewQueue

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault) == 0
    layout = MapLayout(topic)
    queue = ReviewQueue(layout)
    queue.put("dossier", "ritmo", node="ritmo", reason="the owner looks at it")
    queue.save()
    layout.dossier_file("ritmo").unlink()  # a node left inexact
    (vault / TOPIC / "raw/articles/polaridade.md").unlink()
    model.fake.calls.clear()

    assert _update(vault, "--prune") == 0

    assert model.fake.calls == []
    assert any(i["key"] == "dossier:ritmo" for i in ReviewQueue(layout).items("dossier"))


def test_the_catch_up_goes_round_and_a_stuck_head_never_blocks_the_rest(vault, model, capsys):
    from kb_map.providers import ProviderUnavailable
    from kb_map.update import CATCH_UP_MAX_DOCS

    build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    stuck = _many(vault, CATCH_UP_MAX_DOCS + 5)  # "extra-…": first by name
    real = model.fake.handlers["sections"]

    def down_for_extra(request):
        if "extra-" in request.payload["document"]["id"]:
            raise ProviderUnavailable("OpenRouter answered HTTP 503")
        return real(request)

    model.fake.handlers["sections"] = down_for_extra
    for _ in range(2):
        assert _update(vault, "--catch-up", "--json") == 0
    tried = {c.payload["document"]["id"] for c in model.fake.calls if c.task == "sections"}
    assert set(stuck) <= tried  # every stuck source had its turn, not the first 20 again
    late = write_doc(vault, "raw/articles/zz-tardio.md", LATE, title="Tardio", **ML)
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    assert late in _json(capsys)["catch_up"]["mapped"]  # reached despite 25 stuck before it


OTHER_DOC = "# O pêndulo novo\n\nO ritmo do pêndulo, outra vez.\n"


def test_a_source_that_gave_up_is_never_placed_at_another_jobs_expense(vault, model, capsys):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    bad = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    real = model.fake.handlers["assign"]

    def bad_for_tardio(request):
        if any("tardio" in s["key"] for s in request.payload["sections"]):
            return "not json at all"
        return real(request)

    model.fake.handlers["assign"] = bad_for_tardio
    assert _update(vault, "--doc", bad, "--json") == 0
    for _ in range(MAX_ATTEMPTS - 1):
        assert _update(vault, "--catch-up", "--json") == 0
    assert read_json(MapLayout(topic).status_file)["pending"][bad]["attempts"] == MAX_ATTEMPTS
    capsys.readouterr()
    model.fake.calls.clear()
    good = write_doc(vault, "raw/articles/novo.md", OTHER_DOC, title="Novo", **ML)

    assert _update(vault, "--doc", good, "--json") == 0

    result = _json(capsys)
    asked = [
        s["key"] for c in model.fake.calls if c.task == "assign" for s in c.payload["sections"]
    ]
    assert not any("tardio" in k for k in asked)  # not paid for again
    assert result["mapped"] == [good] and result["pending"] == {}
    assert good not in read_json(MapLayout(topic).status_file)["pending"]
    assert run_check(topic) == []


def test_the_job_never_pays_to_place_a_source_an_outage_left_out(vault, model, capsys):
    from kb_map.providers import ProviderUnavailable

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    left = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    real = model.fake.handlers["assign"]

    def down(_request):
        raise ProviderUnavailable("OpenRouter answered HTTP 503")

    model.fake.handlers["assign"] = down
    assert _update(vault, "--doc", left, "--json") == 0
    model.fake.handlers["assign"] = real
    model.fake.calls.clear()
    capsys.readouterr()
    good = write_doc(vault, "raw/articles/novo.md", OTHER_DOC, title="Novo", **ML)

    assert _update(vault, "--doc", good, "--json") == 0  # a job, no catch-up

    asked = [
        s["key"] for c in model.fake.calls if c.task == "assign" for s in c.payload["sections"]
    ]
    assert asked and all(k.startswith(good) for k in asked)
    result = _json(capsys)
    assert result["mapped"] == [good]
    tree = Tree.load(MapLayout(topic))
    assert not any(k.startswith(left) for k in tree.assignments)  # still waits, unplaced
    assert left in read_json(MapLayout(topic).status_file)["pending"]
    assert run_check(topic) == []


def test_a_batch_that_fails_takes_out_only_the_sources_it_held(vault, model, monkeypatch, capsys):
    from kb_map import tree as tree_module

    monkeypatch.setattr(tree_module, "ASSIGN_BATCH", 1)
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    bad = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    good = write_doc(vault, "raw/articles/novo.md", OTHER_DOC, title="Novo", **ML)
    real = model.fake.handlers["assign"]

    def bad_for_tardio(request):
        if any("tardio" in s["key"] for s in request.payload["sections"]):
            return "not json at all"
        return real(request)

    model.fake.handlers["assign"] = bad_for_tardio
    capsys.readouterr()

    assert _update(vault, "--doc", bad, "--doc", good, "--json") == 0

    result = _json(capsys)
    assert result["mapped"] == [good]  # its good batch is kept
    status = read_json(MapLayout(topic).status_file)["pending"]
    assert status[bad]["attempts"] == 1
    assert good not in status
    assert run_check(topic) == []


def test_the_catch_up_makes_no_call_once_its_time_is_over_in_any_phase(vault, model):
    from kb_map.update import run_catch_up

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    MapLayout(topic).dossier_file("ritmo").unlink()  # a node left inexact by a stopped run
    model.fake.calls.clear()

    run_catch_up(topic, Ledger(model.fake), seconds=0)

    assert model.fake.calls == []


def test_the_catch_up_stops_at_its_call_ceiling_even_when_calls_cost_nothing(
    vault, model, monkeypatch
):
    from kb_map import update as update_module

    monkeypatch.setattr(update_module, "CATCH_UP_MAX_CALLS", 2)
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    _many(vault, 5)
    free = model.provider(usd_per_call=0.0)  # a model that reports no cost

    update_module.run_catch_up(topic, Ledger(free))

    assert len(free.calls) <= 2


def test_the_pilot_resolves_what_awaited_the_backfill(vault, model, capsys):
    from kb_map.update import BOOTSTRAP_MAX_SOURCES, REASON_AWAITS_BACKFILL

    topic = _without_concepts(vault)
    doc = _many(vault, BOOTSTRAP_MAX_SOURCES)[0]
    assert _update(vault, "--doc", doc, "--catch-up", "--json") == 0
    assert _json(capsys)["pending"] == {doc: REASON_AWAITS_BACKFILL}

    Backfill(topic, Ledger(model.provider()), say=lambda _line: None).run(
        pilot=True, subject=None, pilot_docs=100, pinned=[doc]
    )

    status = read_json(MapLayout(topic).status_file)
    assert doc not in status["pending"] and doc in status["mapped"]


def test_an_update_that_changes_nothing_writes_no_map_file_again(vault, model):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault) == 0
    layout = MapLayout(topic)
    files = [layout.entities_file, layout.affects_file, layout.tree_file, layout.status_file]
    before = {f: f.stat().st_mtime_ns for f in files}
    import time as clock

    clock.sleep(0.01)

    assert _update(vault, "--prune") == 0
    assert _update(vault) == 0

    assert {f: f.stat().st_mtime_ns for f in files} == before


RECORDING = """# Hinário do Mestre

Gravação: sessão de 12 de março de 1998

[0:00] **José Laércio do Egito:** O ritmo da sessão segue o pêndulo do hinário.

[0:41] **José Laércio do Egito:** A polaridade une quem canta e quem escuta.
"""


def test_a_heading_answered_ok_with_no_proposition_is_out_of_the_map_not_a_failure(
    vault, model, capsys
):
    """Seen with deepseek-v4-flash on a short UDV recording: the title and the "Gravação"
    line came back `ok` with no proposition, and the whole document failed."""
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/media/hinario.md", RECORDING, title="Hinário", **ML)
    real = model.sections

    def header_without_teaching(request):
        answer = real(request)
        first = answer["sections"][0]
        first["status"] = "ok"
        first["propositions"] = []
        first.pop("reason", None)
        return answer

    model.fake.handlers["sections"] = header_without_teaching
    capsys.readouterr()

    assert _update(vault, "--doc", doc, "--json") == 0

    result = _json(capsys)
    assert result["mapped"] == [doc] and result["pending"] == {}
    from kb_map.sectionsdb import load_document_sections

    sections = load_document_sections(MapLayout(topic), doc)["sections"]
    assert sections[0]["status"] == "fora-do-mapa"
    assert sections[0]["reason"] == "sem ensinamento"
    assert any(s["status"] == "ok" for s in sections[1:])
    assert run_check(topic) == []


def test_an_ok_section_with_no_context_is_out_of_the_map_too():
    from kb_map.extract import _normalise
    from kb_map.vault import Document

    doc = Document("raw/a.md", None, {"author": "A", "author_group": "outros-autores"}, "x")
    item = {"start": 0, "end": 54, "status": "ok", "propositions": [{"text": "Uma ideia."}]}
    assert _normalise(item, doc) == {
        "start": 0,
        "end": 54,
        "status": "fora-do-mapa",
        "reason": "sem ensinamento",
    }


# ---- QA's F-1, F-3, F-4 and the idle worker's check ------------------------------------------


def test_a_pending_source_mapped_by_a_later_run_counts_as_mapped(vault, model, monkeypatch, capsys):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    # Cut and placed, then the run's calls end before its dossier: placed, pending.
    from kb_map.update import Updater

    Updater(topic, Ledger(model.fake, max_calls=2)).run([doc])
    assert doc in read_json(MapLayout(topic).status_file)["pending"]
    assert any(k.startswith(doc) for k in Tree.load(MapLayout(topic)).assignments)
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    assert doc in _json(capsys)["catch_up"]["mapped"]
    log = (vault / TOPIC / "log.md").read_text(encoding="utf-8")
    assert log.count(f"- mapeado: {doc}") == 1
    assert run_check(topic) == []


def test_a_busy_map_still_records_the_jobs_sources_as_pending(vault, model, capsys):
    import subprocess
    import sys

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    holder = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import time,fcntl,sys; f=open(sys.argv[1],'a+'); "
            "fcntl.flock(f, fcntl.LOCK_EX); print('held', flush=True); time.sleep(5)",
            str(vault / f".kb-map.{TOPIC}.lock"),
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    assert holder.stdout.readline().strip() == "held"
    try:
        assert _update(vault, "--doc", doc, "--lock-wait", "0.2", "--json") == 0
    finally:
        holder.kill()

    status = read_json(MapLayout(topic).status_file)
    assert "another kb-map run" in status["pending"][doc]["reason"]
    assert set(status["mapped"]) == set(topic.documents()) - {doc}


def test_a_large_collection_without_a_tree_names_every_unmapped_source_once(vault, model, capsys):
    from kb_map.update import BOOTSTRAP_MAX_SOURCES, REASON_AWAITS_BACKFILL

    topic = _without_concepts(vault)
    extra = _many(vault, BOOTSTRAP_MAX_SOURCES)
    model.fake.calls.clear()

    assert _update(vault, "--doc", extra[0], "--json") == 0

    layout = MapLayout(topic)
    pending = read_json(layout.status_file)["pending"]
    assert set(pending) == set(topic.documents())
    assert {e["reason"] for e in pending.values()} == {REASON_AWAITS_BACKFILL}
    assert model.fake.calls == []
    written = layout.status_file.stat().st_mtime_ns
    import time as clock

    clock.sleep(0.01)
    assert _update(vault, "--doc", extra[1], "--json") == 0
    assert layout.status_file.stat().st_mtime_ns == written  # nothing new: not written again


def test_behind_tells_cheaply_whether_a_collection_needs_a_catch_up(vault, model, capsys):
    from kb_map.update import BOOTSTRAP_MAX_SOURCES

    build_corpus(vault, with_recipe=False)

    def behind():
        capsys.readouterr()
        assert cli.main(["--vault", str(vault), "behind", TOPIC]) == 0
        return json.loads(capsys.readouterr().out.strip().splitlines()[-1])

    assert behind()["behind"] is True  # a small collection with no map yet
    assert _update(vault, "--json") == 0
    model.fake.calls.clear()
    assert behind()["behind"] is False
    write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    assert behind()["behind"] is True
    assert model.fake.calls == []  # never a model call

    big = vault / "grande"
    (big / "raw").mkdir(parents=True)
    (big / "topic.yaml").write_text("slug: grande\ntitle: Grande\n", encoding="utf-8")
    for n in range(BOOTSTRAP_MAX_SOURCES + 1):
        (big / "raw" / f"{n}.md").write_text(f"---\ntitle: {n}\n---\n# {n}\n\nO ritmo.\n", "utf-8")
    capsys.readouterr()
    assert cli.main(["--vault", str(vault), "behind", "grande"]) == 0
    answer = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert answer["behind"] is False and "backfill" in answer["why"]


# ---- QA (upkeep): progress, not the presence of keys --------------------------------------------


class _Raising:
    def __init__(self, inner, err):
        self.inner, self.err, self.name, self.calls = inner, err, inner.name, inner.calls

    def ask(self, request):
        self.calls.append(request)
        raise self.err


def _left_inexact(vault, model):
    """A source placed whose node's dossier a stopped run never compiled."""
    from kb_map.update import Updater

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    doc = write_doc(vault, "raw/articles/tardio.md", LATE, title="Tardio", **ML)
    Updater(topic, Ledger(model.fake, max_calls=2)).run([doc])
    return topic, doc


@pytest.mark.parametrize(
    "error",
    [
        "usage",
        "budget",
    ],
)
def test_a_catch_up_stopped_again_and_again_reports_no_progress(
    vault, model, monkeypatch, capsys, error
):
    from kb_map.providers import BudgetExceeded, UsageLimit

    topic, doc = _left_inexact(vault, model)
    err = UsageLimit("usage window") if error == "usage" else BudgetExceeded("100 calls")
    monkeypatch.setattr(_common, "provider_factory", lambda a, v: _Raising(model.fake, err))
    log_before = None
    rounds = []
    for _ in range(3):
        capsys.readouterr()
        assert _update(vault, "--catch-up", "--json") == 0
        rounds.append(_json(capsys)["catch_up"])
        log = (vault / TOPIC / "log.md").read_text(encoding="utf-8")
        if log_before is not None:
            assert log == log_before  # no line repeated round after round
        log_before = log

    for caught in rounds:
        assert caught["progress"] is False
        assert caught["nodes"] == [] and caught["mapped"] == []
    # The first round says why it stopped (a new reason); the next ones say nothing new.
    assert [c["newly_pending"] for c in rounds[1:]] == [{}, {}]
    assert doc in read_json(MapLayout(topic).status_file)["pending"]


def test_an_outage_round_on_a_left_inexact_node_converges(vault, model, monkeypatch, capsys):
    from kb_map.providers import ProviderUnavailable

    _left_inexact(vault, model)
    err = ProviderUnavailable("HTTP 503")
    monkeypatch.setattr(_common, "provider_factory", lambda a, v: _Raising(model.fake, err))
    progress = []
    for _ in range(3):
        capsys.readouterr()
        assert _update(vault, "--catch-up", "--json") == 0
        progress.append(_json(capsys)["catch_up"]["progress"])
    assert progress[1:] == [False, False]


def test_a_catch_up_that_compiles_the_left_node_is_progress(vault, model, capsys):
    _topic, doc = _left_inexact(vault, model)
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    caught = _json(capsys)["catch_up"]
    assert caught["progress"] is True
    assert caught["mapped"] == [doc] and "ritmo" in caught["nodes"]


def test_status_keeps_what_another_run_marked_on_sources_it_never_touched(vault, model):
    """F-3 (mutation M1): two runs' saves never erase each other's pending sources."""
    from kb_map.status import MapStatus

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    layout = MapLayout(topic)
    first = MapStatus.load(layout)  # the run holding the map
    other = MapStatus.load(layout)  # a run that found the map busy
    other.mark_pending("raw/articles/ritmo-ml.md", "another kb-map run is writing the map")
    other.save(topic)
    first.mark_pending("raw/articles/polaridade.md", "parou antes de mapear")
    first.save(topic)

    pending = read_json(layout.status_file)["pending"]
    assert set(pending) == {"raw/articles/ritmo-ml.md", "raw/articles/polaridade.md"}


def test_behind_leaves_out_a_source_that_gave_up(vault, model, capsys):
    """Mutation M8: a source that failed three times on its content is not a reason to run."""
    from kb_map.status import MapStatus

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    layout = MapLayout(topic)
    doc = "raw/articles/ritmo-ml.md"
    status = MapStatus.load(layout)
    sha = topic.read(doc).body_sha256
    for _ in range(MAX_ATTEMPTS):
        status.mark_pending(doc, "as seções falharam", failed_on=sha)
    status.save(topic)
    capsys.readouterr()

    assert cli.main(["--vault", str(vault), "behind", TOPIC]) == 0
    answer = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert answer["retryable"] == 0


def test_the_leftovers_of_a_backfill_by_group_are_behind_for_the_idle_worker(vault, model, capsys):
    """QA U-2, the owner's decision: the idle worker goes on mapping what a backfill by group
    (or a stopped one) left, 20 sources a round within the catch-up's ceilings."""
    from kb_map.status import MapStatus

    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    layout = MapLayout(topic)
    status = MapStatus.load(layout)
    status.mark_pending(
        topic.documents()[0],
        "o backfill mapeou primeiro o grupo mestre-laercio; esta fonte espera a próxima execução",
    )
    status.save(topic)
    capsys.readouterr()

    assert cli.main(["--vault", str(vault), "behind", TOPIC]) == 0

    answer = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert answer["behind"] is True and answer["retryable"] == 1


# ---- QA re-check R-1 / R-2: a map file written is for the sync; progress is for the wait --------


def test_an_outage_round_that_turns_the_check_green_says_it_wrote_without_progress(
    vault, model, monkeypatch, capsys
):
    """QA R-1 (`test_outage_round_turns_check_green_without_progress`): no progress, so the
    idle worker waits; but the map changed, so the sync must take it."""
    from kb_map.providers import ProviderUnavailable

    topic, _doc = _left_inexact(vault, model)
    assert run_check(topic)  # the node left without its dossier
    err = ProviderUnavailable("HTTP 503")
    monkeypatch.setattr(_common, "provider_factory", lambda a, v: _Raising(model.fake, err))
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    caught = _json(capsys)["catch_up"]
    assert run_check(topic) == []
    assert caught["progress"] is False
    assert caught["wrote"] is True


def test_a_catch_up_with_nothing_to_do_writes_nothing(vault, model, capsys):
    build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    caught = _json(capsys)["catch_up"]
    assert caught["wrote"] is False and caught["progress"] is False


def test_a_dossier_compiled_anew_with_no_source_mapped_is_progress(vault, model, capsys):
    """QA mutation N1b: progress counts the dossiers written, not only sources."""
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    MapLayout(topic).dossier_file("ritmo").unlink()  # left inexact, every source mapped
    capsys.readouterr()

    assert _update(vault, "--catch-up", "--json") == 0

    caught = _json(capsys)["catch_up"]
    assert caught["mapped"] == [] and caught["removed"] == []
    assert caught["nodes"] == ["ritmo"] and caught["progress"] is True
