"""FRIDAY Holidays helper: one fixed script, JSON on stdin, JSON on stdout.

The desktop runs it with the kernel's Python (`-I`), after the Tools gate. It works fully offline from the `holidays`
package (MIT): public holidays by country and state, stock exchange calendars, long weekends and working-day maths.
It never reads the clock: the desktop passes `today`, so the answer is the owner's own day and a test can fix it.

Ops: list, next, is_holiday, long_weekends, market_holidays, workdays_between, add_workdays, countries.
"""

from __future__ import annotations

import json
import re
import sys
import warnings
from datetime import date, timedelta

try:
    import holidays
    from holidays.registry import COUNTRIES, FINANCIAL

    HAVE_HOLIDAYS = True
except ImportError:  # pragma: no cover - reported to the desktop as a missing package
    HAVE_HOLIDAYS = False

DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
WEEKENDS = {"sat_sun": {5, 6}, "sun": {6}, "fri_sat": {4, 5}, "fri": {4}, "none": set()}
MAX_SPAN_DAYS = 366 * 20
# Dates set by a sighting of the moon: the calendar's day may be one off.
MOON = re.compile(
    r"\b(?:eid\b|id-ul|bakri|muharram|ashura|milad|mawlid|ramadan|ramzan|jamat|shab-|arafat|islamic|estimated)", re.I
)

COUNTRY_WORDS = {
    "bharat": "IN", "hindustan": "IN", "भारत": "IN", "इंडिया": "IN", "usa": "US", "america": "US", "us": "US",
    "अमेरिका": "US", "uk": "GB", "britain": "GB", "great britain": "GB", "england": "GB", "scotland": "GB",
    "wales": "GB", "uae": "AE", "emirates": "AE", "dubai": "AE", "korea": "KR", "south korea": "KR",
    "czech republic": "CZ", "holland": "NL", "turkey": "TR", "burma": "MM", "नेपाल": "NP", "चीन": "CN", "जापान": "JP",
}  # fmt: skip
# The towns an owner is likely to call home, so "holidays here" knows the state without a place lookup.
CITY_STATE = {
    "AP": "vijayawada visakhapatnam vizag guntur nellore tirupati kurnool amaravati",
    "AR": "itanagar", "AS": "guwahati dibrugarh silchar jorhat",
    "BR": "patna gaya bhagalpur muzaffarpur darbhanga", "CG": "raipur bilaspur bhilai durg korba",
    "GA": "panaji margao vasco", "GJ": "ahmedabad surat vadodara baroda rajkot gandhinagar bhavnagar jamnagar",
    "HP": "shimla dharamshala manali solan mandi", 
    "HR": "gurugram gurgaon faridabad panipat ambala karnal hisar rohtak sonipat",
    "JH": "ranchi jamshedpur dhanbad bokaro", "JK": "srinagar", "LA": "leh kargil",
    "KA": "bengaluru bangalore mysuru mysore mangaluru mangalore hubballi hubli belagavi",
    "KL": "thiruvananthapuram trivandrum kochi cochin kozhikode calicut thrissur",
    "MH": "mumbai bombay pune nagpur nashik thane aurangabad solapur kolhapur",
    "ML": "shillong", "MN": "imphal", "MP": "bhopal indore gwalior jabalpur ujjain rewa", "MZ": "aizawl",
    "NL": "kohima dimapur", "OD": "bhubaneswar cuttack rourkela puri", 
    "PB": "amritsar ludhiana jalandhar patiala mohali bathinda",
    "PY": "pondicherry", 
    "RJ": "jaipur jodhpur udaipur kota ajmer bikaner alwar bhilwara sikar jaisalmer bharatpur जयपुर जोधपुर उदयपुर",
    "SK": "gangtok", "TN": "chennai madras coimbatore madurai salem tiruchirappalli trichy", "TR": "agartala",
    "TS": "hyderabad warangal secunderabad", "UK": "dehradun haridwar rishikesh nainital haldwani",
    "UP": "lucknow kanpur varanasi agra noida ghaziabad prayagraj allahabad meerut gorakhpur mathura लखनऊ वाराणसी",
    "WB": "kolkata calcutta howrah siliguri durgapur asansol", "DL": "delhi दिल्ली",
}  # fmt: skip
STATE_WORDS = {
    "राजस्थान": "RJ", "उत्तर प्रदेश": "UP", "यूपी": "UP", "मध्य प्रदेश": "MP", "बिहार": "BR", "गुजरात": "GJ",
    "महाराष्ट्र": "MH", "पंजाब": "PB", "हरियाणा": "HR", "दिल्ली": "DL", "नई दिल्ली": "DL", "new delhi": "DL",
    "केरल": "KL", "कर्नाटक": "KA", "तमिलनाडु": "TN", "तेलंगाना": "TS", "आंध्र प्रदेश": "AP", "ओडिशा": "OD",
    "पश्चिम बंगाल": "WB", "असम": "AS", "झारखंड": "JH", "छत्तीसगढ़": "CG", "उत्तराखंड": "UK", "हिमाचल प्रदेश": "HP",
    "गोवा": "GA", "orissa": "OD", "tamilnadu": "TN", "bengal": "WB", "himachal": "HP", "arunachal": "AR",
    "jammu": "JK", "kashmir": "JK", "pondicherry": "PY", "uttaranchal": "UK", "andaman": "AN",
}  # fmt: skip
# Bigger towns in Hindi, and the months, so "मुंबई" and "25 दिसंबर" are read as they are said.
HINDI_TOWNS = {
    "मुंबई": "MH", "पुणे": "MH", "नागपुर": "MH", "पटना": "BR", "गया": "BR", "कानपुर": "UP", "आगरा": "UP", "नोएडा": "UP",
    "प्रयागराज": "UP", "भोपाल": "MP", "इंदौर": "MP", "अहमदाबाद": "GJ", "सूरत": "GJ", "चेन्नई": "TN", "कोलकाता": "WB",
    "हैदराबाद": "TS", "बेंगलुरु": "KA", "बैंगलोर": "KA", "गुरुग्राम": "HR", "देहरादून": "UK", "रांची": "JH", "रायपुर": "CG",
    "कोटा": "RJ", "अजमेर": "RJ", "बीकानेर": "RJ", "अमृतसर": "PB", "लुधियाना": "PB", "शिमला": "HP",
}  # fmt: skip
HINDI_MONTHS = {
    "जनवरी": 1, "फरवरी": 2, "फ़रवरी": 2, "मार्च": 3, "अप्रैल": 4, "मई": 5, "जून": 6, "जुलाई": 7, "अगस्त": 8,
    "सितंबर": 9, "सितम्बर": 9, "अक्टूबर": 10, "अक्तूबर": 10, "नवंबर": 11, "नवम्बर": 11, "दिसंबर": 12, "दिसम्बर": 12,
}  # fmt: skip
MARKET_WORDS = {"nse": "XNSE", "india": "XNSE", "nifty": "XNSE", "bse": "XBOM", "sensex": "XBOM", "bombay": "XBOM",
                "nyse": "XNYS", "us": "XNYS", "usa": "XNYS", "america": "XNYS", "wall street": "XNYS"}  # fmt: skip
