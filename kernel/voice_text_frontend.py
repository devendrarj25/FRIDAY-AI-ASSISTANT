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
# Words English uses too that the voice reads as Hindi inside a Hinglish sentence (``lo``, ``jab``, ``log``, ``ji``).
_SPOKEN_HINDI = hinglish_lexicon.SPOKEN_HINDI
# A whole reply of one such word is Hindi: an answer ("ji"), an offer ("lo"), a stop ("bas").
_ALONE_HINDI = frozenset("ji lo bas".split())
_LOG_AFTER = frozenset("in out off on file files into".split())  # "log in", "log file"
_VERB_STEM = frozenset("so pi ban".split())  # Hindi only before a verb that carries them on
_VERB_NEXT = frozenset("jao ja jaa jaata jaati jaana gaya gayi gaye raha rahi rahe lo le liya lena lijiye kar".split())
# Common English words, so that in a Hinglish sentence every other plain Latin word can be read as Hindi.
_ENGLISH_COMMON = frozenset(
    """
    a able about above accept access account across act action active actual add address admin advice after again
    against age agent agree ahead air all allow almost alone along already also always am amazing among amount an and
    angry animal another answer any anyone anything api apple apply area arm around arrive art article as ask asleep
    assistant at attach audio author auto available average avoid awake aware away baby back backup bad bag balance
    ball bank bar base basic bath be beach bean bear beat beautiful because become bed been before begin behind
    believe bell below best bet better between big bike bill bird birthday bit bite black block blog blood blue board
    boat body book boot border boring born both bottle bottom box boy brain branch brand bread break breakfast breath
    bright bring broke brother brown browser budget bug build bus business busy but button buy by cab cable cake call
    calm came can cancel cannot car card care careful carry case cash cat catch cause cell center centre central chain
    chair chance change channel charge chart chat cheap check cheese child children choice choose city class classic
    clean clear click client climb clock close cloth cloud club code cold collect college colour color come comfort
    command comment common company compare complete complex computer concept confirm connect contact content control
    cook cool copy core corner correct cost could count country couple course court cover crash crazy create credit
    cross crowd cry cup current custom cut cute cycle daily damage dance danger dark dash data date day dead deal dear
    death debug decide deep default degree delay delete deliver demo deploy depth design desk detail device dial did
    die diet difference different difficult digital dinner direct dirty disk display distance do doctor does dog done
    door double doubt down draft drama draw dream dress drink drive driver drop dry due during dust duty each ear early
    earn earth easy eat edge edit effect effort egg eight either else email emotion empty end energy engine english
    enjoy enough enter entire entry error escape even evening event ever every exact exam example excellent except
    exchange excite excuse exercise exit expect expensive expert explain export extra eye face fact fail fair faith
    fall false family famous fan far farm fashion fast fat fault favor favour favorite favourite fear feature feed
    feel feet fell felt female few field fight figure fill film final find fine finger finish fire firm first fish fit
    five fix flag flat flight floor flow fly focus follow food foot for force forget fork form format forward found
    four frame free fresh friday friend from front fruit full fun function funny future gain game garden gas gate gave
    general gentle get gift girl give glad glass go goal god gold gone good got graph great green grey grid ground
    group grow guard guess guest guide guitar guy habit had hair half hall hand handle hang happen happy hard has hate
    have he head heal health hear heart heat heavy height hello help hence her here hero hey hidden hide high hill him
    his history hit hobby hold hole holiday home honest honestly hook hope horse hospital host hot hotel hour house how
    however huge human hundred hungry hurry hurt husband i ice idea ideal if ignore ill image import important improve
    in include index indeed index info inform input inside install instead into invite invoice is issue it item its
    itself job join joke journey joy judge juice jump junk just keep kernel key keyboard kick kid kill kind king kit
    kitchen knee knew knife knock know known label lady lake lamp land lane language laptop large last late later laugh
    launch law lay lazy lead leader leaf learn least leave left leg legal lemon length less lesson let letter level
    library licence license lie life lift light like limit line link lion lip list listen litre little live load loan
    local location lock login logic logo long look loop lose loss lost lot loud love low luck lucky lunch machine mad
    made magic mail main make male manage manager manual many map mark market marriage master match material math matter
    max may maybe me meal mean meaning meat medical medicine medium meet member memory menu merge mess message met metal
    method middle might mild milk mind mine mini minute minutes miss mistake mix mobile mode model modern moment money
    monitor month mood moon more morning most mother mouse mouth move movie much music must my name narrow nation
    natural nature near neat neck need nerve net network never new news next nice night nine no nobody node noise none
    noon nor normal north nose not note nothing notice now number nurse object ocean odd of off offer office official
    offline often oh oil ok okay old on once one online only open option or orange order other otherwise our out output
    outside over own owner pack package page paid pain paint pair pan panel paper parent park part partner party pass
    password past patch path patient pattern pause pay payment peace pen people perfect perhaps period permission person
    personal phone photo phrase pick picture piece pilot pin pink pipe pizza place plan plane plant plate platform play
    player please plug plus pocket point police policy polite pool poor popular port position possible post power
    practice prefer prepare present press pressure pretty prevent preview price print privacy private prize probably
    problem process product profile profit program project promise prompt proof proper protect proud prove public pull
    push put quality quarter queen query question queue quick quiet quit quite quota radio rain random range rank rate
    rather raw reach react read ready real reason receipt recent recipe record red reduce refresh refund regular relax
    release remind remote remove rent repair repeat reply report request rescue reset resolve rest restart result resume
    return review rich ride right ring rise risk river road rock role roll room root round route routine row rule run
    rush sad safe safety said salad salary sale salt same sample sand save saw say scan scene school science score
    screen script scroll sea search seat second secret section secure see seem select self sell send sense sentence
    separate serious serve server service session set settings setup seven several share sharp she sheet shift ship
    shirt shoe shoot shop short should show shower shut sick side sign signal silent silver similar simple since sing
    single sir sister site six size skill skin skip sky sleep slide slight slot slow small smart smell smile smooth
    snack
    snow soap social socket soft software some son song soon sorry sort soul sound soup source south space speak speaker
    special speech speed spell spend split sport spot spring square stable staff stage stand standard star start state
    status stay steal step stick still stock stone stop storage store storm story strange stream street stress strict
    string strong student studio study stuff style subject submit success such sudden sugar suggest suit summary summer
    sun super supper support sure surprise swap sweet swim switch symbol sync system tab table tag take talk tall tap
    task taste tax taxi tea teach teacher team tell temperature ten tennis term terminal test text than thank thanks
    that their them then there these they thick thin thing think third this those though thought thread three throw
    ticket tidy tie tight time timer tiny tip tired title today together toggle token told tomorrow tone tonight too
    took tool top topic total touch tough tour toward town toy track trade train travel tree trial trick trip trouble
    truck true trust truth try tune turn twelve twenty twice two type ugly under understand unit until up update upload
    upon upset urgent us usage use useful user usual vacation valid value version very via video view village visit
    visual voice volume vote wait wake walk wall want war warm was wash waste watch water wave way we weak wear weather
    web website week weekend weight welcome well went were west wet what wheel when where which while white who whole
    whom whose why wide wife will win wind window wine winter wire wise wish with within without woman women wonder word
    wore work world worry worse worst worth would wound write wrong wrote yard yeah year yellow yes yesterday yet you
    young your yourself zero zip zone zoom
    """.split()
)
# Spellings Roman Hindi does not have: English endings, final consonant pairs, and the letters x, q and w-clusters.
_ENGLISH_SHAPE = re.compile(
    r"(?:ing|tion|sion|ment|ness|able|ible|ity|ous|ful|less|ship|ism|ist|ize|ise|ify|ate|ive|ance|ence|ward|ture|age"
    r"|ck|ff|ght|ry|ty|cy|ly|ory|ary|ed|er|ers|or|ors|ic|ics|al|ial|le|les|ct|pt|ft|ld|lt|lk|sk|st|nd|nt|rt|rd|rk"
    r"|se|ce|ge|ve|es|ts|ks|ps|ms|ns|ds|x|y)\Z|[xq]|wr|wh|sch|^(?:un|re|pre|pro|dis|con|com|ex|str|spr|scr|cl|fl|sl|th[aeiou]r)"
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


def _known_english(key: str) -> bool:
    """A word English has (the common list, or its plural) or a spelling only English has."""
    return (
        key in _ENGLISH_COMMON
        or (key.endswith("s") and key[:-1] in _ENGLISH_COMMON)
        or bool(_ENGLISH_SHAPE.search(key))
    )


def _kind_of(raw: str, label: str, hinglish: bool) -> str:
    if not raw.isascii():
        return "devanagari"
    key = raw.lower().replace("'", "")
    if key in _SPOKEN_HINDI and not tts_frontend.is_english_word(raw):
        return "roman-hindi" if hinglish else "english"
    if tts_frontend.is_english_word(raw):
        return "english"
    if tts_frontend.is_hindi_roman_word(raw) or label == "hi" or key in _ALWAYS_HINDI or _HINDI_ENDING.search(key):
        return "roman-hindi"
    if hinglish and (key in _SHARED or key in _PLACES):
        return "roman-hindi"
    # In a Hinglish sentence a plain word no list knows is Hindi unless English has it. A capital is a name or a brand.
    if hinglish and raw.islower() and raw.isalpha() and len(key) > 2 and key not in _ROMAN_NUMBERS:
        if not _known_english(key):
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
        or _SPOKEN_HINDI.get(key)
        or _PLACES.get(key)
    )


