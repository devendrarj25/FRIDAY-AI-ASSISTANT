"""FRIDAY Format Converter helper: a local file as Markdown through markitdown (bundled in the kernel venv).

One JSON request on stdin ({"path": ...}), one JSON answer on stdout. Only local files are read; markitdown's
URL and plugin paths are not used.
"""

from __future__ import annotations

import json
import sys

MAX_CHARS = 500_000


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=True))
    sys.stdout.flush()


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        _emit({"ok": False, "error": "The request was not JSON."})
        return 0
    try:
        from markitdown import MarkItDown
    except ModuleNotFoundError:
        _emit({"ok": False, "needsPython": True, "error": "markitdown is missing; run Setup or Doctor."})
        return 0
    try:
        result = MarkItDown(enable_plugins=False).convert_local(str(req.get("path") or ""))
        text = result.text_content or ""
        _emit(
            {
                "ok": True,
                "engine": "markitdown",
                "markdown": text[:MAX_CHARS],
                "chars": len(text),
                "truncated": len(text) > MAX_CHARS,
            }
        )
    except Exception as error:  # noqa: BLE001 - an unsupported file is an answer, never a traceback
        _emit({"ok": False, "unsupported": True, "error": f"{type(error).__name__}: {error}"[:400]})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
