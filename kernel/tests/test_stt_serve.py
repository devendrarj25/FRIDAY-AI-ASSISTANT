"""Persistent STT worker: status/ping without loading weights; shutdown reaps."""

from __future__ import annotations

import importlib.abc
import importlib.machinery
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

KERNEL = Path(__file__).resolve().parent.parent
SCRIPT = KERNEL / "stt.py"
sys.path.insert(0, str(KERNEL))


class _Worker:
    """A worker child whose stdout and stderr are drained on threads, so a stall fails in seconds with its stderr."""

    def __init__(self, proc: subprocess.Popen):
        self.proc = proc
        self.lines: queue.Queue = queue.Queue()
        self.err: list[str] = []
        threading.Thread(target=self._pump, args=(proc.stdout, self.lines.put), daemon=True).start()
        threading.Thread(target=self._pump, args=(proc.stderr, self.err.append), daemon=True).start()

    @staticmethod
    def _pump(stream, sink) -> None:
        try:
            for line in stream:
                sink(line)
        except (OSError, ValueError):
            pass

    def send(self, row: dict) -> None:
        assert self.proc.stdin
        self.proc.stdin.write(json.dumps(row) + "\n")
        self.proc.stdin.flush()

    def read(self, timeout: float = 30.0) -> dict:
        try:
            return json.loads(self.lines.get(timeout=timeout))
        except queue.Empty:
            self.proc.kill()
            tail = "".join(self.err)[-6000:]
            raise AssertionError(
                f"no reply within {timeout}s (exit={self.proc.poll()}); stderr tail: {tail!r}"
            ) from None


