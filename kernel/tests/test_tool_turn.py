"""One model turn with the desktop's tools: the model's own tool search, write actions it may only propose, and the wait
of a slow action inside the unchanged tool time. Scripted wires only."""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import desktop_tools  # noqa: E402
import router as router_module  # noqa: E402
from router import (  # noqa: E402
    DESKTOP_TOOL_LIMIT,
    PROPOSALS,
    TOOL_HINTS,
    ModelRouter,
    ToolTurn,
    clean_tool_hints,
    fold_stream_piece,
)
from test_router_toolloop import (  # noqa: E402
    ReadTools,
    Scripted,
    Store,
    anthropic_model,
    ollama_model,
    openai_model,
    sse,
)

PATH = {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}
SAFE = [
    *({"wire": f"tk__files__list_{i}", "description": f"List files way {i}"} for i in range(12)),
    {"wire": "tk__archives__list", "description": "Look inside a zip archive", "parameters": PATH},
]
WRITE = [
    {
        "wire": "tk__archives__extract",
        "description": "Unzip an archive",
        "parameters": PATH,
        "risk": "write",
        "toolkit": "tools/filesystem/archives",
        "action": "extract",
        "name": "Archives",
    }
]


@pytest.fixture(autouse=True)
def catalogue():
    desktop_tools.sync(SAFE, WRITE)
    yield
    desktop_tools.sync([])
    desktop_tools.set_sender(None)


def names(body: dict) -> list[str]:
    return [(t.get("function") or t)["name"] for t in body.get("tools") or []]


def lines(wire: str, call: tuple[str, dict] | None) -> list[str]:
    """One round of a scripted provider: a tool call, or the closing words."""
    if wire == "openai":
        delta = (
            {"tool_calls": [{"index": 0, "id": "c", "function": {"name": call[0], "arguments": json.dumps(call[1])}}]}
            if call
            else {"content": "done"}
        )
        return [sse({"choices": [{"delta": delta}]}), "data: [DONE]"]
    if wire == "ollama":
        message = (
            {"content": "", "tool_calls": [{"function": {"name": call[0], "arguments": call[1]}}]}
            if call
            else {"content": "done"}
        )
        return [json.dumps({"message": message, "done": True})]
    if call:
        block = {"type": "tool_use", "id": "t", "name": call[0]}
        given = {"type": "input_json_delta", "partial_json": json.dumps(call[1])}
        return [
            sse({"type": "content_block_start", "index": 0, "content_block": block}),
            sse({"type": "content_block_delta", "index": 0, "delta": given}),
        ]
    return [sse({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "done"}})]


def drive(monkeypatch, wire: str, calls: list, ask="list files", *, proposals=False, **kwargs):
    left = iter([*calls, None])
    client = Scripted(lambda _body: lines(wire, next(left)))
    monkeypatch.setattr(router_module, "_client", lambda: client)
    engine = ModelRouter(Store())
    engine.tools = ReadTools()
    model = {"openai": openai_model, "ollama": ollama_model, "anthropic": anthropic_model}[wire]()

    async def go():
        PROPOSALS.set(proposals)
        handler = getattr(engine, f"_stream_{wire}")
        return [c async for c in handler(model, [{"role": "user", "content": ask}], **kwargs)]

    return asyncio.run(go()), [json.loads(json.dumps(b)) for b in client.bodies]


@pytest.mark.parametrize("wire", ["openai", "ollama", "anthropic"])
def test_a_search_brings_its_matches_into_the_next_round_under_the_same_cap(monkeypatch, wire):
    _chunks, bodies = drive(monkeypatch, wire, [("tools_find", {"query": "look inside a zip"})])
    first, second = names(bodies[0]), names(bodies[1])
    assert "tk__archives__list" not in first and "tools_find" in first
    assert "tk__archives__list" in second
    for offered in (first, second):
        assert sum(n.startswith("tk__") for n in offered) == DESKTOP_TOOL_LIMIT
    # The search answers with names from the catalogue only, and never with a write action nobody could approve.
    assert "tk__archives__extract" not in json.dumps(bodies[1])


def test_only_one_search_a_turn_and_none_where_it_was_not_offered(monkeypatch):
    search = ("tools_find", {"query": "look inside a zip"})
    _chunks, bodies = drive(monkeypatch, "openai", [search, search])
    assert "One tool search per turn" in bodies[2]["messages"][-1]["content"]
    # A list trimmed for a small window or a spoken turn carries no search, and a call to it anyway is refused.
    kept = frozenset({"fs_read", "tk__files__list_0"})
    _chunks, bodies = drive(monkeypatch, "openai", [search], tool_names=kept)
    assert set(names(bodies[0])) == kept == set(names(bodies[1]))
    assert "no tool search" in bodies[1]["messages"][-1]["content"]


