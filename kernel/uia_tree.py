"""Pure UI Automation tree normalizer.

The Windows collector in ``uia_windows`` only gathers a raw tree. This module
turns that JSON into one perception: one coordinate space, budgets, a stable
selector, and no secret content. It does not call Windows.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

# Physical pixels from BoundingRectangle, then one 96-DPI virtual desktop.
# https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-screenscaling
DEFAULT_BUDGET = {"maxDepth": 8, "maxNodes": 400, "maxMs": 1500}
CONFIDENT = 0.45

_SECURE = re.compile(r"user account control|secure desktop", re.I)
_CREDENTIAL = re.compile(r"windows security|credential", re.I)
_PASSWORD = re.compile(r"password", re.I)

# Window titles and process names of a secure prompt. Whole words only, so "Cookie consent" and
# "Credit report" are never refused. SecurityHealthSystray is a benign tray app and is not listed.
SECURE_PROMPT_TITLES = re.compile(
    r"\b(?:windows\s+security|user\s+account\s+control|windows\s+hello|secure\s+desktop"
    r"|consent\s+(?:prompt|dialog)|credential\s+(?:prompt|dialog|manager|required|ui)"
    r"|(?:enter|confirm|provide|verify)\s+(?:your\s+|network\s+)?credentials?)\b",
    re.I,
)
# Localised UAC and Windows Security titles (the window of consent.exe cannot be read when it runs as
# SYSTEM, so the title is the only signal). Latin entries keep \b; Hindi needs lookarounds that treat
# combining vowel signs as word characters, and Japanese and Chinese have no word gaps, so they match as
# substrings (a browser tab with such a title may be refused: fail closed).
_DEVANAGARI = "\u0900-\u097f"
_APOS = "['\u2019\u02bc]"
_SECURE_TITLES_LATIN = re.compile(
    r"\b(?:windows[\s-]+(?:sicherheit|beveiliging)|s[e\u00e9]curit[e\u00e9]\s+windows|seguridad\s+de\s+windows"
    r"|seguran[c\u00e7]a\s+do\s+windows|sicurezza\s+di\s+windows|benutzerkontensteuerung"
    r"|contr[o\u00f4]le\s+de\s+compte\s+d" + _APOS + r"\s*utilisateur|control\s+de\s+cuentas\s+de\s+usuario"
    r"|control[eo]\s+de\s+conta\s+de\s+(?:usu[a\u00e1]rio|utilizador)|controllo\s+account\s+utente"
    r"|gebruikersaccountbeheer)\b",
    re.I,
)
_SECURE_TITLES_HINDI = re.compile(
    rf"(?<![\w{_DEVANAGARI}])(?:windows\s+\u0938\u0941\u0930\u0915\u094d\u0937\u093e"
    rf"|\u0909\u092a\u092f\u094b\u0917\u0915\u0930\u094d\u0924\u093e\s+\u0916\u093e\u0924\u093e\s+\u0928\u093f\u092f\u0902\u0924\u094d\u0930\u0923)"
    rf"(?![\w{_DEVANAGARI}])",
    re.I,
)
_SECURE_TITLES_CJK = re.compile(
    r"windows\s*(?:\u30bb\u30ad\u30e5\u30ea\u30c6\u30a3|\u5b89\u5168\u4e2d\u5fc3|\u5b89\u5168\u6027)"
    r"|\u30e6\u30fc\u30b6\u30fc\s*\u30a2\u30ab\u30a6\u30f3\u30c8\u5236\u5fa1"
    r"|(?:\u7528\u6237\u5e10\u6237|\u7528\u6236\u5e33\u6236|\u4f7f\u7528\u8005\u5e33\u6236)\u63a7\u5236",
    re.I,
)
# Wave 1d: Russian, Turkish and Polish titles. Explicit Unicode-aware word edges (a letter or digit of any
# script on either side blocks the match), so "Kontrola jakosci" and "Bezopasnost dorozhnogo dvizheniya"
# are never refused. Every name below is unconfirmed on Windows (taken from the usual localisation of the
# UAC and Windows Security titles, not read from a real PC).
_SECURE_TITLES_EXTRA = re.compile(
    r"(?<!\w)(?:"
    # Cyrillic, unconfirmed on Windows
    r"контроль\s+уч[её]тных\s+записей|безопасность\s+windows"
    # Turkish, unconfirmed on Windows (dotted and dotless i both accepted)
    r"|kullan[ıiİI]c[ıiİI]\s+hesab[ıiİI]\s+denetimi|windows\s+g[üu]venli[ğg]i"
    # Polish, unconfirmed on Windows
    r"|kontrola\s+konta\s+u[żz]ytkownika|zabezpieczenia\s+systemu\s+windows"
    r")(?!\w)",
    re.I,
)
# Hangul and the simplified Chinese spelling (no word gaps, so substrings like the other CJK names).
# Both Han spellings of "account" (账 and 帐) are accepted because which one Windows 11 zh-CN shows is
# unconfirmed on Windows; the Korean names are unconfirmed on Windows too.
_SECURE_TITLES_HAN_HANGUL = re.compile(
    r"用户[账帐]户控制"
    r"|사용자\s*계정\s*컨트롤"
    r"|windows\s*보안",
    re.I,
)
SECURE_PROMPT_PROCESSES = frozenset({"consent.exe", "credentialuibroker.exe", "logonui.exe"})
# Window classes of the credential and consent prompts. Sources for both names were not confirmed by a
# search here: unverified on a Windows PC. "ForegroundStaging" is left out on purpose (the shell uses it
# for ordinary windows, so it would refuse benign ones).
SECURE_WINDOW_CLASSES = frozenset(
    {"credential dialog xaml host", "$$$secure uap dummy window class for interactive input detection"}
)

_ROLE = {
    "Button": "button",
    "CheckBox": "button",
    "Edit": "edit",
    "Document": "edit",
    "Text": "text",
    "Window": "window",
    "Pane": "pane",
}


_CLICK = ("Invoke", "Toggle", "SelectionItem", "ExpandCollapse")
_HANDOFF_ROLES = {"password", "payment", "captcha", "uac"}


def prefer_pattern(control: dict[str, Any] | None, intent: str) -> dict[str, str]:
    """Use a control pattern before a synthetic mouse or key."""
    row = control or {}
    if row.get("enabled") is False:
        return {"via": "disabled", "pattern": ""}
    if row.get("offscreen") is True:
        return {"via": "offscreen", "pattern": ""}
    if str(row.get("role") or "") in _HANDOFF_ROLES:
        return {"via": "handoff", "pattern": ""}
    patterns = [str(item) for item in row.get("patterns") or []]
    if intent == "type":
        if "Value" in patterns:
            return {"via": "pattern", "pattern": "Value"}
        return {"via": "input", "pattern": "input.type"}
    if intent == "scroll":
        if "Scroll" in patterns:
            return {"via": "pattern", "pattern": "Scroll"}
        return {"via": "input", "pattern": "input.scroll"}
    for name in _CLICK:
        if name in patterns:
            return {"via": "pattern", "pattern": name}
    return {"via": "input", "pattern": "input.click"}


def resolve_control(perception: dict[str, Any] | None, selector: str) -> dict[str, Any]:
    """Re-find a control in a fresh tree. A match on the unfocused window is refused."""
    windows = (perception or {}).get("windows") or []
    wanted = str(selector or "")
    focused = [window for window in windows if window.get("focused")]
    pool = focused or windows[:1]

    def hit(window: dict[str, Any]) -> dict[str, Any] | None:
        for control in window.get("controls") or []:
            if control.get("selector") == wanted or str(control.get("name") or "") == wanted:
                return control
        return None

    for window in pool:
        found = hit(window)
        if not found:
            continue
        if found.get("enabled") is False:
            return {"via": "disabled", "control": found}
        return {"via": "ok", "control": found}
    for window in windows:
        if window in pool:
            continue
        if hit(window):
            return {"via": "wrong-window", "control": None}
    return {"via": "missing", "control": None}


def choose_layer(layers: list[dict[str, Any]] | None) -> dict[str, Any]:
    """UIA, then OCR, then vision. A handoff never falls through to pixels."""
    rows = [row for row in (layers or []) if isinstance(row, dict)]
    if not rows:
        return {
            "ok": False,
            "source": "none",
            "confidence": 0,
            "untrusted": True,
            "text": "",
            "windows": [],
            "freshAt": 0,
        }
    for row in rows:
        if row.get("handoff"):
            return {**row, "untrusted": True, "text": "", "windows": []}
        if float(row.get("confidence") or 0) >= CONFIDENT:
            return {**row, "untrusted": True}
    last = dict(rows[-1])
    last["untrusted"] = True
    return last


def secure_prompt(raw: dict[str, Any] | None) -> str | None:
    """The kind of secure prompt (uac or credential) on screen or focused, else None. A password field is not one."""
    tree = raw if isinstance(raw, dict) else {}
    focus = tree.get("focusedElement")
    if isinstance(focus, dict):
        handoff = _node_handoff(focus)
        if handoff:
            return handoff
    return _tree_handoff(_roots(tree))


def step_ms_for(raw: dict[str, Any] | None, elapsed_ms: int) -> int:
    """Whole milliseconds each node of `raw` cost, from the real time its collection took.

    `perception_from_raw` adds this per node, so `maxMs` cuts the walk when the screen read was slow.
    """
    if int(elapsed_ms) <= 0:
        return 0
    tree = raw if isinstance(raw, dict) else {}
    stack = list(_roots(tree))
    visited: set[int] = set()
    count = 0
    while stack and count < 100_000:
        node = stack.pop()
        if id(node) in visited:
            continue
        visited.add(id(node))
        count += 1
        children = node.get("children")
        if isinstance(children, list):
            stack.extend(child for child in children if isinstance(child, dict))
    return -(-int(elapsed_ms) // max(1, count))


def perception_from_raw(
    raw: dict[str, Any] | None,
    now_ms: int,
    budgets: dict[str, int] | None = None,
    step_ms: int = 0,
) -> dict[str, Any]:
    limits = {**DEFAULT_BUDGET, **(budgets or {})}
    tree = raw if isinstance(raw, dict) else {}
    monitors = _monitors(tree.get("monitors"))
    roots = _roots(tree)
    handoff = _tree_handoff(roots)
    fresh = int(now_ms)
    if handoff:
        return {
            "ok": True,
            "source": "uia",
            "confidence": 0.97,
            "untrusted": True,
            "handoff": handoff,
            "freshAt": fresh,
            "windows": [],
            "text": "",
            "truncated": False,
            "cyclic": False,
            "elapsedMs": 0,
            "nodeCount": 0,
            "dpi": int(monitors[0]["dpi"]),
            "monitor": 1,
        }

    state = {"count": 0, "elapsed": 0, "truncated": False, "cyclic": False}
    windows: list[dict[str, Any]] = []
    for index, root in enumerate(roots):
        built = _walk(root, 0, "", monitors, limits, int(step_ms), state, set())
        if not built:
            continue
        controls = _flatten(built.get("children") or [])
        windows.append(
            {
                "id": built["selector"],
                "title": built["name"],
                "focused": bool(root.get("focused")),
                "controls": controls,
            }
        )
        if state["truncated"]:
            break
        if index > limits["maxNodes"]:
            state["truncated"] = True
            break

    text = _public_text(windows)
    focused = _focused_monitor(windows, monitors)
    confidence = 0.93 if _any_control(windows) else 0.55
    if state["truncated"]:
        confidence = min(confidence, 0.7)
    return {
        "ok": True,
        "source": "uia",
        "confidence": confidence,
        "untrusted": True,
        "freshAt": fresh,
        "windows": windows,
        "text": text,
        "truncated": bool(state["truncated"]),
        "cyclic": bool(state["cyclic"]),
        "elapsedMs": int(state["elapsed"]),
        "nodeCount": int(state["count"]),
        "dpi": int(focused["dpi"]),
        "monitor": int(focused["index"]),
    }


def _monitors(value: Any) -> list[dict[str, Any]]:
    rows = value if isinstance(value, list) and value else [{"x": 0, "y": 0, "w": 0, "h": 0, "dpi": 96}]
    cleaned = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        dpi = float(row.get("dpi") or 96) or 96
        cleaned.append(
            {
                "x": float(row.get("x") or 0),
                "y": float(row.get("y") or 0),
                "w": float(row.get("w") or 0),
                "h": float(row.get("h") or 0),
                "dpi": dpi,
            }
        )
    return _place(cleaned or [{"x": 0, "y": 0, "w": 0, "h": 0, "dpi": 96}])


def _place(monitors: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered = sorted(monitors, key=lambda item: (item["y"], item["x"]))
    placed: list[dict[str, Any]] = []
    row_y: float | None = None
    cursor_x = 0.0
    row_dip_y = 0.0
    row_height = 0.0
    for index, mon in enumerate(ordered, start=1):
        scale = mon["dpi"] / 96.0
        dip_w = mon["w"] / scale
        dip_h = mon["h"] / scale
        if row_y is None:
            row_y = mon["y"]
        elif abs(mon["y"] - row_y) > 80:
            row_dip_y += row_height
            cursor_x = 0.0
            row_height = 0.0
            row_y = mon["y"]
        placed.append({**mon, "dipX": cursor_x, "dipY": row_dip_y, "scale": scale, "index": index})
        cursor_x += dip_w
        row_height = max(row_height, dip_h)
    return placed


def _roots(tree: dict[str, Any]) -> list[dict[str, Any]]:
    windows = tree.get("windows")
    if isinstance(windows, list):
        return [row for row in windows if isinstance(row, dict)]
    root = tree.get("root")
    if isinstance(root, dict):
        return [root]
    return []


def _tree_handoff(nodes: list[dict[str, Any]], seen: set[int] | None = None) -> str | None:
    visited = seen if seen is not None else set()
    for node in nodes:
        marker = id(node)
        if marker in visited:
            continue
        visited.add(marker)
        kind = _node_handoff(node)
        if kind:
            return kind
        children = node.get("children")
        if isinstance(children, list):
            nested = _tree_handoff([child for child in children if isinstance(child, dict)], visited)
            if nested:
                return nested
    return None


def _node_handoff(node: dict[str, Any]) -> str | None:
    blob = f"{node.get('name') or ''} {node.get('className') or ''}"
    if node.get("elevated") is True or _SECURE.search(blob):
        return "uac"
    if _CREDENTIAL.search(blob):
        return "credential"
    return None


def secure_refusal(raw: dict[str, Any] | None, points: list[tuple[float, float]] | None = None) -> str | None:
    """Why a raw key, pointer or screen read must not run now, or None.

    A secure prompt anywhere on screen ("uac", "credential"), a focused password
    field, or a password field under one of `points` ("password"). The points and
    the raw bounds share one space: physical pixels, as the collector reports them.
    The focused element, read directly by the collector, is checked first: the walk
    is cut at a fixed depth and a page can hide the field far below that. A password
    node whose bounds are unknown cannot be ruled out of any point, so it refuses them all.
    """
    tree = raw if isinstance(raw, dict) else {}
    focus = tree.get("focusedElement")
    if isinstance(focus, dict):
        if _password(focus):
            return "password"
        handoff = _node_handoff(focus)
        if handoff:
            return handoff
    roots = _roots(tree)
    handoff = _tree_handoff(roots)
    if handoff:
        return handoff
    wanted = [(float(px), float(py)) for px, py in (points or [])]
    stack = list(roots)
    visited: set[int] = set()
    while stack:
        node = stack.pop()
        if id(node) in visited:
            continue
        visited.add(id(node))
        if _password(node):
            if node.get("focused"):
                return "password"
            box = _known_box(node.get("bounds"))
            if wanted and box is None:
                return "password"
            if box and any(box[0] <= px < box[2] and box[1] <= py < box[3] for px, py in wanted):
                return "password"
        children = node.get("children")
        if isinstance(children, list):
            stack.extend(child for child in children if isinstance(child, dict))
    return None


def secure_target(title: str | None = None, exe: str | None = None, window_class: str | None = None) -> bool:
    """True when a window title, process name (or path) or window class is a secure prompt, by name alone."""
    text = unicodedata.normalize("NFC", str(title)) if title else ""
    if text and (
        SECURE_PROMPT_TITLES.search(text)
        or _SECURE_TITLES_LATIN.search(text)
        or _SECURE_TITLES_HINDI.search(text)
        or _SECURE_TITLES_CJK.search(text)
        or _SECURE_TITLES_EXTRA.search(text)
        or _SECURE_TITLES_HAN_HANGUL.search(text)
    ):
        return True
    if window_class and str(window_class).strip().lower() in SECURE_WINDOW_CLASSES:
        return True
    base = re.split(r"[\\/]", str(exe or "").strip())[-1].lower()
    if not base:
        return False
    return (base if base.endswith(".exe") else base + ".exe") in SECURE_PROMPT_PROCESSES


def target_unverified(raw: dict[str, Any] | None, title: str | None) -> bool:
    """True when a walk cut short cannot vouch for the window `title` a close or focus would act on.

    Needs all three: the walk was truncated, the focused element could not be read directly (so a
    prompt past the cut cannot be ruled out), and no walked top-level window carries the title.
    """
    if not focus_unverified(raw):
        return False
    wanted = " ".join(str(title or "").lower().split())
    if not wanted:
        return True
    for root in _roots(raw if isinstance(raw, dict) else {}):
        name = " ".join(str(root.get("name") or "").lower().split())
        if name and (name == wanted or wanted in name):
            return False
    return True


def focus_unverified(raw: dict[str, Any] | None) -> bool:
    """True when the walk was cut short and the focused element could not be read directly.

    Then a password field below the cut cannot be ruled out, so keys and screen reads
    must not run. A whole tree, or a readable focus, is enough to go on.
    """
    if not isinstance(raw, dict) or raw.get("truncated") is not True:
        return False
    return not isinstance(raw.get("focusedElement"), dict)


def _known_box(value: Any) -> tuple[float, float, float, float] | None:
    """(left, top, right, bottom) of a node with real bounds, else None."""
    if not isinstance(value, dict):
        return None
    try:
        left, top = float(value.get("x") or 0), float(value.get("y") or 0)
        width, height = float(value.get("w") or 0), float(value.get("h") or 0)
    except (TypeError, ValueError):
        return None
    if width <= 0 or height <= 0:
        return None
    return left, top, left + width, top + height


def _password(node: dict[str, Any]) -> bool:
    if node.get("isPassword") is True:
        return True
    return bool(_PASSWORD.search(str(node.get("controlType") or "")))


def _walk(
    node: dict[str, Any],
    depth: int,
    parent: str,
    monitors: list[dict[str, Any]],
    limits: dict[str, int],
    step_ms: int,
    state: dict[str, Any],
    seen: set[int],
) -> dict[str, Any] | None:
    if state["truncated"]:
        return None
    marker = id(node)
    if marker in seen:
        state["cyclic"] = True
        return None
    seen.add(marker)
    if depth > int(limits["maxDepth"]):
        state["truncated"] = True
        return None
    if int(state["count"]) >= int(limits["maxNodes"]):
        state["truncated"] = True
        return None
    if int(state["elapsed"]) + step_ms > int(limits["maxMs"]) and int(state["count"]) > 0:
        state["truncated"] = True
        return None
    state["elapsed"] = int(state["elapsed"]) + step_ms
    state["count"] = int(state["count"]) + 1
    built = _control(node, parent, monitors)
    children = node.get("children") if isinstance(node.get("children"), list) else []
    nested: list[dict[str, Any]] = []
    seen_selectors: dict[str, int] = {}
    for child in children:
        if not isinstance(child, dict):
            continue
        item = _walk(child, depth + 1, built["selector"], monitors, limits, step_ms, state, seen)
        if item:
            base = str(item.get("selector") or "")
            seen_selectors[base] = seen_selectors.get(base, 0) + 1
            if seen_selectors[base] > 1:
                unique = f"{base}~{seen_selectors[base]}"
                item["selector"] = unique
                item["id"] = unique
            nested.append(item)
        if state["truncated"]:
            break
    built["children"] = nested
    return built


def _control(node: dict[str, Any], parent: str, monitors: list[dict[str, Any]]) -> dict[str, Any]:
    control_type = str(node.get("controlType") or "Control")
    name = str(node.get("name") or "")
    auto = str(node.get("automationId") or "").strip()
    key = f"id:{auto}" if auto else f"name:{name}|type:{control_type}"
    selector = f"{parent}/{key}" if parent else key
    secret = _password(node)
    bounds, mon = _bounds(node.get("bounds"), monitors)
    role = "password" if secret else _ROLE.get(control_type, "text")
    patterns = [str(item) for item in node.get("patterns") or [] if str(item)]
    return {
        "id": selector,
        "name": name,
        "role": role,
        "value": "" if secret else str(node.get("value") or ""),
        "bounds": bounds,
        "enabled": node.get("enabled", True) is not False,
        "focused": bool(node.get("focused")),
        "offscreen": bool(node.get("offscreen")),
        "automationId": auto,
        "className": str(node.get("className") or ""),
        "controlType": control_type,
        "patterns": patterns,
        "selector": selector,
        "parentPath": parent,
        "children": [],
        "monitor": int(mon["index"]),
        "dpi": int(mon["dpi"]),
    }


def _bounds(value: Any, monitors: list[dict[str, Any]]) -> tuple[dict[str, float], dict[str, Any]]:
    box = value if isinstance(value, dict) else {}
    x = float(box.get("x") or 0)
    y = float(box.get("y") or 0)
    w = float(box.get("w") or 0)
    h = float(box.get("h") or 0)
    cx = x + (w / 2)
    cy = y + (h / 2)
    mon = monitors[0]
    for item in monitors:
        if item["x"] <= cx < item["x"] + max(item["w"], 1) and item["y"] <= cy < item["y"] + max(item["h"], 1):
            mon = item
            break
    scale = float(mon["scale"])
    local_x = (x - float(mon["x"])) / scale
    local_y = (y - float(mon["y"])) / scale
    return (
        {
            "x": round(float(mon["dipX"]) + local_x, 2),
            "y": round(float(mon["dipY"]) + local_y, 2),
            "w": round(w / scale, 2),
            "h": round(h / scale, 2),
        },
        mon,
    )


def _flatten(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    flat: list[dict[str, Any]] = []
    for node in nodes:
        children = node.get("children") or []
        copy = {key: value for key, value in node.items() if key != "children"}
        flat.append(copy)
        flat.extend(_flatten(children if isinstance(children, list) else []))
    return flat


def _public_text(windows: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for window in windows:
        title = str(window.get("title") or "").strip()
        if title:
            lines.append(title)
        for control in window.get("controls") or []:
            if control.get("role") == "password":
                lines.append(str(control.get("name") or "Password"))
                continue
            bits = f"{control.get('name') or ''} {control.get('value') or ''}".strip()
            if bits:
                lines.append(bits)
    return "\n".join(lines)


def _any_control(windows: list[dict[str, Any]]) -> bool:
    return any(window.get("controls") for window in windows)


IDLE_CPU_PERCENT = 1.0


def idle_within(samples: list[float] | None, budget: float = IDLE_CPU_PERCENT) -> bool:
    """True when the injected idle samples stay at or under the budget."""
    rows = [float(item) for item in (samples or [])]
    if not rows:
        return True
    return (sum(rows) / len(rows)) <= float(budget)


def comtypes_missing(detail: str | None) -> bool:
    return "comtypes is not installed" in str(detail or "")


def ocr_fallback(now_ms: int, text: str) -> dict[str, Any]:
    """Used when the Windows collector cannot load comtypes. The text stays data."""
    return {
        "ok": True,
        "source": "ocr",
        "confidence": 0.62,
        "untrusted": True,
        "freshAt": int(now_ms),
        "text": str(text or ""),
        "windows": [],
        "fallback": "comtypes-missing",
    }


def _focused_monitor(windows: list[dict[str, Any]], monitors: list[dict[str, Any]]) -> dict[str, Any]:
    for window in windows:
        for control in window.get("controls") or []:
            if control.get("focused"):
                index = int(control.get("monitor") or 1)
                found = next((item for item in monitors if int(item["index"]) == index), monitors[0])
                return {"dpi": found["dpi"], "index": index}
    return {"dpi": monitors[0]["dpi"], "index": int(monitors[0]["index"])}
