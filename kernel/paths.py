"""Where the kernel finds and keeps things: one root, one answer for every kernel module.

The desktop hands the kernel two facts: the FRIDAY folder (``FRIDAY_ROOT``, or ``FRIDAY_WORKSPACE_ROOT``) and the
profile (``FRIDAY_PROFILE``, "production" unless this is FRIDAY Test). ``place("models")`` and ``place("database")``
then name the same folders as ``dir()`` in ``electron/friday-paths.cjs``: weights and tools are one copy for every
profile, what the owner said, chose or made is kept in ``<root>/profiles/<profile>`` for any other profile, so FRIDAY
Test never opens the production database or memory.

``class_of`` answers whose a path is, from the one table (``PATHS`` in ``electron/friday-contract.cjs``) as written to
``config/project-structure.json``. It is read beside the kernel's own code, never from the copy in the data folder,
which can be older.
"""

from __future__ import annotations

import functools
import json
import os
import re
from collections.abc import Mapping
from pathlib import Path

PRODUCTION = "production"

# One copy for every profile. The first line is SHARED_NAMES of electron/friday-paths.cjs (core/__tests__/
# kernel-paths-parity.test.ts holds the two equal); the second holds folders the desktop joins below the root itself.
SHARED = frozenset(
    {"models", "voices", "runtime", "cache", "downloads", "assets", "docs", "installer", "app"}
    | {"engines", "training", "brain-data", "debug", "voice-eval"}
)

# The kinds of the table that are neither the owner's own things nor FRIDAY's program.
STORE_KINDS = frozenset({"settings", "data", "download", "install", "generated", "backup", "program"})
HERS_KINDS = frozenset({"source", "shipped"})


def _text(env: Mapping[str, str] | None, name: str) -> str:
    return str((os.environ if env is None else env).get(name) or "").strip().strip("\"'")


def known_root(env: Mapping[str, str] | None = None) -> Path | None:
    """The FRIDAY folder the desktop named, or None. For a record that only counts when there is a folder."""
    named = "FRIDAY_ROOT" in (os.environ if env is None else env)
    found = _text(env, "FRIDAY_ROOT" if named else "FRIDAY_WORKSPACE_ROOT")
    return Path(found) if found else None


def root(env: Mapping[str, str] | None = None) -> Path:
    """The FRIDAY folder, or ``~/.friday`` when a module is run by hand without one."""
    return known_root(env) or Path.home() / ".friday"


def profile(env: Mapping[str, str] | None = None) -> str:
    return _text(env, "FRIDAY_PROFILE") or PRODUCTION


def profile_root(base: Path | str | None = None, env: Mapping[str, str] | None = None) -> Path:
    """Where this profile keeps what belongs to one owner's use: the root, or ``<root>/profiles/<profile>``."""
    top = Path(base) if base else root(env)
    name = profile(env)
    return top if name == PRODUCTION else top / "profiles" / name


def place(name: str, *parts: str, base: Path | str | None = None, env: Mapping[str, str] | None = None) -> Path:
    """A top folder of the FRIDAY folder (and a path below it) for the running profile. Nothing is made."""
    top = (Path(base) if base else root(env)) if name in SHARED else profile_root(base, env)
    return top.joinpath(name, *parts)


def code_config(name: str) -> Path:
    """A shipped file of ``config/`` beside the kernel's own code (``resources/config`` in the installed app)."""
    return Path(__file__).resolve().parent.parent / "config" / name


def settings_databases() -> list[Path]:
    """Where a process that is not the kernel (a speech or training worker) finds the owner's stored settings."""
    found = [place("database", "friday.sqlite3")] if known_root() else []
    data = _text(None, "FRIDAY_DATA_DIR")
    return [*found, Path(data) / "friday.sqlite3"] if data else found


# ---- whose a path is ------------------------------------------------------------------------------------------------

# A copy, a half-written or a set-aside file takes the class of the file it belongs to.
_COPY_SUFFIX = re.compile(r"(?:\.\d+){0,2}\.(?:bak|partial|part|tmp|stale|swap|corrupt-[^/]*)$", re.I)
_Row = tuple[str, str]  # (path in lower case, kind)


@functools.lru_cache(maxsize=1)
def _table() -> tuple[dict[str, _Row], list[_Row]]:
    """(rows by path, name prefixes with the longest first). Empty when the file cannot be read: all is then his."""
    try:
        rows = json.loads(code_config("project-structure.json").read_text(encoding="utf-8"))["paths"]
        pairs = [(str(row["path"]).lower(), str(row["kind"])) for row in rows]
    except (OSError, ValueError, KeyError, TypeError):
        return {}, []
    starts = [(path[:-1], kind) for path, kind in pairs if path.endswith("*")]
    return {pair[0]: pair for pair in pairs if not pair[0].endswith("*")}, sorted(starts, key=lambda s: -len(s[0]))


def _find(name: str) -> _Row | None:
    exact, starts = _table()
    at = name.rstrip("/")
    best = exact.get(at) or exact.get(f"{at}/")
    while best is None and "/" in at:
        at = at.rpartition("/")[0]
        best = exact.get(f"{at}/")
    for start in starts:
        if name.startswith(start[0]) and (best is None or len(start[0]) > len(best[0])):
            return (f"{start[0]}*", start[1])
    return best


def class_of(rel: str) -> str:
    """The kind of a path below the FRIDAY folder (``data``, ``custom``, ``source`` ...), or ``unknown`` = his.

    The same answer as ``classOf`` of the table: the longest path wins; slash and letter case do not matter."""
    name = re.sub(r"/{2,}", "/", re.sub(r"^(?:\.?/)+", "", str(rel).replace("\\", "/"))).lower()
    if not name:
        return "unknown"
    row = _find(name)
    if _COPY_SUFFIX.search(name) and (row is None or row[0].endswith("/")):
        # ``config/kernel.yaml.bak`` is what ``config/kernel.yaml`` is; only a listed file says more than the folder.
        of = _find(_COPY_SUFFIX.sub("", name))
        if of is not None and not of[0].endswith("/"):
            row = of
    return row[1] if row else "unknown"


def is_friday_folder(folder: Path) -> bool:
    """A folder FRIDAY keeps her stores in (the live one, or an old copy left after a change of folder)."""
    return (folder / "database").is_dir() and (folder / "memory").is_dir()


def is_source_folder(folder: Path) -> bool:
    """The folder also holds FRIDAY's own source (the CMD commands run there)."""
    return (folder / "package.json").is_file() and (folder / "electron" / "main.cjs").is_file()


def is_own(rel: str, *, source: bool) -> bool:
    """True for a path inside a FRIDAY folder that is not the owner's work: a store, a download, a tool, a log, and in
    a source folder FRIDAY's program too. His projects, his items and every name nobody listed are his."""
    kind = class_of(rel)
    return kind in STORE_KINDS or (source and kind in HERS_KINDS)
