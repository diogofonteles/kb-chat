"""`kb-map hold <topic>... -- <command>`: runs a command holding these topics' map locks.

`deploy/scripts/sync-vault.sh` runs itself under it, so a map is pruned, checked and sent while
no update or backfill writes it: never a new tree with old dossiers (KBC-142). A topic whose
lock stays taken past `--wait` (a backfill's long step) is written to `--busy-out`, one per
line, and the command runs anyway: the sync then holds back only that topic's map this round.
Inside the command, a kb-map step on a held topic does not wait for the lock its ancestor holds
(`KB_MAP_LOCK_HELD`).
"""

import argparse
import os
import subprocess
import time
from contextlib import ExitStack
from pathlib import Path

from ..lock import HELD_ENV, MapBusy, map_lock
from ..vault import Vault

NAME = "hold"
HELP = "run a command holding the map locks of these topics (the sync)"


def register(sub) -> None:
    parser = sub.add_parser(NAME, help=HELP, description=HELP)
    parser.add_argument("--wait", type=float, default=120.0, help="seconds to wait in all")
    parser.add_argument("--busy-out", type=Path, required=True, help="where busy topics go")
    parser.add_argument("rest", nargs=argparse.REMAINDER, help="<topic>... -- <command>")
    parser.set_defaults(run=run)


def run(args: argparse.Namespace) -> int:
    rest = list(args.rest)
    if "--" not in rest:
        print("kb-map hold: give the command after --")
        return 2
    split = rest.index("--")
    slugs, command = rest[:split], rest[split + 1 :]
    if not command:
        print("kb-map hold: give the command after --")
        return 2
    vault = Vault.locate(args.vault)
    deadline = time.monotonic() + max(0.0, args.wait)
    held: list[str] = []
    busy: list[str] = []
    with ExitStack() as stack:
        for slug in slugs:
            try:
                left = max(0.0, deadline - time.monotonic())
                stack.enter_context(map_lock(vault.topic(slug), left))
                held.append(slug)
            except MapBusy:
                busy.append(slug)
        args.busy_out.write_text("".join(f"{slug}\n" for slug in busy), encoding="utf-8")
        inherited = [s for s in os.environ.get(HELD_ENV, "").split(",") if s]
        env = {**os.environ, HELD_ENV: ",".join([*inherited, *held])}
        return subprocess.run(command, env=env, check=False).returncode
