"""The Roman Hinglish text front-end of the voices that cannot read Latin letters as Hindi (Kokoro, the fallback).

A Hindi voice reads Latin letters as English, so ``mujhe kal meeting ke liye laptop kharidna hai`` has to reach it as
``मुझे कल meeting के लिए laptop खरीदना है``. This module does that in three steps and reports what it did:

1. Language identification, token by token: a Devanagari word, a Roman Hindi word or an English word (own word lists
   and script rules in ``tts_frontend``; no model, no torch). Neighbours settle the short words that are both
   (``hai``, ``to``, ``me``) once a sentence is Roman Hinglish.
2. The Roman Hindi words are written in Devanagari from the pinned Lekhani data (``lekhani_translit``). English words
   and words already in Devanagari are never touched. The hand-checked spelling table needs no data file and runs
   first; without the Lekhani data files a Roman Hindi word the table does not know stays as written and the
   front-end says ``frontend: missing-data``: it never invents a spelling.
3. Numbers, dates, currency, percent, units and clock times are read out in words, in Hindi when the sentence is
   Hindi (Devanagari and Roman Hindi words are at least as many as English ones), else in English. These rules need
   no data file.

``prepare`` never raises and never touches the network.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import hinglish_lexicon
import lekhani_translit
import tts_frontend

_PRONUNCIATION_FILE = Path(__file__).resolve().parent.parent / "config" / "voice" / "pronunciation-map.json"
_PRONUNCIATION_BYTES = _PRONUNCIATION_FILE.read_bytes()
_PRONUNCIATION_DATA = json.loads(_PRONUNCIATION_BYTES.decode("utf-8"))
# A short fingerprint of the built-in pronunciation map: a saved clip spoken under an older map is not replayed.
TEXT_VERSION = hashlib.sha256(_PRONUNCIATION_BYTES).hexdigest()[:12]
BUILTIN_PRONUNCIATIONS: dict[str, str] = dict(_PRONUNCIATION_DATA["builtin"])
_PRONUNCIATION_LIMITS = _PRONUNCIATION_DATA["limits"]

KINDS = ("devanagari", "roman-hindi", "english")
STATE_READY = "ready"
STATE_MISSING = "missing-data"

_WORD = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?|[ऀ-ॿ]+")
# Hindi verb endings and shapes no English word has; they catch words the lists do not know (``lagenge``, ``karungi``).
_HINDI_ENDING = re.compile(r"(?:enge|ongi|onge|aoge|unga|ungi|egi|ega|iye|ogi|oge)\Z")
# Short words that are Hindi and English both; they read as Hindi once the sentence is Roman Hinglish.
_SHARED = frozenset("hai ho hum main mai mein me to hi par ab kar lo do bana khol ruk sun chal band".split())
# Hindi words the lists miss that English never uses.
_ALWAYS_HINDI = frozenset("rupaye rupaiye rupay lagenge hoga hogi honge".split())


# Spoken numbers in Roman letters. They are Hindi only beside another Hindi or number word (``ek do teen char``, ``teen
# ghante``); ``teen movies`` stays English.
_ROMAN_NUMBERS = {
    "ek": "एक", "do": "दो", "teen": "तीन", "char": "चार", "chaar": "चार", "paanch": "पाँच", "panch": "पाँच",
    "chhe": "छह", "saat": "सात", "aath": "आठ", "nau": "नौ", "das": "दस",
}  # fmt: skip
# "me" is English too ("tell me"), so its Devanagari spelling is used only where the sentence made it Hindi.
_CONTEXT_SPELLING = {**_ROMAN_NUMBERS, "me": "में"}
# "main" is English before a noun that makes it "main menu", and after an English determiner ("the main page").
_MAIN_BEFORE = frozenset("a an the this that our your my its their".split())
# Shared words that are also plain English words: inside an English phrase of a Hinglish line they stay English.
_ENGLISH_TOO = frozenset("me to do hi".split())
# English verbs that take "me" as their object ("remind me", "call me"), so "me" after them is never Hindi "में".
_ME_VERBS = frozenset(
    """remind call tell help give show send let ping text email message ask told called sent gave take bring meet join
    wake excuse thank miss love follow""".split()
)
# Of those, the ones that are nouns too: "call me baat hui" and "email me attachment hai" read "में" (in the call, in
# the email). Their "me" is English only at the end of the line or before an English object ("email me the file").
_ME_NOUNS = frozenset("call text email message ping".split())
_ME_OBJECT_START = frozenset(
    "the a an your my this that it its at on back later tomorrow today tonight now when if about please".split()
)
_MAIN_NOUNS = frozenset(
    """menu page screen window branch office street road gate door entrance course dish thread character idea point
    reason issue goal focus function loop file folder drive account tab bar panel thing event feature topic""".split()
)
# Place names a Hindi voice reads in Devanagari once the sentence is Roman Hinglish (``kal delhi jaana hai``). In an
# English sentence they stay Latin. The table is the front-end's own; the shared lexicon file holds no place names.
_PLACES = {"delhi": "दिल्ली", "mumbai": "मुंबई", "kolkata": "कोलकाता", "chennai": "चेन्नई", "jaipur": "जयपुर"}
# What a voice must not read: emoji and pictographs (and the variation selector and keycap mark that go with them).
_EMOJI = re.compile("[\U0001f000-\U0001faff\u2600-\u27bf\u231a-\u23ff\u2b50\u2b55\ufe0f\u20e3]")
# Links, addresses and handles are read as written: their digits are not numbers.
_PROTECTED = re.compile(
    r"(?:https?://|www\.)[^\s<>\"']+"
    r"|[\w.+-]+@[\w-]+(?:\.[\w-]+)+"
    r"|(?<![\w@])@[A-Za-z_]\w*"
    r"|#[A-Za-z_]\w*"
    r"|\b[\w-]+(?:\.[\w-]+)*\.(?:com|in|org|net|io|dev|co|app|ai)\b(?:/[^\s<>\"']*)?"
)
_TRAILING = ".,;:!?)]}"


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
    if hinglish and (key in _SHARED or key in _PLACES):
        return "roman-hindi"
    return "english"


def sanitize_pronunciations(raw: object) -> dict[str, str]:
    """The owner's entries made safe like ``sanitizePronunciations`` (text-normalizer.ts): short, bounded."""
    out: dict[str, str] = {}
    if not isinstance(raw, Mapping):
        return out
    for written, said in raw.items():
        if len(out) >= _PRONUNCIATION_LIMITS["maxEntries"]:
            break
        key = written.strip() if isinstance(written, str) else ""
        value = said.strip() if isinstance(said, str) else ""
        if not key or not value or key == value:
            continue
        if len(key) > _PRONUNCIATION_LIMITS["writtenChars"] or len(value) > _PRONUNCIATION_LIMITS["spokenChars"]:
            continue
        out[key] = value
    return out


