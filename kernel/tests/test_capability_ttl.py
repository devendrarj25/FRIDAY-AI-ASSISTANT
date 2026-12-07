"""capability_ttl reads the shared idle table in either shape and survives a missing or broken file."""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import capability_ttl  # noqa: E402


def point(monkeypatch, tmp_path, content) -> None:
    path = tmp_path / "ttl.json"
    if content is not None:
        path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    monkeypatch.setattr(capability_ttl, "_PATH", path)
    monkeypatch.delenv("FRIDAY_CAPABILITY_TTL_SCALE", raising=False)


def test_defaults_when_the_file_is_missing_or_broken(monkeypatch, tmp_path):
    point(monkeypatch, tmp_path, None)
    assert capability_ttl.idle_seconds("module", 120) == 120
    point(monkeypatch, tmp_path, "{broken")
    assert capability_ttl.idle_seconds("module", 120) == 120
    point(monkeypatch, tmp_path, [1, 2])
    assert capability_ttl.idle_seconds("module", 120) == 120


def test_both_shapes_and_bad_values(monkeypatch, tmp_path):
    point(monkeypatch, tmp_path, {"kernel": {"moduleIdleSec": 30}, "kinds": {"embedder": {"idleMs": 45000}}})
    assert capability_ttl.idle_seconds("module", 120) == 30
    assert capability_ttl.idle_seconds("embedder", 120) == 45
    assert capability_ttl.idle_seconds("stt", 600) == 600
    point(monkeypatch, tmp_path, {"kernel": {"moduleIdleSec": -5}, "kinds": {"module": {"idleSec": True}}})
    assert capability_ttl.idle_seconds("module", 120) == 120


def test_scale_is_clamped_and_a_bad_value_is_ignored(monkeypatch, tmp_path):
    point(monkeypatch, tmp_path, {"kernel": {"moduleIdleSec": 10}})
    monkeypatch.setenv("FRIDAY_CAPABILITY_TTL_SCALE", "0.5")
    assert capability_ttl.idle_seconds("module", 120) == 5
    monkeypatch.setenv("FRIDAY_CAPABILITY_TTL_SCALE", "999")
    assert capability_ttl.idle_seconds("module", 120) == 80
    monkeypatch.setenv("FRIDAY_CAPABILITY_TTL_SCALE", "abc")
    assert capability_ttl.idle_seconds("module", 120) == 10
    monkeypatch.setenv("FRIDAY_CAPABILITY_TTL_SCALE", "-1")
    assert capability_ttl.idle_seconds("module", 120) == 10
