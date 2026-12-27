"""The owner's own Whisper folder as FRIDAY's ear: it reads every turn in place of the own ears, a folder that cannot be
opened hands the turn to the ears of the plan with the reason, and it is not opened again for every word he says.
Small stand-ins for the models: nothing here opens a real one."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import own_whisper  # noqa: E402
import stt  # noqa: E402


@pytest.fixture
def world(monkeypatch, tmp_path):
    folder = tmp_path / "mera-ear"
    folder.mkdir()
    for name in own_whisper.NEEDED:
        (folder / name).write_bytes(b"x" * 1024)
    opened: list[str] = []
    broken: set[str] = set()

    def get_model(name, path=None, auto=False, compute_type=None):
        opened.append(str(path or name))
        if str(path) in broken:
            raise RuntimeError("not a Whisper model")
        monkeypatch.setattr(stt, "_model_name", str(path or name))
        return object()

    def consume(model, payload, kwargs, on_partial):
        return {
            "text": "kaam ho gaya", "language": "hi", "languageProbability": 0.99, "avgLogprob": -0.1,
            "noSpeechProb": 0.01, "noSpeechNote": "", "policyCode": "", "vadMs": 1000, "durationMs": 1000,
        }  # fmt: skip

    clip = np.full(16000, 0.01, dtype=np.float32)
    monkeypatch.setattr(own_whisper, "_failed", {})
    monkeypatch.setattr(stt, "get_model", get_model)
    monkeypatch.setattr(stt, "_consume_whisper", consume)
    monkeypatch.setattr(stt, "prepare_audio", lambda *a, **k: ("x.wav", clip, "", {}))
    monkeypatch.setattr(stt, "load_audio_array", lambda *a, **k: clip)
    monkeypatch.setattr(stt, "_record_hearing", lambda *a, **k: None)
    monkeypatch.setattr(stt.voice_runtime, "score_turn", lambda *a, **k: {})
    monkeypatch.setattr(stt, "warm_model", lambda model: 5)

    def turn(pref="auto", **extras):
        return stt.transcribe_file("x.wav", "base", "", "", None, pref, extras=extras)

    return folder, opened, broken, turn


@pytest.mark.parametrize("pref", ["auto", "hi-IN", "en"])
def test_it_reads_the_turn_in_every_language_before_any_own_ear(world, monkeypatch, pref):
    folder, opened, _broken, turn = world
    monkeypatch.setattr(stt.hindi_ear, "transcribe", lambda samples: pytest.fail("the Hindi ear must not read"))
    result = turn(pref, own_ear=str(folder))
    assert result["text"] == "kaam ho gaya"
    assert result["ownEar"] == {"heard": True, "note": ""}
    # The reply names it by its folder, never by its whole path.
    assert result["model"] == "mera-ear"
    assert set(opened) == {str(folder)}


def test_a_folder_that_cannot_be_opened_never_costs_him_his_words(world):
    folder, opened, broken, turn = world
    broken.add(str(folder))
    first = turn(own_ear=str(folder))
    assert first["ok"] is True
    assert first["ownEar"]["heard"] is False
    assert "not a Whisper model" in first["ownEar"]["note"]
    turn(own_ear=str(folder))
    assert opened.count(str(folder)) == 1  # not tried again for each turn
    broken.clear()
    assert turn(own_ear=str(folder), own_ear_test=True)["ownEar"]["heard"] is True  # his test asks again


def test_a_folder_without_its_tokenizer_is_not_opened_so_nothing_is_downloaded(world):
    folder, opened, _broken, turn = world
    (folder / "tokenizer.json").unlink()
    result = turn(own_ear=str(folder))
    assert result["ownEar"] == {"heard": False, "note": "the folder has no tokenizer.json"}
    assert str(folder) not in opened


def test_without_a_pick_nothing_changes(world):
    _folder, _opened, _broken, turn = world
    assert "ownEar" not in turn()


def test_the_warm_up_opens_the_ear_that_will_hear_him(world):
    folder, opened, broken, _turn = world
    assert stt.handle_request({"op": "warm-ears", "own_ear": str(folder)})["warmed"] == ["mera-ear"]
    assert opened == [str(folder)]
    broken.add(str(folder))
    own_whisper._failed.clear()
    assert stt.handle_request({"op": "warm-ears", "own_ear": str(folder)})["ownEar"]["heard"] is False


def test_its_memory_is_judged_by_its_file(tmp_path, monkeypatch):
    monkeypatch.setattr(own_whisper, "size_mb", lambda folder: 1500.0)
    assert stt.load_estimate_mb(str(tmp_path / "mera-ear")) == pytest.approx(1800.0)
    assert stt.load_estimate_mb("small") < 1800.0
