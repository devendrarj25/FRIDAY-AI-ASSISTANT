"""A model-requested tool that never returns must not stall the first chat token."""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from router import MODEL_TOOL_BUDGET_SECONDS, MODEL_TOOL_TIMEOUT_SECONDS, ModelRouter


class Store:
    def models(self):
        return []


class SlowTools:
    async def execute_for_model(self, name, args):
        await asyncio.sleep(30)
        return {"ok": True, "name": name}


class InstantTools:
    async def execute_for_model(self, name, args):
        return {"ok": True, "name": name}


def test_tool_deadlines_are_well_under_the_140s_watchdog():
    assert 1.0 <= MODEL_TOOL_TIMEOUT_SECONDS <= 15.0
    assert 5.0 <= MODEL_TOOL_BUDGET_SECONDS <= 40.0
    assert MODEL_TOOL_BUDGET_SECONDS + MODEL_TOOL_TIMEOUT_SECONDS < 140.0


@pytest.mark.asyncio
async def test_a_hung_model_tool_fails_within_the_timeout():
    engine = ModelRouter(Store())
    engine.tools = SlowTools()
    started = time.perf_counter()
    payload = await engine._run_model_tool("bluetooth_scan", "{}")
    elapsed = time.perf_counter() - started
    body = json.loads(payload)
    assert elapsed < MODEL_TOOL_TIMEOUT_SECONDS + 2.0
    assert body["ok"] is False
    assert "timed out" in body["error"]


@pytest.mark.asyncio
async def test_an_already_spent_tool_budget_skips_remaining_calls():
    engine = ModelRouter(Store())
    engine.tools = InstantTools()
    spent = time.perf_counter() - (MODEL_TOOL_BUDGET_SECONDS + 1)
    payloads, exhausted = await engine._tool_payloads(
        [{"name": "network_discover", "arguments": "{}"}],
        spent,
    )
    assert exhausted is True
    body = json.loads(payloads[0])
    assert body["ok"] is False
    assert "budget" in body["error"]


def test_kernel_model_tools_do_not_include_web_search():
    from tools import MODEL_TOOL_PARAMS

    names = " ".join(MODEL_TOOL_PARAMS)
    assert "search" not in names
    assert "web" not in names
    assert "browser" not in names


class SwitchStore:
    def __init__(self, states=None, broken=False):
        self.states = states or {}
        self.broken = broken

    def enabled_tools(self):
        if self.broken:
            raise RuntimeError("database is locked")
        return dict(self.states)


class SwitchedTools(InstantTools):
    def __init__(self, storage):
        self.storage = storage
        self.ran: list[str] = []

    async def execute_for_model(self, name, args):
        self.ran.append(name)
        return {"ok": True, "name": name}


@pytest.mark.asyncio
async def test_a_model_cannot_run_a_tool_the_owner_turned_off_by_naming_it():
    engine = ModelRouter(Store())
    engine.tools = SwitchedTools(SwitchStore({"fs.list": False, "fs.read": True}))
    body = json.loads(await engine._run_model_tool("fs_list", "{}"))
    assert body == {"ok": False, "error": "Turned off in Tools", "disabled": True}
    assert json.loads(await engine._run_model_tool("fs.list", "{}"))["disabled"] is True
    # A tool that is on, or has no row (its kernel default), still runs.
    assert json.loads(await engine._run_model_tool("fs_read", "{}"))["ok"] is True
    assert json.loads(await engine._run_model_tool("network_discover", "{}"))["ok"] is True
    assert engine.tools.ran == ["fs_read", "network_discover"]


@pytest.mark.asyncio
async def test_unreadable_switches_fail_closed():
    engine = ModelRouter(Store())
    engine.tools = SwitchedTools(SwitchStore(broken=True))
    body = json.loads(await engine._run_model_tool("fs_list", "{}"))
    assert body["disabled"] is True
    assert engine.tools.ran == []


# ------------------------------------------------------------------ desktop client tools (tk__) under the same budget


