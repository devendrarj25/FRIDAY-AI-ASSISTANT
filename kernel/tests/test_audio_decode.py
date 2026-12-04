"""audio_decode: FRIDAY's own PyAV 18 and 19 safe decoder and the faster-whisper decode patch.

faster-whisper 1.2.1 opens files with av.open(..., metadata_errors="ignore"), which PyAV 19 removed. These tests run on
whichever av the venv has; the ones that compare with faster-whisper's own decoder only run where that decoder works.
"""

from __future__ import annotations

import io
import math
import struct
import subprocess
import sys
import types
import wave
from pathlib import Path

import pytest

KERNEL = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(KERNEL))

np = pytest.importorskip("numpy")
av = pytest.importorskip("av")

import audio_decode  # noqa: E402


def make_wav(path: Path, rate: int = 16000, seconds: float = 1.0, channels: int = 1, tone: float = 440.0) -> Path:
    """A real PCM16 WAV. With two channels the left one carries the tone and the right one is silent."""
    frames = []
    for i in range(int(rate * seconds)):
        sample = int(8000 * math.sin(2 * math.pi * tone * i / rate))
        frames.append(struct.pack("<h", sample))
        if channels == 2:
            frames.append(struct.pack("<h", 0))
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"".join(frames))
    return path


def fake_faster_whisper(monkeypatch, decode):
    """Two stand-in modules for faster_whisper.audio and faster_whisper.transcribe holding one decode_audio each."""
    package = types.ModuleType("faster_whisper")
    audio = types.ModuleType("faster_whisper.audio")
    transcribe = types.ModuleType("faster_whisper.transcribe")
    audio.decode_audio = decode  # type: ignore[attr-defined]
    transcribe.decode_audio = decode  # type: ignore[attr-defined]
    package.audio = audio  # type: ignore[attr-defined]
    package.transcribe = transcribe  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "faster_whisper", package)
    monkeypatch.setitem(sys.modules, "faster_whisper.audio", audio)
    monkeypatch.setitem(sys.modules, "faster_whisper.transcribe", transcribe)
    return audio, transcribe


def broken_decode(*_args, **_kwargs):
    """What faster-whisper 1.2.1 does on PyAV 19."""
    raise TypeError("open() got an unexpected keyword argument 'metadata_errors'")


def working_decode(input_file, sampling_rate=16000, split_stereo=False):
    return np.zeros(4, dtype=np.float32)


