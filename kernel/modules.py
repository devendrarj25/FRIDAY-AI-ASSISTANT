"""Manifest-based module loader.

Each module lives in modules/<name>/ (repo-import convention) or
modules/<segment>/<name>/ (capability-tree segments) with a manifest.json:
{ "name", "version", "description", "permissions": [...], "entry": "main.py" }
A module never gets tools beyond the permissions it declares.

Nothing runs at boot: the registry reads manifests only. A module's code is imported the first time it is called or
switched on, and dropped again after it has sat idle (``capability_ttl.idle_seconds("module", 120)``), so the number of
installed modules never decides how much memory the kernel holds. A manifest without an ``enabled`` key is off. The
desktop, which owns the enabled set (capabilities.json), sends it with ``module.sync`` after the kernel is ready.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import threading
import time
from pathlib import Path

import capability_ttl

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


_MODULE_IDLE_S = 120.0


class ModuleRegistry:
    def __init__(self, root: Path, storage, clock=time.monotonic) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.storage = storage
        self.loaded: dict[str, object] = {}
        self.manifests: dict[str, dict] = {}
        self.enabled: set[str] = set()
        self.last_used: dict[str, float] = {}
        self._clock = clock
        self._lock = threading.RLock()

    def discover(self) -> list[dict]:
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
                data["_dir"] = str(manifest_path.parent)
                key = str(data.get("name") or manifest_path.parent.name)
                data["name"] = key
                found[key] = data
        return [found[name] for name in sorted(found)]

    def load_all(self) -> None:
        """Register every manifest. No module code runs here; a module loads on its first call."""
        with self._lock:
            self.manifests = {m["name"]: m for m in self.discover()}
            self.enabled = {n for n, m in self.manifests.items() if m.get("enabled", False) is True}
            for name in [n for n in self.loaded if n not in self.manifests]:
                self._unload(name)

    def _load(self, manifest: dict) -> None:
        entry = Path(manifest["_dir"]) / manifest.get("entry", "main.py")
        spec = importlib.util.spec_from_file_location(f"friday_module_{manifest['name']}", entry)
        if spec is None or spec.loader is None:
            raise RuntimeError("bad module entry")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        if hasattr(module, "register"):
            module.register(manifest)
        self.loaded[manifest["name"]] = module
        self.last_used[manifest["name"]] = self._clock()

    def _unload(self, name: str) -> bool:
        gone = self.loaded.pop(name, None) is not None
        self.last_used.pop(name, None)
        sys.modules.pop(f"friday_module_{name}", None)
        return gone

    def ensure_loaded(self, name: str) -> object:
        """The module's code, imported now when it is not yet. Only an enabled, known module loads."""
        with self._lock:
            manifest = self.manifests.get(name)
            if manifest is None:
                raise KeyError(f"unknown module {name}")
            if name not in self.enabled:
                raise PermissionError(f"module {name} is not enabled")
            if name not in self.loaded:
                self._load(manifest)
            self.last_used[name] = self._clock()
            return self.loaded[name]

    def call(self, name: str, function: str, *args, **kwargs):
        """Run ``function`` of an enabled module, loading it on this first call."""
        module = self.ensure_loaded(name)
        target = getattr(module, function, None)
        if not callable(target) or function.startswith("_"):
            raise AttributeError(f"module {name} has no function {function}")
        return target(*args, **kwargs)

    def sweep(self, now: float | None = None) -> list[str]:
        """Drop every loaded module idle past its time; the names released (a later call loads it again)."""
        limit = capability_ttl.idle_seconds("module", _MODULE_IDLE_S)
        moment = self._clock() if now is None else now
        with self._lock:
            idle = [n for n in list(self.loaded) if moment - self.last_used.get(n, moment) >= limit]
            for name in idle:
                self._unload(name)
        return idle

    def describe(self) -> list[dict]:
        self.sweep()
        with self._lock:
            return [
                {
                    "name": m["name"],
                    "version": m.get("version", "0.0.0"),
                    "description": m.get("description", ""),
                    "permissions": m.get("permissions", []),
                    "enabled": m["name"] in self.enabled,
                    "loaded": m["name"] in self.loaded,
                    "entry": str(Path(m["_dir"]).name + "/" + m.get("entry", "main.py")),
                }
                for m in self.manifests.values()
            ]

    def toggle(self, name: str, enabled: bool) -> dict:
        with self._lock:
            manifest = self.manifests.get(name)
            if manifest is None:
                return {"ok": False, "error": "unknown module"}
            if enabled:
                self.enabled.add(name)
                if name not in self.loaded:
                    try:
                        self._load(manifest)
                    except Exception as exc:  # noqa: BLE001 — reported to the desktop, never raised
                        self.enabled.discard(name)
                        return {"ok": False, "enabled": False, "loaded": False, "error": f"failed to load: {exc}"}
            else:
                self.enabled.discard(name)
                self._unload(name)
            return {"ok": True, "enabled": name in self.enabled, "loaded": name in self.loaded}

    def sync(self, names) -> dict:
        """Make the desktop's enabled set the kernel's. Nothing is imported; a module loads on its first call.

        ``names`` is a list of module names (or a ``{name: bool}`` map). Unknown names are reported and ignored; a
        module that is no longer in the set is unloaded at once.
        """
        if isinstance(names, dict):
            wanted = [str(n) for n, on in names.items() if on is True]
        elif isinstance(names, (list, tuple, set)):
            wanted = [n for n in names if isinstance(n, str)]
        else:
            return {"ok": False, "error": "module.sync needs a list of enabled module names"}
        with self._lock:
            known = [n for n in wanted if n in self.manifests]
            unknown = sorted(set(wanted) - set(known))
            self.enabled = set(known)
            unloaded = [n for n in list(self.loaded) if n not in self.enabled]
            for name in unloaded:
                self._unload(name)
            return {
                "ok": True,
                "enabled": sorted(self.enabled),
                "unknown": unknown,
                "unloaded": sorted(unloaded),
                "loaded": sorted(self.loaded),
            }
