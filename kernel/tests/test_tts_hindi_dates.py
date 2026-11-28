"""FRIDAY Voice frontend: Hindi dates, title abbreviations and Indian digit grouping through ``prepare()``.

What the frontend does is pinned with plain tests: numeric dates, title abbreviations, rupee amounts and paise.
No model file and no network.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import tts_frontend as fe  # noqa: E402

ASCII_OR_DEVANAGARI_DIGIT = re.compile(r"[0-9०-९]")
TITLE_WORDS = {
    "dr": ("doctor", "डॉक्टर"),
    "mr": ("mister", "मिस्टर"),
    "mrs": ("missus", "मिसेज़"),
    "prof": ("professor", "प्रोफ़ेसर"),
}
SPOKEN_TITLE = r"(?:doctor|mister|missus|professor|डॉक्टर|मिस्टर|मिसेज़|प्रोफ़ेसर)"


def say(text: str, hint: str = "hi") -> list[fe.Clause]:
    return fe.prepare(text, hint)


def joined(text: str, hint: str = "hi") -> str:
    return " ".join(c.text for c in say(text, hint))


# ---- dates ------------------------------------------------------------------------------------------------------


def test_a_hindi_date_is_read_day_month_year_in_hindi_words() -> None:
    got = say("15 अगस्त 2026 को मीटिंग है।")
    assert [c.lang for c in got] == ["hi"]
    assert got[0].text == "पंद्रह अगस्त दो हज़ार छब्बीस को मीटिंग है."
    assert not ASCII_OR_DEVANAGARI_DIGIT.search(got[0].text)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("15 अगस्त 2026", "पंद्रह अगस्त दो हज़ार छब्बीस."),
        ("15 अगस्त, 2026", "पंद्रह अगस्त, दो हज़ार छब्बीस."),
        ("१५ अगस्त २०२६ को।", "पंद्रह अगस्त दो हज़ार छब्बीस को."),  # Devanagari digits read the same way
        ("आज 15 अगस्त 2026 है।", "आज पंद्रह अगस्त दो हज़ार छब्बीस है."),
    ],
)
def test_the_date_forms_people_write_in_hindi(text: str, expected: str) -> None:
    assert joined(text) == expected


def test_an_english_month_date_is_read_in_english_when_the_reply_is_english() -> None:
    got = say("15 August 2026 is the date.", "en")
    assert [c.lang for c in got] == ["en"]
    assert got[0].text == "fifteen August two thousand twenty six is the date."


def test_many_dates_in_a_row_all_become_words_and_no_date_is_lost_at_a_clause_cut() -> None:
    text = "15 अगस्त 2026 " * 40
    got = say(text)
    assert len(got) > 1  # a long reply is cut into clauses
    said = " ".join(c.text for c in got)
    assert not ASCII_OR_DEVANAGARI_DIGIT.search(said), said
    # A cut inside an unpunctuated run may fall between the day and the month (it adds a comma there); no word is lost.
    assert len(re.findall(r"पंद्रह,? अगस्त", said)) == 40
    assert said.count("दो हज़ार छब्बीस") == 40


def test_a_numeric_slash_date_is_read_as_a_date() -> None:
    assert joined("15/08/2026 को आना।") == "पंद्रह अगस्त दो हज़ार छब्बीस को आना."


def test_an_iso_date_is_read_as_a_date() -> None:
    assert joined("2026-08-15 को आना।") == "पंद्रह अगस्त दो हज़ार छब्बीस को आना."


def test_a_dotted_numeric_date_and_an_english_numeric_date() -> None:
    assert joined("15.08.2026 को") == "पंद्रह अगस्त दो हज़ार छब्बीस को."
    assert joined("Due 2026-08-15.", "en") == "Due fifteen August two thousand twenty six."


def test_a_numeric_date_that_does_not_exist_or_a_version_number_is_not_turned_into_a_date() -> None:
    said = joined("13/13/2026 और 31/02/2026 को।")
    assert "अगस्त" not in said and "फ़रवरी" not in said
    assert not ASCII_OR_DEVANAGARI_DIGIT.search(said)
    assert "जनवरी" not in joined("1.2.5.8 आया।")


# ---- title abbreviations ----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "Dr. Sharma ने कहा।",
        "Dr. Sharma will see you now.",
        "Mr. Gupta is here.",
        "Prof. Rao और Mrs. Rao आए।",
        "आज Dr. Sharma से मिलना है, फिर Mr. Gupta से।",
        "Dr. Sharma ने कहा कि कल 15 अगस्त 2026 को मीटिंग है और ₹1,25,000 जमा करने हैं।",
    ],
)
def test_a_title_full_stop_never_ends_a_clause(text: str) -> None:
    got = say(text, "en" if text.isascii() else "hi")
    assert got
    for clause in got:
        # Neither the title as written nor the word it is read as may end a clause: the name comes with it.
        assert not re.search(rf"(?:\b(?:Dr|Mr|Mrs|Prof)\.|{SPOKEN_TITLE})[.,]?$", clause.text), clause.text
    said = " ".join(c.text for c in got)
    for title in re.findall(r"\b(?:Dr|Mr|Mrs|Prof)\.", text):
        key = title.rstrip(".").lower()
        assert title in said or any(word in said for word in TITLE_WORDS[key]), said  # the title is read, never dropped


def test_a_lone_title_and_a_lone_currency_sign_do_not_crash() -> None:
    assert [c.text for c in say("Dr.", "en")] == ["doctor."]
    assert say(" ₹ ") == []
    assert say("") == []


def test_dr_and_mr_are_expanded_to_words() -> None:
    doctor = joined("Dr. Sharma ने कहा।")
    assert "Dr." not in doctor
    assert "डॉक्टर" in doctor or "doctor" in doctor.lower()
    mister = joined("Mr. Gupta is here.", "en")
    assert "Mr." not in mister
    assert "मिस्टर" in mister or "mister" in mister.lower()


def test_dr_in_roman_hinglish_is_not_transliterated_as_a_hindi_word() -> None:
    said = joined("Dr. Sharma ko ₹1,25,000 dena hai.")
    assert "द्र." not in said


def test_shri_is_read_as_the_hindi_title() -> None:
    got = say("Shri Sharma aaye.")
    said = " ".join(c.text for c in got)
    assert "Shri" not in said
    assert [c.lang for c in got] == ["hi"]


def test_devanagari_shri_with_a_full_stop_stays_in_one_clause() -> None:
    assert len(say("श्री. शर्मा")) == 1


def test_devanagari_titles_without_a_stop_stay_in_one_clause_and_in_hindi() -> None:
    got = say("श्री राम और श्रीमती सीता")
    assert [c.text for c in got] == ["श्री राम और श्रीमती सीता."]
    assert [c.lang for c in got] == ["hi"]


# ---- Indian digit grouping and rupees -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "hint", "expected"),
    [
        ("₹1,25,000 जमा हुए।", "hi", "एक लाख पच्चीस हज़ार रुपये जमा हुए."),
        ("आपके खाते में ₹1,25,000 हैं।", "hi", "आपके खाते में एक लाख पच्चीस हज़ार रुपये हैं."),
        ("₹10,00,000", "hi", "दस लाख रुपये."),
        ("₹12,34,56,789 का बिल आया।", "hi", "बारह करोड़ चौंतीस लाख छप्पन हज़ार सात सौ नवासी रुपये का बिल आया."),
        ("Rs 1,25,000", "hi", "एक लाख पच्चीस हज़ार रुपये."),
        ("Rs. 1,25,000 है", "hi", "एक लाख पच्चीस हज़ार रुपये है."),
        ("1,25,000 लोग आए।", "hi", "एक लाख पच्चीस हज़ार लोग आए."),
        ("Rs 1,25,000 deposited.", "en", "one lakh twenty five thousand rupees deposited."),
        ("₹1,25,000 deposited.", "en", "one lakh twenty five thousand rupees deposited."),
    ],
)
def test_indian_grouping_is_read_as_lakh_and_crore(text: str, hint: str, expected: str) -> None:
    assert joined(text, hint) == expected


def test_a_trailing_comma_after_an_amount_stays_punctuation_not_part_of_the_number() -> None:
    assert joined("₹1,25,000,") == "एक लाख पच्चीस हज़ार रुपये,"


def test_amounts_together_with_dates_titles_and_symbols_are_all_spoken() -> None:
    # An apostrophe in a name, an ampersand and a percent sign beside the amount.
    said = joined("Dr. D'Souza को ₹1,25,000 & 5% देना है।")
    assert "D'Souza" in said
    assert "एक लाख पच्चीस हज़ार रुपये" in said
    assert "पाँच प्रतिशत" in said
    assert not ASCII_OR_DEVANAGARI_DIGIT.search(said)


def test_a_rupee_sign_followed_by_a_space_is_still_an_amount_of_rupees() -> None:
    assert joined("₹ 1,25,000") == "एक लाख पच्चीस हज़ार रुपये."


def test_an_amount_with_paise_is_read_as_rupees_and_paise() -> None:
    said = joined("₹1,25,000.50 मिले।")
    assert "दशमलव" not in said
    assert "पैसे" in said


def test_paise_are_read_for_one_and_two_decimals_and_a_zero_amount_has_no_paise() -> None:
    assert joined("₹50.5 मिले।") == "पचास रुपये पचास पैसे मिले."
    assert joined("₹50.05 मिले।") == "पचास रुपये पाँच पैसे मिले."
    assert joined("₹0.50 मिले।") == "पचास पैसे मिले."
    assert joined("₹10.00 मिले।") == "दस रुपये मिले."
    assert joined("Rs 1,25,000.50 received.", "en") == "one lakh twenty five thousand rupees and fifty paise received."


def test_a_decimal_that_is_not_money_keeps_the_decimal_reading() -> None:
    assert "दशमलव" in joined("₹1.234 मिले।")
    assert "दशमलव" in joined("3.5 किलो")


def test_title_words_are_hindi_in_a_hindi_clause_english_in_an_english_one_and_a_hindi_title_loses_its_dot() -> None:
    assert joined("Dr. Sharma ने कहा।") == "डॉक्टर Sharma ने कहा."
    assert joined("Mr. Gupta is here.", "en") == "mister Gupta is here."
    assert joined("डॉ. मेहता आए।") == "डॉक्टर मेहता आए."
    assert joined("श्री. शर्मा") == "श्री शर्मा."


def test_roman_hinglish_dr_is_read_as_doctor_and_the_name_follows() -> None:
    said = joined("Dr. Sharma ko ₹1,25,000 dena hai.")
    assert said == "डॉक्टर शर्मा को एक लाख पच्चीस हज़ार रुपये देना है."


def test_a_title_in_a_streamed_reply_gives_the_clauses_of_prepare() -> None:
    text = "आज Dr. Sharma से मिलना है, फिर श्री. शर्मा से 15/08/2026 को ₹ 1,25,000.50 देने हैं।"
    pieces = [text[i : i + 3] for i in range(0, len(text), 3)]
    assert [(c.text, c.lang) for c in fe.clauses(pieces, "hi")] == [(c.text, c.lang) for c in say(text)]
