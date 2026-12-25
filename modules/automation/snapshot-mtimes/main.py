"""Snapshot relative path → mtime epoch for a folder. Dry-run returns the map; apply writes .friday-mtimes.json."""

from __future__ import annotations

import asyncio
import json
import tempfile

from pathlib import Path

from friday_kit import iter_paths as _iter_paths, truncated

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


async def run(tools, folder: str = ".", apply: bool = False) -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    files = {}
    for path in _iter_paths(root, files_only=True):
        if path.name == ".friday-mtimes.json":
            continue
        files[str(path.relative_to(root)).replace("\\", "/")] = path.stat().st_mtime
    report = {"folder": folder, "files": files, "count": len(files)}
    target = f"{folder.rstrip('/\\')}/.friday-mtimes.json"
    if not apply:
        return {"ok": True, "dryRun": True, "reportPath": target, **report}
    if truncated():
        return {"ok": False, "error": "That folder has too many files for one list, so nothing was written. Pick a folder inside it."}
    written = await tools.execute("fs.write", {"path": target, "content": json.dumps(report, indent=2) + "\n"})
    if not written.get("ok"):
        return written
    return {"ok": True, "dryRun": False, "reportPath": target, **report}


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
        if name == "fs.write":
            target.parent.mkdir(parents=True, exist_ok=True)
            data = str(args.get("content", ""))
            target.write_text(data, encoding="utf-8")
            return {"ok": True, "bytes": len(data)}
        return {"ok": False, "error": f"unknown tool {name}"}


def self_test(payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-snapshot-mtimes-") as tmp:
        Path(tmp, "a.txt").write_text("x", encoding="utf-8")
        result = asyncio.run(run(_LocalTools(tmp), folder=".", apply=True))
        if "a.txt" not in result.get("files", {}) or not Path(tmp, ".friday-mtimes.json").is_file():
            raise RuntimeError(result)
        return {"ok": True, "count": result["count"]}

