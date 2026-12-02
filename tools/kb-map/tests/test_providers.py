"""Providers: kb's OpenRouter model by default, the subscription CLIs, the key and the budget."""

import io
import json
import subprocess
import urllib.error
from collections.abc import Callable

import pytest

from kb_map.providers import (
    BudgetExceeded,
    Ledger,
    ProviderError,
    ProviderUnavailable,
    Reply,
    Request,
    TruncatedAnswer,
    UsageLimit,
    build_provider,
    parse_json_object,
)
from kb_map.providers import keys as keys_module
from kb_map.providers.cli_agents import ClaudeCliProvider, CodexCliProvider
from kb_map.providers.fake import FakeProvider
from kb_map.providers.openrouter import OpenRouterProvider

FAKE_KEY = "test-only-placeholder-0123456789-ABCDEFGHIJ"
REQUEST = Request("sections", "system", "do it", {"blocks": [1, 2]}, max_tokens=100)


class _Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_openrouter_is_built_from_kb_toml_with_its_fallback():
    config = {"generation": {"model": "deepseek/deepseek-v4-flash", "fallback_model": "x/y"}}
    provider = build_provider("openrouter", config)
    assert isinstance(provider, OpenRouterProvider)
    body = provider.body(REQUEST)
    assert body["model"] == "deepseek/deepseek-v4-flash"
    assert body["models"] == ["deepseek/deepseek-v4-flash", "x/y"]
    assert body["response_format"] == {"type": "json_object"}
    assert body["usage"] == {"include": True}
    # --model overrides kb.toml and drops its fallback.
    assert build_provider("openrouter", config, "a/b").body(REQUEST)["models"] == ["a/b"]


def test_openrouter_without_a_model_is_refused():
    with pytest.raises(ProviderError, match="no \\[generation\\] model"):
        build_provider("openrouter", {})


def test_openrouter_sends_the_key_only_in_the_header_and_reads_the_cost():
    seen = {}

    def opener(request, timeout):
        seen["auth"] = request.get_header("Authorization")
        seen["data"] = request.data.decode()
        seen["url"] = request.full_url
        answer = {
            "model": "deepseek/deepseek-v4-flash",
            "choices": [{"message": {"content": '{"ok": true}'}}],
            "usage": {"cost": 0.0012},
        }
        return _Response(json.dumps(answer).encode())

    provider = OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=opener)
    reply = provider.ask(REQUEST)
    assert reply.usd == 0.0012
    assert reply.text == '{"ok": true}'
    assert seen["auth"] == f"Bearer {FAKE_KEY}"
    assert FAKE_KEY not in seen["data"]
    assert seen["url"] == "https://openrouter.ai/api/v1/chat/completions"


def test_openrouter_turns_reasoning_off_so_thinking_never_eats_the_answer():
    body = OpenRouterProvider("m", None, key=lambda: FAKE_KEY).body(REQUEST)
    assert body["reasoning"] == {"enabled": False}
    assert body["max_tokens"] == 100


def test_an_answer_cut_at_max_tokens_is_a_truncated_answer_and_its_cost_counts():
    def opener(request, timeout):
        answer = {
            "model": "m",
            "choices": [{"message": {"content": '{"aspects": [{"na'}, "finish_reason": "length"}],
            "usage": {"cost": 0.003},
        }
        return _Response(json.dumps(answer).encode())

    provider = OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=opener)
    assert provider.ask(REQUEST).truncated is True
    ledger = Ledger(provider)
    with pytest.raises(TruncatedAnswer, match=r"cut at max_tokens \(100\)"):
        ledger.ask_json(REQUEST)
    assert ledger.spent_usd == pytest.approx(0.003)


def test_a_complete_answer_that_is_not_json_is_not_called_truncated():
    provider = FakeProvider({"sections": lambda r: Reply("no json", 0.0, "fake-model")})
    with pytest.raises(ProviderError) as err:
        Ledger(provider).ask_json(REQUEST)
    assert not isinstance(err.value, TruncatedAnswer)


def test_an_openrouter_error_never_carries_the_key():
    def opener(request, timeout):
        body = io.BytesIO(json.dumps({"error": {"message": "Insufficient credits"}}).encode())
        raise urllib.error.HTTPError(request.full_url, 402, "Payment", {}, body)

    provider = OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=opener)
    with pytest.raises(ProviderError) as err:
        provider.ask(REQUEST)
    assert "402" in str(err.value)
    assert "Insufficient credits" in str(err.value)
    assert FAKE_KEY not in str(err.value)


