"""Unpack one pinned data archive (``.tar.bz2``) safely, with the Python standard library only.

Setup fetches ``espeak-ng-data.tar.bz2`` (the phonemiser data of the Kokoro voice) through the one downloader, which has
already checked its SHA-256 and size. Node has no bzip2 reader, so this helper unpacks it. It never trusts the archive:

* only the one top folder named by ``--folder`` may appear; an absolute path, a drive letter, a backslash, a ``..`` part
  or an empty part refuses the whole archive;
* a link (symbolic or hard), a device or a pipe refuses the whole archive; only plain files and folders are written;
* the member count (``--max-members``) and the real unpacked bytes (``--max-bytes``, counted while writing, never the
  header's claim) are capped, so a decompression bomb stops at the cap;
* everything is written into a fresh temporary folder next to the destination and moved with one rename, so a refused or
  broken archive leaves nothing behind and an older copy is replaced only by a whole new one;
* the temporary folders of a run that was killed (``.<folder>.unpack-*``) are swept first; an older copy moved aside by
  a killed run (``.<folder>.old-*``) is kept until a new whole copy is in place, then swept;
* an older copy that the running app holds open (Windows refuses to move it) is reported as ``cause: locked`` with
  "close the app and retry", never as a corrupt archive.

    python -I unpack-data-archive.py <archive> <destination parent> --folder espeak-ng-data

Prints one JSON line, ``{"ok": true, "files": N, "bytes": N}`` or ``{"ok": false, "error": "...", "cause": ...}`` with
cause ``refused``, ``corrupt`` or ``locked``; the exit code is 0 or 1. No network, no code from the archive is run.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

MAX_MEMBERS = 2_000
MAX_BYTES = 64 * 1024 * 1024
CHUNK = 1024 * 1024


class Refused(Exception):
    """The archive is not safe to unpack, or is not the one expected."""


class Locked(Exception):
    """The destination folder is held open by a running program and cannot be moved or replaced."""


def _sweep(parent: Path, prefix: str) -> None:
    """Remove the leftover folders ``parent/<prefix>*`` of an earlier run; a folder that cannot go stays."""
    try:
        leftovers = [path for path in parent.iterdir() if path.name.startswith(prefix) and path.is_dir()]
    except OSError:
        return
    for path in leftovers:
        shutil.rmtree(path, ignore_errors=True)


# Device names Windows reserves in every folder, with or without an extension, in any case (the superscript digits too).
_RESERVED_DEVICES = frozenset(
    {"con", "prn", "aux", "nul", "conin$", "conout$"}
    | {f"{base}{digit}" for base in ("com", "lpt") for digit in "123456789\u00b9\u00b2\u00b3"}
)


def _windows_unsafe(part: str) -> bool:
    """A name Windows cannot keep as written: a reserved device name, or one ending in a dot or a space."""
    if part.endswith((".", " ")):
        return True
    return part.split(".", 1)[0].rstrip(" ").casefold() in _RESERVED_DEVICES


def safe_parts(name: str, folder: str) -> tuple[str, ...]:
    """The path parts of a member name, or Refused. The first part must be the expected top folder."""
    if not name or "\\" in name or "\x00" in name or "//" in name or name.startswith("/"):
        raise Refused(f"unsafe name in archive: {name!r}")
    if len(name) > 1 and name[1] == ":":
        raise Refused(f"unsafe name in archive: {name!r}")
    parts = PurePosixPath(name).parts
    if not parts or any(part in ("", ".", "..") for part in parts) or ":" in "".join(parts):
        raise Refused(f"unsafe name in archive: {name!r}")
    if any(_windows_unsafe(part) for part in parts):
        raise Refused(f"name Windows cannot keep in archive: {name!r}")
    if parts[0] != folder:
        raise Refused(f"{name!r} is outside the {folder} folder")
    return parts


def unpack(
    archive: Path, parent: Path, folder: str, max_members: int = MAX_MEMBERS, max_bytes: int = MAX_BYTES
) -> dict:
    """Unpack ``archive`` into ``parent/folder``; return ``{"ok": ..., ...}``. Never raises for a bad archive."""
    if not folder or folder in (".", "..") or "/" in folder or "\\" in folder:
        return {"ok": False, "error": f"bad folder name {folder!r}"}
    parent.mkdir(parents=True, exist_ok=True)
    _sweep(parent, f".{folder}.unpack-")
    work = Path(tempfile.mkdtemp(prefix=f".{folder}.unpack-", dir=parent))
    try:
        with tarfile.open(archive, "r:bz2") as tar:
            members = tar.getmembers()
            if len(members) > max_members:
                raise Refused(f"archive has {len(members)} entries (limit {max_members})")
            declared = 0
            for item in members:
                safe_parts(item.name, folder)
                if item.issym() or item.islnk() or not (item.isfile() or item.isdir()):
                    raise Refused(f"{item.name!r} is not a plain file or folder")
                declared += max(0, item.size) if item.isfile() else 0
            if declared > max_bytes:
                raise Refused(f"archive unpacks to {declared} bytes (limit {max_bytes})")
            files = written = 0
            for item in members:
                target = work.joinpath(*safe_parts(item.name, folder))
                if item.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                source = tar.extractfile(item)
                if source is None:
                    raise Refused(f"{item.name!r} cannot be read")
                with source, target.open("wb") as out:
                    while chunk := source.read(CHUNK):
                        written += len(chunk)
                        if written > max_bytes:
                            raise Refused(f"archive unpacks to more than {max_bytes} bytes")
                        out.write(chunk)
                files += 1
        made = work / folder
        if not made.is_dir() or files == 0:
            raise Refused(f"the archive holds no {folder} folder with files")
        final = parent / folder
        old = parent / f".{folder}.old-{os.getpid()}"
        try:
            if final.exists() or final.is_symlink():
                if final.is_symlink() or final.is_file():
                    final.unlink()
                else:
                    final.rename(old)
        except PermissionError as exc:
            raise Locked(str(final)) from exc
        try:
            os.replace(made, final)
        except OSError as exc:
            if old.exists():
                old.rename(final)  # the older whole copy stays when the new one cannot be put in place
            if isinstance(exc, PermissionError):
                raise Locked(str(final)) from exc
            raise
        _sweep(parent, f".{folder}.old-")
        return {"ok": True, "files": files, "bytes": written}
    except Locked as exc:
        return {"ok": False, "error": f"{exc} is in use: close the app and retry", "cause": "locked"}
    except Refused as exc:
        return {"ok": False, "error": str(exc), "cause": "refused"}
    except (tarfile.TarError, OSError, EOFError) as exc:
        return {"ok": False, "error": f"{archive.name} could not be unpacked: {exc}", "cause": "corrupt"}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    ask = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ask.add_argument("archive", type=Path)
    ask.add_argument("parent", type=Path)
    ask.add_argument("--folder", required=True)
    ask.add_argument("--max-members", type=int, default=MAX_MEMBERS)
    ask.add_argument("--max-bytes", type=int, default=MAX_BYTES)
    got = ask.parse_args(argv)
    result = unpack(got.archive, got.parent, got.folder, got.max_members, got.max_bytes)
    sys.stdout.write(json.dumps(result) + "\n")
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
