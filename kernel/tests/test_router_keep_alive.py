"""ollama_keep_alive reads the shared plan in config/chat-tiers.json; the env var still wins."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import router  # noqa: E402

ENV = "FRIDAY_OLLAMA_KEEP_ALIVE"


def _plan(tmp_path: Path, monkeypatch, keep_alive) -> None:
    path = tmp_path / "chat-tiers.json"
    path.write_text(json.dumps({"ollamaSettings": {"keep_alive": keep_alive}}), encoding="utf-8")
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", path)


def test_plan_value_is_read(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _plan(tmp_path, monkeypatch, "45m")
    assert router.ollama_keep_alive() == "45m"


def test_shipped_plan_says_20m(monkeypatch) -> None:
    # One keep_alive table (config/chat-tiers.json keepAliveByClass): a best or fast model rests 20 minutes at most;
    # the app's own idle sweep (config/capability-ttl.json) unloads sooner on a smaller PC.
    monkeypatch.delenv(ENV, raising=False)
    assert router.ollama_keep_alive() == "20m"


def test_env_wins_over_plan(monkeypatch, tmp_path) -> None:
    _plan(tmp_path, monkeypatch, "45m")
    monkeypatch.setenv(ENV, "5m")
    assert router.ollama_keep_alive() == "5m"
    monkeypatch.setenv(ENV, "0")
    assert router.ollama_keep_alive() == 0
    monkeypatch.setenv(ENV, "-1")
    assert router.ollama_keep_alive() == -1


def test_plan_int_form_is_kept(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _plan(tmp_path, monkeypatch, 0)
    assert router.ollama_keep_alive() == 0


def test_unreadable_plan_falls_back_to_20m(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tmp_path / "missing.json")
    assert router.ollama_keep_alive() == "20m"


def test_bad_plan_value_falls_back_to_20m(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _plan(tmp_path, monkeypatch, ["x"])
    assert router.ollama_keep_alive() == "20m"


def test_hostile_env_values_never_raise_and_fall_back_to_the_plan(monkeypatch, tmp_path) -> None:
    _plan(tmp_path, monkeypatch, "45m")
    for bad in ("--5", "٣", "²", "5 m", "1e3", "5m;x", "+5", "5.5"):
        monkeypatch.setenv(ENV, bad)
        assert router.ollama_keep_alive() == "45m", bad
    monkeypatch.setenv(ENV, "٣")
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", tmp_path / "missing.json")
    assert router.ollama_keep_alive() == "20m"


def test_duration_forms_are_kept(monkeypatch, tmp_path) -> None:
    _plan(tmp_path, monkeypatch, "45m")
    for ok in ("500ms", "30s", "2h", "90"):
        monkeypatch.setenv(ENV, ok)
        assert router.ollama_keep_alive() == (90 if ok == "90" else ok)


def _classed(tmp_path: Path, monkeypatch, by_class: object, keep_alive="30m") -> None:
    path = tmp_path / "chat-tiers.json"
    path.write_text(
        json.dumps({"ollamaSettings": {"keep_alive": keep_alive, "keepAliveByClass": by_class}}), encoding="utf-8"
    )
    monkeypatch.setattr(router, "_CHAT_TIERS_PATH", path)


def _model(model_id: str, **options):
    return router.Model(
        id=model_id,
        label=model_id,
        provider="ollama",
        endpoint="http://127.0.0.1:11434",
        role="brain",
        options={"type": "local", **options},
    )


def test_class_table_picks_fast_for_the_voice_model_and_best_for_the_rest(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _classed(tmp_path, monkeypatch, {"fast": "10m", "best": "5m", "embed": "90s"})
    monkeypatch.setattr(router, "voice_fast_tags", lambda: ["qwen3.5:0.8b"])
    assert router.ollama_keep_alive(_model("ollama:qwen3.5:0.8b")) == "10m"
    assert router.ollama_keep_alive(_model("ollama:llama3")) == "5m"
    assert router.ollama_keep_alive() == "5m"
    assert router.embed_keep_alive() == "90s"


def test_pinned_model_stays_resident_and_env_still_wins(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _classed(tmp_path, monkeypatch, {"best": "5m"})
    assert router.ollama_keep_alive(_model("ollama:llama3", pinned=True)) == -1
    assert router.ollama_keep_alive(_model("ollama:llama3", pinned=False)) == "5m"
    monkeypatch.setenv(ENV, "1m")
    assert router.ollama_keep_alive(_model("ollama:llama3", pinned=True)) == "1m"
    assert router.embed_keep_alive() == "1m"


def test_a_missing_or_bad_class_value_falls_back_to_the_plain_value(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    _classed(tmp_path, monkeypatch, {"best": "soon", "fast": True}, keep_alive="25m")
    assert router.ollama_keep_alive(_model("ollama:llama3")) == "25m"
    assert router.embed_keep_alive() == "2m"
    _classed(tmp_path, monkeypatch, "not a table", keep_alive="25m")
    assert router.ollama_keep_alive(_model("ollama:llama3")) == "25m"


def test_what_the_desktop_sends_with_a_turn_wins_over_the_class_and_the_env_over_both(monkeypatch) -> None:
    monkeypatch.delenv(ENV, raising=False)
    # Live voice or "keep loaded": every request resets Ollama's clock, so the pin has to travel with each turn.
    token = router.KEEP_ALIVE.set(router.clean_keep_alive(-1))
    try:
        assert router.ollama_keep_alive() == -1
        monkeypatch.setenv(ENV, "5m")
        assert router.ollama_keep_alive() == "5m"
    finally:
        router.KEEP_ALIVE.reset(token)
    monkeypatch.delenv(ENV, raising=False)
    assert router.ollama_keep_alive() == "20m"


def test_a_bad_keep_alive_of_the_desktop_is_dropped() -> None:
    for bad in (None, True, 0, "0", -2, "soon", "", [], {}, 1.5):
        assert router.clean_keep_alive(bad) is None, bad
    assert router.clean_keep_alive("-1") == -1
    assert router.clean_keep_alive("20m") == "20m"
    assert router.clean_keep_alive(600) == 600