def _spoken_is_hindi(i: int, words: list[str], kinds: list[str]) -> bool:
    """Whether a word of ``spokenHindi`` is the Hindi one at this place of a Hinglish sentence."""
    before = kinds[i - 1] if i else ""
    after = kinds[i + 1] if i + 1 < len(kinds) else ""
    if words[i] == "the":  # थे ends its phrase ("hum ghar pe the"); the article stands before an English noun
        return before not in ("", "english") and after != "english"
    if words[i] == "are":  # अरे opens a phrase; "aap are ready" is English
        return after not in ("", "english")
    if words[i] in _VERB_STEM:  # "so jao", "pi lo", "ban gaya"; "so main kal aaungi" is English
        return i + 1 < len(words) and words[i + 1] in _VERB_NEXT
    if words[i] == "log" and i + 1 < len(words) and words[i + 1] in _LOG_AFTER:
        return False
    return not (before == "english" and after == "english")


def identify(text: str) -> list[tuple[int, int, str]]:
    """Every word of ``text`` as ``(start, end, kind)`` with ``kind`` in ``KINDS``."""
    labels = {start: lang for start, _, lang in tts_frontend.word_languages(text)}
    found = list(_WORD.finditer(text))
    plain = [_kind_of(m.group(0), labels.get(m.start(), ""), False) for m in found]
    hindi = sum(1 for kind in plain if kind == "roman-hindi")
    english = sum(
        1
        for m, kind in zip(found, plain, strict=True)
        if kind == "english" and m.group(0).lower() not in _SHARED and m.group(0).lower() not in _SPOKEN_HINDI
    )
    # Short words both languages use read as Hindi once the sentence is Roman Hinglish: the lists say so, or at least
    # one sure Hindi word stands with no more than one more English word than Hindi ones.
    hinglish = tts_frontend.is_roman_hinglish(text) or (hindi >= 1 and english <= hindi + 1)
    hinglish = hinglish or (len(found) == 1 and found[0].group(0).lower() in _ALONE_HINDI)
    # "hai" is no English word: with it a sentence is Hinglish, ("HTML file ready hai").
    hinglish = hinglish or (len(found) > 1 and any(m.group(0).lower() == "hai" for m in found))
    kinds = [_kind_of(m.group(0), labels.get(m.start(), ""), hinglish) for m in found]
    lowered = [m.group(0).lower() for m in found]
    for i, word in enumerate(lowered):
        before, after = lowered[i - 1] if i else "", lowered[i + 1] if i + 1 < len(lowered) else ""
        if word == "main" and (before in _MAIN_BEFORE or after in _MAIN_NOUNS):
            kinds[i] = "english"
    for i, word in enumerate(lowered):
        if word in _SPOKEN_HINDI and kinds[i] == "roman-hindi" and not _spoken_is_hindi(i, lowered, kinds):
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


