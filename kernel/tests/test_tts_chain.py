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
    tts_kokoro._probes.clear()
    monkeypatch.delenv("FRIDAY_TTS_FRONTEND", raising=False)
    monkeypatch.setattr(lekhani_translit, "get", lambda: None)  # the real front-end data is never read here
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: (_ for _ in ()).throw(ImportError(name)))


def _probe_passes(monkeypatch) -> list[str]:
    """The isolated probe answers ``ready`` without a process (its own tests below run the real subprocess)."""
    runs: list[str] = []

    def probe(folder, catalog_id):
        runs.append(catalog_id)
        return {"state": "ready", "detail": ""}

    monkeypatch.setattr(tts_kokoro, "_run_probe", probe)
    return runs


@pytest.fixture
def sherpa(monkeypatch):
    fake = FakeSherpa()
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: fake)
    _probe_passes(monkeypatch)
    return fake


# -- the Kokoro runner ----------------------------------------------------------------------------------------------


def test_status_names_what_is_missing_in_order(tmp_path, monkeypatch):
    assert tts_kokoro.status()["state"] == "missing-data"
    _stage(tmp_path, espeak=False)
    assert tts_kokoro.status()["state"] == "missing-runtime"
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: FakeSherpa())
    # weights and runtime there, but sherpa-onnx has not opened them in an isolated process yet: never "ready"
    assert tts_kokoro.status()["state"] == "unprobed"
    assert tts_kokoro.ready() is False
    runs = _probe_passes(monkeypatch)
    assert tts_kokoro.status()["state"] == "unprobed"  # a status read never starts the probe
    assert runs == []
    ready = tts_kokoro.status(probe=True)
    assert ready["state"] == "ready" and ready["pin"] == "kokoro-82m-q8f16"
    assert ready["voices"] == list(tts_kokoro.VOICES)
    assert tts_kokoro.status(probe=True)["state"] == "ready" and runs == ["kokoro-82m-q8f16"]  # once per session


def test_espeak_data_is_not_a_condition_of_sherpa_2(tmp_path, monkeypatch):
    """sherpa-onnx >= 2.0.0 ignores ``data_dir`` (espeak-ng is no longer used): the folder neither gates nor feeds
    it."""
    folder = _stage(tmp_path, espeak=False)
    fake = FakeSherpa()
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: fake)
    _probe_passes(monkeypatch)
    assert tts_kokoro.status(probe=True)["state"] == "ready"
    (folder / "lexicon-us-en.txt").write_text("hello h e l o\n", encoding="utf-8")
    (folder / "lexicon-gb-en.txt").write_text("hello h e l o\n", encoding="utf-8")
    assert tts_kokoro.synthesize("hello", 1.0, "en") is not None
    kw = tts_kokoro._engine["tts"].config.kw["model"].kw["kokoro"].kw
    assert "data_dir" not in kw
    assert kw["lexicon"] == f"{folder / 'lexicon-gb-en.txt'},{folder / 'lexicon-us-en.txt'}"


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


def test_the_chain_order_is_the_live_voice_then_supertonic_then_kokoro_then_sapi():
    assert tts_chain.CHAIN == ("friday-live-voice", "supertonic-3", "kokoro", "windows-sapi")
    ids = [link["id"] for link in tts_chain.plan(True)]
    assert ids == list(tts_chain.CHAIN)
    states = [link["state"] for link in tts_chain.plan(False)]
    assert states == ["missing-data", "missing-data", "missing-data", "ready"]
    assert [link["state"] for link in tts_chain.plan(True, "ready")][:2] == ["ready", "ready"]
    assert tts_chain.plan(True, "too-slow")[0] == {"id": "friday-live-voice", "role": "first", "state": "too-slow"}


