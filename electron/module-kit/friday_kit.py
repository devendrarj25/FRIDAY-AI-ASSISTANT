"""What a Python module imports from FRIDAY: `from friday_kit import walk, read_text`.

`walk` is the one way a module goes through a folder. It never stops on a broken link, a folder it may not open or a
file that disappears; it skips what no report wants (version control, installed packages, caches); and it counts. FRIDAY
adds the count to the answer (`scanned`, `skipped`, `truncated`), so a report of a huge folder says when it is not
complete.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Iterator
from pathlib import Path

SKIP_DIRS = frozenset({".git", "node_modules", "__pycache__", ".venv", "dist", ".friday"})
DEFAULT_LIMIT = 200_000

_walks: list[dict] = []


def walk(
    folder: str | Path,
    files_only: bool = True,
    limit: int = DEFAULT_LIMIT,
    skip: frozenset[str] | set[str] = SKIP_DIRS,
    links: bool = False,
) -> Iterator[Path]:
    """Every file below `folder` (and every folder, with files_only=False), in the same order each time.

    A link is followed to a file, never into another folder. `links=True` also gives links that lead nowhere.
    """
    seen = {"scanned": 0, "skipped": 0, "truncated": False}
    _walks.append(seen)
    root = Path(folder)
    if root.is_file():
        seen["scanned"] = 1
        yield root
        return

    def unreadable(_error: OSError) -> None:
        seen["skipped"] += 1

    for base, dirs, files in os.walk(root, onerror=unreadable):
        dirs[:] = sorted(name for name in dirs if name not in skip)
        names = sorted(files) if files_only else [*dirs, *sorted(files)]
        for name in names:
            path = Path(base) / name
            try:
                usable = links or path.exists()
            except OSError:
                usable = False
            if not usable:
                seen["skipped"] += 1
                continue
            if seen["scanned"] >= limit:
                seen["truncated"] = True
                return
            seen["scanned"] += 1
            yield path


def iter_paths(
    root: str | Path, files_only: bool = False, limit: int = DEFAULT_LIMIT, links: bool = False
) -> Iterator[Path]:
    """`walk` with folders included unless files_only is set."""
    return walk(root, files_only=files_only, limit=limit, links=links)


def truncated() -> bool:
    """Whether a walk of this run stopped before the end. A module that writes a full list asks this first."""
    return any(row["truncated"] for row in _walks)


def take_report() -> dict | None:
    """The counts of every walk since the last call, or None when no folder was read."""
    if not _walks:
        return None
    total = {
        "scanned": sum(row["scanned"] for row in _walks),
        "skipped": sum(row["skipped"] for row in _walks),
        "truncated": truncated(),
    }
    _walks.clear()
    return total


def read_text(path: str | Path, limit: int = 2_000_000) -> str:
    """The text of a file: UTF-8 (with or without its mark), UTF-16 with a mark, else as much as can be read."""
    with open(path, "rb") as file:
        raw = file.read(limit)
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    return raw.decode("utf-8-sig", errors="replace")


def file_bytes(path: str | Path, limit: int = -1) -> bytes | None:
    """The bytes of a file, or None when it cannot be read (locked by a program, no permission, gone)."""
    try:
        with open(path, "rb") as file:
            return file.read(limit)
    except OSError:
        return None


def sha256_of(path: str | Path) -> str | None:
    """The SHA-256 of a file read in pieces, so a large video never fills the memory. None when it cannot be read."""
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as file:
            while piece := file.read(1024 * 1024):
                digest.update(piece)
    except OSError:
        return None
    return digest.hexdigest()
