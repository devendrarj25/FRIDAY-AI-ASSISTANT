"""FRIDAY · the owner's own voice: a voiceprint and a personal "Friday" template, from the owner's recordings.

What it does, in plain words:
  * A voiceprint says whether a sentence sounds like the owner's voice (timbre and pitch of the owner's own
    recordings). It is a convenience signal. It never approves an action, and it is not a security lock.
  * A personal wake template says whether a short clip sounds like the owner saying "Friday". It is matched
    against the owner's own takes (dynamic time warping), so an accent the transcriber mishears still wakes her.

Two checks can answer "is this the owner?", and `engine` says which one did:
  * the neural check (`speaker-neural-v2`): the WeSpeaker model FRIDAY downloads for this (kernel/ear_scene.py finds and
    runs it) turns a sentence into 192 numbers, compared with the owner's by cosine. It also knows FRIDAY's own voice,
    so her echo is never taken for him;
  * the basic check (`dsp-mfcc-v1`, numpy only): used only while that model file is not on this PC. It lets about one
    stranger in ten through, and the interface says so.
An answer is `owner`, `other`, `herself` or `unsure`; unsure is never quietly read as the owner.

The profile is built from WAV/WebM/OGG files the desktop saved (see electron/voice-enroll.cjs). The desktop keeps
the profile encrypted with the Windows safe store and hands it to the worker with `load_profile`; this module never
writes the profile itself.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import shutil
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
from wake_features import FRAME, HOP, N_FFT, RATE, mel_filterbank, to_float

PROFILE_VERSION = 2
ENGINE = "dsp-mfcc-v1"
EVIDENCE = "calibrated on the owner's recordings only; other speakers were not measured"
NEURAL_ENGINE = "speaker-neural-v2"
NEURAL_EVIDENCE = (
    "measured on 22 other speakers with clean recordings; a real room, another microphone or a cold is harder"
)

N_MFCC = 20
SPEAKER_CEPS = 19  # c1..c19 (c0 is loudness)
WAKE_CEPS = 13  # c1..c13 for the word template
MIN_VOICED_S = 0.35
MAX_CLIP_S = 15.0

MIN_WAKE_TAKES = 5
GOOD_WAKE_TAKES = 8
MIN_SPEECH_CLIPS = 6
MIN_OWNER_EMBED_CLIPS = 3
MIN_SPEECH_SECONDS = 12.0  # six short sentences

TARGET_WAKE_LOO_FRR = 0.15  # held-out takes the template would have refused
WAKE_BAND = 0.35  # Sakoe-Chiba band as a fraction of the longer sequence
WAKE_SCALES = (0.8, 1.0, 1.25)
WAKE_HOP_S = 0.05
WAKE_BEST_K = 3

SPEAKER_MATCH_AT = 0.75  # basic check: similarity at the calibrated edge
BASIC_UNSURE_BELOW_BAR = 0.1  # basic check: this far under the bar is "unsure", lower is "other"

# --- the neural check (cosines) ---------------------------------------------------------------------------------
# Where his own line may sit after calibration. At 0.38 one stranger in a hundred passes (22 speakers, 2 s of speech); a
# man with a very similar voice reached 0.48, so clear recordings earn a higher line.
OWN_AT_MIN, OWN_AT_MAX = 0.38, 0.50
OWN_AT_MARGIN = 0.35  # under the 5th percentile of his held-out recordings: a room is worse than a recording
NEURAL_OTHER_BELOW = 0.30
SHORT_VOICED_MS = 1200  # under this a clip is hard to judge: only a clear stranger is named
SHORT_OTHER_BELOW = 0.22
SCORE_SECONDS = 4.0  # the speech one answer reads: more adds nothing and costs time
EMBED_SECONDS = 8.0  # of each recording, when the profile is built
MAX_EXEMPLARS = 8
BEST_EXEMPLARS = 3
SELF_AT = 0.45  # FRIDAY's own voice: at or above this, and clearly nearer to her than to him
SELF_MARGIN = 0.08
MAX_SELF_CLIPS = 3  # per voice she speaks with
MAX_SELF_VOICES = 6
LEARN_ABOVE = 0.15  # over his own line, and enough speech, before a turn may teach the profile
LEARN_VOICED_MS = 2000
MAX_LEARNED = 20


# --------------------------------------------------------------------------- features
def _frames(x: np.ndarray) -> np.ndarray:
    if len(x) < FRAME:
        x = np.pad(x, (0, FRAME - len(x)))
    count = 1 + (len(x) - FRAME) // HOP
    idx = np.arange(FRAME)[None, :] + HOP * np.arange(count)[:, None]
    return x[idx] * np.hamming(FRAME)[None, :]


def _frame_rms(x: np.ndarray) -> np.ndarray:
    framed = _frames(x)
    return np.sqrt(np.mean(framed * framed, axis=1) + 1e-12)


def trim_voiced(x: np.ndarray, pad_s: float = 0.08) -> np.ndarray:
    """The part of a clip that holds speech: frames above a floor set from the clip's own loudness."""
    if len(x) < FRAME:
        return x
    rms = _frame_rms(x)
    peak = float(np.percentile(rms, 95))
    floor = max(1.5e-3, 0.08 * peak)
    live = np.nonzero(rms > floor)[0]
    if live.size == 0:
        return x[:0]
    pad = int(pad_s * RATE)
    start = max(0, int(live[0]) * HOP - pad)
    end = min(len(x), int(live[-1]) * HOP + FRAME + pad)
    return x[start:end]


