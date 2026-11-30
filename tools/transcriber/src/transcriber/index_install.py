"""The search index handed to the API on the server itself (KBC-198, ADR 0042).

On the server the vault is the original and nothing is synced: kb and qmd update a working
index of this worker's own, and after a change a consistent copy of it is put where the API
reads, with the protocol of `install-index.sh --hot` (KBC-100): the copy goes in under its own
name, `index.sqlite` becomes a link to it by one rename, the trigger names it, and the API
starts a new `qmd mcp` on it, reads the catalog again and answers in `<trigger>.ack`. Without
that answer in time the link, the config and the trigger go back to the previous index.
The working index is never the one the API holds open: a long embed never blocks a search.
"""

import os
import shutil
import sqlite3
import time
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .vault_sync import VaultSync

# A change waits this little before it is searchable: the copy takes seconds.
INSTALL_INTERVAL_S = 2 * 60
ACK_WAIT_S = 60
ACK_POLL_S = 1.0
INDEX = "index.sqlite"
CONFIG = "index.yml"
TRIGGER = "reload-index"


class IndexInstallError(Exception):
    pass


def _stamp(clock: Callable[[], float]) -> str:
    return datetime.fromtimestamp(clock(), UTC).strftime("%Y%m%d%H%M%S")


def copy_index(source: Path, target: Path) -> None:
    """A consistent copy of an index another process may be writing (SQLite's backup)."""
    partial = target.with_name(f".{target.name}.part")
    partial.unlink(missing_ok=True)
    # `with sqlite3.connect()` only commits: closing() is what closes both (review).
    with (
        closing(sqlite3.connect(f"file:{source}?mode=ro", uri=True)) as reader,
        closing(sqlite3.connect(partial)) as writer,
    ):
        reader.backup(writer)
    partial.chmod(0o644)
    os.replace(partial, target)


def _write_whole(path: Path, text: str) -> None:
    """Written, then renamed: a reader sees the old content or the new one, never half."""
    partial = path.with_name(f".{path.name}.next")
    partial.write_text(text, encoding="utf-8")
    os.replace(partial, path)


def _point_at(cache: Path, name: str) -> None:
    following = cache / f".{INDEX}.next"
    following.unlink(missing_ok=True)
    following.symlink_to(name)
    os.replace(following, cache / INDEX)


@dataclass
class IndexInstaller:
    """Puts the working index where the API reads it, and waits for the API to take it."""

    work_cache: Path
    work_config: Path
    live_cache: Path
    live_config: Path
    ack_wait_s: float = ACK_WAIT_S
    ack_poll_s: float = ACK_POLL_S
    clock: Callable[[], float] = time.time
    sleep: Callable[[float], None] = time.sleep

    def seed(self) -> bool:
        """The first run: the working index starts as a copy of the one the API serves."""
        work = self.work_cache / INDEX
        if work.exists():
            return False
        live = self.live_cache / INDEX
        if not live.exists():
            raise IndexInstallError(f"no index to start from in {self.live_cache}")
        self.work_cache.mkdir(parents=True, exist_ok=True)
        self.work_config.mkdir(parents=True, exist_ok=True)
        copy_index(live.resolve(), work)
        shutil.copyfile(self.live_config / CONFIG, self.work_config / CONFIG)
        return True

    def __call__(self, _command: list[str] | None = None) -> tuple[int, str]:
        """The runner VaultSync calls: (exit code, what happened)."""
        try:
            return self.install()
        except (OSError, sqlite3.Error, IndexInstallError) as err:
            return 1, f"install-index: {err}"

    def install(self) -> tuple[int, str]:
        cache, config = self.live_cache, self.live_config
        name = f"index-{_stamp(self.clock)}.sqlite"
        if (cache / name).exists():
            name = f"index-{_stamp(self.clock)}-{os.getpid()}.sqlite"
        previous = self._previous()
        copy_index(self.work_cache / INDEX, cache / name)
        kept_config = (config / CONFIG).read_text(encoding="utf-8")
        _write_whole(config / CONFIG, (self.work_config / CONFIG).read_text(encoding="utf-8"))
        _point_at(cache, name)
        self._ask(name)
        if self._acked(name):
            self._prune(keep={name, previous})
            return 0, f"install-index: new index live, the API kept running ({name})"
        # The API did not take it: back to what it had, and the new copy goes.
        _write_whole(config / CONFIG, kept_config)
        if previous:
            _point_at(cache, previous)
            self._ask(previous)
        (cache / name).unlink(missing_ok=True)
        return 1, f"install-index: the API did not take {name}; the previous index stays"

    def _previous(self) -> str | None:
        """What `index.sqlite` names now; a plain file gets a second name, the one it keeps."""
        current = self.live_cache / INDEX
        if current.is_symlink():
            return os.readlink(current)
        if current.is_file():
            kept = f"index-before-{_stamp(self.clock)}.sqlite"
            os.link(current, self.live_cache / kept)
            return kept
        return None

    def _ask(self, name: str) -> None:
        _write_whole(self.live_cache / TRIGGER, f"{name}\n")

    def _acked(self, name: str) -> bool:
        ack = self.live_cache / f"{TRIGGER}.ack"
        began = self.clock()
        while self.clock() - began <= self.ack_wait_s:
            try:
                if ack.read_text(encoding="utf-8").strip() == name:
                    return True
            except OSError:
                pass
            self.sleep(self.ack_poll_s)
        return False

    def _prune(self, keep: set[str | None]) -> None:
        for path in self.live_cache.glob("index-*.sqlite"):
            if path.name in keep:
                continue
            for extra in ("", "-wal", "-shm"):
                Path(f"{path}{extra}").unlink(missing_ok=True)


@dataclass
class IndexInstall(VaultSync):
    """VaultSync's place in the worker (pending, at most every interval, reported to the API),
    with the install on this machine instead of a sync to another one."""

    installer: IndexInstaller | None = field(default=None, repr=False)

    def command(self) -> list[str]:
        return ["install-index"]

    def run_if_due(self) -> dict | None:
        if self.installer is not None:
            self.runner = self.installer
        return super().run_if_due()


def qmd_dirs(environ: dict[str, str] | None = None) -> tuple[Path, Path]:
    """Where kb and qmd of this process keep their index and its config (qmd's own rule)."""
    environ = dict(os.environ if environ is None else environ)
    home = Path(environ.get("HOME") or Path.home())
    cache = Path(environ.get("XDG_CACHE_HOME") or home / ".cache") / "qmd"
    config = Path(environ.get("XDG_CONFIG_HOME") or home / ".config") / "qmd"
    return cache, config


def index_install_of(
    vault: Path,
    *,
    live: Path,
    state_file: Path | None = None,
    environ: dict[str, str] | None = None,
) -> IndexInstall:
    """The worker's install in the server's container (deploy/compose.yml): its own qmd
    folders hold the working index, `live` (`cache/`, `config/`) the API's."""
    work_cache, work_config = qmd_dirs(environ)
    installer = IndexInstaller(
        work_cache=work_cache,
        work_config=work_config,
        live_cache=live / "cache",
        live_config=live / "config",
    )
    sync = IndexInstall(
        script=Path("install-index"),
        host="local",
        vault=vault,
        interval_s=INSTALL_INTERVAL_S,
        state_file=state_file,
        installer=installer,
    )
    sync.load()
    return sync
