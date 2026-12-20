"""context_guard swaps a pick whose window is too small, and never widens egress or cost."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from router import ModelRouter


class FakeStorage:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def local(name: str, context_k: int, **extra):
    # A local engine that serves its declared context (llama.cpp); an Ollama model runs in the num_ctx FRIDAY sends,
    # which the Ollama test below pins.
    return {
        "id": name,
        "label": name,
        "provider": "llamacpp",
        "endpoint": "http://127.0.0.1:9000/v1",
        "role": "brain",
        "context_k": context_k,
        "options": {"type": "local"},
        **extra,
    }


def ollama(name: str, context_k: int):
    return {
        "id": name,
        "label": name,
        "provider": "ollama",
        "endpoint": "http://127.0.0.1:11434",
        "role": "brain",
        "context_k": context_k,
    }


def cloud(name: str, context_k: int, access: str):
    return {
        "id": name,
        "label": name,
        "provider": "openai",
        "endpoint": "https://api.openai.com/v1",
        "role": "brain",
        "context_k": context_k,
        "options": {"type": "cloud", "access": access},
    }


def test_swaps_to_a_local_model_with_room():
    router = ModelRouter(FakeStorage())
    router.register(local("small", 8))
    router.register(local("big", 64))
    pick = router.context_guard(router._models["small"], 20_000)
    assert pick is not None and pick.id == "big"


def test_keeps_the_pick_when_it_already_fits_or_nothing_has_room():
    router = ModelRouter(FakeStorage())
    router.register(local("small", 8))
    router.register(local("other", 8))
    fits = router.context_guard(router._models["small"], 2_000)
    assert fits is not None and fits.id == "small"
    nothing_bigger = router.context_guard(router._models["small"], 50_000)
    assert nothing_bigger is not None and nothing_bigger.id == "small"
    assert router.context_guard(None, 50_000) is None


def test_an_ollama_window_is_the_num_ctx_it_is_sent_not_its_native_context(monkeypatch):
    import router as router_module

    monkeypatch.setattr(router_module, "ollama_num_ctx", lambda *_a, **_k: 8192)
    router = ModelRouter(FakeStorage())
    router.register(ollama("small", 256))
    router.register(ollama("big", 1000))
    # both run in an 8k window: swapping cannot help, so the pick stands even though both declare a huge context
    pick = router.context_guard(router._models["small"], 20_000)
    assert pick is not None and pick.id == "small"
    router.register(local("served-big", 64))
    pick = router.context_guard(router._models["small"], 20_000)
    assert pick is not None and pick.id == "served-big"


def test_never_moves_a_local_pick_to_the_cloud():
    router = ModelRouter(FakeStorage())
    router.register(local("small", 8))
    router.register(cloud("big-cloud", 1000, "free"))
    pick = router.context_guard(router._models["small"], 50_000)
    assert pick is not None and pick.id == "small"


def test_never_moves_to_a_different_billing_class():
    router = ModelRouter(FakeStorage())
    router.register(cloud("free-small", 8, "free"))
    router.register(cloud("paid-big", 1000, "paid"))
    pick = router.context_guard(router._models["free-small"], 50_000)
    assert pick is not None and pick.id == "free-small"


def test_measured_quality_only_reorders_equal_models():
    router = ModelRouter(FakeStorage())
    router.register(local("plain", 8))
    router.register(local("measured", 8, options={"quality": 0.9, "wins": 3}))
    ranked = sorted(router._models.values(), key=lambda m: router.rank_key(m, "brain", "chat"), reverse=True)
    assert ranked[0].id == "measured"
    # With no measurement the two are the same rank: the overlay is neutral until something is measured.
    router.register(local("also-plain", 8))
    assert router.rank_key(router._models["plain"], "brain", "chat") == router.rank_key(
        router._models["also-plain"], "brain", "chat"
    )


def test_a_spoken_turn_keeps_the_fast_pick_while_its_window_holds_a_fitted_turn():
    router = ModelRouter(FakeStorage())
    router.register(local("fast", 8))
    router.register(local("tiny", 2))
    router.register(local("big", 64))
    # voice: the 8k fast model keeps the turn (the prompt budget trims it to fit), typed chat moves to the big one
    spoken = router.context_guard(router._models["fast"], 20_000, "voice")
    assert spoken is not None and spoken.id == "fast"
    typed = router.context_guard(router._models["fast"], 20_000, "chat")
    assert typed is not None and typed.id == "big"
    # a 2k window is too small even for a fitted spoken turn: the guard still swaps it
    tiny = router.context_guard(router._models["tiny"], 20_000, "voice")
    assert tiny is not None and tiny.id == "big"
