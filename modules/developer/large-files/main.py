"""List the largest files under a folder with path and byte size. Default floor 1 KiB. Read-only."""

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


async def run(tools, folder: str = ".", limit: int = 20, minBytes: int = 1024) -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    rows = []
    floor = max(0, int(minBytes))
    for path in _iter_paths(root, files_only=True):
        try:
            size = path.stat().st_size
        except OSError:
            continue
        if size < floor:
            continue
        rows.append({"path": str(path.relative_to(root)).replace("\\", "/"), "bytes": size})
    rows.sort(key=lambda item: -item["bytes"])
    cap = max(1, int(limit))
    return {"ok": True, "folder": folder, "files": rows[:cap], "matchCount": len(rows)}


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
    with tempfile.TemporaryDirectory(prefix="friday-large-files-") as tmp:
        Path(tmp, "tiny.txt").write_text("x", encoding="utf-8")
        Path(tmp, "big.bin").write_bytes(b"a" * 2048)
        result = asyncio.run(run(_LocalTools(tmp), folder=".", minBytes=1000))
        if result.get("matchCount") != 1 or result["files"][0]["path"] != "big.bin":
            raise RuntimeError(result)
        return {"ok": True, "bytes": result["files"][0]["bytes"]}

