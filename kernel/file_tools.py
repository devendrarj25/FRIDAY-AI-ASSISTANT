"""File and archive abilities for the tool registry.

Every function takes already-resolved, workspace-contained paths (the registry
resolves them) and returns a plain dict. Nothing here reaches the network or
runs a program. Archives are unpacked member by member so a hostile name
(`../x`, an absolute path, a drive letter), a link, a device node, or a bomb
(too many members, too many bytes) is refused before anything is written.
"""

from __future__ import annotations

import bz2
import codecs
import csv
import fnmatch
import gzip
import io
import json
import lzma
import os
import re
import shutil
import struct
import tarfile
import time
import zipfile
import zlib
from collections import Counter
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime, timedelta
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import IO
from urllib.parse import unquote
from xml.etree import ElementTree as ET

WINDOWS = os.name == "nt"
MAX_MEMBERS = 20_000
MAX_UNPACKED_BYTES = 2 * 1024**3
MAX_TEXT_BYTES = 2 * 1024**2
LIST_LIMIT = 2_000
FIND_LIMIT = 200
TRASH = ".friday-trash"
HIDDEN = {TRASH, ".friday-sandbox"}

# Folders and file names that hold credentials. A read tool never opens these,
# whatever root it was pointed at: the model sees tool output as data and a
# cloud model may be the one asking.
# `voice-enrollment` holds the owner's own recordings (the raw samples of their voice); a read tool never opens
# them either, and neither the voiceprint file nor the encrypted voice profile.
SENSITIVE_FOLDERS = {".ssh", ".gnupg", ".aws", ".azure", ".kube", "voice-enrollment"}
SENSITIVE_NAMES = (
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.pfx",
    "*.p12",
    "*.kdbx",
    "*.keystore",
    "*.token",
    "id_rsa*",
    "id_ed25519*",
    "id_ecdsa*",
    "id_dsa*",
    "*.ppk",
    ".netrc",
    "_netrc",
    ".npmrc",
    ".pypirc",
    ".pgpass",
    ".git-credentials",
    "credentials",
    "credentials.*",
    "secrets.*",
    "provider-keys*",
    "voiceprint.json",
    "profile.enc",
    # The owner's contacts, snippets and UPI name kept by the desk toolkits.
    "*.private.json",
    "*.private.json.*",
    # FRIDAY's own stores: the chats (private ones too), the money books, the autonomy dial. They have their own pages.
    "friday.*.v*.json*",
    "friday.sqlite3*",
    "memory.sqlite3*",
)


def is_sensitive(path: Path) -> bool:
    """True for a credential folder or file name; the content is never read.

    Windows drops the dots and spaces a name ends with and reads ``name:stream`` as the file ``name``, so a name is
    looked at both as written and as Windows opens it."""

    def spellings(part: str) -> set[str]:
        low = part.lower()
        return {low, re.sub(r"(?<=.):.*$", "", low), re.sub(r"(?<=.):.*$", "", low).rstrip(". ")}

    if any(SENSITIVE_FOLDERS & spellings(part) for part in path.parts):
        return True
    return any(fnmatch.fnmatch(name, pattern) for name in spellings(path.name) for pattern in SENSITIVE_NAMES)


def windows_path_problem(text: str, roots: Iterable[Path]) -> str | None:
    """Why a path as written may not even be looked at on Windows, or None.

    A folder on another computer is refused before the disk is asked: resolving ``\\\\host\\share`` already signs in to
    that computer with the owner's Windows account. ``notes.txt:part`` names a hidden stream, not a file."""
    if re.match(r"[\\/]{2}", text):
        asked = PureWindowsPath(text)
        granted = [PureWindowsPath(str(root)) for root in roots]
        if ".." in asked.parts or not any(asked == root or root in asked.parents for root in granted):
            return "that is a folder on another computer, outside the folders FRIDAY may use"
        return None
    if ":" in re.sub(r"^[A-Za-z]:", "", text):
        return "a file name cannot hold a colon"
    return None


ZIP_EXT = {".zip", ".jar", ".apk", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub", ".whl", ".nupkg"}
TAR_MODES = {
    ".tar": "",
    ".tar.gz": "gz",
    ".tgz": "gz",
    ".tar.bz2": "bz2",
    ".tbz2": "bz2",
    ".tar.xz": "xz",
    ".txz": "xz",
}
SINGLE = {".gz": gzip.open, ".bz2": bz2.open, ".xz": lzma.open}

# (magic bytes at offset 0, kind, mime)
MAGIC: list[tuple[bytes, str, str]] = [
    (b"\x89PNG\r\n\x1a\n", "png", "image/png"),
    (b"\xff\xd8\xff", "jpeg", "image/jpeg"),
    (b"GIF87a", "gif", "image/gif"),
    (b"GIF89a", "gif", "image/gif"),
    (b"{\\rtf", "rtf", "application/rtf"),
    (b"%PDF-", "pdf", "application/pdf"),
    (b"PK\x03\x04", "zip", "application/zip"),
    (b"PK\x05\x06", "zip", "application/zip"),
    (b"7z\xbc\xaf\x27\x1c", "7z", "application/x-7z-compressed"),
    (b"Rar!\x1a\x07", "rar", "application/vnd.rar"),
    (b"\x1f\x8b", "gzip", "application/gzip"),
    (b"BZh", "bzip2", "application/x-bzip2"),
    (b"\xfd7zXZ\x00", "xz", "application/x-xz"),
    (b"SQLite format 3\x00", "sqlite", "application/vnd.sqlite3"),
    (b"MZ", "windows-executable", "application/vnd.microsoft.portable-executable"),
    (b"\x7fELF", "elf-executable", "application/x-elf"),
    (b"OggS", "ogg", "audio/ogg"),
    (b"fLaC", "flac", "audio/flac"),
    (b"ID3", "mp3", "audio/mpeg"),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "ole-document", "application/x-ole-storage"),
]

OFFICE = {
    "word/document.xml": ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "xl/workbook.xml": ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "ppt/presentation.xml": ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
}