@pytest.mark.parametrize("state", ["missing-data", "missing-runtime", "incompatible-model", "missing-lexicon"])
def test_each_missing_part_is_named_and_the_chain_moves_on(state, tmp_path, monkeypatch):
    FakeSherpa.calls = []
    if state != "missing-data":
        _stage(tmp_path)
    if state in ("incompatible-model", "missing-lexicon"):
        fake = FakeSherpa()
        monkeypatch.setattr(tts_kokoro, "_import", lambda name: fake)
        monkeypatch.setattr(tts_kokoro, "_run_probe", lambda folder, cid: {"state": state, "detail": "x"})
    made, info = tts_chain.speak("नमस्ते", 1.0, "hi")
    assert made is None and info["fallback"] == f"kokoro-{state}"
    assert FakeSherpa.calls == [] and tts_kokoro._engine["tts"] is None  # nothing was opened in this process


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
    assert tts_chain.plan(True)[2]["state"] == "too-slow"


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
    assert body == {
        "ok": False,
        "reason": voice_runtime.LOCAL_TTS_REASON,
        "tried": [
            {"engine": "friday-live", "why": "live-missing-data"},
            {"engine": "supertonic-3", "why": "supertonic-missing-data"},
            {"engine": "kokoro", "why": "kokoro-missing-data"},
        ],
    }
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
        # The pin names a size hint; the exact size is the resolver's record (null until it has answered).
        assert files[model]["sizeHint"] == size, catalog_id
        assert files[model]["bytes"] in (None, size), catalog_id
        for name, want in tts_kokoro.SHARED_FILES.items():
            assert files[name]["sizeHint"] == want, (catalog_id, name)
            assert files[name]["bytes"] in (None, want), (catalog_id, name)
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


# -- the isolated probe: sherpa-onnx ends the process (``_Exit(-1)``) on a model without its metadata -----------------

FAKE_SHERPA_SOURCE = """
import os, sys, time

MODE = os.environ["FAKE_SHERPA_MODE"]


class OfflineTtsKokoroModelConfig:
    def __init__(self, **kw):
        self.kw = kw


class OfflineTtsModelConfig:
    def __init__(self, **kw):
        self.kw = kw


class OfflineTtsConfig:
    def __init__(self, **kw):
        self.kw = kw


class _Audio:
    def __init__(self, n):
        self.samples = [0.1] * n
        self.sample_rate = 24000


class OfflineTts:
    def __init__(self, config):
        if MODE == "exit":  # what SHERPA_ONNX_READ_META_DATA does when 'n_speakers' is not in the metadata
            sys.stderr.write("'n_speakers' does not exist in the metadata\\n")
            sys.stderr.flush()
            os._exit(255)
        if MODE == "hang":
            time.sleep(60)
        self.kokoro = config.kw["model"].kw["kokoro"].kw

    def generate(self, text, sid=0, speed=1.0):
        if MODE == "silent":  # no lexicon: TokenizeSentence returns nothing, the audio is empty
            return _Audio(0)
        return _Audio(2400)
"""


@pytest.fixture
def real_probe(tmp_path, monkeypatch):
    """A fake ``sherpa_onnx`` package on disk that only the probe subprocess imports; this process keeps FakeSherpa."""
    package = tmp_path / "fake-site"
    package.mkdir()
    (package / "sherpa_onnx.py").write_text(FAKE_SHERPA_SOURCE, encoding="utf-8")
    monkeypatch.setenv("PYTHONPATH", str(package))
    in_process = FakeSherpa()
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: in_process)

    def mode(name: str) -> None:
        monkeypatch.setenv("FAKE_SHERPA_MODE", name)

    return mode


def test_a_model_that_kills_the_runtime_is_incompatible_and_this_process_lives_on(tmp_path, real_probe):
    _stage(tmp_path)
    real_probe("exit")
    found = tts_kokoro.status(probe=True)
    assert found["state"] == "incompatible-model"
    assert "n_speakers" in found["detail"]  # the runtime's own words, so the Doctor row can say why
    # never opened in this process: no engine object, no speech, the chain moves on
    assert tts_kokoro.synthesize("hello", 1.0, "en") is None
    assert tts_kokoro._engine["tts"] is None and FakeSherpa.calls == []
    made, info = tts_chain.speak("hello there", 1.0, "en")
    assert made is None and info["fallback"] == "kokoro-incompatible-model"
    assert tts_chain.plan(True)[2]["state"] == "incompatible-model"


def test_a_model_the_runtime_opens_and_speaks_with_is_ready_then_runs_in_process(tmp_path, real_probe):
    _stage(tmp_path)
    real_probe("speak")
    assert tts_kokoro.status(probe=True)["state"] == "ready"
    made = tts_kokoro.synthesize("hello", 1.0, "en")
    assert made is not None and made[2] == "af_heart" and FakeSherpa.calls[-1]["sid"] == 2


def test_empty_probe_audio_without_a_lexicon_is_named(tmp_path, real_probe):
    _stage(tmp_path)
    real_probe("silent")
    assert tts_kokoro.status(probe=True)["state"] == "missing-lexicon"


