"""The owner's Tools switches reach the kernel: `tool.sync_state` writes the `tool_state` table, describe, shortlist
and model_schemas follow it, `tool.exec` refuses a tool the owner turned off, and with no rows the defaults are
unchanged (safe and write tools on, exec tools off)."""

from __future__ import annotations

import asyncio
import importlib
import os
import sys
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

_root = Path(tempfile.mkdtemp(prefix="friday-toolstate-"))
os.environ.setdefault("FRIDAY_DATA_DIR", str(_root / "data"))
os.environ.setdefault("FRIDAY_WORKSPACE_ROOT", str(_root))
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402
from db import Storage  # noqa: E402

_tools = importlib.import_module("tools")
MODEL_TOOL_PARAMS: dict = _tools.MODEL_TOOL_PARAMS
RISK: dict = _tools.RISK
ToolRegistry = _tools.ToolRegistry
wire_name = _tools.wire_name


@pytest.fixture
def storage(tmp_path):
    store = Storage(tmp_path / "data" / "friday.db")
    store.migrate()
    yield store
    store.close()


@pytest.fixture
def registry(storage, tmp_path):
    return ToolRegistry(storage, tmp_path / "workspace")


@pytest.fixture
def kernel(storage, tmp_path, monkeypatch):
    """Point main's dispatch at a fresh store and a registry over a temporary workspace."""
    workspace = tmp_path / "ws"
    (workspace / "notes").mkdir(parents=True)
    (workspace / "notes" / "a.txt").write_text("hello", encoding="utf-8")
    monkeypatch.setattr(main, "storage", storage)
    monkeypatch.setattr(main, "tools", ToolRegistry(storage, workspace))
    return storage


def call(method: str, params: dict | None = None) -> dict:
    async def send(*_args, **_kwargs):
        return None

    return asyncio.run(main.dispatch(method, params or {}, send))


def _describe(registry: ToolRegistry) -> dict[str, bool]:
    return {row["name"]: row["enabled"] for row in registry.describe()}


def _schema_names(registry: ToolRegistry) -> set[str]:
    return {item["function"]["name"] for item in registry.model_schemas()}


# --- defaults with no rows ----------------------------------------------------------------------------------------


def test_no_rows_keep_todays_defaults(storage, registry):
    assert storage.enabled_tools() == {}
    described = _describe(registry)
    assert set(described) == set(RISK)
    for name, risk in RISK.items():
        assert described[name] is (risk != "exec"), name
    schemas = _schema_names(registry)
    for name in MODEL_TOOL_PARAMS:
        assert (wire_name(name) in schemas) is (RISK.get(name) != "exec"), name


# --- sync writes --------------------------------------------------------------------------------------------------


def test_set_tool_state_upserts_known_names_and_ignores_the_rest(storage):
    result = storage.set_tool_state({"fs.list": False, "fs.read": True}, frozenset(RISK))
    assert result == {"ok": True, "applied": 2, "cleared": 0, "ignored": []}
    assert storage.enabled_tools() == {"fs.list": False, "fs.read": True}

    # A later push overwrites a row and leaves names it does not send alone.
    storage.set_tool_state({"fs.list": True}, frozenset(RISK))
    assert storage.enabled_tools() == {"fs.list": True, "fs.read": True}

    # Unknown names and non-boolean values are never stored.
    result = storage.set_tool_state(
        {"not.a.tool": False, "fs.read": "no", "fs.find": 0, "bogus.tool": None}, frozenset(RISK)
    )
    assert result["applied"] == 0 and result["cleared"] == 0
    assert result["ignored"] == ["bogus.tool", "fs.find", "fs.read", "not.a.tool"]
    assert storage.enabled_tools() == {"fs.list": True, "fs.read": True}


def test_set_tool_state_none_returns_a_tool_to_its_default(storage, registry):
    """The desktop sends null for "off only by default": an exec tool the owner turned on and then off again must go
    back to off, never stay on because its row was left behind."""
    storage.set_tool_state({"shell.cmd": True, "fs.list": False}, frozenset(RISK))
    assert _describe(registry)["shell.cmd"] is True

    result = storage.set_tool_state({"shell.cmd": None, "fs.list": None, "fs.info": None}, frozenset(RISK))
    assert result == {"ok": True, "applied": 0, "cleared": 3, "ignored": []}
    assert storage.enabled_tools() == {}
    described = _describe(registry)
    assert described["shell.cmd"] is False
    assert described["fs.list"] is True
    assert "shell.cmd" not in {row["name"] for row in registry.shortlist("run a shell command")}


def test_set_tool_state_tolerates_a_non_dict(storage):
    assert storage.set_tool_state(None, frozenset(RISK))["applied"] == 0  # type: ignore[arg-type]
    assert storage.set_tool_state(["fs.list"], frozenset(RISK))["applied"] == 0  # type: ignore[arg-type]
    assert storage.enabled_tools() == {}