def _desktop_catalog(n: int = 30) -> list[dict]:
    rows = [
        {
            "wire": f"tk__kit{i}__act{i}",
            "description": f"Action {i} of a toolkit for files and notes",
            "parameters": {"type": "object", "properties": {"text": {"type": "string"}}, "additionalProperties": False},
            "risk": "safe",
        }
        for i in range(n)
    ]
    rows.append(
        {
            "wire": "tk__weather__rain_check",
            "description": "Weather: will it rain at a place today or tomorrow",
            "phrases": ["will it rain", "barish hogi"],
            "risk": "safe",
        }
    )
    return rows


class SchemaTools(SwitchedTools):
    def model_schemas(self):
        return [
            {"type": "function", "function": {"name": "fs_read", "description": "Read files", "parameters": {}}},
            {"type": "function", "function": {"name": "fs_list", "description": "List files", "parameters": {}}},
        ]


@pytest.mark.asyncio
async def test_desktop_tools_join_the_model_tools_as_a_shortlist_under_the_unchanged_budget():
    import desktop_tools
    from router import DESKTOP_TOOL_LIMIT, FIT_TOOL_SHORTLIST, Model, fit_messages

    desktop_tools.sync(_desktop_catalog())
    try:
        engine = ModelRouter(Store())
        engine.tools = SchemaTools(SwitchStore())
        model = Model(id="m", label="m", provider="ollama", endpoint="http://127.0.0.1:11434")
        merged = engine._model_tools(model, intent="kal Jaipur me barish hogi? will it rain")
        names = [t["function"]["name"] for t in merged]
        desktop = [n for n in names if n.startswith("tk__")]
        # Never the whole catalogue: at most the per-turn cap, the best match first in score order.
        assert 1 <= len(desktop) <= DESKTOP_TOOL_LIMIT
        assert "tk__weather__rain_check" in desktop
        assert names[:2] == ["fs_read", "fs_list"]
        # No intent: no desktop tools at all.
        assert [t for t in engine._model_tools(model) if t["function"]["name"].startswith("tk__")] == []
        # A spoken turn is trimmed to the same shortlist as before; the merged list is no exception.
        msgs = [{"role": "user", "content": "will it rain in Jaipur"}]
        _, kept, _ = fit_messages(msgs, merged, 32768, spoken=True)
        assert len(kept) <= FIT_TOOL_SHORTLIST
        # A small window carries no tools at all.
        _, kept, _ = fit_messages(msgs, merged, 4096)
        assert kept == []
        # The budget estimate counts at most the per-turn cap of desktop tools, never the catalogue.
        whole = engine._tools_tokens()
        desktop_tools.sync(_desktop_catalog(300))
        assert engine._tools_tokens() == pytest.approx(whole, rel=0.2)
    finally:
        desktop_tools.sync([])


@pytest.mark.asyncio
async def test_a_tk_tool_runs_on_the_desktop_only_while_it_is_in_the_catalogue():
    import desktop_tools

    sent: list[dict] = []

    async def sender(frame):
        sent.append(frame)
        asyncio.get_running_loop().call_soon(
            desktop_tools.settle, frame["data"]["callId"], {"ok": True, "output": "Rain likely tomorrow"}
        )
        return 1

    desktop_tools.sync(_desktop_catalog(2))
    desktop_tools.set_sender(sender)
    try:
        engine = ModelRouter(Store())
        engine.tools = SchemaTools(SwitchStore())
        body = json.loads(await engine._run_model_tool("tk__weather__rain_check", '{"place":"Jaipur"}'))
        assert body["ok"] is True and body["_untrusted_data"] is True
        assert sent[0]["data"]["args"] == {"place": "Jaipur"}
        # A stale or invented name never reaches the desktop.
        stale = json.loads(await engine._run_model_tool("tk__files__delete", "{}"))
        assert stale == {"ok": False, "error": "Turned off in Tools", "disabled": True}
        assert len(sent) == 1
        assert engine.tools.ran == []
    finally:
        desktop_tools.sync([])
        desktop_tools.set_sender(None)