def test_the_key_comes_from_the_environment_first(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", FAKE_KEY)
    assert keys_module.openrouter_key() == FAKE_KEY


def test_the_key_comes_from_the_transcribers_keychain_item_never_in_argv(monkeypatch):
    calls = []

    def security(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=f"{FAKE_KEY}\n", stderr="")

    monkeypatch.setattr(keys_module.subprocess, "run", security)
    assert keys_module.openrouter_key() == FAKE_KEY
    assert calls == [
        [
            "security",
            "find-generic-password",
            "-s",
            "nova-alexandria-transcriber-kb",
            "-a",
            "OPENROUTER_API_KEY",
            "-w",
        ]
    ]


def test_no_key_anywhere_says_how_to_store_one(monkeypatch):
    def nothing(command, **kwargs):
        return subprocess.CompletedProcess(command, 44, stdout="", stderr="not found")

    monkeypatch.setattr(keys_module.subprocess, "run", nothing)
    with pytest.raises(keys_module.KeyMissing, match="transcriber keys set"):
        keys_module.openrouter_key()


def test_claude_gets_the_prompt_on_stdin_and_reports_its_cost():
    seen = {}

    def runner(command, **kwargs):
        seen["command"], seen["input"], seen["cwd"] = command, kwargs["input"], kwargs["cwd"]
        envelope = {"result": '{"sections": []}', "total_cost_usd": 0.02, "is_error": False}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    reply = ClaudeCliProvider(model="haiku", runner=runner).ask(REQUEST)
    assert reply.usd == 0.02
    command = seen["command"]
    assert command[:6] == ["claude", "-p", "--output-format", "json", "--tools", ""]
    assert command[-2:] == ["--model", "haiku"]
    assert '"blocks"' in seen["input"]
    assert "kb-map-claude-" in seen["cwd"]


def test_claude_loads_nothing_the_map_does_not_use():
    # Measured 2026-12-01: the CLI's own prompt, settings, plugins, MCP servers and skills took
    # about 65,000 input tokens of the subscription per call; without them, 576 (KBC-200).
    seen = {}

    def runner(command, **kwargs):
        file = command[command.index("--system-prompt-file") + 1]
        seen["command"], seen["input"] = command, kwargs["input"]
        with open(file, encoding="utf-8") as system:
            seen["system"] = system.read()
        envelope = {"result": "{}", "is_error": False, "num_turns": 1}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    ClaudeCliProvider(runner=runner).ask(Request("sections", "Split it.", "do it", {"a": 1}))
    command = seen["command"]
    assert command[command.index("--setting-sources") + 1] == ""
    for flag in (
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--exclude-dynamic-system-prompt-sections",
    ):
        assert flag in command
    # The request's instructions are the whole system prompt, read from a file, never argv.
    assert seen["system"].startswith("Split it.")
    assert "Split it." not in seen["input"]
    assert not any("Split it." in part for part in command)
    assert '"a": 1' in seen["input"]


@pytest.mark.parametrize(
    "said",
    [
        '{"loggedIn": false, "authMethod": "none"}',
        "not json",
        "",
    ],
)
def test_a_claude_cli_with_no_account_is_refused_before_any_step(monkeypatch, said):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/Users/owner/.claude-second")
    asked = []

    def runner(command, **kwargs):
        asked.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=said, stderr="")

    with pytest.raises(ProviderError, match=r"no account signed in at /Users/owner/.claude-second"):
        ClaudeCliProvider(runner=runner).ensure_signed_in()
    assert asked == [["claude", "auth", "status"]]


@pytest.mark.parametrize(
    "failure", [FileNotFoundError("claude"), subprocess.TimeoutExpired("claude", 60)]
)
def test_a_claude_cli_that_cannot_say_its_account_is_refused(failure):
    def runner(command, **kwargs):
        raise failure

    with pytest.raises(ProviderError, match=r"claude could not run"):
        ClaudeCliProvider(runner=runner).ensure_signed_in()


