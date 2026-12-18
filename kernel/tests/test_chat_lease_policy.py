"""The kernel's ask for the desktop governor's slot: a typed chat turn is held back only by Stop everything; the
background owners (the embedder) keep a refusal for a busy lane. A fake desktop answers through ``settle_lease_ask``:
no network, no clock."""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

_root = Path(tempfile.mkdtemp(prefix="friday-lease-"))
os.environ.setdefault("FRIDAY_DATA_DIR", str(_root / "data"))
os.environ.setdefault("FRIDAY_WORKSPACE_ROOT", str(_root))
os.environ.setdefault("FRIDAY_BRIDGE_TOKEN", "contract-token")

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import main as kernel_main  # noqa: E402


def _ask(monkeypatch, owner: str, decide, wait_s: float = 0.2):
    """The kernel's own ask: a fake desktop answers through ``settle_lease_ask`` (or never answers)."""
    sent: list[dict] = []

    async def broadcast(message):
        sent.append(message)
        if message["type"] == "governor.lease.ask" and decide is not None:
            granted, reason = decide
            kernel_main.settle_lease_ask(message["data"]["id"], granted, reason)

    monkeypatch.setattr(kernel_main, "DESKTOP_CLIENTS", {object()})
    monkeypatch.setattr(kernel_main, "broadcast", broadcast)
    state, release = asyncio.run(kernel_main.ask_desktop_lease(owner, wait_s))
    return state, sent


def test_a_typed_chat_turn_is_held_back_only_by_stop_everything(monkeypatch):
    # A busy load lane, a slow answer or a queue that is full never fail a typed turn: it goes on.
    assert _ask(monkeypatch, "chat", (False, "waited"))[0] == "none"
    assert _ask(monkeypatch, "chat", (False, "queue-full"))[0] == "none"
    assert _ask(monkeypatch, "chat", None)[0] == "none"
    assert _ask(monkeypatch, "chat", (False, "halted"))[0] == "refused"
    assert _ask(monkeypatch, "chat", (True, ""))[0] == "granted"


def test_the_embedder_still_gets_a_refusal_for_a_busy_lane(monkeypatch):
    # The background owners keep the old answer: a held-back load is a refusal, so the embedder waits its turn.
    assert _ask(monkeypatch, "embedder", (False, "waited"))[0] == "refused"
    assert _ask(monkeypatch, "embedder", None)[0] == "refused"