def log_mel(x: np.ndarray) -> np.ndarray:
    spec = np.abs(np.fft.rfft(_frames(x), n=N_FFT, axis=1)) ** 2
    mel = spec @ mel_filterbank().T
    return np.log(mel + 1e-8)


def _dct_matrix(n_in: int, n_out: int) -> np.ndarray:
    k = np.arange(n_out)[:, None]
    n = np.arange(n_in)[None, :]
    return np.cos(math.pi / n_in * (n + 0.5) * k) * math.sqrt(2.0 / n_in)


_DCT = _dct_matrix(40, N_MFCC)


def mfcc(x: np.ndarray) -> np.ndarray:
    """(frames, N_MFCC) cepstra of a clip."""
    return log_mel(x) @ _DCT.T


def f0_track(x: np.ndarray, low: float = 70.0, high: float = 400.0) -> np.ndarray:
    """Pitch in Hz of the voiced frames, by autocorrelation. Empty when nothing is voiced."""
    framed = _frames(x)
    lo, hi = int(RATE / high), int(RATE / low)
    out: list[float] = []
    for frame in framed[::2]:
        frame = frame - frame.mean()
        energy = float(frame @ frame)
        if energy < 1e-6:
            continue
        acf = np.correlate(frame, frame, mode="full")[len(frame) - 1 :]
        window = acf[lo : hi + 1]
        if window.size == 0:
            continue
        lag = int(np.argmax(window)) + lo
        if acf[lag] / (acf[0] + 1e-12) >= 0.35:
            out.append(RATE / lag)
    return np.asarray(out, dtype=np.float64)


def speaker_vector(x: np.ndarray) -> np.ndarray | None:
    """One fixed-length vector for a clip of speech, or None when too little of it is voiced."""
    voiced = trim_voiced(x)
    if len(voiced) < MIN_VOICED_S * RATE:
        return None
    ceps = mfcc(voiced)[:, 1 : 1 + SPEAKER_CEPS]
    if len(ceps) < 8:
        return None
    delta = np.diff(ceps, axis=0)
    f0 = f0_track(voiced)
    if f0.size >= 5:
        pitch = [float(np.log(np.median(f0))), float(np.std(np.log(f0)))]
    else:
        pitch = [0.0, 0.0]
    return np.concatenate([ceps.mean(axis=0), ceps.std(axis=0), delta.std(axis=0)[:12], pitch])


def word_sequence(x: np.ndarray) -> np.ndarray | None:
    """The cepstral path of one spoken word (mean-removed, 20 ms steps), or None when it is too short."""
    voiced = trim_voiced(x)
    if len(voiced) < 0.2 * RATE:
        return None
    ceps = mfcc(voiced)[:, 1 : 1 + WAKE_CEPS]
    ceps = ceps - ceps.mean(axis=0, keepdims=True)
    ceps = ceps[::2]
    return ceps if len(ceps) >= 6 else None


# --------------------------------------------------------------------------- DTW
def dtw(a: np.ndarray, b: np.ndarray, band: float = WAKE_BAND) -> float:
    """Length-normalised dynamic-time-warping distance between two cepstral paths."""
    n, m = len(a), len(b)
    cost = np.sqrt(((a[:, None, :] - b[None, :, :]) ** 2).sum(axis=2))
    width = max(int(band * max(n, m)), abs(n - m) + 2)
    acc = np.full((n + 1, m + 1), np.inf)
    acc[0, 0] = 0.0
    for i in range(1, n + 1):
        lo = max(1, i - width)
        hi = min(m, i + width)
        for j in range(lo, hi + 1):
            acc[i, j] = cost[i - 1, j - 1] + min(acc[i - 1, j], acc[i, j - 1], acc[i - 1, j - 1])
    return float(acc[n, m] / (n + m))


def _resample_seq(seq: np.ndarray, length: int) -> np.ndarray:
    idx = np.linspace(0, len(seq) - 1, max(2, length))
    return np.stack([np.interp(idx, np.arange(len(seq)), seq[:, d]) for d in range(seq.shape[1])], axis=1)


