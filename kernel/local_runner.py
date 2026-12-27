"""Where the models of this PC are served now: llama.cpp first, and the way on when it cannot.

The desktop (electron/llama-service.cjs) runs one llama.cpp server for all chat models and tells the kernel, with
``runner.sync``, its address, the key of this app run and the models it takes. A model keeps the tag it always had
(``gemma4:e4b-it-qat``); ``route`` answers how that tag is reached this moment, or None, and then the turn goes the way
it always went, to Ollama. Everything here lives in memory: the key is never logged and never stored.

Two questions go back to the desktop, each bounded in time and each with a plain answer when no desktop is there:
``fall_back`` (llama.cpp failed inside a turn: have the next runner ready) and ``embed_server`` (start the small server
of the memory model and say where it is).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

import privacy

#: An Ollama that has to start needs a few seconds; a turn waits this long for it and no longer.
FALL_BACK_WAIT_S = 12.0
#: ``fall_back``: no other runner has the model, and llama.cpp holds it again. The same turn asks it once more.
AGAIN = "again"
#: The memory model loads in one to a few seconds; after this the search goes on without it.
EMBED_WAIT_S = 12.0


@dataclass(frozen=True)
class Route:
    base: str
    key: str = field(repr=False)
    name: str
    ctx: int
    vision: bool


_routes: dict[str, Route] = {}

#: Set by the kernel's main module: an async ``(kind, tag, reason, wait_s) -> dict | None`` that asks the desktop.
#: None means that no desktop is connected or that it did not answer in time.
ask_hook: Callable[[str, str, str, float], Awaitable[dict | None]] | None = None


def tag_key(tag: object) -> str:
    """``Qwen3.5:2B`` and ``qwen3.5:2b:latest`` are one tag (electron/chat-files.cjs ``tagKey``)."""
    return str(tag or "").strip().lower().removesuffix(":latest")


def sync(params: dict | None) -> dict:
    """Take the desktop's table as it is now. An empty address, or one off this PC, means that nothing is routed."""
    raw = params if isinstance(params, dict) else {}
    base = str(raw.get("base") or "").rstrip("/")
    models = raw.get("models")
    fresh: dict[str, Route] = {}
    if base.startswith("http://") and privacy.is_loopback_endpoint(base) and isinstance(models, dict):
        for tag, row in models.items():
            if not isinstance(row, dict) or not tag_key(tag) or not row.get("name"):
                continue
            ctx = row.get("ctx")
            fresh[tag_key(tag)] = Route(
                base=base,
                key=str(raw.get("key") or ""),
                name=str(row["name"]),
                ctx=ctx if isinstance(ctx, int) and not isinstance(ctx, bool) and ctx > 0 else 0,
                vision=bool(row.get("vision")),
            )
    _routes.clear()
    _routes.update(fresh)
    return {"ok": True, "routed": len(fresh)}


def route(tag: object) -> Route | None:
    return _routes.get(tag_key(tag))


def clear(tag: object) -> None:
    """Send this model the old way until the desktop says otherwise."""
    _routes.pop(tag_key(tag), None)


async def _ask(kind: str, tag: str, reason: str, wait_s: float) -> dict | None:
    if ask_hook is None:
        return None
    try:
        answer = await asyncio.wait_for(ask_hook(kind, tag, reason, wait_s), timeout=wait_s + 1.0)
    except Exception:  # noqa: BLE001 — a desktop that fails or hangs is one that did not answer
        return None
    return answer if isinstance(answer, dict) else None


async def fall_back(tag: str, reason: str) -> str:
    """llama.cpp could not answer this turn. "" when the next runner may be asked now, ``AGAIN`` when llama.cpp itself
    may, else why nobody can."""
    before = route(tag)
    clear(tag)
    answer = await _ask("fallback", tag, reason[:200], FALL_BACK_WAIT_S)
    # With no desktop to ask, Ollama is tried as it always was: it says itself when it is not there.
    if answer is None or answer.get("ok"):
        return ""
    if answer.get("again") and before is not None:
        _routes.setdefault(tag_key(tag), before)
        return AGAIN
    return str(answer.get("reason") or "no other runner on this PC has it")


async def embed_server(model: str) -> Route | None:
    """The llama.cpp server that holds this memory model now, or None: the search then asks Ollama."""
    answer = await _ask("embed", model, "", EMBED_WAIT_S)
    base = str((answer or {}).get("base") or "").rstrip("/")
    if not answer or not answer.get("ok") or not base.startswith("http://") or not privacy.is_loopback_endpoint(base):
        return None
    return Route(base=base, key=str(answer.get("key") or ""), name=model, ctx=0, vision=False)
