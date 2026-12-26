"""The kernel speaks with the model this PC's plan names (runtime/chat-ctx.json ``voiceBrain.order``), a spoken turn
carries only tools that match it, and a local model reads one system message."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import router as router_module  # noqa: E402
from router import ModelRouter  # noqa: E402


class Store:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def local(tag: str) -> dict:
    return {
        "id": f"ollama:{tag}",
        "label": tag,
        "provider": "ollama",
        "endpoint": "http://127.0.0.1:11434",
        "role": "brain",
        "options": {"model": tag},
    }


def build(tmp_path: Path, monkeypatch, order: list[str] | None, *tags: str) -> ModelRouter:
    root = tmp_path / "root"
    (root / "runtime").mkdir(parents=True)
    if order is not None:
        record = {
            "tag": "big:12b",
            "numCtx": 8192,
            "voiceBrain": {"tag": order[0], "order": [{"tag": t} for t in order]},
        }
        (root / "runtime" / "chat-ctx.json").write_text(json.dumps(record), encoding="utf-8")
    monkeypatch.setenv("FRIDAY_ROOT", str(root))
    router = ModelRouter(Store())
    for tag in tags:
        router.register(local(tag))
    return router


def spoken(router: ModelRouter, lane: str | None, prompt: str = "aaj kaisa din hai") -> str:
    called: list[str] = []

    async def wire(model, _messages, _effort=None, **_kw):
        called.append(model.id)
        yield "ok"

    setattr(router, "_stream_ollama", wire)  # noqa: B010 - a fake local wire; the guards stay real

    async def run():
        return [e async for e in router.stream(prompt=prompt, surface="voice", lane=lane)]

    asyncio.run(run())
    return called[0]


@pytest.mark.parametrize("lane", ["quick", "full", None])
def test_the_planned_voice_brain_answers_every_lane(tmp_path, monkeypatch, lane):
    router = build(tmp_path, monkeypatch, ["mid:4b", "tiny:2b"], "big:12b", "tiny:2b", "mid:4b")
    assert spoken(router, lane) == "ollama:mid:4b"


def test_an_install_without_the_planned_one_speaks_with_the_best_it_has(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, ["mid:4b", "small:3b", "tiny:2b"], "big:12b", "tiny:2b", "small:3b")
    assert spoken(router, "full") == "ollama:small:3b"


def test_typed_chat_never_takes_the_voice_brain(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, ["mid:4b"], "big:12b", "mid:4b")
    assert router.pick_voice_fast({}, surface="chat", lane="quick") is None
    best = router.best_available("brain", surface="chat")
    assert best is not None and best.id == "ollama:big:12b"


def test_a_plan_without_a_voice_brain_and_a_broken_one_change_nothing(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, None, "big:12b", "mid:4b")
    assert router_module.planned_voice_order() == ()
    assert router.pick_voice_fast({}, surface="voice", lane="full") is None
    path = tmp_path / "root" / "runtime" / "chat-ctx.json"
    path.write_text(json.dumps({"voiceBrain": {"order": [3, {"tag": 5}, {"tag": " "}]}}), encoding="utf-8")
    assert router_module.planned_voice_order() == ()


def tool(name: str, description: str) -> dict:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {}}}


TOOLS = [
    tool("weather_now", "Current weather for a city"),
    tool("fs_read", "Read a text file from the project folder"),
    tool("fs_list", "List the files of a folder"),
    tool("code_map", "Map of the source code"),
    tool("doc_work", "Make or change a document"),
]


def offered(prompt: str, *, voice: bool, tools: list[dict] = TOOLS) -> list[str]:
    msgs = [{"role": "system", "content": "You are FRIDAY."}, {"role": "user", "content": prompt}]
    _out, kept, _info = router_module.fit_messages(msgs, tools, 32768, spoken=voice)
    return [t["function"]["name"] for t in kept]


def test_small_talk_by_voice_carries_no_tool_definitions():
    for line in ("tum kaisi ho", "mujhe ek joke sunao"):
        assert offered(line, voice=True) == [], line
        assert len(offered(line, voice=False)) == len(TOOLS), line


def test_a_spoken_file_question_carries_the_file_tool_in_a_fixed_order():
    first = offered("read the text file notes", voice=True)
    assert "fs_read" in first and len(first) <= router_module.FIT_TOOL_SHORTLIST
    assert first == [t["function"]["name"] for t in TOOLS if t["function"]["name"] in first]


def test_a_tool_the_desktop_router_named_stays_offered_by_voice():
    token = router_module.TOOL_HINTS.set(("code_map",))
    try:
        assert offered("tum kaisi ho", voice=True) == ["code_map"]
    finally:
        router_module.TOOL_HINTS.reset(token)


def test_a_local_model_reads_one_system_message_and_the_list_of_the_caller_stays():
    msgs = [
        {"role": "system", "content": "Identity."},
        {"role": "system", "content": "Rules."},
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "ji"},
        {"role": "system", "content": "Earlier in this talk."},
        {"role": "user", "content": "aur?"},
    ]
    out = router_module.one_system_message(msgs)
    assert [m["role"] for m in out] == ["system", "user", "assistant", "user"]
    assert out[0]["content"] == "Identity.\n\nRules.\n\nEarlier in this talk."
    assert len(msgs) == 6
    single = [{"role": "system", "content": "Identity."}, {"role": "user", "content": "hi"}]
    assert router_module.one_system_message(single) == single


def test_a_lean_voice_prompt_is_not_led_by_the_same_identity_again(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, None, "big:12b")
    monkeypatch.setattr(
        router_module,
        "friday_persona",
        lambda: "You are FRIDAY, a female personal AI assistant. You always keep one self.",
    )
    seen: list[list[dict]] = []

    async def wire(_model, messages, _effort=None, **_kw):
        seen.append(messages)
        yield "ok"

    setattr(router, "_stream_ollama", wire)  # noqa: B010 - a fake local wire; the guards stay real

    async def run(system: str):
        return [e async for e in router.stream(prompt="kaisi ho", surface="voice", system=system)]

    asyncio.run(run("You are FRIDAY, a female personal AI assistant: warm. Rules."))
    assert [m["role"] for m in seen[-1]] == ["system", "user"]
    asyncio.run(run("Some other text."))
    assert [m["role"] for m in seen[-1]] == ["system", "system", "user"]