def apply_pronunciations(text: str, owner: Mapping[str, str] | None = None) -> str:
    """The shared pronunciation map, applied before Lekhani: whole words, case sensitive, longest first.

    Owner entries win. Same rule as `applyPronunciations` (text-normalizer.ts) and the same shared map file.
    """
    table = {**BUILTIN_PRONUNCIATIONS, **sanitize_pronunciations(owner)}
    keys = sorted((k for k in table if k), key=len, reverse=True)
    if not keys:
        return text
    pattern = re.compile(r"(?<![\w\u0900-\u097F])(" + "|".join(re.escape(k) for k in keys) + r")(?![\w\u0900-\u097F])")
    return pattern.sub(lambda m: table.get(m.group(0), m.group(0)), text)


def lexicon_spelling(raw: str) -> str | None:
    """The shared lexicon decides first: the hand-checked table, then the lexicon's own spelling of the words both
    languages use (``to``, ``hai``, ``mein``), then the front-end's place names. None leaves the word to Lekhani."""
    key = raw.lower().replace("'", "")
    return (
        _CONTEXT_SPELLING.get(key)
        or tts_frontend.curated_devanagari(raw)
        or hinglish_lexicon._AMBIGUOUS.get(key)  # noqa: SLF001
        or _PLACES.get(key)
    )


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
    kinds = [_kind_of(m.group(0), labels.get(m.start(), ""), hinglish) for m in found]
    lowered = [m.group(0).lower() for m in found]
    for i, word in enumerate(lowered):
        before, after = lowered[i - 1] if i else "", lowered[i + 1] if i + 1 < len(lowered) else ""
        if word == "main" and (before in _MAIN_BEFORE or after in _MAIN_NOUNS):
            kinds[i] = "english"
    for i, word in enumerate(lowered):
        if word not in _ENGLISH_TOO or kinds[i] != "roman-hindi":
            continue
        # "want to go", "please do it": English on both sides stays English. "me" is English only as the object of an
        # English verb ("remind me"): between two nouns it is the Hindi "में" ("phone me battery kam hai"), and so it is
        # after a word that is also a noun ("email me attachment bhej do") unless an English object follows.
        english_before = i > 0 and kinds[i - 1] == "english" and lowered[i - 1] not in _SHARED
        english_after = i + 1 < len(kinds) and kinds[i + 1] == "english" and lowered[i + 1] not in _SHARED
        if word == "me":
            before = lowered[i - 1] if i > 0 else ""
            after = lowered[i + 1] if i + 1 < len(lowered) else ""
            if before in _ME_VERBS and (before not in _ME_NOUNS or after == "" or after in _ME_OBJECT_START):
                kinds[i] = "english"
        elif english_before and english_after:
            kinds[i] = "english"
    for i, word in enumerate(lowered):
        if word in _ROMAN_NUMBERS and kinds[i] == "english" and found[i].group(0).isascii():
            near = [j for j in (i - 1, i + 1) if 0 <= j < len(kinds)]
            if any(kinds[j] != "english" or lowered[j] in _ROMAN_NUMBERS for j in near):
                kinds[i] = "roman-hindi"
    return [(m.start(), m.end(), kind) for m, kind in zip(found, kinds, strict=True)]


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


