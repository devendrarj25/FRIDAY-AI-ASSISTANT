"""FRIDAY · an own Whisper folder (CTranslate2) as her ear, as the speech worker reads it.

The owner imports the folder on the Models page and picks it as the ear; the desktop names it with each request
(``own_ear``, a folder it has checked). It then reads every turn in place of the ears of the plan. A folder that
cannot be opened is remembered with its reason, and the ears of the plan hear instead: his words are never lost to it.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

PICK = "own-ear"
NEEDED = ("model.bin", "config.json", "tokenizer.json")

# Folder -> why it could not be opened. A test asks again; else it is not opened a second time for every turn.
_failed: dict[str, str] = {}


def folder_of(extras: dict | None) -> str:
    value = (extras or {}).get("own_ear")
    return value.strip() if isinstance(value, str) else ""


def request_options(req: dict) -> dict:
    """What a request says of it; nothing without a pick, so listening is as before."""
    folder = folder_of(req)
    return {"own_ear": folder, "own_ear_test": req.get("own_ear_test") is True} if folder else {}


def missing(folder: str) -> str:
    """The first file the folder lacks, or "". Without its own tokenizer the engine would try to download one."""
    return next((name for name in NEEDED if not (Path(folder) / name).is_file()), "")


def size_mb(folder: str) -> float:
    try:
        return (Path(folder) / "model.bin").stat().st_size / 1024 / 1024
    except OSError:
        return 0.0


def opened(folder: str, open_model: Any, *, again: bool = False) -> tuple[Any, str]:
    """``(model, "")`` or ``(None, reason)``. ``open_model(folder)`` loads it, or hands back the one already open."""
    if again:
        _failed.pop(folder, None)
    if folder in _failed:
        return None, _failed[folder]
    lacks = missing(folder)
    if lacks:
        _failed[folder] = f"the folder has no {lacks}"
        return None, _failed[folder]
    try:
        return open_model(folder), ""
    except Exception as exc:  # noqa: BLE001 — the ears of the plan hear this turn
        _failed[folder] = " ".join(str(exc).split())[-200:] or type(exc).__name__
        return None, _failed[folder]


def attach(result: Any, folder: str, reason: str) -> None:
    """Say in the reply whether his own ear heard the turn, and why not when it did not."""
    if not folder or not isinstance(result, dict):
        return
    name = Path(folder).name
    by = Path(str(result.get("model") or "")).name  # the engine names an own model by its whole path
    heard = not reason and by == name
    if heard:
        result["model"] = name
    note = "" if heard else reason or f"{by or result.get('engine') or 'another ear'} heard it"
    result["ownEar"] = {"heard": heard, "note": note}
