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


def test_ordinary_chat_goes_to_the_everyday_writer_and_falls_back_down_the_list(tmp_path, monkeypatch):
    router = build(tmp_path, monkeypatch, ["mid:4b"], "big:12b", "mid:4b", "tiny:2b")
    record = tmp_path / "root" / "runtime" / "chat-ctx.json"
    rows = {m.wire_model: m for m in router._models.values()}

    def best(*tags: str) -> str:
        return max((rows[t] for t in tags), key=lambda m: router.rank_key(m, "brain", "chat")).wire_model

    # A record without the list ranks its one planned model, as before.
    assert best("big:12b", "mid:4b", "tiny:2b") == "big:12b"
    data = json.loads(record.read_text(encoding="utf-8"))
    data["chatOrder"] = ["mid:4b", "big:12b", "tiny:2b"]
    record.write_text(json.dumps(data), encoding="utf-8")
    assert best("big:12b", "mid:4b", "tiny:2b") == "mid:4b"
    assert best("big:12b", "tiny:2b") == "big:12b"


def test_the_tool_rule_closes_the_system_text_and_leaves_the_head_alone():
    msgs = [{"role": "system", "content": "You are FRIDAY."}, {"role": "user", "content": "volume 20 kar de"}]
    with_tools = router_module.with_tool_rule(msgs, True, "voice")
    assert with_tools[0]["content"] == f"You are FRIDAY.\n\n{router_module.TOOL_RULE}"
    assert with_tools[1] is msgs[1]
    assert msgs[0]["content"] == "You are FRIDAY."
    without = router_module.with_tool_rule(msgs, False, "chat")[0]["content"]
    assert without.endswith(router_module.NO_TOOL_RULE)
    # The language of this one answer stays the last line, where a small model follows it.
    line = "Reply language for this turn: English."
    spoken = [{"role": "system", "content": f"You are FRIDAY.\n\n{line}\n\nVoice mode."}, msgs[1]]
    said = router_module.with_tool_rule(spoken, True, "voice")[0]["content"]
    assert said.startswith("You are FRIDAY.") and said.endswith(f"{router_module.TOOL_RULE}\n\n{line}")
    assert said.count(line) == 1 and "Voice mode." in said
    # A planner or a summary is no owner's turn: it gets nothing it did not ask for.
    assert router_module.with_tool_rule(msgs, False, None) == msgs
    assert router_module.with_tool_rule(msgs[1:], True, "voice") == msgs[1:]


def test_the_measured_draft_depth_is_sent_and_an_unmeasured_one_is_not(tmp_path, monkeypatch):
    build(tmp_path, monkeypatch, ["mid:4b"])
    assert router_module.ollama_draft_depth("big:12b") is None
    file = tmp_path / "root" / "runtime" / "draft-speed.json"
    models = {"big:12b": {"depth": 3, "enabled": True}, "mid:4b": {"depth": 2, "enabled": False}, "odd:1b": 7}
    file.write_text(json.dumps({"schema": 1, "models": models}), encoding="utf-8")
    assert router_module.ollama_draft_depth("Big:12b") == 3
    assert router_module.ollama_draft_depth("mid:4b") == 0
    assert router_module.ollama_draft_depth("odd:1b") is None
    assert router_module.ollama_draft_depth("other:1b") is None
