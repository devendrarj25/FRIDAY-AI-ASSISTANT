"""FRIDAY · wake-word detection.

Three real engines share this script:

  0. FRIDAY embedding engine (`friday-wake.json` kind friday-embed-v1): FRIDAY's own streaming pipeline in
     kernel/wake_features.py (numpy mel stream, an embedding model run by onnxruntime, a small trained head). It is
     preferred whenever its embedding model is installed; without it the engine says so and is not ready.
  1. FRIDAY linear scorer (`friday-wake.json` kind friday-linear-v2, optional `friday.onnx`) trained by
     scripts/train-friday-wake.py on REAL recordings and evaluated on held-out speakers. It is used only when its
     manifest says `production: true` with `provenance: real-speech`; a synthetic or unevaluated model (the old
     friday-linear-v1 tone detector included) is reported as not ready and the transcript fallback answers.
  2. openWakeWord, when the owner drops a compatible custom model.

electron/wake-engine.cjs prefers a persistent worker:

    python kernel/wake_word.py --serve

JSON lines on stdin. The detector/model is loaded once and reused. `--probe`
and `--audio` one-shot mode remain for tests.

This is NOT a live microphone tap. The renderer still captures utterances
through the shared VoiceGate and sends clips (or 80 ms PCM frames inside a
clip). The worker scores those without reconstructing the model each time.

It never fakes an answer: a missing model for the configured wake word is
reported as not-ready. friday.onnx is used only when the configured word is
"friday" — never as a silent fallback for "jarvis" or any other name.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
from collections.abc import Callable
from pathlib import Path

import friday_runtime
import paths

N_BANDS = 32
FEATURE_DIM = N_BANDS
MIN_NORM = 1e-4

_linear_session = None
_linear_path: str | None = None
_oww_model = None
_oww_path: str | None = None
_load_count = 0
_embed_fns: dict[str, Callable] = {}
_embed_hashes: dict[tuple, str] = {}

EMBED_KIND = "friday-embed-v1"
EMBED_ENGINE = "friday-embed"
EMBED_MODEL_NAME = "wake-embed.onnx"


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def wake_model_dir() -> Path:
    base = paths.place("models", "wake")
    try:
        base.mkdir(parents=True, exist_ok=True)
    except Exception:  # noqa: BLE001,S110 — read-only disk is reported by the caller
        pass
    return base


def custom_models() -> list[str]:
    found: list[str] = []
    directory = wake_model_dir()
    if directory.is_dir():
        for entry in sorted(directory.iterdir()):
            if entry.suffix.lower() in {".onnx", ".tflite", ".json"} and entry.name.startswith("friday"):
                found.append(str(entry))
            elif entry.suffix.lower() in {".onnx", ".tflite"}:
                found.append(str(entry))
    return found


def normalise(word: str) -> str:
    return "".join(ch for ch in word.lower() if ch.isalnum())


def pick_model(wake_word: str, explicit: str | None) -> str | None:
    """The model that really corresponds to the configured wake word.

    Never silently substitute friday.onnx (or friday-wake.json) when the
    configured word is something else. Missing jarvis.onnx → None.
    """
    if explicit:
        return explicit
    wanted = normalise(wake_word or "friday")
    if not wanted:
        wanted = "friday"
    directory = wake_model_dir()
    embed_manifest = directory / f"{wanted}-wake.json"
    candidate_manifest = read_manifest(embed_manifest)
    if is_embed_manifest(candidate_manifest) and embed_model_problem(candidate_manifest) is None:
        return str(embed_manifest)  # FRIDAY's own engine first; the openWakeWord model below stays the fallback
    for name in (f"{wanted}.onnx", f"{wanted}-wake.json"):
        candidate = directory / name
        if candidate.is_file():
            return str(candidate)
    for path in custom_models():
        stem = normalise(Path(path).stem)
        if stem == wanted or stem == f"{wanted}wake":
            return path
    return None


def decode_pcm16(path: str) -> list[int] | None:
    """Decode any container the recorder produced to 16 kHz mono int16."""
    try:
        import av  # type: ignore
        import numpy as np  # type: ignore
    except Exception:  # noqa: BLE001
        pcm = _decode_wav(path)
        return pcm
    try:
        import numpy as np  # type: ignore

        container = av.open(path)
        resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=16000)
        samples: list = []
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame) or []:
                samples.append(out.to_ndarray().reshape(-1))
        container.close()
        if not samples:
            return _decode_wav(path)
        return np.concatenate(samples).astype("int16")
    except Exception:  # noqa: BLE001
        return _decode_wav(path)


def _decode_wav(path: str):
    import array
    import wave

    try:
        with wave.open(path, "rb") as wav:
            frames = wav.readframes(wav.getnframes())
            width = wav.getsampwidth()
            if width != 2:
                return None
            pcm = array.array("h")
            pcm.frombytes(frames)
            channels = wav.getnchannels()
            if channels > 1:
                mono = []
                for i in range(0, len(pcm), channels):
                    mono.append(int(sum(pcm[i : i + channels]) / channels))
                return mono
            return list(pcm)
    except Exception:  # noqa: BLE001
        return None


def band_features(pcm) -> list[float]:
    samples = [abs(float(x) / 32768.0) for x in pcm]
    if len(samples) < N_BANDS:
        samples.extend([0.0] * (N_BANDS - len(samples)))
    chunk = max(1, len(samples) // N_BANDS)
    means: list[float] = []
    for i in range(N_BANDS):
        part = samples[i * chunk : (i + 1) * chunk] or [0.0]
        means.append(sum(part) / len(part))
    return means


def l2_normalize(feat: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in feat))
    if norm < MIN_NORM:
        return [0.0] * len(feat)
    return [v / norm for v in feat]


def score_linear_v2(pcm, manifest: dict, model_path: str, threshold: float) -> dict | None:
    try:
        import wake_features  # type: ignore

        score = wake_features.score_clip(pcm, manifest)
    except Exception:  # noqa: BLE001
        return None
    return {
        "ok": True,
        "detected": score >= threshold,
        "score": round(float(score), 4),
        "threshold": threshold,
        "model": Path(model_path).stem,
        "engine": "friday-linear",
    }


def score_linear(pcm, model_path: str, threshold: float) -> dict | None:
    path = Path(model_path)
    manifest = manifest_for(model_path)
    if manifest and manifest.get("kind") == "friday-linear-v2":
        return score_linear_v2(pcm, manifest, model_path, threshold)
    json_path = path if path.suffix.lower() == ".json" else path.with_name("friday-wake.json")
    if path.suffix.lower() == ".onnx":
        sidecar = path.parent / "friday-wake.json"
        json_path = sidecar if sidecar.is_file() else json_path
    weights = None
    bias = None
    if json_path.is_file():
        try:
            payload = json.loads(json_path.read_text(encoding="utf-8"))
            if payload.get("kind") == "friday-linear-v1":
                weights = payload.get("weights")
                bias = payload.get("bias")
        except Exception:  # noqa: BLE001
            weights = None
    feats = l2_normalize(band_features(pcm))
    if all(v == 0.0 for v in feats):
        return {
            "ok": True,
            "detected": False,
            "score": 0.0,
            "threshold": threshold,
            "model": path.stem,
            "engine": "friday-linear",
        }
    if weights is None and path.suffix.lower() == ".onnx":
        try:
            global _linear_session, _linear_path, _load_count
            if _linear_session is None or _linear_path != str(path):
                _linear_session = friday_runtime.open_session(path, "wake")
                _linear_path = str(path)
                _load_count += 1
            name = _linear_session.get_inputs()[0].name
            score = float(_linear_session.run(None, {name: [feats]})[0][0][0])
            return {
                "ok": True,
                "detected": score >= threshold,
                "score": round(score, 4),
                "threshold": threshold,
                "model": path.stem,
                "engine": "friday-linear",
            }
        except Exception:  # noqa: BLE001
            return None
    if weights is None:
        return None
    try:
        logit = sum(float(w) * float(x) for w, x in zip(weights, feats, strict=False)) + float(bias or 0)
        score = 1.0 / (1.0 + math.exp(-max(-60.0, min(60.0, logit))))
        return {
            "ok": True,
            "detected": score >= threshold,
            "score": round(score, 4),
            "threshold": threshold,
            "model": path.stem,
            "engine": "friday-linear",
        }
    except Exception:  # noqa: BLE001
        return None


def score_openwakeword(pcm, model_path: str, threshold: float) -> dict:
    from openwakeword.model import Model  # type: ignore

    global _oww_model, _oww_path, _load_count
    if _oww_model is None or _oww_path != model_path:
        _oww_model = Model(wakeword_models=[model_path])
        _oww_path = model_path
        _load_count += 1
    model = _oww_model
    best = 0.0
    label = Path(model_path).stem
    step = 1280  # 80 ms at 16 kHz — openWakeWord's native frame size
    for start in range(0, len(pcm) - step + 1, step):
        scores = model.predict(pcm[start : start + step])
        for name, score in scores.items():
            if float(score) > best:
                best = float(score)
                label = name
    return {
        "ok": True,
        "detected": best >= threshold,
        "score": round(best, 4),
        "threshold": threshold,
        "model": label,
        "engine": "openwakeword",
        "loadCount": _load_count,
    }


def fixtures_allowed() -> bool:
    """Tests and development may score a synthetic fixture. The app never sets this."""
    return os.environ.get("FRIDAY_WAKE_ALLOW_FIXTURE") == "1"


def manifest_for(model_path: str | None) -> dict | None:
    if not model_path:
        return None
    path = Path(model_path)
    candidates = [path] if path.suffix.lower() == ".json" else [path.with_name("friday-wake.json")]
    for candidate in candidates:
        manifest = read_manifest(candidate)
        if manifest and str(manifest.get("kind", "")).startswith(("friday-linear", "friday-embed")):
            return manifest
    return None


def production_status(model_path: str | None) -> tuple[bool, str]:
    """May this FRIDAY linear model answer as the wake detector? Only a real-speech, evaluated one may.

    The old `friday-linear-v1` scorer was fitted to synthesised tone bursts, not to speech, so it is never a
    production detector whatever its manifest says. A v2 model needs `provenance: real-speech`, `production: true`
    and held-out evaluation numbers that met the targets when it was trained.
    """
    manifest = manifest_for(model_path)
    if manifest is None:
        return True, ""  # not a FRIDAY model (an openWakeWord one): judged by its own engine
    if is_embed_manifest(manifest):
        problem = embed_model_problem(manifest)
        if problem:
            return False, problem  # never waived: without the embedding model there is nothing to score with
    if fixtures_allowed():
        return True, ""
    kind = manifest.get("kind")
    if kind not in {"friday-linear-v2", EMBED_KIND}:
        return False, "this FRIDAY scorer was fitted to synthetic tones, not speech; train one on real recordings"
    if manifest.get("provenance") == "synthetic-fixture":
        return False, "this FRIDAY model is a synthetic test fixture, not speech; train one on real recordings"
    evaluation = manifest.get("evaluation") or {}
    if (
        manifest.get("provenance") == "real-speech"
        and manifest.get("production") is True
        and evaluation.get("meetsTargets") is True
        and evaluation.get("independent") is True
    ):
        return True, ""
    because = manifest.get("notProductionBecause")
    detail = f" ({'; '.join(because[:2])})" if isinstance(because, list) and because else ""
    return False, f"the FRIDAY wake model is a candidate that has not met its held-out targets{detail}"


LINEAR_KINDS = {"friday-linear-v1", "friday-linear-v2"}
LEGACY_LINEAR_MAX_BYTES = 16 * 1024  # the bundled linear scorer is a few hundred bytes; a real model is far larger


def read_manifest(path: Path) -> dict | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    return payload if isinstance(payload, dict) else None


def engine_for_path(model_path: str | None) -> str | None:
    """Which scorer a model file belongs to, from what the model says it is, never from its name.

    1. A `<stem>.wake.json` sidecar naming `"engine"` ("openwakeword" or "friday-linear") decides.
    2. The bundled linear scorer: `friday-wake.json` of kind `friday-linear-v1` beside the file, and either the
       manifest's `modelSha256` equals the file's hash, or (an older manifest with no hash) the file is tiny.
    3. Anything else is an openWakeWord model, so a real model that happens to be called friday.onnx is scored as one.
    """
    if not model_path:
        return None
    path = Path(model_path)
    sidecar = read_manifest(path.with_name(f"{path.stem}.wake.json"))
    if sidecar and sidecar.get("engine") in {"openwakeword", "friday-linear", EMBED_ENGINE}:
        return str(sidecar["engine"])
    if path.suffix.lower() == ".json":
        manifest = read_manifest(path)
        if is_embed_manifest(manifest):
            return EMBED_ENGINE
        return "friday-linear" if manifest and manifest.get("kind") in LINEAR_KINDS else None
    manifest = read_manifest(path.with_name("friday-wake.json"))
    if manifest and manifest.get("kind") == "friday-linear-v2":
        return "friday-linear"  # v2 scores from the manifest; an exported .onnx beside it is the same model
    if manifest and manifest.get("kind") == "friday-linear-v1" and path.is_file():
        recorded = manifest.get("modelSha256")
        if recorded:
            import hashlib

            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            return "friday-linear" if digest == recorded else "openwakeword"
        return "friday-linear" if path.stat().st_size <= LEGACY_LINEAR_MAX_BYTES else "openwakeword"
    return "openwakeword"


def is_embed_manifest(manifest: dict | None) -> bool:
    return bool(manifest) and manifest is not None and manifest.get("kind") == EMBED_KIND


def embed_model_path(manifest: dict | None = None) -> Path:
    """Where the embedding model of a friday-embed head lives: FRIDAY_WAKE_EMBED_MODEL, else the wake model folder."""
    override = os.environ.get("FRIDAY_WAKE_EMBED_MODEL")
    if override:
        return Path(override)
    recorded = ((manifest or {}).get("embedding") or {}).get("file")
    return wake_model_dir() / (Path(str(recorded)).name if recorded else EMBED_MODEL_NAME)


def _file_sha256(path: Path) -> str:
    stat = path.stat()
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    cached = _embed_hashes.get(key)
    if cached is None:
        cached = _embed_hashes[key] = hashlib.sha256(path.read_bytes()).hexdigest()
    return cached


def embed_model_problem(manifest: dict | None) -> str | None:
    """Why a friday-embed head cannot score right now, or None. The embedding model is installed on demand."""
    path = embed_model_path(manifest)
    if not path.is_file():
        return f"the wake embedding model {path.name} is not installed in {path.parent}; install it, then try again"
    recorded = ((manifest or {}).get("embedding") or {}).get("sha256")
    if recorded and _file_sha256(path) != recorded:
        return f"the wake embedding model {path.name} is not the one this wake head was trained with"
    return None


def embed_model_name(model_path: str | None) -> str | None:
    manifest = manifest_for(model_path)
    return str(embed_model_path(manifest)) if is_embed_manifest(manifest) else None


def embed_fn(manifest: dict) -> Callable:
    """The embedding model as a function, loaded once per file (counts as a load)."""
    global _load_count
    import wake_features  # type: ignore

    path = str(embed_model_path(manifest))
    fn = _embed_fns.get(path)
    if fn is None:
        fn = _embed_fns[path] = wake_features.load_embedder(path)
        _load_count += 1
    return fn


def score_embed(pcm, model_path: str, threshold: float) -> dict:
    """Score a whole clip with the friday-embed engine. Never raises: a missing model is a visible not-ready."""
    import wake_features  # type: ignore

    manifest = manifest_for(model_path)
    if not is_embed_manifest(manifest) or manifest is None:
        return {"ok": False, "reason": "detect-failed", "error": "this is not a friday-embed wake model"}
    problem = embed_model_problem(manifest)
    if problem:
        return {
            "ok": False,
            "reason": "missing-embedding-model",
            "error": problem,
            "ready": False,
            "engine": "transcript",
        }
    try:
        score = wake_features.score_embed_clip(pcm, embed_fn(manifest), wake_features.load_head(manifest))
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "detect-failed", "error": str(exc)[-400:]}
    return {
        "ok": True,
        "detected": score >= threshold,
        "score": round(score, 4),
        "threshold": threshold,
        "model": Path(model_path).stem,
        "engine": EMBED_ENGINE,
        "loadCount": _load_count,
    }


FRAME_SAMPLES = 1280  # 80 ms at 16 kHz, the frame openWakeWord scores
FRAME_MS = 80
LIVE_MIN_FRAMES = 2  # consecutive hot frames a live trigger needs (a request may send its own)
LIVE_COOLDOWN_MS = 1500  # the latch time after a trigger (a request may send its own)


class WakeFrameScorer:
    """Continuous wake scoring over a stream of 16 kHz mono PCM16, fed in any chunk size.

    The microphone is not opened here: the caller feeds frames from the one shared capture. Samples are cut into
    80 ms frames and each is scored by `predict` (the model's own streaming state lives in the predictor).
    A trigger needs `min_frames` consecutive frames at or above the threshold. After a trigger the scorer is
    latched until the score falls below `release_ratio * threshold` for `release_frames` frames AND `cooldown_ms`
    has passed, so one spoken phrase fires once.
    """

    def __init__(
        self,
        predict,
        threshold: float = 0.5,
        min_frames: int = 2,
        release_ratio: float = 0.6,
        release_frames: int = 2,
        cooldown_ms: int = 1500,
        engine: str = "openwakeword",
    ) -> None:
        self.predict = predict
        self.engine = engine
        self.threshold = threshold
        self.min_frames = max(1, min_frames)
        self.release_level = threshold * release_ratio
        self.release_frames = max(1, release_frames)
        self.cooldown_frames = max(0, int(cooldown_ms / FRAME_MS))
        self.pending: list[int] = []
        self.hot = 0
        self.cool = 0
        self.latched = False
        self.frames = 0
        self.best = 0.0

    def reset(self) -> None:
        self.pending = []
        self.hot = 0
        self.cool = 0
        self.latched = False
        self.best = 0.0

    def feed(self, samples) -> dict:
        """Add samples; returns {detected, score, frames} for what was scored in this call."""
        if hasattr(samples, "tolist"):  # numpy and array.array: one C call instead of a Python loop per sample
            self.pending.extend(samples.tolist())
        else:
            self.pending.extend(int(v) for v in samples)
        detected = False
        scored = 0
        top = 0.0
        while len(self.pending) >= FRAME_SAMPLES:
            frame = self.pending[:FRAME_SAMPLES]
            del self.pending[:FRAME_SAMPLES]
            score = float(self.predict(frame))
            scored += 1
            self.frames += 1
            top = max(top, score)
            if self.latched:
                self.cool = max(0, self.cool - 1)
                self.hot = self.hot + 1 if score < self.release_level else 0
                if self.hot >= self.release_frames and self.cool == 0:
                    self.latched = False
                    self.hot = 0
                continue
            self.hot = self.hot + 1 if score >= self.threshold else 0
            if self.hot >= self.min_frames:
                detected = True
                self.latched = True
                self.cool = self.cooldown_frames
                self.hot = 0
        self.best = max(self.best, top) if scored else self.best
        return {"detected": detected, "score": round(top, 4), "frames": scored}


_frame_scorers: dict[str, WakeFrameScorer] = {}
MAX_FRAME_SESSIONS = 2


def _oww_predictor(model_path: str):
    from openwakeword.model import Model  # type: ignore

    model = Model(wakeword_models=[model_path])
    import numpy as np  # type: ignore

    def predict(frame: list[int]) -> float:
        scores = model.predict(np.asarray(frame, dtype=np.int16))
        return max((float(v) for v in scores.values()), default=0.0)

    return predict


def _embed_predictor(model_path: str):
    """Frame predictor of the friday-embed engine: one 80 ms frame in, the head score of the last 16 embeddings out."""
    import wake_features  # type: ignore

    manifest = manifest_for(model_path) or {}
    head = wake_features.load_head(manifest)
    stream = wake_features.EmbeddingStream(embed_fn(manifest))

    def predict(frame: list[int]) -> float:
        stream.feed(frame)
        window = stream.window(head["window"])
        if window is None:
            return 0.0
        return float(wake_features.head_scores(window[None, :, :], head)[0])

    return predict


def _predictor_for(model_path: str):
    if engine_for_path(model_path) == EMBED_ENGINE:
        return _embed_predictor(model_path)
    return _oww_predictor(model_path)


LIVE_THRESHOLD_DEFAULT = 0.5  # today's live level: a manifest value may only raise it, never lower it
LIVE_THRESHOLD_CEILING = 0.995


def live_threshold(model_path: str, requested: float | None) -> float:
    """The level live frames run at: the caller's own when it sent one, else the manifest's evaluated threshold
    (clamped 0.3-0.995, and never below 0.5 until the owner has a sensitivity preference), else 0.5."""
    if requested is not None:
        return requested
    recorded = (manifest_for(model_path) or {}).get("threshold")
    if isinstance(recorded, bool) or not isinstance(recorded, (int, float)) or recorded != recorded:
        return LIVE_THRESHOLD_DEFAULT
    clamped = min(LIVE_THRESHOLD_CEILING, max(0.3, float(recorded)))
    return max(LIVE_THRESHOLD_DEFAULT, clamped)


def frame_op(req: dict, wake_word: str, explicit: str | None, threshold: float | None, make_predictor=None) -> dict:
    """Score a chunk of live PCM16 (little endian, base64) for the session `session`. Resets with `reset: true`.

    `threshold` is the request's own level; None means use the manifest's evaluated one (see `live_threshold`)."""
    import array
    import base64

    session = str(req.get("session") or "default")[:64]
    if req.get("reset") is True:
        _frame_scorers.pop(session, None)
        if not req.get("pcm"):
            return {"ok": True, "detected": False, "score": 0.0, "frames": 0}
    scorer = _frame_scorers.get(session)
    if scorer is None:
        model_path = pick_model(wake_word, explicit)
        if not model_path:
            return {"ok": False, "reason": "no-model", "error": missing_model_error(wake_word)}
        engine = engine_for_path(model_path)
        if engine not in {"openwakeword", EMBED_ENGINE}:
            return {
                "ok": False,
                "reason": "frame-unsupported",
                "error": "the bundled linear scorer scores whole clips; live frames need a friday-embed model "
                "or an openWakeWord one",
            }
        if engine == EMBED_ENGINE:
            allowed, why_not = production_status(model_path)
            if not allowed:
                missing = embed_model_problem(manifest_for(model_path)) is not None
                reason = "missing-embedding-model" if missing else "not-production"
                return {"ok": False, "reason": reason, "error": why_not, "engine": "transcript"}
        if len(_frame_scorers) >= MAX_FRAME_SESSIONS:
            return {"ok": False, "reason": "too-many-sessions", "error": "too many live wake sessions"}
        try:
            predict = (make_predictor or _predictor_for)(model_path)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "reason": "missing-dependency", "error": str(exc)[-300:]}
        scorer = _frame_scorers[session] = WakeFrameScorer(
            predict,
            threshold=live_threshold(model_path, threshold),
            min_frames=int(req.get("minFrames") or LIVE_MIN_FRAMES),
            cooldown_ms=int(req.get("cooldownMs") or LIVE_COOLDOWN_MS),
            engine=engine or "openwakeword",
        )
    try:
        raw = base64.b64decode(str(req.get("pcm") or ""), validate=True)
    except Exception:  # noqa: BLE001
        return {"ok": False, "reason": "bad-request", "error": "the audio was not valid base64"}
    if len(raw) > 64_000 or len(raw) % 2:
        return {"ok": False, "reason": "bad-request", "error": "send whole 16-bit samples, at most 2 seconds"}
    samples = array.array("h")
    samples.frombytes(raw)
    if sys.byteorder == "big":
        samples.byteswap()
    out = scorer.feed(samples)
    return {"ok": True, **out, "threshold": scorer.threshold, "engine": scorer.engine}


def evaluate_wake(
    positives: list,
    negatives: list,
    make_predict,
    threshold: float = 0.5,
    min_frames: int = 2,
    cooldown_ms: int = 1500,
) -> dict:
    """Held-out evaluation of a wake model on recorded clips (16 kHz mono int16 lists).

    `positives` are clips of the wake phrase, `negatives` are clips without it (speech, music, noise). Every clip
    gets a fresh scorer from `make_predict()`. Reports the false rejection rate on the positives, the false accepts
    per hour on the negatives, and for each detected positive the delay between the end of the clip and the
    trigger. These numbers are field numbers only for audio the model was not trained on; the caller must keep a
    held-out set apart from any training audio.
    """

    def run(clip):
        scorer = WakeFrameScorer(make_predict(), threshold=threshold, min_frames=min_frames, cooldown_ms=cooldown_ms)
        hits: list[int] = []
        for start in range(0, len(clip), FRAME_SAMPLES):
            out = scorer.feed(clip[start : start + FRAME_SAMPLES])
            if out["detected"]:
                hits.append(scorer.frames)
        return hits, scorer.frames

    missed = 0
    delays: list[float] = []
    for clip in positives:
        hits, frames = run(list(clip))
        if not hits:
            missed += 1
        else:
            # frames are 80 ms; the clip ends at `frames`, the trigger came at hits[0]
            delays.append(round((hits[0] - frames) * FRAME_MS / 1000.0, 3))
    false_accepts = 0
    negative_seconds = 0.0
    for clip in negatives:
        hits, frames = run(list(clip))
        false_accepts += len(hits)
        negative_seconds += frames * FRAME_MS / 1000.0
    hours = negative_seconds / 3600.0
    return {
        "positives": len(positives),
        "negatives": len(negatives),
        "falseRejectionRate": round(missed / len(positives), 4) if positives else None,
        "falseAcceptsPerHour": round(false_accepts / hours, 3) if hours > 0 else None,
        "negativeHours": round(hours, 4),
        "triggerDelaySeconds": {
            "median": sorted(delays)[len(delays) // 2] if delays else None,
            "worst": max(delays) if delays else None,
        },
        "meetsTargets": bool(
            positives and hours > 0 and missed / len(positives) < 0.05 and false_accepts / hours < 0.5
        ),
    }


def evaluate_directories(pos_dir: str, neg_dir: str, wake_word: str, explicit: str | None, threshold: float) -> dict:
    """Score every audio file in two folders with the configured openWakeWord model."""
    model_path = pick_model(wake_word, explicit)
    if not model_path:
        return {"ok": False, "reason": "no-model", "error": missing_model_error(wake_word)}
    engine = engine_for_path(model_path)
    if engine not in {"openwakeword", EMBED_ENGINE}:
        return {
            "ok": False,
            "reason": "frame-unsupported",
            "error": "evaluation needs a friday-embed or openWakeWord model",
        }
    if engine == EMBED_ENGINE:
        allowed, why_not = production_status(model_path)
        if not allowed:
            return {"ok": False, "reason": "not-production", "error": why_not, "engine": "transcript"}
    exts = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".webm"}

    def load(folder: str) -> list:
        clips = []
        for entry in sorted(Path(folder).iterdir()):
            if entry.suffix.lower() in exts:
                pcm = decode_pcm16(str(entry))
                if pcm is not None and len(pcm) > 0:
                    clips.append([int(v) for v in pcm])
        return clips

    try:
        positives = load(pos_dir)
        negatives = load(neg_dir)
        if engine == EMBED_ENGINE:
            import wake_features  # type: ignore

            # the stream needs about two seconds before its first score: pad every clip the way the trainer does
            positives = [[int(v) for v in wake_features.pad_clip(clip)] for clip in positives]
            negatives = [[int(v) for v in wake_features.pad_clip(clip, tail_chunks=0)] for clip in negatives]
        report = evaluate_wake(positives, negatives, lambda: _predictor_for(model_path), threshold)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "eval-failed", "error": str(exc)[-400:]}
    return {"ok": True, "model": Path(model_path).name, "threshold": threshold, **report}


def missing_model_error(wake_word: str) -> str:
    wanted = normalise(wake_word or "friday")
    # FRIDAY ships no wake model: the transcript matcher answers until one is trained and placed here.
    return f"No wake model for “{wake_word}”. Drop a trained {wanted}.onnx into {wake_model_dir()}."


def probe_payload(wake_word: str, explicit: str | None = None) -> dict:
    model_path = pick_model(wake_word, explicit)
    oww_installed = False
    try:
        import openwakeword  # noqa: F401  # type: ignore

        oww_installed = True
    except Exception:  # noqa: BLE001
        oww_installed = False
    allowed, why_not = production_status(model_path)
    ready = bool(model_path) and allowed
    return {
        "ok": True,
        "installed": bool(model_path) or oww_installed,
        "modelDir": str(wake_model_dir()),
        "models": custom_models(),
        "model": model_path,
        "ready": ready,
        "engine": engine_for_path(model_path) if ready else "transcript",
        "wakeWord": normalise(wake_word or "friday"),
        "embedModel": embed_model_name(model_path),
        "loadCount": _load_count,
        "error": None if ready else (why_not if model_path else missing_model_error(wake_word)),
    }


def detect_audio(audio: str, wake_word: str, explicit: str | None, threshold: float) -> dict:
    model_path = pick_model(wake_word, explicit)
    if not model_path:
        return {
            "ok": False,
            "reason": "no-model",
            "error": f"no wake model for “{wake_word}” in {wake_model_dir()}",
            "ready": False,
            "engine": "transcript",
        }
    allowed, why_not = production_status(model_path)
    if not allowed:
        return {"ok": False, "reason": "not-production", "error": why_not, "ready": False, "engine": "transcript"}
    if not audio or not os.path.exists(audio):
        return {"ok": False, "reason": "no-audio", "error": "No audio file was supplied."}
    pcm = decode_pcm16(audio)
    if pcm is None or len(pcm) == 0:
        return {"ok": False, "reason": "decode-failed", "error": "the clip could not be decoded"}
    if engine_for_path(model_path) == EMBED_ENGINE:
        return score_embed(pcm, model_path, threshold)
    if engine_for_path(model_path) == "friday-linear":
        linear = score_linear(pcm, model_path, threshold)
        if linear is not None:
            linear["loadCount"] = _load_count
            return linear
        return {"ok": False, "reason": "detect-failed", "error": "the linear wake model could not be read"}
    try:
        result = score_openwakeword(pcm, model_path, threshold)
        result["loadCount"] = _load_count
        return result
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "detect-failed", "error": str(exc)[-600:]}


# The owner's profile (voiceprint and personal wake template) lives in this worker's memory only. The desktop keeps
# it encrypted on disk and sends it with `enroll_load` when the worker starts.
_owner_profile: dict | None = None


def enroll_op(req: dict) -> dict:
    """Ops of the owner's voice profile: load, build, score, self (her own voice), summary, clear. Never raises."""
    global _owner_profile
    op = str(req.get("op") or "")
    try:
        import numpy as np  # type: ignore
        import voice_enroll as ve
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "missing-dependency", "error": str(exc)[-300:]}
    if op == "enroll_load":
        profile = req.get("profile")
        _owner_profile = profile if isinstance(profile, dict) else None
        ve.load_voice_model()  # opened now, so the first sentence is answered in time
        return {"ok": True, "op": op, "summary": ve.public_summary(_owner_profile)}
    if op == "enroll_self":
        # A few clips FRIDAY just spoke: her own echo is then "herself", never the owner.
        clips = [decode_pcm16(str(item)) for item in req.get("audio") or []]
        heard = [np.asarray(pcm) for pcm in clips if pcm is not None and len(pcm) >= 1600]
        taught = ve.set_self_voice(_owner_profile, ve.load_voice_model(), str(req.get("voice") or ""), heard)
        if not taught:
            return {"ok": False, "op": op, "reason": "not-taught"}
        return {"ok": True, "op": op, "profile": _owner_profile, "summary": ve.public_summary(_owner_profile)}
    if op == "enroll_clear":
        _owner_profile = None
        return {"ok": True, "op": op}
    if op == "enroll_summary":
        return {"ok": True, "op": op, "summary": ve.public_summary(_owner_profile)}
    if op == "enroll_build":
        # A voiceprint is made only after the owner agreed (electron/voice-privacy.cjs checks the consent record
        # and says so here). A request without it builds nothing and keeps no profile.
        if req.get("consent") is not True:
            return {
                "ok": False,
                "op": op,
                "reason": "consent-required",
                "error": "the owner has not agreed to store a voice sample",
            }
        clips = []
        skipped = []
        for item in req.get("samples") or []:
            pcm = decode_pcm16(str(item.get("path") or ""))
            if pcm is None or len(pcm) < 1600:
                skipped.append(str(item.get("id") or item.get("path") or "?"))
                continue
            clips.append({"id": item.get("id"), "kind": item.get("kind"), "pcm": np.asarray(pcm)})
        profile = ve.build_profile(clips, ve.load_voice_model())
        ve.keep_self_voices(profile, _owner_profile)
        _owner_profile = profile
        # The speaker-model centroid goes back to the desktop only (stored in the safe store); never in the summary.
        return {
            "ok": True,
            "op": op,
            "profile": profile,
            "summary": ve.public_summary(profile),
            "skipped": skipped,
            "ownerEmbedding": (profile["neural"] or {}).get("centroid") or ve.owner_embedding(clips),
        }
    if op == "enroll_score":
        pcm = decode_pcm16(str(req.get("audio") or ""))
        if pcm is None or len(pcm) < 1600:
            return {"ok": False, "reason": "no-audio", "error": "the clip could not be decoded"}
        scored = ve.score_clip(_owner_profile, np.asarray(pcm), ve.load_voice_model(), req.get("learn") is True)
        # A turn that taught the profile sends it back once, for the desktop to save it encrypted (never the interface).
        grown = {"profile": _owner_profile, "summary": ve.public_summary(_owner_profile)}
        return {"ok": True, "op": op, **scored, **(grown if scored["speaker"].get("learned") else {})}
    return {"ok": False, "reason": "unknown-op", "error": f"unknown op {op!r}"}


