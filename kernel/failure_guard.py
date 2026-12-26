"""Failure classification and a JSON migration that keeps the previous file.

A schema change on the SQLite store is backed up in ``db.Storage``. This module
covers the same faults for a JSON sidecar: a full disk, a denied write, a
cut-off write, and a corrupt file. The clock is injected.
"""

from __future__ import annotations

import errno
import json
import os
import re
import shutil
import sqlite3
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

STARTUP_BUDGET_MS = 8_000
IDLE_CPU_PERCENT = 1.0
APPROVAL_TTL_MS = 120_000

_PROVIDER = re.compile(r"\b429\b|rate limit|provider outage|provider unavailable", re.I)
_DISK = re.compile(r"enospc|disk full|no space left", re.I)
_DENIED = re.compile(r"eacces|eperm|permission denied|access is denied", re.I)
_CLOCK = re.compile(r"clock jump|time jump|clock skew", re.I)
_CORRUPT = re.compile(r"corrupt|malformed json|unexpected token", re.I)
_INTERRUPT = re.compile(r"interrupted write|partial write", re.I)
_CRASH = re.compile(r"kernel crash|kernel restart|process crash", re.I)


def classify_failure(message: str, code: str = "") -> str:
    text = f"{code} {message}"
    if _PROVIDER.search(text):
        return "provider-outage"
    if _DISK.search(text):
        return "disk-full"
    if _DENIED.search(text):
        return "permission-denied"
    if _CLOCK.search(text):
        return "clock-jump"
    if _CORRUPT.search(text):
        return "corrupt-state"
    if _INTERRUPT.search(text):
        return "interrupted-write"
    if _CRASH.search(text):
        return "kernel-crash"
    return "other"


_RECOVERY = {
    "kernel-crash": {
        "action": "resume",
        "reason": "the checkpoint stays interrupted until the run continues",
    },
    "provider-outage": {
        "action": "retry",
        "reason": "transient provider failure — one bounded retry",
    },
    "disk-full": {
        "action": "stop",
        "reason": "the write did not land and the previous file stays",
    },
    "permission-denied": {
        "action": "stop",
        "reason": "the write did not land and the previous file stays",
    },
    "clock-jump": {
        "action": "expire",
        "reason": "a jumped clock does not extend a spoken yes",
    },
    "corrupt-state": {
        "action": "restore",
        "reason": "the backup written before the change is copied back",
    },
    "interrupted-write": {
        "action": "restore",
        "reason": "the backup written before the change is copied back",
    },
}


def recover_failure(kind: str, attempts: int = 0) -> dict[str, str]:
    if kind.startswith("provider") and attempts >= 2:
        return {"action": "fallback", "reason": "already retried — fall back instead of looping"}
    found = _RECOVERY.get(kind)
    if found:
        return dict(found)
    return {"action": "fallback", "reason": "use the existing safer path"}


def approval_fresh(asked_at: float, now: float, ttl_ms: float = APPROVAL_TTL_MS) -> bool:
    """Same bound as the desktop spoken-yes window. A backward clock expires it."""
    return asked_at > 0 and now >= asked_at and now - asked_at <= ttl_ms


def startup_within(start: float, ready: float, budget: float = STARTUP_BUDGET_MS) -> dict[str, Any]:
    elapsed = ready - start
    return {"ok": elapsed >= 0 and elapsed <= budget, "elapsed": elapsed}


def idle_within(samples: list[float], budget: float = IDLE_CPU_PERCENT) -> dict[str, Any]:
    peak = max(samples) if samples else 0
    return {"ok": bool(samples) and all(sample <= budget for sample in samples), "peak": peak}


def offline_flows(online: bool, has_local_model: bool) -> dict[str, bool]:
    return {
        "chat": True,
        "tasks": True,
        "memory": True,
        "localModel": has_local_model,
        "cloud": online,
    }


def _backup(path: Path) -> Path:
    return Path(str(path) + ".bak")


