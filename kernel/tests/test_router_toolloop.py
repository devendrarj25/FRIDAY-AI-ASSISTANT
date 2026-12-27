"""The model tool loop always ends in text, never replays tools on the next candidate, and the one-shot paid
grant survives a connection that never opened. Fake wires only: no network, no clock, no hardware."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import billing  # noqa: E402
import privacy  # noqa: E402
import router as router_module  # noqa: E402
from router import MODEL_TOOL_ROUNDS, TOOL_NOTICE, Model, ModelRouter  # noqa: E402


class Store:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


class ReadTools:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def model_schemas(self):
        return [
            {
                "type": "function",
                "function": {
                    "name": "fs_read",
                    "description": "Read a workspace file.",
                    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}},
                },
            }
        ]

    async def execute_for_model(self, name, args):
        self.calls.append((name, args))
        return {"ok": True, "text": "hello file"}


class Lines:
    def __init__(self, lines):
        self.status_code = 200
        self._lines = lines

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def aiter_lines(self):
        for line in self._lines:
            yield line


class Scripted:
    """A fake provider connection: `respond(body)` returns the lines of that round."""

    def __init__(self, respond):
        self.respond = respond
        self.bodies: list[dict] = []

    def stream(self, method, url, json=None, headers=None):
        self.bodies.append(json)
        return Lines(self.respond(json))


def sse(payload: dict) -> str:
    return "data: " + json.dumps(payload)


# ---- the three wires, each answering every round with a tool call until its tools are switched off -----------------


def openai_respond(body):
    if body.get("tools") and body.get("tool_choice") != "none":
        call = {"index": 0, "id": "c1", "function": {"name": "fs_read", "arguments": "{}"}}
        return [sse({"choices": [{"delta": {"tool_calls": [call]}}]}), "data: [DONE]"]
    return [sse({"choices": [{"delta": {"content": "final answer"}}]}), "data: [DONE]"]


TOOL_USE = {"type": "tool_use", "id": "t1", "name": "fs_read"}


def anthropic_respond(body):
    if (body.get("tool_choice") or {}).get("type") != "none":
        return [
            sse({"type": "content_block_start", "index": 0, "content_block": TOOL_USE}),
            sse(
                {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": "{}"}}
            ),
        ]
    return [
        sse({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
        sse({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "final answer"}}),
    ]


def ollama_respond(body):
    if body.get("tools"):
        call = {"type": "function", "function": {"index": 0, "name": "fs_read", "arguments": {"path": "a.txt"}}}
        return [json.dumps({"message": {"role": "assistant", "content": "", "tool_calls": [call]}, "done": True})]
    return [json.dumps({"message": {"role": "assistant", "content": "final answer"}, "done": True})]


def openai_model():
    return Model(id="gpt", label="gpt", provider="openai", endpoint="https://api.openai.com/v1")


def anthropic_model():
    return Model(id="claude", label="claude", provider="anthropic", endpoint="https://api.anthropic.com/v1")


def ollama_model():
    return Model(id="llama", label="llama", provider="ollama", endpoint="http://127.0.0.1:11434")


def drive_wire(monkeypatch, wire: str, respond, model: Model, **kwargs):
    tools = ReadTools()
    client = Scripted(respond)
    monkeypatch.setattr(router_module, "_client", lambda: client)
    engine = ModelRouter(Store())
    engine.tools = tools
    handler = getattr(engine, f"_stream_{wire}")

    async def go():
        return [c async for c in handler(model, [{"role": "user", "content": "list files"}], **kwargs)]

    return asyncio.run(go()), client, tools


def tools_off(wire: str, body: dict) -> bool:
    if wire == "anthropic":
        return (body.get("tool_choice") or {}).get("type") == "none"
    if wire == "openai":
        # The transcript still holds tool calls and tool results, so the tools stay declared and are switched off.
        return bool(body.get("tools")) and body.get("tool_choice") == "none"
    return not body.get("tools")


def check_final_text_round(monkeypatch, wire, respond, make):
    chunks, client, tools = drive_wire(monkeypatch, wire, respond, make())
    text = "".join(c for c in chunks if not c.startswith(TOOL_NOTICE))
    assert "final answer" in text
    assert len(client.bodies) == MODEL_TOOL_ROUNDS + 1
    assert all(not tools_off(wire, b) for b in client.bodies[:-1])
    assert tools_off(wire, client.bodies[-1])
    assert len(tools.calls) == MODEL_TOOL_ROUNDS


def test_anthropic_loop_ends_with_final_text_round(monkeypatch):
    check_final_text_round(monkeypatch, "anthropic", anthropic_respond, anthropic_model)


def test_openai_loop_ends_with_final_text_round(monkeypatch):
    check_final_text_round(monkeypatch, "openai", openai_respond, openai_model)


def test_ollama_loop_ends_with_final_text_round(monkeypatch):
    check_final_text_round(monkeypatch, "ollama", ollama_respond, ollama_model)


def test_a_model_that_still_asks_for_tools_in_the_final_round_runs_none(monkeypatch):
    def always_tools(body):
        call = {"index": 0, "id": "c1", "function": {"name": "fs_read", "arguments": "{}"}}
        return [sse({"choices": [{"delta": {"tool_calls": [call]}}]}), "data: [DONE]"]

    _chunks, client, tools = drive_wire(monkeypatch, "openai", always_tools, openai_model())
    assert len(client.bodies) == MODEL_TOOL_ROUNDS + 1
    assert len(tools.calls) == MODEL_TOOL_ROUNDS


@pytest.mark.parametrize("wire", ["openai", "ollama", "anthropic"])
def test_no_tools_flag_sends_no_tools_at_all(monkeypatch, wire):
    respond, make = {
        "openai": (openai_respond, openai_model),
        "ollama": (ollama_respond, ollama_model),
        "anthropic": (anthropic_respond, anthropic_model),
    }[wire]

    def plain(body):
        return respond({**body, "tools": None, "tool_choice": {"type": "none"}})

    _chunks, client, tools = drive_wire(monkeypatch, wire, plain, make(), no_tools=True)
    assert len(client.bodies) == 1 and "tools" not in client.bodies[0]
    assert tools.calls == []


def test_openai_final_round_keeps_tools_declared_with_tool_choice_none(monkeypatch):
    _chunks, client, _tools = drive_wire(monkeypatch, "openai", openai_respond, openai_model())
    assert len(client.bodies) == MODEL_TOOL_ROUNDS + 1
    for body in client.bodies[:-1]:
        assert body.get("tools") and "tool_choice" not in body
    last = client.bodies[-1]
    assert last["tools"] == ReadTools().model_schemas()
    assert last["tool_choice"] == "none"
    assert any(m.get("role") == "tool" for m in last["messages"])
    assert any(m.get("tool_calls") for m in last["messages"] if m.get("role") == "assistant")


def test_ollama_final_round_shape_pinned(monkeypatch):
    # Ollama's /api/chat has no tool_choice and accepts tool messages with no tools declared: its final round
    # drops the tools key and keeps the transcript as it is.
    _chunks, client, _tools = drive_wire(monkeypatch, "ollama", ollama_respond, ollama_model())
    assert len(client.bodies) == MODEL_TOOL_ROUNDS + 1
    assert all(b.get("tools") for b in client.bodies[:-1])
    last = client.bodies[-1]
    assert "tools" not in last and "tool_choice" not in last
    roles = [m["role"] for m in last["messages"]]
    assert roles == ["user"] + ["assistant", "tool"] * MODEL_TOOL_ROUNDS
    assert all(
        m["tool_calls"][0]["function"]["name"] == "fs_read" for m in last["messages"] if m["role"] == "assistant"
    )
    assert all(m["tool_name"] == "fs_read" for m in last["messages"] if m["role"] == "tool")


# ---- a candidate that ran tools and said nothing does not hand them to the next candidate -----------------------


def local_pair() -> ModelRouter:
    engine = ModelRouter(Store())
    for mid, provider, endpoint in (
        ("ollama:fast", "ollama", "http://127.0.0.1:11434"),
        ("lmstudio:slow", "lmstudio", "http://127.0.0.1:1234/v1"),
    ):
        engine._models[mid] = Model(
            id=mid,
            label=mid,
            provider=provider,
            endpoint=endpoint,
            role="brain",
            options={"type": "local", "access": "free"},
        )
    return engine


def test_tool_only_candidate_does_not_replay_tools_on_next():
    engine = local_pair()
    seen: dict[str, dict] = {}

    async def first(model, messages, reasoning_effort=None, **extra):
        seen[model.id] = extra
        yield f"{TOOL_NOTICE}fs_read"

    async def second(model, messages, reasoning_effort=None, **extra):
        seen[model.id] = extra
        yield "answer without tools"

    setattr(engine, "_stream_ollama", first)  # noqa: B010 — fake wires
    setattr(engine, "_stream_openai", second)  # noqa: B010

    async def go():
        return [e async for e in engine.stream(prompt="list files", model_ids=["ollama:fast"])]

    events = asyncio.run(go())
    assert any(e.get("delta") == "answer without tools" for e in events)
    assert "no_tools" not in seen["ollama:fast"]
    assert seen["lmstudio:slow"].get("no_tools") is True


def test_a_candidate_that_failed_before_any_tool_leaves_the_next_one_its_tools():
    engine = local_pair()
    seen: dict[str, dict] = {}

    async def first(model, messages, reasoning_effort=None, **extra):
        raise RuntimeError("model not loaded")
        yield ""  # pragma: no cover

    async def second(model, messages, reasoning_effort=None, **extra):
        seen[model.id] = extra
        yield "answer"

    setattr(engine, "_stream_ollama", first)  # noqa: B010
    setattr(engine, "_stream_openai", second)  # noqa: B010

    async def go():
        return [e async for e in engine.stream(prompt="hi", model_ids=["ollama:fast"])]

    events = asyncio.run(go())
    assert any(e.get("delta") == "answer" for e in events)
    assert "no_tools" not in seen["lmstudio:slow"]


# ---- the one-shot grant -------------------------------------------------------------------------------------------


def paid_cloud(model_id: str = "paid-1", provider: str = "openai") -> Model:
    return Model(
        id=model_id,
        label=model_id,
        provider=provider,
        endpoint="https://api.openai.com/v1" if provider == "openai" else "https://api.anthropic.com/v1",
        role="brain",
        options={"type": "cloud", "access": "paid"},
    )


def grant_router(handler) -> tuple[ModelRouter, list[dict]]:
    engine = ModelRouter(Store())
    spent: list[dict] = []
    engine.on_billing_spent = spent.append
    engine.set_billing({"grantScope": "request"}, "allow-paid")
    setattr(engine, "_stream_openai", handler)  # noqa: B010 — fake wire
    return engine, spent


def run_one(engine: ModelRouter, model: Model):
    async def go():
        return [c async for c in engine._stream_one(model, [{"role": "user", "content": "hello"}])]

    return asyncio.run(go())


@pytest.mark.parametrize(
    "problem",
    [httpx.ConnectError("refused"), httpx.ConnectTimeout("slow"), RuntimeError("HTTP 503: unavailable")],
)
def test_grant_kept_on_connect_failure(problem):
    async def handler(model, messages, reasoning_effort=None, **extra):
        raise problem
        yield ""  # pragma: no cover

    engine, spent = grant_router(handler)
    with pytest.raises(type(problem)):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "request"
    assert [s["grantScope"] for s in spent] == ["off", "request"]


def test_grant_spent_after_first_chunk():
    async def handler(model, messages, reasoning_effort=None, **extra):
        yield "partial"
        raise httpx.ConnectError("dropped")

    engine, spent = grant_router(handler)
    with pytest.raises(httpx.ConnectError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


def test_grant_stays_spent_when_the_provider_may_have_worked():
    async def handler(model, messages, reasoning_effort=None, **extra):
        raise httpx.ReadTimeout("silent")
        yield ""  # pragma: no cover

    engine, _spent = grant_router(handler)
    with pytest.raises(httpx.ReadTimeout):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"


def raise_on_first_request(problem: BaseException, requests: int = 0):
    async def handler(model, messages, reasoning_effort=None, **extra):
        if requests:
            extra["wire_progress"]["requests"] = requests
        raise problem
        yield ""  # pragma: no cover

    return handler


@pytest.mark.parametrize(
    "message",
    [
        "HTTP 524: a timeout occurred",
        "HTTP 520: unknown error",
        "HTTP 522: connection timed out",
        "HTTP 527: railgun error",
        "HTTP 408: request timeout",
        "HTTP 500: server error",
        "HTTP 502: bad gateway",
        "HTTP 504: gateway timeout",
        "HTTP 530: origin dns",
    ],
)
def test_grant_stays_spent_on_origin_timeout_and_unlisted_statuses(message):
    # An origin or gateway timeout, or any status off the pre-work list, may hide a billed request: fail closed.
    engine, spent = grant_router(raise_on_first_request(RuntimeError(message)))
    with pytest.raises(RuntimeError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


@pytest.mark.parametrize("code", [400, 401, 403, 404, 422, 429, 503, 529])
def test_grant_restored_on_pre_work_statuses(code):
    engine, spent = grant_router(raise_on_first_request(RuntimeError(f"HTTP {code}: refused")))
    with pytest.raises(RuntimeError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "request"
    assert [s["grantScope"] for s in spent] == ["off", "request"]


@pytest.mark.parametrize("code", [429, 503, 529])
def test_grant_not_restored_after_a_completed_round(code):
    # A completed round may have been billed, so a later refusal never gives the grant back.
    engine, spent = grant_router(raise_on_first_request(RuntimeError(f"HTTP {code}: slow down"), requests=2))
    with pytest.raises(RuntimeError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


@pytest.mark.parametrize("message", ["upstream said HTTP 429 earlier: boom", "proxy HTTP 503"])
def test_status_text_inside_a_message_is_not_a_status(message):
    engine, spent = grant_router(raise_on_first_request(RuntimeError(message)))
    with pytest.raises(RuntimeError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


def test_status_list_is_one_named_constant():
    statuses = router_module.PRE_WORK_HTTP_STATUSES
    assert isinstance(statuses, frozenset)
    assert statuses == frozenset({400, 401, 403, 404, 422, 429, 503, 529})


def test_a_restored_grant_is_not_written_over_a_newer_desktop_record():
    engine: ModelRouter

    async def handler(model, messages, reasoning_effort=None, **extra):
        engine.set_billing({"grantScope": "off", "paidAccess": False}, "free-only")
        raise httpx.ConnectError("refused")
        yield ""  # pragma: no cover

    engine, _spent = grant_router(handler)
    with pytest.raises(httpx.ConnectError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"


def test_concurrent_requests_never_share_one_grant():
    entered: list[str] = []

    async def handler(model, messages, reasoning_effort=None, **extra):
        entered.append(model.id)
        await asyncio.sleep(0)
        yield "ok"

    engine, _spent = grant_router(handler)

    async def go():
        async def one(model):
            return [c async for c in engine._stream_one(model, [{"role": "user", "content": "hello"}])]

        return await asyncio.gather(one(paid_cloud("a")), one(paid_cloud("b")), return_exceptions=True)

    results = asyncio.run(go())
    assert sum(1 for r in results if r == ["ok"]) == 1
    assert sum(1 for r in results if isinstance(r, billing.BillingBlocked)) == 1
    assert len(entered) == 1


def third_party_paid() -> Model:
    # Not api.openai.com nor openrouter.ai, so the wire asks for no usage chunk: a tool-only round yields nothing.
    return Model(
        id="paid-3p",
        label="paid-3p",
        provider="openai",
        endpoint="https://llm.example.test/v1",
        role="brain",
        api_key="k",
        options={"type": "cloud", "access": "paid"},
    )


def test_grant_stays_spent_when_round1_fails_after_paid_round0(monkeypatch):
    def respond(body):
        if len(client.bodies) == 1:
            call = {"index": 0, "id": "c1", "function": {"name": "fs_read", "arguments": "{}"}}
            return [sse({"choices": [{"delta": {"tool_calls": [call]}}]}), "data: [DONE]"]
        raise httpx.ConnectError("dropped on round 1")

    client = Scripted(respond)
    monkeypatch.setattr(router_module, "_client", lambda: client)
    engine = ModelRouter(Store())
    engine.tools = ReadTools()
    spent: list[dict] = []
    engine.on_billing_spent = spent.append
    engine.set_billing({"grantScope": "request"}, "allow-paid")
    with pytest.raises(httpx.ConnectError):
        run_one(engine, third_party_paid())
    assert len(client.bodies) == 2
    assert "stream_options" not in client.bodies[0]
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


@pytest.mark.parametrize("status", [502, 504])
def test_grant_not_restored_on_gateway_error(status):
    async def handler(model, messages, reasoning_effort=None, **extra):
        raise RuntimeError(f"HTTP {status}: gateway")
        yield ""  # pragma: no cover

    engine, spent = grant_router(handler)
    with pytest.raises(RuntimeError):
        run_one(engine, paid_cloud())
    assert engine.billing_state()["billing"]["grantScope"] == "off"
    assert [s["grantScope"] for s in spent] == ["off"]


@pytest.mark.parametrize(
    "problem",
    [httpx.ConnectError("refused"), RuntimeError("HTTP 429: slow down")],
    ids=["connect-error", "http-429"],
)
def test_grant_restored_when_first_request_refused(monkeypatch, problem):
    # The real OpenAI wire, refused on its very first request: the provider did no work, so the grant comes back.
    def respond(body):
        raise problem

    client = Scripted(respond)
    monkeypatch.setattr(router_module, "_client", lambda: client)
    monkeypatch.setattr(router_module, "is_transient_http", lambda exc: False)
    engine = ModelRouter(Store())
    engine.tools = ReadTools()
    spent: list[dict] = []
    engine.on_billing_spent = spent.append
    engine.set_billing({"grantScope": "request"}, "allow-paid")
    with pytest.raises(type(problem)):
        run_one(engine, third_party_paid())
    assert len(client.bodies) == 1
    assert engine.billing_state()["billing"]["grantScope"] == "request"
    assert [s["grantScope"] for s in spent] == ["off", "request"]


# ---- the privacy question is asked once per provider and content, in front of the billing guard -------------------


def free_cloud(model_id: str, provider: str) -> Model:
    return Model(
        id=model_id,
        label=model_id,
        provider=provider,
        endpoint="https://api.openai.com/v1" if provider == "openai" else "https://api.anthropic.com/v1",
        role="brain",
        api_key="k",
        options={"type": "cloud", "access": "free"},
    )


def ask_router(monkeypatch, answer, models) -> tuple[ModelRouter, list[str], list[str]]:
    engine = ModelRouter(Store())
    engine.set_billing({"paidAccess": True, "autoPaidUsage": True}, "allow-paid")
    asked: list[str] = []
    sent: list[str] = []
    engine.on_privacy_ask = lambda model, content, decision: asked.append(model.id) or answer
    monkeypatch.setattr(
        privacy,
        "guard_egress",
        lambda *a, **k: {"hardStop": False, "requiresConfirmation": True, "reason": "ask first", "external": True},
    )

    async def broken(model, messages, reasoning_effort=None, **extra):
        sent.append(model.id)
        raise RuntimeError("HTTP 500: broken")
        yield ""  # pragma: no cover

    async def good(model, messages, reasoning_effort=None, **extra):
        sent.append(model.id)
        yield "answer"

    for model in models:
        engine._models[model.id] = model
    setattr(engine, "_stream_openai", broken if models[0].provider == "openai" else good)  # noqa: B010
    setattr(engine, "_stream_anthropic", good)  # noqa: B010
    return engine, asked, sent


def run_stream(engine: ModelRouter, first: str):
    async def go():
        return [e async for e in engine.stream(prompt="what is the weather", model_ids=[first])]

    return asyncio.run(go())


def test_privacy_ask_once_per_wire_model_across_candidates(monkeypatch):
    models = [free_cloud("gpt-a", "openai"), free_cloud("gpt-b", "openai")]
    engine, asked, sent = ask_router(monkeypatch, True, models)

    async def second_answers(model, messages, reasoning_effort=None, **extra):
        sent.append(model.id)
        if model.id == "gpt-a":
            raise RuntimeError("HTTP 500: broken")
        yield "answer"

    setattr(engine, "_stream_openai", second_answers)  # noqa: B010
    events = run_stream(engine, "gpt-a")
    assert any(e.get("delta") == "answer" for e in events)
    assert sent == ["gpt-a", "gpt-b"]
    # A yes covers only the wire model the owner was shown: same content, two wire models at one provider, two asks.
    assert asked == ["gpt-a", "gpt-b"]


def aggregator(model_id: str, wire_model: str) -> Model:
    return Model(
        id=model_id,
        label=model_id,
        provider="openrouter",
        endpoint="https://openrouter.ai/api/v1",
        role="brain",
        api_key="k",
        options={"type": "cloud", "access": "free", "model": wire_model},
    )


def first_fails_with_503(sent: list[str], failing: str):
    async def wire(model, messages, reasoning_effort=None, **extra):
        sent.append(model.id)
        if model.id == failing:
            raise RuntimeError("HTTP 503: unavailable")
        yield "answer"

    return wire


def test_privacy_ask_repeats_for_second_model_on_same_aggregator(monkeypatch):
    models = [aggregator("openrouter/a", "vendor-a/model"), aggregator("openrouter/b", "vendor-b/model")]
    engine, _asked, sent = ask_router(monkeypatch, True, models)
    shown: list[str] = []
    engine.on_privacy_ask = lambda model, content, decision: shown.append(model.wire_model) or True
    setattr(engine, "_stream_openai", first_fails_with_503(sent, "openrouter/a"))  # noqa: B010
    events = run_stream(engine, "openrouter/a")
    assert any(e.get("delta") == "answer" for e in events)
    assert sent == ["openrouter/a", "openrouter/b"]
    assert shown == ["vendor-a/model", "vendor-b/model"]


def test_privacy_yes_kept_for_same_model_in_one_call(monkeypatch):
    # Two rows for one wire model on one provider and endpoint: the owner already said yes to that model.
    models = [aggregator("openrouter/a", "vendor-a/model"), aggregator("openrouter/a2", "vendor-a/model")]
    engine, asked, sent = ask_router(monkeypatch, True, models)
    setattr(engine, "_stream_openai", first_fails_with_503(sent, "openrouter/a"))  # noqa: B010
    events = run_stream(engine, "openrouter/a")
    assert any(e.get("delta") == "answer" for e in events)
    assert sent == ["openrouter/a", "openrouter/a2"]
    assert asked == ["openrouter/a"]


def test_privacy_no_covers_every_model_of_the_aggregator(monkeypatch):
    models = [aggregator("openrouter/a", "vendor-a/model"), aggregator("openrouter/b", "vendor-b/model")]
    engine, asked, sent = ask_router(monkeypatch, False, models)
    setattr(engine, "_stream_openai", first_fails_with_503(sent, "openrouter/a"))  # noqa: B010
    events = run_stream(engine, "openrouter/a")
    assert sent == []
    assert not any(e.get("delta") for e in events)
    assert asked == ["openrouter/a"]


def test_privacy_ask_again_for_other_provider(monkeypatch):
    models = [free_cloud("gpt-a", "openai"), free_cloud("claude-a", "anthropic")]
    engine, asked, sent = ask_router(monkeypatch, True, models)
    events = run_stream(engine, "gpt-a")
    assert any(e.get("delta") == "answer" for e in events)
    assert sent == ["gpt-a", "claude-a"]
    assert asked == ["gpt-a", "claude-a"]


def test_privacy_denied_stays_blocked(monkeypatch):
    models = [free_cloud("gpt-a", "openai"), free_cloud("gpt-b", "openai")]
    engine, asked, sent = ask_router(monkeypatch, False, models)
    events = run_stream(engine, "gpt-a")
    assert sent == []
    assert not any(e.get("delta") for e in events)
    assert any(e.get("error") for e in events)
    assert asked == ["gpt-a"]


def test_a_new_stream_call_asks_again(monkeypatch):
    models = [free_cloud("gpt-a", "openai"), free_cloud("claude-a", "anthropic")]
    engine, asked, _sent = ask_router(monkeypatch, True, models)
    run_stream(engine, "claude-a")
    run_stream(engine, "claude-a")
    assert asked == ["claude-a", "claude-a"]


def test_privacy_guard_runs_before_billing_guard(monkeypatch):
    order: list[str] = []
    engine = ModelRouter(Store())
    engine.set_billing({"paidAccess": True, "autoPaidUsage": True}, "allow-paid")
    real_guard = privacy.guard_egress
    real_billing = engine.guard

    def privacy_first(*a, **k):
        order.append("privacy")
        return real_guard(*a, **k)

    def billing_second(*a, **k):
        order.append("billing")
        return real_billing(*a, **k)

    monkeypatch.setattr(privacy, "guard_egress", privacy_first)
    setattr(engine, "guard", billing_second)  # noqa: B010

    async def good(model, messages, reasoning_effort=None, **extra):
        order.append("wire")
        yield "ok"

    setattr(engine, "_stream_openai", good)  # noqa: B010
    run_one(engine, free_cloud("gpt-a", "openai"))
    assert order == ["privacy", "billing", "wire"]


# ---- a small model that says "I will do it" and calls nothing ------------------------------------------------------


def says_then(second):
    """An Ollama wire that promises first, then answers the nudge with ``second``, then sums up."""

    def respond(body):
        turns = body["messages"]
        if turns[-1].get("content") == router_module.PROMISE_NUDGE:
            return [json.dumps({"message": {"role": "assistant", **second}, "done": True})]
        if turns[-1]["role"] == "tool":
            return [json.dumps({"message": {"role": "assistant", "content": "Ho gaya."}, "done": True})]
        return [json.dumps({"message": {"role": "assistant", "content": "Okay sir, I will set it."}, "done": True})]

    return respond


def test_a_promise_without_a_call_gets_one_hidden_round_that_makes_the_call(monkeypatch):
    call = {"type": "function", "function": {"index": 0, "name": "fs_read", "arguments": {"path": "a.txt"}}}
    chunks, client, tools = drive_wire(
        monkeypatch, "ollama", says_then({"content": "sure", "tool_calls": [call]}), ollama_model()
    )
    assert tools.calls == [("fs_read", {"path": "a.txt"})]
    heard = "".join(c for c in chunks if not c.startswith("\x1e"))
    # The words of the hidden round are never spoken; the answer after the tool's result is.
    assert "sure" not in heard
    assert heard.startswith("Okay sir, I will set it.")
    assert "Ho gaya." in heard
    assert len(client.bodies) == 3


def test_a_promise_no_tool_can_keep_ends_quietly_after_one_try(monkeypatch):
    chunks, client, tools = drive_wire(monkeypatch, "ollama", says_then({"content": "."}), ollama_model())
    assert "".join(c for c in chunks if not c.startswith("\x1e")) == "Okay sir, I will set it."
    assert len(client.bodies) == 2
    assert tools.calls == []
    # Without tools there is nothing to call, so nothing is asked again.
    _chunks, client, _tools = drive_wire(
        monkeypatch, "ollama", says_then({"content": "."}), ollama_model(), no_tools=True
    )
    assert len(client.bodies) == 1


@pytest.mark.parametrize(
    ("text", "promise"),
    [
        ("Okay sir, I will set an alarm for 6:00 AM tomorrow.", True),
        ("I've opened Calculator for you.", True),
        ("Theek hai, alarm laga deti hoon.", True),
        ("Volume kam kar diya sir!", True),
        ("ठीक है, अलार्म लगा देती हूँ।", True),
        ("Shukriya sir, aapki madad karke accha laga.", False),
        ("Chrome ek web browser hai jo Google ne banaya hai.", False),
        ("Kaunsi app kholni hai, kya main Chrome khol doongi?", False),
        ("", False),
        ("I will set out the history of alarms. " * 12, False),
    ],
)
def test_what_counts_as_a_promise(text, promise):
    assert router_module.promises_action(text) is promise


# ------------------------------------------------------------- the owner's spending cap
PRICE = {"usdPerMillion": {"input": 1.0, "output": 10.0}}


def capped_router(handler, budget, **price):
    engine, _spent = grant_router(handler)
    engine.set_billing({"paidAccess": True, "autoPaidUsage": True}, "allow-paid", budget)
    model = paid_cloud()
    model.options = {**model.options, **price}
    return engine, model


def answers_with(*pieces):
    async def handler(model, messages, reasoning_effort=None, wire_progress=None, **extra):
        if wire_progress is not None:
            wire_progress["requests"] += 1
        for piece in pieces:
            yield piece

    return handler


def test_a_reached_cap_refuses_a_paid_call_and_says_why():
    budget = {"configured": True, "allows": False, "reason": "the daily cap of $1.00 is reached ($1.02 spent)"}
    engine, model = capped_router(answers_with("no"), budget, **PRICE)
    with pytest.raises(router_module.billing.BillingBlocked, match=r"daily cap of \$1\.00 is reached"):
        run_one(engine, model)
    assert engine.take_uses()["uses"] == []


def test_under_a_cap_a_model_without_a_price_is_refused_and_never_free():
    budget = {"configured": True, "allows": True, "leftUsd": 5}
    engine, model = capped_router(answers_with("no"), budget)
    with pytest.raises(router_module.billing.BillingBlocked, match="cannot read what this costs"):
        run_one(engine, model)
    # Without a cap the same model answers, and the call is still handed to the desktop.
    engine, model = capped_router(answers_with("yes"), {"configured": False, "allows": True})
    run_one(engine, model)
    assert len(engine.take_uses()["uses"]) == 1


def test_the_reported_tokens_of_every_round_are_counted_once():
    notice = router_module.usage_notice
    handler = answers_with("one", notice(1000, 20), "two", notice(1500, 40))
    engine, model = capped_router(handler, {"configured": True, "allows": True, "leftUsd": 5}, **PRICE)
    run_one(engine, model)
    [row] = engine.take_uses()["uses"]
    assert (row["modelId"], row["promptTokens"], row["completionTokens"]) == (model.id, 2500, 60)
    assert row["estimated"] is False


def test_an_answer_without_a_count_is_estimated_and_not_taken_as_nothing():
    engine, model = capped_router(answers_with("word " * 100), {"configured": True, "allows": True}, **PRICE)
    run_one(engine, model)
    [row] = engine.take_uses()["uses"]
    assert row["estimated"] is True
    assert row["promptTokens"] > 0
    assert row["completionTokens"] > 50


def test_an_answer_he_stops_half_way_is_counted():
    engine, model = capped_router(answers_with(*["word "] * 50), {"configured": True, "allows": True}, **PRICE)

    async def stop_early():
        stream: Any = engine._stream_one(model, [{"role": "user", "content": "hi"}])
        async for _ in stream:
            break
        await stream.aclose()

    asyncio.run(stop_early())
    [row] = engine.take_uses()["uses"]
    assert row["promptTokens"] > 0
    assert row["completionTokens"] > 0


def test_a_call_refused_before_any_work_costs_nothing():
    engine, model = capped_router(
        raise_on_first_request(RuntimeError("HTTP 429: slow down"), requests=1),
        {"configured": True, "allows": True, "leftUsd": 5},
        **PRICE,
    )
    with pytest.raises(RuntimeError):
        run_one(engine, model)
    assert engine.take_uses()["uses"] == []


def test_the_kernel_holds_the_cap_itself_until_the_desktop_has_counted():
    handler = answers_with("long", router_module.usage_notice(1000, 100_000))
    engine, model = capped_router(handler, {"configured": True, "allows": True, "leftUsd": 1}, **PRICE)
    run_one(engine, model)
    with pytest.raises(router_module.billing.BillingBlocked, match="spending cap is reached"):
        run_one(engine, model)


def test_a_use_is_sent_again_until_the_desktop_acknowledges_it():
    engine, model = capped_router(answers_with("yes"), {"configured": False}, **PRICE)
    run_one(engine, model)
    first = engine.take_uses()
    assert len(engine.take_uses("another-run", 99)["uses"]) == 1
    assert engine.take_uses(first["run"], first["uses"][0]["seq"])["uses"] == []


def test_a_local_or_free_call_is_never_counted_as_spending():
    engine, model = capped_router(answers_with("yes"), {"configured": True, "allows": False}, **PRICE)
    model.options = {"type": "cloud", "access": "free"}
    run_one(engine, model)
    assert engine.take_uses()["uses"] == []
