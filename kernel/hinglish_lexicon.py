"""Hindi and English word tables for one spoken turn, read from ``config/hinglish-lexicon.json``.

The renderer imports the same file in ``src/lib/friday/voice-engine/hinglish-lexicon.ts``; ``detect_turn_language``
mirrors its ``detectTurnLanguage`` and ``table_hash`` is the hash its ``lexiconDataLines`` gives, so the two sides read
every line the same way. Pure: no model, no network, no clock. ``stt_bench.py`` keeps its own older copy of the
scored tables until its pinned digest moves.
"""

from __future__ import annotations

import functools
import hashlib
import json
import re
import unicodedata
from pathlib import Path

_PATH = Path(__file__).resolve().parent.parent / "config" / "hinglish-lexicon.json"
_DATA = json.loads(_PATH.read_text(encoding="utf-8"))

LEXICON_VERSION: str = _DATA["version"]
ROMAN_HINGLISH_SHARE: float = _DATA["thresholds"]["romanHinglishShare"]
SHORT_TURN_WORDS: int = _DATA["thresholds"]["shortTurnWords"]

_DEVANAGARI = re.compile("[ऀ-ॿ]")


def lexicon_key(word: str) -> str:
    """A word on its lexicon key: NFC, lower case, the nukta dropped and the chandrabindu written as the anusvara."""
    return unicodedata.normalize("NFC", word).lower().replace("़", "").replace("ँ", "ं")


def _spellings(pairs: list[list[str]]) -> dict[str, str]:
    return {v: second for first, second in pairs for v in first.split("|")}


#: The words the Hindi ear's English gate counts as Hindi: its thresholds were measured with these.
EAR_SURE = _spellings(_DATA["sureHindi"]) | _spellings(_DATA["sureHindiAdded"])
_SURE = EAR_SURE | _spellings(_DATA["sureHindiMore"])
_AMBIGUOUS = {first: second for first, second in _DATA["ambiguous"]}
#: Words English uses too: the voice reads them as Hindi inside a Hinglish sentence, a transcript never does.
SPOKEN_HINDI = _spellings(_DATA["spokenHindi"])
_LOAN = {lexicon_key(s): latin for latin, spellings in _DATA["loanwords"] for s in spellings.split("|")}


def _word_set(table: dict[str, list[str]]) -> frozenset[str]:
    return frozenset(unicodedata.normalize("NFC", w).lower() for group in table.values() for w in group)


DANGLING_TAIL_WORDS: frozenset[str] = _word_set(_DATA["tailWords"])
BACKCHANNEL_WORDS: frozenset[str] = _word_set(_DATA["backchannel"])


def table_lines() -> list[str]:
    """Every table as sorted lines, the same lines ``lexiconDataLines`` builds in the renderer."""
    lines = {f"sure|{k}|{v}" for k, v in _SURE.items()}
    lines |= {f"ambiguous|{k}|{v}" for k, v in _AMBIGUOUS.items()}
    lines |= {f"loan|{k}|{v}" for k, v in _LOAN.items()}
    lines |= {f"spoken|{k}|{v}" for k, v in SPOKEN_HINDI.items()}
    lines |= {f"tail|{w}" for w in DANGLING_TAIL_WORDS}
    lines |= {f"backchannel|{w}" for w in BACKCHANNEL_WORDS}
    return sorted(lines)


def table_hash() -> str:
    """sha256 of the table lines joined with a newline, UTF-8."""
    return hashlib.sha256("\n".join(table_lines()).encode("utf-8")).hexdigest()


def _first_pass(core: str) -> dict:
    if not any(unicodedata.category(c).startswith("L") for c in core):
        return {"lang": "none"}
    key = lexicon_key(core)
    if _DEVANAGARI.search(key):
        return {"lang": "en"} if key in _LOAN else {"lang": "hi"}
    if key in _SURE:
        return {"lang": "hi"}
    if key in _AMBIGUOUS:
        return {"lang": "en", "maybe": True}
    return {"lang": "en"}


def label_languages(cores: list[str]) -> list[str]:
    """Hindi, English or none for each word. A Devanagari loanword is English, a sure Roman Hindi word is Hindi."""
    first = [_first_pass(c) for c in cores]
    out = []
    for i, kind in enumerate(first):
        if not kind.get("maybe"):
            out.append(kind["lang"])
            continue
        beside = (i > 0 and first[i - 1]["lang"] == "hi") or (i + 1 < len(first) and first[i + 1]["lang"] == "hi")
        out.append("hi" if beside else "en")
    return out


