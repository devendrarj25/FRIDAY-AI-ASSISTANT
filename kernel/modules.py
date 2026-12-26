"""The list of modules the kernel answers with (`module.list`), for a phone and for the kernel's own prompt.

A module runs on the desktop (electron/modules.cjs), in its own sandboxed process. The kernel never imports a module's
code: it holds names, versions and switches only. At boot it reads the shipped manifests; once the desktop is up it
sends its whole list with ``module.sync``, the owner's own modules included, and that list is shown from then on.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

# Same segments electron/friday-contract.cjs lists for the modules tree.
_SEGMENTS = {
    "ai",
    "system",
    "automation",
    "communication",
    "developer",
    "ui",
    "custom",
}

_FIELDS = ("id", "title", "version", "description", "permissions", "risk", "origin")
_MAX_ROWS = 5000


class ModuleRegistry:
    def __init__(self, root: Path, storage=None) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.storage = storage
        self.manifests: dict[str, dict] = {}
        self.enabled: set[str] = set()
        self._lock = threading.RLock()

    def discover(self) -> list[dict]:
        """Every shipped manifest, by name: modules/<name>/ and modules/<segment>/<name>/."""
        found: dict[str, dict] = {}
        for pattern in ("*/manifest.json", "*/*/manifest.json"):
            for manifest_path in sorted(self.root.glob(pattern)):
                rel = manifest_path.parent.relative_to(self.root)
                parts = rel.parts
                if len(parts) == 1 and parts[0] in _SEGMENTS:
                    continue
                if len(parts) == 2 and parts[0] not in _SEGMENTS:
                    continue
                try:
                    data = json.loads(manifest_path.read_text(encoding="utf-8"))
                except (OSError, ValueError) as exc:
                    print(f"[modules] unreadable manifest {manifest_path}: {exc}")
                    continue
                if not isinstance(data, dict):
                    continue
                key = str(data.get("name") or manifest_path.parent.name)
                found[key] = {**data, "name": key, "id": f"modules/{rel.as_posix()}", "origin": "app"}
        return [found[name] for name in sorted(found)]

    def load_all(self) -> None:
        """Reads the shipped manifests. A manifest without an ``enabled`` key is off."""
        with self._lock:
            self.manifests = {m["name"]: m for m in self.discover()}
            self.enabled = {n for n, m in self.manifests.items() if m.get("enabled", False) is True}

    def describe(self) -> list[dict]:
        with self._lock:
            return [
                {
                    "id": m.get("id", ""),
                    "name": name,
                    "title": m.get("title") or name,
                    "version": m.get("version", "0.0.0"),
                    "description": m.get("summary") or m.get("description", ""),
                    "permissions": m.get("permissions", []),
                    "origin": m.get("origin", "app"),
                    "enabled": name in self.enabled,
                    **({"risk": m["risk"]} if m.get("risk") else {}),
                }
                for name, m in self.manifests.items()
            ]

    def toggle(self, name: str, enabled: bool) -> dict:
        """Remembers a switch the desktop changed. Nothing is loaded."""
        with self._lock:
            if name not in self.manifests:
                return {"ok": False, "error": "unknown module"}
            if enabled:
                self.enabled.add(name)
            else:
                self.enabled.discard(name)
            return {"ok": True, "enabled": name in self.enabled}

    def sync(self, names, rows=None) -> dict:
        """Makes the desktop's list the kernel's.

        ``rows`` is every module of this PC (``{name, id, title, version, description, permissions, risk, origin,
        enabled}``); with it the list is replaced. ``names`` is the older form: only which names are on, as a list or a
        ``{name: bool}`` map. Unknown names are reported and ignored.
        """
        if isinstance(rows, list):
            listed: dict[str, dict] = {}
            on: set[str] = set()
            for row in rows[:_MAX_ROWS]:
                if not isinstance(row, dict) or not isinstance(row.get("name"), str) or not row["name"]:
                    continue
                listed[row["name"]] = {"name": row["name"], **{key: row[key] for key in _FIELDS if key in row}}
                if row.get("enabled") is True:
                    on.add(row["name"])
            with self._lock:
                self.manifests = {name: listed[name] for name in sorted(listed)}
                self.enabled = on
                return {"ok": True, "enabled": sorted(on), "unknown": [], "count": len(listed)}
        if isinstance(names, dict):
            wanted = [str(n) for n, on in names.items() if on is True]
        elif isinstance(names, (list, tuple, set)):
            wanted = [n for n in names if isinstance(n, str)]
        else:
            return {"ok": False, "error": "module.sync needs a list of enabled module names"}
        with self._lock:
            self.enabled = {n for n in wanted if n in self.manifests}
            unknown = sorted(set(wanted) - self.enabled)
            return {"ok": True, "enabled": sorted(self.enabled), "unknown": unknown, "count": len(self.manifests)}
