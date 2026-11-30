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

    assert _update(vault, "--catch-up", "--json") == 0

    result = _json(capsys)
    assert sorted(result["mapped"]) == topic.documents()
    assert result["pending"] == {}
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

    assert set(_json(capsys)["mapped"]) == {named, missed}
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
    assert bad in _json(capsys)["pending"]

    assert _update(vault, "--doc", bad, "--json") == 0
    assert len(_sections_asked(model, bad)) > tried  # named, it is tried

    write_doc(vault, bad, POLARIDADE + "\nMais um parágrafo.\n", title="O Caibalion", **OTHER)
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: model.fake)
    assert _update(vault, "--catch-up", "--json") == 0
    assert bad in _json(capsys)["mapped"]  # a new content: tried and mapped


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
    assert _update(vault, "--catch-up", "--json") == 0  # the transcriber, mid-backfill
    assert set(_json(capsys)["pending"]) == set(topic.documents())

    Backfill(topic, Ledger(model.provider()), say=lambda _line: None).run(pilot=False, subject=None)

    status = read_json(layout.status_file)
    assert status["pending"] == {}
    assert set(status["mapped"]) == set(topic.documents())
    assert run_check(topic) == []
