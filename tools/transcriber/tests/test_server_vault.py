"""The server writes the vault (KBC-198, ADR 0042): its worker only publishes, the Mac only
downloads recording links for it, and the index goes to the API on the same machine."""

import argparse
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from transcriber import cli
from transcriber.api import ApiClient, check_api_url
from transcriber.index_install import IndexInstaller, index_install_of, qmd_dirs
from transcriber.kb_keys import EnvKeys, KbKeyError, kb_env
from transcriber.kb_publish import KbPublisher
from transcriber.secret import TokenError, load_token
from transcriber.worker import Worker

from .conftest import TOKEN, FakeModel
from .test_doc_ingest import FILE_JOB, RECORDING_JOB, FakeRecordings
from .test_kb_publish import FakeKb


@pytest.fixture
def vault(tmp_path: Path) -> Path:
    root = tmp_path / "vault"
    (root / "hermetismo" / "raw").mkdir(parents=True)
    (root / "hermetismo" / "topic.yaml").write_text("slug: hermetismo\n", encoding="utf-8")
    return root


def server(api, vault: Path) -> Worker:
    """The server's worker as serve-vault builds it: no model, a publisher, nothing else."""
    return Worker(
        api=ApiClient(api.url, lambda: TOKEN, "servidor"),
        model=None,
        find_speech=None,
        decode=None,
        poll_s=0.01,
        error_backoff_s=0.01,
        publisher=KbPublisher(vault, FakeKb(vault)),
    )


def mac(api, links=None) -> Worker:
    """A Mac that transcribes, has yt-dlp and no vault: what serves a server-owned vault."""
    return Worker(
        api=ApiClient(api.url, lambda: TOKEN, "mac-test"),
        model=FakeModel(),
        find_speech=lambda _: [(0.0, 9.0)],
        decode=lambda path: np.zeros(16000, dtype=np.float32),
        poll_s=0.01,
        error_backoff_s=0.01,
        links=links,
    )


def test_ac5_the_server_asks_only_to_publish_never_to_transcribe(fake_api, vault):
    fake_api.jobs.clear()
    one = server(fake_api, vault)
    assert one.kinds == ("kb-publish",)
    one.step()
    (asked,) = fake_api.bodies("lease")
    assert asked["kinds"] == ["kb-publish"]


def test_ac5_with_the_vault_busy_the_server_asks_nothing_and_does_not_call_the_api(fake_api, vault):
    fake_api.jobs.clear()
    one = server(fake_api, vault)
    assert one.publisher is not None
    with one.publisher.locked():
        assert one.step() == "idle"
    assert fake_api.bodies("lease") == []


def test_ac7_a_mac_with_yt_dlp_asks_for_link_audio_and_downloads_without_a_vault(fake_api):
    fake_api.jobs[:] = [dict(RECORDING_JOB)]
    recordings = FakeRecordings()
    one = mac(fake_api, recordings)
    assert "link-audio" in one.kinds

    assert one.step() == "job"

    assert recordings.urls == ["https://youtu.be/abc"]
    posted = [call for call in fake_api.calls if call[1].endswith("/recording-audio")]
    assert len(posted) == 1
    assert fake_api.bodies("doc-result") == []


def test_ac7_without_yt_dlp_a_mac_never_asks_for_link_audio(fake_api):
    assert "link-audio" not in mac(fake_api).kinds


def test_an_api_from_before_link_audio_is_not_asked_again(fake_api):
    fake_api.jobs.clear()
    fake_api.status["lease"] = 400
    one = mac(fake_api, FakeRecordings())
    assert one.step() == "lease-error"
    assert "link-audio" not in one.kinds
    fake_api.status.clear()
    one.step()
    first, second = fake_api.bodies("lease")
    assert "link-audio" in first["kinds"]
    assert "link-audio" not in second["kinds"]


def test_a_document_job_reaching_a_mac_without_a_vault_is_given_back(fake_api):
    fake_api.jobs[:] = [dict(FILE_JOB)]
    assert mac(fake_api, FakeRecordings()).step() == "job-error"


def test_ac5_the_token_and_the_keys_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("KB_CHAT_TRANSCRIBER_TOKEN", "t" * 44)
    assert load_token() == "t" * 44
    monkeypatch.setenv("KB_CHAT_TRANSCRIBER_TOKEN", "short")
    with pytest.raises(TokenError):
        load_token()
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-v1-abc")
    assert kb_env(EnvKeys(), environ={})["OPENROUTER_API_KEY"] == "sk-or-v1-abc"
    with pytest.raises(KbKeyError):
        EnvKeys().save("OPENROUTER_API_KEY", "x")


def test_ac5_plain_http_only_to_the_named_internal_host(monkeypatch):
    with pytest.raises(ValueError):
        check_api_url("http://api:3000")
    monkeypatch.setenv("KB_CHAT_API_INTERNAL_HOSTS", "api")
    assert check_api_url("http://api:3000") == "http://api:3000"
    with pytest.raises(ValueError):
        check_api_url("http://elsewhere:3000")


def test_serve_vault_refuses_to_start_without_its_environment(monkeypatch, capsys):
    for name in ("KB_CHAT_API_URL", "KB_CHAT_VAULT", "KB_CHAT_LIVE_INDEX"):
        monkeypatch.delenv(name, raising=False)
    assert cli.serve_vault(argparse.Namespace(poll=None)) == 2
    assert "KB_CHAT_LIVE_INDEX" in capsys.readouterr().err


# ---- the index handed to the API (AC-6) ----