def migrate_json(
    path: Path,
    migrate: Callable[[Any], Any],
    now: float,
    fail: str | None = None,
) -> dict[str, Any]:
    """Write a backup, then publish. A failed publish leaves the previous body."""
    bak = _backup(path)
    raw = path.read_text(encoding="utf-8") if path.is_file() else None
    if raw is None:
        return {"ok": False, "restored": False, "reason": "missing", "backup": None}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        if not bak.is_file():
            return {"ok": False, "restored": False, "reason": "corrupt-state", "backup": None}
        saved = json.loads(bak.read_text(encoding="utf-8"))
        path.write_text(json.dumps(saved["body"]), encoding="utf-8")
        return {"ok": True, "restored": True, "reason": "corrupt-state", "backup": str(bak)}
    prev = parsed.get("version") if isinstance(parsed, dict) else None
    bak.write_text(json.dumps({"at": now, "body": parsed}), encoding="utf-8")
    if fail in {"disk-full", "permission-denied"}:
        return {"ok": False, "restored": False, "reason": fail, "backup": str(bak)}
    nxt = migrate(parsed)
    body = json.dumps(nxt)
    if fail == "interrupt":
        return {"ok": False, "restored": False, "reason": "interrupted-write", "backup": str(bak)}
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(body, encoding="utf-8")
    tmp.replace(path)
    return {"ok": True, "restored": False, "reason": None, "backup": str(bak), "from": prev}


# ---- a damaged SQLite file and its copies ---------------------------------------------------------------------------
# One policy for database/friday.sqlite3 (kernel/db.py) and memory/memory.sqlite3 (kernel/memory_store.py).

KEEP_COPIES = 7
COPY_SUFFIX = ".sqlite3"
_JOURNALS = ("-wal", "-shm")


def close_damaged(conn: sqlite3.Connection) -> None:
    """Close without folding the log into a damaged file or deleting it: the newest rows may be only in there."""
    try:
        conn.setconfig(sqlite3.SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, True)
    except sqlite3.Error:  # noqa: S110 - closing matters more
        pass
    conn.close()


def set_database_aside(path: Path, stamp: str) -> Path | None:
    """Rename a damaged database and its journal files to ``<name>.corrupt-<stamp>``; the bytes are kept.

    The journals go first. A ``-wal`` that stays behind would be played into the copy put in its place and damage that
    too, so when one of the three cannot be moved (Windows: in use) all go back and the answer is None."""
    aside = Path(f"{path}.corrupt-{stamp}")
    count = 1
    while aside.exists():
        count += 1
        aside = Path(f"{path}.corrupt-{stamp}-{count}")
    moved: list[tuple[Path, Path]] = []
    try:
        for suffix in (*_JOURNALS, ""):
            live, away = Path(f"{path}{suffix}"), Path(f"{aside}{suffix}")
            if live.exists():
                live.replace(away)
                moved.append((live, away))
    except OSError:
        for live, away in reversed(moved):
            try:
                away.replace(live)
            except OSError:  # noqa: S112 - it keeps its set-aside name beside the database, nothing is lost
                continue
        return None
    return aside


def database_is_sound(path: Path) -> bool:
    """A full ``quick_check`` of a file nobody has open. Reading leaves no journal file beside it."""
    try:
        conn = sqlite3.connect(path)
        try:
            rows = conn.execute("PRAGMA quick_check").fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return False
    return len(rows) == 1 and str(rows[0][0]).lower() == "ok"


def _copy_number(path: Path) -> int:
    """The running number a copy carries in its header (``PRAGMA user_version``), 0 for one from before the numbers."""
    try:
        with path.open("rb") as handle:
            head = handle.read(64)
    except OSError:
        return 0
    number = int.from_bytes(head[60:64], "big") if head.startswith(b"SQLite format 3\0") and len(head) == 64 else 0
    return number if number < 1_000_000 else 0


def database_copies(folder: Path, prefix: str) -> list[Path]:
    """The daily copies ``<prefix><YYYY-MM-DD>.sqlite3``, oldest first.

    By their running number, then by day: a clock that was wrong for a while (an empty battery on the board) must not
    make an old copy the newest one, or a new copy the one to throw away."""
    try:
        return sorted(folder.glob(f"{prefix}*{COPY_SUFFIX}"), key=lambda copy: (_copy_number(copy), copy.name))
    except OSError:
        return []


