"""KBC-142: the sync checks and sends a collection's map holding its map lock."""

import subprocess
import sys

from conftest import TOPIC
from kb_map import cli


def _hold(vault, tmp_path, *topics, command):
    busy = tmp_path / "busy.txt"
    code = cli.main(
        [
            "--vault",
            str(vault),
            "hold",
            "--wait",
            "0.2",
            "--busy-out",
            str(busy),
            *topics,
            "--",
            *command,
        ]
    )
    return code, busy.read_text(encoding="utf-8").split()


def test_a_command_runs_holding_the_lock_and_a_map_writer_inside_it_is_not_blocked(vault, tmp_path):
    probe = tmp_path / "probe.py"
    probe.write_text(
        "import sys\n"
        "from kb_map.lock import map_lock\n"
        "from kb_map.vault import Vault\n"
        f"topic = Vault.locate({str(vault)!r}).topic({TOPIC!r})\n"
        "with map_lock(topic, 0):\n"
        "    print('inside')\n",
        encoding="utf-8",
    )
    code, busy = _hold(vault, tmp_path, TOPIC, command=[sys.executable, str(probe)])
    assert code == 0
    assert busy == []


def test_a_lock_held_elsewhere_is_named_busy_and_the_command_still_runs(vault, tmp_path):
    marker = tmp_path / "ran"
    # Another process holds it (a backfill's wave).
    holder = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import time,fcntl,sys; f=open(sys.argv[1],'a+'); "
            "fcntl.flock(f, fcntl.LOCK_EX); print('held', flush=True); time.sleep(5)",
            str(vault / f".kb-map.{TOPIC}.lock"),
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    assert holder.stdout.readline().strip() == "held"
    try:
        code, busy = _hold(
            vault, tmp_path, TOPIC, command=[sys.executable, "-c", f"open({str(marker)!r}, 'w')"]
        )
    finally:
        holder.kill()
    assert code == 0
    assert busy == [TOPIC]
    assert marker.exists()