def _core(piece: str) -> str:
    end = len(piece)
    start = 0
    while start < end and unicodedata.category(piece[start])[0] not in "LMN":
        start += 1
    while end > start and unicodedata.category(piece[end - 1])[0] not in "LMN":
        end -= 1
    return piece[start:end]


def detect_turn_language(text: str, declared: str = "") -> dict:
    """The language of one turn, as ``detectTurnLanguage`` reads it: Devanagari is Hindi, both scripts are Hinglish,
    and Latin text with at least ``ROMAN_HINGLISH_SHARE`` sure Roman Hindi words is romanised Hinglish. A declared
    Hindi or Hinglish ear is kept; lines under ``SHORT_TURN_WORDS`` words and lines without letters keep the
    declared language."""
    text = str(text)
    deva = sum(1 for ch in text if _DEVANAGARI.match(ch))
    latin = sum(1 for ch in text if "A" <= ch <= "Z" or "a" <= ch <= "z")
    if deva and latin:
        return {"lang": "hi-en", "romanised": False}
    if deva:
        return {"lang": "hi", "romanised": False}
    if not latin:
        return {"lang": declared, "romanised": False}
    cores = [c for c in (_core(p) for p in text.split()) if any(unicodedata.category(ch).startswith("L") for ch in c)]
    if len(cores) < SHORT_TURN_WORDS:
        return {"lang": declared or "en", "romanised": False}
    kept = declared if declared in ("hi", "hi-en") else ""
    if label_languages(cores).count("hi") / len(cores) >= ROMAN_HINGLISH_SHARE:
        return {"lang": kept or "hi-en", "romanised": True}
    return {"lang": kept or "en", "romanised": False}


# ------------------------------------------------------------------------------- tool words, for the tool shortlist