def best_window_distance(x: np.ndarray, templates: list[np.ndarray]) -> float | None:
    """Slide a word-length window over a clip and return the closest it gets to the owner's takes."""
    ceps = mfcc(x)[:, 1 : 1 + WAKE_CEPS][::2]
    if len(ceps) < 6 or not templates:
        return None
    lengths = [len(t) for t in templates]
    base = int(np.median(lengths))
    hop = max(1, int(WAKE_HOP_S / 0.02))
    best: float | None = None
    for scale in WAKE_SCALES:
        size = max(6, int(base * scale))
        if size > len(ceps):
            continue
        for start in range(0, len(ceps) - size + 1, hop):
            seg = ceps[start : start + size]
            seg = seg - seg.mean(axis=0, keepdims=True)
            dists = sorted(dtw(seg, t) for t in templates)
            score = float(np.mean(dists[:WAKE_BEST_K]))
            if best is None or score < best:
                best = score
    return best


# --------------------------------------------------------------------------- building the profile
def _to_pcm(clip) -> np.ndarray:
    x = to_float(clip)
    if len(x) > MAX_CLIP_S * RATE:
        x = x[: int(MAX_CLIP_S * RATE)]
    return x


def build_profile(clips: list[dict], voice_model: VoiceModel | None = None) -> dict:
    """Build the owner's profile from `[{id, kind: "wake"|"speech", pcm}]` (pcm: 16 kHz mono samples).

    With `voice_model` the neural part is built too. Never raises on thin data: a part that cannot be built says why
    in `reasons` and stays `ready: false`.
    """
    speech_vecs: list[np.ndarray] = []
    speech_ids: list[str] = []
    speech_audio: list[np.ndarray] = []
    speech_seconds = 0.0
    wake_seqs: list[np.ndarray] = []
    wake_ids: list[str] = []
    other_audio: list[tuple[str, np.ndarray]] = []
    for clip in clips:
        pcm = _to_pcm(clip["pcm"])
        kind = str(clip.get("kind") or "speech")
        cid = str(clip.get("id") or len(speech_ids) + len(wake_ids))
        if kind == "wake":
            seq = word_sequence(pcm)
            if seq is not None:
                wake_seqs.append(seq)
                wake_ids.append(cid)
            vec = speaker_vector(pcm)
            if vec is not None:
                speech_vecs.append(vec)
                speech_ids.append(cid)
                speech_audio.append(pcm)
        else:
            vec = speaker_vector(pcm)
            if vec is not None:
                speech_vecs.append(vec)
                speech_ids.append(cid)
                speech_audio.append(pcm)
                speech_seconds += len(trim_voiced(pcm)) / RATE
                other_audio.append((cid, pcm))
    profile: dict = {
        "version": PROFILE_VERSION,
        "engine": ENGINE,
        "evidence": EVIDENCE,
        "speaker": _build_speaker(speech_vecs, speech_ids, speech_audio, len(other_audio), speech_seconds),
        "neural": None,
        "wake": _build_wake(wake_seqs, wake_ids, other_audio),
        "baseline": owner_baseline([pcm for _cid, pcm in other_audio]),
    }
    if voice_model is not None:
        try:
            profile["neural"] = _build_neural(speech_audio, voice_model, profile["speaker"]["reasons"])
        except Exception:  # noqa: BLE001 — a bad model file leaves the basic check, and the summary says basic
            profile["neural"] = None
    if profile["neural"]:
        profile["engine"], profile["evidence"] = NEURAL_ENGINE, NEURAL_EVIDENCE
    return profile


# --------------------------------------------------------------------------- the neural check
class VoiceModel:
    """The speaker model on this PC: its id and `embed(pcm) -> unit vector or None`. Loaded once, on first use."""

    def __init__(self, model_id: str, embed: Any):
        self.id = model_id
        self._embed = embed

    def embed(self, pcm: np.ndarray, seconds: float = SCORE_SECONDS) -> np.ndarray | None:
        import ear_scene

        clip = np.asarray(pcm, dtype=np.float32)[: int(seconds * RATE)]
        if len(clip) < MIN_VOICED_S * RATE:
            return None
        return ear_scene.clean_embedding([float(v) for v in np.asarray(self._embed(clip)).reshape(-1)])


_model: VoiceModel | None = None
_model_file = ""


def load_voice_model() -> VoiceModel | None:
    """The neural check's model, or None: no file, no runtime, or only the former slow file (which is too slow to
    answer inside a turn; the streaming ear may still tag with it). A file that arrives later is picked up."""
    global _model, _model_file
    try:
        import ear_scene

        found = ear_scene.speaker_model()
        if found is None or found[0] == ear_scene.SPEAKER_FORMER_ID:
            _model, _model_file = None, ""
            return None
        key = f"{found[1]}|{found[1].stat().st_mtime_ns}"
        if _model is None or _model_file != key:
            _model, _model_file = VoiceModel(found[0], ear_scene.onnx_embedder(found[1])), key
        return _model
    except Exception:  # noqa: BLE001 — no runtime or a bad file: the basic check answers
        _model, _model_file = None, ""
        return None