class TestDecodeContract:
    def test_mono_float32_at_the_rate(self, tmp_path):
        audio = audio_decode.decode_audio(str(make_wav(tmp_path / "a.wav")), sampling_rate=16000)
        assert audio.dtype == np.float32
        assert audio.ndim == 1
        assert abs(int(audio.shape[0]) - 16000) <= 2
        assert float(np.abs(audio).max()) <= 1.0
        assert float(np.abs(audio).max()) > 0.1

    def test_default_rate_is_16k_and_a_file_object_works(self, tmp_path):
        raw = make_wav(tmp_path / "a.wav").read_bytes()
        audio = audio_decode.decode_audio(io.BytesIO(raw))
        assert audio.dtype == np.float32
        assert abs(int(audio.shape[0]) - 16000) <= 2

    @pytest.mark.parametrize("rate", [8000, 22050, 44100, 48000])
    def test_other_rates_are_resampled(self, tmp_path, rate):
        wav = make_wav(tmp_path / f"{rate}.wav", rate=rate)
        audio = audio_decode.decode_audio(str(wav), sampling_rate=16000)
        assert abs(int(audio.shape[0]) - 16000) <= 64
        other = audio_decode.decode_audio(str(wav), sampling_rate=8000)
        assert abs(int(other.shape[0]) - 8000) <= 64

    def test_stereo_splits_into_left_and_right(self, tmp_path):
        wav = make_wav(tmp_path / "s.wav", rate=44100, channels=2)
        left, right = audio_decode.decode_audio(str(wav), sampling_rate=16000, split_stereo=True)
        assert left.dtype == np.float32 and right.dtype == np.float32
        assert left.shape == right.shape
        assert float(np.abs(left).max()) > 0.1
        assert float(np.abs(right).max()) < 0.01

    def test_stereo_without_split_is_one_mono_array(self, tmp_path):
        wav = make_wav(tmp_path / "s.wav", channels=2)
        audio = audio_decode.decode_audio(str(wav))
        assert audio.ndim == 1
        assert abs(int(audio.shape[0]) - 16000) <= 2

    def test_never_passes_the_keywords_pyav_19_removed(self, tmp_path, monkeypatch):
        seen: list[dict] = []
        real_open = av.open

        def strict_open(file, mode="r", **kwargs):
            seen.append(dict(kwargs))
            if "metadata_errors" in kwargs or "metadata_encoding" in kwargs:
                raise TypeError("open() got an unexpected keyword argument 'metadata_errors'")
            return real_open(file, mode=mode, **kwargs)

        monkeypatch.setattr(av, "open", strict_open)
        audio = audio_decode.decode_audio(str(make_wav(tmp_path / "a.wav")))
        assert int(audio.shape[0]) > 0
        assert seen
        assert all("metadata_errors" not in kw and "metadata_encoding" not in kw for kw in seen)

    def test_same_samples_as_faster_whispers_own_decoder_where_that_works(self, tmp_path):
        fw_audio = pytest.importorskip("faster_whisper.audio")
        own = getattr(fw_audio.decode_audio, "friday_original", fw_audio.decode_audio)
        wav = make_wav(tmp_path / "a.wav", rate=44100, channels=2)
        try:
            reference = own(str(wav), sampling_rate=16000)
        except TypeError as exc:
            pytest.skip(f"faster-whisper's own decoder does not support this PyAV: {exc}")
        mine = audio_decode.decode_audio(str(wav), sampling_rate=16000)
        assert mine.dtype == reference.dtype
        assert mine.shape == reference.shape
        assert np.array_equal(mine, reference)
        ref_left, ref_right = own(str(wav), sampling_rate=16000, split_stereo=True)
        left, right = audio_decode.decode_audio(str(wav), sampling_rate=16000, split_stereo=True)
        assert np.array_equal(left, ref_left)
        assert np.array_equal(right, ref_right)