ALL_STATES = {"all", "all india", "india", "national", "whole country", "भारत"}
TODAY_WORDS = {"today", "aaj", "आज", "now"}
TOMORROW_WORDS = {"tomorrow", "kal", "कल"}


def _build(maker, *args, **kwargs) -> tuple[object, str]:
    """A calendar and what the package warned about it: outside a span of years some of its dates are missing."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        calendar = maker(*args, **kwargs)
        # The dates are worked out on first use, and that is when it warns.
        len(calendar)
    hit = next((re.search(r"from (\d{4}) to (\d{4})", str(entry.message)) for entry in caught), None)
    return calendar, f"The calendar is complete only from {hit[1]} to {hit[2]}; some dates are missing." if hit else ""


class ToolError(Exception):
    """A problem the owner can act on; becomes {"ok": false, "error": ...}."""

    def __init__(self, message: str, **extra: object) -> None:
        super().__init__(message)
        self.extra = extra


def _fold(text: object) -> str:
    return re.sub(r"[\s_]+", " ", str(text or "").strip().casefold())


def _plain(text: str) -> str:
    """Latin letters without their accents ("Rājasthān" as "rajasthan"); other scripts stay as they are."""
    import unicodedata

    out = []
    for char in unicodedata.normalize("NFD", _fold(text)):
        if unicodedata.combining(char) and ord(char) < 0x0370:
            continue
        out.append(char)
    return unicodedata.normalize("NFC", "".join(out))


def day_text(d: date) -> str:
    return f"{DAYS[d.weekday()]} {d.day} {MONTHS[d.month - 1]} {d.year}"


def read_date(value: object, today: date, what: str = "date") -> date:
    text = _fold(value)
    if not text:
        raise ToolError(f"Give the {what} as YYYY-MM-DD.")
    if text in TODAY_WORDS:
        return today
    if text in TOMORROW_WORDS:
        return today + timedelta(days=1)
    if text in {"yesterday"}:
        return today - timedelta(days=1)
    for name, number in HINDI_MONTHS.items():
        text = re.sub(rf"^(\d{{1,2}})\s+{name}(?=\s|$)", rf"\1 {MONTHS[number - 1].casefold()}", text)
    try:
        if re.fullmatch(r"\d{4}-\d{1,2}-\d{1,2}", text):
            year, month, day = (int(part) for part in text.split("-"))
            return date(year, month, day)
        # "25 December", "25/12/2026": the day comes first, and a date without a year is the next one.
        numbers = re.fullmatch(r"(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?", text)
        words = re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?(?:\s+(\d{4}))?", text) or None
        flipped = re.fullmatch(r"([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{4}))?", text)
        if numbers:
            day, month, year = int(numbers[1]), int(numbers[2]), numbers[3]
        elif words or flipped:
            hit = words or flipped
            day, name = (int(hit[1]), hit[2]) if words else (int(hit[2]), hit[1])
            month = next((i + 1 for i, m in enumerate(MONTHS) if name.startswith(m.casefold())), 0)
            if not month:
                raise ValueError(name)
            year = hit[3]
        else:
            raise ValueError(text)
        found = date(int(year) if year else today.year, month, day)
        return found if year or found >= today else date(today.year + 1, month, day)
    except ValueError as error:
        raise ToolError(f'"{str(value)[:40]}" is not a {what} I can read. Give it as YYYY-MM-DD.') from error


def country_code(value: object) -> str:
    text = _plain(value or "IN")
    if text in COUNTRY_WORDS:
        return COUNTRY_WORDS[text]
    for module, names in COUNTRIES.items():
        codes = [name for name in names[1:] if len(name) == 2]
        if codes and text in {module.replace("_", " "), *(name.casefold() for name in names[1:])}:
            return codes[0]
    raise ToolError(f'I have no holiday calendar for "{str(value)[:60]}". Ask for the list of countries.')


def _entity(code: str):
    return getattr(holidays, code)


def country_name(code: str) -> str:
    for module, names in COUNTRIES.items():
        if code in names[1:]:
            small = {"and", "of", "the"}
            words = module.split("_")
            return " ".join(w if w in small and i else w.capitalize() for i, w in enumerate(words))
    return code


def state_names(code: str) -> dict[str, str]:
    """{code: name} of a country's states; the first plain-letter alias is the name."""
    cls = _entity(code)
    out: dict[str, str] = {sub: sub for sub in getattr(cls, "subdivisions", ())}
    for alias, sub in getattr(cls, "subdivisions_aliases", {}).items():
        if out.get(sub) == sub and len(alias) > 2:
            out[sub] = alias
    return out


