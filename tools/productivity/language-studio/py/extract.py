"""FRIDAY · tools/productivity/language-studio · py/extract.py

Text out of an office or PDF file with markitdown (MIT, in the kernel environment), for summarising.
JSON in on stdin: {"path", "maxChars"}; JSON out on stdout (ASCII-escaped).
"""

from __future__ import annotations

import json
import sys


def extract(path: str, max_chars: int) -> dict:
    try:
        from markitdown import MarkItDown
    except ImportError:
        return {
            "ok": False,
            "needsPython": True,
            "error": "markitdown is missing. Run Setup or Doctor to repair FRIDAY's Python.",
        }
    try:
        result = MarkItDown(enable_plugins=False).convert(path)
    except Exception as exc:  # noqa: BLE001 - the reason is reported to the owner
        return {"ok": False, "error": f"Could not read the file: {exc}"}
    text = str(getattr(result, "text_content", "") or "")
    return {"ok": True, "text": text[:max_chars], "truncated": len(text) > max_chars}


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        payload = {}
    if not isinstance(payload, dict) or not payload.get("path"):
        sys.stdout.write(json.dumps({"ok": False, "error": "path is required"}))
        return
    sys.stdout.write(json.dumps(extract(str(payload["path"]), int(payload.get("maxChars") or 60000))))


if __name__ == "__main__":
    main()
