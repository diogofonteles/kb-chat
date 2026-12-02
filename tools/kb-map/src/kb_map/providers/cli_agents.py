"""The owner's subscriptions through their CLIs: Claude Code (`claude -p`) and Codex (`codex exec`).

The prompt goes on stdin (Claude's system prompt in a file), never in argv; each run happens
in an empty temporary folder so the agent has no vault files around to wander into. Claude
reports a cost (notional on a subscription), which the ledger counts; Codex reports none, so
`--max-usd` cannot bound it.
"""

import json
import os
import re
import subprocess
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from . import ProviderError, ProviderUnavailable, Reply, Request, usage_limit_in

TIMEOUT_S = 900
# The CLI updates itself in place: for a moment its file is gone or half written. A run that
# meets that waits and asks again instead of failing the source (measured 2026-12-02: 236
# sources lost in one night to "No such file" and "Exec format error").
SWAP_TRIES = 6
SWAP_WAIT_S = 20.0
# Past its output budget claude 2.1.334 exits 1 with this in its result: a cut, not an outage.
_OVER_OUTPUT = re.compile(r"exceeded the \d+ output token maximum", re.IGNORECASE)

Runner = Callable[..., subprocess.CompletedProcess[str]]


_NO_TOOL = "Do not use any tool. Read the input and answer."


def _system(request: Request) -> str:
    return f"{request.system}\n\n{_NO_TOOL}"


def _prompt(request: Request) -> str:
    return f"{_system(request)}\n\n{request.prompt()}"


# What a command line says when its API failed, not the content: an outage (KBC-142).
_API_FAILED = re.compile(
    r"API Error|overloaded|\b5\d\d\b|rate.?limit|/login|log ?in\b|authenticat|unauthori"
    r"|credential|network|ECONN|timed? ?out",
    re.IGNORECASE,
)


def _raise_api_failure(said: str, tool: str) -> None:
    if _API_FAILED.search(said):
        raise ProviderUnavailable(f"{tool}: its API failed: {said.strip()[:200]}")


def _raise_limit(output: str) -> None:
    """A failed run that reports the subscription's usage limit pauses instead (KBC-143)."""
    limit = usage_limit_in(output)
    if limit is not None:
        raise limit


# What `claude -p` loads by itself and the map never uses: the user's and project's settings
# (with their plugins and hooks), MCP servers, skills and commands, the default system prompt
# and its dynamic sections, and the saved session. Measured 2026-12-01: a one-word question
# took about 65,000 input tokens with them and 576 without, on the subscription's usage limit
# (KBC-200). The account stays the CLI's own: `CLAUDE_CONFIG_DIR` picks another one.
_CLAUDE_LEAN = [
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--exclude-dynamic-system-prompt-sections",
]
_CLAUDE_SYSTEM_FILE = "system.txt"


