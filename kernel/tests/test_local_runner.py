"""llama.cpp as the main runner inside a turn: the route the desktop gives, the way on to Ollama before the first word
and never after it, one pass through the firewalls, and memory models from either runner. A small real server on this PC
plays both engines; no model, no network, no clock."""

from __future__ import annotations

import asyncio
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import billing  # noqa: E402
import embedder  # noqa: E402
import local_runner  # noqa: E402
import router as router_module  # noqa: E402
from router import Model, ModelRouter  # noqa: E402

KEY = "fk-secret-of-this-run"
TAG = "gemma4:e4b-it-qat"


class Store:
    def __init__(self):
        self.rows: list[dict] = []

    def models(self):
        return []

    def upsert_model(self, row):
        self.rows.append(row)


class Engines:
    """Both engines behind one address: llama.cpp under /v1, Ollama under /api."""

    def __init__(self):
        self.llama: list[dict] = []
        self.ollama: list[dict] = []
        self.keys: list[str] = []
        self.answer = [{"choices": [{"delta": {"content": "from llama"}}]}, "[DONE]"]
        self.status = 200
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path.startswith("/v1"):
                    outer.llama.append({"path": self.path, **body})
                    outer.keys.append(self.headers.get("Authorization") or "")
                    frames = outer.answer(body) if callable(outer.answer) else outer.answer
                    raw = b"".join(
                        b"data: " + (f if isinstance(f, str) else json.dumps(f)).encode() + b"\n\n" for f in frames
                    )
                    if outer.status != 200:
                        raw = json.dumps({"error": {"message": outer.status_text}}).encode()
                    elif self.path.endswith("/embeddings"):
                        rows = [{"index": n, "embedding": [1.0, float(n)]} for n in range(len(body["input"]))]
                        raw = json.dumps({"data": rows[::-1]}).encode()
                    self.send_response(outer.status)
                else:
                    outer.ollama.append({"path": self.path, **body})
                    raw = b'{"message":{"content":"from ollama"}}\n{"done":true}\n'
                    if body.get("stream") is False:
                        raw = b'{"message":{"content":"7"}}'
                    if self.path == "/api/embed":
                        raw = json.dumps({"embeddings": [[1.0, 0.0]] * len(body["input"])}).encode()
                    self.send_response(200)
                self.end_headers()
                self.wfile.write(raw)

        self.status_text = "failed to load the model"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"


@pytest.fixture
def engines():
    both = Engines()
    local_runner.sync({"base": f"{both.base}/v1", "key": KEY, "models": {TAG: {"name": "gemma4--e4b", "ctx": 16384}}})
    yield both
    both.server.shutdown()
    local_runner.sync(None)
    local_runner.ask_hook = None
    embedder.reset()


def model(engines, tag=TAG, **options) -> Model:
    return Model(
        id=f"ollama:{tag}", label=tag, provider="ollama", endpoint=engines.base, options={"model": tag, **options}
    )


async def ask(engines, prompt="hello", tag=TAG, tools=None, **kw):
    router = ModelRouter(Store())
    router.tools = tools
    row = model(engines, tag)
    router._models = {row.id: row}
    pieces = [piece async for piece in router.stream(model_ids=[row.id], prompt=prompt, **kw)]
    await router_module.close_client()
    return pieces


def words(pieces) -> str:
    return "".join(piece.get("delta") or "" for piece in pieces)


def test_a_routed_model_is_answered_by_llama_cpp_under_its_own_name(engines):
    pieces = asyncio.run(ask(engines))
    assert words(pieces) == "from llama"
    assert {piece["modelId"] for piece in pieces} == {f"ollama:{TAG}"}
    assert engines.llama[0]["model"] == "gemma4--e4b"
    assert engines.keys == [f"Bearer {KEY}"]
    assert engines.ollama == []


def test_a_model_the_desktop_does_not_route_goes_to_ollama_as_before(engines):
    assert words(asyncio.run(ask(engines, tag="other:1b"))) == "from ollama"
    local_runner.sync({"base": "", "key": "", "models": {}})
    assert words(asyncio.run(ask(engines))) == "from ollama"
    assert engines.llama == []


def test_the_window_is_the_one_the_server_was_started_with(engines):
    assert router_module.model_window(model(engines)) == 16384


