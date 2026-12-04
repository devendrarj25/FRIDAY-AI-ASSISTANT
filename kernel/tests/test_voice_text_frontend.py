"""The Roman Hinglish front-end: language per word, Hindi words to Devanagari, English left alone, numbers read out.

The Lekhani network is replaced by a small dictionary that answers like it; the language rules and the number rules
run for real. Without the data files the front-end passes text through and says ``missing-data``.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import lekhani_translit  # noqa: E402
import voice_text_frontend as front  # noqa: E402

DICTIONARY = {
    "mujhe": "मुझे",
    "kal": "काल",  # Lekhani's own known miss: the curated table must win
    "ke": "के",
    "liye": "लिए",
    "kharidna": "खरीदना",
    "hai": "है",
    "aaj": "आज",
    "baje": "बजे",
    "kitne": "कितने",
    "paise": "पैसे",
    "lagenge": "लगेंगे",
    "rupaye": "रुपये",
    "nahi": "नहीं",
    "hoga": "होगा",
}


class FakeLekhani:
    def word(self, raw: str) -> str:
        return DICTIONARY.get(raw.lower(), raw)


@pytest.fixture
def with_data(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: FakeLekhani())


@pytest.fixture
def no_data(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: None)


def _kinds(text: str) -> list[tuple[str, str]]:
    return [(text[a:b], kind) for a, b, kind in front.identify(text)]


def test_every_word_gets_one_of_three_languages():
    got = dict(_kinds("mujhe kal meeting ke liye laptop kharidna hai नमस्ते"))
    assert got["नमस्ते"] == "devanagari"
    assert got["mujhe"] == got["kharidna"] == got["liye"] == "roman-hindi"
    assert got["meeting"] == got["laptop"] == "english"
    assert set(got.values()) <= set(front.KINDS)


def test_short_words_both_languages_use_follow_the_sentence():
    assert dict(_kinds("aaj meeting hai"))["hai"] == "roman-hindi"
    assert dict(_kinds("is that the file to open"))["to"] == "english"


def test_spans_group_runs_of_one_language():
    spans = front.split_spans("mujhe kal meeting ke liye laptop kharidna hai")
    assert [(s.text.strip(), s.kind) for s in spans] == [
        ("mujhe kal", "roman-hindi"),
        ("meeting", "english"),
        ("ke liye", "roman-hindi"),
        ("laptop", "english"),
        ("kharidna hai", "roman-hindi"),
    ]


def test_roman_hinglish_hindi_words_become_devanagari_and_english_words_stay(with_data):
    got = front.prepare("mujhe kal meeting ke liye laptop kharidna hai")
    assert got.text == "मुझे कल meeting के लिए laptop खरीदना है"  # kal comes from the curated table, not Lekhani
    assert got.frontend == "ready" and got.converted == 6 and got.language == "hi"


def test_english_only_text_is_untouched_and_read_in_english(with_data):
    got = front.prepare("Please open the file at 3:30 pm")
    assert got.text == "Please open the file at three thirty pm"
    assert got.language == "en" and got.converted == 0


def test_devanagari_text_is_untouched_and_numbers_are_read_in_hindi(with_data):
    got = front.prepare("मुझे कल 15/08/2026 को ₹1,250 चाहिए")
    assert got.text == "मुझे कल पंद्रह अगस्त दो हज़ार छब्बीस को एक हज़ार दो सौ पचास रुपये चाहिए"
    assert got.language == "hi" and got.converted == 0


def test_mixed_sentence_numbers_follow_the_sentence_language(with_data):
    got = front.prepare("aaj 3 baje meeting hai")
    assert got.text == "आज तीन बजे meeting है" and got.language == "hi"
    english = front.prepare("Call me at 3 after the meeting aaj")
    assert english.language == "en" and "three" in english.text


def test_money_and_percent_in_roman_hinglish(with_data):
    got = front.prepare("kitne paise lagenge 250 rupaye aur 5% GST")
    assert got.text.startswith("कितने पैसे लगेंगे दो सौ पचास रुपये")
    assert "पाँच" in got.text or "पांच" in got.text
    assert "%" not in got.text


def test_without_the_data_files_text_passes_through_and_says_so(no_data):
    got = front.prepare("mujhe kal meeting ke liye laptop kharidna hai")
    assert got.text == "mujhe kal meeting ke liye laptop kharidna hai"
    assert got.frontend == "missing-data" and got.converted == 0
    # the number rules need no data file
    assert front.prepare("aaj 3 baje").text == "aaj तीन baje"


def test_status_reports_the_data_state(monkeypatch, tmp_path):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    lekhani_translit._loaded.update(dir="", obj=None, failed="")
    assert front.status()["frontend"] == "missing-data"
    assert front.status()["lekhani"]["state"] == "missing-data"


def test_a_fault_in_the_reader_never_stops_a_reply(monkeypatch):
    class Broken:
        def word(self, raw: str) -> str:
            raise RuntimeError("boom")

    monkeypatch.setattr(lekhani_translit, "get", lambda: Broken())
    got = front.prepare("mujhe kharidna hai")
    assert got.text == "mujhe kharidna hai" and got.frontend == "missing-data"


def test_empty_and_punctuation_only_text(with_data):
    assert front.prepare("").text == ""
    assert front.prepare("...").text == "..."
    assert front.prepare("   ").text == ""


def test_as_dict_is_json_ready(with_data):
    import json

    assert json.loads(json.dumps(front.prepare("aaj meeting hai").as_dict()))["frontend"] == "ready"