#: Hindi words an owner uses for the things and jobs a tool names, with the English words tools are described in. Roman
#: spellings only (variants joined by ``|``); a Devanagari word reaches its row through ``_ROMAN_OF`` or its own
#: spelling here. A reading aid for ranking tools, never for speech: the tables above stay the spoken ones.
_TOOL_TERMS_RAW: tuple[tuple[str, str], ...] = (
    ("mausam|mosam|मौसम", "weather"),
    ("barish|baarish|barsaat|varsha|बारिश|बरसात", "rain"),
    ("chhata|chata|chhatri|छाता|छतरी", "rain umbrella"),
    ("garmi|sardi|thand|thandi|taapmaan|tapman|गर्मी|ठंड|तापमान", "temperature weather"),
    ("hawa|हवा", "air wind"),
    ("pradushan|प्रदूषण", "pollution air"),
    ("suryast|सूर्यास्त", "sunset"),
    ("suryoday|सूर्योदय", "sunrise"),
    ("suraj|sooraj|सूरज", "sun sunrise sunset"),
    ("khabar|khabren|khabrein|khabre|samachar|खबर|खबरें|समाचार", "news headlines"),
    ("taaza|taza|ताज़ा", "latest"),
    ("matlab|arth|मतलब|अर्थ", "meaning define"),
    ("shabd|shabdon|शब्द|शब्दों", "word"),
    ("ulta|vilom|उल्टा|विलोम", "opposite antonym"),
    ("paryayvachi|पर्यायवाची", "synonym"),
    ("itihas|itihaas|इतिहास", "history"),
    ("anuvad|anuvaad|tarjuma|अनुवाद|ट्रांसलेट", "translate"),
    ("bhasha|भाषा", "language"),
    ("galti|galtiyan|galtiyaan|गलती|गलतियाँ|गलतियां", "mistake proofread grammar"),
    ("vyakaran|व्याकरण", "grammar"),
    ("saar|saransh|saaransh|सार|सारांश", "summary summarize"),
    ("chutti|chhutti|छुट्टी", "leave"),
    ("patra|chitthi|पत्र|चिट्ठी", "letter"),
    ("arzi|arji|अर्जी|आवेदन", "application letter"),
    ("jawab|javab|जवाब", "reply answer"),
    ("likho|likhna|likh|likhe|likha|लिखो|लिख|लिखा", "write"),
    ("padho|padhna|padh|padhe|पढ़ो|पढ़|पढ़कर", "read"),
    ("dhundo|dhoondo|dhundho|dhoondho|dhund|dhoond|khojo|khoj|ढूंढो|ढूँढो|ढूंढ|खोजो|खोज", "find search"),
    ("ginti|gino|गिनती|गिनो", "count"),
    ("jodo|jod|जोड़ो|जोड़", "add join sum"),
    ("ghatao|ghata|घटाओ|घटा", "subtract decrease"),
    ("guna|गुणा", "multiply evaluate"),
    ("bhaag|भाग", "divide evaluate"),
    ("hisaab|hisab|हिसाब", "calculate evaluate expression"),
    ("pratishat|फीसदी|प्रतिशत|परसेंट", "percent"),
    ("ausat|औसत", "average"),
    ("kist|kisht|kisth|किस्त", "emi loan"),
    ("karz|karza|karj|udhaar|कर्ज|लोन", "loan"),
    ("byaj|byaaj|ब्याज", "interest rate loan"),
    ("nivesh|निवेश", "investment sip"),
    ("rupaye|rupaya|rupay|rupees|rupee|rupiya|rupaiya|inr|रुपये|रुपए|रुपया|रुपयों", "inr rupee currency"),
    ("dollar|usd|डॉलर", "dollar usd currency"),
    ("euro|eur|यूरो", "euro eur currency"),
    ("pound|gbp|paund|पाउंड", "pound"),
    ("lakh|crore|लाख|करोड़", "amount loan"),
    ("kilo|kilogram|kg|किलो", "kg unit convert"),
    ("km|kilometre|kilometer|मील|किलोमीटर", "km miles unit convert"),
    ("badlo|badalo|badal|badle|badli|बदलो|बदल", "convert change"),
    ("jagah|jagha|जगह", "space disk"),
    ("bachi|bacha|bache|baaki|baki|बची|बचा|बचे|बाकी", "left free"),
    ("khali|खाली", "free empty space"),
    ("storage|स्टोरेज", "storage disk space"),
    ("badi|bada|bade|sabse|बड़ी|बड़ा|बड़े|सबसे", "largest biggest"),
    ("chhota|chota|chhoti|choti|छोटा|छोटी", "smaller resize compress"),
    ("purani|purana|purane|puraane", "old"),
    ("saaf|saf|साफ|साफ़", "clean clear"),
    ("hatao|hata|hatana|mitao|mita|हटाओ|हटा|मिटाओ", "remove delete"),
    ("nakal|नकल", "copy duplicate"),
    ("duplicate|डुप्लीकेट|डुप्लिकेट", "duplicate"),
    ("andar|अंदर", "inside"),
    ("tasveer|tasvir|photu|foto|तस्वीर|फोटो|फ़ोटो", "photo image"),
    ("rang|रंग", "color colour"),
    ("lambi|lamba|lambai|लंबी|लंबा|लंबाई", "duration long length"),
    ("awaaz|awaj|aawaz|avaz|आवाज|आवाज़", "sound volume audio"),
    ("kaato|kaat|kato|काटो|काट", "cut trim"),
    ("roshni|रोशनी", "brightness"),
    ("badhao|badha|badhaao|tez|बढ़ाओ|बढ़ा|तेज", "increase set louder"),
    ("dheema|dheemi|dhima|slow|स्लो|धीमा|धीमी", "slow"),
    ("bijli|बिजली", "power battery"),
    ("charge|चार्ज|चार्जिंग", "charge battery"),
    ("jagana|jagao|jaga|uthana|uthao|जगाना|जगाओ|उठाना", "wake alarm"),
    ("minute|minat|मिनट|मिनिट", "minute minutes timer"),
    ("ghante|ghanta", "hour hours"),
    ("samay|waqt|समय|वक्त", "time"),
    ("tareekh|tarikh|taarikh|तारीख", "date"),
    ("din|दिन|दिनों", "day days"),
    ("yaad|याद", "remember recall"),
    ("chal|chalu|चालू|चल", "running on"),
    ("khuli|khula|khule|kholo|khol|khola|खुली|खुला|खोलो|खोल", "open"),
    ("juda|jude|connected|जुड़ा|जुड़े|कनेक्ट", "connected"),
    ("aas|aaspaas|आसपास|आस", "nearby"),
    ("mazboot|majboot|मजबूत", "strong"),
    ("tala|ताला", "lock"),
    ("chhapo|chhaapo|print|प्रिंट|छापो", "print printer"),
    ("printer|प्रिंटर", "printer printers"),
    ("gadbad|kharab|kharaab|dikkat|गड़बड़|खराब|दिक्कत", "problem error diagnostics"),
    ("error|errors|एरर", "error errors"),
    ("dono|donon|दोनों", "two compare"),
    ("farak|fark|antar|फर्क|फ़र्क|अंतर", "difference compare"),
    ("abaadi|abadi|jansankhya|आबादी|जनसंख्या", "population"),
    ("rajdhani|राजधानी", "capital"),
    ("naya|nayi|naye|nai", "new"),
    ("banao|banana|bana|banake|banaiye|बनाओ|बना|बनाइए", "make create"),
    ("bhejo|bhej|bhejna", "send"),
    ("roko|rok|रोको|रोक", "stop pause"),
    ("sankhya|नंबर", "number"),
    ("cpu|सीपीयू|प्रोसेसर", "cpu"),
    ("ram|रैम", "ram memory"),
    ("gpu|जीपीयू", "gpu hardware"),
    ("kyon|kyun|kyu|kyunki", ""),
    ("वाई|फाई|वाईफ़ाई", "wifi"),
    ("ip|आईपी|आइपी", "ip"),
    ("address|एड्रेस|पता", "address"),
    ("port|पोर्ट", "port ports"),
    ("process|प्रोसेस", "process processes"),
    ("service|सर्विस|सेवा", "service services"),
    ("startup|स्टार्टअप", "startup"),
    ("windows|विंडोज|विंडोज़", "windows"),
    ("system|सिस्टम", "system"),
    ("pc|पीसी|computer|laptop", "pc"),
    ("hardware|हार्डवेयर", "hardware"),
    ("drive|ड्राइव|डिस्क", "drive disk"),
    ("excel|एक्सेल", "excel spreadsheet workbook"),
    ("pdf|पीडीएफ|पीडीएफ़", "pdf"),
    ("page|pages|पेज|पन्ने|पन्ना", "page pages"),
    ("text|टेक्स्ट", "text"),
    ("table|टेबल", "table tables"),
    ("database|डेटाबेस", "database"),
    ("zip|ज़िप|जिप", "zip archive"),
    ("backup|बैकअप", "backup"),
    ("code|कोड", "code"),
    ("git|गिट", "git"),
    ("commit|commits|कमिट", "commit commits"),
    ("branch|branches|ब्रांच", "branch branches"),
    ("issue|issues|इश्यू", "issue issues"),
    ("clipboard|क्लिपबोर्ड", "clipboard"),
    ("recording|record|रिकॉर्ड|रिकॉर्डिंग", "recording record"),
    ("monitor|monitors|मॉनिटर", "monitor monitors"),
    ("speaker|स्पीकर", "speaker"),
    ("dark|डार्क", "dark"),
    ("theme|थीम", "theme"),
    ("light|लाइट", "light"),
    ("stopwatch|स्टॉपवॉच", "stopwatch"),
    ("pomodoro|पोमोडोरो", "pomodoro"),
    ("padhai|पढ़ाई", "study"),
    ("website|site|वेबसाइट|साइट", "website web page"),
    ("web|वेब", "web"),
    ("wikipedia|विकिपीडिया", "wikipedia"),
    ("synonym|samaanarthi|समानार्थी", "synonym"),
    ("spelling|स्पेलिंग", "spelling spell"),
    ("hindi|हिंदी|हिन्दी", "hindi"),
    ("english|angrezi|अंग्रेजी|अंग्रेज़ी|इंग्लिश", "english"),
    ("install|installed|इंस्टॉल", "install installed"),
    ("crash|क्रैश", "crash crashed"),
    ("restart|रीस्टार्ट|रिस्टार्ट", "restart boot"),
    ("shuru|शुरू", "start"),
    ("chalao|चलाओ|चला", "run"),
    ("signal|सिग्नल", "signal"),
    ("network|नेटवर्क", "network"),
    ("speed|स्पीड", "speed"),
    ("loan|emi|ईएमआई|एमआई", "loan emi"),
    ("aqi|एक्यूआई", "aqi air quality"),
    ("qr|क्यूआर", "qr code"),
    ("size|साइज|साइज़", "size"),
    ("convert|कन्वर्ट", "convert"),
    ("compress|कंप्रेस|कम्प्रेस", "compress"),
    ("resize|रिसाइज", "resize"),
    ("screen|display", "screen display"),
    ("many", "count"),
    *((unit, f"{unit} unit convert") for unit in "feet foot metre meter inch cm miles mile gram litre liter".split()),
    *(
        (tongue, f"{tongue} language translate")
        for tongue in "french spanish german italian japanese chinese arabic russian tamil telugu marathi urdu".split()
    ),
)