def state_code(country: str, value: object, *, strict: bool = True) -> str | None:
    text = _plain(value)
    if not text:
        return None
    names = state_names(country)
    cls = _entity(country)
    for sub in names:
        if text == sub.casefold():
            return sub
    for alias, sub in getattr(cls, "subdivisions_aliases", {}).items():
        if text == _plain(alias):
            return sub
    if country == "IN":
        if text in STATE_WORDS:
            return STATE_WORDS[text]
        first = text.split(",")[0].strip()
        if first in HINDI_TOWNS:
            return HINDI_TOWNS[first]
        for sub, towns in CITY_STATE.items():
            if first in towns.split():
                return sub
    if not strict:
        return None
    known = ", ".join(sorted(names.values())) if names else "none"
    raise ToolError(f'"{str(value)[:60]}" is not a state I know in {country_name(country)}. Known: {known}.'[:900])


def language_for(cls: object, value: object) -> str | None:
    """The package's own language code for "hi", "hindi" or a locale such as "hi-IN"; None keeps the default."""
    text = _fold(value).replace("-", "_")
    if not text:
        return None
    named = {"hindi": "hi", "हिंदी": "hi", "हिन्दी": "hi", "english": "en", "gujarati": "gu", "marathi": "mr",
             "bengali": "bn", "bangla": "bn", "tamil": "ta", "telugu": "te", "punjabi": "pa", "kannada": "kn",
             "malayalam": "ml", "odia": "or", "assamese": "as", "urdu": "ur"}.get(text, text)  # fmt: skip
    have = tuple(getattr(cls, "supported_languages", ()) or ())
    lowered = {code.casefold(): code for code in have}
    if named in lowered:
        return lowered[named]
    short = named.split("_")[0]
    if short in lowered:
        return lowered[short]
    return next((code for low, code in lowered.items() if low.startswith(short + "_")), None)


