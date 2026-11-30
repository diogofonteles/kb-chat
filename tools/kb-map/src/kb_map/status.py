"""`map/status.json`: per source, whether the map covers it (KBC-142 FR-3, BR-1).

- `mapped`: the sources whose sections are in the tree and the dossiers, each with the body
  hash they were cut from. The API compares that hash with the file it serves, so a source
  edited after the map was made reads as pending, never as mapped.
- `pending`: the sources the map leaves out on purpose, with why (the model was down, the
  budget ran out, the map is still being built). `kb-map check` accepts them, so the rest of
  the map still reaches production, and the next `update` tries them again (BR-3).

A pending source has no section in the tree or in any dossier: the map says nothing about it
rather than something old.

A source that fails on its own (its sections cannot be cut, it breaks the tool) counts its
`attempts` against the content it failed on. After `MAX_ATTEMPTS` the automatic retries leave
it alone, still pending with why, so one bad file never spends every job's budget; a new
content, or naming it with `--doc`, tries it again.
"""

import fcntl
from dataclasses import dataclass, field
from typing import Any

from .layout import FORMAT_VERSION, MapLayout, now, read_json, write_json
from .sectionsdb import load_document_sections
from .vault import Topic

MAX_ATTEMPTS = 3


@dataclass
class MapStatus:
    layout: MapLayout
    pending: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Resolved in this run: a failure later in the same run keeps counting its attempts.
    _resolved: dict[str, dict[str, Any]] = field(default_factory=dict, repr=False)
    # Every source this run marked or resolved: what it says about the others on disk is kept.
    _touched: set[str] = field(default_factory=set, repr=False)

    @staticmethod
    def load(layout: MapLayout) -> "MapStatus":
        data = read_json(layout.status_file, default={}) or {}
        pending = data.get("pending") if isinstance(data.get("pending"), dict) else {}
        return MapStatus(layout, dict(pending))

    def mark_pending(self, doc: str, reason: str, failed_on: str | None = None) -> None:
        """`failed_on`: the body hash of a content that failed by itself (counted)."""
        self._touched.add(doc)
        before = self.pending.get(doc) or self._resolved.get(doc) or {}
        entry: dict[str, Any] = {
            "reason": " ".join(reason.split())[:300],
            "since": before.get("since") or now(),
            # The last try: the catch-up goes round, the oldest first (KBC-142).
            "tried": now(),
        }
        attempts = int(before.get("attempts") or 0)
        if failed_on is not None:
            same = before.get("body_sha256") == failed_on
            entry.update(attempts=attempts + 1 if same else 1, body_sha256=failed_on)
        elif attempts:
            entry.update(attempts=attempts, body_sha256=before.get("body_sha256"))
        self.pending[doc] = entry

    def gave_up(self, doc: str, body_sha256: str) -> bool:
        """It failed by itself `MAX_ATTEMPTS` times on this very content."""
        entry = self.pending.get(doc) or {}
        return (
            int(entry.get("attempts") or 0) >= MAX_ATTEMPTS
            and entry.get("body_sha256") == body_sha256
        )

    def resolve(self, doc: str) -> None:
        self._touched.add(doc)
        entry = self.pending.pop(doc, None)
        if entry is not None:
            self._resolved[doc] = entry

    def is_pending(self, doc: str) -> bool:
        return doc in self.pending

    def save(self, topic: Topic) -> dict[str, Any]:
        """Writes the file under a short lock of its own: a run that could not get the map's
        lock still records its sources as pending, and what another run marked about sources
        this one never touched is kept."""
        lock = self.layout.topic.vault / f".kb-map.{topic.slug.replace('/', '__')}.status.lock"
        self.layout.root.mkdir(parents=True, exist_ok=True)
        with open(lock, "a+") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            on_disk = read_json(self.layout.status_file, default={}) or {}
            for doc, entry in (on_disk.get("pending") or {}).items():
                if doc not in self._touched and doc not in self.pending:
                    self.pending[doc] = entry
            return self._write(topic)

    def _write(self, topic: Topic) -> dict[str, Any]:
        documents = set(topic.documents())
        self.pending = {doc: why for doc, why in self.pending.items() if doc in documents}
        mapped: dict[str, str] = {}
        for doc in sorted(documents - set(self.pending)):
            data = load_document_sections(self.layout, doc)
            if not data:
                continue
            try:
                current = topic.read(doc).body_sha256
            except OSError:
                continue  # gone since it was listed: the next run takes it out
            if data.get("body_sha256") == current:
                mapped[doc] = data["body_sha256"]
        pending = dict(sorted(self.pending.items()))
        current = read_json(self.layout.status_file, default=None) or {}
        if current.get("mapped") == mapped and current.get("pending") == pending:
            return current  # unchanged: not written again, nor sent again by the sync
        value = {
            "format": FORMAT_VERSION,
            "generated_at": now(),
            "mapped": mapped,
            "pending": pending,
        }
        write_json(self.layout.status_file, value)
        return value
