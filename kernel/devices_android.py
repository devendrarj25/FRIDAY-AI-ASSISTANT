"""FRIDAY — Android device control over a USB cable (ADB).

Real `adb` calls only. FRIDAY never asks for, stores or replays a phone's
lock-screen credential: the phone is trusted through Android's own
"Allow USB debugging from this computer?" prompt, and a locked phone is
reported as locked instead of being unlocked by FRIDAY.
"""

from __future__ import annotations

import re
import shlex
import subprocess
from pathlib import Path

import win_console
from env_guard import child_env, which

TIMEOUT = 30
#: `dumpsys window` of a new phone is long, and the lock state sits near its end.
MAX_OUTPUT = 2_000_000
#: What Android accepts as an app's package name, and as one screen of it (package/activity).
_PACKAGE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$")
_COMPONENT = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+/[A-Za-z0-9_.$]+$")


def _adb_path() -> str | None:
    return which("adb")


def _run(args: list[str], timeout: int = TIMEOUT) -> dict:
    exe = _adb_path()
    if not exe:
        return {
            "ok": False,
            "error": "adb (Android Platform Tools) is not installed. Install it from the Install Manager.",
        }
    try:
        proc = subprocess.run(
            [exe, *args],
            capture_output=True,
            encoding="utf-8",  # adb and the phone speak UTF-8 whatever this PC's own code page is
            errors="replace",
            timeout=timeout,
            env=child_env(),
            stdin=subprocess.DEVNULL,
            **win_console.hidden(),
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": f"adb timed out after {timeout}s"}
    except OSError as exc:
        return {"ok": False, "error": f"adb could not start: {exc}"}
    out = (proc.stdout or "").strip()
    err = (proc.stderr or "").strip()
    return {
        "ok": proc.returncode == 0,
        "code": proc.returncode,
        "stdout": out[:MAX_OUTPUT],
        "stderr": err[:20_000],
        "error": None if proc.returncode == 0 else (err or out)[:2_000] or f"adb ended with code {proc.returncode}",
    }


def _shell(serial: str | None, *words: str, timeout: int = TIMEOUT) -> dict:
    """Run one command on the phone. `adb shell` joins its arguments and the phone's own shell reads the result
    again, so every word is quoted here: an `&` or `;` in a text is a letter, never a second command."""
    return _run([*_target(serial), "shell", " ".join(shlex.quote(word) for word in words)], timeout=timeout)


def _target(serial: str | None) -> list[str]:
    return ["-s", serial] if serial else []


def list_devices() -> dict:
    """Every phone attached by cable, with its real authorization state."""
    res = _run(["devices", "-l"], timeout=15)
    if not res.get("ok"):
        return res
    devices = []
    for line in res["stdout"].splitlines():
        line = line.strip()
        # The first call also starts adb's server, which announces itself with lines beginning with a star.
        if not line or line.startswith(("*", "List of devices")):
            continue
        parts = line.split()
        serial, state = parts[0], parts[1] if len(parts) > 1 else "unknown"
        model = next((p.split(":", 1)[1] for p in parts[2:] if p.startswith("model:")), serial)
        devices.append(
            {
                "serial": serial,
                "state": state,  # device | unauthorized | offline
                "model": model.replace("_", " "),
                "authorized": state == "device",
                "hint": (
                    "Unlock the phone and tap “Allow USB debugging from this computer”."
                    if state == "unauthorized"
                    else ""
                ),
            }
        )
    return {"ok": True, "devices": devices}


def is_locked(serial: str | None = None) -> dict:
    """True when the phone's keyguard is showing. FRIDAY never unlocks it."""
    res = _shell(serial, "dumpsys", "window", timeout=20)
    if not res.get("ok"):
        return res
    text = res["stdout"]
    signs = ("mDreamingLockscreen", "isStatusBarKeyguard", "mShowingLockscreen", "isKeyguardShowing")
    locked = any(f"{sign}=true" in text for sign in signs)
    return {"ok": True, "locked": locked}


def _guard_locked(serial: str | None) -> dict | None:
    state = is_locked(serial)
    if state.get("ok") and state.get("locked"):
        return {
            "ok": False,
            "locked": True,
            "error": "This phone is locked — unlock it on the device and try again.",
        }
    return None


def open_app(app: str, serial: str | None = None) -> dict:
    """Open an app by package name, or by friendly name via a package lookup."""
    package = str(app or "").strip()
    if not package:
        return {"ok": False, "error": "app is required"}
    blocked = _guard_locked(serial)
    if blocked:
        return blocked
    if not _PACKAGE.match(package):
        found = find_package(package, serial)
        if not found.get("ok"):
            return found
        names = found["packages"]
        needle = package.lower().replace(" ", "")
        # The app itself before its helpers: com.whatsapp is WhatsApp, com.whatsapp.w4b is another app.
        exact = [name for name in names if name.lower().rsplit(".", 1)[-1] == needle]
        chosen = exact if len(exact) == 1 else names
        if not chosen:
            return {"ok": False, "error": f"No installed app matched “{app}”."}
        if len(chosen) > 1:
            listed = ", ".join(chosen[:5])
            return {
                "ok": False,
                "error": f"“{app}” matches more than one app: {listed}. Say which one.",
                "packages": chosen,
            }
        package = chosen[0]
    res = _shell(serial, "monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1")
    res["package"] = package
    if res.get("ok") and "no activities found" in f"{res.get('stdout')} {res.get('stderr')}".lower():
        # Older phones say so and still end with success.
        return {**res, "ok": False, "error": f"{package} is not installed, or has no screen to open"}
    return res


def find_package(query: str, serial: str | None = None) -> dict:
    res = _shell(serial, "pm", "list", "packages", timeout=25)
    if not res.get("ok"):
        return res
    needle = query.lower().replace(" ", "")
    packages = [line.split(":", 1)[1].strip() for line in res["stdout"].splitlines() if line.startswith("package:")]
    matches = [p for p in packages if needle in p.lower()]
    return {"ok": True, "packages": matches, "count": len(matches)}


def start_activity(component: str, serial: str | None = None) -> dict:
    if not _COMPONENT.match(str(component or "")):
        return {"ok": False, "error": "that is not an app screen; it looks like com.example.app/.MainActivity"}
    blocked = _guard_locked(serial)
    if blocked:
        return blocked
    return _shell(serial, "am", "start", "-n", component)


def tap(x: int, y: int, serial: str | None = None) -> dict:
    blocked = _guard_locked(serial)
    if blocked:
        return blocked
    return _shell(serial, "input", "tap", str(int(x)), str(int(y)))


def swipe(x1: int, y1: int, x2: int, y2: int, ms: int = 300, serial: str | None = None) -> dict:
    blocked = _guard_locked(serial)
    if blocked:
        return blocked
    return _shell(serial, "input", "swipe", *(str(int(value)) for value in (x1, y1, x2, y2, ms)))


def type_text(text: str, serial: str | None = None) -> dict:
    """Type into the phone's focused field with Android's own `input text`, which knows plain English letters only."""
    body = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    if not body:
        return {"ok": False, "error": "text is required"}
    other = next((ch for ch in body if ch not in "\n\t" and not 32 <= ord(ch) < 127), None)
    if other:
        return {
            "ok": False,
            "error": (
                f"Android's typing command cannot type “{other}”; it takes plain English letters, digits and signs "
                "only. Nothing was typed."
            ),
        }
    blocked = _guard_locked(serial)
    if blocked:
        return blocked
    typed = 0
    res: dict = {}
    # Enter and Tab are keys, not text. `%s` is how the command spells a space, so a real "%s" goes in two halves.
    for piece in re.findall(r"\n|\t|(?:(?!%s)[^\n\t]){1,400}|%", body):
        if piece in "\n\t":
            res = _shell(serial, "input", "keyevent", "66" if piece == "\n" else "61")
        else:
            res = _shell(serial, "input", "text", piece.replace(" ", "%s"))
        if not res.get("ok"):
            return {**res, "error": f"{res.get('error')} (typed {typed} of {len(body)} characters)"}
        typed += len(piece)
    return {**res, "typed": typed}


def push(local: str, remote: str, serial: str | None = None) -> dict:
    path = Path(local)
    if not path.exists():
        return {"ok": False, "error": f"{local} does not exist on this PC."}
    return _run([*_target(serial), "push", str(path), remote], timeout=600)


def pull(remote: str, local: str, serial: str | None = None) -> dict:
    Path(local).parent.mkdir(parents=True, exist_ok=True)
    return _run([*_target(serial), "pull", remote, local], timeout=600)


def mirror(serial: str | None = None) -> dict:
    """Show the phone's screen on the PC with scrcpy (separate window)."""
    exe = which("scrcpy")
    if not exe:
        return {"ok": False, "error": "scrcpy is not installed. Install it from the Install Manager."}
    try:
        subprocess.Popen(
            [exe, *(["-s", serial] if serial else [])],
            env=child_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception as exc:  # pragma: no cover - environment dependent
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "started": True}