def decode_text(data: bytes, whole: bool = True) -> str:
    """The text of a file: UTF-8, or UTF-16 with its mark (Notepad, PowerShell), or the old Windows ANSI page.

    ``whole`` False means the bytes were cut at a limit, so half a character at the end is dropped, not shown."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data[: len(data) & ~1].decode("utf-16", errors="replace")
    if data[:3] == codecs.BOM_UTF8:
        data = data[3:]
    try:
        return codecs.getincrementaldecoder("utf-8")().decode(data, whole)
    except UnicodeDecodeError:
        # Real UTF-8 with one bad byte keeps its other letters; bytes with no UTF-8 letter at all are ANSI.
        if any(ord(ch) > 127 for ch in data.decode("utf-8", errors="ignore")):
            return data.decode("utf-8", errors="replace")
        return data.decode("cp1252", errors="replace")


def read_text(path: Path) -> dict:
    """The start of a text file, cut at the limit and saying so. A file that is not text is named, not garbled."""
    if not path.exists():
        return {"ok": False, "error": f"{path.name} does not exist"}
    with path.open("rb") as handle:
        data = handle.read(MAX_TEXT_BYTES + 1)
    if b"\x00" in data[:4096] and data[:2] not in (b"\xff\xfe", b"\xfe\xff"):
        kind = identify(path).get("kind") or "binary"
        return {"ok": False, "error": f"{path.name} is a {kind} file, not text", "kind": kind}
    cut = len(data) > MAX_TEXT_BYTES
    return {"ok": True, "content": decode_text(data[:MAX_TEXT_BYTES], not cut), "truncated": cut}


class ArchiveRefused(ValueError):
    """The archive would write outside the destination or is too large."""


# --------------------------------------------------------------- identify


# What an extension promises, to compare with what the bytes say.
EXT_KIND = {
    ".pdf": "pdf",
    ".png": "png",
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".gif": "gif",
    ".webp": "webp",
    ".zip": "zip",
    ".docx": "docx",
    ".xlsx": "xlsx",
    ".pptx": "pptx",
    ".jar": "jar",
    ".7z": "7z",
    ".rar": "rar",
    ".gz": "gzip",
    ".mp3": "mp3",
    ".wav": "wav",
    ".mp4": "mp4",
    ".sqlite": "sqlite",
    ".sqlite3": "sqlite",
    ".db": "sqlite",
    ".exe": "windows-executable",
    ".dll": "windows-executable",
    ".sys": "windows-executable",
    ".scr": "windows-executable",
    ".ocx": "windows-executable",
}
EXECUTABLE_EXT = {".exe", ".dll", ".sys", ".scr", ".ocx", ".cpl", ".drv", ".efi", ".mui", ".tsp", ".so", ".elf", ""}
ZIP_FAMILY = {"zip", "docx", "xlsx", "pptx", "jar"}
TEXT_BY_SUFFIX = {
    ".json": ("json", "application/json"),
    ".csv": ("csv", "text/csv"),
    ".md": ("markdown", "text/markdown"),
    ".html": ("html", "text/html"),
    ".htm": ("html", "text/html"),
    ".xml": ("xml", "application/xml"),
    ".yaml": ("yaml", "application/yaml"),
    ".yml": ("yaml", "application/yaml"),
    ".py": ("python", "text/x-python"),
    ".js": ("javascript", "text/javascript"),
    ".ts": ("typescript", "text/typescript"),
    ".ipynb": ("jupyter-notebook", "application/x-ipynb+json"),
    ".log": ("log", "text/plain"),
    ".pem": ("certificate-or-key", "application/x-pem-file"),
    ".crt": ("certificate-or-key", "application/x-pem-file"),
}
LOG_LINE = re.compile(r"^\[?\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}|\b(?:INFO|WARN(?:ING)?|ERROR|DEBUG|FATAL)\b")
PE_MACHINES = {0x14C: "x86", 0x8664: "x64", 0xAA64: "ARM64", 0x1C4: "ARM"}
PE_SUBSYSTEMS = {1: "native", 2: "Windows GUI", 3: "console", 9: "Windows CE", 10: "EFI application"}


def _pe_details(path: Path) -> dict | None:
    """Headers of a Windows executable, read and never run. None when it is not a PE file."""
    with path.open("rb") as handle:
        dos = handle.read(64)
        if len(dos) < 64 or dos[:2] != b"MZ":
            return None
        offset = struct.unpack_from("<I", dos, 0x3C)[0]
        if offset < 64 or offset > 1 << 20:
            return {"format": "MZ (no PE header)"}
        handle.seek(offset)
        coff = handle.read(24)
        if len(coff) < 24 or coff[:4] != b"PE\x00\x00":
            return {"format": "MZ (no PE header)"}
        machine, sections, stamp, _, _, optional_size, flags = struct.unpack_from("<HHIIIHH", coff, 4)
        optional = handle.read(min(optional_size, 240))
    magic = struct.unpack_from("<H", optional, 0)[0] if len(optional) >= 2 else 0
    subsystem = struct.unpack_from("<H", optional, 68)[0] if len(optional) >= 70 else None
    table = 96 if magic == 0x10B else 112
    signature_bytes = struct.unpack_from("<I", optional, table + 4 * 8 + 4)[0] if len(optional) >= table + 40 else 0
    return {
        "format": "PE32+" if magic == 0x20B else "PE32" if magic == 0x10B else "PE",
        "machine": PE_MACHINES.get(machine, f"0x{machine:x}"),
        "kind": "DLL" if flags & 0x2000 else "program",
        "subsystem": PE_SUBSYSTEMS.get(subsystem or 0, "unknown"),
        "sections": sections,
        "linkerTime": datetime.fromtimestamp(stamp, UTC).strftime("%Y-%m-%d") if stamp else None,
        "signatureBlock": signature_bytes > 0,
        "note": "headers only; a signature block is present or absent here, it is not verified",
    }


def _sqlite_details(head: bytes) -> dict:
    page = struct.unpack_from(">H", head, 16)[0] if len(head) >= 18 else 0
    pages = struct.unpack_from(">I", head, 28)[0] if len(head) >= 32 else 0
    encoding = struct.unpack_from(">I", head, 56)[0] if len(head) >= 60 else 0
    return {
        "pageSize": 65536 if page == 1 else page,
        "pages": pages,
        "encoding": {1: "UTF-8", 2: "UTF-16le", 3: "UTF-16be"}.get(encoding, "unknown"),
        "note": "header only; the database was not opened",
    }


def _jpeg_size(path: Path) -> tuple[int, int] | None:
    with path.open("rb") as handle:
        data = handle.read(262_144)
    position = 2
    while position + 9 < len(data):
        if data[position] != 0xFF:
            position += 1
            continue
        marker = data[position + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            position += 2
            continue
        length = struct.unpack_from(">H", data, position + 2)[0]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            height, width = struct.unpack_from(">HH", data, position + 5)
            return width, height
        position += 2 + max(length, 2)
    return None


def _wav_details(head: bytes) -> dict | None:
    position = 12
    fmt: tuple[int, int, int, int] | None = None
    while position + 8 <= len(head):
        chunk = head[position : position + 4]
        size = struct.unpack_from("<I", head, position + 4)[0]
        if chunk == b"fmt " and position + 24 <= len(head):
            _, channels, rate, byte_rate, _, bits = struct.unpack_from("<HHIIHH", head, position + 8)
            fmt = (channels, rate, byte_rate, bits)
        elif chunk == b"data" and fmt:
            return {
                "channels": fmt[0],
                "sampleRate": fmt[1],
                "bitsPerSample": fmt[3],
                "seconds": round(size / fmt[2], 2) if fmt[2] else None,
            }
        position += 8 + size + (size & 1)
    return {"channels": fmt[0], "sampleRate": fmt[1], "bitsPerSample": fmt[3]} if fmt else None


def _media_details(kind: str, path: Path, head: bytes) -> dict | None:
    if kind == "png" and len(head) >= 24:
        width, height = struct.unpack_from(">II", head, 16)
        return {"width": width, "height": height}
    if kind == "gif" and len(head) >= 10:
        width, height = struct.unpack_from("<HH", head, 6)
        return {"width": width, "height": height}
    if kind == "jpeg":
        size = _jpeg_size(path)
        return {"width": size[0], "height": size[1]} if size else None
    if kind == "wav":
        return _wav_details(head)
    if kind == "mp4":
        return {"brand": head[8:12].decode("ascii", errors="replace")}
    if kind == "mp3" and len(head) >= 6:
        return {"id3Version": f"2.{head[3]}.{head[4]}"}
    return None


def _notebook_details(path: Path) -> dict | None:
    try:
        if path.stat().st_size > MAX_TEXT_BYTES:
            return None
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or "nbformat" not in data or not isinstance(data.get("cells"), list):
        return None
    cells = Counter(str(cell.get("cell_type", "?")) for cell in data["cells"] if isinstance(cell, dict))
    spec = (data.get("metadata") or {}).get("kernelspec") or {}
    return {"nbformat": data.get("nbformat"), "cells": dict(cells), "language": spec.get("language")}


def _pem_kind(head: bytes) -> tuple[str, str, str | None] | None:
    text = head.decode("ascii", errors="ignore").lstrip()
    if text.startswith("-----BEGIN CERTIFICATE-----"):
        return "certificate", "application/x-x509-ca-cert", None
    if text.startswith("-----BEGIN") and "PRIVATE KEY" in text[:60]:
        return "private-key", "application/x-pem-file", "this file holds a private key; FRIDAY does not open it"
    if text.startswith("-----BEGIN"):
        return "pem", "application/x-pem-file", None
    return None


def _looks_like_log(head: bytes) -> bool:
    lines = [line for line in head.decode("utf-8", errors="ignore").splitlines() if line.strip()][:50]
    return len(lines) >= 3 and sum(1 for line in lines if LOG_LINE.search(line)) / len(lines) >= 0.4


def identify(path: Path) -> dict:
    """What a file is: from its first bytes, then its name, then its content, with the basis.

    ``basis`` says which of the three decided and ``confidence`` how far to trust it. The file is
    read, never run, opened as a database or unpacked. Old callers keep using kind, mime, text, bytes.
    """
    if not path.exists():
        return {"ok": False, "error": f"{path.name} does not exist"}
    if path.is_dir():
        return {
            "ok": True,
            "kind": "folder",
            "mime": "inode/directory",
            "text": False,
            "basis": "filesystem",
            "confidence": 1.0,
        }
    with path.open("rb") as handle:
        head = handle.read(4096)
    size = path.stat().st_size
    suffix = path.suffix.lower()
    kind, mime, basis, confidence = "", "", "", 0.0
    warnings: list[str] = []
    for magic, name, content_type in MAGIC:
        if head.startswith(magic):
            kind, mime, basis, confidence = name, content_type, "magic", 0.95
            break
    if not kind and head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        kind, mime, basis, confidence = "wav", "audio/wav", "magic", 0.95
    if not kind and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        kind, mime, basis, confidence = "webp", "image/webp", "magic", 0.95
    if not kind and head[4:8] == b"ftyp":
        kind, mime, basis, confidence = "mp4", "video/mp4", "magic", 0.9
    if not kind and len(head) > 262 and head[257:262] == b"ustar":
        kind, mime, basis, confidence = "tar", "application/x-tar", "magic", 0.95
    if not kind:
        pem = _pem_kind(head)
        if pem:
            kind, mime, basis, confidence = pem[0], pem[1], "content", 0.9
            if pem[2]:
                warnings.append(pem[2])
    if kind == "zip":
        kind, mime = _zip_flavour(path, kind, mime)
    result: dict = {"ok": True, "text": False, "bytes": size}
    if kind:
        result.update(kind=kind, mime=mime)
    else:
        text_kind = _text_kind(head, suffix)
        if text_kind:
            kind, mime = text_kind
            basis = "extension" if suffix in TEXT_BY_SUFFIX else "content"
            confidence = 0.7 if basis == "extension" else (0.6 if kind != "text" else 0.5)
            if kind in ("text", "json", "xml") and _looks_like_log(head):
                kind, mime, basis, confidence = "log", "text/plain", "content", 0.6
            result.update(kind=kind, mime=mime, text=True)
        else:
            kind, mime, basis, confidence = "binary", "application/octet-stream", "content", 0.3
            result.update(kind=kind, mime=mime)

    details: dict | None = None
    if kind == "windows-executable":
        details = _pe_details(path)
    elif kind == "sqlite":
        details = _sqlite_details(head)
    elif kind == "jupyter-notebook":
        details = _notebook_details(path)
        if details is None:
            result.update(kind="json", mime="application/json")
    else:
        details = _media_details(kind, path, head)
    if details:
        result["details"] = details

    expected = EXT_KIND.get(suffix)
    if kind in ("windows-executable", "elf-executable") and suffix not in EXECUTABLE_EXT:
        warnings.append(f"the content is a program but the name says {suffix or 'no extension'}: it may be disguised")
    elif expected and result["kind"] != expected and not ({expected, result["kind"]} <= ZIP_FAMILY):
        warnings.append(f"the extension says {suffix} but the content looks like {result['kind']}")
    from code_map import load_registry  # a lazy import: code_map reads files through this module

    language = load_registry().for_path(path)
    if language and result.get("text"):
        result["language"] = language.name
        result["languageId"] = language.id
        if result["kind"] in ("text", "markdown", "yaml", "json", "xml", "html", "log"):
            pass  # the structural kind stays; the language says how a map reads it
    result.update(basis=basis, confidence=confidence)
    if warnings:
        result["warnings"] = warnings
    return result


def archive_mimetype(path: Path) -> str:
    """The `mimetype` entry of an OpenDocument or EPUB package (a short ASCII line)."""
    with zipfile.ZipFile(path) as archive:
        return archive.read("mimetype")[:100].decode("ascii", "ignore").strip()


def _zip_flavour(path: Path, kind: str, mime: str) -> tuple[str, str]:
    try:
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
    except (zipfile.BadZipFile, OSError):
        return kind, mime
    if "mimetype" in names:
        try:
            declared = archive_mimetype(path)
        except (zipfile.BadZipFile, OSError, KeyError):
            declared = ""
        if declared == "application/vnd.oasis.opendocument.text":
            return "odt", declared
        if declared == "application/epub+zip":
            return "epub", declared
    for marker, flavour in OFFICE.items():
        if marker in names:
            return flavour
    if "META-INF/MANIFEST.MF" in names:
        return "jar", "application/java-archive"
    return kind, mime


def _text_kind(head: bytes, suffix: str) -> tuple[str, str] | None:
    if head[:2] in (b"\xff\xfe", b"\xfe\xff"):
        # Notepad's "Unicode" and Windows PowerShell's `>` write UTF-16: full of zero bytes, and still text.
        head = head[: len(head) & ~1].decode("utf-16", errors="ignore").encode("utf-8")
    if b"\x00" in head:
        return None
    try:
        # Not final: the sample may end inside a character (a Hindi letter is three bytes), which is still text.
        sample = codecs.getincrementaldecoder("utf-8")().decode(head)
    except UnicodeDecodeError:
        try:
            sample = head.decode("cp1252")
        except UnicodeDecodeError:
            return None
    stripped = sample.lstrip()
    if suffix in TEXT_BY_SUFFIX:
        return TEXT_BY_SUFFIX[suffix]
    if stripped.startswith("<?xml"):
        return "xml", "application/xml"
    if stripped[:15].lower().startswith(("<!doctype html", "<html")):
        return "html", "text/html"
    if stripped[:1] in "{[":
        return "json", "application/json"
    return "text", "text/plain"


# ------------------------------------------------------------------ list / info / find


def is_link(item: Path) -> bool:
    """A symbolic link or a Windows junction: what is behind it may lie outside the folder that was allowed."""
    return item.is_symlink() or item.is_junction()


def tree(folder: Path) -> Iterator[Path]:
    """Everything below a folder, without following a link or a junction (``rglob`` walks into junctions)."""
    for at, folders, files in os.walk(folder, followlinks=False):
        base = Path(at)
        folders[:] = [name for name in folders if not is_link(base / name)]
        yield from (base / name for name in folders)
        yield from (item for item in (base / name for name in files) if not is_link(item))


def info(path: Path) -> dict:
    if not path.exists():
        return {"ok": False, "error": f"{path.name} does not exist"}
    stat = path.stat()
    out = {
        "ok": True,
        "name": path.name,
        "isDir": path.is_dir(),
        "bytes": stat.st_size if path.is_file() else _tree_bytes(path),
        "modified": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(stat.st_mtime)),
    }
    if path.is_file():
        out["kind"] = identify(path).get("kind")
    return out


def _tree_bytes(path: Path) -> int:
    total = 0
    for item in tree(path):
        try:
            if item.is_file():
                total += item.stat().st_size
        except OSError:  # noqa: S112 - a file that vanished or is locked away does not hide the size of the rest
            continue
    return total


def list_dir(path: Path, root: Path, depth: int = 1) -> dict:
    if not path.is_dir():
        return {"ok": False, "error": f"{path.name} is not a folder"}
    rows: list[dict] = []
    limit = max(1, min(int(depth), 6))

    unread: list[str] = []
    cut = False

    def walk(folder: Path, level: int) -> None:
        nonlocal cut
        try:
            items = sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            if folder == path:
                raise
            unread.append(folder.relative_to(root).as_posix())  # one closed folder does not hide the others
            return
        for item in items:
            if item.name in HIDDEN or is_link(item):
                continue
            if len(rows) >= LIST_LIMIT:
                cut = True
                return
            try:
                is_dir = item.is_dir()
                size = 0 if is_dir else item.stat().st_size
            except OSError:
                continue
            rows.append({"path": item.relative_to(root).as_posix(), "isDir": is_dir, "bytes": size})
            if is_dir and level < limit:
                walk(item, level + 1)

    walk(path, 1)
    result: dict = {"ok": True, "entries": rows, "truncated": cut}
    return {**result, "notReadable": unread} if unread else result


def find(path: Path, root: Path, pattern: str = "*", contains: str = "") -> dict:
    """Names matching a glob, and (when asked) files whose text holds a phrase."""
    if not path.is_dir():
        return {"ok": False, "error": f"{path.name} is not a folder"}
    needle = contains.lower()
    wanted = pattern.replace("\\", "/").lower()
    hits: list[dict] = []
    cut = False
    for item in tree(path):
        try:
            # Only the part below the folder searched is looked at: a hidden name above it says nothing.
            inside = item.relative_to(path)
            if not item.is_file() or HIDDEN & set(inside.parts):
                continue
            # A pattern with a folder in it (src/*.py) is matched against the path, any other against the name.
            if not fnmatch.fnmatchcase((inside.as_posix() if "/" in wanted else item.name).lower(), wanted):
                continue
            size = item.stat().st_size
            row = {"path": item.relative_to(root).as_posix(), "bytes": size}
            if needle:
                if size > MAX_TEXT_BYTES or is_sensitive(item):
                    continue
                text = decode_text(item.read_bytes()).lower()
                at = text.find(needle)
                if at < 0:
                    continue
                row["line"] = text.count("\n", 0, at) + 1
        except OSError:  # noqa: S112 - a file another program holds is skipped, the search goes on
            continue
        if len(hits) >= FIND_LIMIT:
            cut = True
            break
        hits.append(row)
    return {"ok": True, "matches": hits, "truncated": cut}


# ---------------------------------------------------------------- copy / move / delete


def make_dir(path: Path) -> dict:
    if path.exists() and not path.is_dir():
        return {"ok": False, "error": f"{path.name} already exists and is a file"}
    made = not path.exists()
    path.mkdir(parents=True, exist_ok=True)
    return {"ok": True, "created": made}


def _same(source: Path, target: Path) -> bool:
    """One and the same thing under both names (on Windows a.txt and A.TXT are)."""
    try:
        return source.samefile(target)
    except OSError:
        return False


def _blocked(source: Path, target: Path, overwrite: bool, verb: str) -> str | None:
    """Why ``source`` cannot go to ``target``, or None."""
    if not source.exists():
        return f"{source.name} does not exist"
    if source.is_dir() and source in target.parents:
        return f"{source.name} cannot be {verb} into itself"
    if not target.exists():
        return None
    if _same(source, target):
        return None if verb == "moved" and source != target else f"{target.name} is the same file"
    if not overwrite:
        return f"{target.name} already exists"
    if source.is_dir() != target.is_dir():
        # Python would quietly put the file *inside* the folder and call it done.
        return f"{target.name} is a {'folder' if target.is_dir() else 'file'}; give the full new name"
    return None


def copy(source: Path, target: Path, overwrite: bool = False) -> dict:
    reason = _blocked(source, target, overwrite, "copied")
    if reason:
        return {"ok": False, "error": reason}
    target.parent.mkdir(parents=True, exist_ok=True)
    if not source.is_dir():
        shutil.copy2(source, target)
        return {"ok": True}
    skipped: list[str] = []

    def left_out(folder: str, names: list[str]) -> list[str]:
        """A link may lead outside what the owner allowed, and a credential file never travels."""
        inside = Path(folder).relative_to(source)
        out = [
            name
            for name in names
            if is_link(Path(folder, name)) or is_link(target / inside / name) or is_sensitive(Path(name))
        ]
        skipped.extend((inside / name).as_posix() for name in out)
        return out

    shutil.copytree(source, target, dirs_exist_ok=overwrite, ignore=left_out)
    return {"ok": True, **_left_out(skipped)}


def _left_out(skipped: list[str]) -> dict:
    """What a bulk copy or an archive did not take, said so, or nothing."""
    if not skipped:
        return {}
    note = "links and files that hold keys or passwords were left out"
    return {"skipped": skipped[:50], "skippedCount": len(skipped), "note": note}


def move(source: Path, target: Path, overwrite: bool = False) -> dict:
    reason = _blocked(source, target, overwrite, "moved")
    if reason:
        return {"ok": False, "error": reason}
    if target.is_dir() and not _same(source, target):
        # A move cannot merge two folders, and Python would put the first inside the second.
        return {"ok": False, "error": f"the folder {target.name} already exists; move it away first"}
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(source), str(target))
    return {"ok": True}


ORIGINS = "origins.jsonl"
ORIGINS_KEEP = 2000


def remember_origin(kept: str, source: Path, root: Path) -> None:
    """Note where a kept copy came from, so it can be put back there. A note that cannot be written loses nothing."""
    origin = source.relative_to(root).as_posix() if source.is_relative_to(root) else str(source)
    file = root / TRASH / ORIGINS
    try:
        lines = file.read_text(encoding="utf-8").splitlines() if file.exists() else []
        lines.append(json.dumps({"kept": kept, "from": origin}, ensure_ascii=False))
        file.write_text("\n".join(lines[-ORIGINS_KEEP:]) + "\n", encoding="utf-8")
    except (OSError, UnicodeError):
        return


def trash(path: Path, root: Path) -> dict:
    """Delete means move into <workspace>/.friday-trash, so it can be put back."""
    if not path.exists():
        return {"ok": False, "error": f"{path.name} does not exist"}
    if path == root:
        return {"ok": False, "error": "the workspace root is not deleted"}
    bin_dir = root / TRASH
    if path == bin_dir or bin_dir in path.parents:
        return {"ok": False, "error": "that is already in the trash"}
    bin_dir.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    target = bin_dir / f"{stamp}-{path.name}"
    counter = 1
    while target.exists():
        counter += 1
        target = bin_dir / f"{stamp}-{counter}-{path.name}"
    shutil.move(str(path), str(target))
    kept = target.relative_to(root).as_posix()
    remember_origin(kept, path, root)
    return {"ok": True, "trashedTo": kept}


# ------------------------------------------------------------------- archives


def archive_kind(path: Path) -> str:
    name = path.name.lower()
    for ext in sorted(TAR_MODES, key=len, reverse=True):
        if name.endswith(ext):
            return "tar"
    if path.suffix.lower() in ZIP_EXT:
        return "zip"
    if path.suffix.lower() == ".7z":
        return "7z"
    if path.suffix.lower() in SINGLE:
        return "single"
    if path.suffix.lower() == ".rar":
        return "rar"
    return "unknown"


def _safe_member(name: str) -> PurePosixPath:
    clean = name.replace("\\", "/")
    member = PurePosixPath(clean)
    if not clean or member.is_absolute() or re.match(r"^[A-Za-z]:", clean) or ".." in member.parts or "\x00" in clean:
        raise ArchiveRefused(f"unsafe name in archive: {name!r}")
    if WINDOWS and ":" in clean:
        # Windows reads name:part as a hidden stream of the file, not as a file of that name.
        raise ArchiveRefused(f"unsafe name in archive: {name!r}")
    return member


_BROKEN_ARCHIVE = (zipfile.BadZipFile, tarfile.TarError, lzma.LZMAError, OSError, EOFError, RuntimeError, zlib.error)


def list_archive(path: Path) -> dict:
    if not path.is_file():
        return {"ok": False, "error": f"{path.name} does not exist"}
    try:
        return _list_archive(path)
    except ArchiveRefused as exc:
        return {"ok": False, "error": str(exc), "cause": "refused"}
    except _BROKEN_ARCHIVE as exc:
        return {"ok": False, "error": f"{path.name} could not be read: {exc}", "cause": "corrupt"}


def _list_archive(path: Path) -> dict:
    kind = archive_kind(path)
    members: list[dict] = []
    if kind == "zip":
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                members.append({"name": item.filename, "bytes": item.file_size, "isDir": item.is_dir()})
    elif kind == "tar":
        with tarfile.open(path) as archive:
            for item in archive.getmembers():
                members.append({"name": item.name, "bytes": item.size, "isDir": item.isdir()})
    elif kind == "7z":
        py7zr = _py7zr()
        if isinstance(py7zr, dict):
            return py7zr
        with py7zr.SevenZipFile(path) as archive:
            for item in archive.list():
                members.append({"name": item.filename, "bytes": item.uncompressed or 0, "isDir": item.is_directory})
    elif kind == "single":
        members.append({"name": path.stem, "bytes": _single_bytes(path), "isDir": False})
    elif kind == "rar":
        return {"ok": False, "error": "RAR is read-only in FRIDAY: install it from the Install Manager (rarfile)"}
    else:
        return {"ok": False, "error": f"{path.name} is not a supported archive"}
    return {
        "ok": True,
        "format": kind,
        "count": len(members),
        "bytes": sum(row["bytes"] for row in members),
        "members": members[:LIST_LIMIT],
        "truncated": len(members) > LIST_LIMIT,
    }


def _single_bytes(path: Path) -> int:
    """The unpacked size of a lone .gz, .bz2 or .xz: only reading it through tells, and only up to the limit."""
    total = 0
    with SINGLE[path.suffix.lower()](path, "rb") as source:
        while chunk := source.read(1024 * 1024):
            total += len(chunk)
            _guard_totals(1, total)
    return total


def _py7zr():
    try:
        import py7zr  # type: ignore[import-not-found]
    except ImportError:
        return {"ok": False, "error": "7z needs py7zr: install it from the Install Manager"}
    return py7zr


def _guard_totals(count: int, total: int) -> None:
    if count > MAX_MEMBERS:
        raise ArchiveRefused(f"archive has {count} entries (limit {MAX_MEMBERS})")
    if total > MAX_UNPACKED_BYTES:
        raise ArchiveRefused(f"archive unpacks to {total} bytes (limit {MAX_UNPACKED_BYTES})")


def extract_archive(path: Path, dest: Path, overwrite: bool = False) -> dict:
    kind = archive_kind(path)
    if not path.is_file():
        return {"ok": False, "error": f"{path.name} does not exist"}
    if dest.exists() and not dest.is_dir():
        return {"ok": False, "error": f"{dest.name} is a file; give a folder to unpack into"}
    base = dest.resolve()
    written: list[str] = []

    def target_for(name: str) -> Path:
        member = _safe_member(name)
        target = (base / Path(*member.parts)).resolve()
        if target != base and base not in target.parents:
            raise ArchiveRefused(f"unsafe name in archive: {name!r}")
        if target.exists() and target.is_file() and not overwrite:
            raise ArchiveRefused(f"{member.as_posix()} already exists (pass overwrite to replace it)")
        return target

    def write(source: IO[bytes], target: Path) -> None:
        """One member, whole or not at all: a damaged archive leaves no half file, and no old file is lost to it."""
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(f"{target.name}.friday-part")
        total = 0
        try:
            with part.open("wb") as out:
                while chunk := source.read(1024 * 1024):
                    total += len(chunk)
                    _guard_totals(1, total)
                    out.write(chunk)
            os.replace(part, target)
        finally:
            part.unlink(missing_ok=True)
        written.append(target.relative_to(base).as_posix())

    try:
        if kind == "zip":
            with zipfile.ZipFile(path) as archive:
                items = archive.infolist()
                _guard_totals(len(items), sum(i.file_size for i in items))
                # Check every name before the first byte is written, so a bad member leaves nothing behind.
                for item in items:
                    if ((item.external_attr >> 16) & 0o170000) == 0o120000:
                        raise ArchiveRefused(f"{item.filename!r} is a link; links are not unpacked")
                    target_for(item.filename)
                for item in items:
                    target = target_for(item.filename)
                    if item.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                        continue
                    with archive.open(item) as source:
                        write(source, target)
        elif kind == "tar":
            with tarfile.open(path) as archive:
                items = archive.getmembers()
                _guard_totals(len(items), sum(i.size for i in items))
                for item in items:
                    if item.issym() or item.islnk() or item.isdev() or item.isfifo():
                        raise ArchiveRefused(f"{item.name!r} is not a plain file or folder")
                    target_for(item.name)
                for item in items:
                    target = target_for(item.name)
                    if item.isdir():
                        target.mkdir(parents=True, exist_ok=True)
                        continue
                    member = archive.extractfile(item)
                    if member is not None:
                        with member:
                            write(member, target)
        elif kind == "single":
            target = target_for(path.stem)
            with SINGLE[path.suffix.lower()](path, "rb") as source:
                write(source, target)
        elif kind == "7z":
            py7zr = _py7zr()
            if isinstance(py7zr, dict):
                return py7zr
            with py7zr.SevenZipFile(path) as archive:
                entries = archive.list()
                _guard_totals(len(entries), sum((e.uncompressed or 0) for e in entries))
                for entry in entries:
                    target_for(entry.filename)
                base.mkdir(parents=True, exist_ok=True)
                archive.extractall(path=base)  # noqa: S202 - every name was checked by target_for above
                written.extend(entry.filename for entry in entries if not entry.is_directory)
        elif kind == "rar":
            return {"ok": False, "error": "RAR is read-only in FRIDAY: install it from the Install Manager (rarfile)"}
        else:
            return {"ok": False, "error": f"{path.name} is not a supported archive"}
    except ArchiveRefused as exc:
        return {"ok": False, "error": str(exc), "cause": "refused"}
    except _BROKEN_ARCHIVE as exc:
        return {"ok": False, "error": f"{path.name} could not be read: {exc}", "cause": "corrupt"}
    base.mkdir(parents=True, exist_ok=True)
    return {"ok": True, "format": kind, "files": len(written), "extracted": written[:LIST_LIMIT]}


def create_archive(sources: list[Path], target: Path, root: Path, overwrite: bool = False) -> dict:
    kind = archive_kind(target)
    if kind == "single":
        return {"ok": False, "error": "a single-file .gz, .bz2 or .xz holds one file; use .tar.gz for several"}
    if kind not in {"zip", "tar"}:
        return {"ok": False, "error": "create a .zip, .tar, .tar.gz, .tar.bz2 or .tar.xz"}
    if target.is_dir():
        return {"ok": False, "error": f"{target.name} is a folder; give a file name"}
    if target.exists() and not overwrite:
        return {"ok": False, "error": f"{target.name} already exists"}
    entries: list[tuple[Path, str]] = []
    skipped: list[str] = []
    for source in sources:
        if not source.exists():
            return {"ok": False, "error": f"{source.name} does not exist"}
        if source.is_dir():
            for item in sorted(tree(source)):
                inside = item.relative_to(source)
                if HIDDEN & set(inside.parts) or item == target:
                    continue
                if any(is_sensitive(Path(*inside.parts[: at + 1])) for at in range(len(inside.parts))):
                    if item.is_file():
                        skipped.append((Path(source.name) / inside).as_posix())
                    continue
                # An empty folder is kept as a folder; any other one comes with the files in it.
                if item.is_file() or (item.is_dir() and not any(item.iterdir())):
                    entries.append((item, (Path(source.name) / inside).as_posix()))
        elif source != target:
            entries.append((source, source.name))
    files = [item for item, _ in entries if item.is_file()]
    if not files:
        return {"ok": False, "error": "there is nothing to put in the archive"}
    twice = [name for name, count in Counter(name.lower() for _, name in entries).items() if count > 1]
    if twice:
        return {"ok": False, "error": f"two of the files would have the same name in the archive: {twice[0]}"}
    total = sum(item.stat().st_size for item in files)
    try:
        _guard_totals(len(entries), total)
    except ArchiveRefused as exc:
        return {"ok": False, "error": str(exc), "cause": "refused"}
    target.parent.mkdir(parents=True, exist_ok=True)
    # Written beside the target and put in place when whole: a failure leaves the old archive as it was.
    part = target.with_name(f"{target.name}.friday-part")
    try:
        if kind == "zip":
            # A file dated before 1980 has no zip date; it is packed with the first one there is.
            with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as archive:
                for item, name in entries:
                    archive.write(item, name)
        else:
            compression = next((m for ext, m in TAR_MODES.items() if target.name.lower().endswith(ext) and m), "")
            with tarfile.open(part, f"w:{compression}" if compression else "w") as archive:  # type: ignore[call-overload]
                for item, name in entries:
                    archive.add(item, arcname=name, recursive=False)
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)
    return {
        "ok": True,
        "format": kind,
        "files": len(files),
        "bytes": total,
        "archive": target.relative_to(root).as_posix() if root in target.parents else str(target),
        **_left_out(skipped),
    }


# ------------------------------------------------------------- read any file


def extract_text(path: Path, max_chars: int = 200_000) -> dict:
    """The words in a document, as data. PDF uses PyMuPDF when it is installed."""
    meta = identify(path)
    if not meta.get("ok"):
        return meta
    kind = meta["kind"]
    try:
        if kind == "docx":
            text = _docx_text(path)
        elif kind == "xlsx":
            text = _xlsx_text(path)
        elif kind == "pptx":
            text = _pptx_text(path)
        elif kind == "pdf":
            text = _pdf_text(path)
            if isinstance(text, dict):
                return text
        elif kind == "csv":
            text = _csv_text(path)
        elif kind == "odt":
            text = _odt_text(path)
        elif kind == "epub":
            text = _epub_text(path)
        elif kind == "rtf":
            text = _rtf_text(path)
        elif meta.get("text"):
            if path.stat().st_size > 50 * 1024**2:
                return {"ok": False, "error": "the file is larger than 50 MB"}
            text = decode_text(path.read_bytes())
            if kind == "json":
                try:
                    text = json.dumps(json.loads(text), indent=2, ensure_ascii=False)
                except ValueError:
                    pass
        else:
            return {"ok": False, "error": f"{kind} is not a document FRIDAY can read as text", "kind": kind}
    except (zipfile.BadZipFile, ET.ParseError, OSError, KeyError, RuntimeError, zlib.error) as exc:
        return {"ok": False, "error": f"{path.name} could not be read: {exc}", "kind": kind}
    clipped = len(text) > max_chars
    return {"ok": True, "kind": kind, "text": text[:max_chars], "truncated": clipped}


#: One part of an office file is never unpacked past this: a small file can hold a very large one.
MAX_PART_BYTES = 200 * 1024 * 1024
#: Excel's last column (XFD), and the cells one workbook may take in memory, the empty ones before a value included.
MAX_SHEET_COLUMNS = 16_384
MAX_SHEET_CELLS = 5_000_000


def _tag(node: ET.Element) -> str:
    return str(node.tag).rsplit("}", 1)[-1]


def _part(archive: zipfile.ZipFile, name: str) -> ET.Element:
    if archive.getinfo(name).file_size > MAX_PART_BYTES:
        raise OSError(f"{name} inside it is too large to read")
    return ET.fromstring(archive.read(name))  # noqa: S314 - size-checked above


def _runs(node: ET.Element, words: list[str], breaks: dict[str, str], skip: frozenset[str] = frozenset()) -> None:
    """The text of one paragraph in reading order, with its tabs and line breaks; what ``skip`` names stays out."""
    for child in node:
        tag = _tag(child)
        if tag in skip:
            continue
        if tag == "t":
            words.append(child.text or "")
        elif tag in breaks:
            words.append(breaks[tag])
        else:
            _runs(child, words, breaks, skip)


#: A text box repeats its text for old readers (mc:Fallback); a paragraph inside a paragraph is read on its own.
_NESTED = frozenset({"Fallback", "p"})
_BREAKS = {"tab": "\t", "br": "\n", "cr": "\n"}


def _paragraphs(root: ET.Element) -> list[str]:
    """Every Word or PowerPoint paragraph below ``root``, each once."""
    out: list[str] = []

    def visit(node: ET.Element) -> None:
        for child in node:
            tag = _tag(child)
            if tag == "Fallback":
                continue
            if tag == "p":
                words: list[str] = []
                _runs(child, words, _BREAKS, _NESTED)
                out.append("".join(words))
            visit(child)

    visit(root)
    return out


def _docx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        return "\n".join(_paragraphs(_part(archive, "word/document.xml")))


def _odt_words(node: ET.Element) -> str:
    """An OpenDocument paragraph: its tabs, breaks and repeated spaces are elements, not characters."""
    words = [node.text or ""]
    for child in node:
        tag = _tag(child)
        if tag == "s":
            words.append(" " * int(next((v for k, v in child.attrib.items() if k.endswith("}c")), "1")))
        elif tag in {"tab", "line-break"}:
            words.append("\t" if tag == "tab" else "\n")
        elif tag not in {"p", "h"}:
            words.append(_odt_words(child))
        words.append(child.tail or "")
    return "".join(words)


def _odt_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        root = _part(archive, "content.xml")
    return "\n".join(_odt_words(node) for node in root.iter() if _tag(node) in {"p", "h"})


class _PageText(HTMLParser):
    """The words of one book page, a line per block. HTML, not XML: a page may say &nbsp; or leave a tag open."""

    BLOCKS = frozenset({"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "pre", "td", "th", "tr", "br", "section"})
    SILENT = frozenset({"head", "script", "style"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.words: list[str] = []
        self._silent = 0

    def handle_starttag(self, tag: str, attrs: list) -> None:
        self._silent += tag in self.SILENT
        if tag in self.BLOCKS:
            self.words.append("\n")

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        if tag in self.BLOCKS:
            self.words.append("\n")

    def handle_endtag(self, tag: str) -> None:
        self._silent -= tag in self.SILENT and self._silent > 0
        if tag in self.BLOCKS:
            self.words.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._silent:
            self.words.append(data)


def _epub_order(archive: zipfile.ZipFile) -> list[str]:
    """The pages in the order the book is read (its spine); by name when the book does not say."""
    names = archive.namelist()
    pages = [n for n in names if n.lower().endswith((".xhtml", ".html", ".htm")) and not n.endswith("nav.xhtml")]
    book = next((n for n in names if n.lower().endswith(".opf")), None)
    if not book:
        return sorted(pages)
    root = _part(archive, book)
    folder = PurePosixPath(book).parent
    files = {
        node.get("id"): (folder / unquote(node.get("href") or "")).as_posix()
        for node in root.iter()
        if _tag(node) == "item"
    }
    spine = [files.get(node.get("idref")) for node in root.iter() if _tag(node) == "itemref"]
    ordered = [name for name in dict.fromkeys(spine) if name in pages]
    return [str(name) for name in ordered] + sorted(set(pages) - set(ordered))


def _epub_text(path: Path) -> str:
    out: list[str] = []
    with zipfile.ZipFile(path) as archive:
        for name in _epub_order(archive):
            if archive.getinfo(name).file_size > MAX_PART_BYTES:
                raise OSError(f"{name} inside it is too large to read")
            page = _PageText()
            page.feed(decode_text(archive.read(name)))
            page.close()
            out += [" ".join(line.split()) for line in "".join(page.words).split("\n")]
    return "\n".join(line for line in out if line)


# One RTF token: a byte written as \'e9, a control word, any other escaped character, a brace, or a run of plain text.
_RTF_TOKEN = re.compile(r"\\'([0-9a-fA-F]{2})|\\([a-zA-Z]+)(-?\d+)? ?|\\([^a-zA-Z'])|([{}])|([^\\{}\r\n]+)")
_RTF_SILENT = frozenset({"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "fldinst", "header", "footer"})
_RTF_WORDS = {
    **dict.fromkeys(("par", "line", "sect", "page", "row"), "\n"),
    **dict.fromkeys(("tab", "cell"), "\t"),
    "emdash": "\u2014",
    "endash": "\u2013",
    "bullet": "\u2022",
    "lquote": "\u2018",
    "rquote": "\u2019",
    "ldblquote": "\u201c",
    "rdblquote": "\u201d",
}
_RTF_SIGNS = {"~": "\u00a0", "_": "-", "\\": "\\", "{": "{", "}": "}", "\n": "\n", "\r": "\n"}


def _rtf_text(path: Path) -> str:
    raw = path.read_bytes().decode("latin-1")
    page = re.search(r"\\ansicpg(\d+)", raw[:2000])
    codepage = f"cp{page.group(1)}" if page else "cp1252"
    try:
        codecs.lookup(codepage)
    except LookupError:
        codepage = "cp1252"
    out: list[str] = []
    units: list[bytes] = []  # \u numbers are UTF-16 units; two of them make one emoji
    raw_bytes = bytearray()  # neighbouring \'xx bytes are decoded together (two make one letter in some code pages)
    groups: list[tuple[bool, int]] = []  # (silent, how many characters stand in for a \u) outside each open brace
    silent, stand_in, skip = False, 1, 0

    def flush() -> None:
        if units:
            out.append(b"".join(units).decode("utf-16-le", errors="replace"))
            units.clear()
        if raw_bytes:
            out.append(bytes(raw_bytes).decode(codepage, errors="replace"))
            raw_bytes.clear()

    for token in _RTF_TOKEN.finditer(raw):
        byte, word, number, sign, brace, plain = token.groups()
        if byte is not None:
            if skip:
                skip -= 1
            elif not silent:
                if units:
                    flush()
                raw_bytes.append(int(byte, 16))
            continue
        if word == "u" and number is not None:
            if not silent:
                if raw_bytes:
                    flush()
                units.append((int(number) % 65536).to_bytes(2, "little"))
            skip = stand_in
            continue
        if plain is not None and skip:
            taken = min(skip, len(plain))
            plain, skip = plain[taken:], skip - taken
            if not plain:
                continue
        flush()
        if brace == "{":
            groups.append((silent, stand_in))
            skip = 0
        elif brace == "}":
            silent, stand_in = groups.pop() if groups else (False, 1)
            skip = 0
        elif word == "uc":
            stand_in = max(0, int(number or 1))
        elif sign == "*" or word in _RTF_SILENT:
            silent = True  # until this group closes: tables, pictures and what only the writing program understands
        elif not silent:
            out.append(plain or _RTF_WORDS.get(word or "", "") or _RTF_SIGNS.get(sign or "", ""))
    flush()
    return re.sub(r"\n{3,}", "\n\n", "".join(out)).strip()


# Excel keeps a date as a day number and only the cell's number format says it is a date.
_DATE_FORMATS = frozenset({*range(14, 23), *range(27, 37), *range(45, 48), *range(50, 59)})
_NOT_FORMAT = re.compile(r'"[^"]*"|\\.|_.|\*.|\[(?!h+\]|m+\]|s+\])[^\]]*\]', re.I)


def _date_styles(archive: zipfile.ZipFile) -> set[int]:
    """The cell styles of a workbook that show a day number as a date or time."""
    if "xl/styles.xml" not in archive.namelist():
        return set()
    root = _part(archive, "xl/styles.xml")
    dates = set(_DATE_FORMATS)
    for node in root.iter():
        if _tag(node) == "numFmt":
            code = _NOT_FORMAT.sub("", node.get("formatCode") or "")
            number = int(node.get("numFmtId") or 0)
            (dates.add if re.search(r"[ymdhs]", code, re.I) else dates.discard)(number)
    cells = next((node for node in root.iter() if _tag(node) == "cellXfs"), None)
    return {i for i, xf in enumerate(cells if cells is not None else []) if int(xf.get("numFmtId") or 0) in dates}


def _excel_date(value: str, epoch1904: bool) -> str:
    """A day number as 2026-03-31, 2026-03-31 14:30 or, below one day, 14:30."""
    try:
        number = float(value)
        if not 0 <= number < 2_958_466:
            return value
        if number < 1:
            whole = datetime(2000, 1, 1) + timedelta(seconds=round(number * 86_400))
            return whole.strftime("%H:%M:%S" if whole.second else "%H:%M") if number else "00:00"
        # Excel counts a 29 February 1900 that never was, so its first two months are one day off.
        start = datetime(1904, 1, 1) if epoch1904 else datetime(1899, 12, 31 if number < 60 else 30)
        moment = start + timedelta(seconds=round(number * 86_400))
    except (ValueError, OverflowError):
        return value
    clock = "" if moment.time() == datetime.min.time() else (" %H:%M:%S" if moment.second else " %H:%M")
    return f"{moment:%Y}".zfill(4) + moment.strftime(f"-%m-%d{clock}")


def _column(ref: str | None) -> int | None:
    letters = re.match(r"[A-Z]{1,3}", ref or "")
    if not letters:
        return None
    number = 0
    for ch in letters.group(0):
        number = number * 26 + ord(ch) - 64
    return number - 1


def _sheet_parts(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    """(the name on the tab, the part) of every sheet, in the order the workbook shows them."""
    names = archive.namelist()
    numbered = sorted(
        (n for n in names if re.match(r"xl/worksheets/sheet\d+\.xml$", n)), key=lambda n: int(re.findall(r"\d+", n)[-1])
    )
    found: list[tuple[str, str]] = []
    if "xl/_rels/workbook.xml.rels" in names:
        targets = {n.get("Id"): n.get("Target") or "" for n in _part(archive, "xl/_rels/workbook.xml.rels")}
        for sheet in _part(archive, "xl/workbook.xml").iter():
            if _tag(sheet) != "sheet":
                continue
            target = targets.get(next((v for k, v in sheet.attrib.items() if k.endswith("}id")), ""), "")
            part = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
            if part in names and part.startswith("xl/worksheets/"):
                found.append((sheet.get("name") or part, part))
    return found or [(n.rsplit("/", 1)[-1], n) for n in numbered]


def xlsx_sheets(path: Path) -> list[tuple[str, list[list[str]]]]:
    """Every sheet of a workbook as (name, rows of text): cells in their own column, dates as dates."""
    with zipfile.ZipFile(path) as archive:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            for item in _part(archive, "xl/sharedStrings.xml"):
                words: list[str] = []
                _runs(item, words, {}, frozenset({"rPh"}))  # one entry, however many differently styled runs it has
                shared.append("".join(words))
        dates = _date_styles(archive)
        book = _part(archive, "xl/workbook.xml")
        epoch1904 = any(_tag(n) == "workbookPr" and n.get("date1904") in ("1", "true") for n in book.iter())
        sheets = []
        held = 0
        for name, part in _sheet_parts(archive):
            rows: list[list[str]] = []
            for row in _part(archive, part).iter():
                if _tag(row) == "row":
                    rows.append(_xlsx_row(row, shared, dates, epoch1904))
                    held += len(rows[-1])
                    if held > MAX_SHEET_CELLS:
                        raise OSError("this workbook has more cells than FRIDAY can hold in memory")
            sheets.append((name, rows))
    return sheets


def _xlsx_row(row: ET.Element, shared: list[str], dates: set[int], epoch1904: bool) -> list[str]:
    cells: list[str] = []
    for cell in row:
        if _tag(cell) != "c":
            continue
        kind = cell.get("t") or "n"
        value = ""
        for part in cell:
            if _tag(part) == "v":
                value = part.text or ""
            elif _tag(part) == "is":
                words: list[str] = []
                _runs(part, words, {}, frozenset({"rPh"}))
                value = "".join(words)
        if kind == "s" and value.isdigit() and int(value) < len(shared):
            value = shared[int(value)]
        elif kind == "b":
            value = "TRUE" if value == "1" else "FALSE"
        elif kind == "n" and value and int(cell.get("s") or 0) in dates:
            value = _excel_date(value, epoch1904)
        column = _column(cell.get("r"))
        if column is not None and column >= MAX_SHEET_COLUMNS:
            raise OSError("a column in this workbook is past the last one Excel has, so it is damaged")
        if not value and len(cells) > 256:
            continue  # styled but empty cells out to the last column are not data
        if column is not None and column > len(cells):
            cells += [""] * (column - len(cells))  # empty cells are left out of the file, not out of the table
        cells.append(value)
    return cells


def _xlsx_text(path: Path) -> str:
    out: list[str] = []
    for name, rows in xlsx_sheets(path):
        out.append(f"# {name}")
        out += ["\t".join(row) for row in rows]
    return "\n".join(out)


def _pptx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        slides = sorted(
            (n for n in archive.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)),
            key=lambda n: int(re.findall(r"\d+", n)[-1]),
        )
        return "\n\n".join(
            f"# slide {i}\n" + "\n".join(line for line in _paragraphs(_part(archive, name)) if line.strip())
            for i, name in enumerate(slides, 1)
        )


def _pdf_text(path: Path):
    import pdf_text

    try:
        pages, _engine = pdf_text.read_pages(path)
    except pdf_text.PdfUnavailable as exc:
        return {"ok": False, "error": str(exc)}
    return "\n\n".join(pages)


def _csv_text(path: Path) -> str:
    raw = decode_text(path.read_bytes())
    first = next((line for line in raw.splitlines() if line.strip()), "")
    # Excel saves a "CSV" with semicolons or tabs in many regions; the header line shows which.
    bare = re.sub(r'"[^"]*"', "", first)
    delimiter = max(",;\t", key=bare.count)
    csv.field_size_limit(max(csv.field_size_limit(), 10 * 1024 * 1024))
    rows = csv.reader(io.StringIO(raw, newline=""), delimiter=delimiter)
    return "\n".join("\t".join(row) for row in rows)