def _protect(text: str) -> tuple[str, list[str]]:
    """The text with every link, address and handle swapped for a private-use marker (no letters, no digits), and the
    swapped pieces. A closing mark that follows a link (``.``, ``)``) stays in the sentence."""
    saved: list[str] = []

    def hide(match: re.Match[str]) -> str:
        piece = match.group(0)
        tail = piece[len(piece.rstrip(_TRAILING)) :]
        piece = piece[: len(piece) - len(tail)]
        if not piece:
            return match.group(0)
        saved.append(piece)
        return f"\ue000{chr(0xE100 + len(saved) - 1)}\ue001{tail}"

    return _PROTECTED.sub(hide, text), saved


def _restore(text: str, saved: list[str]) -> str:
    for index, piece in enumerate(saved):
        text = text.replace(f"\ue000{chr(0xE100 + index)}\ue001", piece)
    return text


def prepare(text: str, lang_hint: str = "", pronunciations: Mapping[str, str] | None = None) -> FrontendResult:
    """The text a Hindi-script voice should read. Never raises: any failure returns the text as it came.

    The shared pronunciation map (built in plus the owner's ``pronunciations``) runs first, then the hand-checked
    spelling table, then Lekhani. Without the Lekhani data the table still spells the words it knows and the state
    says ``missing-data``; a Roman word it does not know stays as written."""
    original = text or ""
    try:
        source = apply_pronunciations(_EMOJI.sub("", original), pronunciations)  # a voice cannot read an emoji
        masked, saved = _protect(source)
        words = identify(masked)
        spans = split_spans(source)
        language = sentence_language(words, lang_hint)
        translit = lekhani_translit.get()
        converted = 0
        # The hand-checked spelling table needs no data file, so it runs with or without Lekhani; only a Roman
        # Hindi word the table does not know waits for Lekhani, and stays as written when its data is missing.
        pieces: list[str] = []
        cursor = 0
        for start, end, kind in words:
            pieces.append(masked[cursor:start])
            raw = masked[start:end]
            spoken = raw
            if kind == "roman-hindi":
                spoken = lexicon_spelling(raw) or (translit.word(raw) if translit is not None else raw)
            converted += spoken != raw
            pieces.append(spoken)
            cursor = end
        pieces.append(masked[cursor:])
        out = "".join(pieces)
        out = tts_frontend.expand_numbers(tts_frontend.expand_title_words(out, language), language)
        out = _restore(re.sub(r"[ \t]{2,}", " ", out).strip(), saved)
        return FrontendResult(out, spans, STATE_READY if translit is not None else STATE_MISSING, language, converted)
    except Exception:  # noqa: BLE001 - a front-end fault must never stop a reply: the text goes through unchanged
        return FrontendResult(original, (Span(original, "other"),), STATE_MISSING, "hi", 0)
