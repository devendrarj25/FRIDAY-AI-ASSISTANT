"""A spoken turn is laid out so that a model on this PC reads only what is new: the same head in every turn, the talk
that only grows, and everything of this one answer in the last message."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import desktop_tools  # noqa: E402
import router as router_module  # noqa: E402
import spoken_turn  # noqa: E402
from router import ModelRouter  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
HEAD = "You are FRIDAY, a female personal AI assistant.\n\nYour standing rules:\n1. Be kind."
LANGUAGE = "Reply language for this turn: Hinglish."


def system(clock: str = "10:41", language: str = LANGUAGE) -> str:
    return f"{HEAD}\n\n{spoken_turn.NOTES_MARK}\nLive system context: {clock}.\n{language}"


class Store:
    def __init__(self):
        self.states: dict[str, bool] = {}

    def models(self):
        return []

    def upsert_model(self, _row):
        return None

    def enabled_tools(self):
        return self.states


class Tools:
    def __init__(self):
        self.storage = Store()
        self.ran: list[tuple[str, dict]] = []

    def model_schemas(self):
        def tool(name: str, about: str, args: dict) -> dict:
            params = {"type": "object", "properties": args, "required": list(args)}
            return {"type": "function", "function": {"name": name, "description": about, "parameters": params}}

        return [
            tool("weather_now", "Current weather for a city", {"city": {"type": "string"}}),
            tool("fs_read", "Read a text file from the project folder", {"path": {"type": "string"}}),
        ]

    async def execute_for_model(self, name, args):
        self.ran.append((name, args))
        return {"ok": True, "text": "31 degrees"}


def build(tmp_path, monkeypatch, provider: str = "ollama", ctx: int = 8192) -> ModelRouter:
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setattr(router_module, "model_window", lambda _model: ctx)
    monkeypatch.setattr(
        router_module, "friday_persona", lambda: "You are FRIDAY, a female personal AI assistant. Long."
    )
    router = ModelRouter(Store())
    router.tools = Tools()
    local = provider == "ollama"
    router.register(
        {
            "id": "m",
            "label": "m",
            "provider": provider,
            "endpoint": "http://127.0.0.1:11434" if local else "https://api.example.test/v1",
            "role": "brain",
            "api_key": None if local else "k",
            "options": {"model": "m", **({} if local else {"billing": "free"})},
        }
    )
    return router


def bodies(router: ModelRouter, *turns: dict) -> list[tuple[list[dict], list[dict]]]:
    """What each turn hands the wire: its messages and its tool definitions."""
    seen: list[tuple[list[dict], list[dict]]] = []

    async def wire(model, messages, _effort=None, *, no_tools=False, tool_names=None, **_kw):
        seen.append((messages, [] if no_tools else router._model_tools(model, tool_names, "")))
        yield "ok"

    setattr(router, "_stream_ollama", wire)  # noqa: B010 - a fake local wire; the guards stay real

    async def run():
        for turn in turns:
            async for _ in router.stream(surface="voice", lane="full", **turn):
                pass

    asyncio.run(run())
    return seen


TALK = [{"role": "user", "text": "tum kaisi ho"}, {"role": "friday", "text": "मस्त हूँ!"}]


def test_two_turns_begin_with_the_same_bytes_whatever_changes_between_them(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch)
    small, weather = bodies(
        router,
        {"prompt": "tum kaisi ho", "system": system("10:41")},
        {
            "prompt": "current weather jaipur city",
            "system": system("10:52", "Reply language for this turn: English."),
            "history": TALK,
            "context": [{"kind": "note", "title": "City", "snippet": "He lives in Jaipur."}],
        },
    )
    assert small[0][0] == weather[0][0]
    assert small[0][0] == {"role": "system", "content": f"{HEAD}\n\n{spoken_turn.NO_TOOL_RULE}"}
    # The words match a tool, but nothing named it for this turn: a definition would void what is already read.
    assert small[1] == weather[1] == []
    # The talk stands between the head and one last message that holds every changing fact and his words.
    assert [m["role"] for m in weather[0]] == ["system", "user", "assistant", "user"]
    assert weather[0][1]["content"] == "tum kaisi ho"
    last = weather[0][-1]["content"]
    assert last.startswith(spoken_turn.NOTES_MARK) and "10:52" in last and "He lives in Jaipur." in last
    assert last.endswith("Reply language for this turn: English.\n\nHe says: current weather jaipur city")


def test_only_what_the_desktop_router_named_is_offered_and_never_more_than_a_few(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch)
    rows = [
        {
            "wire": f"tk__weather__{name}",
            "description": f"Weather {name} for a city",
            "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
            "toolkit": "tools/knowledge/weather",
            "action": name,
            "risk": "safe",
        }
        for name in ("current", "forecast", "sun", "rain", "wind")
    ]
    desktop_tools.sync(rows)
    token = router_module.TOOL_HINTS.set(tuple(f"tools/knowledge/weather#{r['action']}" for r in rows[1:]))
    try:
        (turn,) = bodies(router, {"prompt": "weather city batao", "system": system()})
    finally:
        router_module.TOOL_HINTS.reset(token)
        desktop_tools.sync([])
    names = {t["function"]["name"] for t in turn[1]}
    assert names == {"tk__weather__forecast", "tk__weather__sun", "tk__weather__rain"}
    assert len(names) == spoken_turn.TOOL_LIMIT
    assert turn[0][0]["content"] == f"{HEAD}\n\n{router_module.TOOL_RULE}"


def test_a_cloud_model_keeps_its_own_tools_and_his_words_alone():
    msgs = [{"role": "system", "content": system()}, {"role": "user", "content": "weather jaipur"}]
    out = spoken_turn.lay_out(msgs, "RULE", local=False)
    assert [m["role"] for m in out] == ["system", "user", "user"]
    assert out[0]["content"] == f"{HEAD}\n\nRULE"
    assert out[1]["content"].endswith(LANGUAGE)
    assert out[2] is msgs[1]


def test_a_prompt_without_the_line_is_left_as_it_is():
    msgs = [{"role": "system", "content": "Draft."}, {"role": "user", "content": f"say: {spoken_turn.NOTES_MARK}"}]
    assert not spoken_turn.is_laid_out(msgs)
    assert spoken_turn.lay_out(msgs, "RULE", local=True) is msgs


def test_an_unanswered_line_of_his_stays_a_line_of_the_talk():
    msgs = [
        {"role": "system", "content": system()},
        {"role": "user", "content": "hello?"},
        {"role": "user", "content": "suno na"},
    ]
    out = spoken_turn.lay_out(msgs, "RULE", local=True)
    assert out[1] == msgs[1] and "hello?" not in out[2]["content"]


def test_what_is_read_ahead_is_what_a_real_turn_begins_with(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch)
    seen: list[tuple[list[dict], list[dict]]] = []

    async def wire(model, messages, effort=None, *, no_tools=False, tool_names=None, max_tokens=None, **_kw):
        assert effort == "none" and max_tokens == 1
        seen.append((messages, [] if no_tools else router._model_tools(model, tool_names, "")))
        yield "."

    setattr(router, "_stream_ollama", wire)  # noqa: B010 - a fake local wire; the guards stay real
    assert asyncio.run(router.prime_spoken("m", HEAD)) is True
    (turn,) = bodies(router, {"prompt": "tum kaisi ho", "system": system()})
    assert seen[0][0][0] == turn[0][0] and seen[0][1] == turn[1]
    assert asyncio.run(router.prime_spoken("m", "  ")) is False
    assert asyncio.run(router.prime_spoken("other", HEAD)) is False


def test_nothing_is_read_ahead_by_a_cloud_model(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, provider="online")
    assert asyncio.run(router.prime_spoken("m", HEAD)) is False


def test_the_page_the_main_process_and_the_kernel_write_the_same_line():
    page = (ROOT / "src/lib/friday/conversation-style.ts").read_text(encoding="utf-8")
    main = (ROOT / "electron/model-prewarm.cjs").read_text(encoding="utf-8")
    line = json.dumps(spoken_turn.NOTES_MARK)
    assert f"SPOKEN_NOTES = {line}" in page
    assert f"SPOKEN_NOTES = {line}" in main
