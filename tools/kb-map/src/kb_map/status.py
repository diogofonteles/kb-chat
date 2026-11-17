"""`map/status.json`: per source, whether the map covers it (KBC-142 FR-3, BR-1).

- `mapped`: the sources whose sections are in the tree and the dossiers, each with the body
  hash they were cut from. The API compares that hash with the file it serves, so a source
  edited after the map was made reads as pending, never as mapped.
- `pending`: the sources the map leaves out on purpose, with why (the model was down, the
  budget ran out, the map is still being built). `kb-map check` accepts them, so the rest of
  the map still reaches production, and the next `update` tries them again (BR-3).

A pending source has no section in the tree or in any dossier: the map says nothing about it
rather than something old.
"""

from dataclasses import dataclass, field
from typing import Any

from .layout import FORMAT_VERSION, MapLayout, now, read_json, write_json
from .sectionsdb import load_document_sections
from .vault import Topic


@dataclass
class MapStatus:
    layout: MapLayout
    pending: dict[str, dict[str, Any]] = field(default_factory=dict)

    @staticmethod
    def load(layout: MapLayout) -> "MapStatus":
        data = read_json(layout.status_file, default={}) or {}
        pending = data.get("pending") if isinstance(data.get("pending"), dict) else {}
        return MapStatus(layout, dict(pending))

    def mark_pending(self, doc: str, reason: str) -> None:
        since = (self.pending.get(doc) or {}).get("since") or now()
        self.pending[doc] = {"reason": " ".join(reason.split())[:300], "since": since}

    def resolve(self, doc: str) -> None:
        self.pending.pop(doc, None)

    def is_pending(self, doc: str) -> bool:
        return doc in self.pending

    def save(self, topic: Topic) -> dict[str, Any]:
        """Writes the file: every source with current sections is mapped unless pending."""
        documents = set(topic.documents())
        self.pending = {doc: why for doc, why in self.pending.items() if doc in documents}
        mapped: dict[str, str] = {}
        for doc in sorted(documents - set(self.pending)):
            data = load_document_sections(self.layout, doc)
            if not data:
                continue
            if data.get("body_sha256") == topic.read(doc).body_sha256:
                mapped[doc] = data["body_sha256"]
        value = {
            "format": FORMAT_VERSION,
            "generated_at": now(),
            "mapped": mapped,
            "pending": dict(sorted(self.pending.items())),
        }
        write_json(self.layout.status_file, value)
        return value
