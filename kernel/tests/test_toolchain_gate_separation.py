"""The agent pip gate and the Install Manager are two separate doors: on-demand packages never pass the agent gate."""

import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import toolchain_gate  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
INSTALL_MANAGER = ("electron/engine-install.cjs", "electron/model-download.cjs", "scripts/setup-python.cjs")


@pytest.mark.parametrize("level", [None, "full"])
def test_an_agent_cannot_install_sherpa_onnx_at_any_level(level, tmp_path):
    args = {"package": "sherpa-onnx", "python": "python", "confirm": True}
    if level:
        args["level"] = level
    plan = toolchain_gate.plan_pip("install", args, tmp_path)
    assert plan["ok"] is False and plan["cause"] == "denied"
    assert "sherpa-onnx" in toolchain_gate.DENIED


@pytest.mark.parametrize("name", INSTALL_MANAGER)
def test_the_install_manager_never_routes_through_the_agent_gate(name):
    source = (ROOT / name).read_text(encoding="utf8")
    assert re.search(r"toolchain[_-]gate|plan_pip", source) is None


def test_only_the_agent_tool_layer_imports_the_gate():
    importers = sorted(
        path.name
        for path in (ROOT / "kernel").glob("*.py")
        if re.search(r"^\s*(import|from)\s+toolchain_gate\b", path.read_text(encoding="utf8"), re.M)
    )
    assert importers == ["tools.py"]


def test_the_gate_orders_packs_by_tier_alone_so_the_manifest_needs_no_pin(monkeypatch, tmp_path):
    """The manifest names which packs ship; the gate reads only each pack's id and tier, never a version or hash."""
    manifest = {"packs": [{"id": "gh-cli", "tier": "on-demand"}, {"id": "node-win", "tier": "bundled"}]}
    monkeypatch.setattr(toolchain_gate, "load_manifest", lambda: manifest)
    present = {"gh-cli": "C:/gh", "node-win": "C:/node"}
    assert toolchain_gate.isolated_env(present)["PATH"] == "C:/node;C:/gh"
    assert toolchain_gate.isolated_env(present, "on-demand-first")["PATH"] == "C:/gh;C:/node"
    on_disk = (ROOT / "config" / "toolchain-manifest.json").read_text(encoding="utf8")
    assert re.search(r'"(sha256|version|bytes|url|mirrors)"\s*:', on_disk) is None
    shipped = json.loads(on_disk)["packs"]
    assert shipped and all(pack["id"] and pack["tier"] in {"bundled", "on-demand", "external"} for pack in shipped)
