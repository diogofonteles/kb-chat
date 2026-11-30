"""OpenRouter, with the cheap model kb already uses (kb.toml `[generation]`), the default.

The fallback model goes in OpenRouter's `models` list, so the router itself tries it when the
first one fails. The cost comes from the answer's `usage.cost` (usage accounting on), the same
number kb's receipts record. The key is read when the first call is made and lives only in
the request header.

Reasoning is turned off: kb's cheap model (DeepSeek V4 Flash) thinks by default, and its
thinking counts against `max_tokens`, so a large dossier or tree split was cut before its JSON
closed. The map's tasks are reading and structuring, which the answer itself carries.
"""

import json
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

from . import ProviderError, ProviderUnavailable, Reply, Request

ENDPOINT = "https://openrouter.ai/api/v1/chat/completions"
TIMEOUT_S = 300

Opener = Callable[[urllib.request.Request, float], Any]


def _open(request: urllib.request.Request, timeout: float) -> Any:
    return urllib.request.urlopen(request, timeout=timeout)  # noqa: S310 (fixed https URL)


class OpenRouterProvider:
    name = "openrouter"

    def __init__(
        self,
        model: str,
        fallback_model: str | None,
        key: Callable[[], str],
        opener: Opener = _open,
    ) -> None:
        self.model = model
        self.fallback_model = fallback_model
        self._key = key
        self._opener = opener

    def body(self, request: Request) -> dict[str, Any]:
        models = [self.model] + ([self.fallback_model] if self.fallback_model else [])
        return {
            "model": self.model,
            "models": models,
            "messages": [
                {"role": "system", "content": request.system},
                {"role": "user", "content": request.prompt()},
            ],
            "max_tokens": request.max_tokens,
            "temperature": 0,
            "response_format": {"type": "json_object"},
            "reasoning": {"enabled": False},
            "usage": {"include": True},
        }

    def ask(self, request: Request) -> Reply:
        data = json.dumps(self.body(request)).encode("utf-8")
        http = urllib.request.Request(ENDPOINT, data=data, method="POST")
        http.add_header("Content-Type", "application/json")
        http.add_header("Authorization", f"Bearer {self._key()}")
        http.add_header("X-Title", "kb-map")
        try:
            with self._opener(http, TIMEOUT_S) as response:
                answer = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            raise _http_error(err.code, _reason(err), model=self.model) from None
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            raise ProviderUnavailable(f"OpenRouter could not be reached: {err}") from None
        except json.JSONDecodeError:
            # A gateway's page instead of OpenRouter's JSON: the service, not the content.
            raise ProviderUnavailable("OpenRouter answered something that is not JSON") from None
        if answer.get("error"):
            error = answer["error"]
            code = error.get("code") if isinstance(error, dict) else None
            code = code if isinstance(code, int) else 0
            raise _http_error(code, _message(error), "error", model=self.model)
        try:
            choice = answer["choices"][0]
            text = choice["message"]["content"] or ""
        except (KeyError, IndexError, TypeError):
            raise ProviderError("OpenRouter answered without a message") from None
        usage = answer.get("usage") or {}
        return Reply(
            text=text,
            usd=float(usage.get("cost") or 0.0),
            model=answer.get("model", ""),
            truncated=choice.get("finish_reason") == "length",
        )


# What OpenRouter answers when it is the service, the credit or the key, not the content (an
# outage: never counted against a source, asked again by the next run).
OUTAGE_CODES = frozenset({402, 408, 429})
KEY_WORDS = ("key", "auth", "credential", "unauthori")


def _http_error(code: int, reason: str, kind: str = "HTTP", model: str = "") -> ProviderError:
    said = f"OpenRouter answered {kind} {code}: {reason}"
    if code == 404 or (code == 400 and "valid model" in reason.lower()):
        # A model that left OpenRouter (common with the free ones) or a wrong id: configuration,
        # never the content; the sources wait until the model is set right.
        return ProviderUnavailable(
            f"o modelo {model} não está disponível no OpenRouter: confira o kb.toml ({said})"
        )
    if code == 401 or (code == 403 and any(w in reason.lower() for w in KEY_WORDS)):
        # A refused key is configuration: the source waits until the key is set right.
        return ProviderUnavailable(f"{said} (the OpenRouter key was refused: check it)")
    if code in OUTAGE_CODES or code >= 500:
        return ProviderUnavailable(said)
    # 400, 403 (moderation), 413, 422, an error object about the input: the content.
    return ProviderError(said)


def _message(error: Any) -> str:
    if isinstance(error, dict):
        return str(error.get("message", "unknown"))[:200]
    return str(error)[:200]


def _reason(err: urllib.error.HTTPError) -> str:
    try:
        return _message(json.loads(err.read().decode("utf-8")).get("error"))
    except (ValueError, AttributeError, OSError):
        return err.reason if isinstance(err.reason, str) else "no detail"
