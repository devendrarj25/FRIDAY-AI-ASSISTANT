"""The voice chain Supertonic 3 -> Kokoro (sherpa-onnx) -> SAPI, and the Kokoro runner.

No weights, no sherpa-onnx, no audio hardware: the pinned files are staged as files of the pinned sizes, the sherpa-onnx
package is a fake that records what it was asked, and the front-end runs for real on a dictionary reader.
"""

from __future__ import annotations

import base64
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "kernel"))

import lekhani_translit  # noqa: E402
import tts_chain  # noqa: E402
import tts_kokoro  # noqa: E402
import voice_runtime  # noqa: E402

NODE = [shutil.which("node")] if shutil.which("node") else []


def _stage(root: Path, catalog_id: str = "kokoro-82m-q8f16", espeak: bool = True) -> Path:
    folder = root / "models" / catalog_id
    model, size = tts_kokoro.MODELS[catalog_id]
    (folder / model).parent.mkdir(parents=True)
    with (folder / model).open("wb") as handle:
        handle.truncate(size)
    (folder / "voices").mkdir()
    for index, name in enumerate(tts_kokoro.VOICES):
        (folder / f"voices/{name}.bin").write_bytes(bytes([65 + index]) * 522_240)
    vocab = json.dumps({"model": {"vocab": {"$": 0, ";": 1, " ": 16, "a": 43}}}).encode()
    (folder / "tokenizer.json").write_bytes(vocab + b" " * (tts_kokoro.SHARED_FILES["tokenizer.json"] - len(vocab)))
    if espeak:
        _unpack_espeak(folder)
    return folder


def _unpack_espeak(folder: Path, skip: str = "") -> Path:
    """A fake whole ``espeak-ng-data`` folder (every needed file, one byte), except the file named by ``skip``."""
    data = folder / tts_kokoro.ESPEAK_DIR
    data.mkdir(parents=True, exist_ok=True)
    for name in tts_kokoro.ESPEAK_NEEDS:
        if name != skip:
            (data / name).write_bytes(b"x")
    return data


class FakeSherpa:
    """The part of the sherpa_onnx package that Kokoro uses; every call is recorded."""

    calls: list[dict] = []
    seconds = 1.0

    def __init__(self) -> None:
        FakeSherpa.calls = []
        outer = self

        class Kokoro:
            def __init__(self, **kw):
                self.kw = kw

        class Model:
            def __init__(self, **kw):
                self.kw = kw

        class Config:
            def __init__(self, **kw):
                self.kw = kw

        class Tts:
            def __init__(self, config):
                self.config = config

            def generate(self, text, sid=0, speed=1.0):
                FakeSherpa.calls.append({"text": text, "sid": sid, "speed": speed})
                return SimpleNamespace(samples=[0.25] * int(24_000 * outer.seconds), sample_rate=24_000)

        self.OfflineTtsKokoroModelConfig, self.OfflineTtsModelConfig = Kokoro, Model
        self.OfflineTtsConfig, self.OfflineTts = Config, Tts


@pytest.fixture(autouse=True)
def _env(monkeypatch, tmp_path):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    tts_chain.GATE.reset()
    tts_kokoro._engine.update(key="", tts=None, failed="")
    monkeypatch.setattr(lekhani_translit, "get", lambda: None)  # the real front-end data is never read here
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: (_ for _ in ()).throw(ImportError(name)))


@pytest.fixture
def sherpa(monkeypatch):
    fake = FakeSherpa()
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: fake)
    return fake


# -- the Kokoro runner ----------------------------------------------------------------------------------------------


def test_status_names_what_is_missing_in_order(tmp_path, monkeypatch):
    assert tts_kokoro.status()["state"] == "missing-data"
    _stage(tmp_path, espeak=False)
    assert tts_kokoro.status()["state"] == "missing-runtime"
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: FakeSherpa())
    folder = tmp_path / "models/kokoro-82m-q8f16"
    assert tts_kokoro.status()["state"] == "missing-espeak-data"
    (folder / tts_kokoro.ESPEAK_DIR).mkdir()  # an empty folder is not the data
    assert tts_kokoro.status()["state"] == "missing-espeak-data"
    _unpack_espeak(folder, skip="hi_dict")  # one file short is not whole either
    assert tts_kokoro.status()["state"] == "missing-espeak-data"
    (folder / tts_kokoro.ESPEAK_DIR / "hi_dict").write_bytes(b"")  # an empty file is not whole
    assert tts_kokoro.status()["state"] == "missing-espeak-data"
    _unpack_espeak(folder)
    ready = tts_kokoro.status()
    assert ready["state"] == "ready" and ready["pin"] == "kokoro-82m-q8f16"
    assert ready["voices"] == list(tts_kokoro.VOICES)


