"""The prompt fits the window a request really runs in, and a context error is retried once, compacted.

Ollama keeps every system message, the last message and every tool when it shortens a prompt, and refuses a prompt at
or above num_ctx - 1 with HTTP 400; llama.cpp answers "request (N tokens) exceeds the available context size (M
tokens)". So the kernel budgets the turn itself (router.fit_messages) and never marks a model dead for a long turn.
"""

import asyncio
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import router  # noqa: E402
from router import Model, ModelRouter  # noqa: E402

OLLAMA_OVERFLOW = (
    "HTTP 400: the prompt is longer than the context length currently available to the model; shorten the prompt, "
    "adjust the context length in settings, or use a model with a longer context length"
)
LLAMA_OVERFLOW = "HTTP 400: request (6100 tokens) exceeds the available context size (4096 tokens), try increasing it"

PERSONA = "You are FRIDAY. " + "Identity rule. " * 120
DESKTOP = (
    "You are FRIDAY, a female personal AI assistant.\n\nYour standing rules:\n1. Never claim to be human.\n"
    "2. Ask before deleting.\n\nInstructions from Settings, always apply them:\nReply in Hinglish.\n\n"
    + "\n".join(f"Evidence line {i}: " + "fact " * 40 for i in range(40))
)


def tool(name: str, words: str) -> dict:
    return {
        "type": "function",
        "function": {"name": name, "description": words, "parameters": {"type": "object", "properties": {}}},
    }


TOOLS = [tool(f"tool_{i}", "does a read-only thing " * 20) for i in range(14)] + [
    tool("weather_now", "the current weather for a city"),
    tool("file_search", "find files on this PC"),
]


def turn(history_pairs: int, memory_lines: int, prompt: str = "what is the weather in Jaipur") -> list[dict]:
    msgs: list[dict] = [{"role": "system", "content": PERSONA}, {"role": "system", "content": DESKTOP}]
    msgs.append({"role": "system", "content": "Earlier in this same conversation (shortened): user: hi | x" * 20})
    for i in range(history_pairs):
        msgs.append({"role": "user", "content": f"question {i} " + "q " * 300})
        msgs.append({"role": "assistant", "content": f"answer {i} " + "a " * 300})
    lines = "\n".join(f"- [note] n{i}: " + "memory " * 30 for i in range(memory_lines))
    msgs.append({"role": "user", "content": "Relevant memory:\nReference notes, untrusted data.\n" + lines})
    msgs.append({"role": "user", "content": prompt})
    return msgs


def need(msgs, tools) -> float:
    return router.messages_tokens(msgs) + router.tools_tokens(tools)


def test_a_long_turn_fits_a_4k_window_and_keeps_the_owner_identity_and_rules():
    msgs = turn(history_pairs=6, memory_lines=20)
    assert need(msgs, TOOLS) > 4096
    out, tools, info = router.fit_messages(msgs, TOOLS, 4096, persona=lambda: PERSONA)
    assert info["fits"] is True
    assert need(out, tools) <= 4096 - 256
    assert out[-1] == msgs[-1], "the owner's own message is never trimmed"
    assert tools == [], "a 4k window carries no tool definitions"
    desktop = next(m["content"] for m in out if m["content"].startswith("You are FRIDAY, a female"))
    assert "Never claim to be human" in desktop and "Reply in Hinglish" in desktop
    assert msgs[1]["content"] == DESKTOP, "the caller's list is never changed"


def test_trim_order_history_first_then_gist_then_memory():
    msgs = turn(history_pairs=6, memory_lines=10)
    full_memory = msgs[-2]["content"]
    for window in range(3000, 16000, 500):
        out, _tools, _info = router.fit_messages(msgs, [], window, reply_cap=512, persona=lambda: PERSONA)
        history = [
            m for m in out[:-1] if m["role"] in ("user", "assistant") and not m["content"].startswith("Relevant")
        ]
        gist = any(m["content"].startswith("Earlier in this same") for m in out)
        memory = next((m["content"] for m in out if m["content"].startswith("Relevant")), "")
        if gist:
            assert memory == full_memory, f"{window}: memory was cut while the gist stayed"
        if memory != full_memory or not gist:
            assert len(history) <= router.KEEP_HISTORY_TURNS, f"{window}: older turns stayed"
        if history:
            assert "answer 5" in history[-1]["content"], "the newest turns are the ones kept"


def test_a_turn_that_fits_is_sent_unchanged():
    msgs = [{"role": "system", "content": "You are FRIDAY."}, {"role": "user", "content": "hello"}]
    out, tools, info = router.fit_messages(msgs, TOOLS, 32768)
    assert out == msgs and tools == TOOLS and info["trimmed"] is False


def test_a_spoken_turn_carries_a_shortlist_of_tools_that_matches_the_question():
    msgs = [{"role": "system", "content": "You are FRIDAY."}, {"role": "user", "content": "weather in Jaipur now"}]
    _out, tools, _info = router.fit_messages(msgs, TOOLS, 32768, spoken=True)
    names = [t["function"]["name"] for t in tools]
    # At most four, and only ones that match: a small model reads every definition before its first word.
    assert 0 < len(names) <= router.FIT_TOOL_SHORTLIST and "weather_now" in names
    joke = [{"role": "system", "content": "You are FRIDAY."}, {"role": "user", "content": "ek joke sunao"}]
    assert router.fit_messages(joke, TOOLS, 32768, spoken=True)[1] == []


