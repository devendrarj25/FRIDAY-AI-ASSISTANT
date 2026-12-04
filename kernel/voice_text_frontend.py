"""The Roman Hinglish text front-end of the voices that cannot read Latin letters as Hindi (Kokoro, the fallback).

A Hindi voice reads Latin letters as English, so ``mujhe kal meeting ke liye laptop kharidna hai`` has to reach it as
``मुझे कल meeting के लिए laptop खरीदना है``. This module does that in three steps and reports what it did:

1. Language identification, token by token: a Devanagari word, a Roman Hindi word or an English word (own word lists
   and script rules in ``tts_frontend``; no model, no torch). Neighbours settle the short words that are both
   (``hai``, ``to``, ``me``) once a sentence is Roman Hinglish.
2. The Roman Hindi words are written in Devanagari from the pinned Lekhani data (``lekhani_translit``). English words
   and words already in Devanagari are never touched. Without the data files the front-end passes the text
   through and says ``frontend: missing-data``: it never invents a spelling.
3. Numbers, dates, currency, percent, units and clock times are read out in words, in Hindi when the sentence is
   Hindi (Devanagari and Roman Hindi words are at least as many as English ones), else in English. These rules need
   no data file.

``prepare`` never raises and never touches the network.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

import lekhani_translit
import tts_frontend

KINDS = ("devanagari", "roman-hindi", "english")
STATE_READY = "ready"
STATE_MISSING = "missing-data"

_WORD = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?|[ऀ-ॿ]+")
# Hindi verb endings and shapes no English word has; they catch words the lists do not know (``lagenge``, ``karungi``).
_HINDI_ENDING = re.compile(r"(?:enge|ongi|onge|aoge|unga|ungi|egi|ega|iye|ogi|oge)\Z")
# Short words that are Hindi and English both; they read as Hindi once the sentence is Roman Hinglish.
_SHARED = frozenset("hai ho hum main mein me to hi par ab kar lo do bana khol ruk sun chal band".split())
# Hindi words the lists miss that English never uses.
_ALWAYS_HINDI = frozenset("rupaye rupaiye rupay lagenge hoga hogi honge".split())


@dataclass(frozen=True)
class Span:
    text: str
    kind: str  # one of KINDS, or "other" for numbers and punctuation between words


@dataclass(frozen=True)
class FrontendResult:
    text: str  # what the voice should read
    spans: tuple[Span, ...]  # the input, split by language
    frontend: str  # "ready" | "missing-data" (the Roman Hindi words stayed as written)
    language: str  # "hi" | "en": how the numbers were read
    converted: int  # Roman Hindi words written in Devanagari

    def as_dict(self) -> dict:
        return {
            "text": self.text,
            "frontend": self.frontend,
            "language": self.language,
            "converted": self.converted,
            "spans": [{"text": s.text, "kind": s.kind} for s in self.spans],
        }


def _kind_of(raw: str, label: str, hinglish: bool) -> str:
    if not raw.isascii():
        return "devanagari"
    key = raw.lower().replace("'", "")
    if tts_frontend.is_english_word(raw):
        return "english"
    if tts_frontend.is_hindi_roman_word(raw) or label == "hi" or key in _ALWAYS_HINDI or _HINDI_ENDING.search(key):
        return "roman-hindi"
    if hinglish and key in _SHARED:
        return "roman-hindi"
    return "english"


def identify(text: str) -> list[tuple[int, int, str]]:
    """Every word of ``text`` as ``(start, end, kind)`` with ``kind`` in ``KINDS``."""
    labels = {start: lang for start, _, lang in tts_frontend.word_languages(text)}
    found = list(_WORD.finditer(text))
    plain = [_kind_of(m.group(0), labels.get(m.start(), ""), False) for m in found]
    hindi = sum(1 for kind in plain if kind == "roman-hindi")
    english = sum(
        1 for m, kind in zip(found, plain, strict=True) if kind == "english" and m.group(0).lower() not in _SHARED
    )
    # Short words both languages use read as Hindi once the sentence is Roman Hinglish: the lists say so, or at least
    # one sure Hindi word stands with no more than one more English word than Hindi ones.
    hinglish = tts_frontend.is_roman_hinglish(text) or (hindi >= 1 and english <= hindi + 1)
    return [(m.start(), m.end(), _kind_of(m.group(0), labels.get(m.start(), ""), hinglish)) for m in found]


def split_spans(text: str) -> tuple[Span, ...]:
    """The text cut into runs of one language; the gaps between words stay with the run they are inside of."""
    words = identify(text)
    spans: list[Span] = []
    cursor = 0
    for start, end, kind in words:
        gap = text[cursor:start]
        if spans and spans[-1].kind == kind and not _WORD.search(gap):
            spans[-1] = Span(spans[-1].text + gap + text[start:end], kind)
        else:
            if gap:
                if spans and not gap.strip():
                    spans[-1] = Span(spans[-1].text + gap, spans[-1].kind)
                else:
                    spans.append(Span(gap, "other"))
            spans.append(Span(text[start:end], kind))
        cursor = end
    if text[cursor:]:
        spans.append(Span(text[cursor:], "other"))
    return tuple(spans)


def sentence_language(words: list[tuple[int, int, str]], lang_hint: str = "") -> str:
    """``hi`` when the Devanagari and Roman Hindi words are at least as many as the English ones, else ``en``."""
    hindi = sum(1 for _, _, kind in words if kind != "english")
    if not words:
        return "hi" if (lang_hint or "").lower().startswith("hi") else "en"
    return "hi" if hindi * 2 >= len(words) else "en"


def status() -> dict:
    """What the front-end can do now: ``{"frontend": "ready" | "missing-data", ...}``. Never raises."""
    found = lekhani_translit.status()
    return {"frontend": STATE_READY if found.get("state") == "ready" else STATE_MISSING, "lekhani": found}


def prepare(text: str, lang_hint: str = "") -> FrontendResult:
    """The text a Hindi-script voice should read. Never raises: any failure returns the text as it came."""
    source = text or ""
    try:
        words = identify(source)
        spans = split_spans(source)
        language = sentence_language(words, lang_hint)
        translit = lekhani_translit.get()
        converted = 0
        out = source
        if translit is not None:
            pieces: list[str] = []
            cursor = 0
            for start, end, kind in words:
                pieces.append(source[cursor:start])
                raw = source[start:end]
                spoken = raw
                if kind == "roman-hindi":
                    spoken = tts_frontend.curated_devanagari(raw) or translit.word(raw)
                converted += spoken != raw
                pieces.append(spoken)
                cursor = end
            pieces.append(source[cursor:])
            out = "".join(pieces)
        out = tts_frontend.expand_numbers(out, language)
        out = re.sub(r"[ \t]{2,}", " ", out).strip()
        return FrontendResult(out, spans, STATE_READY if translit is not None else STATE_MISSING, language, converted)
    except Exception:  # noqa: BLE001 - a front-end fault must never stop a reply: the text goes through unchanged
        return FrontendResult(source, (Span(source, "other"),), STATE_MISSING, "hi", 0)