def _nearest(vec: np.ndarray, centroid: Any, exemplars: Any) -> float:
    """The higher of the cosine to the centre and the mean of the best three single recordings."""
    best = float(vec @ np.asarray(centroid, dtype=np.float64))
    if exemplars is not None and len(exemplars):
        rows = np.asarray(exemplars, dtype=np.float64) @ vec
        best = max(best, float(np.mean(np.sort(rows)[-BEST_EXEMPLARS:])))
    return best


def _unit_mean(rows: np.ndarray) -> np.ndarray:
    mean = rows.mean(axis=0)
    return mean / max(1e-9, float(np.linalg.norm(mean)))


def _spread_out(rows: np.ndarray, count: int) -> list[int]:
    """The recordings that differ most from one another, so soft, loud and far takes are all kept."""
    picked = [int(np.argmax(rows @ _unit_mean(rows)))]
    while len(picked) < min(count, len(rows)):
        nearest = (rows @ rows[picked].T).max(axis=1)
        nearest[picked] = np.inf
        picked.append(int(np.argmin(nearest)))
    return picked


def _build_neural(audio: list[np.ndarray], model: VoiceModel, reasons: list[str]) -> dict | None:
    rows = [model.embed(trim_voiced(pcm), EMBED_SECONDS) for pcm in audio]
    kept = [row for row in rows if row is not None]
    if len(kept) < 4:
        return None
    data = np.stack(kept)
    held_out = []
    for i in range(len(data)):
        rest = np.delete(data, i, axis=0)
        held_out.append(_nearest(data[i], _unit_mean(rest), rest))
    low = float(np.percentile(held_out, 5))
    return {
        "ready": not reasons,
        "model": model.id,
        "centroid": _unit_mean(data).tolist(),
        "exemplars": data[_spread_out(data, MAX_EXEMPLARS)].tolist(),
        "ownAt": round(min(OWN_AT_MAX, max(OWN_AT_MIN, low - OWN_AT_MARGIN)), 3),
        "otherBelow": NEURAL_OTHER_BELOW,
        "heldOutLow": round(low, 3),
        "heldOutMedian": round(float(np.median(held_out)), 3),
        "clips": len(data),
        "self": {},
        "learned": [],
    }


def set_self_voice(profile: dict | None, model: VoiceModel | None, voice: str, clips: list) -> bool:
    """Teach the profile how FRIDAY sounds with one of her voices, from a few of her own spoken clips. The voices used
    last are kept, so a changed voice, a mood or a made voice is known as hers after its first sentences."""
    neural = (profile or {}).get("neural")
    if not neural or model is None or neural.get("model") != model.id or not voice:
        return False
    rows = [model.embed(trim_voiced(_to_pcm(pcm)), EMBED_SECONDS) for pcm in clips[:MAX_SELF_CLIPS]]
    kept = [row.tolist() for row in rows if row is not None]
    if not kept:
        return False
    voices = {key: value for key, value in (neural.get("self") or {}).items() if key != voice}
    voices[voice] = kept
    neural["self"] = dict(list(voices.items())[-MAX_SELF_VOICES:])
    return True


def keep_self_voices(profile: dict, before: dict | None) -> None:
    """A profile built again still knows her voices."""
    old, new = (before or {}).get("neural") or {}, profile.get("neural")
    if new and old.get("model") == new["model"] and not new["self"]:
        new["self"] = dict(old.get("self") or {})


def score_neural(neural: dict, model: VoiceModel, voiced: np.ndarray) -> tuple[dict, np.ndarray | None]:
    """`(answer, embedding)` for one trimmed clip. The embedding stays in this process."""
    ms = int(len(voiced) / RATE * 1000)
    out: dict[str, Any] = {
        "enrolled": True,
        "engine": "neural",
        "similarity": None,
        "ownAt": neural["ownAt"],
        "otherBelow": NEURAL_OTHER_BELOW if ms >= SHORT_VOICED_MS else SHORT_OTHER_BELOW,
        "voicedMs": ms,
        "match": False,
        "verdict": "unsure",
        "reason": "too-little-speech",
    }
    vec = model.embed(voiced)
    if vec is None or vec.size != len(neural["centroid"]):
        return out, None
    similarity = _nearest(vec, neural["centroid"], [*neural["exemplars"], *(neural.get("learned") or [])])
    out["similarity"] = round(similarity, 4)
    hers = [row for rows in (neural.get("self") or {}).values() for row in rows]
    herself = max((float(vec @ np.asarray(row)) for row in hers), default=-1.0)
    if herself >= SELF_AT and herself >= similarity + SELF_MARGIN:
        out.update(verdict="herself", reason="friday-herself")
    elif similarity >= neural["ownAt"]:
        out.update(verdict="owner", match=True, reason="speaker-match")
    elif similarity < out["otherBelow"]:
        out.update(verdict="other", reason="speaker-mismatch")
    else:
        out.update(reason="speaker-unsure")
    return out, vec


