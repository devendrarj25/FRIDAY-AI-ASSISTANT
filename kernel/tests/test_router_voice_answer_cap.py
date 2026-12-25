"""A spoken turn's reply cap reaches the Anthropic handler as its answer room, and a chat turn's does not."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from router import ModelRouter


class FakeStorage:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def _model(router: ModelRouter):
    return router.register(
        {
            "id": "cloud-brain",
            "label": "cloud-brain",
            "provider": "anthropic",
            "endpoint": "https://api.anthropic.com/v1",
            "role": "brain",
            "context_k": 200,
            "options": {"type": "cloud"},
        }
    )


def _run(surface: str | None) -> dict:
    router = ModelRouter(FakeStorage())
    model = _model(router)
    seen: dict = {}

    async def handler(_model, _messages, _effort, max_tokens=None, answer_cap=None):
        seen["max_tokens"] = max_tokens
        seen["answer_cap"] = answer_cap
        yield "ok"

    async def collect():
        out = []
        async for chunk in router._fitted_attempt(
            handler,
            model,
            [{"role": "user", "content": "hello"}],
            [],
            200_000,
            None,
            {"max_tokens": 300},
            300,
            surface,
            False,
        ):
            out.append(chunk)
        return out

    assert asyncio.run(collect()) == ["ok"]
    return seen


def test_voice_turn_passes_its_reply_cap_as_answer_room():
    assert _run("voice") == {"max_tokens": 300, "answer_cap": 300}


def test_chat_turn_keeps_no_answer_cap():
    assert _run(None)["answer_cap"] is None


def test_handler_without_the_keyword_is_called_as_before():
    router = ModelRouter(FakeStorage())
    model = _model(router)

    async def handler(_model, _messages, _effort, max_tokens=None):
        yield str(max_tokens)

    async def collect():
        return [
            c
            async for c in router._fitted_attempt(
                handler,
                model,
                [{"role": "user", "content": "hi"}],
                [],
                200_000,
                None,
                {"max_tokens": 300},
                300,
                "voice",
                False,
            )
        ]

    assert asyncio.run(collect()) == ["300"]
