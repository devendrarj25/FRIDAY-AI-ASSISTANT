"""The owner's voiceprint and personal wake template (kernel/voice_enroll.py).

The "voices" here are synthetic: a harmonic source through vowel-like resonances, with a different pitch and
resonance scale per speaker. They test the arithmetic (calibration, matching, refusing thin data, speed). They do
not show how well the engine tells real people apart; the engine says so itself (`evidence`).
"""

import json
import sys
import time
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_enroll as ve

RATE = 16000
VOWELS = [(730, 1090), (270, 2290), (300, 870), (530, 1840), (660, 1720), (440, 1020)]


def _resonate(x: np.ndarray, centre: float, width: float = 90.0) -> np.ndarray:
    r = np.exp(-np.pi * width / RATE)
    theta = 2 * np.pi * centre / RATE
    a1, a2 = -2 * r * np.cos(theta), r * r
    y = np.zeros_like(x)
    for n in range(2, len(x)):
        y[n] = x[n] - a1 * y[n - 1] - a2 * y[n - 2]
    return y


def segment(f0: float, formants: tuple[float, float], seconds: float, rng, shift: float) -> np.ndarray:
    n = int(seconds * RATE)
    t = np.arange(n) / RATE
    f = f0 * (1 + 0.03 * rng.standard_normal())
    src = np.zeros_like(t)
    for h in range(1, 25):
        src += np.sin(2 * np.pi * f * h * t) / h
    out = _resonate(src, formants[0] * shift) + 0.8 * _resonate(src, formants[1] * shift)
    env = np.minimum(1, np.minimum(t, seconds - t) / 0.03)
    return out * env / (np.max(np.abs(out)) + 1e-9)


def utterance(speaker: dict, ids: list[int], rng) -> np.ndarray:
    pieces = []
    for i in ids:
        length = 0.13 * (1 + 0.1 * rng.standard_normal())
        pieces.append(segment(speaker["f0"], VOWELS[i], max(0.08, length), rng, speaker["shift"]))
        pieces.append(np.zeros(int(0.02 * RATE)))
    x = np.concatenate(pieces) * 0.3
    x = np.concatenate([np.zeros(int(0.15 * RATE)), x, np.zeros(int(0.15 * RATE))])
    return (x + 0.002 * rng.standard_normal(len(x))).astype(np.float32)


OWNER = {"f0": 120.0, "shift": 1.0}
OTHER = {"f0": 215.0, "shift": 1.18}
WAKE = [0, 3, 1]  # the "word": three vowel-like parts


def sentence(speaker, rng):
    ids = [int(v) for v in rng.integers(0, 6, size=9)]
    while any(ids[i : i + 3] == WAKE for i in range(len(ids) - 2)):
        ids = [int(v) for v in rng.integers(0, 6, size=9)]
    return utterance(speaker, ids, rng)


def owner_clips(rng, wakes=8, sentences=9):
    clips = [{"id": f"w{i}", "kind": "wake", "pcm": utterance(OWNER, WAKE, rng)} for i in range(wakes)]
    clips += [
        {"id": f"s{i}", "kind": "speech", "pcm": np.concatenate([sentence(OWNER, rng), sentence(OWNER, rng)])}
        for i in range(sentences)
    ]
    return clips


def test_builds_a_ready_profile_and_recognises_the_owner():
    rng = np.random.default_rng(1)
    profile = ve.build_profile(owner_clips(rng))
    assert profile["engine"] == ve.ENGINE and "owner" in profile["evidence"]
    assert profile["speaker"]["ready"] is True, profile["speaker"]
    own = ve.score_speaker(profile, sentence(OWNER, rng))
    assert own["match"] is True and own["similarity"] >= 0.75 and own["verdict"] == "owner"
    other = ve.score_speaker(profile, sentence(OTHER, rng))
    assert other["match"] is False and other["similarity"] < 0.75 and other["verdict"] == "other"
    assert own["similarity"] > other["similarity"]