class SttServeTests(unittest.TestCase):
    def test_serve_status_does_not_construct_a_model(self):
        # The worker runs under a faulthandler timer: a stall prints every thread's stack to stderr after 20 s, and the
        # 30 s read below puts that tail in the failure message instead of an empty one.
        launcher = (
            "import faulthandler, runpy, sys;"
            "faulthandler.dump_traceback_later(20, exit=False);"
            f"sys.argv = [{str(SCRIPT)!r}, '--serve'];"
            f"runpy.run_path({str(SCRIPT)!r}, run_name='__main__')"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", launcher],
            cwd=str(KERNEL),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        worker = _Worker(proc)
        try:
            worker.send({"id": 1, "op": "status"})
            first = worker.read()
            self.assertEqual(first.get("id"), 1)
            self.assertEqual(first.get("loadCount"), 0)
            self.assertIn("moonshineReady", first)
            if sys.platform == "win32":
                self.assertNotIn("windowsSpeech", first)  # unprobed: the app keeps the value its own probe found
            else:
                self.assertIs(first.get("windowsSpeech"), False)
            worker.send({"id": 2, "op": "status"})
            second = worker.read()
            self.assertEqual(second.get("id"), 2)
            self.assertEqual(second.get("loadCount"), 0)
            worker.send({"id": 3, "op": "shutdown"})
            proc.wait(timeout=10)
            self.assertEqual(proc.returncode, 0)
        finally:
            if proc.poll() is None:
                proc.kill()

    def test_probe_reports_ladder_facts_before_a_missing_whisper_exit(self):
        text = SCRIPT.read_text(encoding="utf-8")
        self.assertLess(text.index("if args.probe:"), text.index("if _import_whisper() is None:"))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--probe"],
            cwd=str(KERNEL),
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        payload = json.loads(proc.stdout)
        self.assertIn("moonshineReady", payload)
        if sys.platform == "win32":
            self.assertIsInstance(payload["windowsSpeech"], bool)  # the probe ran the recogniser check itself
        else:
            self.assertIs(payload.get("windowsSpeech"), False)
        ladder = payload["ladder"]
        self.assertIsInstance(ladder["local"], bool)
        # Windows speech may be served online, so its rung is never reported as local; every other rung is on this PC.
        self.assertEqual(ladder["local"], ladder["engine"] != "windows-speech")


class SttStatusIsLightTests(unittest.TestCase):
    HEAVY = ("numpy", "onnxruntime", "shruti_ear", "faster_whisper", "ctranslate2", "av")

    def test_status_payload_imports_no_heavy_module(self):
        """The status op the app pings with a deadline must not import numpy, the ONNX runtime or a speech runner:
        the first numpy import alone can outlast the deadline on a cold Windows disk."""
        code = (
            "import json, sys; sys.path.insert(0, sys.argv[1]); import stt; "
            "before = [m for m in sys.argv[2:] if m in sys.modules]; "
            "stt.status_payload(); "
            "print(json.dumps([before, [m for m in sys.argv[2:] if m in sys.modules]]))"
        )
        with tempfile.TemporaryDirectory() as raw:
            env = {**os.environ, "FRIDAY_ROOT": raw}
            proc = subprocess.run(
                [sys.executable, "-c", code, str(KERNEL), *self.HEAVY],
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
                env=env,
            )
        self.assertEqual(proc.returncode, 0, proc.stderr[-6000:])
        before, after = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertEqual(before, [], f"importing stt already pulls in {before}")
        self.assertEqual(after, [], f"status_payload imported {after}")

    def test_shruti_files_has_no_third_party_import_and_shruti_ear_re_exports_it(self):
        import shruti_ear
        import shruti_files

        source = (KERNEL / "shruti_files.py").read_text(encoding="utf-8")
        self.assertNotIn("import numpy", source)
        self.assertNotIn("onnxruntime", source)
        for name in ("MODEL_DIR", "FRONTEND", "ENCODER", "DECODER", "VOCAB", "REQUIRED", "MIN_BYTES"):
            self.assertIs(getattr(shruti_ear, name), getattr(shruti_files, name), name)


def shipped_av_requirement() -> str:
    """The PyAV line of kernel/requirements.txt: the one range the guard and its fix must name."""
    for line in (KERNEL / "requirements.txt").read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("av>="):
            return line.strip()
    raise AssertionError("kernel/requirements.txt has no av line")


class SttAudioGuardTests(unittest.TestCase):
    def test_guard_names_the_range_the_requirements_file_ships(self):
        import stt

        shipped = shipped_av_requirement()
        self.assertEqual(stt.AV_REQUIREMENT, shipped)
        self.assertEqual(stt.AV_FIX, f'python -m pip install "{shipped}"')

    def test_av_range_accepts_17_and_every_newer_release(self):
        import stt

        self.assertTrue(stt.av_in_range("17.0.0"))
        self.assertTrue(stt.av_in_range("18.0.0"))
        self.assertTrue(stt.av_in_range("18.1.0"))
        self.assertTrue(stt.av_in_range("19.0.0"))
        self.assertTrue(stt.av_in_range("19.0.2"))
        self.assertTrue(stt.av_in_range("20.1.0"))
        self.assertFalse(stt.av_in_range("16.1.0"))
        self.assertFalse(stt.av_in_range("0.0.0"))
        self.assertNotIn("<", stt.AV_REQUIREMENT)
        guard = stt.av_guard()
        if guard["installed"] and not guard["ok"]:
            self.assertIn("dependency-incompatible", guard["reason"])
            self.assertIn(shipped_av_requirement(), guard["fix"])
        elif not guard["installed"]:
            self.assertTrue(guard["skipped"])
            self.assertIn("skipped", guard["reason"])

    def test_the_shipped_av_line_has_no_upper_bound_and_points_at_the_decoder(self):
        text = (KERNEL / "requirements.txt").read_text(encoding="utf-8")
        self.assertEqual(shipped_av_requirement(), "av>=18.1.1")
        self.assertIn("audio_decode.py", text)

    def test_pyav_19_is_not_a_dependency_fault(self):
        import stt

        original = stt.installed_av_version
        stt.installed_av_version = lambda: "19.0.2"
        try:
            guard = stt.av_guard()
        finally:
            stt.installed_av_version = original
        self.assertTrue(guard["ok"])
        self.assertEqual(guard["fix"], "")

    def test_the_probe_decodes_with_friday_decoder_not_faster_whispers(self):
        import stt

        try:
            import av  # noqa: F401
            import numpy  # noqa: F401
        except ImportError:
            self.skipTest("av or numpy is not installed")
        import audio_decode

        calls: list[tuple] = []
        real = audio_decode.decode_audio

        def spy(path, sampling_rate=16000, split_stereo=False):
            calls.append((path, sampling_rate))
            return real(path, sampling_rate=sampling_rate, split_stereo=split_stereo)

        audio_decode.decode_audio = spy
        try:
            with tempfile.TemporaryDirectory() as tmp:
                wav = stt.write_probe_wav(str(Path(tmp) / "clip.wav"))
                clip = stt.decode_foreign(wav)
        finally:
            audio_decode.decode_audio = real
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1], stt.PROBE_RATE)
        self.assertAlmostEqual(int(clip.shape[0]), int(1.5 * 16000), delta=2)

    def test_importing_faster_whisper_installs_the_decode_patch(self):
        import types

        import audio_decode
        import stt

        fake = types.ModuleType("faster_whisper")
        fake.WhisperModel = type("WhisperModel", (), {})  # type: ignore[attr-defined]
        seen: list[str] = []
        saved = (
            sys.modules.get("faster_whisper"),
            stt._whisper_cls,
            stt._whisper_error,
            audio_decode.install_faster_whisper_patch,
        )
        sys.modules["faster_whisper"] = fake
        stt._whisper_cls = None
        stt._whisper_error = ""
        audio_decode.install_faster_whisper_patch = lambda: seen.append("called") or "kept"
        try:
            self.assertIs(stt._import_whisper(), fake.WhisperModel)
        finally:
            audio_decode.install_faster_whisper_patch = saved[3]
            stt._whisper_cls, stt._whisper_error = saved[1], saved[2]
            if saved[0] is None:
                sys.modules.pop("faster_whisper", None)
            else:
                sys.modules["faster_whisper"] = saved[0]
        self.assertEqual(seen, ["called"])

    def test_native_wav_becomes_a_float_array_without_pyav(self):
        import stt

        try:
            import numpy  # noqa: F401
        except ImportError:
            self.skipTest("numpy is not installed")
        with tempfile.TemporaryDirectory() as tmp:
            wav = stt.write_probe_wav(str(Path(tmp) / "clip.wav"))
            audio = stt.read_pcm16_wav(wav)
            self.assertIsNotNone(audio)
            assert audio is not None
            self.assertEqual(int(audio.shape[0]), int(1.5 * 16000))
            self.assertLess(float(audio.dtype.itemsize), 8)
            text = SCRIPT.read_text(encoding="utf-8")
            prepare = text.split("def prepare_audio", 1)[1].split("def transcribe_moonshine", 1)[0]
            self.assertNotIn("decode_audio", prepare)
            self.assertNotIn("metadata_errors", prepare)

    def test_metadata_errors_becomes_a_typed_dependency_fault(self):
        import stt

        fault = stt.classify_stt_exception(TypeError("open() got an unexpected keyword argument 'metadata_errors'"))
        self.assertEqual(fault.kind, "dependency-incompatible")
        self.assertIn("dependency-incompatible: av", str(fault))
        self.assertIn(shipped_av_requirement(), fault.fix)
        self.assertEqual(stt.classify_stt_exception(MemoryError("CUDA out of memory")).kind, "oom")
        self.assertEqual(stt.classify_stt_exception(TimeoutError("timed out")).kind, "timeout")
        self.assertEqual(stt.classify_stt_exception(RuntimeError("not a wav")).kind, "audio-invalid")
        missing = stt.classify_stt_exception(FileNotFoundError("model not found"))
        self.assertEqual(missing.kind, "model-missing")

    def test_self_test_fails_when_transcription_raises(self):
        import stt

        def boom(_samples):
            raise TypeError("open() got an unexpected keyword argument 'metadata_errors'")

        result = stt.run_speech_self_test(transcribe=boom)
        self.assertFalse(result["ok"])
        self.assertFalse(result["skipped"])
        self.assertEqual(result["sttClass"], "dependency-incompatible")
        self.assertTrue(result["local"])

    def test_self_test_skip_is_visible_without_faster_whisper(self):
        import stt

        try:
            import faster_whisper  # noqa: F401
        except ImportError:
            result = stt.run_speech_self_test()
            self.assertTrue(result["ok"])
            self.assertTrue(result["skipped"])
            self.assertTrue(result.get("reason"))
            self.assertTrue(result["local"])
            return
        result = stt.run_speech_self_test()
        if result.get("skipped"):
            self.skipTest(result.get("reason") or "speech model is not on disk")
        self.assertTrue(result["ok"], result)
        self.assertIn("transcribeMs", result)
        self.assertIn("loadMs", result)
        self.assertGreaterEqual(result["transcribeMs"], 0)
        self.assertTrue(result["local"])

    def test_ladder_moves_to_the_next_local_engine(self):
        import stt

        moon = stt.live_ladder(
            {
                "whisperReady": False,
                "weightsReady": False,
                "english": True,
                "moonshineReady": True,
                "windowsSpeech": True,
            }
        )
        self.assertEqual(moon["engine"], "moonshine")
        windows = stt.live_ladder(
            {
                "whisperReady": False,
                "weightsReady": False,
                "english": False,
                "moonshineReady": True,
                "windowsSpeech": True,
            }
        )
        self.assertEqual(windows["engine"], "windows-speech")
        # Windows speech may be served online unless proven on this device: the ladder never calls it local.
        self.assertFalse(windows["local"])
        self.assertIn("may use the online service", windows["reason"])
        self.assertTrue(moon["local"])


