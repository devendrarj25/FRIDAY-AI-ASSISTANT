"""Try UTF-8 strict decode on text-looking files and list those that fail. Read-only."""

from __future__ import annotations

import asyncio
import tempfile

from pathlib import Path

from friday_kit import iter_paths as _iter_paths, file_bytes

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


_TEXT = {".py", ".ts", ".js", ".json", ".md", ".txt", ".yml", ".yaml", ".toml", ".css", ".html", ".csv"}


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    bad = []
    checked = 0
    for path in _iter_paths(root, files_only=True):
        if path.suffix.lower() not in _TEXT:
            continue
        raw = file_bytes(path)
        if raw is None:
            continue
        checked += 1
        try:
            raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            bad.append({"path": str(path.relative_to(root)).replace("\\", "/"), "error": str(exc)})
    return {"ok": True, "folder": folder, "checked": checked, "invalid": bad, "invalidCount": len(bad)}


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
    with tempfile.TemporaryDirectory(prefix="friday-utf8-check-") as tmp:
        Path(tmp, "good.txt").write_bytes(b"hello")
        Path(tmp, "bad.txt").write_bytes(b"caf\xe9")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if result.get("invalidCount") != 1 or result["invalid"][0]["path"] != "bad.txt":
            raise RuntimeError(result)
        return {"ok": True, "invalidCount": result["invalidCount"]}

