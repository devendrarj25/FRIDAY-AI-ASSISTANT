"""FRIDAY · tools/knowledge/knowledge · py/translit.py

Offline transliteration between Devanagari, ITRANS, Harvard-Kyoto and IAST with indic-transliteration
(MIT, in the kernel environment). JSON in on stdin: {"text", "from", "to"}; JSON out on stdout.
"""

from __future__ import annotations

import json
import sys

SCHEMES = {"devanagari": "DEVANAGARI", "itrans": "ITRANS", "hk": "HK", "iast": "IAST"}
MAX_TEXT = 20000


def transliterate(text: str, source: str, target: str) -> dict:
    if source not in SCHEMES or target not in SCHEMES:
        return {"ok": False, "error": f"Scripts are: {', '.join(SCHEMES)}."}
    if not text.strip():
        return {"ok": False, "error": "Give the text to transliterate."}
    if len(text) > MAX_TEXT:
        return {"ok": False, "error": f"Text is longer than {MAX_TEXT} characters."}
    if source == target:
        # The same script in and out is the text itself; it needs no package.
        return {"ok": True, "text": text}
    try:
        from indic_transliteration import sanscript
    except ImportError:
        return {
            "ok": False,
            "needsPython": True,
            "error": "The indic-transliteration package is missing. Run Setup or Doctor to repair FRIDAY's Python.",
        }
    out = sanscript.transliterate(text, getattr(sanscript, SCHEMES[source]), getattr(sanscript, SCHEMES[target]))
    return {"ok": True, "text": out}


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    result = transliterate(str(payload.get("text") or ""), str(payload.get("from") or ""), str(payload.get("to") or ""))
    sys.stdout.write(json.dumps(result))


if __name__ == "__main__":
    main()
