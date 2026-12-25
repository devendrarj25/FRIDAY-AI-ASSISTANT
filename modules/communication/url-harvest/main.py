"""Collect http(s) URLs from text files in a folder. Unique list, no fetch. Read-only."""

from __future__ import annotations

import asyncio
import re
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


_URL = re.compile(r"https?://[^\s)<>\]\"']+", re.I)
_TEXT = {".md", ".txt", ".py", ".ts", ".js", ".json", ".html", ".csv"}


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    found = []
    seen = set()
    for path in _iter_paths(root, files_only=True):
        if path.suffix.lower() not in _TEXT:
            continue
        rel = str(path.relative_to(root)).replace("\\", "/")
        got = await tools.execute("fs.read", {"path": f"{folder.rstrip('/\\')}/{rel}"})
        for match in _URL.findall(str(got.get("content") or "")):
            url = match.rstrip(".,;")
            if url in seen:
                continue
            seen.add(url)
            found.append({"url": url, "file": rel})
    return {"ok": True, "folder": folder, "urls": found[:200], "count": len(found)}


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
    with tempfile.TemporaryDirectory(prefix="friday-url-harvest-") as tmp:
        Path(tmp, "note.md").write_text("see https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT and https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT", encoding="utf-8")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if result.get("count") != 1:
            raise RuntimeError(result)
        return {"ok": True, "count": result["count"]}

