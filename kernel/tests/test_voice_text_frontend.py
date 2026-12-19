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


def test_without_the_data_files_the_checked_table_still_spells_and_says_so(no_data):
    got = front.prepare("mujhe kal meeting ke liye laptop kharidna hai")
    # the hand-checked table needs no data file: the words it knows come out in Devanagari
    for word in ("मुझे", "कल", "के", "लिए", "है"):
        assert word in got.text
    for word in ("mujhe", "kal", " ke ", "liye", " hai"):
        assert word not in f" {got.text} "
    # English stays as written, and a Roman word the table does not know waits for Lekhani instead of a guess
    assert "meeting" in got.text and "laptop" in got.text and "kharidna" in got.text
    assert got.text == "मुझे कल meeting के लिए laptop kharidna है"
    assert got.frontend == "missing-data" and got.converted == 5
    # the number rules need no data file either
    assert front.prepare("aaj 3 baje").text == "आज तीन बजे"


def test_without_the_data_files_an_unknown_roman_word_is_never_guessed(no_data):
    got = front.prepare("kharidna")
    assert got.text == "kharidna" and got.converted == 0 and got.frontend == "missing-data"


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


# ---- the owner's lexicon, colloquial spellings, English context, links and emoji ---------------------------------


class WrongLekhani:
    """Lekhani's known misses: ``kam`` as काम (work), and the colloquial spellings it never saw."""

    def word(self, raw: str) -> str:
        return {"kam": "काम", "ja": "जा", "hu": "हु", "isko": "इस्को"}.get(raw.lower(), raw)


@pytest.fixture
def wrong_data(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: WrongLekhani())


def test_the_owners_lexicon_decides_the_words_lekhani_misses(wrong_data):
    # config/hinglish-lexicon.json says kam is कम; Lekhani's own answer is काम (work)
    assert front.prepare("volume kam karo").text == "volume कम करो"
    assert front.prepare("awaaz kam karo").text.endswith("कम करो")
    assert front.prepare("dikhao").text == "दिखाओ"


def test_every_sure_lexicon_word_has_a_curated_spelling():
    import hinglish_lexicon
    import tts_frontend

    missing = {k for k in hinglish_lexicon._SURE if k.isascii() and tts_frontend.curated_devanagari(k) is None}  # noqa: SLF001
    assert missing == set(tts_frontend._LEXICON_SKIP)  # noqa: SLF001
    assert tts_frontend.curated_devanagari("kam") == "कम"


def test_main_before_or_after_an_english_word_stays_english(wrong_data):
    assert front.prepare("mujhe main menu dikhao").text == "मुझे main menu दिखाओ"
    assert front.prepare("I will open the main menu").text == "I will open the main menu"
    assert front.prepare("go to the main page karo").text.startswith("go to the main page")
    # a Hindi "main" is still मैं
    assert front.prepare("main kal ghar ja raha hu").text.startswith("मैं कल घर जा रहा हूँ")


def test_colloquial_spellings_are_read_as_hindi(wrong_data):
    got = front.prepare("mai ghar ja raha hu")
    assert got.text == "मैं घर जा रहा हूँ" and got.language == "hi"
    assert front.prepare("do ghante baad").text == "दो घंटे बाद"
    assert front.prepare("phone pe baat karo").text == "phone पे बात करो"  # phone is an English word: it stays
    assert front.prepare("KARO ISKO BAND").text.startswith("करो इसको")
    assert front.prepare("ek do teen char").text == "एक दो तीन चार"


def test_an_english_noun_does_not_flip_a_hinglish_sentence_to_english(wrong_data):
    got = front.prepare("setting me jakar wifi on karo")
    assert got.language == "hi"
    assert got.text == "setting में जाकर wifi on करो"
    assert front.prepare("teen movies dekho").text.startswith("teen movies")  # no Hindi neighbour of teen: English


def test_links_handles_and_addresses_are_never_read_as_numbers(wrong_data):
    got = front.prepare("https://github.com/devendrarj25 pe jao")
    assert got.text.startswith("https://github.com/devendrarj25 ")
    assert "twenty" not in got.text and "बीस" not in got.text
    assert front.prepare("mail karo abc123@example.com ko").text.count("abc123@example.com") == 1
    assert front.prepare("@devendrarj25 ko batao").text.startswith("@devendrarj25 ")
    # digits outside a link are still read out
    assert "तीन" in front.prepare("3 baje https://example.com/a1 kholo").text


def test_emoji_are_dropped_before_the_voice_reads(wrong_data):
    got = front.prepare("wifi on karo 😀👍")
    assert got.text == "wifi on करो"
    assert front.prepare("✅ done ho gaya").text.startswith("done")


def test_a_title_and_a_percent_inside_a_hindi_sentence_are_read_in_hindi(wrong_data):
    got = front.prepare("Dr. Sharma ne 50% kaha")
    assert got.language == "hi"
    assert got.text == "डॉक्टर Sharma ने पचास प्रतिशत कहा"
    assert front.prepare("Dr. Sharma is here at 5").text == "doctor Sharma is here at five"