def test_a_probe_that_hangs_is_stopped_and_counts_as_incompatible(tmp_path, real_probe, monkeypatch):
    _stage(tmp_path)
    real_probe("hang")
    monkeypatch.setattr(tts_kokoro, "PROBE_TIMEOUT_S", 3.0)
    found = tts_kokoro.status(probe=True)
    assert found["state"] == "incompatible-model" and "timed out" in found["detail"]


def test_a_runtime_the_probe_process_cannot_import_is_missing_runtime(tmp_path, monkeypatch):
    _stage(tmp_path)
    broken = tmp_path / "broken-site"
    broken.mkdir()
    (broken / "sherpa_onnx.py").write_text("raise ImportError('DLL load failed')\n", encoding="utf-8")
    monkeypatch.setenv("PYTHONPATH", str(broken))
    monkeypatch.setattr(tts_kokoro, "_import", lambda name: FakeSherpa())  # this process "has" it, the child not
    found = tts_kokoro.status(probe=True)
    assert found["state"] == "missing-runtime" and "DLL load failed" in found["detail"]


# -- the chain walk and the Supertonic front-end ------------------------------------------------------------------


def test_supertonic_text_gets_devanagari_for_roman_hindi_and_has_a_kill_switch(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: SimpleNamespace(word=lambda raw: "आज"))
    spoken = tts_chain.supertonic_text("aaj meeting hai", "")
    assert "meeting" in spoken and "aaj" not in spoken and "आज" in spoken
    assert tts_chain.supertonic_text("Open the calendar", "en") == "Open the calendar"  # English stays as written
    monkeypatch.setenv("FRIDAY_TTS_FRONTEND", "0")
    assert tts_chain.supertonic_text("aaj meeting hai", "") == "aaj meeting hai"


def test_supertonic_text_without_the_lekhani_data_still_spells_the_checked_words():
    spoken = tts_chain.supertonic_text("aaj 3 baje meeting hai", "")
    assert spoken == "आज तीन बजे meeting है"
    assert "aaj" not in spoken and "hai" not in spoken and "meeting" in spoken
    # a Roman word the hand-checked table does not know stays as written: nothing is guessed
    assert tts_chain.supertonic_text("suljhana", "") == "suljhana"
    assert tts_chain.supertonic_text("Open the calendar", "en") == "Open the calendar"


def test_supertonic_text_kill_switch_holds_without_the_lekhani_data(monkeypatch):
    monkeypatch.setenv("FRIDAY_TTS_FRONTEND", "0")
    assert tts_chain.supertonic_text("aaj 3 baje meeting hai", "") == "aaj 3 baje meeting hai"


def test_a_supertonic_that_is_installed_but_cannot_speak_hands_over_to_kokoro(tmp_path, sherpa, monkeypatch):
    _stage(tmp_path)
    monkeypatch.setattr(voice_runtime, "supertonic_dir", lambda: tmp_path)
    monkeypatch.setattr(voice_runtime, "speak_pcm16", lambda *a, **k: None)
    body = _ask()
    assert body["ok"] is True and body["engine"] == "kokoro" and body["voiceId"] == "hf_alpha"


def test_when_every_local_voice_fails_the_reply_names_what_was_tried(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_runtime, "supertonic_dir", lambda: tmp_path)
    monkeypatch.setattr(voice_runtime, "speak_pcm16", lambda *a, **k: None)
    body = _ask()
    assert body["ok"] is False and body["reason"] == voice_runtime.LOCAL_TTS_REASON
    assert body["tried"] == [
        {"engine": "friday-live", "why": "live-missing-data"},
        {"engine": "supertonic-3", "why": "supertonic-failed"},
        {"engine": "kokoro", "why": "kokoro-missing-data"},
    ]
    assert voice_runtime.LOCAL_TTS_REASON == (  # the text the app shows is locked: the chain detail is data only
        "Local neural voice is not on disk yet. Install Manager downloads "
        "Supertonic 3 (code MIT, weights OpenRAIL-M). Until then the system voice speaks."
    )


def test_frontend_state_is_one_word_and_never_raises(monkeypatch):
    assert tts_chain.frontend_state() in {"ready", "missing-data"}

    def boom():
        raise RuntimeError("no data")

    monkeypatch.setattr(tts_chain.voice_text_frontend, "status", boom)
    assert tts_chain.frontend_state() == "missing-data"
    assert voice_runtime.status()["voiceFrontend"] == "missing-data"
