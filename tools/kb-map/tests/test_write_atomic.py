"""KBC-195: what kb-map writes is readable by others, as any file the umask allows.

Before, mkstemp's 0600 stayed on the final file, and production's API (another user) could not
read 2,770 texts, the map and the wiki of hermetismo."""

import os
import stat

from kb_map.vault import write_atomic


def _mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def test_a_written_document_takes_the_umask_not_0600(tmp_path):
    old = os.umask(0o022)
    try:
        target = tmp_path / "raw" / "articles" / "de-kether-malkut.md"
        write_atomic(target, "# Kether\n")
        assert _mode(target) == 0o644
        # Written again in place: still readable.
        write_atomic(target, "# Kether e Binah\n")
        assert _mode(target) == 0o644
    finally:
        os.umask(old)


def test_a_stricter_umask_is_still_honoured(tmp_path):
    old = os.umask(0o077)
    try:
        target = tmp_path / "x.md"
        write_atomic(target, "x\n")
        assert _mode(target) == 0o600
    finally:
        os.umask(old)