@pytest.mark.parametrize("how", ["refused", "ended without a word", "error in the stream", "not reachable"])
def test_a_failure_before_the_first_word_is_answered_by_ollama_in_the_same_turn(engines, how):
    if how == "refused":
        engines.status = 500
    elif how == "ended without a word":
        engines.answer = []
    elif how == "error in the stream":
        engines.answer = [{"error": {"message": "decode failed"}}]
    else:
        local_runner.sync({"base": "http://127.0.0.1:9/v1", "key": KEY, "models": {TAG: {"name": "x", "ctx": 16384}}})
    asked: list[tuple] = []

    async def hook(kind, tag, reason, wait_s):
        asked.append((kind, tag))
        return {"ok": True}

    local_runner.ask_hook = hook
    pieces = asyncio.run(ask(engines))
    assert words(pieces) == "from ollama"
    assert not any(piece.get("error") for piece in pieces)
    assert asked == [("fallback", TAG)]
    # Until the desktop says otherwise the next turn goes to Ollama at once.
    assert local_runner.route(TAG) is None


def test_after_a_word_was_shown_there_is_no_second_beginning(engines):
    engines.answer = [{"choices": [{"delta": {"content": "Once upon"}}]}]
    pieces = asyncio.run(ask(engines))
    assert words(pieces) == "Once upon"
    assert "stopped in the middle" in pieces[-1]["error"]
    assert engines.ollama == []


def test_the_reason_is_told_when_no_other_runner_has_the_model(engines):
    engines.status = 500

    async def hook(*_):
        return {"ok": False, "reason": "Ollama does not have this model"}

    local_runner.ask_hook = hook
    pieces = asyncio.run(ask(engines))
    assert "Ollama does not have this model" in pieces[-1]["error"]
    assert KEY not in json.dumps(pieces)
    assert engines.ollama == []


def test_the_only_runner_that_has_it_is_asked_once_more_when_it_holds_the_model_again(engines):
    calls: list[int] = []

    def answer(_body):
        calls.append(1)
        return [] if len(calls) == 1 else [{"choices": [{"delta": {"content": "back again"}}]}, "[DONE]"]

    async def hook(*_):
        return {"ok": False, "again": True}

    engines.answer = answer
    local_runner.ask_hook = hook
    assert words(asyncio.run(ask(engines))) == "back again"
    assert len(calls) == 2 and engines.ollama == []
    # The next turn finds it there at once.
    assert local_runner.route(TAG) is not None


def test_a_model_that_fails_twice_in_a_turn_is_said_so_and_never_asked_for_ever(engines):
    engines.status = 500

    async def hook(*_):
        return {"ok": False, "again": True}

    local_runner.ask_hook = hook
    pieces = asyncio.run(ask(engines))
    assert "it failed twice" in pieces[-1]["error"]
    assert len(engines.llama) == 2 and engines.ollama == []


def test_a_prompt_that_is_too_long_keeps_its_own_retry_and_never_moves_to_ollama(engines):
    engines.status = 400
    engines.status_text = "request (9000 tokens) exceeds the available context size (4096 tokens), try increasing it"
    pieces = asyncio.run(ask(engines))
    assert "context window exceeded" in pieces[-1]["error"]
    assert len(engines.llama) == 2
    assert engines.ollama == []


def test_the_firewalls_are_asked_once_for_both_runners(engines, monkeypatch):
    engines.status = 500
    checks: list[str] = []
    real = ModelRouter.guard
    monkeypatch.setattr(ModelRouter, "guard", lambda self, m, e=False: checks.append(m.id) or real(self, m, e))
    leases: list[str] = []

    async def lease(row, surface):
        leases.append(row.id)
        return "none", lambda: None

    monkeypatch.setattr(router_module, "take_generation_lease", lease)
    before = billing.normalise({}) if hasattr(billing, "normalise") else None
    assert words(asyncio.run(ask(engines))) == "from ollama"
    assert before is None or before == billing.normalise({})
    assert len(leases) == 1
    once = len(checks)
    checks.clear()
    engines.status = 200
    local_runner.sync({"base": f"{engines.base}/v1", "key": KEY, "models": {TAG: {"name": "x", "ctx": 16384}}})
    asyncio.run(ask(engines))
    assert len(checks) == once


def test_a_server_on_this_pc_gets_one_system_text_thinking_off_and_reports_its_counts(engines):
    engines.answer = [
        {"choices": [{"delta": {"content": "ok"}}]},
        {"choices": [], "usage": {"prompt_tokens": 90, "completion_tokens": 1}},
        "[DONE]",
    ]

    async def run():
        router = ModelRouter(Store())
        row = model(engines, capabilities={"reasoningControl": {"control": "enable_thinking"}})
        router._models = {row.id: row}
        notes = [{"snippet": "likes tea"}]
        turn = router.stream(model_ids=[row.id], prompt="hi", system="You are FRIDAY.", context=notes)
        out = [piece async for piece in turn]
        await router_module.close_client()
        return out

    pieces = asyncio.run(run())
    sent = engines.llama[0]
    assert [m["role"] for m in sent["messages"]].count("system") == 1
    assert sent["messages"][0]["role"] == "system"
    assert "likes tea" in json.dumps(sent["messages"])
    assert sent["stream_options"] == {"include_usage": True}
    assert sent["chat_template_kwargs"] == {"enable_thinking": False}
    assert {"promptTokens": 90, "completionTokens": 1} in [piece.get("usage") for piece in pieces]


