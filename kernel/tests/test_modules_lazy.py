"""Modules: the kernel holds the list only. It reads manifests, takes the desktop's list and imports nothing."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# The repository root also has a `modules` folder; the kernel module is named through importlib so it is the one meant.
modules = importlib.import_module("modules")


def make(tmp_path: Path, **manifests):
    for name, extra in manifests.items():
        folder = tmp_path / "developer" / name
        folder.mkdir(parents=True)
        (folder / "manifest.json").write_text(
            json.dumps({"name": name, "version": "1.0.0", "entry": "main.py", **extra}), encoding="utf-8"
        )
        # Code that would be seen at once if anything imported it.
        (folder / "main.py").write_text("raise RuntimeError('the kernel ran module code')\n", encoding="utf-8")
    registry = modules.ModuleRegistry(tmp_path)
    registry.load_all()
    return registry


def test_boot_reads_manifests_only(tmp_path):
    registry = make(tmp_path, a={"enabled": True, "summary": "Does a."}, b={}, c={"enabled": False})
    rows = {row["name"]: row for row in registry.describe()}
    assert rows["a"]["enabled"] is True and rows["a"]["description"] == "Does a."
    assert rows["a"]["id"] == "modules/developer/a" and rows["a"]["origin"] == "app"
    assert rows["b"]["enabled"] is False  # a manifest without the key is off
    assert rows["c"]["enabled"] is False


def test_toggle_only_remembers_the_switch(tmp_path):
    registry = make(tmp_path, a={})
    before = set(sys.modules)
    assert registry.toggle("a", True) == {"ok": True, "enabled": True}
    assert registry.toggle("a", False) == {"ok": True, "enabled": False}
    assert registry.toggle("nope", True) == {"ok": False, "error": "unknown module"}
    assert not [name for name in set(sys.modules) - before if "friday_module" in name]
    source = Path(str(modules.__file__)).read_text(encoding="utf-8")
    assert "exec_module" not in source and "importlib" not in source


def test_the_desktop_list_replaces_the_shipped_one(tmp_path):
    registry = make(tmp_path, a={"enabled": True}, b={})
    out = registry.sync(
        ["b", "notes"],
        [
            {"name": "b", "id": "modules/developer/b", "enabled": True, "risk": "write", "secret": "x"},
            {
                "name": "notes",
                "id": "modules/custom/notes",
                "title": "My notes",
                "origin": "workspace",
                "enabled": True,
            },
            {"name": "a", "enabled": "yes"},
            {"name": ""},
            "junk",
        ],
    )
    assert out == {"ok": True, "enabled": ["b", "notes"], "unknown": [], "count": 3}
    rows = {row["name"]: row for row in registry.describe()}
    # The owner's own module is in the list a phone reads, by its title.
    assert rows["notes"]["title"] == "My notes" and rows["notes"]["origin"] == "workspace"
    assert rows["b"]["risk"] == "write" and "secret" not in rows["b"]
    assert rows["a"]["enabled"] is False  # only a real true turns one on
    assert registry.toggle("notes", False) == {"ok": True, "enabled": False}


def test_sync_by_name_replaces_the_enabled_set(tmp_path):
    registry = make(tmp_path, a={}, b={}, c={})
    registry.toggle("c", True)
    out = registry.sync(["a", "b", "ghost"])
    assert out["ok"] and out["enabled"] == ["a", "b"] and out["unknown"] == ["ghost"]
    assert registry.sync({"a": True, "b": False})["enabled"] == ["a"]
    assert registry.sync("a")["ok"] is False
    assert registry.sync([])["enabled"] == []


def test_a_bad_manifest_does_not_stop_the_others(tmp_path):
    registry = make(tmp_path, a={"enabled": True})
    broken = tmp_path / "developer" / "bad"
    broken.mkdir(parents=True)
    (broken / "manifest.json").write_text("{not json", encoding="utf-8")
    registry.load_all()
    assert [row["name"] for row in registry.describe()] == ["a"]