def handle_request(req: dict) -> dict:
    op = str(req.get("op") or "")
    if op.startswith("enroll_"):
        return enroll_op(req)
    wake_word = str(req.get("wakeWord") or req.get("wake_word") or "friday")
    explicit = str(req.get("model") or "") or None
    threshold = float(req.get("threshold") or 0.5)
    if op in {"status", "probe"}:
        return probe_payload(wake_word, explicit)
    if op == "detect":
        return detect_audio(str(req.get("audio") or ""), wake_word, explicit, threshold)
    if op == "frame":
        return frame_op(req, wake_word, explicit, threshold if req.get("threshold") else None)
    if op == "shutdown":
        return {"ok": True, "op": "shutdown", "loadCount": _load_count}
    return {"ok": False, "reason": "unknown-op", "error": f"unknown op {op!r}"}


def serve() -> int:
    try:
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001,S110 — a console that cannot be reconfigured still reads lines
        pass
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:  # noqa: BLE001
            emit({"ok": False, "reason": "bad-request", "error": str(exc)[-200:]})
            continue
        if not isinstance(req, dict):
            emit({"ok": False, "reason": "bad-request", "error": "request must be an object"})
            continue
        rid = req.get("id")
        result = handle_request(req)
        if rid is not None:
            result = {"id": rid, **result}
        emit(result)
        if str(req.get("op") or "") == "shutdown":
            return 0
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio")
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--serve", action="store_true")
    ap.add_argument("--eval", nargs=2, metavar=("POSITIVES_DIR", "NEGATIVES_DIR"))
    ap.add_argument("--wake-word", default="friday")
    ap.add_argument("--model", default="")
    ap.add_argument("--threshold", type=float, default=0.5)
    args = ap.parse_args()

    if args.serve:
        return serve()

    if args.eval:
        emit(evaluate_directories(args.eval[0], args.eval[1], args.wake_word, args.model or None, args.threshold))
        return 0

    if args.probe:
        emit(probe_payload(args.wake_word, args.model or None))
        return 0

    emit(detect_audio(args.audio or "", args.wake_word, args.model or None, args.threshold))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