def learn_from(neural: dict, answer: dict, vec: np.ndarray | None) -> bool:
    """Add one clearly-his turn to the profile (numbers only, no audio). Judged on his recordings alone, never on what
    was learned before, so the profile cannot drift step by step to another voice."""
    if vec is None or answer.get("verdict") != "owner" or answer.get("voicedMs", 0) < LEARN_VOICED_MS:
        return False
    if _nearest(vec, neural["centroid"], neural["exemplars"]) < neural["ownAt"] + LEARN_ABOVE:
        return False
    learned = neural.setdefault("learned", [])
    if any(float(vec @ np.asarray(row)) > 0.95 for row in learned):
        return False  # nothing new in it
    learned.append([float(v) for v in vec])
    del learned[:-MAX_LEARNED]
    return True


def owner_embedding(clips: list[dict], embed=None) -> list[float] | None:
    """The owner's WeSpeaker centroid (unit vector, speech clips only) for the streaming ear's speaker tag, or None.

    ``embed`` is ``kernel/ear_scene.py`` ``onnx_embedder`` over the speaker file of this PC by default. No model, no
    onnxruntime or too few usable clips give None (the speaker then stays unknown). It never approves anything.
    """
    try:
        import ear_scene

        if embed is None:
            path = ear_scene.speaker_model_path()
            if path is None:
                return None
            embed = ear_scene.onnx_embedder(path)
        vecs = []
        for clip in clips:
            pcm = trim_voiced(_to_pcm(clip["pcm"]))
            if str(clip.get("kind") or "speech") == "wake" or len(pcm) < RATE // 2:
                continue
            unit = ear_scene.clean_embedding(list(embed(pcm)))
            if unit is not None:
                vecs.append(unit)
        if len(vecs) < MIN_OWNER_EMBED_CLIPS:
            return None
        return ear_scene.clean_embedding(list(np.mean(vecs, axis=0))).tolist()  # type: ignore[union-attr]
    except Exception:  # noqa: BLE001 — a missing model or runtime means no owner embedding, never a failed enrolment
        return None


def owner_baseline(clips: list[np.ndarray]) -> dict | None:
    """How the owner usually sounds (median pitch, pitch spread, loudness), measured by the same function the
    app uses on every spoken utterance, so the tone reading is calibrated from the first sentence instead of after
    five. None when too few clips have a measurable voice."""
    try:
        import voice_runtime
    except Exception:  # noqa: BLE001 — the profile is still useful without a tone baseline
        return None
    rows = []
    for pcm in clips:
        measured = voice_runtime.voice_prosody(np.asarray(pcm, dtype=np.float32), RATE)
        if measured.get("ok") and float(measured.get("voicedShare", 0.0)) >= 0.2:
            rows.append(measured)
    if len(rows) < 4:
        return None
    return {
        "pitchHz": round(float(np.median([r["pitchHz"] for r in rows])), 1),
        "pitchSpreadSemitones": round(float(np.median([r["pitchSpreadSemitones"] for r in rows])), 2),
        "energyDbfs": round(float(np.median([r["energyDbfs"] for r in rows])), 1),
        "clips": len(rows),
    }


