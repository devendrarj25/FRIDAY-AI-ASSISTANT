"""A non-voice local Ollama generation takes the desktop governor's slot (5 s cap); refused skips the candidate, none
goes on as today, a spoken turn never asks. Fake wires and a fake hook only: no network, no clock, no hardware."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import router as router_module  # noqa: E402
from router import Model, ModelRouter  # noqa: E402


class Store:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def local_model(tag: str = "qwen3.5:9b") -> Model:
    return Model(
        id=f"ollama:{tag}",
        label=tag,
        provider="ollama",
        endpoint="http://127.0.0.1:11434",
        role="brain",
        options={"type": "local"},
    )


def engine_with(wire_calls: list[str]) -> ModelRouter:
    engine = ModelRouter(Store())

    async def wire(model, messages, reasoning_effort=None, **extra):
        wire_calls.append(model.id)
        yield "ok"

    setattr(engine, "_stream_ollama", wire)  # noqa: B010 — a fake wire
    return engine


def hook_of(state: str, calls: list):
    async def hook(owner, wait_s):
        calls.append(("ask", owner, wait_s))
        return state, lambda: calls.append(("release",))

    return hook


def run(engine: ModelRouter, model: Model, surface: str | None = None):
    async def go():
        return [c async for c in engine._stream_one(model, [{"role": "user", "content": "hi"}], surface=surface)]

    return asyncio.run(go())


def test_a_granted_slot_is_taken_for_the_answer_and_released(monkeypatch):
    calls: list = []
    wire: list[str] = []
    monkeypatch.setattr(router_module, "lease_hook", hook_of("granted", calls))
    assert run(engine_with(wire), local_model(), "chat") == ["ok"]
    assert calls == [("ask", "chat", router_module.LEASE_WAIT_S), ("release",)]
    assert wire == ["ollama:qwen3.5:9b"]


def test_a_refused_slot_skips_the_candidate_before_any_request(monkeypatch):
    calls: list = []
    wire: list[str] = []
    monkeypatch.setattr(router_module, "lease_hook", hook_of("refused", calls))
    with pytest.raises(RuntimeError, match="resource governor"):
        run(engine_with(wire), local_model(), "chat")
    assert wire == []


def test_no_desktop_goes_on_as_before(monkeypatch):
    wire: list[str] = []
    monkeypatch.setattr(router_module, "lease_hook", hook_of("none", []))
    assert run(engine_with(wire), local_model(), "chat") == ["ok"]
    monkeypatch.setattr(router_module, "lease_hook", None)
    assert run(engine_with(wire), local_model(), "chat") == ["ok"]


def test_a_spoken_turn_and_a_voice_model_never_ask(monkeypatch):
    calls: list = []
    wire: list[str] = []
    monkeypatch.setattr(router_module, "lease_hook", hook_of("refused", calls))
    assert run(engine_with(wire), local_model(), "voice") == ["ok"]
    assert calls == []


def test_a_hook_that_never_answers_is_bounded(monkeypatch):
    async def stuck(owner, wait_s):
        await asyncio.sleep(60)

    monkeypatch.setattr(router_module, "lease_hook", stuck)
    monkeypatch.setattr(router_module, "LEASE_WAIT_S", 0.05)
    state, _release = asyncio.run(router_module.take_generation_lease(local_model(), "chat"))
    assert state == "refused"


def test_a_cloud_model_never_asks(monkeypatch):
    calls: list = []
    monkeypatch.setattr(router_module, "lease_hook", hook_of("refused", calls))
    cloud = Model(
        id="openai:x", label="x", provider="openai", endpoint="https://api.openai.com/v1", role="brain", options={}
    )
    state, _release = asyncio.run(router_module.take_generation_lease(cloud, "chat"))
    assert state == "none" and calls == []