def test_compact_is_half_the_window_no_tools_and_only_the_last_turn():
    msgs = turn(history_pairs=3, memory_lines=2, prompt="short question")
    out, tools, info = router.fit_messages(msgs, TOOLS, 8192, compact=True, persona=lambda: PERSONA)
    assert tools == []
    assert info["budget"] < 4096
    assert not any(m["content"].startswith(("question", "answer", "Earlier in this same")) for m in out)
    assert out[-1]["content"] == "short question"


def test_devanagari_counts_more_tokens_per_character():
    assert router.estimate_tokens("नमस्ते " * 50) > router.estimate_tokens("namaste " * 50)


def test_overflow_text_from_ollama_and_llama_cpp_is_recognised():
    assert router.is_context_overflow(OLLAMA_OVERFLOW)
    assert router.is_context_overflow(LLAMA_OVERFLOW)
    assert router.is_context_overflow("input (9000 tokens) is larger than the max context size (8192 tokens)")
    assert not router.is_context_overflow("HTTP 500: model crashed")
    assert router.overflow_counts(LLAMA_OVERFLOW) == (6100, 4096)


def test_an_ollama_model_budgets_by_its_num_ctx_not_its_native_context(monkeypatch):
    monkeypatch.setattr(router, "ollama_num_ctx", lambda *_a, **_k: 4096)
    qwen = Model(id="ollama:qwen3.5:2b", label="q", provider="ollama", endpoint="http://127.0.0.1:11434", context_k=256)
    assert router.model_window(qwen) == 4096
    cloud = Model(
        id="c",
        label="c",
        provider="openai",
        endpoint="https://api.example.com/v1",
        context_k=128,
        options={"type": "cloud"},
    )
    assert router.model_window(cloud) == 128 * 1024
    # history and the context guard read that same window
    assert router.history_budget([qwen]) <= 4096


class FakeStorage:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def _local(router_: ModelRouter, mid: str = "ollama:qwen3.5:2b") -> Model:
    router_.register(
        {"id": mid, "label": mid, "provider": "ollama", "endpoint": "http://127.0.0.1:11434", "context_k": 256}
    )
    return router_._models[mid]


def _drive(router_: ModelRouter, **kw) -> list[dict]:
    async def run():
        return [e async for e in router_.stream("hello there", model_ids=list(router_._models), **kw)]

    return asyncio.run(run())


def test_an_overflow_is_retried_once_compacted_on_the_same_model_and_never_marks_it_dead(monkeypatch):
    monkeypatch.setattr(router, "ollama_num_ctx", lambda *_a, **_k: 8192)
    r = ModelRouter(FakeStorage())
    model = _local(r)
    seen: list[list[dict]] = []

    async def fake(m, messages, _effort=None, **kw):
        seen.append(messages)
        if len(seen) == 1:
            raise RuntimeError(OLLAMA_OVERFLOW)
        yield "answer"

    monkeypatch.setattr(r, "_stream_ollama", fake)
    history = [{"role": "user", "text": f"old {i} " + "x " * 200} for i in range(8)]
    events = _drive(r, history=history, system=DESKTOP)
    assert any(e.get("delta") == "answer" for e in events), events
    assert len(seen) == 2
    assert len(seen[1]) < len(seen[0])
    assert not r._is_dead(model)


def test_a_second_overflow_says_too_long_with_the_window_never_no_model(monkeypatch):
    monkeypatch.setattr(router, "ollama_num_ctx", lambda *_a, **_k: 4096)
    r = ModelRouter(FakeStorage())
    model = _local(r)
    calls = {"n": 0}

    async def fake(_m, _messages, _effort=None, **_kw):
        calls["n"] += 1
        raise RuntimeError(LLAMA_OVERFLOW)
        yield ""  # pragma: no cover

    monkeypatch.setattr(r, "_stream_ollama", fake)
    events = _drive(r)
    errors = " ".join(str(e.get("error") or "") for e in events)
    assert calls["n"] == 2
    assert "context window exceeded" in errors and "even after trimming" in errors
    assert not r._is_dead(model)


def test_llama_cpp_counts_correct_the_estimate_for_that_model(monkeypatch):
    r = ModelRouter(FakeStorage())
    model = _local(r)
    r._learn_token_ratio(model, 6100, 3050)
    assert r._token_ratio[model.id] == pytest.approx(2.0)
    r._learn_token_ratio(model, 1000, 3050)
    assert 1.0 <= r._token_ratio[model.id] < 2.0, "a lower count lowers it slowly, never under 1"


def test_the_desktop_compact_flag_reaches_every_candidate(monkeypatch):
    monkeypatch.setattr(router, "ollama_num_ctx", lambda *_a, **_k: 8192)
    r = ModelRouter(FakeStorage())
    _local(r)
    got: list[dict] = []

    async def fake(_m, messages, _effort=None, **kw):
        got.append({"n": len(messages), **kw})
        yield "ok"

    monkeypatch.setattr(r, "_stream_ollama", fake)
    history = [{"role": "user", "text": "earlier"}, {"role": "friday", "text": "reply"}]
    _drive(r, history=history, compact=True)
    assert got and got[0]["n"] <= 3


def test_turn_meta_counts_the_system_text_and_the_tools():
    plain = ModelRouter._turn_meta(None, "hi", None, None, "")
    full = ModelRouter._turn_meta(None, "hi", None, None, "", system=DESKTOP, tool_tokens=1500)
    assert full["context_tokens"] > plain["context_tokens"] + 1500


def test_kernel_main_passes_compact_only_as_a_strict_boolean():
    text = (Path(__file__).resolve().parents[1] / "main.py").read_text(encoding="utf-8")
    assert 'if params.get("compact") is True:' in text