def _build_speaker(
    vecs: list[np.ndarray], ids: list[str], audio: list[np.ndarray], speech_clips: int, speech_seconds: float
) -> dict:
    reasons: list[str] = []
    if speech_clips < MIN_SPEECH_CLIPS:
        reasons.append(f"need at least {MIN_SPEECH_CLIPS} spoken sentences (have {speech_clips})")
    if speech_seconds < MIN_SPEECH_SECONDS:
        reasons.append(f"need at least {int(MIN_SPEECH_SECONDS)} s of speech (have {speech_seconds:.0f} s)")
    if len(vecs) < 4:
        return {"ready": False, "reasons": reasons or ["too few usable clips"], "clips": len(vecs)}
    data = np.stack(vecs)
    centroid = data.mean(axis=0)
    spread = data.std(axis=0)
    scale = np.maximum(spread, 0.5 * float(np.median(spread)) + 1e-6)
    loo: list[float] = []
    for i in range(len(data)):
        rest = np.delete(data, i, axis=0)
        loo.append(float(np.sqrt(np.mean(((data[i] - rest.mean(axis=0)) / scale) ** 2))))
    # A later utterance is often much shorter than a recorded sentence, and a short one varies more. The edge is
    # also set from short crops of the owner's own clips, each measured against the other clips.
    rng = np.random.default_rng(11)
    crops: list[float] = []
    for i, pcm in enumerate(audio):
        voiced = trim_voiced(pcm)
        rest = np.delete(data, i, axis=0).mean(axis=0)
        for fraction in (0.3, 0.5, 0.7):
            size = int(len(voiced) * fraction)
            if size < MIN_VOICED_S * RATE:
                continue
            start = int(rng.integers(0, len(voiced) - size + 1))
            vec = speaker_vector(voiced[start : start + size])
            if vec is not None:
                crops.append(float(np.sqrt(np.mean(((vec - rest) / scale) ** 2))))
    short = float(np.percentile(crops, 90)) if crops else 0.0
    edge = max(1.25 * max(loo), 1.5 * float(np.median(loo)), 1.15 * short, 0.8)
    return {
        "ready": not reasons,
        "reasons": reasons,
        "clips": len(vecs),
        "seconds": round(speech_seconds, 1),
        "centroid": [float(v) for v in centroid],
        "scale": [float(v) for v in scale],
        "edge": float(edge),
        "looMax": float(max(loo)),
        "looMedian": float(np.median(loo)),
        "shortClipP90": round(short, 4),
    }


def _build_wake(seqs: list[np.ndarray], ids: list[str], others: list[tuple[str, np.ndarray]]) -> dict:
    reasons: list[str] = []
    if len(seqs) < MIN_WAKE_TAKES:
        reasons.append(
            f"need at least {MIN_WAKE_TAKES} takes of the wake word (have {len(seqs)}); {GOOD_WAKE_TAKES} is better"
        )
        return {"ready": False, "reasons": reasons, "takes": len(seqs)}
    # Held-out positives: each take against the others.
    positives: list[float] = []
    for i in range(len(seqs)):
        rest = [s for j, s in enumerate(seqs) if j != i]
        dists = sorted(dtw(seqs[i], t) for t in rest)
        positives.append(float(np.mean(dists[: min(WAKE_BEST_K, len(dists))])))
    # Negatives: the owner's other sentences (many words, none of them the wake word), best window over each.
    negatives: list[float] = []
    for _cid, pcm in others:
        d = best_window_distance(pcm, seqs)
        if d is not None:
            negatives.append(d)
    if not negatives:
        reasons.append("no spoken sentences to test against; record the sentences too")
        return {"ready": False, "reasons": reasons, "takes": len(seqs)}
    pos_max = max(positives)
    neg_min = min(negatives)
    gap = neg_min - pos_max
    threshold = pos_max + 0.45 * gap if gap > 0 else pos_max
    frr = sum(1 for p in positives if p > threshold) / len(positives)
    false_accepts = sum(1 for n in negatives if n <= threshold)
    if gap <= 0:
        reasons.append(
            "your own sentences sound too close to the wake word; re-record the wake word more clearly and consistently"
        )
    if frr > TARGET_WAKE_LOO_FRR:
        reasons.append(f"held-out takes were refused {frr:.0%} of the time")
    if false_accepts:
        reasons.append(f"{false_accepts} of your other sentences matched the wake word")
    return {
        "ready": not reasons,
        "reasons": reasons,
        "takes": len(seqs),
        "threshold": float(threshold),
        "positiveMax": float(pos_max),
        "positiveMean": float(np.mean(positives)),
        "negativeMin": float(neg_min),
        "margin": float(gap),
        "heldOutRefusalRate": float(frr),
        "negativeClips": len(negatives),
        "falseAcceptsOnOwnSentences": int(false_accepts),
        "templates": [s.tolist() for s in seqs],
    }


# --------------------------------------------------------------------------- scoring
def public_summary(profile: dict | None) -> dict:
    """What the interface may show: numbers and reasons, never the templates or the centroid."""
    if not profile:
        return {"built": False, "engine": ENGINE, "evidence": EVIDENCE}
    speaker = dict(profile.get("speaker") or {})
    wake = dict(profile.get("wake") or {})
    for hidden in ("centroid", "scale"):
        speaker.pop(hidden, None)
    wake.pop("templates", None)
    neural = profile.get("neural")
    speaker["check"] = "neural" if neural else "basic"
    if neural:
        speaker.update({key: neural[key] for key in ("model", "ownAt", "heldOutLow", "heldOutMedian")})
        speaker["learned"] = len(neural.get("learned") or [])
        speaker["knowsHerself"] = sorted(neural.get("self") or {})
        low = neural["heldOutLow"]
        speaker["quality"] = "strong" if low >= 0.6 else "good" if low >= 0.45 else "weak"
    return {
        "built": True,
        "version": int(profile.get("version") or 1),
        "engine": NEURAL_ENGINE if neural else ENGINE,
        "evidence": NEURAL_EVIDENCE if neural else EVIDENCE,
        "speaker": speaker,
        "wake": wake,
        "baseline": profile.get("baseline"),
    }