if __name__ == "__main__":
    unittest.main()


def test_self_test_runs_under_the_embeddable_python_rules(tmp_path):
    """The packaged self-check uses the bundled embeddable Python, whose ._pth
    keeps the script folder off sys.path. `-I` reproduces that: the sibling
    voice_runtime import must still resolve and the self-test must answer JSON."""
    import json
    import subprocess
    import sys
    from pathlib import Path

    script = Path(__file__).resolve().parents[1] / "stt.py"
    proc = subprocess.run(
        [sys.executable, "-I", str(script), "--self-test"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert "ModuleNotFoundError" not in proc.stderr, proc.stderr[-400:]
    # The script ran to its JSON answer, so the sibling import resolved. Whether
    # a speech model is present depends on the machine, not on this import.
    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    assert "voice_runtime" not in json.dumps(payload), payload
    assert payload.get("ok") is True or payload.get("sttClass"), payload


class SttUtf8OutputTests(unittest.TestCase):
    def test_probe_prints_valid_json_with_a_devanagari_data_root_on_a_cp1252_console(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw) / "\u092b\u094d\u0930\u093e\u0907\u0921\u0947"
            root.mkdir()
            env = {k: v for k, v in os.environ.items() if k not in ("PYTHONUTF8", "PYTHONIOENCODING")}
            env.update({"FRIDAY_ROOT": str(root), "PYTHONIOENCODING": "cp1252"})
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), "--probe"],
                cwd=str(KERNEL),
                capture_output=True,
                timeout=30,
                check=False,
                env=env,
            )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace")[-400:])
        payload = json.loads(proc.stdout.decode("ascii"))
        self.assertIn("moonshineReady", payload)

    def test_a_non_ascii_path_in_a_probe_result_survives_a_cp1252_console(self):
        code = (
            "import sys; sys.path.insert(0, sys.argv[1]); import stt; "
            "stt._utf8_streams(); "
            "stt.emit({'path': '/\u092b\u094d\u0930/x', 'text': '\u0928\u092e\u0938\u094d\u0924\u0947'})"
        )
        env = {k: v for k, v in os.environ.items() if k != "PYTHONUTF8"}
        env["PYTHONIOENCODING"] = "cp1252"
        proc = subprocess.run(
            [sys.executable, "-c", code, str(KERNEL)], capture_output=True, timeout=30, check=False, env=env
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace")[-400:])
        got = json.loads(proc.stdout.decode("ascii"))
        self.assertEqual(got["text"], "\u0928\u092e\u0938\u094d\u0924\u0947")

    def test_a_350_kb_devanagari_result_round_trips_through_emit(self):
        import io

        import stt

        text = "\u0928\u092e\u0938\u094d\u0924\u0947 \u0926\u0941\u0928\u093f\u092f\u093e " * 10000
        self.assertGreater(len(text.encode("utf-8")), 350_000)
        raw = io.BytesIO()
        wrapper = io.TextIOWrapper(raw, encoding="cp1252", errors="strict", write_through=True)
        real = sys.stdout
        sys.stdout = wrapper
        try:
            stt.emit({"ok": True, "text": text})
        finally:
            sys.stdout = real
        self.assertEqual(json.loads(raw.getvalue().decode("ascii"))["text"], text)


# ---- the light status, the lazy probe, the safe reply line ---------------------------------------------------------


class _RaisingLoader(importlib.abc.Loader):
    def create_module(self, spec):  # noqa: ARG002
        return None

    def exec_module(self, module):  # noqa: ARG002
        raise AssertionError("the status op imported faster_whisper")


class _BlockedImport:
    """A meta-path finder: looking the package up is allowed, importing it fails the test."""

    def find_spec(self, name, path=None, target=None):  # noqa: ARG002
        if name == "faster_whisper" or name.startswith("faster_whisper."):
            return importlib.machinery.ModuleSpec(name, _RaisingLoader())
        return None


def _block_heavy(monkeypatch):
    import stt

    calls = {"probe": 0}

    def no_probe():
        calls["probe"] += 1
        raise AssertionError("the status op ran the Windows speech probe")

    monkeypatch.setattr(stt, "_whisper_cls", None)
    monkeypatch.setattr(stt, "_whisper_error", "")
    monkeypatch.setattr(stt, "_windows_speech", None)
    monkeypatch.setattr(stt, "windows_speech_ready", no_probe)
    monkeypatch.delitem(sys.modules, "faster_whisper", raising=False)
    monkeypatch.setattr(sys, "meta_path", [_BlockedImport(), *sys.meta_path])
    return calls


def test_the_status_op_never_imports_faster_whisper_nor_runs_the_speech_probe(monkeypatch):
    import time

    import stt

    calls = _block_heavy(monkeypatch)
    started = time.perf_counter()
    reply = stt.handle_request({"op": "status"})
    elapsed = time.perf_counter() - started
    assert reply["ok"] is True and calls["probe"] == 0
    assert "faster_whisper" not in sys.modules
    assert elapsed < 0.2, elapsed
    # The old fields stay: the app reads available, dependency, error, modelLoaded and the ladder from this ping.
    for key in ("available", "dependency", "modelLoaded", "loadCount", "ladder", "streamEar", "cudaRuntimeReady"):
        assert key in reply, key
    if sys.platform == "win32":
        assert "windowsSpeech" not in reply  # unprobed: the app keeps the value its own probe found
    else:
        assert reply["windowsSpeech"] is False


def test_the_probe_op_runs_the_heavy_checks_once_and_the_status_then_reports_them(monkeypatch):
    import stt

    seen = {"import": 0, "speech": 0}

    def fake_import():
        seen["import"] += 1
        return None

    def fake_speech():
        seen["speech"] += 1
        stt._windows_speech = True
        return True

    monkeypatch.setattr(stt, "_import_whisper", fake_import)
    monkeypatch.setattr(stt, "_windows_speech", None)
    monkeypatch.setattr(stt, "windows_speech_ready", fake_speech)
    probed = stt.handle_request({"op": "probe"})
    assert seen == {"import": 1, "speech": 1} and probed["windowsSpeech"] is True
    status = stt.handle_request({"op": "status"})
    assert seen == {"import": 1, "speech": 1} and status["windowsSpeech"] is True


def test_emit_writes_numpy_scalars_and_arrays_as_plain_json(monkeypatch, capsys):
    np = __import__("pytest").importorskip("numpy")
    import stt

    stt.emit({"id": 4, "ok": True, "p": np.float32(0.5), "n": np.int64(3), "v": np.arange(3)})
    got = json.loads(capsys.readouterr().out)
    assert got == {"id": 4, "ok": True, "p": 0.5, "n": 3, "v": [0, 1, 2]}


def test_a_reply_that_cannot_be_written_becomes_an_error_envelope_and_the_loop_lives(monkeypatch, capsys):
    import io

    import stt

    real = stt._handle_op

    def odd(req):
        if req.get("op") == "odd":
            return {"ok": True, "thing": object()}
        return real(req)

    monkeypatch.setattr(stt, "_handle_op", odd)
    monkeypatch.setattr(stt, "start_idle_watch", lambda *a, **k: None)
    lines = [{"id": 1, "op": "odd"}, {"id": 2, "op": "bogus"}, {"id": 3, "op": "shutdown"}]
    monkeypatch.setattr(sys, "stdin", io.StringIO("".join(json.dumps(x) + "\n" for x in lines)))
    assert stt.serve() == 0
    replies = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.startswith("{")]
    assert [r["id"] for r in replies] == [1, 2, 3]
    assert replies[0]["ok"] is False and replies[0]["reason"] == "serialise-error"
    assert replies[1]["reason"] == "unknown-op" and replies[2]["ok"] is True


