"""KBC-197: a node too large for one dossier answer splits itself, or is compiled in parts, with no
person and no run that pays for it again and again."""

import json

import pytest

from conftest import TOPIC, write_doc
from corpus import ML, build_corpus, build_tree, extract_all
from fakes import Model
from kb_map import cli, dossier, update
from kb_map.backfill import Backfill, BackfillState
from kb_map.check import run_check
from kb_map.commands import _common
from kb_map.commands.behind import behind
from kb_map.dossier import compile_dossiers
from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.providers import BudgetExceeded, Ledger, ProviderUnavailable, Reply
from kb_map.sectionsdb import load_sections
from kb_map.status import MAX_ATTEMPTS
from kb_map.tree import MAX_SIZE, Tree, TreeBuilder, apply_corrections

CHILDREN = {"Pêndulo", "Fluxo e refluxo"}
# What fits in one answer in these tests: Ritmo's 12 sections do not, half of them do.
FITS = 8


@pytest.fixture
def model(monkeypatch):
    scripted = Model()
    scripted.fake = scripted.provider(usd_per_call=0.001)
    monkeypatch.setattr(_common, "provider_factory", lambda args, vault: scripted.fake)
    return scripted


def _ritmo_chapters(count: int, first: int = 0) -> str:
    chapters = []
    for n in range(first, first + count):
        teaching = "o pêndulo do ritmo oscila" if n % 2 else "o fluxo e refluxo do ritmo"
        chapters.append(f"# Ritmo extra {n}\n\nNesta parte, {teaching}.\n")
    return "\n".join(chapters)


def _by_teaching(model: Model) -> None:
    """From now on a split of Ritmo groups its sections by what they teach."""
    model.refine_key = lambda text: "pendulo" if "pêndulo" in text else "fluxo"
    model.refine_names = {
        "pendulo": ("Pêndulo", ["pêndulo"]),
        "fluxo": ("Fluxo e refluxo", ["fluxo e refluxo"]),
    }


def _tree_with_ritmo(vault, model: Model, extra: int = 9, **sizes):
    """The corpus with Ritmo holding 3 + `extra` sections, under Sete Princípios."""
    topic = build_corpus(vault, with_recipe=False)
    write_doc(vault, "raw/articles/ritmo-extra.md", _ritmo_chapters(extra), title="Mais", **ML)
    extract_all(topic, model)
    build_tree(topic, model, **sizes)
    layout = MapLayout(topic)
    assert len(Tree.load(layout).confirmed("ritmo")) == 3 + extra
    return topic, layout


def _compile(layout, model, ledger=None, **kwargs):
    queue = ReviewQueue(layout)
    provider = model.provider()
    report = compile_dossiers(layout, ledger or Ledger(provider), queue, **kwargs)
    queue.save()
    return report, provider


def _update(vault, *args):
    return cli.main(["--vault", str(vault), "update", TOPIC, *args])


def _problems_of(topic, *nodes: str) -> list:
    """The check's problems about these nodes (a test that compiles only them)."""
    return [p for p in run_check(topic) if p.subject in nodes]


def _always_cut(model: Model, subject: str) -> None:
    real = model.fake.handlers["dossier"]

    def handler(request):
        if request.payload["subject"]["name"] == subject:
            return Reply(text='{"aspects": [', usd=0.0, model="fake-model", truncated=True)
        return real(request)

    model.fake.handlers["dossier"] = handler


# ---- AC-1: a cut dossier splits its node -----------------------------------------------------


def test_a_dossier_cut_at_max_tokens_splits_its_node_and_compiles_the_children(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}

    report, provider = _compile(layout, model)

    tree = Tree.load(layout)
    kids = {child.id: child.name for child in tree.children("ritmo")}
    assert set(kids.values()) == CHILDREN
    assert sorted(report.split["ritmo"]) == sorted(kids)
    assert report.review == [] and report.parts == []
    for kid in kids:
        assert read_json(layout.dossier_file(kid))["sections"] == tree.confirmed(kid)
    assert read_json(layout.dossier_file("ritmo"))["sections"] == tree.confirmed("ritmo") == []
    ritmo_calls = [
        (c.task, c.max_tokens)
        for c in provider.calls
        if c.task == "refine" or c.payload.get("subject", {}).get("name") == "Ritmo"
    ]
    assert ritmo_calls[:3] == [("dossier", 16000), ("dossier", 32000), ("refine", 12000)]
    assert ReviewQueue(layout).items("dossier") == []
    assert run_check(topic) == []