class TestDecodeErrors:
    def test_a_corrupt_file_raises_a_clear_error(self, tmp_path):
        bad = tmp_path / "bad.wav"
        bad.write_bytes(b"this is not audio at all " * 40)
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(str(bad))
        assert isinstance(caught.value, ValueError)
        assert "bad.wav" in str(caught.value) or "audio" in str(caught.value).lower()

    def test_an_empty_file_raises_a_clear_error(self, tmp_path):
        empty = tmp_path / "empty.wav"
        empty.write_bytes(b"")
        with pytest.raises(audio_decode.AudioDecodeError):
            audio_decode.decode_audio(str(empty))

    def test_a_missing_file_is_a_decode_error_that_names_only_the_file(self, tmp_path):
        missing = tmp_path / "deep" / "nope.wav"
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(str(missing))
        text = str(caught.value)
        assert "nope.wav" in text
        assert str(tmp_path) not in text
        assert "deep" not in text
        assert caught.value.__cause__ is None

    def test_a_truncated_wav_still_returns_what_it_holds_or_a_clear_error(self, tmp_path):
        raw = make_wav(tmp_path / "a.wav").read_bytes()
        cut = tmp_path / "cut.wav"
        cut.write_bytes(raw[: len(raw) // 2])
        try:
            audio = audio_decode.decode_audio(str(cut))
        except audio_decode.AudioDecodeError:
            return
        assert audio.dtype == np.float32
        assert 0 < int(audio.shape[0]) < 16000


class TestImportCost:
    def test_importing_the_module_pulls_in_no_third_party_package(self):
        code = (
            "import sys; sys.path.insert(0, sys.argv[1]); import audio_decode; "
            "print(sorted(n for n in ('av', 'numpy', 'faster_whisper') if n in sys.modules))"
        )
        run = subprocess.run(
            [sys.executable, "-I", "-c", code, str(KERNEL)], capture_output=True, text=True, timeout=60
        )
        assert run.returncode == 0, run.stderr
        assert run.stdout.strip() == "[]"


class TestFasterWhisperPatch:
    def test_a_broken_decoder_is_replaced_in_both_modules(self, monkeypatch):
        audio, transcribe = fake_faster_whisper(monkeypatch, broken_decode)
        state = audio_decode.install_faster_whisper_patch()
        assert state == "patched"
        assert audio.decode_audio is audio_decode.decode_audio
        assert transcribe.decode_audio is audio_decode.decode_audio

    def test_the_patch_is_idempotent(self, monkeypatch):
        audio, transcribe = fake_faster_whisper(monkeypatch, broken_decode)
        assert audio_decode.install_faster_whisper_patch() == "patched"
        first = audio.decode_audio
        assert audio_decode.install_faster_whisper_patch() == "already"
        assert audio.decode_audio is first
        assert transcribe.decode_audio is first

    def test_a_later_import_of_the_transcribe_module_is_covered_too(self, monkeypatch):
        audio, _transcribe = fake_faster_whisper(monkeypatch, broken_decode)
        monkeypatch.delitem(sys.modules, "faster_whisper.transcribe")
        assert audio_decode.install_faster_whisper_patch() == "patched"
        late = types.ModuleType("faster_whisper.transcribe")
        late.decode_audio = audio.decode_audio  # type: ignore[attr-defined]  # what "from faster_whisper.audio import decode_audio" binds
        assert late.decode_audio is audio_decode.decode_audio

    def test_a_decoder_that_works_is_left_alone(self, monkeypatch):
        audio, transcribe = fake_faster_whisper(monkeypatch, working_decode)
        state = audio_decode.install_faster_whisper_patch()
        assert state == "kept"
        assert audio.decode_audio is working_decode
        assert transcribe.decode_audio is working_decode

    def test_a_fixed_faster_whisper_on_pyav_19_is_left_alone(self, monkeypatch):
        audio, _transcribe = fake_faster_whisper(monkeypatch, working_decode)
        monkeypatch.setattr(audio_decode, "installed_av_version", lambda: "19.0.2")
        assert audio_decode.install_faster_whisper_patch() == "kept"
        assert audio.decode_audio is working_decode

    def test_no_faster_whisper_is_a_quiet_no_op(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "faster_whisper", None)
        monkeypatch.setitem(sys.modules, "faster_whisper.audio", None)
        assert audio_decode.install_faster_whisper_patch() == "unavailable"

    def test_the_patched_decoder_keeps_the_original_for_comparison(self, monkeypatch):
        fake_faster_whisper(monkeypatch, broken_decode)
        audio_decode.install_faster_whisper_patch()
        assert audio_decode.decode_audio.friday_original is broken_decode

    def test_the_real_faster_whisper_decodes_a_file_after_the_patch(self, tmp_path):
        pytest.importorskip("faster_whisper")
        wav = make_wav(tmp_path / "a.wav", rate=44100)
        code = (
            "import sys; sys.path.insert(0, sys.argv[1]); import audio_decode; "
            "print(audio_decode.install_faster_whisper_patch()); "
            "import faster_whisper.audio as a, faster_whisper.transcribe as t; "
            "x = a.decode_audio(sys.argv[2], sampling_rate=16000); "
            "y = t.decode_audio(sys.argv[2], sampling_rate=16000); "
            "print(x.dtype, x.shape[0] > 15000, y.shape == x.shape)"
        )
        run = subprocess.run(
            [sys.executable, "-c", code, str(KERNEL), str(wav)], capture_output=True, text=True, timeout=120
        )
        assert run.returncode == 0, run.stderr
        lines = run.stdout.strip().splitlines()
        assert lines[0] in {"patched", "kept"}
        assert lines[1] == "float32 True True"


class TestDecodeBounds:
    """A crafted or very long file must not grow the decoded output without limit."""

    def test_the_default_cap_is_two_hours_and_the_env_name_is_fixed(self):
        assert audio_decode.DEFAULT_MAX_DECODE_SECONDS == 2 * 3600
        assert audio_decode.MAX_DECODE_ENV == "FRIDAY_MAX_DECODE_SECONDS"

    def test_no_env_means_the_default(self, monkeypatch):
        monkeypatch.delenv("FRIDAY_MAX_DECODE_SECONDS", raising=False)
        assert audio_decode.max_decode_seconds() == audio_decode.DEFAULT_MAX_DECODE_SECONDS

    @pytest.mark.parametrize("text", ["", "abc", "0", "-5", "nan", "inf", "-inf", "1e999"])
    def test_a_bad_env_value_falls_back_to_the_default(self, monkeypatch, text):
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", text)
        assert audio_decode.max_decode_seconds() == audio_decode.DEFAULT_MAX_DECODE_SECONDS

    def test_a_good_env_value_is_read(self, monkeypatch):
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", " 90.5 ")
        assert audio_decode.max_decode_seconds() == 90.5

    def test_a_file_longer_than_the_cap_raises(self, tmp_path):
        wav = make_wav(tmp_path / "long.wav", seconds=3.0)
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(str(wav), max_seconds=1.0)
        text = str(caught.value)
        assert "long.wav" in text
        assert "limit" in text.lower()
        assert str(tmp_path) not in text

    def test_the_env_override_applies(self, tmp_path, monkeypatch):
        wav = make_wav(tmp_path / "long.wav", seconds=3.0)
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", "1")
        with pytest.raises(audio_decode.AudioDecodeError):
            audio_decode.decode_audio(str(wav))

    def test_a_file_under_the_cap_is_unchanged(self, tmp_path):
        wav = make_wav(tmp_path / "ok.wav", seconds=1.0)
        capped = audio_decode.decode_audio(str(wav), max_seconds=5.0)
        free = audio_decode.decode_audio(str(wav))
        assert np.array_equal(capped, free)
        assert capped.dtype == np.float32

    def test_a_file_exactly_at_the_cap_passes(self, tmp_path):
        wav = make_wav(tmp_path / "edge.wav", seconds=1.0)
        audio = audio_decode.decode_audio(str(wav), max_seconds=1.0)
        assert abs(int(audio.shape[0]) - 16000) <= 2

    def test_stereo_is_counted_per_channel_not_per_sample(self, tmp_path):
        wav = make_wav(tmp_path / "st.wav", seconds=1.0, channels=2)
        left, right = audio_decode.decode_audio(str(wav), split_stereo=True, max_seconds=1.2)
        assert int(left.shape[0]) == int(right.shape[0])
        assert abs(int(left.shape[0]) - 16000) <= 2

    def test_the_running_count_stops_a_file_that_lies_about_its_length(self, tmp_path, monkeypatch):
        """The header check is a shortcut; the running count is the hard cap."""
        wav = make_wav(tmp_path / "liar.wav", seconds=3.0)
        monkeypatch.setattr(audio_decode, "_declared_seconds", lambda container: None)
        with pytest.raises(audio_decode.AudioDecodeError):
            audio_decode.decode_audio(str(wav), max_seconds=1.0)

    def test_a_declared_length_over_the_cap_stops_before_decoding(self, tmp_path, monkeypatch):
        wav = make_wav(tmp_path / "decl.wav", seconds=1.0)
        monkeypatch.setattr(audio_decode, "_declared_seconds", lambda container: 10 * 3600.0)
        pulled: list[int] = []
        real_group = audio_decode._group_frames

        def spy(frames, av_module, num_samples=None, **kwargs):
            pulled.append(1)
            return real_group(frames, av_module, num_samples, **kwargs)

        monkeypatch.setattr(audio_decode, "_group_frames", spy)
        with pytest.raises(audio_decode.AudioDecodeError):
            audio_decode.decode_audio(str(wav), max_seconds=60.0)
        assert not pulled

    def test_a_file_object_cap_error_names_no_path(self, tmp_path):
        raw = make_wav(tmp_path / "a.wav", seconds=3.0).read_bytes()
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(io.BytesIO(raw), max_seconds=1.0)
        assert "the audio stream" in str(caught.value)


class TestErrorTextNamesTheFileOnce:
    def test_a_corrupt_file_error_has_the_name_and_never_the_full_path(self, tmp_path):
        deep = tmp_path / "very" / "deep" / "folder"
        deep.mkdir(parents=True)
        bad = deep / "bad.wav"
        bad.write_bytes(b"this is not audio at all " * 40)
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(str(bad))
        text = str(caught.value)
        assert "bad.wav" in text
        assert str(deep) not in text
        assert str(bad) not in text

    def test_the_full_path_goes_to_the_debug_log(self, tmp_path, caplog):
        bad = tmp_path / "bad.wav"
        bad.write_bytes(b"this is not audio at all " * 40)
        with caplog.at_level("DEBUG", logger="friday.audio_decode"):
            with pytest.raises(audio_decode.AudioDecodeError):
                audio_decode.decode_audio(str(bad))
        # The record shows the path through repr(), so on Windows the backslashes are doubled:
        # either form is the full path.
        forms = {str(bad), repr(str(bad))[1:-1]}
        assert any(form in record.getMessage() for record in caplog.records for form in forms)

    def test_scrub_replaces_every_copy_of_the_path(self):
        path = "/home/someone/clips/talk.mp3"
        assert audio_decode.scrub_path_text(f"x: '{path}' and {path}", path) == "x: 'talk.mp3' and talk.mp3"
        assert audio_decode.scrub_path_text("no path here", io.BytesIO(b"")) == "no path here"


WINDOWS_PATH = "C:\\Users\\dev\\clips\\x.mp3"


def raising_open(exc):
    def fake_open(*_args, **_kwargs):
        raise exc

    return fake_open


class TestErrorTextHidesEveryFormOfThePath:
    """PyAV formats the file name with !r, so on Windows the backslashes are doubled in the message."""

    @pytest.mark.parametrize(
        "path",
        [WINDOWS_PATH, "/home/dev/my clips/x.mp3", "C:/Users/dev/clips/x.mp3", "\\\\server\\share\\dir\\x.mp3"],
    )
    def test_a_decode_error_carries_the_name_and_no_part_of_the_directory(self, monkeypatch, path):
        error = av.error.InvalidDataError(1094995529, "Invalid data found when processing input", path)
        monkeypatch.setattr(av, "open", raising_open(error))
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(path)
        text = str(caught.value)
        assert "x.mp3" in text
        assert "Invalid data" in text
        for secret in ("Users", "dev", "clips", "server", "share", "home"):
            assert secret not in text, text

    def test_the_message_never_reads_the_exception_filename(self, monkeypatch):
        error = av.error.InvalidDataError(1094995529, "Invalid data found when processing input", WINDOWS_PATH)
        monkeypatch.setattr(av, "open", raising_open(error))
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio("other.mp3")
        assert "Users" not in str(caught.value)
        assert repr(WINDOWS_PATH)[1:-1] not in str(caught.value)

    @pytest.mark.parametrize(
        "path",
        [WINDOWS_PATH, "/home/dev/my clips/x.mp3", "C:/Users/dev/clips/x.mp3"],
    )
    def test_scrub_covers_the_repr_the_slash_and_the_uri_forms(self, path):
        forms = [
            path,
            repr(path)[1:-1],
            path.replace("\\", "/"),
            "file:///" + path.replace("\\", "/").lstrip("/"),
        ]
        for form in forms:
            text = audio_decode.scrub_path_text(f"cannot open '{form}' now", path)
            assert "x.mp3" in text
            assert "dev" not in text, (form, text)
            assert "Users" not in text, (form, text)

    @pytest.mark.parametrize(
        ("error", "word"),
        [
            (FileNotFoundError, "not found"),
            (PermissionError, "permission"),
            (IsADirectoryError, "folder"),
        ],
    )
    @pytest.mark.parametrize("path", [WINDOWS_PATH, "\\\\server\\share\\dir\\x.mp3", "/home/dev/my clips/x.mp3"])
    def test_a_file_error_carries_the_name_and_no_part_of_the_directory(self, monkeypatch, error, word, path):
        monkeypatch.setattr(av, "open", raising_open(error(2, "No such file or directory", path)))
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(path)
        text = str(caught.value)
        assert "x.mp3" in text
        assert word in text.lower()
        for secret in ("Users", "dev", "clips", "server", "share", "home"):
            assert secret not in text, text
        assert caught.value.__cause__ is None

    @pytest.mark.parametrize("path", [WINDOWS_PATH, "\\\\Server\\Share\\Dir\\x.mp3", "D:/Clips/Dev/x.mp3"])
    def test_scrub_is_case_insensitive_for_a_windows_path(self, path):
        for form in (path.lower(), path.upper(), path):
            text = audio_decode.scrub_path_text(f"cannot open '{form}' now", path)
            assert "x.mp3" in text.lower()
            assert "users" not in text.lower(), (form, text)
            assert "clips" not in text.lower(), (form, text)
            assert "share" not in text.lower(), (form, text)

    def test_a_posix_path_is_still_matched_case_sensitively(self):
        text = audio_decode.scrub_path_text("a /Home/Dev/x.mp3 b", "/home/dev/x.mp3")
        assert text == "a /Home/Dev/x.mp3 b"

    def test_a_decode_error_with_a_lower_cased_windows_path_is_scrubbed(self, monkeypatch):
        monkeypatch.setattr(av, "open", raising_open(ValueError(f"bad header in {WINDOWS_PATH.lower()!r}")))
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(WINDOWS_PATH)
        assert "users" not in str(caught.value).lower()
        assert "x.mp3" in str(caught.value)

    def test_a_plain_error_without_a_file_name_is_scrubbed_too(self, monkeypatch):
        monkeypatch.setattr(av, "open", raising_open(ValueError(f"bad header in {WINDOWS_PATH!r}")))
        with pytest.raises(audio_decode.AudioDecodeError) as caught:
            audio_decode.decode_audio(WINDOWS_PATH)
        assert "Users" not in str(caught.value)
        assert "x.mp3" in str(caught.value)


class TestMemoryIsBounded:
    def test_a_low_rate_file_without_a_declared_length_stops_after_small_groups(self, tmp_path, monkeypatch):
        """One resample call on a whole 1 Hz file would allocate 16000 output samples per input sample."""
        import tracemalloc

        wav = make_wav(tmp_path / "low.wav", rate=8, seconds=4000.0, tone=1.0)
        monkeypatch.setattr(audio_decode, "_declared_seconds", lambda container: None)
        tracemalloc.start()
        try:
            with pytest.raises(audio_decode.AudioDecodeError):
                audio_decode.decode_audio(str(wav), max_seconds=30.0)
            _current, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert peak < 24 * 1024 * 1024, peak

    def test_a_group_is_cut_by_its_output_length(self, monkeypatch):
        """_group_frames asks for at most the samples that resample to GROUP_OUTPUT_SAMPLES."""
        sizes: list[int] = []

        class Fifo:
            samples = 0

            def write(self, frame):
                self.samples += frame.samples

            def read(self, samples=0):
                count = samples or self.samples
                sizes.append(count)
                self.samples -= count
                return "group"

        fake_av = types.SimpleNamespace(audio=types.SimpleNamespace(fifo=types.SimpleNamespace(AudioFifo=Fifo)))
        frames = [types.SimpleNamespace(samples=10, sample_rate=8, pts=0) for _ in range(200)]
        list(audio_decode._group_frames(iter(frames), fake_av, 500000, out_rate=16000))
        assert sizes
        assert max(sizes) * 16000 // 8 <= audio_decode.GROUP_OUTPUT_SAMPLES

    def test_the_samples_do_not_depend_on_where_the_groups_are_cut(self, tmp_path, monkeypatch):
        wav = make_wav(tmp_path / "s.wav", rate=44100, channels=2, seconds=3.0)
        whole = audio_decode.decode_audio(str(wav))
        left, right = audio_decode.decode_audio(str(wav), split_stereo=True)
        monkeypatch.setattr(audio_decode, "GROUP_OUTPUT_SAMPLES", 3000)
        cut = audio_decode.decode_audio(str(wav))
        cut_left, cut_right = audio_decode.decode_audio(str(wav), split_stereo=True)
        assert cut.dtype == np.float32 and cut.shape == whole.shape
        assert np.array_equal(cut, whole)
        assert np.array_equal(cut_left, left) and np.array_equal(cut_right, right)


class TestCallersAreBounded:
    """stt.load_audio_array is the one reader behind transcribe_file, voice_runtime.load_pcm and the bench."""

    def test_a_native_wav_over_the_cap_is_left_to_the_bounded_decoder(self, tmp_path, monkeypatch):
        stt = pytest.importorskip("stt")
        wav = make_wav(tmp_path / "n.wav", seconds=3.0)
        assert stt.read_pcm16_wav(str(wav)) is not None
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", "1")
        assert stt.read_pcm16_wav(str(wav)) is None

    def test_load_audio_array_raises_a_typed_fault_over_the_cap(self, tmp_path, monkeypatch):
        stt = pytest.importorskip("stt")
        wav = make_wav(tmp_path / "n.wav", seconds=3.0)
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", "1")
        with pytest.raises(stt.SttFault) as caught:
            stt.load_audio_array(str(wav))
        assert "audio-invalid" in str(caught.value)
        assert "n.wav" in str(caught.value)
        assert str(tmp_path) not in str(caught.value)

    def test_the_native_wav_cap_is_the_decoders_own_default_not_a_second_number(self, monkeypatch):
        stt = pytest.importorskip("stt")
        monkeypatch.delenv("FRIDAY_MAX_DECODE_SECONDS", raising=False)
        assert stt._decode_sample_cap(16000) == audio_decode.DEFAULT_MAX_DECODE_SECONDS * 16000
        source = (KERNEL / "stt.py").read_text(encoding="utf-8")
        assert "4 * 3600" not in source
        assert "4 hours" not in source

    def test_a_missing_file_fault_names_only_the_file(self, tmp_path):
        stt = pytest.importorskip("stt")
        missing = tmp_path / "deep" / "nope.mp3"
        with pytest.raises(stt.SttFault) as caught:
            stt.load_audio_array(str(missing))
        text = str(caught.value)
        assert "audio-invalid" in text
        assert "nope.mp3" in text
        assert str(tmp_path) not in text
        assert "deep" not in text

    @pytest.mark.parametrize("path", [WINDOWS_PATH, "\\\\server\\share\\x.mp3"])
    def test_an_other_exception_text_is_scrubbed_with_the_source(self, path):
        stt = pytest.importorskip("stt")
        fault = stt.classify_stt_exception(OSError(5, "I/O error", path.lower()), path)
        assert "x.mp3" in str(fault)
        assert "users" not in str(fault).lower()
        assert "share" not in str(fault).lower()

    def test_voice_runtime_load_pcm_gives_none_over_the_cap(self, tmp_path, monkeypatch):
        voice_runtime = pytest.importorskip("voice_runtime")
        wav = make_wav(tmp_path / "n.wav", seconds=3.0)
        assert voice_runtime.load_pcm(str(wav)) is not None
        monkeypatch.setenv("FRIDAY_MAX_DECODE_SECONDS", "1")
        assert voice_runtime.load_pcm(str(wav)) is None