SECRET_PATH = "C:\\Users\\owner\\AppData\\FRIDAY\\models\\x.onnx"


def test_a_worker_error_reply_carries_no_path(monkeypatch, capsys):
    import io

    import stt

    def boom(_req):
        raise RuntimeError(f"could not open {SECRET_PATH} for reading")

    monkeypatch.setattr(stt, "_handle_op", boom)
    monkeypatch.setattr(stt, "start_idle_watch", lambda *a, **k: None)
    lines = [{"id": 1, "op": "status"}, {"id": 2, "op": "shutdown"}]
    monkeypatch.setattr(sys, "stdin", io.StringIO("".join(json.dumps(x) + "\n" for x in lines)))
    stt.serve()
    first = json.loads(capsys.readouterr().out.splitlines()[0])
    assert first["reason"] == "worker-error" and "RuntimeError" in first["error"]
    assert "Users" not in first["error"] and "owner" not in first["error"]


def test_the_vad_and_turn_scorers_scrub_paths_from_their_reasons(monkeypatch):
    import vad_onnx
    import voice_runtime

    def bad(*_a, **_k):
        raise OSError(f"cannot load {SECRET_PATH}")

    monkeypatch.setattr(voice_runtime, "find_named", lambda _n: Path("silero.onnx"))
    monkeypatch.setattr(vad_onnx, "score_window", bad)
    vad = voice_runtime.score_vad([0.0] * 512)
    assert vad["ready"] is False and "owner" not in vad["reason"] and "OSError" in vad["reason"]
    np = __import__("pytest").importorskip("numpy")
    monkeypatch.setattr(voice_runtime, "smart_turn_path", lambda: Path("smart-turn.onnx"))
    monkeypatch.setattr(voice_runtime, "_turn_session", bad)
    turn = voice_runtime.score_turn(np.zeros(16000, dtype=np.float32))
    assert turn["ready"] is False and "owner" not in turn["reason"] and "OSError" in turn["reason"]


