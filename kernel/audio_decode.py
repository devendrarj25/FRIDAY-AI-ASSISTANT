"""FRIDAY's own audio decoder: PyAV 18 and 19 safe, with faster-whisper's exact output contract.

faster-whisper 1.2.1 (newest on PyPI) opens files with av.open(..., metadata_errors="ignore"). PyAV 19 removed the
metadata_errors and metadata_encoding arguments, so faster_whisper.audio.decode_audio fails with a TypeError on it. Only
that file-path decoder is affected: FRIDAY hands numpy arrays to WhisperModel.transcribe everywhere except the probe in
stt.py, and a path given to transcribe would reach decode_audio.

decode_audio below is the same algorithm without the removed keywords. install_faster_whisper_patch() puts it in place
of faster-whisper's own function (and the name faster_whisper.transcribe holds) only while that function is broken, and
leaves a faster-whisper that supports PyAV 19 alone, so this file is dead weight and can be deleted then.

Importing this module imports no third-party package: av and numpy load inside the functions that need them.
"""

from __future__ import annotations

import gc
import io
import itertools
import logging
import math
import os
import re
import sys
import threading
import wave
from typing import Any, Literal, overload
from urllib.parse import quote

SHIM_ATTR = "friday_original"
DEFAULT_MAX_DECODE_SECONDS = 2 * 3600
GROUP_OUTPUT_SAMPLES = 500000  # one resample call never produces more than about this many samples per channel
MAX_DECODE_ENV = "FRIDAY_MAX_DECODE_SECONDS"
_lock = threading.Lock()
_announced = False
_log = logging.getLogger("friday.audio_decode")


class AudioDecodeError(ValueError):
    """The file could not be decoded as audio. The text says why in one line."""


def max_decode_seconds() -> float:
    """The longest audio a decode may produce: FRIDAY_MAX_DECODE_SECONDS when it is a positive number, else 2 hours."""
    raw = os.environ.get(MAX_DECODE_ENV, "").strip()
    if raw:
        try:
            value = float(raw)
        except ValueError:
            return float(DEFAULT_MAX_DECODE_SECONDS)
        if math.isfinite(value) and value > 0:
            return value
    return float(DEFAULT_MAX_DECODE_SECONDS)


def installed_av_version() -> str | None:
    try:
        from importlib.metadata import version

        return version("av")
    except Exception:  # noqa: BLE001 — not installed, or no metadata
        return None


def _major(text: str | None) -> int:
    digits = ""
    for char in str(text or ""):
        if char.isdigit():
            digits += char
        else:
            break
    return int(digits) if digits else 0


def _ignore_invalid_frames(frames, av):
    iterator = iter(frames)
    while True:
        try:
            yield next(iterator)
        except StopIteration:
            break
        except av.error.InvalidDataError:
            continue