class Calendar:
    """One country's calendar for the years asked, in the asked language and in English."""

    def __init__(self, req: dict, years: range | list[int]) -> None:
        self.code = country_code(req.get("country"))
        cls = _entity(self.code)
        low, high = int(getattr(cls, "start_year", 1900) or 1900), int(getattr(cls, "end_year", 2100) or 2100)
        years = list(years)
        if min(years) < low or max(years) > high:
            raise ToolError(f"The calendar of {country_name(self.code)} covers {low} to {high}.")
        said = req.get("state")
        everywhere = _plain(said) in ALL_STATES
        said = None if everywhere else said
        self.state = state_code(self.code, said) if said else None
        if not said and not everywhere and self.code == "IN" and req.get("home"):
            self.state = state_code("IN", req.get("home"), strict=False)
        self.state_name = state_names(self.code).get(self.state, self.state) if self.state else None
        self.where = f"{self.state_name}, {country_name(self.code)}" if self.state else country_name(self.code)
        optional = tuple(cat for cat in getattr(cls, "supported_categories", ()) if cat == "optional")
        english = language_for(cls, "en_IN" if self.code == "IN" else "en")
        self.language = language_for(cls, req.get("language")) or english or getattr(cls, "default_language", None)
        self.asked_language = str(req.get("language") or "")

        self.gap = ""

        def build(language: str | None, categories: tuple[str, ...] | None):
            args = {"years": years, "language": language}
            if categories:
                args["categories"] = categories
            calendar, gap = _build(holidays.country_holidays, self.code, subdiv=self.state, **args)
            self.gap = self.gap or gap
            return calendar

        self.main = build(self.language, None)
        self.english = self.main if self.language == english else build(english, None)
        self.optional = build(self.language, optional) if optional and req.get("optional") else {}
        self.optional_english = build(english, optional) if self.optional else {}
        self.weekend = weekend_of(req, self.main)

    def rows(self, start: date, end: date) -> list[dict]:
        out = []
        for source, english, kind in (
            (self.main, self.english, "public"),
            (self.optional, self.optional_english, "optional"),
        ):
            for day in sorted(source):
                if start <= day <= end and not (kind == "optional" and day in self.main):
                    out.append(self.row(day, source[day], english.get(day, ""), kind))
        return sorted(out, key=lambda row: (row["date"], row["kind"]))

    def row(self, day: date, name: str, english: str, kind: str) -> dict:
        # Two holidays on one day come joined with "; ", which is what separates the days in an answer.
        name, english = name.replace("; ", " / "), english.replace("; ", " / ")
        row = {"date": day.isoformat(), "day": DAYS[day.weekday()], "text": day_text(day), "name": name, "kind": kind,
               "weekend": day.weekday() in self.weekend}  # fmt: skip
        if english and english != name:
            row["english"] = english
        if MOON.search(f"{english} {name}"):
            row["mayMove"] = True
        return row

    def facts(self) -> dict:
        out = {"country": self.code, "place": self.where, "language": self.language}
        if self.gap:
            out["gap"] = self.gap
        if self.state:
            out["state"] = self.state
        return out

    def notes(self, rows: list[dict]) -> str:
        bits = [self.gap] if self.gap else []
        if any(row.get("mayMove") for row in rows):
            bits.append("Dates that follow the moon (Eid, Muharram, Milad) can move by a day.")
        if self.code == "IN":
            bits.append(
                "Offices, banks and schools choose from their own list: check the official one for a paid day off."
            )
            if not self.state:
                bits.append("Only all-India holidays are shown; name your state for its own.")
        return " ".join(bits)


def weekend_of(req: dict, calendar: object) -> set[int]:
    said = str(req.get("weekend") or "")
    if said:
        if said not in WEEKENDS:
            raise ToolError("The weekend is one of sat_sun, sun, fri_sat, fri or none.")
        return WEEKENDS[said]
    own = getattr(calendar, "weekend", None)
    return set(own) if own else {5, 6}