#: Words that carry no tool meaning: fillers, pronouns, auxiliaries, in English and Roman Hindi. Their Devanagari
#: spellings follow through ``_ROMAN_OF``.
_TOOL_FILLER = frozenset(
    (
        "a an and any are as at be by can could d did do does doing for friday from get give go going good had has "
        "have he hello hey hi how i if in into is it its just let like ll m may me mine morning my no not now of ok "
        "on or our out please re s see she should show showing so some t tell than thank thanks that the their them "
        "then there these they thing things this those to today tool tools toolkit u up us use ve very want was we "
        "were what whats when where which who whom whose why will with would yes you your yours am been being about "
        "right need im "
        # Roman Hindi
        "aaj abhi ab phir kya kaise kaisa kaisi kahan kaha kab kaun kaunsa kaunsi kaunse kitna kitni kitne mujhe "
        "mera meri mere tum tumhe aap hame yeh ye yah wo woh vo nahi nahin haan theek thik achha accha bahut thoda "
        "thodi zyada jyada karo karna karke karta karti karte kar kare karein kijiye karunga do dijiye dena de bata "
        "batao bataiye batana dikhao dikhaiye dikha dikhana hoon hun hai hain ho hota hoti hote hoga hogi honge tha "
        "thi the raha rahi rahe rahega rahegi ja jao jaa aao se ko ka ki ke bhi aur lekin agar toh to sab saare "
        "saari sara kuch koi bhai yaar dost me mein main par pe ne isko usko iska iski iske uska uski is us in un "
        "isse apna apni apne wala wali wale laga lagao lagana lagado lo le lena liye ji jee zara please kripya sirf "
        "hi tak na mat hua hui hue gaya gayi gaye kal ek naam chahiye sakta sakti sakte bolo suno haal"
    ).split()
)