class ClaudeCliProvider:
    name = "claude"

    def __init__(
        self,
        model: str | None = None,
        runner: Runner = subprocess.run,
        pause: Callable[[float], None] = time.sleep,
    ) -> None:
        self.model = model
        self._run = runner
        self._pause = pause

    def _run_cli(self, command: list[str], **kwargs) -> subprocess.CompletedProcess[str]:
        for attempt in range(SWAP_TRIES):
            try:
                return self._run(command, **kwargs)
            except subprocess.TimeoutExpired as err:
                raise ProviderUnavailable(f"claude could not run: {err}") from None
            except OSError as err:  # gone or half written while it updates itself
                if attempt == SWAP_TRIES - 1:
                    raise ProviderUnavailable(f"claude could not run: {err}") from None
                self._pause(SWAP_WAIT_S)
        raise AssertionError("unreachable")

    def ensure_signed_in(self) -> None:
        """Refuses a CLI with no account before any step: no model is called (KBC-200).

        Signed out, every call is an outage, so a backfill would go through all its sources
        asking for nothing. `claude auth status` reads the account `CLAUDE_CONFIG_DIR` names.
        """
        try:
            done = self._run(
                ["claude", "auth", "status"],
                capture_output=True,
                text=True,
                check=False,
                timeout=60,
            )
        except (FileNotFoundError, subprocess.TimeoutExpired) as err:
            raise ProviderUnavailable(f"claude could not run: {err}") from None
        try:
            status = json.loads(done.stdout)
        except json.JSONDecodeError:
            status = None
        if not isinstance(status, dict) or status.get("loggedIn") is not True:
            folder = os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude"
            raise ProviderUnavailable(
                f"claude has no account signed in at {folder}: run `claude` there and /login"
            )

    def ask(self, request: Request) -> Reply:
        with tempfile.TemporaryDirectory(prefix="kb-map-claude-") as empty:
            # The request's own instructions are the whole system prompt, from a file: argv
            # carries no text of the request.
            system = Path(empty) / _CLAUDE_SYSTEM_FILE
            system.write_text(_system(request), encoding="utf-8")
            # No tool at all: a second turn can then only be the CLI going on past its limit.
            command = ["claude", "-p", "--output-format", "json", "--tools", ""]
            command += ["--system-prompt-file", str(system), *_CLAUDE_LEAN]
            if self.model:
                command += ["--model", self.model]
            done = self._run_cli(
                command,
                input=request.prompt(),
                capture_output=True,
                text=True,
                check=False,
                cwd=empty,
                timeout=TIMEOUT_S,
                # The request's budget, as OpenRouter gets it: a cut answer asked again
                # with more room really gets more (KBC-197).
                env={**os.environ, "CLAUDE_CODE_MAX_OUTPUT_TOKENS": str(request.max_tokens)},
            )
        try:
            answer = json.loads(done.stdout)
        except json.JSONDecodeError:
            answer = None
        if not isinstance(answer, dict):
            if done.returncode != 0:
                _raise_limit(done.stdout + "\n" + done.stderr)
                # The command line failed (signed out, offline): the tool, not the content.
                raise ProviderUnavailable(
                    f"claude exited {done.returncode}: {done.stderr.strip()[:200]}"
                )
            raise ProviderError("claude did not answer its JSON envelope")
        said = str(answer.get("result", ""))
        if answer.get("is_error") and _OVER_OUTPUT.search(said):
            return Reply(
                text=said,
                usd=float(answer.get("total_cost_usd") or 0.0),
                model=self.model or "claude",
                truncated=True,
            )
        if answer.get("is_error") or done.returncode != 0:
            # Only what the run says is a message; the envelope's own fields are not (a
            # successful envelope once paused the tree for hours as a "usage limit").
            _raise_limit(said)
            _raise_api_failure(said, "claude")
            if done.returncode != 0 and not answer.get("is_error"):
                raise ProviderUnavailable(f"claude exited {done.returncode}: {said[:200]}")
            raise ProviderError(f"claude failed: {said[:200]}")
        return Reply(
            text=str(answer.get("result", "")),
            usd=float(answer.get("total_cost_usd") or 0.0),
            model=self.model or "claude",
            # Past its output limit `claude -p` goes on in more turns and answers only the
            # last piece (stop_reason still "end_turn"). No tool is allowed, so a second turn
            # means the answer was cut: the dossier then splits its node (KBC-197).
            truncated=int(answer.get("num_turns") or 1) > 1,
        )


class CodexCliProvider:
    name = "codex"

    def __init__(self, model: str | None = None, runner: Runner = subprocess.run) -> None:
        self.model = model
        self._run = runner

    def ask(self, request: Request) -> Reply:
        with tempfile.TemporaryDirectory(prefix="kb-map-codex-") as empty:
            last = Path(empty) / "last-message.txt"
            command = [
                "codex",
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--output-last-message",
                str(last),
            ]
            if self.model:
                command += ["--model", self.model]
            command.append("-")
            try:
                done = self._run(
                    command,
                    input=_prompt(request),
                    capture_output=True,
                    text=True,
                    check=False,
                    cwd=empty,
                    timeout=TIMEOUT_S,
                )
            except (FileNotFoundError, subprocess.TimeoutExpired) as err:
                raise ProviderUnavailable(f"codex could not run: {err}") from None
            if done.returncode != 0:
                _raise_limit(done.stdout + "\n" + done.stderr)
                raise ProviderUnavailable(
                    f"codex exited {done.returncode}: {done.stderr.strip()[:200]}"
                )
            text = last.read_text(encoding="utf-8") if last.exists() else done.stdout
        if "{" not in text:
            # No JSON at all: an API failure it printed in place of the answer is an outage.
            _raise_api_failure(text, "codex")
        return Reply(text=text, usd=0.0, model=self.model or "codex")