def test_a_stream_error_reply_carries_no_path(monkeypatch):
    import stream_ear

    host = stream_ear.StreamHost()

    def bad(_req):
        raise RuntimeError(f"decoder failed at {SECRET_PATH}")

    monkeypatch.setattr(host, "_open", bad)
    reply = host.handle({"op": "stream-open"})
    assert reply["ok"] is False and "RuntimeError" in reply["error"] and "owner" not in reply["error"]


def _block_wheels(monkeypatch, blocked):
    """find_spec answers None for the blocked wheels, as on the bare packaged Python of the build's self-check."""
    import importlib.util

    import stt

    real = importlib.util.find_spec

    def fake(name, *args, **kwargs):
        if name in blocked:
            return None
        return real(name, *args, **kwargs)

    monkeypatch.setattr(stt.importlib.util, "find_spec", fake)
    for name in blocked:
        monkeypatch.setitem(sys.modules, name, None)
    return stt


def test_self_test_without_numpy_is_a_named_skip_not_invalid_audio(monkeypatch):
    stt = _block_wheels(monkeypatch, {"numpy", "faster_whisper"})
    result = stt.run_speech_self_test()
    assert result["ok"] is True, result
    assert result["skipped"] is True, result
    assert result["local"] is True
    assert result["reason"] == "numpy and faster-whisper are not installed", result
    assert "sttClass" not in result, result
    assert result["engine"] == "none"


