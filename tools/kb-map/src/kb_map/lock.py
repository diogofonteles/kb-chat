"""One writer of a topic's map at a time: the transcriber's update, a backfill, the owner.

The lock file sits at the vault root (`.kb-map.<topic>.lock`, a sub-collection's `/` as `__`),
which the sync never sends.
A writer that cannot get it within `wait_s` gets `MapBusy`; the update then leaves its sources
pending for the next run instead of holding up the transcriber (KBC-143 NFR-1).
"""

import fcntl
import os
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from .vault import Topic, VaultError

POLL_S = 0.5
# Topics whose lock an ancestor process holds (`kb-map hold`, the sync): not waited for again.
HELD_ENV = "KB_MAP_LOCK_HELD"


class MapBusy(VaultError):
    """Another kb-map run is writing this topic's map."""


def lock_file(topic: Topic) -> Path:
    """One file per collection at the vault root; `udv/palavra-do-mestre` has its own."""
    return topic.vault / f".kb-map.{topic.slug.replace('/', '__')}.lock"


@contextmanager
def map_lock(
    topic: Topic, wait_s: float, sleep: Callable[[float], None] = time.sleep
) -> Iterator[None]:
    if topic.slug in os.environ.get(HELD_ENV, "").split(","):
        yield
        return
    path = lock_file(topic)
    with open(path, "a+") as handle:
        deadline = time.monotonic() + max(0.0, wait_s)
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise MapBusy(
                        f"another kb-map run is writing the map of {topic.slug}; try again"
                    ) from None
                sleep(POLL_S)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)
