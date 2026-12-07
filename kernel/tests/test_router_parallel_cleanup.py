"""A multi-model turn never leaves a leg running: closing the stream or cancelling the turn cancels every pump."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from router import Model, ModelRouter, _cancel_and_settle  # noqa: E402

OLLAMA = "http://127.0.0.1:11434"
LMSTUDIO = "http://127.0.0.1:1234/v1"


class Store:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def two_local_models() -> ModelRouter:
    router = ModelRouter(Store())
    for mid, provider, endpoint in (("ollama:fast", "ollama", OLLAMA), ("lmstudio:slow", "lmstudio", LMSTUDIO)):
        router._models[mid] = Model(
            id=mid,
            label=mid,
            provider=provider,
            endpoint=endpoint,
            role="brain",
            options={"type": "local", "access": "free"},
        )
    return router


def install_legs(router: ModelRouter, state: dict) -> None:
    """`ollama:fast` answers at once then waits; `lmstudio:slow` never answers. Both record their cleanup."""

    async def fake(model, _messages, _explicit=False, **_kw):
        state.setdefault("opened", []).append(model.id)
        try:
            if model.id == "ollama:fast":
                yield "first"
            await asyncio.sleep(3600)
            yield "never"
        finally:
            state.setdefault("closed", []).append(model.id)

    setattr(router, "_stream_one", fake)  # noqa: B010 — a fake provider call


def test_closing_the_stream_cancels_every_leg_and_frees_it():
    router = two_local_models()
    state: dict = {}
    install_legs(router, state)

    async def run():
        stream = router.stream(prompt="hello", model_ids=["ollama:fast", "lmstudio:slow"], parallel=True)
        first = await asyncio.wait_for(stream.__anext__(), 5)
        assert first.get("delta") == "first"
        await getattr(stream, "aclose")()  # noqa: B009
        return [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]

    leftover = asyncio.run(run())
    assert sorted(state["opened"]) == ["lmstudio:slow", "ollama:fast"]
    assert sorted(state["closed"]) == ["lmstudio:slow", "ollama:fast"]
    assert leftover == []


def test_cancelling_the_turn_cancels_every_leg():
    router = two_local_models()
    state: dict = {}
    install_legs(router, state)

    async def run():
        async def consume():
            async for _ in router.stream(prompt="hello", model_ids=["ollama:fast", "lmstudio:slow"], parallel=True):
                pass

        task = asyncio.create_task(consume())
        for _ in range(100):
            await asyncio.sleep(0.01)
            if len(state.get("opened", [])) == 2:
                break
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]

    leftover = asyncio.run(run())
    assert sorted(state["closed"]) == ["lmstudio:slow", "ollama:fast"]
    assert leftover == []


def test_settle_is_a_no_op_for_finished_tasks_and_reads_failures():
    async def run():
        async def fails():
            raise RuntimeError("leg failed")

        async def fine():
            return 1

        tasks = [asyncio.create_task(fails()), asyncio.create_task(fine())]
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        await _cancel_and_settle(tasks)
        await _cancel_and_settle(tasks)
        return [t.done() for t in tasks]

    assert asyncio.run(run()) == [True, True]
