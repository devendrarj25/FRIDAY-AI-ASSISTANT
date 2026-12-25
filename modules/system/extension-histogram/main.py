"""Count files by extension in a folder tree. Read-only."""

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


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    counts = {}
    total = 0
    for path in _iter_paths(root, files_only=True):
        ext = path.suffix.lower() or "(none)"
        counts[ext] = counts.get(ext, 0) + 1
        total += 1
    ranked = sorted(({"ext": k, "count": v} for k, v in counts.items()), key=lambda item: -item["count"])
    return {"ok": True, "folder": folder, "histogram": ranked, "fileCount": total}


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
    with tempfile.TemporaryDirectory(prefix="friday-extension-histogram-") as tmp:
        Path(tmp, "a.py").write_text("x", encoding="utf-8")
        Path(tmp, "b.py").write_text("y", encoding="utf-8")
        Path(tmp, "c.md").write_text("z", encoding="utf-8")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        py = next(item for item in result["histogram"] if item["ext"] == ".py")
        if py["count"] != 2 or result.get("fileCount") != 3:
            raise RuntimeError(result)
        return {"ok": True, "fileCount": result["fileCount"]}