def index_at(path: Path, rows: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE IF NOT EXISTS docs (n INTEGER)")
        db.execute("DELETE FROM docs")
        db.executemany("INSERT INTO docs VALUES (?)", [(n,) for n in range(rows)])


def rows_in(path: Path) -> int:
    with sqlite3.connect(path) as db:
        return db.execute("SELECT count(*) FROM docs").fetchone()[0]


class Api:
    """The API's side of the trigger: it takes (acks) what it is asked, or never answers."""

    def __init__(self, cache: Path, answers: bool) -> None:
        self.cache = cache
        self.answers = answers

    def sleep(self, _seconds: float) -> None:
        if self.answers:
            asked = (self.cache / "reload-index").read_text().strip()
            (self.cache / "reload-index.ack").write_text(f"{asked}\n")


@pytest.fixture
def folders(tmp_path: Path) -> dict[str, Path]:
    found = {
        name: tmp_path / name for name in ("work_cache", "work_config", "live_cache", "live_config")
    }
    for path in found.values():
        path.mkdir()
    index_at(found["live_cache"] / "index-1.sqlite", 1)
    (found["live_cache"] / "index.sqlite").symlink_to("index-1.sqlite")
    (found["live_config"] / "index.yml").write_text("collections: {old: {path: /vault/old}}\n")
    return found


def installer(folders: dict[str, Path], api: Api, clock) -> IndexInstaller:
    return IndexInstaller(**folders, ack_wait_s=3, ack_poll_s=1, clock=clock, sleep=api.sleep)


def ticking():
    now = [1_800_000_000.0]

    def clock() -> float:
        now[0] += 1
        return now[0]

    return clock


def test_ac6_the_first_run_starts_from_the_index_the_api_serves(folders):
    one = installer(folders, Api(folders["live_cache"], True), ticking())
    assert one.seed() is True
    assert rows_in(folders["work_cache"] / "index.sqlite") == 1
    assert (folders["work_config"] / "index.yml").read_text().startswith("collections")
    assert one.seed() is False


def test_ac6_a_copy_goes_in_by_one_link_the_api_is_asked_and_old_copies_go(folders):
    api = Api(folders["live_cache"], True)
    one = installer(folders, api, ticking())
    one.seed()
    index_at(folders["work_cache"] / "index.sqlite", 5)
    (folders["work_config"] / "index.yml").write_text("collections: {new: {path: /vault/new}}\n")
    index_at(folders["live_cache"] / "index-0.sqlite", 0)

    code, said = one()

    assert code == 0, said
    live = folders["live_cache"] / "index.sqlite"
    assert live.is_symlink()
    assert rows_in(live) == 5
    assert "new" in (folders["live_config"] / "index.yml").read_text()
    names = sorted(path.name for path in folders["live_cache"].glob("index-*.sqlite"))
    assert names == sorted(["index-1.sqlite", live.readlink().name])


def test_ac6_without_the_apis_answer_everything_goes_back(folders):
    api = Api(folders["live_cache"], False)
    one = installer(folders, api, ticking())
    one.seed()
    index_at(folders["work_cache"] / "index.sqlite", 7)
    (folders["work_config"] / "index.yml").write_text("collections: {new: {}}\n")

    code, said = one()

    assert code == 1
    assert "did not take" in said
    live = folders["live_cache"] / "index.sqlite"
    assert live.readlink().name == "index-1.sqlite"
    assert rows_in(live) == 1
    assert "old" in (folders["live_config"] / "index.yml").read_text()
    assert (folders["live_cache"] / "reload-index").read_text().strip() == "index-1.sqlite"
    assert sorted(p.name for p in folders["live_cache"].glob("index-*.sqlite")) == [
        "index-1.sqlite"
    ]


def test_the_working_index_is_where_kb_and_qmd_of_the_container_keep_it(tmp_path):
    cache, config = qmd_dirs({"HOME": str(tmp_path)})
    assert cache == tmp_path / ".cache" / "qmd"
    assert config == tmp_path / ".config" / "qmd"
    cache, _ = qmd_dirs({"HOME": "/h", "XDG_CACHE_HOME": str(tmp_path / "c")})
    assert cache == tmp_path / "c" / "qmd"


def test_a_publication_is_handed_to_the_api_at_the_next_idle_turn(tmp_path, vault):
    install = index_install_of(
        vault,
        live=tmp_path / "live",
        state_file=tmp_path / "state.json",
        environ={"HOME": str(tmp_path / "home")},
    )
    ran: list[str] = []
    install.installer = lambda _command=None: ran.append("install") or (0, "installed")
    install.pending = False
    assert install.run_if_due() is None
    install.mark_pending()
    report = install.run_if_due()
    assert ran == ["install"]
    assert report is not None and report["ok"] is True
    assert install.pending is False


def test_serve_vault_makes_its_work_folder_before_anything(monkeypatch, tmp_path):
    """Review round 1: kb, qmd, LibreOffice and uv fail on a TMPDIR that is not there."""
    work = tmp_path / "worker" / "tmp"
    monkeypatch.setenv("KB_CHAT_API_URL", "https://example.org")
    monkeypatch.setenv("KB_CHAT_VAULT", str(tmp_path / "vault"))
    monkeypatch.setenv("KB_CHAT_LIVE_INDEX", str(tmp_path / "live"))
    monkeypatch.setenv("TMPDIR", str(work))
    monkeypatch.setenv("KB_CHAT_TRANSCRIBER_TOKEN", "short")
    assert cli.serve_vault(argparse.Namespace(poll=None)) == 2
    assert work.is_dir()