def test_personal_wake_matches_the_owner_and_refuses_other_speech():
    rng = np.random.default_rng(2)
    profile = ve.build_profile(owner_clips(rng))
    assert profile["wake"]["ready"] is True, profile["wake"]
    assert profile["wake"]["heldOutRefusalRate"] <= ve.TARGET_WAKE_LOO_FRR
    assert profile["wake"]["falseAcceptsOnOwnSentences"] == 0
    hit = ve.score_wake(profile, utterance(OWNER, WAKE, rng))
    assert hit["matched"] is True, hit
    miss = ve.score_wake(profile, sentence(OWNER, rng))
    assert miss["matched"] is False, miss
    assert hit["distance"] < miss["distance"]


def test_thin_data_is_refused_with_reasons_and_never_raises():
    rng = np.random.default_rng(3)
    thin = ve.build_profile(owner_clips(rng, wakes=2, sentences=2))
    assert thin["speaker"]["ready"] is False and thin["speaker"]["reasons"]
    assert thin["wake"]["ready"] is False and "at least" in thin["wake"]["reasons"][0]
    assert ve.score_speaker(thin, sentence(OWNER, rng))["reason"] == "no-voiceprint"
    assert ve.score_wake(thin, sentence(OWNER, rng))["reason"] == "no-personal-wake"
    empty = ve.build_profile([])
    assert empty["speaker"]["ready"] is False
    silence = ve.build_profile([{"id": "q", "kind": "speech", "pcm": np.zeros(RATE * 2, dtype=np.float32)}])
    assert silence["speaker"]["ready"] is False


def test_a_wake_word_that_sounds_like_the_sentences_is_not_marked_ready():
    rng = np.random.default_rng(4)
    clips = owner_clips(rng, wakes=8, sentences=0)
    # sentences that contain the very same sounds as the wake word
    clips += [
        {
            "id": f"s{i}",
            "kind": "speech",
            "pcm": np.concatenate([utterance(OWNER, WAKE, rng), utterance(OWNER, WAKE, rng)]),
        }
        for i in range(7)
    ]
    wake = ve.build_profile(clips)["wake"]
    assert wake["ready"] is False and wake["reasons"]


def test_summary_hides_the_templates_and_the_centroid():
    rng = np.random.default_rng(5)
    summary = ve.public_summary(ve.build_profile(owner_clips(rng)))
    text = str(summary)
    assert summary["built"] is True
    assert "templates" not in text and "centroid" not in text and "scale" not in summary["speaker"]
    assert ve.public_summary(None) == {"built": False, "engine": ve.ENGINE, "evidence": ve.EVIDENCE}


def test_scoring_speed_is_fit_for_every_utterance():
    rng = np.random.default_rng(6)
    profile = ve.build_profile(owner_clips(rng))
    clip = utterance(OWNER, WAKE, rng)
    long_clip = sentence(OWNER, rng)
    started = time.perf_counter()
    for _ in range(3):
        ve.score_clip(profile, clip)
        ve.score_clip(profile, long_clip)
    per = (time.perf_counter() - started) / 6
    print(f"score_clip: {per * 1000:.0f} ms per clip")
    assert per < 1.5, f"{per:.2f}s per clip is too slow to run on every utterance"


