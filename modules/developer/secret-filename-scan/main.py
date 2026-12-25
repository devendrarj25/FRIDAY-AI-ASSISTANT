"""Flag filenames that look like secrets (.pem, .key, id_rsa, credentials, .p12, wallet.dat) — names only, never file contents. Read-only."""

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


_NEEDLES = (".pem", ".key", ".p12", ".pfx", "id_rsa", "id_ed25519", "credentials", "wallet.dat", "htpasswd")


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
        lower = path.name.lower()
        reason = next((n for n in _NEEDLES if n in lower), None)
        if not reason:
            continue
        hits.append({"path": str(path.relative_to(root)).replace("\\", "/"), "reason": reason})
    return {"ok": True, "folder": folder, "suspects": hits, "count": len(hits)}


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
    with tempfile.TemporaryDirectory(prefix="friday-secret-filename-scan-") as tmp:
        Path(tmp, "id_rsa").write_text("not-a-real-key", encoding="utf-8")
        Path(tmp, "readme.md").write_text("hi", encoding="utf-8")
        result = asyncio.run(run(_LocalTools(tmp), folder="."))
        if result.get("count") != 1 or result["suspects"][0]["reason"] != "id_rsa":
            raise RuntimeError(result)
        return {"ok": True, "count": result["count"]}