def copy_database(source: sqlite3.Connection, target: Path, number: int = 0) -> bool:
    """A checked copy through SQLite's online backup: written beside, read back, then renamed over ``target``.

    A cut, a full disk or a copy that does not read back leaves the copy that was there. Raises OSError or
    sqlite3.Error when it could not be written; False when it was written and is not sound."""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = Path(f"{target}.partial")
    partial.unlink(missing_ok=True)
    try:
        dest = sqlite3.connect(partial)
        try:
            source.backup(dest)
            dest.execute(f"PRAGMA user_version={int(number)}")
            # One whole file: a copy in WAL mode would grow journal files of its own whenever it is opened.
            dest.execute("PRAGMA journal_mode=DELETE").fetchone()
        finally:
            dest.close()
        if not database_is_sound(partial):
            return False
        with partial.open("rb+") as handle:
            os.fsync(handle.fileno())
        partial.replace(target)
        return True
    finally:
        partial.unlink(missing_ok=True)


def daily_database_copy(source: sqlite3.Connection, folder: Path, prefix: str, day: str) -> Path | None:
    """The copy of ``day`` (YYYY-MM-DD, written again when it is there); the newest seven stay."""
    target = folder / f"{prefix}{day}{COPY_SUFFIX}"
    number = max((_copy_number(copy) for copy in database_copies(folder, prefix)), default=0) + 1
    if not copy_database(source, target, number):
        return None
    copies = database_copies(folder, prefix)
    for stale in copies[: max(0, len(copies) - KEEP_COPIES)]:
        try:
            stale.unlink(missing_ok=True)
        except OSError:  # noqa: S112 - a copy in use goes on a later day
            continue
    return target


def database_was_lost(path: Path, copies: list[Path]) -> bool:
    """A file SQLite would take for a new, empty database although one was there: cut to nothing by a power failure
    while copies of it exist, or gone because the PC stopped between setting it aside and putting the copy back."""
    try:
        if path.exists():
            return path.stat().st_size == 0 and any(copy.is_file() for copy in copies)
        return any(path.parent.glob(f"{path.name}.corrupt-*"))
    except OSError:
        return False


_HELD_WAITS = (0.1, 0.3, 0.6, 1.0)


def _copy_held(copy: Path, fresh: Path) -> None:
    """``copyfile`` that waits out a virus scan holding the copy for a moment."""
    for wait in (*_HELD_WAITS, None):
        try:
            shutil.copyfile(copy, fresh)
            return
        except PermissionError:
            if wait is None:
                raise
            time.sleep(wait)


def restore_database(path: Path, copies: list[Path]) -> Path | None:
    """Put the first sound copy of ``copies`` (best first) at ``path``, or None. A copy is checked before it lands.

    Raises OSError when the disk is full: the copies are fine then, so the caller must not start a new, empty database
    that would stand in their place for good. The next start finds the file still gone and tries again."""
    fresh = Path(f"{path}.partial")
    for copy in copies:
        if not copy.is_file():
            continue
        try:
            _copy_held(copy, fresh)
            if database_is_sound(fresh):
                fresh.replace(path)
                return copy
        except OSError as error:
            if error.errno in (errno.ENOSPC, errno.EDQUOT):
                raise
            continue  # it cannot be read: the next one, or a fresh start
        finally:
            for leftover in (fresh, *(Path(f"{fresh}{suffix}") for suffix in _JOURNALS)):
                try:
                    leftover.unlink(missing_ok=True)
                except OSError:  # noqa: S110 - thrown away by the next restore
                    pass
    return None


def restore_database_file(path: Path) -> bool:
    """Copy a sound ``<name>.bak`` over a corrupt database file. The backup is not a live connection."""
    try:
        return restore_database(path, [_backup(path)]) is not None
    except OSError:
        return False
