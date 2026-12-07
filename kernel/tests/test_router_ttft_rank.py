"""The kernel ranks a spoken turn on time to first words, which the desktop measures and sends in each model's
options as `ttft_ms`. A model that talks long (a big total duration) must not lose its voice rank for it, and a
model with no measurement keeps the old order. Chat ranking is unchanged."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from router import ModelRouter  # noqa: E402


def rank(candidate: Any, surface: str):
    return ModelRouter.rank_key(cast(Any, candidate), surface=surface)


def model(**options) -> Any:
    return SimpleNamespace(
        id="m",
        role="brain",
        provider="ollama",
        endpoint="http://127.0.0.1:11434",
        context_k=32,
        options=options,
    )


def test_voice_rank_uses_first_words_not_the_whole_duration():
    quick_start_long_answer = model(avg_ms=9000, ttft_ms=200)
    slow_start_short_answer = model(avg_ms=1500, ttft_ms=1500)
    quick = rank(quick_start_long_answer, "voice")
    slow = rank(slow_start_short_answer, "voice")
    assert quick > slow


def test_voice_rank_without_a_measurement_keeps_the_duration_score():
    fast = rank(model(avg_ms=500), "voice")
    slow = rank(model(avg_ms=5000), "voice")
    assert fast > slow


def test_chat_rank_ignores_the_voice_signal():
    a = rank(model(quality=0.9, ttft_ms=5000), "chat")
    b = rank(model(quality=0.5, ttft_ms=100), "chat")
    assert a > b