def test_a_signed_in_claude_cli_passes_the_check():
    def runner(command, **kwargs):
        return subprocess.CompletedProcess(command, 0, stdout='{"loggedIn": true}', stderr="")

    ClaudeCliProvider(runner=runner).ensure_signed_in()


def test_claude_runs_on_the_account_its_config_folder_names(monkeypatch):
    # Another subscription is another CLAUDE_CONFIG_DIR, signed in once with `claude`.
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/Users/owner/.claude-second")
    seen = {}

    def runner(command, **kwargs):
        seen["env"] = kwargs["env"]
        envelope = {"result": "{}", "is_error": False, "num_turns": 1}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    ClaudeCliProvider(runner=runner).ask(REQUEST)
    assert seen["env"]["CLAUDE_CONFIG_DIR"] == "/Users/owner/.claude-second"


def test_claude_answers_within_the_requests_token_budget(monkeypatch):
    # The CLI ignores a budget it is not told: without it a larger second try of a cut dossier
    # or split would get the same room again (KBC-197).
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.setenv("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "999")
    seen = {}

    def runner(command, **kwargs):
        seen["env"] = kwargs["env"]
        envelope = {"result": "{}", "is_error": False, "num_turns": 1}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    ClaudeCliProvider(runner=runner).ask(REQUEST)
    assert seen["env"]["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] == "100"
    assert seen["env"]["PATH"] == "/usr/bin:/bin"


def test_a_claude_answer_that_ran_past_its_output_limit_is_a_truncated_answer():
    # Measured on claude 2026-11-30: past its output limit, `claude -p` goes on by itself in
    # more turns and answers only the last piece, with `stop_reason: end_turn`. With no tool
    # allowed, a second turn can only be that, so the broken JSON is a cut, not the content.
    def runner(command, **kwargs):
        envelope = {
            "result": '9, "text": "fim"}]}',
            "total_cost_usd": 0.4,
            "is_error": False,
            "stop_reason": "end_turn",
            "num_turns": 4,
        }
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    provider = ClaudeCliProvider(model="sonnet", runner=runner)
    assert provider.ask(REQUEST).truncated is True
    ledger = Ledger(provider)
    with pytest.raises(TruncatedAnswer, match=r"cut at max_tokens"):
        ledger.ask_json(REQUEST)
    assert ledger.spent_usd == pytest.approx(0.4)


def test_a_valid_claude_answer_after_more_turns_is_still_taken():
    def runner(command, **kwargs):
        envelope = {"result": '{"ok": true}', "is_error": False, "num_turns": 2}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    assert Ledger(ClaudeCliProvider(runner=runner)).ask_json(REQUEST) == {"ok": True}


def test_a_claude_answer_in_one_turn_is_not_called_truncated():
    def runner(command, **kwargs):
        envelope = {"result": "no json", "is_error": False, "num_turns": 1}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    provider = ClaudeCliProvider(runner=runner)
    assert provider.ask(REQUEST).truncated is False
    with pytest.raises(ProviderError) as err:
        Ledger(provider).ask_json(REQUEST)
    assert not isinstance(err.value, TruncatedAnswer)


def test_codex_reads_its_last_message_and_costs_nothing_known():
    def runner(command, **kwargs):
        last = command[command.index("--output-last-message") + 1]
        with open(last, "w", encoding="utf-8") as out:
            out.write('{"ok": 1}')
        assert kwargs["input"].endswith("Answer with one JSON object only.")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    reply = CodexCliProvider(runner=runner).ask(REQUEST)
    assert parse_json_object(reply.text) == {"ok": 1}
    assert reply.usd == 0.0


def test_a_failing_cli_is_a_provider_error():
    def runner(command, **kwargs):
        return subprocess.CompletedProcess(command, 1, stdout="", stderr="usage limit reached")

    with pytest.raises(ProviderError, match="usage limit"):
        ClaudeCliProvider(runner=runner).ask(REQUEST)


def test_json_is_read_through_fences_and_prose():
    assert parse_json_object('```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_json_object('Here it is: {"a": [1]} done') == {"a": [1]}
    with pytest.raises(ProviderError):
        parse_json_object("no json at all")
    with pytest.raises(ProviderError):
        parse_json_object("[1, 2]")


def test_the_budget_stops_before_a_call_it_cannot_afford():
    provider = FakeProvider({"sections": lambda r: {"ok": True}}, usd_per_call=0.4)
    ledger = Ledger(provider, max_usd=1.0)
    ledger.ask_json(REQUEST)
    ledger.ask_json(REQUEST)  # 0.8 spent; the projection of a third (0.6) passes 1.0
    with pytest.raises(BudgetExceeded, match=r"US\$ 0\.8000 spent of US\$ 1\.0000"):
        ledger.ask_json(REQUEST)
    assert len(provider.calls) == 2
    assert ledger.spent_usd == pytest.approx(0.8)


def test_a_zero_budget_makes_no_call_and_no_budget_has_no_ceiling():
    provider = FakeProvider({"sections": lambda r: {"ok": True}}, usd_per_call=0.0)
    with pytest.raises(BudgetExceeded):
        Ledger(provider, max_usd=0.0).ask_json(REQUEST)
    assert provider.calls == []
    assert Ledger(provider).ask_json(REQUEST) == {"ok": True}


def _http(code, message="detail"):
    def opener(request, timeout):
        body = io.BytesIO(json.dumps({"error": {"message": message}}).encode())
        raise urllib.error.HTTPError(request.full_url, code, "x", {}, body)

    return opener


@pytest.mark.parametrize(
    ("code", "message", "outage"),
    [
        (402, "Insufficient credits", True),
        (408, "Request timeout", True),
        (429, "Rate limited", True),
        (500, "Internal error", True),
        (502, "Bad gateway", True),
        (503, "Unavailable", True),
        (401, "No auth credentials found", True),
        (403, "Invalid API key", True),
        (404, "No endpoints found for meta-llama/x:free.", True),
        (400, "foo/bar is not a valid model ID", True),
        (400, "This model's maximum context length is exceeded", False),
        (403, "Your input was flagged by moderation", False),
        (413, "Payload too large", False),
        (422, "Unprocessable", False),
    ],
)
def test_an_outage_is_told_apart_from_a_fault_of_the_content(code, message, outage):
    from kb_map.providers import ProviderUnavailable

    provider = OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=_http(code, message))
    with pytest.raises(ProviderError) as err:
        Ledger(provider).ask_json(REQUEST)
    assert isinstance(err.value, ProviderUnavailable) is outage
    assert str(code) in str(err.value)
    if code in (401, 403) and outage:
        assert "key" in str(err.value).lower()  # says why: the key, a configuration
    if code in (400, 404) and outage:
        # A model that left OpenRouter, or a wrong id: configuration, said as such.
        assert "não está disponível no OpenRouter" in str(err.value)
        assert "kb.toml" in str(err.value)


def test_no_connection_and_an_error_object_are_classified_too():
    from kb_map.providers import ProviderUnavailable

    def unreachable(request, timeout):
        raise urllib.error.URLError("timed out")

    provider = OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=unreachable)
    with pytest.raises(ProviderUnavailable):
        Ledger(provider).ask_json(REQUEST)

    def answers(error):
        def opener(request, timeout):
            return _Response(json.dumps({"error": error}).encode())

        return opener

    busy = OpenRouterProvider(
        "m", None, key=lambda: FAKE_KEY, opener=answers({"code": 429, "message": "busy"})
    )
    with pytest.raises(ProviderUnavailable):
        Ledger(busy).ask_json(REQUEST)
    bad = OpenRouterProvider(
        "m", None, key=lambda: FAKE_KEY, opener=answers({"code": 400, "message": "bad input"})
    )
    with pytest.raises(ProviderError) as err:
        Ledger(bad).ask_json(REQUEST)
    assert not isinstance(err.value, ProviderUnavailable)

    def empty(request, timeout):
        return _Response(json.dumps({"choices": []}).encode())

    with pytest.raises(ProviderError) as err:
        Ledger(OpenRouterProvider("m", None, key=lambda: FAKE_KEY, opener=empty)).ask_json(REQUEST)
    assert not isinstance(err.value, ProviderUnavailable)


@pytest.mark.parametrize(
    "said",
    [
        "API Error: 529 overloaded_error",
        "API Error: 500 Internal server error",
        "Rate limit exceeded, try again",
        "Invalid API key · Please run /login",
        "authentication_error: OAuth token has expired",
    ],
)
def test_a_cli_that_says_its_api_failed_with_exit_zero_is_an_outage(said):
    from kb_map.providers import ProviderUnavailable, UsageLimit

    # Neither counts against a source: an outage, or a usage window (paused, asked again).
    neither = (ProviderUnavailable, UsageLimit)

    def claude(command, **kwargs):
        envelope = {"result": said, "is_error": True}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    with pytest.raises(neither):
        Ledger(ClaudeCliProvider(runner=claude)).ask_json(REQUEST)

    def codex(command, **kwargs):
        last = command[command.index("--output-last-message") + 1]
        with open(last, "w", encoding="utf-8") as out:
            out.write(said)
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    with pytest.raises(neither):
        Ledger(CodexCliProvider(runner=codex)).ask_json(REQUEST)


def test_a_cli_error_about_the_content_still_counts():
    from kb_map.providers import ProviderUnavailable

    def claude(command, **kwargs):
        envelope = {"result": "I cannot help with that request.", "is_error": True}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    with pytest.raises(ProviderError) as err:
        Ledger(ClaudeCliProvider(runner=claude)).ask_json(REQUEST)
    assert not isinstance(err.value, ProviderUnavailable)


def test_the_call_ceiling_counts_an_invalid_answer_once():
    provider = FakeProvider({"sections": lambda request: "not json"})
    ledger = Ledger(provider, max_calls=2)
    for _ in range(2):
        with pytest.raises(ProviderError):
            ledger.ask_json(REQUEST)
    assert len(provider.calls) == 2  # both asked: one invalid answer is one call
    with pytest.raises(BudgetExceeded):
        ledger.ask_json(REQUEST)


def _failed(envelope: dict) -> Callable[..., subprocess.CompletedProcess]:
    def runner(command, **kwargs):
        return subprocess.CompletedProcess(command, 1, stdout=json.dumps(envelope), stderr="")

    return runner


def test_a_claude_answer_over_its_output_maximum_is_a_truncated_answer():
    # Measured on claude 2.1.334 (2026-12-02): past its output limit the CLI exits 1 with
    # is_error and says so in the result; it is a cut, not an outage.
    said = (
        "API Error: Claude's response exceeded the 8000 output token maximum. To configure "
        "this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable."
    )
    runner = _failed({"result": said, "is_error": True, "total_cost_usd": 0.1, "num_turns": 4})
    provider = ClaudeCliProvider(runner=runner)
    assert provider.ask(REQUEST).truncated is True
    with pytest.raises(TruncatedAnswer):
        Ledger(provider).ask_json(REQUEST)


def test_a_failed_claude_run_is_a_usage_limit_only_by_what_it_says_not_by_its_envelope():
    # The envelope's own fields are no message: only its result says why the run failed.
    envelope = {
        "result": "API Error: 500 Internal server error",
        "is_error": True,
        "rate_limit_tier": "default_claude_max",
        "note": "quota",
    }
    with pytest.raises(ProviderUnavailable) as err:
        ClaudeCliProvider(runner=_failed(envelope)).ask(REQUEST)
    assert not isinstance(err.value, UsageLimit)

    limited = _failed({"result": "Claude AI usage limit reached|1763290800", "is_error": True})
    with pytest.raises(UsageLimit, match="usage limit reached"):
        ClaudeCliProvider(runner=limited).ask(REQUEST)


@pytest.mark.parametrize(
    "gone", [FileNotFoundError(2, "No such file"), OSError(8, "Exec format error")]
)
def test_a_claude_cli_being_updated_is_waited_for_and_asked_again(gone):
    calls, slept = [], []

    def runner(command, **kwargs):
        calls.append(command)
        if len(calls) < 3:
            raise gone
        envelope = {"result": '{"ok": true}', "is_error": False, "num_turns": 1}
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(envelope), stderr="")

    provider = ClaudeCliProvider(runner=runner, pause=slept.append)
    assert Ledger(provider).ask_json(REQUEST) == {"ok": True}
    assert len(calls) == 3 and len(slept) == 2


def test_a_claude_cli_gone_for_good_is_an_outage():
    def runner(command, **kwargs):
        raise FileNotFoundError(2, "No such file")

    provider = ClaudeCliProvider(runner=runner, pause=lambda _s: None)
    with pytest.raises(ProviderUnavailable, match="could not run"):
        provider.ask(REQUEST)
