"""Client tools: the desktop's safe toolkit actions, offered to the kernel's model and planner by intent.

The desktop (Electron main) owns every toolkit action and its gate. It pushes a catalogue here with
``tool.sync_catalog``: only actions that are on, safe, not sensitive, not private, healthy and online. This module
stores that catalogue, offers a short list of it by intent (never the whole catalogue), and runs one action by asking
the desktop over the ``/bridge`` socket (``desktop.tool_call``), settled by the desktop-only ``desktop.tool_result``.

It fails closed: no desktop connected, a name not in the catalogue, or no answer in time gives ``ok: False``. A
result is data for the model, never an instruction: it goes through ``quarantine.for_model`` like a kernel tool's.
"""

from __future__ import annotations

import asyncio
import re
import secrets
from collections.abc import Awaitable, Callable
from typing import Any

import quarantine

PREFIX = "tk__"
#: The most catalogue entries kept; a desktop never sends more than its own catalogue, this is a bound.
MAX_CATALOG = 1000
#: A model tool call waits at most this long for the desktop's answer.
CALL_TIMEOUT_SECONDS = 60.0
_WIRE = re.compile(r"^tk__[a-z0-9][a-z0-9_-]{0,63}__[a-z0-9][a-z0-9_]{0,63}$")
_FILLER = frozenset({"the", "and", "for", "from", "with", "that", "this", "into", "please", "then", "can", "you"})

_CATALOG: dict[str, dict[str, Any]] = {}
_PENDING: dict[str, asyncio.Future] = {}
#: Set by main.py: sends one frame to every desktop client; returns how many received it.
_sender: Callable[[dict], Awaitable[int]] | None = None


def set_sender(sender: Callable[[dict], Awaitable[int]] | None) -> None:
    """main.py wires the bridge broadcaster here (kept out of this module, so it imports nothing of main)."""
    global _sender
    _sender = sender


def is_desktop_tool(name: object) -> bool:
    return isinstance(name, str) and name.startswith(PREFIX)


def _clean_entry(raw: object) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    wire = str(raw.get("wire") or "")
    if not _WIRE.match(wire):
        return None
    # The catalogue holds safe actions only; anything else the desktop might send is dropped, never offered.
    if str(raw.get("risk") or "safe") != "safe" or raw.get("private") or raw.get("sensitive"):
        return None
    params = raw.get("parameters")
    if not isinstance(params, dict) or params.get("type") != "object":
        params = {"type": "object", "properties": {}, "additionalProperties": False}
    phrases = [str(p)[:120] for p in (raw.get("phrases") or []) if isinstance(p, str)][:8]
    return {
        "wire": wire,
        "description": str(raw.get("description") or wire)[:400],
        "parameters": params,
        "phrases": phrases,
        "category": str(raw.get("category") or "")[:40],
        "toolkit": str(raw.get("toolkit") or "")[:200],
        "action": str(raw.get("action") or wire.rsplit("__", 1)[-1])[:64],
        "summary": str(raw.get("summary") or "")[:200],
        "risk": "safe",
    }


def sync(tools: object) -> dict[str, int]:
    """Replace the catalogue with the desktop's list. Bad rows are dropped; the count kept is returned."""
    fresh: dict[str, dict[str, Any]] = {}
    for raw in tools if isinstance(tools, list) else []:
        entry = _clean_entry(raw)
        if entry is not None and len(fresh) < MAX_CATALOG:
            fresh[entry["wire"]] = entry
    _CATALOG.clear()
    _CATALOG.update(fresh)
    return {"count": len(_CATALOG)}


def known(wire: object) -> bool:
    return isinstance(wire, str) and wire in _CATALOG


def catalog() -> list[dict[str, Any]]:
    return [dict(entry) for entry in _CATALOG.values()]


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", str(text or "").lower()) if len(w) > 2 and w not in _FILLER}


def _score(entry: dict[str, Any], words: set[str]) -> int:
    # The same scoring as tools.shortlist: a word in the name counts three, in the description or phrases one.
    name_words = set(re.findall(r"[a-z0-9]+", entry["wire"].lower()))
    about = (entry["description"] + " " + " ".join(entry["phrases"]) + " " + entry["category"]).lower()
    return sum(3 if w in name_words else 1 for w in words if w in name_words or w in about)


def shortlist(intent: str, limit: int = 8) -> list[dict[str, Any]]:
    """The catalogue entries that match the intent best, at most ``limit``; none when nothing matches."""
    words = _words(intent)
    cap = max(0, int(limit))
    if not words or not cap:
        return []
    scored = [(s, e["wire"], e) for e in _CATALOG.values() if (s := _score(e, words)) > 0]
    scored.sort(key=lambda row: (-row[0], row[1]))
    return [entry for _, _, entry in scored[:cap]]


def _schema(entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {"name": entry["wire"], "description": entry["description"], "parameters": entry["parameters"]},
    }


def schemas(intent: str, limit: int = 8) -> list[dict[str, Any]]:
    """OpenAI-shaped function tools for the shortlist: never the whole catalogue."""
    return [_schema(e) for e in shortlist(intent, limit)]


def all_schemas() -> list[dict[str, Any]]:
    """Every catalogue entry as a schema: only for sizing the prompt budget, never sent to a model."""
    return [_schema(e) for e in _CATALOG.values()]


def describe(intent: str, limit: int = 8) -> list[dict[str, Any]]:
    """The planner's view of the shortlist: name, summary and risk, the shape of ``tools.shortlist``."""
    return [
        {"name": e["wire"], "summary": e["description"], "risk": "safe", "enabled": True}
        for e in shortlist(intent, limit)
    ]


def settle(call_id: object, result: object) -> bool:
    """The desktop's answer to one call. Unknown or late ids are ignored."""
    fut = _PENDING.get(str(call_id or ""))
    if fut is None or fut.done():
        return False
    fut.set_result(result if isinstance(result, dict) else {"ok": False, "error": "the desktop sent no result"})
    return True


async def call(wire: str, args: object, timeout: float = CALL_TIMEOUT_SECONDS) -> dict:
    """Run one catalogue action on the desktop. Fails closed; the model gets the quarantined copy."""
    name = str(wire or "")
    if not known(name):
        return {"ok": False, "error": "Turned off in Tools", "disabled": True}
    if _sender is None:
        return {"ok": False, "error": "desktop not connected"}
    call_id = secrets.token_hex(8)
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    _PENDING[call_id] = fut
    try:
        reached = await _sender(
            {
                "type": "desktop.tool_call",
                "data": {"callId": call_id, "wire": name, "args": args if isinstance(args, dict) else {}},
            }
        )
        if not reached:
            return {"ok": False, "error": "desktop not connected"}
        result = await asyncio.wait_for(fut, timeout=max(0.01, float(timeout)))
    except TimeoutError:
        return {"ok": False, "error": f"{name} timed out after {float(timeout):.0f}s — the desktop did not answer"}
    except Exception as exc:  # noqa: BLE001 — a broken socket fails closed
        return {"ok": False, "error": f"desktop not connected ({type(exc).__name__})"}
    finally:
        _PENDING.pop(call_id, None)
    return quarantine.for_model(result)
