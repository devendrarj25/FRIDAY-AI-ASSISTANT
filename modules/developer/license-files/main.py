"""Find LICENSE/LICENCE/COPYING/NOTICE files and classify a short SPDX-ish hint from the first lines (MIT, Apache-2.0, GPL, BSD, UNLICENSED). Read-only."""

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


_HINTS = (
    ("MIT License", "MIT"),
    ("Apache License", "Apache-2.0"),
    ("GNU GENERAL PUBLIC LICENSE", "GPL"),
    ("BSD ", "BSD"),
    ("UNLICENSED", "UNLICENSED"),
    ("ISC License", "ISC"),
)


async def run(tools, folder: str = ".") -> dict:

    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    if "entries" not in listing:
        return {"ok": False, "error": "path is a file — pass a folder"}
    root = _resolve(tools, listing, folder)
    if root is None or not root.is_dir():
        return {"ok": False, "error": f"folder not found: {folder}"}

    names = {"license", "licence", "copying", "notice", "license.md", "licence.md", "license.txt"}
    found = []
    for path in _iter_paths(root, files_only=True):
        if path.name.lower() not in names and not path.name.upper().startswith("LICENSE"):
            continue
        rel = str(path.relative_to(root)).replace("\\", "/")
        got = await tools.execute("fs.read", {"path": f"{folder.rstrip('/\\')}/{rel}"})
        head = str(got.get("content") or "")[:800]
        spdx = "unknown"
        for needle, label in _HINTS:
            if needle.lower() in head.lower():
                spdx = label
                break
        found.append({"path": rel, "hint": spdx, "bytes": path.stat().st_size})
    return {"ok": True, "folder": folder, "licenses": found, "count": len(found)}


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
    with tempfile.TemporaryDirectory(prefix="friday-license-files-") as tmp:
        Path(tmp, "LICENSE").write_text("MIT License\n\nCopyright (c) 2026\n", encoding="utf-8")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if result["licenses"][0]["hint"] != "MIT":
            raise RuntimeError(result)
        return {"ok": True, "hint": result["licenses"][0]["hint"]}

