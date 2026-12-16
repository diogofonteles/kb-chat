"""`kb-map backfill <topic>`: map the existing collection on the Mac, pilot first (KBC-143).

    kb-map backfill hermetismo --pilot --pilot-subject "Sete Princípios"   # 50 sources
    kb-map backfill hermetismo --status
    kb-map backfill hermetismo --approve-pilot                              # the owner
    kb-map backfill hermetismo                                              # the whole topic
    kb-map backfill hermetismo --group mestre-laercio                       # one group first

The subscription (Claude Code by default, Codex as the alternative) costs nothing per token.
OpenRouter, a paid model, only runs with `--yes-paid` and a `--max-usd` ceiling, after the
estimate is shown (BR-3).
"""

import argparse

from ..backfill import (
    PILOT_DOCS,
    TASK_MODELS,
    Backfill,
    PilotNotApproved,
    TaskRouter,
    approve_pilot,
    progress,
    status_lines,
)
from ..providers import PROVIDER_NAMES, Ledger, build_provider
from . import _common
from ._common import add_topic, open_topic

NAME = "backfill"
HELP = "map the existing collection: pilot, pauses at usage limits, resumable, never production"


def register(sub) -> None:
    parser = sub.add_parser(NAME, help=HELP, description=HELP)
    add_topic(parser)
    parser.add_argument("--provider", choices=PROVIDER_NAMES, default="claude")
    parser.add_argument("--sections-model", help="model for the sections (default: the fastest)")
    parser.add_argument(
        "--compile-model", help="model for the tree and the dossiers (default: the strongest)"
    )
    parser.add_argument("--max-usd", type=float, default=None, help="hard budget for this run")
    parser.add_argument("--yes-paid", action="store_true", help="the owner's yes to a paid model")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--pilot", action="store_true", help="map the pilot sample only")
    mode.add_argument("--status", action="store_true", help="show the progress and the estimate")
    mode.add_argument("--approve-pilot", action="store_true", help="the owner approves the pilot")
    parser.add_argument("--pilot-docs", type=int, default=PILOT_DOCS, help="sources in the pilot")
    parser.add_argument("--pilot-subject", help="the pilot's subject (a kb concept)")
    parser.add_argument(
        "--pilot-doc",
        action="append",
        default=[],
        help="a source the pilot must hold (repeatable; the subject fills the rest)",
    )
    parser.add_argument(
        "--max-pauses", type=int, default=48, help="usage-limit pauses before the run gives up"
    )
    parser.add_argument(
        "--workers", type=int, default=1, help="sources cut at once (the model calls in flight)"
    )
    parser.add_argument(
        "--window-workers",
        type=int,
        default=1,
        help="windows of one long source read at once (KBC-199; calls in flight: workers x this)",
    )
    parser.add_argument(
        "--group",
        action="append",
        default=[],
        help="map only this author group's sources (repeatable; the rest is left pending)",
    )
    parser.set_defaults(run=run)


def _ledger(args: argparse.Namespace, vault) -> Ledger:
    if _common.provider_factory is not None:
        provider = _common.provider_factory(args, vault)
        return Ledger(provider, max_usd=args.max_usd)
    fast_default, strong_default = TASK_MODELS.get(args.provider, (None, None))
    config = vault.kb_config()
    fast = build_provider(args.provider, config, args.sections_model or fast_default)
    strong = build_provider(args.provider, config, args.compile_model or strong_default)
    return Ledger(TaskRouter(fast, strong), max_usd=args.max_usd)


def run(args: argparse.Namespace) -> int:
    ctx = open_topic(args)
    if args.status:
        for line in status_lines(ctx.topic):
            print(line)
        return 0
    if args.approve_pilot:
        try:
            print(f"pilot approved at {approve_pilot(ctx.topic)}")
        except PilotNotApproved as err:
            print(f"kb-map backfill: {err}")
            return 1
        return 0
    if args.provider == "openrouter" and not (args.yes_paid and args.max_usd is not None):
        estimate = progress(ctx.topic).usd_left
        shown = (
            "sem medida (rode o piloto com um teto)" if estimate is None else f"US$ {estimate:.2f}"
        )
        print(
            "kb-map backfill: OpenRouter is a paid model: the owner's yes is required "
            f"(--yes-paid) with a ceiling (--max-usd). Estimated cost of what is left: {shown}"
        )
        return 1
    ledger = _ledger(args, ctx.vault)
    try:
        return Backfill(
            ctx.topic,
            ledger,
            max_pauses=args.max_pauses,
            workers=args.workers,
            window_workers=args.window_workers,
        ).run(
            pilot=args.pilot,
            subject=args.pilot_subject,
            pilot_docs=args.pilot_docs,
            pinned=[ctx.topic.doc_id_of(doc) for doc in args.pilot_doc],
            groups=args.group,
        )
    except PilotNotApproved as err:
        print(f"kb-map backfill: {err}")
        return 1
