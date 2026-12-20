"""What the desktop decided about the graphics card, as the kernel reads it before each model load.

The desktop (electron/gpu-manager.cjs) owns the decision. It exports it two ways:

* environment, fixed at kernel start: ``FRIDAY_GPU_COMPUTE`` (auto | gpu | cpu, the owner's Compute choice),
  ``FRIDAY_MAX_VRAM_GB`` (a ceiling on what the kernel may put on the card),
  ``FRIDAY_GPU_FALLBACK`` (a reason code while the desktop keeps models off the card, empty otherwise);
* a state file, rewritten whenever the desktop re-reads the card: ``FRIDAY_GPU_STATE`` names it. It carries the free
  video memory and the current fallback code, so a game that fills the card after the kernel started is seen at the next
  load without restarting anything.

Nothing here talks to the driver: the desktop reads ``nvidia-smi`` once for everyone. A missing or damaged file means
"no news", never a reason to stop using a card the environment allows.
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

# A state file older than this is stale: the desktop rewrites it every few seconds while it runs.
STALE_SECONDS = 120.0
RESERVE_FLOOR_MB = 1024
RESERVE_FRACTION = 0.15
# Codes that describe the card without taking it away. "vram-unread" was a fallback in earlier versions
# (a single failed nvidia-smi read right after an Optimus card woke turned chat and speech onto the CPU);
# an old state file or environment that still carries it must not keep that trap.
# The engines place models on the card themselves when memory is unknown.
NON_BLOCKING = frozenset({"", "none", "vram-unread", "vram-low", "window-on-integrated"})


def _env(env: Mapping[str, str] | None) -> Mapping[str, str]:
    return os.environ if env is None else env


def compute_mode(env: Mapping[str, str] | None = None) -> str:
    """``auto``, ``gpu`` or ``cpu``: the owner's Compute choice (unknown words are ``auto``)."""
    raw = str(_env(env).get("FRIDAY_GPU_COMPUTE", "")).strip().lower()
    return raw if raw in {"gpu", "cpu"} else "auto"


def read_state(env: Mapping[str, str] | None = None, now: float | None = None) -> dict[str, Any]:
    """The desktop's state file as a dict, or ``{}`` when it is missing, damaged or stale."""
    name = str(_env(env).get("FRIDAY_GPU_STATE", "")).strip()
    if not name:
        return {}
    try:
        path = Path(name)
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {}
        import time

        written = float(data.get("at", 0)) / 1000.0
        if written and (time.time() if now is None else now) - written > STALE_SECONDS:
            return {}
        return data
    except (OSError, ValueError):
        return {}


def max_vram_gb(env: Mapping[str, str] | None = None) -> float:
    """The ceiling from ``FRIDAY_MAX_VRAM_GB`` (0 means none)."""
    try:
        value = float(str(_env(env).get("FRIDAY_MAX_VRAM_GB", "")).strip() or 0)
    except ValueError:
        return 0.0
    return value if value > 0 else 0.0


def fallback_reason(env: Mapping[str, str] | None = None, now: float | None = None) -> str:
    """Why models stay off the card right now, or ``""`` when nothing holds them back."""
    if compute_mode(env) == "cpu":
        return "owner-cpu"
    state = read_state(env, now)
    if state:
        code = str(state.get("fallback", "") or "")
        return "" if code in NON_BLOCKING else code
    code = str(_env(env).get("FRIDAY_GPU_FALLBACK", "") or "")
    return "" if code in NON_BLOCKING else code


def gpu_allowed(env: Mapping[str, str] | None = None, now: float | None = None) -> bool:
    """Whether a worker may ask for the card: the owner did not choose CPU and the desktop holds nothing back."""
    mode = compute_mode(env)
    if mode == "cpu":
        return False
    if mode == "gpu":
        return True
    return fallback_reason(env, now) == ""


def vram_budget_mb(env: Mapping[str, str] | None = None, now: float | None = None) -> float | None:
    """Video memory a load may use: free memory minus max(1 GB, 15% of the card), under the ceiling.

    ``None`` when the desktop has not measured the card (the caller keeps its own plan)."""
    state = read_state(env, now)
    free, total = state.get("vramFreeMb"), state.get("vramTotalMb")
    budget: float | None = None
    if isinstance(free, int | float) and isinstance(total, int | float) and total > 0:
        reserve = max(RESERVE_FLOOR_MB, RESERVE_FRACTION * float(total))
        budget = max(0.0, float(free) - reserve)
    cap = max_vram_gb(env)
    if cap > 0:
        budget = cap * 1024 if budget is None else min(budget, cap * 1024)
    return budget