def test_found_tools_never_push_the_request_over_the_window(monkeypatch):
    monkeypatch.setattr(router_module, "model_window", lambda _model: 512)
    big = {**SAFE[-1], "description": "Look inside a zip archive " + "with care " * 30}
    desktop_tools.sync([*SAFE[:2], big])
    _chunks, bodies = drive(monkeypatch, "openai", [("tools_find", {"query": "look inside a zip"})])
    assert names(bodies[1]) == names(bodies[0])


@pytest.mark.parametrize("wire", ["openai", "ollama", "anthropic"])
def test_a_write_action_becomes_a_proposal_for_the_window_and_nothing_runs(monkeypatch, wire):
    sent: list[dict] = []

    async def sender(frame):
        sent.append(frame)
        return 1

    desktop_tools.set_sender(sender)
    call = ("tk__archives__extract", {"path": "a.zip"})
    chunks, bodies = drive(monkeypatch, wire, [call, call], "unzip a.zip", proposals=True)
    assert "tk__archives__extract" in names(bodies[0])
    pieces = [p for c in chunks if (p := fold_stream_piece("m", c)) and p.get("proposal")]
    assert len(pieces) == 1  # the same call twice is one button
    assert pieces[0]["proposal"]["id"] == "tools/filesystem/archives#extract"
    assert pieces[0]["proposal"]["args"] == {"path": "a.zip"}
    assert "It has not run" in json.dumps(bodies[1])
    assert sent == []


def test_without_a_window_that_shows_proposals_none_is_made(monkeypatch):
    call = ("tk__archives__extract", {"path": "a.zip"})
    chunks, bodies = drive(monkeypatch, "openai", [call], "unzip a.zip")
    assert "tk__archives__extract" not in names(bodies[0])
    assert not any((fold_stream_piece("m", c) or {}).get("proposal") for c in chunks)
    assert "needs the owner's approval" in bodies[1]["messages"][-1]["content"]


def test_the_planners_plain_completion_carries_no_side_notes(monkeypatch):
    engine = ModelRouter(Store())

    async def stream(*_args, **_kwargs):
        for piece in ("a rule", router_module.usage_notice(3, 4), f"{router_module.PROPOSAL_NOTICE}{{}}"):
            yield piece

    monkeypatch.setattr(engine, "_stream_one", stream)
    assert asyncio.run(engine.complete(openai_model(), [])) == "a rule"


def test_hints_are_plain_names_and_reach_the_shortlist():
    assert clean_tool_hints(["a", 3, "", "b" * 300, "c"]) == ("a", "c")
    assert clean_tool_hints("a") == ()
    engine = ModelRouter(Store())
    engine.tools = ReadTools()
    token = TOOL_HINTS.set(("tk__archives__list",))
    try:
        offered = [t["function"]["name"] for t in engine._model_tools(openai_model(), intent="list files")]
    finally:
        TOOL_HINTS.reset(token)
    assert next(n for n in offered if n.startswith("tk__")) == "tk__archives__list"


def test_a_hindi_spoken_turn_keeps_the_matching_desktop_tool():
    rain = {"wire": "tk__weather__rain_check", "description": "Will it rain"}
    desktop_tools.sync([rain])
    kernel = [{"function": {"name": f"fs_{i}", "description": "Files"}} for i in range(9)]
    offered = [*kernel, *desktop_tools.schemas("कल बारिश होगी क्या"), desktop_tools.find_schema()]
    kept = router_module._tool_shortlist(offered, "कल बारिश होगी क्या", 4)
    picked = [t["function"]["name"] for t in kept]
    assert "tk__weather__rain_check" in picked and "tools_find" not in picked


def test_a_slow_action_may_use_the_turns_tool_time_and_no_more(monkeypatch):
    waits: list[float] = []

    async def call(_name, _args, timeout):
        waits.append(timeout)
        return {"ok": True}

    desktop_tools.sync([{"wire": "tk__web__read", "waitMs": 16000}, {"wire": "tk__web__quick"}])
    monkeypatch.setattr(desktop_tools, "call", call)
    engine = ModelRouter(Store())
    engine.tools = ReadTools()
    turn = ToolTurn([])

    async def go():
        for name, remaining in (("read", 20.0), ("read", 11.0), ("read", 2.0), ("quick", 20.0)):
            await engine._run_model_tool(f"tk__web__{name}", "{}", turn, remaining)
        await engine._tool_payloads([{"name": "tk__web__read", "arguments": "{}"}], time.perf_counter(), turn)

    asyncio.run(go())
    assert waits[:4] == [16.0, 11.0, 8.0, 8.0]
    assert waits[4] == 16.0