#: Devanagari fillers whose Roman spelling is not in the spoken tables.
_TOOL_FILLER_DEVANAGARI = frozenset(
    lexicon_key(w)
    for w in (
        "का की के को से में मे पर पे है हैं हो हूँ था थी थे और या भी तो ही ने एक इस उस इसका इसकी इसके उसका यह ये वह वो "
        "क्या कैसा कैसी कैसे कौन कौनसा कौनसी कौन सा सी से कितना कितनी कितने कब कहाँ कहां मेरा मेरी मेरे मुझे तुम आप हम "
        "अभी अब आज कल दो दे देना दीजिए करो कर करना करके कीजिए दिखाओ दिखा दिखाइए बताओ बता बताइए लगाओ लगा रहा रही रहे "
        "हुआ हुई हुए गया गई गए होगा होगी होंगे वाला वाली वाले लिए लो ले सब सारे सारी कुछ कोई नाम फ्राइडे नहीं"
    ).split()
)


def _tool_terms_table() -> dict[str, tuple[str, ...]]:
    out: dict[str, tuple[str, ...]] = {}
    for spellings, english in _TOOL_TERMS_RAW:
        terms = tuple(english.split())
        for spelling in spellings.split("|"):
            key = lexicon_key(spelling)
            out[key] = tuple(dict.fromkeys((*out.get(key, ()), *terms)))
    return out


_TOOL_TERMS = _tool_terms_table()
#: A Devanagari word of the spoken tables back to its first Roman spelling (``मौसम`` is ``mausam``).
_ROMAN_OF = {lexicon_key(v): k for k, v in reversed([*_SURE.items(), *_AMBIGUOUS.items()])}


@functools.lru_cache(maxsize=8192)
def tool_terms(word: str) -> tuple[str, ...]:
    """The English tool words one typed or spoken word stands for: ``मौसम`` and ``mausam`` give ``weather``, a
    Devanagari loanword gives its Latin spelling, a filler word gives nothing, and any other word is itself."""
    key = lexicon_key(word)
    if key in _TOOL_TERMS:
        return _TOOL_TERMS[key]
    if key in _LOAN:
        latin = _LOAN[key]
        return _TOOL_TERMS.get(latin, (latin,))
    if key in _TOOL_FILLER or key in _TOOL_FILLER_DEVANAGARI:
        return ()
    roman = _ROMAN_OF.get(key)
    if roman is not None:
        if roman in _TOOL_FILLER:
            return ()
        return _TOOL_TERMS.get(roman, (roman,))
    return (key,)