class Clock:
    def __init__(self):
        self.calls: list[str] = []

    def model_schemas(self):
        return [{"type": "function", "function": {"name": "lamp_on", "description": "lamp", "parameters": {}}}]

    async def execute_for_model(self, name, args):
        self.calls.append(name)
        return {"ok": True}


CALL = {"index": 0, "id": "c1", "function": {"name": "lamp_on", "arguments": "{}"}}


def test_a_tool_that_ran_is_not_run_again_by_the_second_runner(engines):
    def answer(body):
        if any(m["role"] == "tool" for m in body["messages"]):
            return []
        return [{"choices": [{"delta": {"tool_calls": [CALL]}}]}, "[DONE]"]

    engines.answer = answer
    tools = Clock()
    pieces = asyncio.run(ask(engines, "turn the lamp on", tools=tools))
    assert tools.calls == ["lamp_on"]
    assert {"tool": "lamp_on", "modelId": f"ollama:{TAG}"} in pieces
    assert words(pieces) == "from ollama"
    assert "tools" not in engines.ollama[0]


def test_a_promise_without_a_call_is_asked_once_more_and_the_second_answer_is_not_heard(engines):
    rounds: list[int] = []

    def answer(body):
        rounds.append(1)
        if any(m["role"] == "tool" for m in body["messages"]):
            return [{"choices": [{"delta": {"content": " Done."}}]}, "[DONE]"]
        if len(rounds) == 1:
            return [{"choices": [{"delta": {"content": "I'll turn on the lamp now."}}]}, "[DONE]"]
        return [{"choices": [{"delta": {"content": "silent", "tool_calls": [CALL]}}]}, "[DONE]"]

    engines.answer = answer
    tools = Clock()
    said = words(asyncio.run(ask(engines, "turn the lamp on", tools=tools)))
    assert tools.calls == ["lamp_on"]
    assert "silent" not in said and said.endswith("Done.")


def test_only_an_address_on_this_pc_is_ever_taken(engines):
    for base in ("http://evil.example/v1", "https://10.0.0.4/v1", "ftp://127.0.0.1/v1"):
        assert local_runner.sync({"base": base, "key": KEY, "models": {TAG: {"name": "x"}}})["routed"] == 0
    assert local_runner.sync({"base": f"{engines.base}/v1", "models": {TAG: "x", "": {"name": "y"}}})["routed"] == 0
    assert KEY not in repr(local_runner.Route("b", KEY, "n", 1, False))


def test_a_closed_ollama_never_hides_a_model_llama_cpp_serves(engines):
    router = ModelRouter(Store())
    row = model(engines)
    router._dead[router._engine_key(row)] = router._dead_clock() + 60
    assert not router._is_dead(row)
    local_runner.clear(TAG)
    assert router._is_dead(row)


def test_memory_search_asks_llama_cpp_first_and_ollama_when_it_is_not_there(engines):
    async def hook(kind, tag, _reason, _wait):
        assert (kind, tag) == ("embed", "bge-m3")
        return {"ok": True, "base": f"{engines.base}/v1", "key": KEY}

    local_runner.ask_hook = hook
    got = asyncio.run(embedder.rank("tea", ["tea", "car"], base=engines.base))
    # The rows came in the other order: each score still belongs to its own text.
    assert got["ok"] and got["scores"][0] > got["scores"][1]
    assert engines.keys == [f"Bearer {KEY}"] and engines.ollama == []
    local_runner.ask_hook = None
    assert asyncio.run(embedder.rank("tea", ["tea"], base=engines.base))["ok"]
    assert engines.ollama[0]["path"] == "/api/embed"


def test_a_chat_model_judges_passages_through_the_same_route(engines):
    engines.answer = [{"choices": [{"delta": {"content": "8"}}]}, "[DONE]"]
    local_runner.sync({"base": "http://127.0.0.1:9/v1", "key": KEY, "models": {TAG: {"name": "x"}}})
    assert asyncio.run(embedder.judge("tea", ["cup"], TAG, base=engines.base))["ok"]
    assert engines.ollama[0]["path"] == "/api/chat"
