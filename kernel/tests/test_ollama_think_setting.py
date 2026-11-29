"""The recorded `think: false` (config/chat-tiers.json ollamaSettings) reaches the Ollama request body."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import reasoning_control as rc
import router
from router import Model, ModelRouter

LINE = json.dumps({"message": {"role": "assistant", "content": "Hi."}, "done": True})


class Lines:
    status_code = 200
    headers: dict = {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def aiter_lines(self):
        yield LINE


class Capture:
    def __init__(self) -> None:
        self.bodies: list[dict] = []

    def stream(self, method, url, json=None, headers=None):
        self.bodies.append(json or {})
        return Lines()


class Store:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def tiers_file(tmp_path: Path, think) -> Path:
    settings: dict = {"keep_alive": "30m", "options": {"num_ctx": 8192}}
    if think is not None:
        settings["think"] = think
    path = tmp_path / "chat-tiers.json"
    path.write_text(json.dumps({"ollamaSettings": settings}), encoding="utf-8")
    return path


def model_with(control: str, tag: str = "qwen3.5:4b") -> Model:
    caps = {"reasoningControl": {"control": control}}
    return Model(
        id=f"ollama:{tag}",
        label=tag,
        provider="ollama",
        endpoint="http://127.0.0.1:11434",
        options={"type": "local", "access": "free", "model": tag, "capabilities": caps},
    )


async def body_for(monkeypatch, model: Model, effort) -> dict:
    monkeypatch.setenv("FRIDAY_OLLAMA_NUM_CTX", "off")
    client = Capture()
    monkeypatch.setattr(router, "_client", lambda: client)
    engine = ModelRouter(Store())
    _ = [c async for c in engine._stream_ollama(model, [{"role": "user", "content": "hi"}], effort)]
    return client.bodies[0]


def test_the_recorded_setting_is_read_like_keep_alive(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, False))
    assert router.ollama_think_setting() is False
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, True))
    assert router.ollama_think_setting() is True
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, None))
    assert router.ollama_think_setting() is None
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tmp_path / "missing.json")
    assert router.ollama_think_setting() is None


def test_the_shipped_plan_records_think_false() -> None:
    assert router.ollama_think_setting() is False


@pytest.mark.asyncio
@pytest.mark.parametrize("effort", [None, "medium", "low"])
async def test_default_effort_sends_think_false(tmp_path, monkeypatch, effort) -> None:
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, False))
    body = await body_for(monkeypatch, model_with("enable_thinking"), effort)
    assert body["think"] is False


@pytest.mark.asyncio
async def test_an_explicit_high_effort_still_thinks(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, False))
    body = await body_for(monkeypatch, model_with("enable_thinking"), "high")
    assert body["think"] is True


@pytest.mark.asyncio
async def test_without_a_recorded_setting_the_old_rule_stands(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, None))
    assert (await body_for(monkeypatch, model_with("enable_thinking"), "medium"))["think"] is True
    assert (await body_for(monkeypatch, model_with("enable_thinking"), "low"))["think"] is False


@pytest.mark.asyncio
async def test_other_controls_and_models_are_unchanged(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tiers_file(tmp_path, False))
    assert (await body_for(monkeypatch, model_with("effort", "gpt-oss:20b"), "medium"))["think"] == "medium"
    assert "think" not in await body_for(monkeypatch, model_with("none", "llama3.2:3b"), "high")
    assert "think" not in await body_for(monkeypatch, model_with("always", "deepseek-r1:8b"), "medium")


def test_ollama_fields_without_a_record_is_the_old_rule() -> None:
    spec = rc.Spec("enable_thinking", "medium", 4096, False)
    assert rc.ollama_fields(spec, {})["think"] is True
    assert rc.ollama_fields(spec, {}, recorded_think=False)["think"] is False
    assert rc.ollama_fields(rc.Spec("enable_thinking", "high", 16000, False), {}, recorded_think=False)["think"] is True