def names_text(rows: list[dict], limit: int = 40) -> str:
    def one(row: dict) -> str:
        return f"{row['text']}: {row['name']}{' (optional)' if row['kind'] == 'optional' else ''}"

    shown = "; ".join(one(row) for row in rows[:limit])
    return shown + (f"; and {len(rows) - limit} more" if len(rows) > limit else "")


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else many or one + 's'}"


def whole(value: object, low: int, high: int, otherwise: int) -> int:
    try:
        return min(high, max(low, int(value)))  # type: ignore[call-overload]
    except (TypeError, ValueError):
        return otherwise


def op_list(req: dict, today: date) -> dict:
    year = whole(req.get("year"), 1, 9999, today.year)
    month = req.get("month")
    start, end = date(year, 1, 1), date(year, 12, 31)
    when = str(year)
    if month is not None:
        start = date(year, whole(month, 1, 12, 1), 1)
        end = (start + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        when = f"{MONTHS[start.month - 1]} {year}"
    cal = Calendar(req, [year])
    rows = cal.rows(start, end)
    head = f"{cal.where} has {plural(len(rows), 'holiday')} in {when}"
    return {
        **cal.facts(),
        "year": year,
        "count": len(rows),
        "holidays": rows,
        "answer": f"{head}: {names_text(rows)}." if rows else f"{cal.where} has no holiday in {when}.",
        "notice": cal.notes(rows),
    }


def op_next(req: dict, today: date) -> dict:
    count = whole(req.get("count"), 1, 20, 3)
    after = read_date(req.get("after"), today) if req.get("after") else today
    # A few calendars end this year; the next one is asked only when it exists.
    code = country_code(req.get("country"))
    last = int(getattr(_entity(code), "end_year", 2100) or 2100)
    cal = Calendar(req, [y for y in (after.year, after.year + 1) if y <= last] or [after.year])
    rows = cal.rows(after, date(after.year + 1, 12, 31))[:count]
    for row in rows:
        row["inDays"] = (date.fromisoformat(row["date"]) - today).days

    def wait(row: dict) -> str:
        n = row["inDays"]
        return "today" if n == 0 else "tomorrow" if n == 1 else f"in {n} days" if n > 1 else f"{-n} days ago"

    if not rows:
        none = f"No later holiday is listed for {cal.where}."
        return {**cal.facts(), "count": 0, "holidays": [], "answer": none, "notice": cal.notes([])}
    first = rows[0]
    rest = f" Then {names_text(rows[1:])}." if len(rows) > 1 else ""
    on_weekend = " It falls on a weekend." if first["weekend"] else ""
    return {
        **cal.facts(),
        "count": len(rows),
        "holidays": rows,
        "answer": f"Next holiday in {cal.where}: {first['name']}, {first['text']} ({wait(first)}).{on_weekend}{rest}",
        "notice": cal.notes(rows),
    }


def op_is_holiday(req: dict, today: date) -> dict:
    day = read_date(req.get("date") or "today", today)
    cal = Calendar({**req, "optional": True}, [day.year])
    rows = cal.rows(day, day)
    public = [row for row in rows if row["kind"] == "public"]
    weekend = day.weekday() in cal.weekend
    if public:
        text = f"Yes, {day_text(day)} is a holiday in {cal.where}: {public[0]['name']}."
    elif rows:
        text = (
            f"{day_text(day)} is an optional (restricted) holiday in {cal.where}: {rows[0]['name']}. "
            "Most offices stay open."
        )
    elif weekend:
        text = f"{day_text(day)} is a weekend day, not a public holiday in {cal.where}."
    else:
        text = f"No, {day_text(day)} is a working day in {cal.where}."
    return {
        **cal.facts(),
        "date": day.isoformat(),
        "holiday": bool(public),
        "optional": bool(rows and not public),
        "weekend": weekend,
        "dayOff": bool(public) or weekend,
        "holidays": rows,
        "answer": text,
        "notice": cal.notes(rows),
    }


def op_long_weekends(req: dict, today: date) -> dict:
    year = whole(req.get("year"), 1, 9999, today.year)
    leave = whole(req.get("leaveDays"), 0, 3, 1)
    cal = Calendar(req, [year])
    if not cal.weekend:
        raise ToolError("A long weekend needs a weekend: choose sat_sun, sun, fri_sat or fri.")
    # Only from today on for the running year, unless the whole year is asked for.
    start = today if year == today.year and not req.get("wholeYear") else date(year, 1, 1)
    end = date(year, 12, 31)
    names = {day: name for day, name in cal.main.items()}
    need = 3 if len(cal.weekend) > 1 else 2

    def off(day: date) -> bool:
        return day.weekday() in cal.weekend or day in names

    def grow(day: date) -> tuple[date, date]:
        first = last = day
        while off(first - timedelta(days=1)):
            first -= timedelta(days=1)
        while off(last + timedelta(days=1)):
            last += timedelta(days=1)
        return first, last

    out: list[dict] = []
    seen: set[tuple[date, date]] = set()

    def add(first: date, last: date, leaves: list[date]) -> None:
        length = (last - first).days + 1
        inside = [day for day in sorted(names) if first <= day <= last]
        # A run needs a holiday on a working weekday, or it is only a weekend.
        if (first, last) in seen or length < need or not any(day.weekday() not in cal.weekend for day in inside):
            return
        if length < need + len(leaves):
            return
        seen.add((first, last))
        rows = [cal.row(day, cal.main[day], cal.english.get(day, ""), "public") for day in inside]
        out.append({
            "from": first.isoformat(), "to": last.isoformat(), "days": length,
            "text": f"{day_text(first)} to {day_text(last)}", "leave": [day.isoformat() for day in leaves],
            "leaveText": [day_text(day) for day in leaves], "holidays": [row["name"] for row in rows],
            **({"mayMove": True} if any(row.get("mayMove") for row in rows) else {}),
        })  # fmt: skip

    for day in sorted(names):
        if day.weekday() in cal.weekend:
            continue
        first, last = grow(day)
        if last < start or first > end:
            continue
        add(first, last, [])
        # Bridge the working days up to the next free run, on either side.
        for step in (1, -1):
            edge = last if step == 1 else first
            gap: list[date] = []
            probe = edge + timedelta(days=step)
            while len(gap) <= leave and not off(probe):
                gap.append(probe)
                probe += timedelta(days=step)
            if gap and len(gap) <= leave and (min(gap) >= start):
                far = grow(probe)
                add(min(first, far[0]), max(last, far[1]), sorted(gap))
    out.sort(key=lambda row: (row["from"], len(row["leave"])))
    free = [row for row in out if not row["leave"]]
    bridged = [row for row in out if row["leave"]]

    def line(row: dict) -> str:
        extra = f", with leave on {', '.join(row['leaveText'])}" if row["leave"] else ""
        return f"{row['text']} ({row['days']} days, {', '.join(row['holidays'])}{extra})"

    since = " from today" if start == today else ""
    parts = [
        f"{cal.where}, {year}{since}: {plural(len(free), 'long weekend')} without leave"
        + (f": {'; '.join(line(row) for row in free[:12])}." if free else "."),
        f"With up to {plural(leave, 'leave day')}: {'; '.join(line(row) for row in bridged[:10])}." if bridged else "",
    ]
    return {
        **cal.facts(),
        "year": year,
        "count": len(out),
        "longWeekends": out,
        "answer": " ".join(part for part in parts if part),
        "notice": cal.notes(cal.rows(date(year, 1, 1), end)),
    }


def market_codes() -> dict[str, str]:
    """Every exchange this version of the package has: {name or code, folded: the code to ask with}."""
    out = {}
    for module, names in FINANCIAL.items():
        code = next((name for name in names[1:] if name.isupper()), names[-1])
        for name in (module.replace("_", " "), *names[1:]):
            out[name.casefold()] = name if name.isupper() else code
    return out


def market_name(code: str) -> str:
    for module, names in FINANCIAL.items():
        if code in names[1:]:
            return re.sub(r"\b(Of|And|Y|De)\b", lambda hit: hit[0].lower(), module.replace("_", " ").title())
    return code


def op_market_holidays(req: dict, today: date) -> dict:
    said = _fold(req.get("market") or "NSE")
    known = market_codes()
    code = MARKET_WORDS.get(said) or known.get(said)
    if not code or code.casefold() not in known:
        some = ", ".join(sorted({name for names in FINANCIAL.values() for name in names[2:3]}))
        raise ToolError(f'"{str(req.get("market"))[:40]}" has no calendar here. Known exchanges: {some}.'[:900])
    year = whole(req.get("year"), 1, 9999, today.year)
    cls_low, cls_high = 1900, 2100
    calendar, gap = _build(holidays.financial_holidays, code, years=[year])
    cls_low = int(getattr(calendar, "start_year", cls_low) or cls_low)
    cls_high = int(getattr(calendar, "end_year", cls_high) or cls_high)
    if not cls_low <= year <= cls_high:
        raise ToolError(f"The calendar of {market_name(code)} covers {cls_low} to {cls_high}.")
    rows = [
        {"date": day.isoformat(), "day": DAYS[day.weekday()], "text": day_text(day), "name": calendar[day],
         "kind": "public", **({"mayMove": True} if MOON.search(calendar[day]) else {})}
        for day in sorted(calendar)
    ]  # fmt: skip
    indian = code in {"XNSE", "NSE", "XBOM", "BSE"}
    if indian and not any("Diwali" in row["name"] for row in rows):
        gap = "The festival dates of this year are not in the calendar yet, so the list is not complete."
    left = [row for row in rows if row["date"] >= today.isoformat()]
    # The exchange's own status today, when the asked year is this one.
    closed_today = None
    if year == today.year:
        closed_today = today.weekday() in (set(getattr(calendar, "weekend", None) or {5, 6})) or today in calendar
    name = market_name(code)
    answer = f"{name} lists no holiday in {year}."
    if rows:
        answer = f"{name}: {plural(len(rows), 'holiday')} in {year}: {names_text(rows)}."
    if year == today.year and rows:
        answer += f" Next: {left[0]['text']}, {left[0]['name']}." if left else " None is left this year."
    if closed_today:
        answer += " It is closed today."
    return {
        "market": code,
        "name": name,
        "year": year,
        "count": len(rows),
        "holidays": rows,
        **({} if closed_today is None else {"closedToday": closed_today}),
        "answer": answer,
        "notice": (
            (f"{gap} " if gap else "")
            + "Moon-based days are estimates and the exchange may change a day by circular. "
            + ("NSE and BSE also hold a short Muhurat session on Diwali. " if indian else "")
            + "Check the exchange's own list before you rely on it."
        ),
    }


def working_calendar(req: dict, first: date, last: date) -> Calendar:
    return Calendar(req, range(first.year, last.year + 1))


def is_work(cal: Calendar, day: date) -> bool:
    return day.weekday() not in cal.weekend and day not in cal.main


def op_workdays_between(req: dict, today: date) -> dict:
    first = read_date(req.get("from"), today, "first date")
    last = read_date(req.get("to"), today, "last date")
    if last < first:
        first, last = last, first
    if (last - first).days > MAX_SPAN_DAYS:
        raise ToolError("Give a span of at most 20 years.")
    cal = working_calendar(req, first, last)
    work = weekend = 0
    skipped: list[dict] = []
    day = first
    while day <= last:
        if day.weekday() in cal.weekend:
            weekend += 1
        elif day in cal.main:
            skipped.append(cal.row(day, cal.main[day], cal.english.get(day, ""), "public"))
        else:
            work += 1
        day += timedelta(days=1)
    total = (last - first).days + 1
    text = (
        f"{plural(work, 'working day')} from {day_text(first)} to {day_text(last)}, both days counted: "
        f"{plural(total, 'day')} less {plural(weekend, 'weekend day')} and {plural(len(skipped), 'holiday')} "
        f"in {cal.where}."
    )
    if skipped:
        text += f" Holidays: {names_text(skipped, 12)}."
    return {
        **cal.facts(),
        "from": first.isoformat(),
        "to": last.isoformat(),
        "workdays": work,
        "days": total,
        "weekendDays": weekend,
        "holidays": skipped,
        "answer": text,
        "notice": cal.notes(skipped),
    }


def op_add_workdays(req: dict, today: date) -> dict:
    start = read_date(req.get("from") or "today", today, "start date")
    try:
        days = int(req.get("days"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        raise ToolError("Say how many working days to add (a minus number goes back).") from None
    if not -2500 <= days <= 2500:
        raise ToolError("Give at most 2500 working days.")
    if days == 0:
        raise ToolError("Say how many working days to add, for example 10.")
    # 2500 working days with every weekend and holiday stay under 11 years.
    span = timedelta(days=abs(days) * 2 + 60)
    far = start + span if days > 0 else start - span
    cal = working_calendar(req, min(start, far), max(start, far))
    step = timedelta(days=1 if days > 0 else -1)
    day, left, skipped = start, abs(days), []
    while left:
        day += step
        if is_work(cal, day):
            left -= 1
        elif day.weekday() not in cal.weekend:
            skipped.append(cal.row(day, cal.main[day], cal.english.get(day, ""), "public"))
    word = "after" if days > 0 else "before"
    text = (
        f"{plural(abs(days), 'working day')} {word} {day_text(start)} is {day_text(day)} in {cal.where} "
        "(the start day is not counted)."
    )
    if skipped:
        text += f" Holidays skipped: {names_text(sorted(skipped, key=lambda row: row['date']), 12)}."
    return {
        **cal.facts(),
        "from": start.isoformat(),
        "days": days,
        "date": day.isoformat(),
        "calendarDays": abs((day - start).days),
        "holidays": skipped,
        "answer": text,
        "notice": cal.notes(skipped),
    }


def op_countries(req: dict, _today: date) -> dict:
    query = _plain(req.get("query") or "")
    rows = []
    for code in holidays.list_supported_countries(include_aliases=False):
        name = country_name(code)
        states = state_names(code)
        rows.append({"code": code, "name": name, "states": len(states)})
    rows.sort(key=lambda row: row["name"])
    markets = sorted(
        (
            {"code": next((n for n in names[1:] if n.isupper()), names[-1]), "name": market_name(names[-1])}
            for names in FINANCIAL.values()
        ),
        key=lambda row: row["name"],
    )
    total = len(rows)
    if not query:
        return {
            "count": total,
            "countries": rows,
            "markets": markets,
            "answer": f"I have holiday calendars for {total} countries and territories and {len(markets)} "
            "stock exchanges and central banks. Name one to see its states.",
        }
    try:
        code = country_code(query)
    except ToolError:
        hits = [row for row in rows if query in _plain(row["name"])]
        found = [row for row in markets if query in _plain(row["name"]) or query == row["code"].casefold()]
        if not hits and not found:
            raise
        return {
            "count": len(hits),
            "countries": hits,
            "markets": found,
            "answer": "Found: " + ", ".join(f"{row['name']} ({row['code']})" for row in [*hits, *found]) + ".",
        }
    states = [{"code": key, "name": name} for key, name in sorted(state_names(code).items(), key=lambda pair: pair[1])]
    languages = list(getattr(_entity(code), "supported_languages", ()) or ())
    regions = "one calendar for the whole country."
    if states:
        regions = f"{len(states)} states or regions: {', '.join(row['name'] for row in states)}."
    return {
        "count": 1,
        "countries": [{"code": code, "name": country_name(code), "states": len(states)}],
        "states": states,
        "languages": languages,
        "answer": f"{country_name(code)} ({code}): "
        + regions
        + (f" Names in {', '.join(languages)}." if languages else ""),
    }


OPS = {
    "list": op_list,
    "next": op_next,
    "is_holiday": op_is_holiday,
    "long_weekends": op_long_weekends,
    "market_holidays": op_market_holidays,
    "workdays_between": op_workdays_between,
    "add_workdays": op_add_workdays,
    "countries": op_countries,
}


def handle(req: dict) -> dict:
    op = str((req or {}).get("op") or "")
    fn = OPS.get(op)
    if not fn:
        return {"ok": False, "error": f"Unknown holidays op {op}."}
    if not HAVE_HOLIDAYS:
        return {
            "ok": False,
            "needsPython": True,
            "missingPackage": "holidays",
            "error": "The Python package holidays is not installed. "
            "Run Setup, or repair Python in Doctor, then try again.",
        }
    try:
        today = date.fromisoformat(str(req.get("today") or ""))
    except ValueError:
        return {"ok": False, "error": "The desktop did not say what day it is."}
    try:
        answer = fn(req, today)
    except ToolError as error:
        return {"ok": False, "error": str(error), **error.extra}
    except (NotImplementedError, OverflowError, ValueError) as error:
        return {"ok": False, "error": str(error)[:300]}
    # Outside the known years a missing holiday proves nothing, and the answer itself has to say so.
    if answer.get("gap"):
        answer["answer"] = f"{answer['answer']} {answer['gap']}"
    return {
        "ok": True,
        **{key: value for key, value in answer.items() if value != ""},
        "engineVersion": holidays.__version__,
    }


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError as error:
        print(json.dumps({"ok": False, "error": f"Bad request: {error}"}))
        return 1
    sys.stdout.write(json.dumps(handle(req), ensure_ascii=True))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
