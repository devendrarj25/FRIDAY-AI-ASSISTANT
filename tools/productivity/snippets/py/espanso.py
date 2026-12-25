"""FRIDAY · tools/productivity/snippets · py/espanso.py

Reads an espanso match file (YAML) as plain text values: PyYAML's BaseLoader builds only strings, lists and maps, so a
tag in the file can never create an object and "yes" stays the word. JSON in on stdin: {"path"}; JSON out on stdout.
"""

from __future__ import annotations

import json
import sys

LIMIT = 2_000_000


def read(path: str) -> dict:
    try:
        import yaml
    except ImportError:
        return {
            "ok": False,
            "needsPython": True,
            "error": "PyYAML is missing. Run Setup or Doctor to repair FRIDAY's Python.",
        }
    with open(path, encoding="utf-8-sig") as handle:
        text = handle.read(LIMIT + 1)
    if len(text) > LIMIT:
        return {"ok": False, "error": "That file is too large for a list of snippets."}
    # An alias can blow a small file up into a huge one, and a match file has no need of any.
    if any(isinstance(token, yaml.AliasToken) for token in yaml.scan(text)):
        return {"ok": False, "error": "That YAML uses aliases, which a match file does not need."}
    data = yaml.load(text, Loader=yaml.BaseLoader)  # noqa: S506 - BaseLoader builds text, lists and maps only
    if not isinstance(data, dict) or not isinstance(data.get("matches"), list):
        return {"ok": False, "error": "That YAML has no list of matches."}
    shared = data.get("global_vars")
    return {
        "ok": True,
        "matches": data["matches"][:5000],
        "globalVars": shared if isinstance(shared, list) else [],
    }


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        answer = read(str(payload["path"]))
    except Exception as exc:  # noqa: BLE001 - the reason is reported to the owner
        answer = {"ok": False, "error": f"The YAML could not be read: {exc}"[:400]}
    sys.stdout.write(json.dumps(answer))


if __name__ == "__main__":
    main()
