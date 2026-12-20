"""The text Supertonic reads after both front ends: the renderer's Speech Prep, then the kernel's ``supertonic_text``.

The renderer hands over either a Devanagari line (a sentence it judged Hindi) or the Roman line as written (a mixed
one). The kernel must not convert a line twice, must keep English words English, and must still say Hindi words
in Devanagari. Lekhani is replaced by a network that answers with the word as it came, so only the hand-checked
spelling table and the shared lexicon decide, as on a PC without the Lekhani data.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "kernel"))

import lekhani_translit  # noqa: E402
import tts_chain  # noqa: E402


class Silent:
    def word(self, raw: str) -> str:
        return raw


@pytest.fixture(autouse=True)
def silent_network(monkeypatch):
    monkeypatch.setattr(lekhani_translit, "get", lambda: Silent())
    monkeypatch.delenv(tts_chain.FRONTEND_SWITCH, raising=False)


# What Speech Prep (hindiVoice on) hands the kernel for each line, and what Supertonic must read.
LINES = [
    ("मैं ठीक हूँ, आप बताओ.", "मैं ठीक हूँ, आप बताओ."),
    ("Main theek hoon, aap batao", "मैं ठीक हूँ, आप बताओ"),
    ("Kal meeting three baje hai, please remind me.", "कल meeting three बजे है, please remind me."),
    ("Kal office me milte hain, call me.", "कल office में मिलते हैं, call me."),
    ("Mujhe Delhi jaana hai, want to go.", "मुझे दिल्ली जाना है, want to go."),
    ("Your file is ready.", "Your file is ready."),
]


@pytest.mark.parametrize(("handed", "read"), LINES)
def test_supertonic_reads_hindi_in_devanagari_and_keeps_english(handed, read):
    assert tts_chain.supertonic_text(handed) == read


@pytest.mark.parametrize(("handed", "_read"), LINES)
def test_a_line_is_never_converted_twice(handed, _read):
    once = tts_chain.supertonic_text(handed)
    assert tts_chain.supertonic_text(once) == once


def test_shared_words_stay_hindi_inside_hindi_phrases():
    assert tts_chain.supertonic_text("Main ghar me hoon") == "मैं घर में हूँ"
    assert tts_chain.supertonic_text("aap kya kar rahe ho, mujhe batao to") == "आप क्या कर रहे हो, मुझे बताओ तो"


def test_me_between_two_nouns_or_after_a_noun_verb_stays_hindi():
    # "me" is English only as an English verb's object; "in the phone", "in the email", "in the call" read "में".
    assert tts_chain.supertonic_text("phone me battery kam hai") == "phone में battery कम है"
    assert tts_chain.supertonic_text("email me attachment bhej do") == "email में attachment भेज दो"
    assert tts_chain.supertonic_text("call me baat karte hain") == "call में बात करते हैं"
    # The same words as verbs, with an English object or at the end of the line, stay English.
    assert tts_chain.supertonic_text("Kal milte hain, email me the file") == "कल मिलते हैं, email me the file"
    assert tts_chain.supertonic_text("Kal milte hain, call me back") == "कल मिलते हैं, call me back"


def test_the_switch_still_turns_the_front_end_off(monkeypatch):
    monkeypatch.setenv(tts_chain.FRONTEND_SWITCH, "0")
    assert tts_chain.supertonic_text("Main theek hoon") == "Main theek hoon"
