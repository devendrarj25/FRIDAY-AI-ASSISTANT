"""Chat uses the model setup planned: the planned chat tag (runtime/chat-ctx.json) ranks first among ready local
models, an owner-set pick still wins, and a planned model that is not installed is ignored."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import router  # noqa: E402
from router import ModelRouter  # noqa: E402


class FakeStorage:
    def models(self):
        return []

    def upsert_model(self, _row):
        return None


def local(tag: str, context_k: int = 32, status: str = "ready") -> dict:
    return {
        "id": f"ollama:{tag}",
        "label": tag,
        "provider": "ollama",
        "endpoint": "http://127.0.0.1:11434",
        "role": "brain",
        "context_k": context_k,
        "status": status,
        "options": {"model": tag},
    }


def _plan(monkeypatch, tmp_path, tag: str) -> None:
    root = tmp_path / "root"
    (root / "runtime").mkdir(parents=True, exist_ok=True)
    (root / "runtime" / "chat-ctx.json").write_text(json.dumps({"tag": tag, "numCtx": 8192}), encoding="utf-8")
    monkeypatch.setenv("FRIDAY_ROOT", str(root))


def test_the_planned_chat_model_is_picked_first(monkeypatch, tmp_path):
    _plan(monkeypatch, tmp_path, "granite3.3:8b")
    r = ModelRouter(FakeStorage())
    # The wider model would win on context alone; the plan says this PC chats on the 8B one.
    r.register(local("mistral-nemo:12b", context_k=128))
    r.register(local("granite3.3:8b", context_k=32))
    pick = r.best_available("brain", surface="chat")
    assert pick is not None and pick.id == "ollama:granite3.3:8b"
    assert router.is_planned_chat_model(r._models["ollama:granite3.3:8b"]) is True


def test_without_a_plan_the_old_order_stands(monkeypatch, tmp_path):
    monkeypatch.delenv("FRIDAY_ROOT", raising=False)
    r = ModelRouter(FakeStorage())
    r.register(local("mistral-nemo:12b", context_k=128))
    r.register(local("granite3.3:8b", context_k=32))
    pick = r.best_available("brain", surface="chat")
    assert pick is not None and pick.id == "ollama:mistral-nemo:12b"


def test_a_planned_model_that_is_not_installed_is_ignored(monkeypatch, tmp_path):
    _plan(monkeypatch, tmp_path, "granite3.3:8b")
    r = ModelRouter(FakeStorage())
    r.register(local("mistral-nemo:12b", context_k=128))
    r.register(local("granite3.3:8b", context_k=32, status="unavailable"))
    pick = r.best_available("brain", surface="chat")
    assert pick is not None and pick.id == "ollama:mistral-nemo:12b"


def test_the_plan_is_a_rank_hint_only_and_never_a_cloud_model(monkeypatch, tmp_path):
    _plan(monkeypatch, tmp_path, "gpt-4o")
    cloud = {
        "id": "openai:gpt-4o",
        "label": "gpt-4o",
        "provider": "openai",
        "endpoint": "https://api.openai.com/v1",
        "role": "brain",
        "options": {"type": "cloud", "access": "free", "model": "gpt-4o"},
    }
    r = ModelRouter(FakeStorage())
    r.register(cloud)
    assert router.is_planned_chat_model(r._models["openai:gpt-4o"]) is False


def test_the_record_is_reread_when_it_changes(monkeypatch, tmp_path):
    _plan(monkeypatch, tmp_path, "granite3.3:8b")
    assert router.planned_chat_tag() == "granite3.3:8b"
    _plan(monkeypatch, tmp_path, "mistral-nemo:12b")
    assert router.planned_chat_tag() == "mistral-nemo:12b"