def test_set_tool_state_survives_a_reopen(tmp_path):
    path = tmp_path / "data" / "friday.db"
    first = Storage(path)
    first.migrate()
    first.set_tool_state({"fs.list": False}, frozenset(RISK))
    first.close()
    second = Storage(path)
    second.migrate()
    try:
        assert second.enabled_tools() == {"fs.list": False}
    finally:
        second.close()


def test_dispatch_sync_state_writes_through_the_kernel(kernel):
    result = call("tool.sync_state", {"states": {"fs.list": False, "shell.cmd": True, "bogus.tool": True}})
    assert result["ok"] is True and result["applied"] == 2 and result["ignored"] == ["bogus.tool"]
    assert kernel.enabled_tools() == {"fs.list": False, "shell.cmd": True}
    listed = {row["name"]: row["enabled"] for row in call("tool.list")["tools"]}
    assert listed["fs.list"] is False
    assert listed["shell.cmd"] is True
    assert call("tool.sync_state", {})["applied"] == 0
    # The desktop's null (kernel default) clears the owner's earlier "on" for an exec tool.
    cleared = call("tool.sync_state", {"states": {"shell.cmd": None}})
    assert cleared["cleared"] == 1
    assert kernel.enabled_tools() == {"fs.list": False}
    assert {row["name"]: row["enabled"] for row in call("tool.list")["tools"]}["shell.cmd"] is False


# --- describe, shortlist and model_schemas follow the switches ----------------------------------------------------


def test_describe_shortlist_and_schemas_follow_an_owner_off(storage, registry):
    assert "fs.list" in {tool["name"] for tool in registry.shortlist("list the folder files")}
    assert wire_name("fs.list") in _schema_names(registry)

    storage.set_tool_state({"fs.list": False}, frozenset(RISK))

    assert _describe(registry)["fs.list"] is False
    assert "fs.list" not in {tool["name"] for tool in registry.shortlist("list the folder files")}
    assert wire_name("fs.list") not in _schema_names(registry)
    # Every other tool keeps its default.
    for name, risk in RISK.items():
        if name != "fs.list":
            assert _describe(registry)[name] is (risk != "exec"), name


def test_an_owner_on_reaches_the_planner_but_never_skips_approval(storage, registry):
    # An exec tool is off by default; the owner's on shows it to the planner.
    assert _describe(registry)["shell.cmd"] is False
    storage.set_tool_state({"shell.cmd": True}, frozenset(RISK))
    assert _describe(registry)["shell.cmd"] is True
    # A model-callable write tool stays in the schemas when on, and a model still may only run read-only tools:
    # the owner's switch is never an approval.
    write_name = next(name for name in MODEL_TOOL_PARAMS if RISK.get(name) == "write")
    storage.set_tool_state({write_name: True}, frozenset(RISK))
    assert wire_name(write_name) in _schema_names(registry)
    result = asyncio.run(registry.execute_for_model(wire_name(write_name), {}))
    assert result["ok"] is False and "approval" in result["error"]
    storage.set_tool_state({write_name: False}, frozenset(RISK))
    assert wire_name(write_name) not in _schema_names(registry)


# --- tool.exec refuses an explicit off ----------------------------------------------------------------------------


def test_tool_exec_refuses_a_tool_turned_off(kernel):
    ran = call("tool.exec", {"name": "fs.list", "args": {"path": "notes"}})
    assert ran.get("disabled") is not True and ran.get("ok") is True, ran

    call("tool.sync_state", {"states": {"fs.list": False}})
    refused = call("tool.exec", {"name": "fs.list", "args": {"path": "notes"}})
    assert refused == {"ok": False, "error": "Turned off in Tools", "disabled": True}

    call("tool.sync_state", {"states": {"fs.list": True}})
    again = call("tool.exec", {"name": "fs.list", "args": {"path": "notes"}})
    assert again.get("ok") is True, again


def test_tool_exec_without_a_row_still_needs_the_signed_token(kernel):
    # No row: the default path is unchanged, so a write tool reaches the authority check and is refused unsigned.
    result = call("tool.exec", {"name": "fs.write", "args": {"path": "notes/b.txt", "content": "x"}})
    assert result.get("ok") is False and result.get("disabled") is not True
    assert not (Path(main.tools.workspace) / "notes" / "b.txt").exists()


def test_an_owner_on_does_not_replace_the_token(kernel):
    call("tool.sync_state", {"states": {"fs.write": True}})
    result = call("tool.exec", {"name": "fs.write", "args": {"path": "notes/b.txt", "content": "x"}})
    assert result.get("ok") is False and result.get("disabled") is not True
    assert not (Path(main.tools.workspace) / "notes" / "b.txt").exists()