def _group_limit(frame, num_samples, out_rate):
    """Input samples one group may hold: num_samples, and no more than resample to GROUP_OUTPUT_SAMPLES at out_rate."""
    limit = num_samples if num_samples is not None else None
    in_rate = getattr(frame, "sample_rate", None)
    if out_rate and isinstance(in_rate, int) and in_rate > 0:
        by_output = max(1, -(-GROUP_OUTPUT_SAMPLES * in_rate // int(out_rate)))
        limit = by_output if limit is None else min(limit, by_output)
    return limit


def _group_frames(frames, av, num_samples=None, out_rate=None):
    """Regroup decoded frames into blocks of num_samples, cut so one resample call stays bounded by its OUTPUT length.

    A file with no declared duration and a very low input rate would otherwise hand the resampler many seconds of input
    at once, and a 1 Hz input becomes 16000 output samples per input sample.
    """
    fifo = av.audio.fifo.AudioFifo()
    for frame in frames:
        frame.pts = None  # ignore the timestamp check
        fifo.write(frame)
        limit = _group_limit(frame, num_samples, out_rate)
        if limit is not None:
            while fifo.samples >= limit:
                yield fifo.read(limit)
    if fifo.samples > 0:
        yield fifo.read()


def _resample_frames(frames, resampler):
    for frame in itertools.chain(frames, [None]):  # None flushes the resampler
        yield from resampler.resample(frame)


_SEPARATORS = re.compile(r"[\\/]")


def _describe(source: Any) -> str:
    """The file name only (Windows or POSIX path): the full path goes to the debug log, never into the error text."""
    if isinstance(source, (str, os.PathLike)):
        full = os.fspath(source)
        if isinstance(full, bytes):
            full = os.fsdecode(full)
        return _SEPARATORS.split(full)[-1] or "the audio file"
    return "the audio stream"


def _path_forms(full: str) -> list[str]:
    """Every way the path can appear in an error text: as is, as a repr (doubled backslashes), with forward
    slashes, as a file URI, and percent-encoded. Longest first, so a URI is replaced whole."""
    slashed = full.replace("\\", "/")
    bases = {full, slashed}
    for path in (full, slashed):
        bases.add(quote(path, safe="/:"))
    uris = {f"file://{slashed}", f"file:///{slashed.lstrip('/')}", f"file:{slashed}"}
    uris |= {quote(uri, safe="/:") for uri in uris}
    forms = set(bases) | uris
    forms |= {repr(form)[1:-1] for form in list(forms)}
    return sorted((form for form in forms if form), key=len, reverse=True)


_WINDOWS_STYLE = re.compile(r"^(?:[A-Za-z]:|\\\\|//)")


def _is_windows_style(full: str) -> bool:
    """A drive letter, a UNC prefix or a backslash: Windows file names are not case sensitive."""
    return bool(_WINDOWS_STYLE.match(full)) or "\\" in full


def scrub_path_text(text: str, source: Any) -> str:
    """text with every form of the full path of source replaced by its file name.

    A Windows-style path (drive letter, UNC, backslashes) is matched without regard to case, because the library may
    print the path as the file system spells it (c:\\users\\dev\\x.mp3 for C:\\Users\\Dev\\x.mp3).
    """
    if isinstance(source, (str, os.PathLike)):
        full = os.fspath(source)
        if isinstance(full, bytes):
            full = os.fsdecode(full)
        name = _describe(source)
        if full and full != name:
            insensitive = _is_windows_style(full)
            for form in _path_forms(full):
                if insensitive:
                    text = re.sub(re.escape(form), lambda _match: name, text, flags=re.IGNORECASE)
                else:
                    text = text.replace(form, name)
    return text


def _open_error(exc: BaseException, source: Any) -> AudioDecodeError:
    """The user text of a file that could not be opened: what went wrong and the file name, never the folder."""
    name = _describe(source)
    if isinstance(exc, FileNotFoundError):
        return AudioDecodeError(f"audio file not found: {name}")
    if isinstance(exc, IsADirectoryError):
        return AudioDecodeError(f"{name} is a folder, not an audio file")
    return AudioDecodeError(f"audio file cannot be read (permission denied): {name}")


def _error_text(exc: BaseException, source: Any) -> str:
    """One line for the user: the library's own message without the file name it adds (exc.filename), then scrubbed."""
    strerror = getattr(exc, "strerror", None)
    text = strerror if isinstance(strerror, str) and strerror else str(exc)
    return scrub_path_text(text, source)


def _declared_seconds(container: Any) -> float | None:
    """The length the container header claims, in seconds, or None when it does not say."""
    try:
        micro = container.duration
    except Exception:  # noqa: BLE001 — a header that cannot be read says nothing
        return None
    if not isinstance(micro, (int, float)) or micro <= 0:
        return None
    return float(micro) / 1_000_000.0


def _too_long(source: Any, limit: float) -> AudioDecodeError:
    _log.debug("decode of %r stopped at the %s s limit", source if isinstance(source, str) else "<stream>", limit)
    return AudioDecodeError(
        f"audio is longer than the {limit:g} s decode limit ({_describe(source)}); set {MAX_DECODE_ENV} to raise it"
    )


@overload
def decode_audio(
    input_file, sampling_rate: int = 16000, split_stereo: Literal[False] = False, max_seconds: float | None = None
) -> Any: ...


@overload
def decode_audio(
    input_file, sampling_rate: int = 16000, *, split_stereo: Literal[True], max_seconds: float | None = None
) -> tuple[Any, Any]: ...


def decode_audio(input_file, sampling_rate: int = 16000, split_stereo: bool = False, max_seconds: float | None = None):
    """Decode a path or a file object to float32 samples at sampling_rate.

    Mono by default. With split_stereo the result is (left, right). The samples are identical to faster-whisper's own
    decoder on PyAV 18: s16 through the same resampler, divided by 32768. The metadata_errors and metadata_encoding
    arguments are not passed, because PyAV 19 removed them.

    The output is bounded: more than max_seconds of audio (default max_decode_seconds(), 2 hours) raises
    AudioDecodeError, checked from the container header first and then against the running sample count, so a file
    that lies about its length still stops after one chunk past the limit.
    """
    import av as av_module  # type: ignore[import-not-found]  # noqa: PLC0415
    import numpy as np  # type: ignore[import-not-found]  # noqa: PLC0415

    av: Any = av_module  # PyAV ships partial stubs; the calls below are the ones faster-whisper makes

    resampler = av.audio.resampler.AudioResampler(
        format="s16",
        layout="stereo" if split_stereo else "mono",
        rate=sampling_rate,
    )
    limit = float(max_seconds) if max_seconds is not None else max_decode_seconds()
    max_samples = int(limit * sampling_rate)
    channels = 2 if split_stereo else 1
    written = 0
    chunks: list[Any] = []
    try:
        with av.open(input_file, mode="r") as container:
            declared = _declared_seconds(container)
            if declared is not None and declared > limit:
                raise _too_long(input_file, limit)
            frames = container.decode(audio=0)
            frames = _ignore_invalid_frames(frames, av)
            frames = _group_frames(frames, av, 500000, out_rate=sampling_rate)
            frames = _resample_frames(frames, resampler)
            for frame in frames:
                array = frame.to_ndarray()
                written += int(array.size) // channels
                if written > max_samples:
                    raise _too_long(input_file, limit)
                chunks.append(array.reshape(-1).copy())
    except (FileNotFoundError, PermissionError, IsADirectoryError) as exc:
        _log.debug("decode of %r failed to open: %s", input_file if isinstance(input_file, str) else "<stream>", exc)
        raise _open_error(exc, input_file) from None
    except AudioDecodeError:
        raise
    except (av.error.FFmpegError, IndexError, ValueError, OSError) as exc:
        _log.debug("decode of %r failed: %s", input_file if isinstance(input_file, str) else "<stream>", exc)
        raise AudioDecodeError(
            f"audio could not be decoded from {_describe(input_file)}: {_error_text(exc, input_file)}"
        ) from exc

    # Some resampler objects are not freed until the collector runs (faster-whisper issue 390).
    del resampler
    gc.collect()

    # One float32 array filled chunk by chunk; each int16 chunk is freed as soon as it is converted, so the peak is
    # about the size of the result, not the raw samples plus a second full copy.
    audio = np.empty(sum(int(chunk.size) for chunk in chunks), dtype=np.float32)
    position = 0
    for index, chunk in enumerate(chunks):
        end = position + int(chunk.size)
        audio[position:end] = chunk
        chunks[index] = None
        position = end
    del chunks
    audio /= 32768.0  # in place: the same float32 samples (divided by 32768) as faster-whisper's decoder
    if split_stereo:
        return audio[0::2], audio[1::2]
    return audio


def _tiny_wav() -> bytes:
    """A 50 ms silent 16 kHz mono PCM16 WAV in memory: the feature test for faster-whisper's own decoder."""
    out = io.BytesIO()
    with wave.open(out, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(b"\x00\x00" * 800)
    return out.getvalue()


def _original_works(original) -> tuple[bool, BaseException | None]:
    try:
        original(io.BytesIO(_tiny_wav()), sampling_rate=16000)
    except Exception as exc:  # noqa: BLE001 — the kind of failure decides what happens next
        return False, exc
    return True, None


def _removed_keyword_error(exc: BaseException | None) -> bool:
    if not isinstance(exc, TypeError):
        return False
    text = str(exc).lower()
    return "metadata_errors" in text or "metadata_encoding" in text or "unexpected keyword" in text


def _announce(message: str) -> None:
    global _announced
    if _announced:
        return
    _announced = True
    print(f"audio_decode: {message}", file=sys.stderr, flush=True)


def install_faster_whisper_patch() -> str:
    """Make faster-whisper's file decoding work on the installed PyAV. Safe to call on every import.

    Returns "unavailable" (faster-whisper is not importable), "kept" (its own decoder works, or fails for a reason this
    patch does not cover), "patched" (decode_audio was replaced in faster_whisper.audio and, when it is loaded, in
    faster_whisper.transcribe) or "already" (an earlier call did that).
    """
    with _lock:
        try:
            import faster_whisper.audio as audio_module  # type: ignore[import-not-found]  # noqa: PLC0415
        except Exception:  # noqa: BLE001 — not installed, or av itself is missing
            return "unavailable"
        fw_audio: Any = audio_module
        transcribe: Any = sys.modules.get("faster_whisper.transcribe")
        if getattr(fw_audio, "decode_audio", None) is decode_audio:
            if transcribe is not None and getattr(transcribe, "decode_audio", decode_audio) is not decode_audio:
                transcribe.decode_audio = decode_audio
                return "patched"
            return "already"
        original = getattr(fw_audio, "decode_audio", None)
        if original is None:
            return "unavailable"
        works, error = _original_works(original)
        if works:
            return "kept"
        av_major = _major(installed_av_version())
        if not (_removed_keyword_error(error) or av_major >= 19):
            return "kept"
        setattr(decode_audio, SHIM_ATTR, original)
        fw_audio.decode_audio = decode_audio
        if transcribe is not None and hasattr(transcribe, "decode_audio"):
            transcribe.decode_audio = decode_audio
        _announce(
            f"faster-whisper's decode_audio does not work with PyAV {installed_av_version() or 'unknown'} "
            f"({type(error).__name__}: {str(error)[:120]}); FRIDAY's decoder (kernel/audio_decode.py) is in use"
        )
        return "patched"
