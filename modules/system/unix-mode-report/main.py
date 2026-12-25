"""Report octal modes and flag world-writable or setuid files. Names and modes only. Read-only."""

from __future__ import annotations

import asyncio
import stat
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

    world = []
    setuid = []
    sample = []
    for path in _iter_paths(root, files_only=True):
        try:
            mode = path.stat().st_mode
        except OSError:
            continue
        octal = oct(stat.S_IMODE(mode))
        rel = str(path.relative_to(root)).replace("\\", "/")
        row = {"path": rel, "mode": octal}
        if len(sample) < 20:
            sample.append(row)
        if mode & stat.S_IWOTH:
            world.append(row)
        if mode & stat.S_ISUID:
            setuid.append(row)
    return {"ok": True, "folder": folder, "worldWritable": world, "setuid": setuid, "sample": sample}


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
    with tempfile.TemporaryDirectory(prefix="friday-unix-mode-report-") as tmp:
        target = Path(tmp, "open.txt")
        target.write_text("x", encoding="utf-8")
        target.chmod(0o666)
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if not result.get("worldWritable"):
            raise RuntimeError(result)
        return {"ok": True, "worldWritable": len(result["worldWritable"])}