def _write_wav(path, pcm):
    import wave

    data = (np.clip(pcm, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(data.tobytes())


def test_the_wake_worker_builds_loads_scores_and_clears_the_profile(tmp_path):
    import wake_word

    rng = np.random.default_rng(7)
    samples = []
    for clip in owner_clips(rng):
        path = tmp_path / f"{clip['id']}.wav"
        _write_wav(path, clip["pcm"])
        samples.append({"id": clip["id"], "kind": clip["kind"], "path": str(path)})
    built = wake_word.handle_request({"op": "enroll_build", "samples": samples, "consent": True})
    assert built["ok"] and built["summary"]["speaker"]["ready"] and built["summary"]["wake"]["ready"]
    assert "templates" not in str(built["summary"])
    probe = tmp_path / "probe.wav"
    _write_wav(probe, utterance(OWNER, WAKE, rng))
    scored = wake_word.handle_request({"op": "enroll_score", "audio": str(probe)})
    assert scored["ok"] and scored["wake"]["matched"] is True and scored["speaker"]["enrolled"] is True
    # a restarted worker has nothing until the desktop loads the profile again
    wake_word.handle_request({"op": "enroll_clear"})
    assert wake_word.handle_request({"op": "enroll_score", "audio": str(probe)})["speaker"]["enrolled"] is False
    loaded = wake_word.handle_request({"op": "enroll_load", "profile": built["profile"]})
    assert loaded["summary"]["built"] is True
    assert wake_word.handle_request({"op": "enroll_score", "audio": str(probe)})["wake"]["matched"] is True
    assert wake_word.handle_request({"op": "enroll_score", "audio": str(tmp_path / "missing.wav")})["ok"] is False
    wake_word.handle_request({"op": "enroll_clear"})


def test_the_owner_baseline_is_measured_by_the_apps_own_prosody_function():
    rng = np.random.default_rng(8)
    profile = ve.build_profile(owner_clips(rng))
    base = profile["baseline"]
    assert base and base["clips"] >= 4
    # an owner at 120 Hz is read near 120 Hz, not at a pitch the app would never see
    assert 90 <= base["pitchHz"] <= 170
    assert base["energyDbfs"] < 0 and base["pitchSpreadSemitones"] >= 0
    assert ve.public_summary(profile)["baseline"] == base
    # too few measurable clips: no baseline, and the profile still builds
    assert ve.build_profile(owner_clips(rng, wakes=6, sentences=2))["baseline"] is None


def test_the_wake_worker_builds_no_voiceprint_without_the_owners_consent(tmp_path):
    import wake_word

    rng = np.random.default_rng(11)
    samples = []
    for clip in owner_clips(rng):
        path = tmp_path / f"{clip['id']}.wav"
        _write_wav(path, clip["pcm"])
        samples.append({"id": clip["id"], "kind": clip["kind"], "path": str(path)})
    wake_word.handle_request({"op": "enroll_clear"})
    for consent in (None, False, "yes", 1):
        req = {"op": "enroll_build", "samples": samples}
        if consent is not None:
            req["consent"] = consent
        refused = wake_word.handle_request(req)
        assert refused["ok"] is False and refused["reason"] == "consent-required"
        assert "profile" not in refused
    # nothing was kept in the worker either
    assert wake_word.handle_request({"op": "enroll_summary"})["summary"]["built"] is False


def test_the_owner_embedding_is_the_unit_mean_of_speech_clips_and_absent_without_a_model():
    rng = np.random.default_rng(21)
    clips = owner_clips(rng)
    seen = []

    def embed(pcm):
        seen.append(len(pcm))
        out = np.zeros(256)
        out[3] = 2.0
        out[7] = 0.5
        return out

    vec = ve.owner_embedding(clips, embed=embed)
    assert vec is not None and len(vec) == 256
    assert abs(float(np.linalg.norm(vec)) - 1.0) < 1e-9
    # wake takes are not used: only the speech clips were embedded
    assert len(seen) == sum(1 for c in clips if c["kind"] != "wake")
    # too few speech clips, or an embedder that fails, leave the speaker unknown
    assert ve.owner_embedding(clips[:2], embed=embed) is None

    def broken(_pcm):
        raise RuntimeError("no runtime")

    assert ve.owner_embedding(clips, embed=broken) is None


# ---- the neural check (a stand-in model: the first numbers of the embedding say who speaks) -------------------------

HIM, GUEST, HERSELF = 0, 1, 2


def person(who: int, wobble: float = 0.0, extra: int = 10) -> np.ndarray:
    out = np.zeros(192)
    out[who] = 1.0
    out[extra] = wobble
    return out / np.linalg.norm(out)


class StandIn(ve.VoiceModel):
    """Reads who speaks from the loudness of the clip: 0.1 him, 0.2 a guest, 0.3 FRIDAY."""

    def __init__(self, model_id="wespeaker-ecapa512-lm"):
        self.mix = 1.0
        super().__init__(model_id, self._who)

    def _who(self, pcm):
        level = float(np.abs(pcm).max())
        who = HIM if level < 0.15 else GUEST if level < 0.25 else HERSELF
        return self.mix * person(who) + (1 - self.mix) * person(20)


def tone(level: float, seconds: float = 2.0) -> np.ndarray:
    return (level * np.sin(2 * np.pi * 180 * np.arange(int(seconds * RATE)) / RATE)).astype(np.float32)


def neural_profile(model, rng):
    profile = ve.build_profile(owner_clips(rng))
    kinds = [person(HIM, w, extra) for extra, w in enumerate((0.0, 0.2, 0.3, 0.1, 0.25, 0.15), start=10)]
    replies = iter(kinds)
    build = ve.VoiceModel(model.id, lambda _pcm: next(replies))
    profile["neural"] = ve._build_neural([tone(0.1)] * len(kinds), build, [])
    return profile


def test_the_neural_check_knows_him_a_stranger_and_an_unsure_voice():
    model = StandIn()
    profile = neural_profile(model, np.random.default_rng(31))
    neural = profile["neural"]
    assert neural["ready"] and len(neural["centroid"]) == 192
    assert ve.OWN_AT_MIN <= neural["ownAt"] <= ve.OWN_AT_MAX
    him = ve.score_speaker(profile, tone(0.1), model)
    assert him["verdict"] == "owner" and him["match"] is True and him["engine"] == "neural"
    guest = ve.score_speaker(profile, tone(0.2), model)
    assert guest["verdict"] == "other" and guest["match"] is False
    model.mix = 0.27  # half him, half anything: not enough to be him, too much to be a clear stranger
    unsure = ve.score_speaker(profile, tone(0.1), model)
    assert guest["otherBelow"] <= unsure["similarity"] < neural["ownAt"]
    assert unsure["verdict"] == "unsure" and unsure["match"] is False
    # a short clip: a stranger is named only when he is clearly one
    assert ve.score_speaker(profile, tone(0.1, 0.8), model)["otherBelow"] == ve.SHORT_OTHER_BELOW
    assert ve.score_speaker(profile, tone(0.1, 0.1), model)["reason"] == "too-little-speech"
    text = json.dumps(ve.public_summary(profile))
    assert "centroid" not in text and "exemplars" not in text and '"check": "neural"' in text


def test_her_own_voice_is_never_taken_for_him_even_when_it_sounds_like_his():
    model = StandIn()
    profile = neural_profile(model, np.random.default_rng(32))
    # FRIDAY speaks with a voice that is half his (a clone of his own voice would be closer still)
    echo = ve.VoiceModel(model.id, lambda _pcm: person(HIM) + person(HERSELF))
    assert ve.score_speaker(profile, tone(0.3), echo)["verdict"] == "owner"
    assert ve.set_self_voice(profile, echo, "friday", [tone(0.3)] * 5) is True
    heard = ve.score_speaker(profile, tone(0.3), echo)
    assert heard["verdict"] == "herself" and heard["match"] is False
    assert ve.score_speaker(profile, tone(0.1), model)["verdict"] == "owner"  # he is still himself
    # every voice she speaks with is kept, the oldest go, and a profile built again still knows them
    for i in range(8):
        ve.set_self_voice(profile, echo, f"voice-{i}", [tone(0.3)])
    assert len(profile["neural"]["self"]) == ve.MAX_SELF_VOICES
    fresh = neural_profile(model, np.random.default_rng(33))
    ve.keep_self_voices(fresh, profile)
    assert fresh["neural"]["self"] == profile["neural"]["self"]
    assert ve.set_self_voice(None, echo, "friday", [tone(0.3)]) is False


def test_it_learns_only_from_turns_that_are_clearly_his():
    model = StandIn()
    profile = neural_profile(model, np.random.default_rng(34))
    assert "learned" not in ve.score_speaker(profile, tone(0.1), model)  # off unless the owner asked
    assert ve.score_speaker(profile, tone(0.2), model, learn=True).get("learned") is None
    assert ve.score_speaker(profile, tone(0.1, 1.0), model, learn=True).get("learned") is None  # too short
    assert ve.score_speaker(profile, tone(0.1), model, learn=True)["learned"] == 1
    assert ve.score_speaker(profile, tone(0.1), model, learn=True).get("learned") is None  # nothing new in it
    for i in range(30):
        ve.learn_from(profile["neural"], {"verdict": "owner", "voicedMs": 3000}, person(HIM, 0.6, 40 + i))
    assert len(profile["neural"]["learned"]) == ve.MAX_LEARNED
    # what was learned never decides what may be learned: a voice near only to a learned turn is refused
    drift = person(HIM) * 0.2 + person(41)
    drift = drift / np.linalg.norm(drift)
    assert ve.learn_from(profile["neural"], {"verdict": "owner", "voicedMs": 3000}, drift) is False


def test_the_basic_check_answers_when_the_model_is_missing_or_another_one():
    rng = np.random.default_rng(35)
    model = StandIn()
    profile = neural_profile(model, rng)
    for other in (None, StandIn("wespeaker-ecapa")):
        answer = ve.score_speaker(profile, sentence(OWNER, rng), other)
        assert answer["engine"] == "basic" and answer["verdict"] in ("owner", "unsure")
        assert ve.score_speaker(profile, sentence(OTHER, rng), other)["verdict"] == "other"
    # a profile of an older FRIDAY (no neural part at all) is still read
    old = {**profile, "version": 1}
    old.pop("neural")
    assert ve.score_speaker(old, sentence(OWNER, rng), model)["engine"] == "basic"
    assert ve.public_summary(old)["speaker"]["check"] == "basic" and ve.public_summary(old)["version"] == 1


def test_the_worker_teaches_her_voice_and_hands_the_profile_out_only_when_it_grew(tmp_path, monkeypatch):
    import wake_word

    model = StandIn()
    monkeypatch.setattr(ve, "load_voice_model", lambda: model)
    profile = neural_profile(model, np.random.default_rng(36))
    wake_word.handle_request({"op": "enroll_load", "profile": profile})
    his, hers = tmp_path / "his.wav", tmp_path / "hers.wav"
    _write_wav(his, tone(0.1))
    _write_wav(hers, tone(0.3))
    plain = wake_word.handle_request({"op": "enroll_score", "audio": str(his)})
    assert plain["speaker"]["verdict"] == "owner" and "profile" not in plain
    assert "approv" not in json.dumps(plain).lower()
    taught = wake_word.handle_request({"op": "enroll_self", "voice": "friday", "audio": [str(hers)] * 3})
    assert taught["ok"] and taught["summary"]["speaker"]["knowsHerself"] == ["friday"]
    assert wake_word.handle_request({"op": "enroll_score", "audio": str(hers)})["speaker"]["verdict"] == "herself"
    learned = wake_word.handle_request({"op": "enroll_score", "audio": str(his), "learn": True})
    assert learned["speaker"]["learned"] == 1 and learned["profile"]["neural"]["learned"]
    assert wake_word.handle_request({"op": "enroll_self", "voice": "", "audio": [str(hers)]})["ok"] is False
    wake_word.handle_request({"op": "enroll_clear"})


# ---- own-voice clone gate ----------------------------------------------------------------------------------------


def _clone_world(tmp_path):
    root = tmp_path / "friday"
    samples = root / "preferences" / "voice-enrollment" / "samples"
    samples.mkdir(parents=True)
    (samples / "wake-1-1.wav").write_bytes(b"RIFF")
    consent = {"speaker": "owner", "ownerName": "Asha Rao", "scope": ve.CLONE_SCOPE, "thirdPartyVoice": False,
               "notice": 1, "givenAt": 1700000000000}  # fmt: skip
    request = {"consent": consent, "speaker": "owner", "label": "My voice",
               "reference": {"speaker": "owner", "files": [str(samples / "wake-1-1.wav")]}}  # fmt: skip
    return root, request


def test_clone_plan_accepts_the_owners_own_voice_and_keeps_every_promise(tmp_path):
    root, request = _clone_world(tmp_path)
    plan = ve.clone_plan(root, request)
    out = Path(plan["output"])
    assert out.parent == root / "models" / "voice-tuned" and out.name.startswith("vc-my-voice-")
    assert plan["network"] is False and plan["approvesActions"] is False
    assert plan["watermark"] == "own-voice:My voice" and plan["owner"] == "Asha Rao"
    record = json.loads(ve.write_clone_record(plan).read_text(encoding="utf-8"))
    assert record["watermark"] == "own-voice:My voice" and record["approvesActions"] is False
    assert "reference" not in record  # no audio path is kept in the record
    assert ve.delete_clone(root, plan["id"]) is True
    assert not out.exists() and ve.delete_clone(root, plan["id"]) is False


def test_clone_plan_is_refused_without_a_consent_that_names_the_owner(tmp_path):
    root, request = _clone_world(tmp_path)
    for broken in (None, {}, {**request["consent"], "scope": "wake"}, {**request["consent"], "ownerName": " "},
                   {**request["consent"], "speaker": "guest"}, {**request["consent"], "givenAt": 0}):  # fmt: skip
        with pytest.raises(ve.CloneRefused) as info:
            ve.clone_plan(root, {**request, "consent": broken})
        assert info.value.reason == "consent-required"
    with pytest.raises(ve.CloneRefused) as info:
        ve.clone_plan(root, {**request, "consent": {**request["consent"], "thirdPartyVoice": True}})
    assert info.value.reason == "third-party"


def test_clone_plan_refuses_any_other_persons_voice_or_reference(tmp_path):
    root, request = _clone_world(tmp_path)
    outside = tmp_path / "downloads" / "someone.wav"
    cases = [
        {"speaker": "Some Other Person"},
        {"celebrity": "a famous voice"},
        {"thirdParty": True},
        {"reference": {"speaker": "owner", "files": [str(outside)]}},
        {"reference": {"speaker": "owner", "files": ["https://example.invalid/voice.wav"]}},
        {"reference": {"speaker": "Someone Else", "files": request["reference"]["files"]}},
        {"reference": {"speaker": "owner", "files": []}},
        {"reference": {"speaker": "owner", "files": [str(root / "preferences" / "voice-enrollment" / ".." / "x.wav")]}},
    ]  # fmt: skip
    for patch in cases:
        with pytest.raises(ve.CloneRefused) as info:
            ve.clone_plan(root, {**request, **patch})
        assert info.value.reason == "third-party", patch


def test_clone_plan_refuses_an_upload_and_a_bad_label(tmp_path):
    root, request = _clone_world(tmp_path)
    for key in ("upload", "cloud", "provider"):
        with pytest.raises(ve.CloneRefused) as info:
            ve.clone_plan(root, {**request, key: True if key != "provider" else "somewhere"})
        assert info.value.reason == "upload"
    for label in ("", "../escape", "x" * 41, None, 7):
        with pytest.raises(ve.CloneRefused) as info:
            ve.clone_plan(root, {**request, "label": label})
        assert info.value.reason == "label"


def test_clone_gate_opens_no_network_and_delete_only_removes_a_clone_folder(tmp_path, monkeypatch):
    import socket

    def blocked(*_a, **_k):
        raise AssertionError("the clone gate must not open a network connection")

    monkeypatch.setattr(socket, "socket", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    root, request = _clone_world(tmp_path)
    plan = ve.clone_plan(root, request)
    ve.write_clone_record(plan)
    keep = root / "models" / "voice-tuned" / "vt-1"
    keep.mkdir(parents=True)
    assert ve.delete_clone(root, "vt-1") is False and keep.exists()
    assert ve.delete_clone(root, "../preferences") is False
    assert ve.delete_clone(root, plan["id"]) is True


def test_a_speaker_match_never_approves_an_action_in_the_clone_plan_or_the_score(tmp_path):
    root, request = _clone_world(tmp_path)
    assert ve.clone_plan(root, request)["approvesActions"] is False
    score = ve.score_clip(None, np.zeros(RATE))
    keys = [*score, *score["speaker"], *score["wake"]]
    assert not any("approv" in key.lower() for key in keys)
