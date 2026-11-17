"""The map's review queue with several writers at once (a long reconvert beside the backfill)."""

from kb_map.layout import MapLayout, ReviewQueue, read_json
from kb_map.vault import Vault


def _layout(vault) -> MapLayout:
    return MapLayout(Vault(vault).topic("hermetismo"))


def test_two_open_queues_keep_each_others_items(vault):
    layout = _layout(vault)
    long_run = ReviewQueue(layout)  # opened first, saved last (reconvert)
    backfill = ReviewQueue(layout)

    backfill.put("node", "nova@raiz", name="Nova")
    backfill.save()
    long_run.put("reconvert", "raw/articles/a.md", reason="garbage")
    long_run.save()

    keys = {item["key"] for item in read_json(layout.review_queue_file, default=[])}
    assert keys == {"node:nova@raiz", "reconvert:raw/articles/a.md"}


def test_a_drop_removes_only_its_own_item_and_a_new_put_wins(vault):
    layout = _layout(vault)
    first = ReviewQueue(layout)
    first.put("dossier", "ritmo", reason="cut")
    first.put("sections", "raw/articles/b.md", reason="x")
    first.save()

    other = ReviewQueue(layout)
    again = ReviewQueue(layout)
    other.drop("dossier", "ritmo")
    other.save()
    again.put("sections", "raw/articles/b.md", reason="y")
    again.save()

    on_disk = {item["key"]: item for item in read_json(layout.review_queue_file, default=[])}
    assert set(on_disk) == {"sections:raw/articles/b.md"}
    assert on_disk["sections:raw/articles/b.md"]["reason"] == "y"
    assert {item["key"] for item in again.items()} == set(on_disk)


def test_the_queue_lock_sits_at_the_vault_root_where_the_sync_never_looks(vault):
    queue = ReviewQueue(_layout(vault))
    queue.put("node", "x", name="X")
    queue.save()
    assert (vault / ".kb-map.hermetismo.queue.lock").exists()
    assert not list((vault / "hermetismo" / "map").glob("*.lock"))