# ---- the word shown and the words spoken for it -------------------------------------------------------------------

_CORE = re.compile(r"[^\w\u0900-\u097f]+")


def word_core(word: str) -> str:
    """A word without its marks, in lower case: how a shown word and a spoken one are compared."""
    return _CORE.sub("", word).lower()


def _spoken_as(word: str) -> str:
    """The hand-checked Devanagari of one shown Roman word, else the word."""
    letters = re.sub(r"[^A-Za-z']", "", word)
    return (lexicon_spelling(letters) or word) if letters else word


def _spoken_count(word: str) -> int:
    """About how many words a shown word becomes when it is read out (``2.5`` is three, ``PDF`` three letters)."""
    letters = re.sub(r"[^A-Za-z]", "", word)
    if letters and letters.isupper() and letters == word_core(word).upper() and 2 <= len(letters) <= 5:
        return len(letters)
    return max(1, len(tts_frontend.expand_numbers(word, "hi").split()))


def pair_words(shown: list[str], spoken: list[str]) -> list[int]:
    """For every spoken word the index of the shown word it belongs to, never going back.

    Words that are the same on both sides (as written, or as the hand-checked table spells them) are the anchors, the
    longest common run of them; what lies between two anchors is a number, a date or a spelling the reader changed,
    and is shared out by how many words each shown word becomes."""
    if not shown or not spoken:
        return []
    want = [{word_core(x), word_core(_spoken_as(x))} - {""} for x in shown]
    said = [word_core(x) for x in spoken]
    n, m = len(want), len(said)
    best = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            same = said[j] in want[i]
            best[i][j] = best[i + 1][j + 1] + 1 if same else max(best[i + 1][j], best[i][j + 1])
    anchors: list[tuple[int, int]] = []
    i = j = 0
    while i < n and j < m:
        if said[j] in want[i]:
            anchors.append((i, j))
            i, j = i + 1, j + 1
        elif best[i + 1][j] >= best[i][j + 1]:
            i += 1
        else:
            j += 1
    out = [0] * m
    last_shown = last_said = -1
    for at, said_at in [*anchors, (n, m)]:
        gap = list(range(last_shown + 1, at))
        voiced = [k for k in gap if word_core(shown[k])] or gap  # a lone dash or emoji is not spoken
        owners = [k for k in voiced for _ in range(_spoken_count(shown[k]))]
        count = said_at - last_said - 1
        for k in range(count):
            place = last_said + 1 + k
            if owners:
                out[place] = owners[min(len(owners) - 1, k * len(owners) // count)]
            else:  # an extra word: it belongs to the shown word before it
                out[place] = max(0, min(n - 1, last_shown if last_shown >= 0 else at))
        if said_at < m:
            out[said_at] = at
        last_shown, last_said = at, said_at
    return out
