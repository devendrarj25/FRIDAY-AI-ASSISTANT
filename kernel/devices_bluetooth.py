"""FRIDAY — Bluetooth devices.

BLE discovery/connection through `bleak` (optional dependency) and the real
Windows paired-device list through PowerShell/PnP for classic Bluetooth
(audio, HID, OBEX file transfer). Every capability that a specific device does
not actually support is reported honestly instead of being faked.
"""

from __future__ import annotations

import asyncio
import json
import platform
import re
import subprocess
from pathlib import Path

import child_run
from env_guard import child_env, which

WIN = platform.system() == "Windows"


def _powershell(script: str, timeout: int = 25) -> dict:
    exe = which("powershell") or which("pwsh")
    if not exe:
        return {"ok": False, "error": "PowerShell is not available on this machine."}
    done = child_run.run(
        [exe, "-NoProfile", "-NonInteractive", "-Command", child_run.powershell_utf8(script)], timeout=timeout
    )
    if not done["ok"]:
        return {"ok": False, "error": done["error"]}
    return {"ok": True, "stdout": done["stdout"].strip()}


# The Bluetooth class also holds the radio, Microsoft's enumerators and one node for every service of every headset.
# Only a DEV_<address> node is a device somebody paired. Its status says the driver is healthy, not that the device
# is here: Windows keeps that in this property of the node.
_CONNECTED_PROPERTY = "{83DA6326-97A6-4088-9453-A1923F573B29} 15"
_PAIRED_SCRIPT = f"""
$rows = @(Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue |
  Where-Object {{ $_.InstanceId -match '^(BTHENUM|BTHLE)\\\\DEV_' }} |
  ForEach-Object {{
    $connected = $null
    try {{
      $connected = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{_CONNECTED_PROPERTY}' `
        -ErrorAction Stop).Data
    }} catch {{ }}
    [pscustomobject]@{{
      FriendlyName = $_.FriendlyName; InstanceId = $_.InstanceId; Status = [string]$_.Status; Connected = $connected
    }}
  }})
ConvertTo-Json -Compress -InputObject $rows
"""
_DEVICE_NODE = re.compile(r"^(BTHENUM|BTHLE)\\DEV_([0-9A-F]{12})(?![0-9A-F])", re.IGNORECASE)


def _paired_rows(nodes: list) -> list[dict]:
    """One row for each paired device. ``connected`` is True or False only when Windows said so, else None."""
    found: dict[str, dict] = {}
    for node in nodes:
        match = _DEVICE_NODE.match(str(node.get("InstanceId") or "")) if isinstance(node, dict) else None
        if not match:
            continue
        digits = match.group(2).upper()
        said = node.get("Connected")
        connected = said if isinstance(said, bool) else None
        row = {
            "name": str(node.get("FriendlyName") or "Bluetooth device"),
            "id": str(node["InstanceId"]),
            "address": ":".join(digits[i : i + 2] for i in range(0, 12, 2)),
            "status": str(node.get("Status") or "Unknown"),
            "connected": connected,
            "connection": {True: "connected", False: "not connected", None: "unknown"}[connected],
            "kind": "classic" if match.group(1).upper() == "BTHENUM" else "ble",
        }
        # A headset with both radios has two nodes: the one that is connected, or says more, speaks for it.
        held = found.get(digits)
        if (
            held is None
            or (held["connected"] is None and connected is not None)
            or (connected and not held["connected"])
        ):
            found[digits] = row
    return list(found.values())


def paired_devices() -> dict:
    """Classic + BLE devices Windows has already paired (OS-level trust)."""
    if not WIN:
        return {"ok": True, "devices": [], "note": "Paired-device listing is Windows-only."}
    res = _powershell(_PAIRED_SCRIPT)
    if not res.get("ok"):
        return res
    try:
        parsed = json.loads(res["stdout"] or "[]")
    except ValueError:
        return {"ok": False, "error": "Bluetooth device list could not be read."}
    return {"ok": True, "devices": _paired_rows(parsed if isinstance(parsed, list) else [parsed])}


async def _scan_ble(seconds: float) -> dict:
    try:
        from bleak import BleakScanner  # type: ignore
    except Exception:
        return {
            "ok": False,
            "error": "The Bluetooth LE library (bleak) is not installed. Install it from the Install Manager.",
        }
    found = await BleakScanner.discover(timeout=seconds)
    return {
        "ok": True,
        "devices": [
            {"name": d.name or "Unknown", "id": d.address, "address": d.address, "kind": "ble", "connected": False}
            for d in found
        ],
    }


def scan(seconds: float = 6.0) -> dict:
    """Nearby BLE devices advertising right now. Runs on a worker thread, which has no event loop of its own."""
    try:
        return asyncio.run(_scan_ble(float(seconds)))
    except Exception as exc:
        # bleak's own errors say what is wrong (the radio is off, there is none); some carry only a name.
        return {"ok": False, "error": str(exc).strip() or f"the Bluetooth scan failed ({type(exc).__name__})"}


MEDIA_KEYS = {
    "play": 0xB3,  # VK_MEDIA_PLAY_PAUSE
    "pause": 0xB3,
    "next": 0xB0,
    "previous": 0xB1,
    "stop": 0xB2,
    "volume_up": 0xAF,
    "volume_down": 0xAE,
    "mute": 0xAD,
}


def media(command: str) -> dict:
    """Send a media key to the active audio route (the paired BT speaker/headset).

    This is exactly how Windows routes play/pause to a connected A2DP/AVRCP
    device. If nothing is connected the OS handles it locally — we say so.
    """
    key = MEDIA_KEYS.get(str(command or "").lower())
    if key is None:
        return {"ok": False, "error": f"Unsupported media command “{command}”."}
    if not WIN:
        return {"ok": False, "error": "Media control is Windows-only."}
    try:
        import ctypes

        windll = getattr(ctypes, "windll", None)
        if windll is None:
            return {"ok": False, "error": "Media control is Windows-only."}
        user32 = windll.user32
        user32.keybd_event(key, 0, 0, 0)
        user32.keybd_event(key, 0, 2, 0)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    # Windows sends the key to whatever is playing and does not say which. Only a device known to be connected is named.
    devices = [d for d in (paired_devices().get("devices") or []) if d["kind"] == "classic"]
    here = ", ".join(d["name"] for d in devices if d["connected"])
    if here:
        routed = f"what Windows is playing on (connected: {here})"
    elif any(d["connected"] is None for d in devices):
        routed = "what Windows is playing on"
    else:
        routed = "this PC (no Bluetooth audio device connected)"
    return {"ok": True, "command": command, "routedTo": routed}


def send_file(path: str, device: str) -> dict:
    """OBEX push. Windows exposes this through fsquirt; unsupported devices are reported."""
    if not WIN:
        return {"ok": False, "error": "Bluetooth file transfer is Windows-only."}
    if not Path(path).is_file():
        return {"ok": False, "error": f"{Path(path).name} is not a file on this PC."}
    exe = which("fsquirt")
    if not exe:
        return {"ok": False, "error": "Windows Bluetooth file transfer (fsquirt) is unavailable."}
    try:
        subprocess.Popen([exe, "-send", path], env=child_env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {
        "ok": True,
        "started": True,
        "device": device,
        "note": "Windows Bluetooth transfer opened — pick the paired device to finish sending.",
    }
