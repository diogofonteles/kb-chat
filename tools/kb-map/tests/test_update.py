"""KBC-142: `kb-map update` maps new, changed and deleted sources, touching only their nodes."""

import json

import pytest

from conftest import TOPIC, write_doc
from corpus import ML, OTHER, build_corpus, build_tree, extract_all
from fakes import Model
from kb_map import cli
from kb_map.check import run_check
from kb_map.commands import _common
from kb_map.dossier import compile_dossiers
from kb_map.entities import compile_entities, write_affects
from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.providers import Ledger, ProviderError, Request
from kb_map.sectionsdb import load_document_sections, load_sections
from kb_map.splitter import blocks_of
from kb_map.titles import page_titles
from kb_map.tree import Tree

NEW_RITMO = """# O ritmo na prática

O ritmo pede equilíbrio: o pêndulo volta sempre.
"""

TRACK = """# Aula sobre a polaridade

[0:00] **José Laércio do Egito:** A polaridade une os opostos no mesmo eixo.

[0:41] **José Laércio do Egito:** Os opostos são graus da mesma coisa, diz a polaridade.

[1:30] **José Laércio do Egito:** Transmutar a polaridade é trabalho mental.
"""

TEXT_ON_POLARITY = """# A polaridade no Caibalion

A polaridade mostra que os opostos se tocam.
"""

TRACK_HEAD = {
    **ML,
    "kb_chat_media_id": "0b9c1f7e-1111-4a2b-8c3d-000000000001",
    "kb_chat_fingerprint": "a" * 64,
}


@pytest.fixture
def model(monkeypatch):
    scripted = Model()
    scripted.fake = scripted.provider(usd_per_call=0.001)
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: scripted.fake)
    return scripted


def _full_map(vault, model):
    topic = build_corpus(vault, with_recipe=False)
    extract_all(topic, model)
    build_tree(topic, model)
    layout = MapLayout(topic)
    queue = ReviewQueue(layout)
    compile_dossiers(layout, Ledger(model.provider()), queue)
    tree = Tree.load(layout)
    refs = load_sections(layout)
    titles = page_titles(layout, tree)
    _pages, entities = compile_entities(layout, refs, tree, titles)
    write_affects(layout, refs, titles, entities)
    queue.save()
    assert run_check(topic) == []
    return topic, layout


def _update(vault, *args):
    return cli.main(["--vault", str(vault), "update", TOPIC, *args])


def _bytes(paths):
    return {path: path.read_bytes() for path in paths}


def _dossier_cites(layout, node):
    dossier = read_json(layout.dossier_file(node))
    return {key for aspect in dossier["aspects"] for key in aspect["sections"]}


def _status(layout):
    return read_json(layout.status_file)


def test_ac1_a_new_source_reaches_its_dossier_and_the_others_stay_byte_for_byte(vault, model):
    topic, layout = _full_map(vault, model)
    untouched = [
        layout.dossier_file("polaridade"),
        layout.dossier_file("vibracao"),
        vault / TOPIC / "wiki/subjects/Polaridade.md",
        vault / TOPIC / "wiki/subjects/Vibração.md",
    ]
    before = _bytes(untouched)
    doc = write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)
    model.fake.calls.clear()

    assert _update(vault, "--doc", doc) == 0

    assert _bytes(untouched) == before
    assert any(key.startswith(doc) for key in _dossier_cites(layout, "ritmo"))
    assert set(model.fake.tasks()) == {"sections", "assign", "dossier"}
    dossier_calls = [c for c in model.fake.calls if c.task == "dossier"]
    assert [c.payload["subject"]["name"] for c in dossier_calls] == ["Ritmo"]
    assert run_check(topic) == []
    assert doc in _status(layout)["mapped"]
    log = (vault / TOPIC / "log.md").read_text(encoding="utf-8")
    assert "map | kb-map update: 1 mapped" in log
    assert f"- mapeado: {doc}" in log
    assert "- nó: ritmo" in log
    index = (vault / TOPIC / "index.md").read_text(encoding="utf-8")
    assert "[[Ritmo]] — O princípio: Ritmo (4 trechos" in index


def test_without_docs_it_finds_what_changed_and_a_second_run_is_free(vault, model):
    _full_map(vault, model)
    write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)

    assert _update(vault) == 0
    model.fake.calls.clear()
    log_before = (vault / TOPIC / "log.md").read_text(encoding="utf-8")

    assert _update(vault) == 0
    assert model.fake.calls == []
    assert (vault / TOPIC / "log.md").read_text(encoding="utf-8") == log_before