def score_speaker(profile: dict | None, pcm, model: VoiceModel | None = None, learn: bool = False) -> dict:
    """Whose voice this is. The neural check when the profile and the model on this PC agree, else the basic one."""
    neural = (profile or {}).get("neural")
    if neural and neural.get("ready") and model is not None and model.id == neural.get("model"):
        answer, vec = score_neural(neural, model, trim_voiced(_to_pcm(pcm)))
        if learn and learn_from(neural, answer, vec):
            answer["learned"] = len(neural["learned"])
        return answer
    speaker = (profile or {}).get("speaker") or {}
    if not speaker.get("ready"):
        return {"enrolled": False, "similarity": None, "match": False, "verdict": "unsure", "reason": "no-voiceprint"}
    voiced = trim_voiced(_to_pcm(pcm))
    vec = speaker_vector(voiced)
    basic = {
        "enrolled": True,
        "engine": "basic",
        "ownAt": SPEAKER_MATCH_AT,
        "otherBelow": SPEAKER_MATCH_AT - BASIC_UNSURE_BELOW_BAR,
        "voicedMs": int(len(voiced) / RATE * 1000),
    }
    if vec is None:
        return {**basic, "similarity": None, "match": False, "verdict": "unsure", "reason": "too-little-speech"}
    centroid = np.asarray(speaker["centroid"], dtype=np.float64)
    scale = np.asarray(speaker["scale"], dtype=np.float64)
    distance = float(np.sqrt(np.mean(((vec - centroid) / scale) ** 2)))
    edge = float(speaker["edge"])
    similarity = max(0.0, min(1.0, 1.0 - (1.0 - SPEAKER_MATCH_AT) * distance / edge))
    match = distance <= edge
    other = similarity < basic["otherBelow"]
    return {
        **basic,
        "similarity": round(similarity, 4),
        "distance": round(distance, 4),
        "edge": round(edge, 4),
        "match": match,
        "verdict": "owner" if match else "other" if other else "unsure",
        "reason": "speaker-match" if match else "speaker-mismatch" if other else "speaker-unsure",
    }


def score_wake(profile: dict | None, pcm) -> dict:
    wake = (profile or {}).get("wake") or {}
    if not wake.get("ready"):
        return {"ready": False, "matched": False, "reason": "no-personal-wake"}
    templates = [np.asarray(t, dtype=np.float64) for t in wake["templates"]]
    x = _to_pcm(pcm)
    if len(trim_voiced(x)) > 4.0 * RATE:
        return {"ready": True, "matched": False, "reason": "clip-too-long"}
    distance = best_window_distance(x, templates)
    if distance is None:
        return {"ready": True, "matched": False, "reason": "too-short"}
    matched = distance <= float(wake["threshold"])
    return {
        "ready": True,
        "matched": matched,
        "distance": round(distance, 4),
        "threshold": round(float(wake["threshold"]), 4),
        "reason": "personal-wake-match" if matched else "personal-wake-no-match",
    }


def score_clip(profile: dict | None, pcm, model: VoiceModel | None = None, learn: bool = False) -> dict:
    speaker = score_speaker(profile, pcm, model, learn)
    neural = speaker.get("engine") == "neural"
    return {
        "engine": NEURAL_ENGINE if neural else ENGINE,
        "evidence": NEURAL_EVIDENCE if neural else EVIDENCE,
        "speaker": speaker,
        "wake": score_wake(profile, pcm),
    }


# --------------------------------------------------------------------------- own-voice clone gate
# A clone is the owner's own voice used as a speaking style, made on this PC from the owner's own enrolment recordings.
# This section is only the gate and the record: it checks the consent, names the one place the result may live, and
# deletes it on request. It opens no network, reads no audio and never synthesises. The voiceprint above stays a
# convenience signal: `approvesActions` is False in every plan, and nothing here changes that.
CLONE_SCOPE = "own-voice-tts"
CLONE_FILE = "clone.json"
CLONE_FOLDER = "voice-tuned"
_CLONE_LABEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$")
_CLONE_ID = re.compile(r"^vc-[a-z0-9-]{1,40}-[0-9a-f]{8}$")
# Keys that mean "somebody else's voice" or "send it away"; any of them on a request is a refusal.
_CLONE_FOREIGN = ("thirdParty", "otherSpeaker", "celebrity", "url", "download", "upload", "cloud", "remote", "provider")


