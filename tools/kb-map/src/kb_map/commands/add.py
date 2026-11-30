"""`kb-map add <topic> <file>`: one command for a new text, from the file to production.

The steps, in order (KBC-142 FR-4): `kb ingest file`, `kb classify`, `kb link`, the map's
`update` of the new sources, `kb index` and `deploy/scripts/sync-vault.sh`. The first step that
fails stops the run and says which step it was. The map step never stops it: a source it cannot
map goes on marked pending (BR-3), and the next update maps it.
"""

import argparse
import os
import subprocess
from collections.abc import Callable
from pathlib import Path

from ..lock import map_lock
from ..log import append_log
from ..providers import BudgetExceeded, UsageLimit
from ..update import Updater
from ._common import add_provider, add_topic, make_ledger, open_topic

NAME = "add"
HELP = "add a text: kb ingest, classify, link, the map's update, kb index and the sync"
SYNC_SCRIPT = Path(__file__).resolve().parents[5] / "deploy" / "scripts" / "sync-vault.sh"
STEP_TIMEOUT_S = 60 * 60
OUTPUT_TAIL = 1_500

# Tests replace it; every external step goes through it, with its arguments as a list.
run_command: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run


class StepFailed(Exception):
    def __init__(self, step: str, detail: str) -> None:
        super().__init__(f"stopped at {step}: {detail}")
        self.step = step


def register(sub) -> None:
    parser = sub.add_parser(NAME, help=HELP, description=HELP)
    add_topic(parser)
    parser.add_argument("file", type=Path, help="the file to ingest (PDF, EPUB, Markdown, ...)")
    parser.add_argument(
        "--budget", type=float, default=0.05, help="kb's spend ceiling per step, in US$"
    )
    parser.add_argument("--kb", default="kb", help="the kb binary")
    sync = parser.add_mutually_exclusive_group()
    sync.add_argument("--no-sync", action="store_true", help="stop before sending to production")
    sync.add_argument("--sync-dry-run", action="store_true", help="run the sync with --dry-run")
    parser.add_argument(
        "--sync-host", default=os.environ.get("KB_CHAT_HOST"), help="user@host for the sync"
    )
    parser.add_argument("--sync-script", type=Path, default=SYNC_SCRIPT, help=argparse.SUPPRESS)
    add_provider(parser)
    parser.set_defaults(run=run)


def _step(step: str, command: list[str], cwd: Path) -> str:
    print(f"kb-map add: {step}: {' '.join(command[:4])} ...", flush=True)
    try:
        done = run_command(
            command,
            cwd=cwd,
            capture_output=True,
            text=True,
            check=False,
            timeout=STEP_TIMEOUT_S,
        )
    except (OSError, subprocess.TimeoutExpired) as err:
        raise StepFailed(step, str(err)) from None
    output = (done.stdout + done.stderr).strip()
    if done.returncode != 0:
        raise StepFailed(step, f"exit {done.returncode}: {output[-OUTPUT_TAIL:]}")
    return output


def run(args: argparse.Namespace) -> int:
    ctx = open_topic(args)
    source = args.file.expanduser().resolve()
    if not source.is_file():
        print(f"kb-map add: {args.file} is not a file")
        return 1
    if not args.no_sync and not args.sync_host:
        print("kb-map add: the sync needs --sync-host user@host (or KB_CHAT_HOST), or --no-sync")
        return 1
    vault, topic = ctx.vault.root, ctx.topic.slug
    budget = f"{args.budget:.4f}"
    kb = [args.kb, "--vault", str(vault)]
    try:
        before = set(ctx.topic.documents())
        _step(
            "ingest",
            [*kb, "ingest", "file", str(source), "--topic", topic, "--budget", budget],
            vault,
        )
        new = sorted(set(ctx.topic.documents()) - before)
        if not new:
            raise StepFailed(
                "ingest", "kb wrote no new source (a duplicate, or refused by its gates)"
            )
        _step("classify", [*kb, "classify", topic, "--budget", budget], vault)
        _step("link", [*kb, "link", topic, "--budget", budget], vault)
        _map(args, ctx, new)
        _step("index", [*kb, "index", "--topic", topic], vault)
        if args.no_sync:
            print("kb-map add: sync skipped (--no-sync)")
        else:
            command = [str(args.sync_script), "--host", args.sync_host, "--vault", str(vault)]
            _step("sync", [*command, *(["--dry-run"] if args.sync_dry_run else [])], vault)
    except StepFailed as err:
        print(f"kb-map add: {err}")
        return 1
    print(f"kb-map add: done: {', '.join(new)}")
    return 0


def _map(args: argparse.Namespace, ctx, new: list[str]) -> None:
    """The map's update of the new sources; a source it cannot map goes on, pending."""
    print("kb-map add: update: the collection map ...", flush=True)
    ledger = make_ledger(args, ctx.vault)
    with map_lock(ctx.topic, 600.0):
        report = Updater(ctx.topic, ledger).run(new)
    if report.skipped and not report.pending:
        print(f"kb-map add: update skipped ({report.skipped})")
        return
    if report.mapped or report.pending:
        details = "\n".join(
            [f"- mapeado: {d}" for d in report.mapped]
            + [f"- pendente: {d} ({why})" for d, why in sorted(report.pending.items())]
        )
        summary = f"{len(report.mapped)} mapped, {len(report.pending)} pending"
        append_log(ctx.layout, "map", f"kb-map add: {summary}", details)
    for doc, why in sorted(report.pending.items()):
        print(f"kb-map add: pending in the map: {doc} ({why})")
    if isinstance(report.stopped, BudgetExceeded | UsageLimit):
        print(f"kb-map add: the map stopped ({report.stopped}); the source goes on pending")
