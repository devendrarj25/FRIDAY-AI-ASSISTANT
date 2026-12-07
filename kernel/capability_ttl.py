"""Idle times for what the kernel loads on demand (modules, the tuned embedder), from one shared table.

config/capability-ttl.json is the table the desktop capability host reads for every kind of capability; the kernel reads
the same file so one edit moves both sides. Two shapes are understood, both optional, and a missing, unreadable or
malformed file leaves the built-in defaults:

    {"kernel": {"moduleIdleSec": 120, "embedderIdleSec": 120}}
    {"kinds": {"module": {"idleSec": 120}, "embedder": {"idleMs": 120000}}}

``FRIDAY_CAPABILITY_TTL_SCALE`` (a number from 0 up to 8) multiplies every idle time: the desktop sets it from the PC
tier (a small PC releases sooner, a large one later) and under memory pressure (0 releases at the next sweep).
"""

from __future__ import annotations

import json
import os
from pathlib import Path

_PATH = Path(__file__).resolve().parents[1] / "config" / "capability-ttl.json"
_MAX_SCALE = 8.0


def _table() -> dict:
    try:
        data = json.loads(_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if value >= 0 else None


def scale() -> float:
    """The tier and pressure multiplier for idle times (1 when the variable is unset or not a number)."""
    raw = os.environ.get("FRIDAY_CAPABILITY_TTL_SCALE", "").strip()
    try:
        value = float(raw)
    except ValueError:
        return 1.0
    return min(_MAX_SCALE, value) if value >= 0 else 1.0


def idle_seconds(kind: str, default: float) -> float:
    """Idle time in seconds after which a capability of this kind is released (0 releases at the next sweep)."""
    data = _table()
    kernel = data.get("kernel")
    found = _number(kernel.get(f"{kind}IdleSec")) if isinstance(kernel, dict) else None
    if found is None:
        kinds = data.get("kinds")
        row = kinds.get(kind) if isinstance(kinds, dict) else None
        if isinstance(row, dict):
            found = _number(row.get("idleSec"))
            if found is None:
                ms = _number(row.get("idleMs"))
                found = None if ms is None else ms / 1000.0
    return (default if found is None else found) * scale()
