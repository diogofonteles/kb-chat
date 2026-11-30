"""`kb-map behind <topic>`: whether the collection's map needs a catch-up, with no model call.

The transcriber asks it when it has no job (KBC-142): behind means the check fails (a source
with no sections, a node with no exact dossier, ...) or a pending source may be tried again.
A collection with no tree that waits for the backfill (larger than the bootstrap, or with a
backfill building it) is not behind: no update builds it. One JSON line.
"""

import argparse
import json

from ..check import run_check
from ..layout import MapLayout
from ..status import MapStatus
from ..tree import Tree
from ..update import BOOTSTRAP_MAX_SOURCES
from ._common import add_topic, open_topic

NAME = "behind"
HELP = "say (as JSON, with no model call) whether the map needs a catch-up"


def register(sub) -> None:
    parser = sub.add_parser(NAME, help=HELP, description=HELP)
    add_topic(parser)
    parser.set_defaults(run=run)


def run(args: argparse.Namespace) -> int:
    ctx = open_topic(args)
    print(json.dumps(behind(ctx.topic), ensure_ascii=False))
    return 0


def behind(topic) -> dict:
    layout = MapLayout(topic)
    documents = topic.documents()
    tree = Tree.load(layout)
    if not tree.nodes:
        if layout.backfill_file.exists() or len(documents) > BOOTSTRAP_MAX_SOURCES:
            return {"behind": False, "why": "the collection waits for the backfill"}
        if documents:
            return {"behind": True, "why": "a small collection with no map yet"}
        return {"behind": False, "why": "no source"}
    status = MapStatus.load(layout)
    retryable = []
    for doc in status.pending:
        if doc not in documents:
            continue
        try:
            sha = topic.read(doc).body_sha256
        except OSError:
            continue
        if not status.gave_up(doc, sha):
            retryable.append(doc)
    problems = run_check(topic)
    return {
        "behind": bool(problems or retryable),
        "why": f"{len(problems)} check problems, {len(retryable)} pending to try again",
        "problems": len(problems),
        "retryable": len(retryable),
    }