def test_the_split_keeps_its_ids_on_the_next_tree_build(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    _compile(layout, model)
    before = {n.id: n.parent for n in Tree.load(layout).nodes.values()}

    build_tree(topic, model)

    assert {n.id: n.parent for n in Tree.load(layout).nodes.values()} == before


def test_the_update_splits_a_node_whose_dossier_is_cut(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)

    assert _update(vault, "--doc", doc, "--catch-up", "--json") == 0

    tree = Tree.load(layout)
    assert {child.name for child in tree.children("ritmo")} == CHILDREN
    assert doc not in read_json(layout.status_file)["pending"]
    assert any(key.startswith(doc) for key in tree.assignments)
    assert run_check(topic) == []


def test_a_split_survives_another_nodes_failure_in_the_same_update(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    _always_cut(model, "Polaridade")
    grows = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    fails = write_doc(
        vault, "raw/articles/polaridade-nova.md", "# Polos\n\nA polaridade une.\n", title="P", **ML
    )

    assert _update(vault, "--doc", grows, "--doc", fails, "--json") == 0

    tree = Tree.load(layout)
    assert {child.name for child in tree.children("ritmo")} == CHILDREN
    pending = read_json(layout.status_file)["pending"]
    assert grows not in pending and fails in pending
    assert run_check(topic) == []


def test_the_backfill_splits_a_node_whose_dossier_is_cut(vault, model):
    topic = build_corpus(vault, with_recipe=False)
    write_doc(vault, "raw/articles/ritmo-extra.md", _ritmo_chapters(9), title="Mais", **ML)
    state = BackfillState.load(MapLayout(topic))
    state.data["pilot"] = {"docs": [], "finished_at": "x", "approved_at": "2026-11-30"}
    state.save()
    real_refine = model.fake.handlers["refine"]

    def refine(request):
        # The first split (the root) by subject; the split of a cut Ritmo by its teaching.
        if request.payload["subject"]["name"] == "Ritmo":
            _by_teaching(model)
        return real_refine(request)

    model.fake.handlers["refine"] = refine
    model.cut_above = {"dossier": FITS}

    code = Backfill(topic, Ledger(model.fake), say=lambda _line: None).run(
        pilot=False, subject=None
    )

    assert code == 0
    assert {c.name for c in Tree.load(MapLayout(topic)).children("ritmo")} == CHILDREN
    assert run_check(topic) == []


# ---- AC-2: the limit, and growth past it on update -------------------------------------------


def test_the_default_max_size_is_what_one_dossier_answer_holds(vault):
    topic = build_corpus(vault, with_recipe=False)
    layout = MapLayout(topic)
    builder = TreeBuilder(topic, Ledger(Model().provider()), ReviewQueue(layout))

    assert MAX_SIZE == 100
    assert builder.max_size == MAX_SIZE
    assert dossier.PART_SIZE == MAX_SIZE


def test_an_update_that_grows_a_node_past_the_limit_splits_it(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model, extra=MAX_SIZE - 3)
    _compile(layout, model)
    assert Tree.load(layout).children("ritmo") == []
    _by_teaching(model)
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(2, 500), title="N", **ML)

    assert _update(vault, "--doc", doc, "--json") == 0

    tree = Tree.load(layout)
    assert {child.name for child in tree.children("ritmo")} == CHILDREN
    assert all(len(tree.confirmed(n)) <= MAX_SIZE for n in tree.nodes)
    assert doc not in read_json(layout.status_file)["pending"]
    assert run_check(topic) == []


def test_an_update_never_splits_a_node_it_did_not_touch(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model, extra=MAX_SIZE, max_size=300)
    _compile(layout, model)
    _by_teaching(model)
    doc = write_doc(
        vault, "raw/articles/polaridade-nova.md", "# Polos\n\nA polaridade une.\n", title="P", **ML
    )
    model.fake.calls.clear()

    assert _update(vault, "--doc", doc, "--json") == 0

    assert "refine" not in model.fake.tasks()  # not at this job's expense
    assert Tree.load(layout).children("ritmo") == []
    assert run_check(topic) == []


def test_a_node_the_owner_pinned_is_never_split_by_the_tree(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model, max_size=300)
    apply_corrections(topic, [{"pin": "ritmo"}])
    _by_teaching(model)

    build_tree(topic, model, max_size=FITS)

    assert Tree.load(layout).children("ritmo") == []


# ---- AC-3: a node that cannot be split --------------------------------------------------------


def test_a_pinned_node_too_large_is_compiled_in_parts_once(vault, monkeypatch):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    apply_corrections(topic, [{"pin": "ritmo"}])
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    monkeypatch.setattr(dossier, "PART_SIZE", 6)

    report, provider = _compile(layout, model, only="ritmo")

    assert report.split == {} and report.parts == ["ritmo"]
    assert "refine" not in provider.tasks()
    compiled = read_json(layout.dossier_file("ritmo"))
    assert compiled["parts"] == 2
    assert compiled["sections"] == Tree.load(layout).confirmed("ritmo")
    assert _problems_of(topic, "ritmo") == []

    again, provider = _compile(layout, model, only="ritmo", force=True)

    # The sidecar remembers: straight to parts, no cut answer paid for again.
    assert [len(c.payload["sections"]) for c in provider.calls] == [6, 6]
    assert again.written == ["ritmo"]


def test_a_node_with_too_few_sections_to_split_is_halved_into_parts(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    model.cut_above = {"dossier": 2}  # Polaridade's 3 sections do not fit; 2 do

    report, provider = _compile(layout, model, only="polaridade")

    assert report.parts == ["polaridade"] and report.review == []
    sizes = [len(c.payload["sections"]) for c in provider.calls if c.task == "dossier"]
    assert sizes == [3, 3, 3, 3, 1, 2]  # whole twice, the one part twice, then its halves
    assert read_json(layout.dossier_file("polaridade"))["parts"] == 2
    assert _problems_of(topic, "polaridade") == []


def test_a_single_section_cut_goes_to_review_without_looping(vault):
    model = Model()
    _topic, layout = _tree_with_ritmo(vault, model)
    model.cut_above = {"dossier": 0}  # not even one section fits

    report, provider = _compile(layout, model, only="polaridade")

    assert report.review == ["polaridade"]
    assert len(provider.calls) <= 16  # whole twice, then each part down to one section, twice
    assert not layout.dossier_file("polaridade").exists()
    reason = ReviewQueue(layout).items("dossier")[0]["reason"]
    assert "one section alone does not fit" in reason


def test_a_node_that_never_fits_stops_being_paid_for_after_its_attempts(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    doc = write_doc(
        vault, "raw/articles/polaridade-nova.md", "# Polos\n\nA polaridade une.\n", title="P", **ML
    )
    _always_cut(model, "Polaridade")
    assert _update(vault, "--doc", doc, "--json") == 0  # the job
    for _ in range(MAX_ATTEMPTS - 1):
        assert _update(vault, "--catch-up", "--json") == 0  # the next jobs' catch-up
    assert read_json(layout.status_file)["pending"][doc]["attempts"] == MAX_ATTEMPTS
    model.fake.calls.clear()

    assert _update(vault, "--catch-up", "--json") == 0

    assert model.fake.calls == []
    assert run_check(topic) == []


# ---- a stop while splitting ------------------------------------------------------------------


def test_a_budget_stop_while_splitting_leaves_the_node_for_the_next_run(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    provider = model.provider()

    with pytest.raises(BudgetExceeded):
        _compile(layout, model, ledger=Ledger(provider, max_calls=2), only="ritmo")

    assert provider.tasks() == ["dossier", "dossier"]
    assert ReviewQueue(layout).items("dossier") == []
    assert not layout.dossier_file("ritmo").exists()

    report, _ = _compile(layout, model, only="ritmo")

    assert set(report.split) == {"ritmo"}
    assert _problems_of(topic, "ritmo", *report.split["ritmo"]) == []


def test_the_dossier_command_says_what_it_split(vault, model, capsys):
    topic, _layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}

    code = cli.main(["--vault", str(vault), "dossier", TOPIC])

    out = capsys.readouterr().out
    assert code == 0
    assert "split    ritmo (too large for one answer) into " in out
    assert run_check(topic) == []


def test_a_stop_while_compiling_the_children_keeps_the_split_and_the_next_run_ends_it(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    provider = model.provider()

    with pytest.raises(BudgetExceeded):  # two cut answers, the split, one child
        _compile(layout, model, ledger=Ledger(provider, max_calls=4), only="ritmo")

    tree = Tree.load(layout)
    kids = [child.id for child in tree.children("ritmo")]
    assert len(kids) == 2
    assert ReviewQueue(layout).items("dossier") == []

    # The next run (a whole `dossier`, the catch-up's inexact nodes, the backfill).
    report, provider = _compile(layout, model)

    assert report.split == {}  # split once: the next run only compiles what is left
    assert "refine" not in provider.tasks()
    assert run_check(topic) == []


# ---- review round 1 (work/KBC-197/review.md, qa.md) ------------------------------------------


def _fails(model: Model, subject: str, times: int) -> None:
    """The dossier of `subject` leaves its sections out (twice per compilation), `times` times."""
    real = model.fake.handlers["dossier"]
    left = {"n": times}

    def handler(request):
        if request.payload["subject"]["name"] == subject and left["n"] > 0:
            left["n"] -= 1
            return {"aspects": [], "agreements": [], "divergences": []}
        return real(request)

    model.fake.handlers["dossier"] = handler
    model.fill_forgets = True


OLD_RITMO = ("raw/articles/ritmo-ml.md", "raw/articles/ritmo-extra.md")


def test_qa1_a_split_child_that_fails_never_takes_out_the_old_sources(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    old_keys = set(Tree.load(layout).confirmed("ritmo"))
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    _fails(model, "Pêndulo", times=1)  # once: its first compilation (the fill forgets too)
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)

    assert _update(vault, "--doc", doc, "--json") == 0

    pending = read_json(layout.status_file)["pending"]
    assert not set(OLD_RITMO) & set(pending)  # only this run's source can be the culprit
    tree = Tree.load(layout)
    assert {c.name for c in tree.children("ritmo")} == CHILDREN
    assert all(not tree.assignments[k].review for k in old_keys)
    assert old_keys <= set(tree.assignments)
    model.fill_forgets = False

    assert _update(vault, "--catch-up", "--json") == 0  # the next job compiles the child

    assert run_check(topic) == []
    pending = read_json(layout.status_file)["pending"]
    assert not set(OLD_RITMO) & set(pending)


def _subject_calls(model: Model, subject: str) -> list:
    return [c for c in model.fake.calls if c.payload.get("subject", {}).get("name") == subject]


def test_qa9_a_child_that_gives_up_goes_to_review_and_the_check_turns_green(vault, model, capsys):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    old_keys = set(Tree.load(layout).confirmed("ritmo"))
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    _fails(model, "Pêndulo", times=1000)  # its own sections never close, round after round
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    assert _update(vault, "--doc", doc, "--json") == 0
    pendulo = set(Tree.load(layout).confirmed("pendulo"))
    for _ in range(MAX_ATTEMPTS):
        assert _update(vault, "--catch-up", "--json") == 0
    model.fake.calls.clear()

    assert _update(vault, "--catch-up", "--json") == 0

    assert run_check(topic) == []  # the collection's map is never held back for it
    assert behind(topic)["behind"] is False
    assert not _subject_calls(model, "Pêndulo")  # nothing paid again
    pending = read_json(layout.status_file)["pending"]
    assert not set(OLD_RITMO) & set(pending)
    tree = Tree.load(layout)
    assert old_keys <= set(tree.assignments)  # still placed: to review, on the parent
    assert all(tree.assignments[k].review and "ritmo" in tree.assignments[k].nodes for k in pendulo)
    assert tree.confirmed("pendulo") == []
    proposals = ReviewQueue(layout).items("node")
    assert any(set(item["sections"]) >= pendulo for item in proposals)


def test_qa9_only_the_sections_that_do_not_close_go_to_review_the_rest_gets_its_article(
    vault, model, capsys
):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    assert _update(vault, "--doc", doc, "--json") == 0
    tree = Tree.load(layout)
    stuck = tree.confirmed("pendulo")[0]
    real = model.fake.handlers["dossier"]

    def one_never_fits(request):
        keys = [s["key"] for s in request.payload["sections"]]
        if request.payload["subject"]["name"] == "Pêndulo" and stuck in keys:
            return Reply(text='{"aspects": [', usd=0.0, model="fake-model", truncated=True)
        return real(request)

    model.fake.handlers["dossier"] = one_never_fits
    layout.dossier_file("pendulo").unlink()
    for _ in range(MAX_ATTEMPTS + 1):
        assert _update(vault, "--catch-up", "--json") == 0

    tree = Tree.load(layout)
    assert tree.assignments[stuck].review
    compiled = read_json(layout.dossier_file("pendulo"))
    assert compiled["sections"] == tree.confirmed("pendulo") != []
    assert stuck not in compiled["sections"]
    assert run_check(topic) == []


def test_qa7_a_child_that_fails_in_runs_stopped_at_a_ceiling_is_still_counted(
    vault, model, capsys, monkeypatch
):
    _topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    _fails(model, "Pêndulo", times=1000)
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    assert _update(vault, "--doc", doc, "--json") == 0
    # Room for the child's two calls, not for the node after it: every round stops after the
    # child failed.
    monkeypatch.setattr(update, "CATCH_UP_MAX_CALLS", 2)
    paid = []
    for _ in range(MAX_ATTEMPTS + 3):
        layout.dossier_file("vibracao").unlink(missing_ok=True)  # another node left inexact
        model.fake.calls.clear()
        assert _update(vault, "--catch-up", "--json") == 0
        paid.append(len(_subject_calls(model, "Pêndulo")))

    assert paid[-1] == 0 and paid[-2] == 0  # counted in stopped runs too, then never paid
    assert sum(1 for n in paid if n) <= MAX_ATTEMPTS
    assert Tree.load(layout).confirmed("pendulo") == []


def test_qa7_a_failing_child_cut_short_by_the_ceiling_round_after_round_stops_being_paid(
    vault, model, capsys, monkeypatch
):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    _always_cut(model, "Pêndulo")  # its compilation needs more calls than a round allows
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    assert _update(vault, "--doc", doc, "--json") == 0  # the job: it fails by itself once
    monkeypatch.setattr(update, "CATCH_UP_MAX_CALLS", 8)
    paid = []
    for _ in range(MAX_ATTEMPTS + 3):
        layout.dossier_file("vibracao").unlink(missing_ok=True)
        model.fake.calls.clear()
        assert _update(vault, "--catch-up", "--json") == 0
        paid.append(len(_subject_calls(model, "Pêndulo")))

    assert sum(1 for n in paid if n) <= MAX_ATTEMPTS - 1
    assert paid[-1] == 0
    assert run_check(topic) == []


def test_qa10_a_child_that_gives_up_after_stops_keeps_what_closed_before(
    vault, model, capsys, monkeypatch
):
    topic, layout = _tree_with_ritmo(vault, model)
    _compile(layout, model)
    _by_teaching(model)
    model.cut_above = {"dossier": 12}
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(1, 50), title="N", **ML)
    real = model.fake.handlers["dossier"]
    forgotten: list[str] = []

    def forgets_its_first(request):
        if request.payload["subject"]["name"] == "Pêndulo":
            forgotten[:] = forgotten or [request.payload["sections"][0]["key"]]
            request.payload["sections"] = [
                s for s in request.payload["sections"] if s["key"] not in forgotten
            ]
        return real(request)

    model.fake.handlers["dossier"] = forgets_its_first
    model.fill_forgets = True  # one section never closes: the job fails once on it
    assert _update(vault, "--doc", doc, "--json") == 0
    monkeypatch.setattr(update, "CATCH_UP_MAX_CALLS", 1)  # each round stops inside the child
    for _ in range(4):
        assert _update(vault, "--catch-up", "--json") == 0

    tree = Tree.load(layout)
    in_review = {k for k, a in tree.assignments.items() if a.review}
    assert in_review == set(forgotten)  # what closed before never goes to review
    compiled = read_json(layout.dossier_file("pendulo"))
    assert compiled["sections"] == tree.confirmed("pendulo") != []
    assert run_check(topic) == []


def test_qa8_a_split_cut_once_then_answered_with_no_effect_is_compiled_in_parts(vault):
    model = Model()
    _topic, layout = _tree_with_ritmo(vault, model)
    model.cut_above = {"dossier": FITS}
    provider = model.provider()
    real = provider.handlers["refine"]
    asked = {"n": 0}

    def refine(request):
        asked["n"] += 1
        if asked["n"] == 1:
            return Reply(text='{"children": [', usd=0.0, model="fake-model", truncated=True)
        return real(request)  # every Ritmo section is "ritmo": one group, nothing taken

    provider.handlers["refine"] = refine
    queue = ReviewQueue(layout)

    report = compile_dossiers(layout, Ledger(provider), queue, only="ritmo")

    assert report.parts == ["ritmo"] and report.review == []


def test_qa2_a_child_that_existed_is_rewritten_after_the_split(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    assert _compile(layout, model)[0].split.get("ritmo")
    doc = write_doc(vault, "raw/articles/ritmo-novo.md", _ritmo_chapters(8, 100), title="N", **ML)
    extract_all(topic, model)
    tree = Tree.load(layout)
    for key in (k for k in load_sections(layout) if k.startswith(doc)):
        tree.place(key, ["ritmo"])  # new sections land on the parent itself
    tree.save(layout)
    model.cut_above = {"dossier": 6}

    report, _ = _compile(layout, model)

    assert report.split.get("ritmo")
    assert run_check(topic) == []


def test_qa4_an_outage_in_the_split_is_no_parts_and_the_next_run_splits(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    provider = model.provider()
    real = provider.handlers["refine"]

    def down(request):
        raise ProviderUnavailable("OpenRouter could not be reached: timed out")

    provider.handlers["refine"] = down
    queue = ReviewQueue(layout)
    report = compile_dossiers(layout, Ledger(provider), queue, only="ritmo")
    queue.save()

    assert report.unavailable == ["ritmo"] and report.parts == [] and report.review == []
    assert ReviewQueue(layout).items("dossier") == []
    assert not layout.dossier_file("ritmo").exists()
    provider.handlers["refine"] = real

    again, _ = _compile(layout, model, only="ritmo")

    assert set(again.split) == {"ritmo"}
    assert _problems_of(topic, "ritmo", *again.split["ritmo"]) == []


def test_qa4_a_split_answered_with_nothing_usable_is_a_failure_of_the_node(vault):
    model = Model()
    _topic, layout = _tree_with_ritmo(vault, model)
    model.cut_above = {"dossier": FITS}
    provider = model.provider()
    provider.handlers["refine"] = lambda _request: "not json"

    report = compile_dossiers(layout, Ledger(provider), ReviewQueue(layout), only="ritmo")

    assert report.review == ["ritmo"] and report.parts == []


def test_qa4_the_sidecars_parts_count_only_while_the_node_cannot_be_split(vault, monkeypatch):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    apply_corrections(topic, [{"pin": "ritmo"}])
    _by_teaching(model)
    model.cut_above = {"dossier": FITS}
    monkeypatch.setattr(dossier, "PART_SIZE", 6)
    assert _compile(layout, model, only="ritmo")[0].parts == ["ritmo"]
    edits = read_json(layout.owner_edits_file)
    edits["pinned"] = []
    layout.owner_edits_file.write_text(json.dumps(edits), encoding="utf-8")

    report, _ = _compile(layout, model, only="ritmo", force=True)

    assert set(report.split) == {"ritmo"} and report.parts == []


def test_qa3_a_small_node_in_parts_is_compiled_again_with_no_cut_answer(vault):
    model = Model()
    topic, layout = _tree_with_ritmo(vault, model)
    model.cut_above = {"dossier": 2}
    _compile(layout, model, only="polaridade")
    assert read_json(layout.dossier_file("polaridade"))["part_size"] == 2

    _report, provider = _compile(layout, model, only="polaridade", force=True)

    sizes = [len(c.payload["sections"]) for c in provider.calls if c.task == "dossier"]
    assert sorted(sizes) == [1, 2]  # the part size that fit, no cut answer paid again
    assert _problems_of(topic, "polaridade") == []


def test_aspects_of_different_parts_join_whatever_their_case_and_accents(vault, monkeypatch):
    model = Model()
    _topic, layout = _tree_with_ritmo(vault, model)
    apply_corrections(_topic, [{"pin": "ritmo"}])
    model.cut_above = {"dossier": FITS}
    monkeypatch.setattr(dossier, "PART_SIZE", 6)
    real = model.dossier
    calls = {"n": 0}

    def varying(request):
        answer = real(request)
        calls["n"] += 1
        answer["aspects"][0]["name"] = "Definição" if calls["n"] % 2 else "definicao"
        return answer

    model.dossier = varying

    _compile(layout, model, only="ritmo")

    names = [a["name"] for a in read_json(layout.dossier_file("ritmo"))["aspects"]]
    assert names.count("Definição") == 1 and "definicao" not in names
