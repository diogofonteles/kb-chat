"""The vault and its index sent to production by themselves (KBC-100 FR-4, ADR 0035 §9).

After a publication the change is pending; `sync-vault.sh --hot` runs at most once every 30
minutes, only with a change pending, from the worker's own loop (never during a job). The
script takes the VM's deploy lock and caps deletions; `install-index.sh --hot` then swaps the
index without restarting the API. A failed sync keeps the change pending for the next turn.
What is pending and when it last ran are kept in a file, so a restart is not a change.
"""

import json
import os
import signal
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

SYNC_INTERVAL_S = 30 * 60
# rsync of a big vault plus the index snapshot; past this the run is given up.
SYNC_TIMEOUT_S = 60 * 60
REPORT_CHARS = 2_000
# After SIGTERM, how long the group has to end before SIGKILL.
KILL_WAIT_S = 10


# In the vault, beside its lock: one change pending for the whole vault (KBC-188).
PENDING_MARKER = ".kb-chat-sync-pending"


def pending_marker(vault: Path) -> Path:
    return Path(vault) / PENDING_MARKER


def mark_vault_pending(vault: Path) -> None:
    """The vault changed: whichever app this Mac serves sends it to production."""
    pending_marker(vault).touch()


def run_script(command: list[str], timeout_s: float = SYNC_TIMEOUT_S) -> tuple[int, str]:
    """The real script, its output joined. It runs in a process group of its own: past its
    time the whole group ends (the script re-runs itself under `kb-map hold`, KBC-142), so no
    orphan keeps the maps' locks."""
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
    except OSError as err:
        return 127, f"sync-vault: {err}"
    try:
        stdout, stderr = process.communicate(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        _end_group(process)
        return 124, f"sync-vault: timed out after {timeout_s:g} s"
    return process.returncode, (stdout + stderr).strip()


def _end_group(process: subprocess.Popen) -> None:
    for sig, wait in ((signal.SIGTERM, KILL_WAIT_S), (signal.SIGKILL, KILL_WAIT_S)):
        try:
            os.killpg(process.pid, sig)
        except (ProcessLookupError, PermissionError):
            break
        try:
            process.communicate(timeout=wait)
            break
        except subprocess.TimeoutExpired:
            continue


def _iso(seconds: float) -> str:
    return (
        datetime.fromtimestamp(seconds, UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


@dataclass
class VaultSync:
    script: Path
    host: str
    vault: Path
    interval_s: float = SYNC_INTERVAL_S
    clock: Callable[[], float] = time.time
    runner: Callable[[list[str]], tuple[int, str]] = field(default=run_script)
    last_run: float | None = None
    pending: bool = False
    # Where `pending` and `last_run` survive a restart (launchd restarts the worker).
    state_file: Path | None = None

    @property
    def marker(self) -> Path:
        """What any app this Mac serves leaves in the vault when it publishes (KBC-188)."""
        return pending_marker(self.vault)

    def load(self) -> None:
        """The state of the previous run; none (or unreadable) is a change: sync once."""
        if self.state_file is None:
            self.pending = True
            return
        try:
            saved = json.loads(self.state_file.read_text(encoding="utf-8"))
            self.pending = bool(saved["pending"])
            last = saved.get("last_run")
            self.last_run = float(last) if last is not None else None
        except (OSError, ValueError, KeyError, TypeError):
            self.pending = True

    def _save(self) -> None:
        if self.state_file is None:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(
            json.dumps({"pending": self.pending, "last_run": self.last_run}) + "\n",
            encoding="utf-8",
        )

    def mark_pending(self) -> None:
        self.pending = True
        self._save()

    def due(self) -> bool:
        # Another app this Mac serves may have published into the same vault.
        if self.marker.exists():
            self.pending = True
        if not self.pending:
            return False
        return self.last_run is None or self.clock() - self.last_run >= self.interval_s

    def command(self) -> list[str]:
        return [str(self.script), "--host", self.host, "--vault", str(self.vault), "--hot"]

    def run_if_due(self) -> dict | None:
        """The report of the sync it ran (for the API), or None when nothing was due."""
        if not self.due():
            return None
        started = self.clock()
        published = self.marker.exists()
        code, output = self.runner(self.command())
        self.last_run = self.clock()
        self.pending = code != 0
        if published and code == 0:
            self.marker.unlink(missing_ok=True)
        self._save()
        return {
            "ok": code == 0,
            "detail": (output or f"exit {code}")[-REPORT_CHARS:],
            "startedAt": _iso(started),
            "finishedAt": _iso(self.last_run),
        }
