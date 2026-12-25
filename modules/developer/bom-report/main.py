"""Find UTF-8 / UTF-16 byte-order marks at the start of text files. Read-only."""

from __future__ import annotations

import asyncio
import tempfile

from pathlib import Path

from friday_kit import iter_paths as _iter_paths

MANIFEST = None


def register(manifest: dict) -> None:
    global MANIFEST
    MANIFEST = manifest

def _resolve(tools, listing: dict, path: str):
    candidates = []
    if listing.get("path"):
        candidates.append(Path(str(listing["path"])))
    workspace = getattr(tools, "workspace", None)
    if workspace:
        candidates.append(Path(workspace) / path)
    candidates.append(Path(path))
    for item in candidates:
        try:
            if item.exists():
                return item
        except OSError:
            continue
    return None


_MARKS = ((b"\xef\xbb\xbf", "utf8"), (b"\xff\xfe", "utf16-le"), (b"\xfe\xff", "utf16-be"))


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    hits = []
    for path in _iter_paths(root, files_only=True):
        try:
            head = path.read_bytes()[:4]
        except OSError:
            continue
        for mark, label in _MARKS:
            if head.startswith(mark):
                hits.append({"path": str(path.relative_to(root)).replace("\\", "/"), "bom": label})
                break
    return {"ok": True, "folder": folder, "files": hits, "count": len(hits)}


class _LocalTools:
    def __init__(self, root: str) -> None:
        self.root = Path(root)
        self.workspace = self.root

    async def execute(self, name: str, args: dict, **_kwargs) -> dict:
        target = (self.root / str(args.get("path", "."))).resolve()
        try:
            target.relative_to(self.root.resolve())
        except ValueError:
            return {"ok": False, "error": "path escapes workspace"}
        if name == "fs.read":
            if not target.exists():
                return {"ok": False, "error": "missing"}
            if target.is_dir():
                return {"ok": True, "entries": sorted(p.name for p in target.iterdir()), "path": str(target)}
            return {"ok": True, "path": str(target), "content": target.read_text(encoding="utf-8", errors="replace")}
        return {"ok": False, "error": f"unknown tool {name}"}


def self_test(payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-bom-report-") as tmp:
        Path(tmp, "clean.txt").write_bytes(b"hello")
        Path(tmp, "marked.txt").write_bytes(b"\xef\xbb\xbfhello")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if result.get("count") != 1 or result["files"][0]["bom"] != "utf8":
            raise RuntimeError(result)
        return {"ok": True, "count": result["count"]}