def test_self_test_names_numpy_alone_when_only_numpy_is_missing(monkeypatch):
    stt = _block_wheels(monkeypatch, {"numpy"})
    result = stt.run_speech_self_test(transcribe=lambda _samples: "unused")
    assert result["ok"] is True and result["skipped"] is True, result
    assert result["reason"] == "numpy is not installed", result


def test_self_test_with_numpy_still_fails_a_raised_transcription(monkeypatch):
    """The numpy gate is a skip for a missing wheel only: a real crash still fails."""
    import importlib.util

    if importlib.util.find_spec("numpy") is None:
        import pytest

        pytest.skip("numpy is not installed here")
    import stt

    def boom(_samples):
        raise RuntimeError("boom")

    result = stt.run_speech_self_test(transcribe=boom)
    assert result["ok"] is False and result["skipped"] is False, result


def test_bare_python_self_test_answers_a_skip_and_exit_zero(tmp_path):
    """The packaged self-check's bare Python, reproduced: numpy cannot import, the answer is a named skip, exit 0."""
    script = KERNEL / "stt.py"
    boot = tmp_path / "sitecustomize_block.py"
    boot.write_text(
        "import runpy, sys\n"
        "for name in ('numpy', 'faster_whisper'):\n"
        "    sys.modules[name] = None\n"
        "import importlib.util as u\n"
        "_real = u.find_spec\n"
        "u.find_spec = lambda n, *a, **k: None if n in ('numpy', 'faster_whisper') else _real(n, *a, **k)\n"
        f"sys.argv = [{str(script)!r}, '--self-test']\n"
        f"runpy.run_path({str(script)!r}, run_name='__main__')\n",
        encoding="utf-8",
    )
    proc = subprocess.run(
        [sys.executable, "-I", str(boot)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=300,
    )
    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    assert payload["skipped"] is True, payload
    assert payload["ok"] is True, payload
    assert "numpy" in payload["reason"], payload
    assert proc.returncode == 0, (proc.returncode, proc.stderr[-400:])
