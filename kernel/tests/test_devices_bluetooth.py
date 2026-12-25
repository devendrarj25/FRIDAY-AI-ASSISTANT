"""Paired Bluetooth devices: real devices only, once each, and connected only when Windows says so."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import devices_bluetooth as bluetooth  # noqa: E402

HEADSET = r"BTHENUM\DEV_AABBCCDDEEFF\8&1&0&BLUETOOTHDEVICE_AABBCCDDEEFF"


def _node(instance, name="Buds", connected=None, status="OK"):
    return {"FriendlyName": name, "InstanceId": instance, "Status": status, "Connected": connected}


def _windows(monkeypatch, nodes):
    monkeypatch.setattr(bluetooth, "WIN", True)
    monkeypatch.setattr(bluetooth, "_powershell", lambda _script: {"ok": True, "stdout": json.dumps(nodes)})


def test_the_radio_and_the_services_are_not_devices(monkeypatch):
    _windows(
        monkeypatch,
        [
            _node(r"USB\VID_8087&PID_0026\5&1", "Intel(R) Wireless Bluetooth(R)"),
            _node(r"BTH\MS_BTHBRB\6&1", "Microsoft Bluetooth Enumerator"),
            _node(r"BTHENUM\{0000110B-0000-1000-8000-00805F9B34FB}_VID&1\7&1", "Buds Avrcp Transport"),
            _node(r"BTHLEDEVICE\{0000180F-0000-1000-8000-00805F9B34FB}_DEV_X\8", "Battery"),
            _node(HEADSET, "ब्लूटूथ Buds", True),
        ],
    )
    assert bluetooth.paired_devices()["devices"] == [
        {
            "name": "ब्लूटूथ Buds",
            "id": HEADSET,
            "address": "AA:BB:CC:DD:EE:FF",
            "status": "OK",
            "connected": True,
            "connection": "connected",
            "kind": "classic",
        }
    ]


def test_a_healthy_driver_is_not_a_connection(monkeypatch):
    _windows(
        monkeypatch,
        [_node(HEADSET, connected=False), _node(r"BTHLE\DEV_112233445566\7&1", "Watch", connected=None)],
    )
    rows = {row["name"]: row for row in bluetooth.paired_devices()["devices"]}
    assert rows["Buds"]["connected"] is False and rows["Buds"]["status"] == "OK"
    assert rows["Watch"]["connected"] is None and rows["Watch"]["connection"] == "unknown"
    assert rows["Watch"]["kind"] == "ble"


@pytest.mark.parametrize("order", [1, -1])
def test_one_device_with_two_radios_is_listed_once(monkeypatch, order):
    nodes = [_node(r"BTHLE\DEV_aabbccddeeff\7&1", "LE Buds"), _node(HEADSET, connected=True)][::order]
    _windows(monkeypatch, nodes)
    rows = bluetooth.paired_devices()["devices"]
    assert len(rows) == 1 and rows[0]["connected"] is True and rows[0]["name"] == "Buds"


def test_one_device_alone_and_an_unreadable_answer(monkeypatch):
    _windows(monkeypatch, _node(HEADSET))
    assert len(bluetooth.paired_devices()["devices"]) == 1
    monkeypatch.setattr(bluetooth, "_powershell", lambda _s: {"ok": True, "stdout": "not json"})
    assert bluetooth.paired_devices()["ok"] is False
    monkeypatch.setattr(bluetooth, "_powershell", lambda _s: {"ok": False, "error": "refused"})
    assert bluetooth.paired_devices() == {"ok": False, "error": "refused"}


def test_a_file_that_is_not_there_is_not_sent(monkeypatch, tmp_path):
    monkeypatch.setattr(bluetooth, "WIN", True)
    monkeypatch.setattr(bluetooth, "which", lambda _n: "fsquirt")
    monkeypatch.setattr(bluetooth.subprocess, "Popen", lambda *a, **k: pytest.fail("nothing may start"))
    result = bluetooth.send_file(str(tmp_path / "gone.jpg"), "Phone")
    assert result["ok"] is False and "gone.jpg" in result["error"]


def test_a_scan_that_fails_says_why(monkeypatch):
    class RadioOff(Exception):
        pass

    async def broken(_seconds):
        raise RadioOff()

    monkeypatch.setattr(bluetooth, "_scan_ble", broken)
    result = bluetooth.scan(0.1)
    assert result["ok"] is False and "RadioOff" in result["error"]
