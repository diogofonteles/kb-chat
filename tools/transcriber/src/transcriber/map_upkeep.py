"""With no job, every behind collection map is brought up to date by itself (KBC-142, QA F-2).

A map can stay behind with no further job in its collection: a catch-up that stopped at its
ceiling before a dossier, more than 20 sources left, a run that found the map busy, a provider
that was down. The worker, when the API has no job for it, takes one collection at a time:
- it asks `kb-map behind` (no model call: the check, the pending sources it may try again; a
  collection waiting for the backfill is never behind);
- for a behind one it runs the bounded catch-up (`update --catch-up`: 20 sources, 10 minutes,
  100 calls, US$ 0.05, the house's key), under the vault's lock, as a publication;
- when any file of the map was written (progress or not), the vault is marked for the
  automatic sync, which takes it to production;
- a collection is not asked again within `MAP_UPKEEP_RETRY_S` after a round with no progress
  (or a check that found it current), or after `MAP_UPKEEP_MAX_ROUNDS` rounds in a row that
  never brought it current, unless a job published into it since; the times survive a restart.
One collection per turn: the worker leases between rounds, so a job that arrives comes first.
"""

import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from .kb_publish import MapRun
from .vault_sync import mark_vault_pending

# A collection whose round changed nothing (or that was current) waits this long.
MAP_UPKEEP_RETRY_S = 30 * 60
# Rounds in a row on one collection that never bring it current: then it waits too, whatever
# they report, so the idle Mac is never held for ever and the sync runs between them.
MAP_UPKEEP_MAX_ROUNDS = 6
log = logging.getLogger("transcriber")


class UpkeepPort(Protocol):
    def behind(self, topic: str) -> bool: ...

    def catch_up(self, topic: str) -> MapRun: ...


def map_topics(vault: Path) -> list[str]:
    """Collections and sub-collections (two levels, as the API reads them) with a map."""
    found = []
    for topic_yaml in sorted(vault.glob("*/topic.yaml")) + sorted(vault.glob("*/*/topic.yaml")):
        folder = topic_yaml.parent
        relative = folder.relative_to(vault)
        if any(part.startswith(("_", ".")) or part == "raw" for part in relative.parts):
            continue
        if (folder / "map").is_dir():
            found.append(relative.as_posix())
    return sorted(found)


@dataclass
class MapUpkeep:
    vault: Path
    map: UpkeepPort
    clock: Callable[[], float] = time.time
    state_file: Path | None = None
    # When each collection was last found current, or given a round that changed nothing.
    waits: dict[str, float] = field(default_factory=dict)
    # Rounds in a row per collection without reaching current (in memory: a restart is a pause).
    streak: dict[str, int] = field(default_factory=dict)

    def load(self) -> None:
        if self.state_file is None:
            return
        try:
            saved = json.loads(self.state_file.read_text(encoding="utf-8"))
            self.waits = {str(k): float(v) for k, v in (saved.get("waits") or {}).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            self.waits = {}

    def _save(self) -> None:
        if self.state_file is None:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps({"waits": self.waits}) + "\n", encoding="utf-8")

    def touched(self, topic: str) -> None:
        """A job published into it: asked again at the next idle turn."""
        if self.waits.pop(topic, None) is not None:
            self._save()

    def _due(self, topic: str) -> bool:
        since = self.waits.get(topic)
        return since is None or self.clock() - since >= MAP_UPKEEP_RETRY_S

    def run_one(self) -> bool:
        """One round for the first behind collection; False when none needs one now."""
        for topic in map_topics(self.vault):
            if not self._due(topic):
                continue
            if not self.map.behind(topic):
                self.waits[topic] = self.clock()
                self.streak.pop(topic, None)
                self._save()
                continue
            run = self.map.catch_up(topic)
            rounds = self.streak.get(topic, 0) + 1
            if run.changed or run.wrote:
                # The map changed (even with no progress, as a check turned green): the
                # automatic sync takes it to production. Progress only decides the wait.
                mark_vault_pending(self.vault)
                log.info("map of %s written (US$ %.4f)", topic, run.catch_up_usd)
            if run.changed and rounds < MAP_UPKEEP_MAX_ROUNDS:
                self.streak[topic] = rounds
                self.waits.pop(topic, None)
            else:
                # No progress (a stop at a ceiling, an outage), or enough rounds in a row.
                self.streak.pop(topic, None)
                self.waits[topic] = self.clock()
            self._save()
            return True
        return False