def test_a_partial_download_is_not_a_model(tmp_path):
    folder = _stage(tmp_path)
    with (folder / "onnx/model_q8f16.onnx").open("r+b") as handle:
        handle.truncate(1_000)
    assert tts_kokoro.model_dir() is None


def test_fp16_is_preferred_when_both_are_installed(tmp_path):
    _stage(tmp_path, "kokoro-82m-q8f16")
    _stage(tmp_path, "kokoro-82m-fp16")
    found = tts_kokoro.model_dir()
    assert found is not None and found[1] == "kokoro-82m-fp16"


def test_default_voices_are_female_and_follow_the_language():
    assert tts_kokoro.voice_for("hi-IN") == "hf_alpha" and tts_kokoro.voice_for("hi", "F2") == "hf_beta"
    assert tts_kokoro.voice_for("en-IN") == "af_heart" and tts_kokoro.voice_for("en", "M3") == "af_heart"
    assert tts_kokoro.voice_for("hi", "M1") == "hf_alpha"  # no male voice is pinned: the female default speaks


def test_synthesize_builds_the_sherpa_files_and_uses_the_right_speaker(tmp_path, sherpa):
    _stage(tmp_path)
    samples, rate, voice = tts_kokoro.synthesize("नमस्ते", 1.0, "hi")  # type: ignore[misc]
    assert voice == "hf_alpha" and rate == 24_000 and samples.dtype == np.float32 and samples.size == 24_000
    assert sherpa.calls == [{"text": "नमस्ते", "sid": 0, "speed": 1.0}]
    cache = tmp_path / "cache" / "kokoro"
    blob = (cache / "voices.bin").read_bytes()
    assert len(blob) == 3 * 522_240 and [blob[i * 522_240] for i in range(3)] == [65, 66, 67]  # order = speaker ids
    assert (cache / "tokens.txt").read_text(encoding="utf-8").splitlines() == ["$ 0", "; 1", "  16", "a 43"]
    tts_kokoro.synthesize("hello", 9.0, "en")
    assert sherpa.calls[-1] == {"text": "hello", "sid": 2, "speed": 2.0}  # af_heart, speed clamped


def test_the_engine_failing_or_empty_audio_is_none_never_fake_audio(tmp_path, sherpa):
    _stage(tmp_path)
    assert tts_kokoro.synthesize("   ") is None
    sherpa.seconds = 0.0
    assert tts_kokoro.synthesize("नमस्ते", 1.0, "hi") is None
    sherpa.seconds = 1.0

    def boom(*_a, **_k):
        raise RuntimeError("engine")

    tts_kokoro._engine["tts"].generate = boom
    assert tts_kokoro.synthesize("नमस्ते", 1.0, "hi") is None


def test_without_the_runtime_nothing_is_spoken(tmp_path):
    _stage(tmp_path)
    assert tts_kokoro.synthesize("नमस्ते", 1.0, "hi") is None


# -- the chain ------------------------------------------------------------------------------------------------------


def test_the_chain_order_is_supertonic_then_kokoro_then_sapi():
    assert tts_chain.CHAIN == ("supertonic-3", "kokoro", "windows-sapi")
    ids = [link["id"] for link in tts_chain.plan(True)]
    assert ids == list(tts_chain.CHAIN)
    assert [link["state"] for link in tts_chain.plan(False)][0] == "missing-data"
    assert tts_chain.plan(False)[1]["state"] == "missing-data" and tts_chain.plan(False)[2]["state"] == "ready"


@pytest.mark.parametrize("state", ["missing-data", "missing-runtime", "missing-espeak-data"])
def test_each_missing_part_is_named_and_the_chain_moves_on(state, tmp_path, monkeypatch):
    if state != "missing-data":
        _stage(tmp_path, espeak=state != "missing-espeak-data")
    if state == "missing-espeak-data":
        monkeypatch.setattr(tts_kokoro, "_import", lambda name: FakeSherpa())
    made, info = tts_chain.speak("नमस्ते", 1.0, "hi")
    assert made is None and info["fallback"] == f"kokoro-{state}"


def test_kokoro_speaks_through_the_front_end_first(tmp_path, sherpa, monkeypatch):
    _stage(tmp_path)
    monkeypatch.setattr(lekhani_translit, "get", lambda: SimpleNamespace(word=lambda raw: "आज"))
    made, info = tts_chain.speak("aaj 3 baje meeting hai")
    assert made is not None and made[1] == 24_000
    assert info["voiceId"] == "hf_alpha" and info["frontend"] == "ready"
    spoken = sherpa.calls[0]["text"]
    assert "तीन" in spoken and "meeting" in spoken and "3" not in spoken and "aaj" not in spoken
    english, info2 = tts_chain.speak("Open the calendar at 5 pm")
    assert english is not None and info2["voiceId"] == "af_heart" and sherpa.calls[-1]["sid"] == 2