def test_ac3_the_model_down_leaves_the_source_pending_and_the_next_run_maps_it(vault, model):
    topic, layout = _full_map(vault, model)
    before = _bytes(sorted(layout.dossiers_dir.glob("*.json")))
    doc = write_doc(vault, "raw/media/rec/track-1.md", TRACK, title="Polaridade", **TRACK_HEAD)

    def down(_request: Request):
        raise ProviderError("OpenRouter answered HTTP 502: Bad Gateway")

    model.fake.handlers["sections"] = down
    assert _update(vault, "--doc", doc) == 0

    assert doc in _status(layout)["pending"]
    assert "502" in _status(layout)["pending"][doc]["reason"]
    assert doc not in _status(layout)["mapped"]
    assert _bytes(sorted(layout.dossiers_dir.glob("*.json"))) == before
    assert run_check(topic) == []  # pending on purpose: the rest of the map still syncs

    model.fake.handlers["sections"] = model.sections
    assert _update(vault) == 0  # no --doc: pending sources are always tried again

    assert doc not in _status(layout)["pending"]
    assert doc in _status(layout)["mapped"]
    assert any(key.startswith(doc) for key in _dossier_cites(layout, "polaridade"))
    assert run_check(topic) == []


def test_the_model_down_while_placing_rolls_the_tree_back(vault, model):
    topic, layout = _full_map(vault, model)
    tree_before = layout.tree_file.read_bytes()
    doc = write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)

    def down(_request: Request):
        raise ProviderError("OpenRouter could not be reached")

    model.fake.handlers["assign"] = down
    assert _update(vault, "--doc", doc) == 0

    assert layout.tree_file.read_bytes() == tree_before
    assert "a árvore falhou" in _status(layout)["pending"][doc]["reason"]
    assert ReviewQueue(layout).items("node") == []
    assert run_check(topic) == []


def test_the_dossier_failing_takes_the_new_source_out_again(vault, model):
    topic, layout = _full_map(vault, model)
    ritmo_before = layout.dossier_file("ritmo").read_bytes()
    doc = write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)

    def down(_request: Request):
        raise ProviderError("OpenRouter answered HTTP 429: rate limited")

    model.fake.handlers["dossier"] = down
    assert _update(vault, "--doc", doc) == 0

    assert layout.dossier_file("ritmo").read_bytes() == ritmo_before
    assert doc in _status(layout)["pending"]
    assert not any(key.startswith(doc) for key in Tree.load(layout).assignments)
    assert ReviewQueue(layout).items("dossier") == []
    assert run_check(topic) == []


def test_the_budget_stops_the_update_with_the_source_pending(vault, model):
    topic, layout = _full_map(vault, model)
    first = write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)
    second = write_doc(vault, "raw/articles/ritmo-2.md", NEW_RITMO + "\nMais.\n", title="2", **ML)

    assert _update(vault, "--doc", first, "--doc", second, "--max-usd", "0.0005") == 3

    pending = _status(layout)["pending"]
    assert set(pending) == {first, second}
    assert run_check(topic) == []


def test_ac4_a_deleted_source_leaves_every_dossier_with_no_model_call(vault, model):
    topic, layout = _full_map(vault, model)
    gone = "raw/articles/polaridade.md"
    assert any(k.startswith(gone) for k in _dossier_cites(layout, "polaridade"))
    (vault / TOPIC / gone).unlink()
    model.fake.calls.clear()

    assert _update(vault, "--prune") == 0

    assert model.fake.calls == []
    for path in layout.dossiers_dir.glob("*.json"):
        assert gone not in path.read_text(encoding="utf-8")
    for page in (vault / TOPIC / "wiki").rglob("*.md"):
        assert "raw/articles/polaridade" not in page.read_text(encoding="utf-8"), page
    assert not layout.sections_file(gone).exists()
    assert gone not in json.dumps(read_json(layout.affects_file))
    assert run_check(topic) == []
    assert "- removido: raw/articles/polaridade.md" in (vault / TOPIC / "log.md").read_text(
        encoding="utf-8"
    )


