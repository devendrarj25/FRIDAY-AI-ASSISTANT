"""Modules: the kernel reads manifests only at boot, imports on the first call, and drops idle code."""

from __future__ import annotations

import builtins
import importlib
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import capability_ttl  # noqa: E402

# The repository root also has a `modules` folder; the kernel module is named through importlib so it is the one meant.
ModuleRegistry = importlib.import_module("modules").ModuleRegistry

ENTRY = (
    "import builtins\n"
    "builtins.__dict__.setdefault('_friday_loads', []).append(__name__)\n\n"
    "def run():\n    return 'ran'\n"
)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def make(tmp_path: Path, **manifests):
    for name, extra in manifests.items():
        folder = tmp_path / "developer" / name
        folder.mkdir(parents=True)
        (folder / "manifest.json").write_text(
            json.dumps({"name": name, "version": "1.0.0", "entry": "main.py", **extra}), encoding="utf-8"
        )
        (folder / "main.py").write_text(ENTRY, encoding="utf-8")
    registry = ModuleRegistry(tmp_path, storage=None, clock=Clock())
    registry.load_all()
    return registry


@pytest.fixture(autouse=True)
def _loads(monkeypatch):
    monkeypatch.setattr(builtins, "_friday_loads", [], raising=False)
    monkeypatch.delenv("FRIDAY_CAPABILITY_TTL_SCALE", raising=False)
    monkeypatch.setattr(capability_ttl, "_PATH", Path("/nonexistent/capability-ttl.json"))
    yield


def loads() -> list[str]:
    return list(getattr(builtins, "_friday_loads"))  # noqa: B009


def test_boot_registers_manifests_and_imports_nothing(tmp_path):
    registry = make(tmp_path, a={"enabled": True}, b={}, c={"enabled": False})
    assert loads() == []
    assert registry.loaded == {}
    rows = {row["name"]: row for row in registry.describe()}
    assert rows["a"]["enabled"] is True and rows["a"]["loaded"] is False
    assert rows["b"]["enabled"] is False  # a manifest without the key is off
    assert rows["c"]["enabled"] is False


def test_the_first_call_loads_once_and_a_disabled_module_never_loads(tmp_path):
    registry = make(tmp_path, a={"enabled": True}, b={})
    assert registry.call("a", "run") == "ran"
    assert registry.call("a", "run") == "ran"
    assert loads() == ["friday_module_a"]
    with pytest.raises(PermissionError):
        registry.call("b", "run")
    with pytest.raises(KeyError):
        registry.call("zzz", "run")
    with pytest.raises(AttributeError):
        registry.call("a", "_private")
    assert loads() == ["friday_module_a"]


def test_toggle_loads_on_and_unloads_off_and_a_broken_module_stays_off(tmp_path):
    registry = make(tmp_path, a={}, broken={})
    (tmp_path / "developer" / "broken" / "main.py").write_text("raise RuntimeError('boom')\n", encoding="utf-8")
    assert registry.toggle("a", True) == {"ok": True, "enabled": True, "loaded": True}
    assert registry.toggle("a", False) == {"ok": True, "enabled": False, "loaded": False}
    bad = registry.toggle("broken", True)
    assert bad["ok"] is False and bad["enabled"] is False and "boom" in bad["error"]
    assert registry.toggle("nope", True) == {"ok": False, "error": "unknown module"}


def test_sync_replaces_the_enabled_set_without_importing(tmp_path):
    registry = make(tmp_path, a={}, b={}, c={})
    registry.toggle("c", True)
    before = loads()
    out = registry.sync(["a", "b", "ghost"])
    assert out["ok"] and out["enabled"] == ["a", "b"] and out["unknown"] == ["ghost"]
    assert out["unloaded"] == ["c"] and out["loaded"] == []
    assert loads() == before
    assert registry.sync({"a": True, "b": False})["enabled"] == ["a"]
    assert registry.sync("a")["ok"] is False
    assert registry.sync([])["enabled"] == []


def test_idle_modules_are_dropped_and_load_again_on_the_next_call(tmp_path):
    registry = make(tmp_path, a={"enabled": True}, b={"enabled": True})
    clock = registry._clock
    registry.call("a", "run")
    clock.now += 100
    registry.call("b", "run")
    clock.now += 30  # a idle 130 s (past 120), b idle 30 s
    assert registry.sweep() == ["a"]
    assert sorted(registry.loaded) == ["b"]
    assert "friday_module_a" not in sys.modules
    assert registry.describe()[0]["enabled"] is True  # still enabled, only unloaded
    registry.call("a", "run")
    assert loads().count("friday_module_a") == 2


def test_the_shared_table_and_the_tier_scale_set_the_idle_time(tmp_path, monkeypatch):
    table = tmp_path / "ttl.json"
    table.write_text(json.dumps({"kernel": {"moduleIdleSec": 10}}), encoding="utf-8")
    monkeypatch.setattr(capability_ttl, "_PATH", table)
    registry = make(tmp_path / "m", a={"enabled": True})
    registry.call("a", "run")
    registry._clock.now += 11
    assert registry.sweep() == ["a"]
    monkeypatch.setenv("FRIDAY_CAPABILITY_TTL_SCALE", "0")
    registry.call("a", "run")
    assert registry.sweep() == ["a"]  # pressure: scale 0 releases at the next sweep


def test_a_bad_manifest_does_not_stop_the_others(tmp_path):
    registry = make(tmp_path, a={"enabled": True})
    broken = tmp_path / "developer" / "bad"
    broken.mkdir(parents=True)
    (broken / "manifest.json").write_text("{not json", encoding="utf-8")
    registry.load_all()
    assert [row["name"] for row in registry.describe()] == ["a"]