def test_the_rtf_gate_closes_a_slow_voice_after_three_slow_clips():
    gate = tts_chain.RtfGate(max_rtf=1.0, clips=3)
    gate.record(0.2, 0.1)  # a clip too short to tell
    gate.record(2.0, 1.0)
    gate.record(0.5, 1.0)  # a fast clip resets the run
    assert not gate.closed
    for _ in range(3):
        gate.record(1.5, 1.0)
    assert gate.closed and gate.last_rtf == 1.5
    gate.reset()
    assert not gate.closed


def test_a_slow_kokoro_is_skipped_for_the_rest_of_the_session(tmp_path, sherpa, monkeypatch):
    _stage(tmp_path)
    clock = iter(x for n in range(100) for x in (n * 10.0, n * 10.0 + 5.0))  # each synthesis takes 5 s per 1 s of audio
    monkeypatch.setattr(tts_chain.time, "perf_counter", lambda: next(clock))
    for _ in range(3):
        assert tts_chain.speak("hello there", 1.0, "en")[0] is not None
    made, info = tts_chain.speak("hello there", 1.0, "en")
    assert made is None and info["fallback"] == "kokoro-too-slow"
    assert tts_chain.plan(True)[1]["state"] == "too-slow"


# -- voice_runtime: the reply names the engine and never fakes audio ------------------------------------------------


def _ask(**extra) -> dict:
    return voice_runtime.speak_pcm_payload({"text": "नमस्ते दुनिया", "lang": "hi-IN", **extra})


def test_asking_for_kokoro_gets_kokoro_audio(tmp_path, sherpa):
    _stage(tmp_path)
    body = _ask(engine="kokoro")
    assert body["ok"] is True and body["engine"] == "kokoro" and body["voiceId"] == "hf_alpha"
    assert body["own"] is False and body["sampleRate"] == 24_000 and "fallback" not in body
    assert len(base64.b64decode(body["pcm16"])) == 24_000 * 2 and body["frontend"] == "missing-data"


def test_kokoro_is_the_next_voice_when_supertonic_is_not_installed(tmp_path, sherpa):
    _stage(tmp_path)
    body = _ask()
    assert body["ok"] is True and body["engine"] == "kokoro"


def test_with_no_voice_at_all_the_reply_says_why_and_the_desktop_speaks_with_sapi(tmp_path):
    body = _ask()
    assert body == {"ok": False, "reason": voice_runtime.LOCAL_TTS_REASON}
    chain = voice_runtime.status()["voiceChain"]  # the status says why Kokoro did not speak
    assert chain[1]["state"] == "missing-data"


def test_a_missing_kokoro_falls_back_to_supertonic_and_says_so(monkeypatch):
    monkeypatch.setattr(voice_runtime, "speak_pcm16", lambda *a, **k: (b"\x00\x00" * 100, 24_000))
    body = _ask(engine="kokoro")
    assert body["ok"] is True and body["engine"] == "supertonic-3" and body["fallback"] == "kokoro-missing-data"


def test_status_lists_the_chain(tmp_path):
    chain = voice_runtime.status()["voiceChain"]
    assert [link["id"] for link in chain] == list(tts_chain.CHAIN)


# -- the pins: Python and JavaScript read the same files --------------------------------------------------------------


@pytest.mark.parametrize("node", NODE)
def test_the_runner_files_match_plan_pins(node):
    script = "console.log(JSON.stringify(require('./electron/voice-pins.cjs').PLAN_PINS))"
    out = subprocess.run([node, "-e", script], cwd=REPO, capture_output=True, text=True, timeout=60, check=True)
    pins = json.loads(out.stdout)
    for catalog_id, (model, size) in tts_kokoro.MODELS.items():
        files = pins[catalog_id]["files"]
        assert files[model]["bytes"] == size, catalog_id
        for name, want in tts_kokoro.SHARED_FILES.items():
            assert files[name]["bytes"] == want, (catalog_id, name)
        assert pins[catalog_id]["voices"] == list(tts_kokoro.VOICES)
        assert pins[catalog_id]["runner"] == "sherpa-onnx"
    assert set(pins["lekhani-hi"]["files"]) >= set(lekhani_translit.FILES)


def test_espeak_needs_are_the_pinned_list_of_the_voice_pins():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    code = "console.log(JSON.stringify(require('./electron/voice-pins.cjs').dataPinFor('espeak-ng-data')))"
    out = subprocess.run([node, "-e", code], cwd=REPO, capture_output=True, text=True, check=True).stdout
    pin = json.loads(out)
    assert list(tts_kokoro.ESPEAK_NEEDS) == pin["needs"]
    assert tts_kokoro.ESPEAK_DIR == pin["unpack"]["folder"]