def test_ac2_ac6_a_track_and_a_text_land_in_the_same_aspect_the_same_way(vault, model):
    topic, layout = _full_map(vault, model)
    track = write_doc(vault, "raw/media/rec/track-1.md", TRACK, title="Aula", **TRACK_HEAD)
    text = write_doc(vault, "raw/articles/pol-2.md", TEXT_ON_POLARITY, title="Texto", **OTHER)

    assert _update(vault, "--doc", track, "--doc", text) == 0

    dossier = read_json(layout.dossier_file("polaridade"))
    same_aspect = [
        a
        for a in dossier["aspects"]
        if any(k.startswith(track) for k in a["sections"])
        and any(k.startswith(text) for k in a["sections"])
    ]
    assert same_aspect
    assert run_check(topic) == []
    # The track's sections start and end on its time anchors (or the body's end).
    data = load_document_sections(layout, track)
    body = topic.read(track).body
    anchors = {b.u16_start for b in blocks_of(body) if b.at}
    length = data["length"]
    timed = [s for s in data["sections"] if s.get("at")]
    assert timed
    for section in timed:
        assert section["start"] in anchors
        assert section["end"] in anchors | {length}
    page = (vault / TOPIC / "wiki/subjects/Polaridade.md").read_text(encoding="utf-8")
    assert "(0:00)" in page


def test_ac7_a_corrected_transcript_redoes_its_sections_and_the_touched_dossier(vault, model):
    topic, layout = _full_map(vault, model)
    track = write_doc(vault, "raw/media/rec/track-1.md", TRACK, title="Aula", **TRACK_HEAD)
    assert _update(vault, "--doc", track) == 0
    vibracao_before = layout.dossier_file("vibracao").read_bytes()
    corrected = TRACK.replace("trabalho mental", "trabalho da mente")
    write_doc(vault, track, corrected, title="Aula", **TRACK_HEAD)
    model.fake.calls.clear()

    assert _update(vault, "--doc", track) == 0

    assert [c.task for c in model.fake.calls if c.task == "sections"] == ["sections"]
    refs = load_sections(layout)
    texts = " ".join(p["text"] for r in refs.values() if r.doc == track for p in r.propositions)
    assert "trabalho da mente" in texts
    dossier_calls = [c for c in model.fake.calls if c.task == "dossier"]
    assert [c.payload["subject"]["name"] for c in dossier_calls] == ["Polaridade"]
    sent = json.dumps(dossier_calls[0].payload, ensure_ascii=False)
    assert "trabalho da mente" in sent
    assert "trabalho mental" not in sent
    dossier = read_json(layout.dossier_file("polaridade"))
    assert dossier["source_hashes"][track] == topic.read(track).body_sha256
    assert layout.dossier_file("vibracao").read_bytes() == vibracao_before
    assert run_check(topic) == []


def test_a_topic_without_a_map_gets_it_whole_and_one_a_backfill_builds_leaves_sources_pending(
    vault, model, capsys
):
    topic = build_corpus(vault, with_recipe=False)
    assert _update(vault, "--json") == 0
    result = json.loads(capsys.readouterr().out)
    assert result["skipped"] is None
    assert result["pending"] == {}
    assert sorted(result["mapped"]) == topic.documents()
    assert run_check(topic) == []

    other = vault / "other"
    (other / "raw").mkdir(parents=True)
    (other / "topic.yaml").write_text("slug: other\ntitle: Outro\n", encoding="utf-8")
    (other / "raw" / "a.md").write_text("---\ntitle: A\n---\n# A\n\nO ritmo.\n", "utf-8")
    (other / "map").mkdir()
    (other / "map" / "backfill.json").write_text("{}", encoding="utf-8")
    model.fake.calls.clear()
    assert cli.main(["--vault", str(vault), "update", "other", "--doc", "raw/a.md", "--json"]) == 0

    result = json.loads(capsys.readouterr().out)
    assert "backfill" in result["pending"]["raw/a.md"]
    assert model.fake.calls == []


def test_a_doc_outside_raw_is_refused(vault, model, capsys):
    _full_map(vault, model)
    assert _update(vault, "--doc", "wiki/concepts/Cabala.md") == 1
    assert "is not a source" in capsys.readouterr().err


def test_a_rolled_back_tree_is_byte_for_byte_whatever_the_clock_says(vault, model, monkeypatch):
    """The rollback restores the file and nothing writes it again (`updated` would move)."""
    from kb_map import tree as tree_module

    topic, layout = _full_map(vault, model)
    tree_before = layout.tree_file.read_bytes()
    ticks = iter(range(10_000))
    monkeypatch.setattr(tree_module, "now", lambda: f"2030-01-01T00:00:{next(ticks):04d}")
    doc = write_doc(vault, "raw/articles/ritmo-pratica.md", NEW_RITMO, title="Prática", **ML)

    def down(_request: Request):
        raise ProviderError("OpenRouter could not be reached")

    model.fake.handlers["assign"] = down
    assert _update(vault, "--doc", doc) == 0

    assert layout.tree_file.read_bytes() == tree_before
    assert run_check(topic) == []
