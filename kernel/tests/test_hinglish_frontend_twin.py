"""The Roman Hinglish front end against the rows the TypeScript twin reads (core/fixtures/voice-eval).

Lexicon first: ``config/hinglish-lexicon.json`` decides the words (kal, delhi, main, to/toh, hai/hain, ka/ki/ke) before
Lekhani is asked, so Lekhani is replaced here by a network that answers with the word as it came. Numbers: Indian
grouping, the Hindi fraction words, paise, and the point above 10**9 where digits are read one by one.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "kernel"))

import hinglish_lexicon  # noqa: E402
import lekhani_translit  # noqa: E402
import tts_frontend  # noqa: E402
import voice_text_frontend as front  # noqa: E402

VECTORS = json.loads((ROOT / "core/fixtures/voice-eval/hinglish-frontend-vectors.json").read_text(encoding="utf-8"))


class Silent:
    """A Lekhani that knows nothing: every Roman word it is handed comes back unchanged."""

    def word(self, raw: str) -> str:
        return raw


@pytest.fixture(autouse=True)
def silent_network(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: Silent())


def test_the_lexicon_version_is_one_field_read_by_both_sides():
    data = json.loads((ROOT / "config/hinglish-lexicon.json").read_text(encoding="utf-8"))
    ts = (ROOT / "src/lib/friday/voice-engine/hinglish-lexicon.ts").read_text(encoding="utf-8")
    assert hinglish_lexicon.LEXICON_VERSION == data["version"]
    assert "lexiconJson.version" in ts


def test_the_hundred_words_are_distinct_and_lexicon_first():
    words = VECTORS["words"]
    assert len({w for w, _ in words}) == 100
    for roman, devanagari in words:
        assert hinglish_lexicon._SURE[roman] == devanagari  # noqa: SLF001
        assert front.prepare(f"{roman} hai").text.startswith(devanagari)


def test_the_four_words_the_voice_spells_apart_from_the_lexicon_are_pinned():
    for roman, (lexicon, voice) in VECTORS["divergences"].items():
        assert hinglish_lexicon._SURE[roman] == lexicon  # noqa: SLF001
        assert tts_frontend.curated_devanagari(roman) == voice


def test_words_both_languages_use_follow_the_lexicon_beside_a_hindi_word():
    for roman, devanagari in VECTORS["mixed"]:
        assert front.prepare(roman).text == devanagari


@pytest.mark.parametrize(
    ("said", "read"),
    [
        ("kal delhi jaana hai", "कल दिल्ली जाना है"),
        ("mujhe to pata nahi", "मुझे तो पता नहीं"),
        ("main toh ja raha hoon", "मैं तो जा रहा हूँ"),
        ("yeh ghar ka darwaza hai", "यह घर का दरवाज़ा है"),
        ("sava do baje", "सवा दो बजे"),
        ("saadhe teen baje", "साढ़े तीन बजे"),
        ("paune char baje", "पौने चार बजे"),
        ("dedh ghanta", "डेढ़ घंटा"),
        ("dhai ghante baad", "ढाई घंटे बाद"),
    ],
)
def test_spoken_fractions_places_and_function_words(said, read):
    assert front.prepare(said).text == read


def test_english_stays_latin():
    assert front.prepare("I live in Delhi").text == "I live in Delhi"
    assert front.prepare("to be or not to be").text == "to be or not to be"
    assert front.prepare("open the main menu").text == "open the main menu"


@pytest.mark.parametrize(
    ("said", "read"),
    [
        ("mujhe 10,01,420 rupaye chahiye", "मुझे दस लाख एक हज़ार चार सौ बीस रुपये चाहिए"),
        ("mujhe 4,04,00,000 rupaye chahiye", "मुझे चार करोड़ चार लाख रुपये चाहिए"),
        ("mujhe 50 paise chahiye", "मुझे पचास पैसे चाहिए"),
    ],
)
def test_indian_grouping_and_paise_in_a_hindi_sentence(said, read):
    assert front.prepare(said).text == read


def test_money_with_paise():
    assert tts_frontend.expand_numbers("₹1,25,000.50", "hi") == " एक लाख पच्चीस हज़ार रुपये पचास पैसे "


def test_number_rows_match_the_typescript_twin():
    for row in VECTORS["numbers"]:
        assert tts_frontend.say_number(row["n"], "hi") == row["hi"], row
        assert tts_frontend.say_number(row["n"], "en") == row["en"], row


def test_above_a_billion_the_digits_are_read_one_by_one():
    assert tts_frontend.say_number(10**9, "en") == "one zero zero zero zero zero zero zero zero zero"
    assert tts_frontend.say_number(10**9, "hi").split()[:2] == ["एक", "शून्य"]
    assert tts_frontend.say_number(10**9 - 1, "en").startswith("ninety nine crore")


_REPLY = (
    "mujhe lagta hai ki kal delhi jaana theek rahega. aapka meeting saadhe teen baje hai, aur 4,04,00,000 rupaye ka "
    "budget bhi dekhna hai. to phir main toh ghar ka kaam kar lunga, paune char baje tak. dhai ghante ke baad "
    "phone karo."
)


def test_streaming_clauses_equal_the_one_shot_plan_for_any_fragmenting():
    whole = [(c.text, c.lang, c.pause_ms) for c in tts_frontend.prepare(_REPLY)]
    assert whole, "the reply must give clauses"
    rng = random.Random(1307)  # noqa: S311 - a seeded test shuffle
    for _ in range(300):
        cuts = sorted(rng.sample(range(1, len(_REPLY)), rng.randint(1, 12)))
        pieces = [_REPLY[a:b] for a, b in zip([0, *cuts], [*cuts, len(_REPLY)], strict=True)]
        got = [(c.text, c.lang, c.pause_ms) for c in tts_frontend.clauses(iter(pieces))]
        assert got == whole, cuts


def test_no_clause_keeps_a_roman_hindi_word_the_lexicon_knows():
    for clause in tts_frontend.prepare(_REPLY):
        latin = {w.lower() for w in tts_frontend._LATIN_WORD.findall(clause.text)}  # noqa: SLF001
        assert not latin & {"kal", "delhi", "saadhe", "paune", "dhai", "rupaye", "ghar", "kaam"}, clause.text


def test_the_chain_is_the_live_voice_then_supertonic_then_kokoro_then_sapi_with_one_light_hindi_slot():
    import tts_chain

    assert tts_chain.CHAIN == ("friday-live-voice", "supertonic-3", "kokoro", "windows-sapi")
    # The light Hindi voice already fills the small-voice slot: no second one (Piper or Parler) sits in the kernel.
    assert not list((ROOT / "kernel").glob("tts_piper*.py"))
    assert not list((ROOT / "kernel").glob("tts_parler*.py"))
    assert (ROOT / "kernel" / "tts_hindi_light.py").is_file()


# ---- the shared pronunciation map ----------------------------------------------------------------------------------


def test_pronunciation_map_matches_the_shared_vectors_the_renderer_uses():
    import json
    from pathlib import Path

    import voice_text_frontend as vtf

    path = Path(__file__).resolve().parents[2] / "core" / "fixtures" / "voice-eval" / "pronunciation-vectors.json"
    for row in json.loads(path.read_text(encoding="utf-8"))["cases"]:
        assert vtf.apply_pronunciations(row["text"], row["owner"]) == row["expected"], row["text"]


def test_pronunciation_map_runs_before_lekhani_and_an_owner_spelling_stays():
    import voice_text_frontend as vtf

    class _Same:
        def word(self, raw):
            return raw

    original = vtf.lekhani_translit.get
    vtf.lekhani_translit.get = lambda: _Same()
    try:
        result = vtf.prepare("Delhi mein UPI chalta hai", "hi", {"Delhi": "डेल्ही"})
    finally:
        vtf.lekhani_translit.get = original
    assert "डेल्ही" in result.text and "U P I" in result.text


def test_pronunciation_owner_entries_are_bounded_like_the_renderer():
    import voice_text_frontend as vtf

    assert vtf.sanitize_pronunciations({"a": "b", "same": "same", "": "x", "x" * 41: "y", "ok": " "}) == {"a": "b"}
    many = {f"w{i}": f"v{i}" for i in range(130)}
    assert len(vtf.sanitize_pronunciations(many)) == 100
    assert vtf.sanitize_pronunciations(["not", "a", "map"]) == {}
