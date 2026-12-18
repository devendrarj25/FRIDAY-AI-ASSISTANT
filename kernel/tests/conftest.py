"""Kernel suite fixtures. The network guard applies to every test."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from network_guard import install  # noqa: E402

# CI lanes that are meant to carry the voice wheels set this: a missing voice wheel then fails the test instead of
# skipping it (a skip hides a whole group of tests behind a green run). Unset, a developer PC without the wheels
# still skips, as before.
VOICE_REQUIRED_ENV = "FRIDAY_CI_REQUIRE_VOICE"
VOICE_WHEELS = frozenset({"faster_whisper", "onnxruntime", "onnx_asr", "numpy", "av", "stt", "voice_runtime"})


def voice_required(environ=None) -> bool:
    """True when the lane asked for the voice wheels (FRIDAY_CI_REQUIRE_VOICE is 1, true, yes or on)."""
    value = (environ if environ is not None else os.environ).get(VOICE_REQUIRED_ENV, "")
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def is_voice_wheel(modname: str) -> bool:
    """`faster_whisper.vad` and `onnx_asr.models.nemo` belong to the wheel named by their first part."""
    return str(modname).split(".", 1)[0] in VOICE_WHEELS


def _voice_importorskip(original):
    def importorskip(modname, *args, **kwargs):
        try:
            return original(modname, *args, **kwargs)
        except pytest.skip.Exception as skipped:
            if voice_required() and is_voice_wheel(modname):
                pytest.fail(
                    f"{VOICE_REQUIRED_ENV}=1: the voice wheel {modname!r} is missing, so its tests cannot "
                    f"be skipped ({skipped}). Install the voice wheels in this lane.",
                    pytrace=False,
                )
            raise

    importorskip._friday_voice_required = True  # type: ignore[attr-defined]
    return importorskip


def pytest_configure(config):
    # One place for every importorskip in the suite: no test file is edited, and the default is unchanged.
    if not getattr(pytest.importorskip, "_friday_voice_required", False):
        pytest.importorskip = _voice_importorskip(pytest.importorskip)
    config.addinivalue_line(
        "markers",
        "allow_network: public sockets are still refused unless NETWORK_ALLOW.txt lists the node",
    )


@pytest.fixture(autouse=True)
def _no_public_network(request, monkeypatch):
    install(monkeypatch, request.node.nodeid)


@pytest.fixture(autouse=True)
def _forget_held_denoisers():
    """The speech worker keeps one denoiser per engine; a test that fakes the model must not leave it behind."""
    yield
    runtime = sys.modules.get("voice_runtime")
    if runtime is not None and hasattr(runtime, "forget_denoisers"):
        runtime.forget_denoisers()
