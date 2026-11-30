"""`kb-map update <topic>`: new, changed and deleted sources into the map, nodes touched only.

`--doc` names the sources (repeatable; a deleted one by its old path); without it every source
the map is behind on is taken. Sources a previous run left pending are always tried again.
`--catch-up` (what the transcriber passes) then maps at most CATCH_UP_MAX_DOCS other sources
(pending first, then whatever the map is behind on) within CATCH_UP_MAX_SECONDS, with a ceiling
of its own (`--catch-up-max-usd`), never the job's: `spent_usd` is the named sources' spend only,
and the catch-up's is `catch_up.spent_usd`.
`--prune` only takes deleted sources out, with no model call (what the sync runs first).
A collection with no tree is built by the update only up to BOOTSTRAP_MAX_SOURCES sources; a
larger one waits for the backfill.
`--json` prints the result for the transcriber's kb-publish job (KBC-142 FR-2).
"""

import argparse
import json

from ..lock import MapBusy, map_lock
from ..log import append_log
from ..providers import BudgetExceeded, Ledger, UsageLimit
from ..status import MapStatus
from ..update import CATCH_UP_MAX_USD, Updater, UpdateReport, run_catch_up, target_id
from ._common import add_provider, add_topic, make_ledger, open_topic

NAME = "update"
HELP = "map new, changed and deleted sources, recompiling only the nodes they touch"
EXIT_PENDING_BUDGET = 3


def register(sub) -> None:
    parser = sub.add_parser(NAME, help=HELP, description=HELP)
    add_topic(parser)
    parser.add_argument(
        "--doc", action="append", default=None, help="this source only (repeatable)"
    )
    parser.add_argument(
        "--prune", action="store_true", help="only take deleted sources out (no model call)"
    )
    parser.add_argument(
        "--catch-up",
        action="store_true",
        help="then a few other sources the map is behind on, with a ceiling of their own",
    )
    parser.add_argument(
        "--catch-up-max-usd",
        type=float,
        default=CATCH_UP_MAX_USD,
        help="the catch-up's own ceiling in US$ (never the job's)",
    )
    parser.add_argument(
        "--lock-wait", type=float, default=120.0, help="seconds to wait for another kb-map run"
    )
    parser.add_argument("--json", action="store_true", help="print the result as JSON")
    add_provider(parser)
    parser.set_defaults(run=run)


def _summary(report: UpdateReport) -> str:
    parts = [
        f"{len(report.mapped)} mapped",
        f"{len(report.unchanged)} unchanged",
        f"{len(report.removed)} removed",
        f"{len(report.newly_pending)} newly pending",
        f"{len(report.nodes)} nodes touched",
    ]
    return ", ".join(parts)


def _details(report: UpdateReport) -> str:
    """What changed in this run only: never the whole list of pending sources again."""
    lines = [f"- mapeado: {doc}" for doc in report.mapped]
    lines += [f"- removido: {doc}" for doc in report.removed]
    lines += [f"- pendente: {doc} ({why})" for doc, why in sorted(report.newly_pending.items())]
    lines += [f"- nó: {node}" for node in report.nodes]
    for node, change in sorted(report.aspects.items()):
        if change["added"]:
            lines.append(f"- aspectos novos em {node}: {', '.join(change['added'])}")
        if change["removed"]:
            lines.append(f"- aspectos removidos de {node}: {', '.join(change['removed'])}")
    return "\n".join(lines)


def _log(ctx, label: str, report: UpdateReport) -> None:
    if report.mapped or report.removed or report.newly_pending or report.nodes:
        append_log(ctx.layout, "map", f"{label}: {_summary(report)}", _details(report))


def _say(report: UpdateReport, ledger: Ledger) -> None:
    if report.skipped:
        print(f"kb-map update: skipped ({report.skipped})")
    for doc, why in sorted(report.pending.items()):
        print(f"pending  {doc} ({why})")
    for problem in report.problems:
        print(problem)
    print(f"kb-map update: {_summary(report)} · {ledger.summary()}")


def run(args: argparse.Namespace) -> int:
    ctx = open_topic(args)
    docs = [target_id(ctx.topic, d) for d in args.doc] if args.doc is not None else None
    ledger = Ledger(_NoProvider(), max_usd=0.0) if args.prune else make_ledger(args, ctx.vault)
    catching_up = args.catch_up and not args.prune
    caught: UpdateReport | None = None
    caught_ledger = Ledger(ledger.provider, max_usd=max(0.0, args.catch_up_max_usd))
    try:
        with map_lock(ctx.topic, args.lock_wait):
            if docs is not None or not catching_up:
                report = Updater(ctx.topic, ledger).run(docs, prune_only=args.prune)
            else:
                report = UpdateReport()
            if catching_up:
                caught = run_catch_up(ctx.topic, caught_ledger, exclude=docs or ())
    except MapBusy as err:
        # Another run holds the map: these sources wait for the next catch-up (BR-3), and say
        # so in status.json (written under its own short lock, never the map's).
        report = UpdateReport(skipped=str(err))
        report.pending = {doc: str(err) for doc in docs or []}
        if docs and not args.prune:
            status = MapStatus.load(ctx.layout)
            for doc in docs:
                status.mark_pending(doc, str(err))
            before = ctx.layout.status_file.read_bytes() if ctx.layout.status_file.exists() else b""
            status.save(ctx.topic)
            report.newly_pending = dict(report.pending)
            report.wrote = ctx.layout.status_file.read_bytes() != before
    _log(ctx, "kb-map update", report)
    if caught is not None:
        _log(ctx, "kb-map update (catch-up)", caught)
    if args.json:
        result = report.as_json(ledger)
        if caught is not None:
            result["catch_up"] = caught.as_json(caught_ledger)
        print(json.dumps(result, ensure_ascii=False))
    else:
        _say(report, ledger)
        if caught is not None:
            _say(caught, caught_ledger)
    # Problems the check names are reported, not an error of the update: the sync holds back
    # a map that fails it (KBC-141 FR-3), and a pending source is never a failure (BR-3). Only
    # the named sources' budget makes it exit 3; the catch-up's own ceiling never does.
    if isinstance(report.stopped, BudgetExceeded | UsageLimit):
        return EXIT_PENDING_BUDGET
    return 0


class _NoProvider:
    """`--prune` never asks a model; this provider proves it by failing if it were asked."""

    name = "none"

    def ask(self, request):
        raise AssertionError(f"--prune asked the model for {request.task!r}")