class CloneRefused(ValueError):
    """The clone request is not allowed. ``reason``: consent-required, third-party, upload, label or path."""

    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


def _same_name(a: Any, b: Any) -> bool:
    return isinstance(a, str) and isinstance(b, str) and a.strip().casefold() == b.strip().casefold() != ""


def _inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
    except (ValueError, OSError):
        return False
    return True


def clone_plan(root: str | Path, request: Mapping[str, Any]) -> dict[str, Any]:
    """Validate an own-voice clone request and return the plan, or raise ``CloneRefused``.

    Needs: a consent record that names the owner for this scope; a speaker that is that owner; reference recordings that
    sit in the owner's enrolment folder under ``root``; a short label; no key that points at another voice or at a
    cloud. The output folder is always ``<root>/models/voice-tuned/<id>``.
    """
    base = Path(root)
    consent = request.get("consent")
    if not isinstance(consent, Mapping) or consent.get("scope") != CLONE_SCOPE or not consent.get("givenAt"):
        raise CloneRefused("consent-required", "the owner has not agreed to an own-voice clone")
    owner = consent.get("ownerName")
    if not isinstance(owner, str) or not owner.strip() or consent.get("speaker") != "owner":
        raise CloneRefused("consent-required", "the consent record does not name the owner")
    if consent.get("thirdPartyVoice") is not False:
        raise CloneRefused("third-party", "the consent record does not state that no other person's voice is used")
    for key in _CLONE_FOREIGN:
        if request.get(key):
            code = "upload" if key in ("upload", "cloud", "remote", "provider") else "third-party"
            raise CloneRefused(code, f"a request carrying {key!r} is refused: a clone is the owner's own voice")
    speaker = request.get("speaker")
    if not (speaker == "owner" or _same_name(speaker, owner)):
        raise CloneRefused("third-party", "only the owner's own voice may be cloned")
    reference = request.get("reference")
    files = reference.get("files") if isinstance(reference, Mapping) else None
    if not isinstance(files, list) or not files or not all(isinstance(f, str) and f for f in files):
        raise CloneRefused("third-party", "a clone needs the owner's own enrolment recordings as its reference")
    if (
        isinstance(reference, Mapping)
        and reference.get("speaker") not in (None, "owner")
        and not _same_name(reference.get("speaker"), owner)
    ):
        raise CloneRefused("third-party", "the reference recordings are not the owner's")
    enrolment = base / "preferences" / "voice-enrollment"
    for name in files:
        if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", name) or not _inside(Path(name), enrolment):
            raise CloneRefused("third-party", "reference recordings must be the owner's files in the enrolment folder")
    label = request.get("label")
    if not isinstance(label, str) or not _CLONE_LABEL.match(label.strip()):
        raise CloneRefused("label", "a clone needs a short label (letters, digits, space, dot, dash)")
    label = label.strip()
    slug = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:40] or "voice"
    digest = hashlib.sha256(
        json.dumps([label, sorted(files), consent.get("givenAt")], ensure_ascii=True).encode("utf-8")
    ).hexdigest()[:8]
    clone_id = f"vc-{slug}-{digest}"
    output = base / "models" / CLONE_FOLDER / clone_id
    if not _inside(output, base / "models" / CLONE_FOLDER):
        raise CloneRefused("path", "the output must stay under models/voice-tuned")
    return {
        "id": clone_id,
        "label": label,
        "owner": owner.strip(),
        "output": str(output),
        "reference": sorted(files),
        "watermark": f"own-voice:{label}",
        "network": False,
        "approvesActions": False,
        "consent": {"scope": CLONE_SCOPE, "givenAt": consent["givenAt"], "notice": consent.get("notice")},
    }


def write_clone_record(plan: Mapping[str, Any]) -> Path:
    """Write ``clone.json`` (label, watermark, consent time; no audio) into the plan's output folder."""
    out = Path(str(plan["output"]))
    if not _CLONE_ID.match(out.name) or out.parent.name != CLONE_FOLDER:
        raise CloneRefused("path", "the output must be models/voice-tuned/<clone id>")
    out.mkdir(parents=True, exist_ok=True)
    record = {k: plan[k] for k in ("id", "label", "owner", "watermark", "consent", "approvesActions")}
    record["kind"] = "own-voice-clone"
    record["createdAt"] = time.time()
    target = out / CLONE_FILE
    target.write_text(json.dumps(record, indent=2), encoding="utf-8")
    return target


def delete_clone(root: str | Path, clone_id: str) -> bool:
    """Delete one clone folder on request. Only a folder named like a clone id that holds a clone record is removed."""
    folder = Path(root) / "models" / CLONE_FOLDER / str(clone_id)
    if not _CLONE_ID.match(str(clone_id)) or not (folder / CLONE_FILE).is_file():
        return False
    shutil.rmtree(folder)
    return True
