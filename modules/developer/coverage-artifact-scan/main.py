"""Find coverage artifacts (.coverage, coverage.xml, lcov.info, htmlcov/) by name. Read-only; does not parse coverage percentages as truth."""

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


_FILES = {".coverage", "coverage.xml", "coverage.json", "lcov.info", "cobertura.xml"}


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    artifacts = []
    for path in _iter_paths(root, files_only=False):
        name = path.name
        rel = str(path.relative_to(root)).replace("\\", "/")
        if name in _FILES or name == "htmlcov" and path.is_dir():
            artifacts.append({"path": rel, "kind": "dir" if path.is_dir() else "file", "bytes": path.stat().st_size if path.is_file() else None})
    return {"ok": True, "folder": folder, "artifacts": artifacts, "count": len(artifacts)}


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
    with tempfile.TemporaryDirectory(prefix="friday-coverage-artifact-scan-") as tmp:
        Path(tmp, "coverage.xml").write_text("<coverage/>", encoding="utf-8")
        (Path(tmp) / "htmlcov").mkdir()
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        names = {item["path"] for item in result["artifacts"]}
        if names != {"coverage.xml", "htmlcov"}:
            raise RuntimeError(result)
        return {"ok": True, "count": result["count"]}

