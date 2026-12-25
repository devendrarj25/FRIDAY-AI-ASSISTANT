"""FRIDAY · privacy / data-egress authority inside the kernel.

The desktop already owns the privacy decision (``electron/privacy-firewall.cjs``).
This module is NOT a second authority: it is the same two-tier rule set, mirrored
in Python, so that every request that leaves the kernel — chat, planner, agent,
companion/phone, skill-forge ``chat.complete`` — passes the identical final check
before any HTTP call is made.

TWO TIERS (deliberate, same as the desktop):

  1. SENSITIVE — credentials, named passwords/secrets, PIN/passcode/OTP,
     financial or identity numbers. Always ask. No remembered grant.
  2. EVERYTHING ELSE to a provider the owner already connected — sent
     automatically. Local inference is never gated.

Pure logic only (no I/O, no httpx) so it can be unit tested on its own.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import unicodedata
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import urlsplit

import local_engines

LEVELS = ("sensitive", "private", "internal", "public")
SENSITIVE = "sensitive"
WAY_FORWARD = "Remove it from the message, or run this turn on a local model."
# System messages that router.py builds from the owner's own words.
OWNER_TEXT_SYSTEM_PREFIXES = ("Relevant memory:", "Earlier in this same conversation")


def luhn_ok(digits: str) -> bool:
    value = str(digits or "")
    if not re.fullmatch(r"\d{13,19}", value):
        return False
    total = 0
    alt = False
    for ch in reversed(value):
        n = ord(ch) - 48
        if alt:
            n *= 2
            if n > 9:
                n -= 9
        total += n
        alt = not alt
    return total % 10 == 0


def _looks_like_phone(raw: str) -> bool:
    token = str(raw or "").strip()
    if token.startswith("+"):
        return True
    if re.fullmatch(r"\d{1,3}[ -]\d{5}[ -]\d{5}", token):
        return True
    if re.fullmatch(r"\d{3}[ -]\d{3}[ -]\d{4}", token):
        return True
    if re.fullmatch(r"\(\d{3}\)\s*\d{3}[ -]\d{4}", token):
        return True
    return False


def _looks_like_epoch(digits: str) -> bool:
    if len(digits) != 13:
        return False
    try:
        n = int(digits)
    except ValueError:
        return False
    return 1_000_000_000_000 <= n <= 4_102_444_800_000


def financial_identity_hit(text: str) -> bool:
    """Same rule as electron/privacy-firewall.cjs financialIdentityHit."""
    value = str(text or "")
    if re.search(r"\b[A-Z]{5}\d{4}[A-Z]\b", value, re.I):
        return True
    if re.search(r"\b\d{4}[ -]\d{4}[ -]\d{4}\b", value):
        return True
    if re.search(r"\b\d{3}-\d{2}-\d{4}\b", value):
        return True
    if re.search(
        r"\b(?:aadhaar|aadhar)\b[\s:#-]*(?:number|no\.?)?[\s:#-]*\d(?:[ -]?\d){11}\b",
        value,
        re.I,
    ):
        return True
    if re.search(
        r"\b(?:ssn|social security)\b[\s:#-]*(?:number|no\.?)?[\s:#-]*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b",
        value,
        re.I,
    ):
        return True
    passport = re.search(
        r"\bpassport\b[\s:#-]*(?:number|no\.?)?[\s:#-]*([A-Z0-9][A-Z0-9-]{5,14})",
        value,
        re.I,
    )
    if passport and re.search(r"\d", passport.group(1)):
        return True
    cleaned = re.sub(
        r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
        " ",
        value,
        flags=re.I,
    )
    for match in re.finditer(r"(?<![A-Za-z0-9+])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9])", cleaned):
        raw = match.group(0)
        if _looks_like_phone(raw):
            continue
        digits = re.sub(r"\D", "", raw)
        if len(digits) < 13 or len(digits) > 19:
            continue
        if _looks_like_epoch(digits):
            continue
        if luhn_ok(digits):
            return True
    return False


# The SENSITIVE text markers are ONE table, ``config/sensitive-markers.json``, shared with
# electron/privacy-firewall.cjs and src/lib/friday/brain/memory-policy.ts (English, Hindi and Hinglish).
# This file keeps no copy. If the table cannot be read, nothing is sent: the loader fails closed.
_MARKERS_PATH = Path(__file__).resolve().parents[1] / "config" / "sensitive-markers.json"
MARKERS_MISSING_LABEL = "the sensitive-marker table could not be loaded"


_FAIL_CLOSED: tuple[dict[str, Any], ...] = (
    {
        "level": "sensitive",
        "label": MARKERS_MISSING_LABEL,
        "test": lambda text: bool(str(text).strip()),
    },
)


def _build_normaliser(spec: dict[str, Any]) -> Callable[[Any], str]:
    """The ``normalise`` section of the table: speech-to-text spellings ("O T P", a Devanagari
    digit, "pass word") fold into plain text. The renderer and the desktop firewall run the same
    steps in the same order; the character classes live in the table only."""
    dropped = {int(code, 16) for code in spec["dropChars"]}
    digits = [(int(lo, 16), int(hi, 16)) for lo, hi in spec["digitRanges"]]
    form = cast("Literal['NFC', 'NFD', 'NFKC', 'NFKD']", spec["form"])
    sep = str(spec["separators"])
    separators = re.compile(f"[{sep}]+")
    runs = []
    for unit in spec["units"]:
        one = f"[{unit['letter']}]" + (f"[{unit['marks']}]*" if unit["marks"] else "")
        guard = unit["guard"]
        runs.append(re.compile(f"(?<![{guard}]){one}(?:[{sep}]+{one}(?![{guard}])){{{int(spec['minRun']) - 1},}}"))
    pairs = [
        (re.compile(f"(?<![{p['guard']}])" + f"[{sep}]+".join(p["parts"]) + f"(?![{p['guard']}])"), "".join(p["parts"]))
        for p in spec["joinPairs"]
    ]
    lower = bool(spec["lowercase"])

    def fold_char(ch: str) -> str:
        code = ord(ch)
        if code in dropped:
            return ""
        for lo, hi in digits:
            if lo <= code <= hi:
                return str(code - lo)
        return ch

    def normalise(text: Any) -> str:
        out = unicodedata.normalize(form, text if isinstance(text, str) else "")
        out = "".join(fold_char(ch) for ch in out)
        if lower:
            out = out.lower()
        for run in runs:
            out = run.sub(lambda m: separators.sub("", m.group(0)), out)
        for pair, joined in pairs:
            out = pair.sub(joined, out)
        return out

    return normalise


def _load_normaliser(path: Path) -> Callable[[Any], str] | None:
    try:
        return _build_normaliser(json.loads(path.read_text(encoding="utf-8"))["normalise"])
    except (OSError, ValueError, KeyError, TypeError, re.error):
        return None


_PLACEHOLDER = re.compile(r"\{\{([\w.]+)\}\}")
_PLAIN_WORD = re.compile(r"[\w\u0900-\u097f]+")


def _expand_pattern(pattern: str, table: dict[str, Any]) -> str:
    """Fill each {{name}} of a row pattern: {{words.list}} is a word list joined with |, any other name a
    piece from ``fragments``. An unknown name or a word that is not a plain word raises, so the loader fails closed."""
    parts: dict[str, str] = dict(table.get("fragments", {}))
    for name, words in table.get("words", {}).items():
        if not all(_PLAIN_WORD.fullmatch(word) for word in words):
            raise ValueError(f"not a plain word in {name}")
        parts[f"words.{name}"] = "|".join(words)
    text = pattern
    for _ in range(8):
        if "{{" not in text:
            return text
        text = _PLACEHOLDER.sub(lambda match: parts[match.group(1)], text)
    raise ValueError("fragments nest too deep")


def _load_markers(path: Path) -> tuple[dict[str, Any], ...]:
    try:
        table = json.loads(path.read_text(encoding="utf-8"))
        rows = table["markers"]
        signals = tuple(
            {
                "level": "sensitive",
                "label": str(row["label"]),
                "re": re.compile(
                    _expand_pattern(str(row["pattern"]), table), re.I if "i" in str(row.get("flags", "")) else 0
                ),
                "folded": True,
            }
            for row in rows
        )
        if signals:
            return signals
    except (OSError, ValueError, KeyError, TypeError, re.error):
        pass
    return _FAIL_CLOSED


_NORMALISER = _load_normaliser(_MARKERS_PATH)
# A table without a usable normalise section stops everything, like a table that cannot be read.
_MARKER_SIGNALS = _load_markers(_MARKERS_PATH) if _NORMALISER else _FAIL_CLOSED
MARKERS_LOADED = _MARKER_SIGNALS[0]["label"] != MARKERS_MISSING_LABEL


def normalise_text(text: Any) -> str:
    """The text the markers are matched against, besides the raw text."""
    return _NORMALISER(text) if _NORMALISER else (text if isinstance(text, str) else "")


# Same signals, same order, as electron/privacy-firewall.cjs.
SIGNALS: tuple[dict[str, Any], ...] = (
    *_MARKER_SIGNALS,
    {
        "level": "sensitive",
        "label": "financial or identity number",
        "test": financial_identity_hit,
        "folded": True,
    },
    {
        "level": "private",
        "label": "a personal contact detail",
        "re": re.compile(r"\b[\w.+-]{1,64}@[\w-]{1,63}\.[\w.]{2,255}\b|\b\+?\d{1,3}[ -]?\d{5}[ -]?\d{5}\b"),
    },
    {
        "level": "private",
        "label": "a path or file from this PC",
        "re": re.compile(r"\b[A-Za-z]:\\[^\s\"']+|(?:^|\s)/(?:home|users|mnt|etc)/[^\s\"']+", re.I),
    },
    {
        "level": "internal",
        "label": "FRIDAY's own source or configuration",
        "re": re.compile(r"\b(electron/|src/lib/friday|kernel/|package\.json|\.env\b|FRIDAY_ROOT)\b", re.I),
    },
    {
        "level": "internal",
        "label": "machine or network detail",
        "re": re.compile(
            r"\b(hostname|localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|process\.env)\b",
            re.I,
        ),
    },
)

# The same local kinds the JS firewalls use: both read kernel/local_engines.json.
LOCAL_KINDS = set(local_engines.LOCAL_KINDS)


class PrivacyBlocked(RuntimeError):
    """Raised at the provider boundary when data may not leave this PC."""


def _safe_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value)
    except Exception:  # noqa: BLE001 — classifier must never throw
        return ""


# A secret named by a key whose value is a quoted text ("password":"x", dbPassword = 'x'): the marks between the two
# hide it from the markers. The same as NAMED_VALUE in electron/privacy-firewall.cjs.
_NAMED_VALUE = re.compile(
    r"""(password|passwd|passcode|secret|api[_-]?key|access[_-]?token|private[_-]?key)["']?\s*[:=]\s*["'](?![<$%{(\[])(?=[^"'\s]{4,})""",
    re.I,
)
_JSON_ESCAPE = re.compile(r"""\\(?:u([0-9a-fA-F]{4})|(.))""", re.S)
_JSON_LETTERS = {"n": "\n", "r": "\r", "t": "\t", "b": " ", "f": "\f"}


def _readings(text: str) -> list[str]:
    """The text itself, then what it says where it is JSON: a tool's answer is read as JSON, in which a line break is
    the two characters ``\\n``, so ``note\\npassword: x`` would hide the start of the word. Up to three layers."""

    def plain(match: re.Match[str]) -> str:
        code, letter = match.groups()
        return chr(int(code, 16)) if code else _JSON_LETTERS.get(letter, letter)

    out = [text]
    for _ in range(3):
        if not re.search(r"""\\(?:[nrtbf"]|u[0-9a-fA-F]{4})""", out[-1]):
            break
        out.append(_JSON_ESCAPE.sub(plain, out[-1]))
    named = _NAMED_VALUE.sub(lambda match: f" {match.group(1).replace('_', ' ')}: ", out[-1])
    return out if named == out[-1] else [*out, named]


def classify(content: Any) -> dict[str, Any]:
    text = content if isinstance(content, str) else _safe_text(content)
    if not str(text).strip():
        return {"level": "public", "reasons": [], "sample": 0}
    reasons: list[str] = []
    rank = LEVELS.index("public")
    plain = _readings(text)
    every = list(dict.fromkeys(form for reading in plain for form in (reading, normalise_text(reading))))
    for signal in SIGNALS:
        tester = signal.get("test")
        forms = every if signal.get("folded") else plain
        hit = any(tester(form) if callable(tester) else bool(signal["re"].search(form)) for form in forms)
        if not hit:
            continue
        reasons.append(signal["label"])
        rank = min(rank, LEVELS.index(signal["level"]))
    return {"level": LEVELS[rank], "reasons": reasons, "sample": len(text)}


def _host_of(value: Any) -> str:
    """The lower-case host of an endpoint or a bare ``host[:port]``; empty when there is none."""
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        return (urlsplit(text if "://" in text else f"http://{text}").hostname or "").lower()
    except ValueError:
        return ""


def trusted_engine_hosts(env: Mapping[str, str] | None = None) -> frozenset[str]:
    """THE locality rule, part 2 (same rule as ``trustedEngineHosts`` in electron/model-access.cjs).

    A model is local only on a loopback host or on a host the OWNER set in this process's
    environment (``OLLAMA_HOST`` and any other ``env`` named in ``local_engines.json``), so a LAN
    engine the owner chose keeps working. The set is read from the environment at each call and from
    nowhere else: never a model row, a renderer message or a kernel RPC.
    """
    source = os.environ if env is None else env
    hosts = {_host_of(source.get(row["env"])) for row in local_engines.ENGINES.values() if row.get("env")}
    return frozenset(h for h in hosts if h)


def is_loopback_endpoint(endpoint: Any) -> bool:
    """True when the URL's host is this PC (localhost or a loopback address) or the owner's engine host.

    The host is parsed, never searched for, so ``http://127.0.0.1.evil.test`` or a loopback
    address in a path, query or user-info is not this machine. See ``trusted_engine_hosts``.
    """
    host = _host_of(endpoint)
    if not host:
        return False
    if host == "localhost" or host in trusted_engine_hosts():
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


def endpoint_of(model: Any) -> str:
    if isinstance(model, dict):
        return str(model.get("endpoint") or "").strip()
    return str(getattr(model, "endpoint", "") or "").strip()


def endpoint_allows_local(model: Any) -> bool:
    """A model with an endpoint is local only when that endpoint is loopback. No endpoint set: the kind decides."""
    endpoint = endpoint_of(model)
    return not endpoint or is_loopback_endpoint(endpoint)


def is_local_kind(model: Any) -> bool:
    options = getattr(model, "options", None)
    if not isinstance(options, dict):
        options = model if isinstance(model, dict) else {}
    kind = str(
        options.get("type")
        or getattr(model, "type", "")
        or getattr(model, "kind", "")
        or (model.get("type") if isinstance(model, dict) else "")
        or ""
    ).lower()
    provider = str(
        options.get("provider")
        or getattr(model, "provider", "")
        or (model.get("provider") if isinstance(model, dict) else "")
        or ""
    ).lower()
    return (kind in LOCAL_KINDS or (not kind and provider in LOCAL_KINDS)) and endpoint_allows_local(model)


def _owner_parts(owner_text: Any) -> list[str]:
    """`ownerText` as clean strings: one string or a list of them; anything else is ignored."""
    items = owner_text if isinstance(owner_text, list) else [owner_text]
    return [item for item in items if isinstance(item, str) and item.strip()]


def user_content(messages: Any, owner_text: Any = None) -> str:
    """Owner-authored turns, plus the system lines that carry the owner's own text.

    The persona and tool lists are FRIDAY's, so they are not classified (a tool called
    ``api key`` must not block every chat). Recalled memory and the shortened gist of the
    conversation are the owner's words in a system message, so they are classified.

    ``owner_text`` is what the owner brought into the turn (an attachment, recalled memory, screen
    text). The desktop sends it apart from the system text so it can be classified without classifying
    FRIDAY's own persona and tool lists; it is only read here, never added to what the model receives.
    """
    parts: list[str] = []
    if isinstance(messages, str):
        parts.append(messages)
    elif isinstance(messages, list):
        for item in messages:
            if not isinstance(item, dict):
                continue
            text = _safe_text(item.get("content"))
            if str(item.get("role") or "") == "system" and not text.startswith(OWNER_TEXT_SYSTEM_PREFIXES):
                continue
            parts.append(text)
    else:
        parts.append(_safe_text(messages))
    parts.extend(_owner_parts(owner_text))
    return "\n".join(parts)


def auto_sendable(*, level: str, connected: bool, external: bool) -> bool:
    return bool(external) and level != SENSITIVE and bool(connected)


def guard_egress(
    model: Any = None,
    content: Any = "",
    destination: str | None = None,
    connected: bool = False,
) -> dict[str, Any]:
    external = (not is_local_kind(model)) or bool(destination)
    classification = classify(content)
    if not external:
        return {
            "external": False,
            "requiresConfirmation": False,
            "autoAllowed": True,
            "classification": classification,
            "reason": "runs locally on this PC — nothing leaves the machine",
        }
    auto = auto_sendable(level=classification["level"], connected=connected, external=external)
    where = destination or getattr(model, "label", None) or getattr(model, "id", None)
    if not where and isinstance(model, dict):
        where = model.get("label") or model.get("id")
    where = where or "an external service"
    reasons = classification["reasons"]
    hard_stop = classification["level"] == SENSITIVE
    triggered = "; ".join(reasons) or "credential-like"
    return {
        "external": True,
        "requiresConfirmation": not auto,
        "autoAllowed": auto,
        "hardStop": hard_stop,
        "classification": classification,
        "reason": (
            f"{classification['level'].upper()} content to {where}, "
            "a provider you already connected — sent automatically"
            if auto
            else (
                f"Blocked: SENSITIVE — {triggered}. {WAY_FORWARD} Nothing was sent to {where}."
                if hard_stop
                else f"data would be sent to {where}, which is not a provider you have connected"
            )
        ),
    }


def describe_block(decision: dict[str, Any], model: Any = None) -> str:
    reason = decision.get("reason")
    if reason:
        return str(reason)
    where = getattr(model, "label", None) or getattr(model, "id", None) or "an external service"
    return f"This data was not sent to {where}."
