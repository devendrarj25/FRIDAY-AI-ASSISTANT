"""Device URLs and descriptions stay on plain http(s) XML."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import devices_network  # noqa: E402


def test_a_file_url_is_refused_before_it_is_opened(monkeypatch):
    def boom(*_args, **_kwargs):
        raise AssertionError("urlopen")

    monkeypatch.setattr(devices_network.urllib.request, "urlopen", boom)
    with pytest.raises(ValueError):
        devices_network.require_http_url("file:///etc/passwd")
    result = devices_network._soap("file:///tmp/x", "Stop", "<InstanceID>0</InstanceID>")
    assert result["ok"] is False


def test_device_xml_rejects_a_doctype():
    payload = b"""<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><root>&xxe;</root>"""
    with pytest.raises(ValueError):
        devices_network.parse_device_xml(payload)


def test_device_xml_reads_a_plain_description():
    payload = (
        b'<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><friendlyName>Room</friendlyName></root>'
    )
    xml = devices_network.parse_device_xml(payload)
    name = xml.find(".//{urn:schemas-upnp-org:device-1-0}friendlyName")
    assert name is not None
    assert name.text == "Room"


def test_cast_escapes_the_media_url(monkeypatch):
    seen = []

    def fake_soap(_url, action, body):
        seen.append((action, body))
        return {"ok": True, "status": 200}

    monkeypatch.setattr(devices_network, "_soap", fake_soap)
    devices_network.cast("http://127.0.0.1/ctrl", "http://example.com/?a=<b>")
    assert seen[0][0] == "SetAVTransportURI"
    assert "&lt;b&gt;" in seen[0][1]
    assert "<b>" not in seen[0][1]


def _description(control: str, base: str = "", version: int = 1) -> bytes:
    declared = f"<URLBase>{base}</URLBase>" if base else ""
    return (
        '<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0">'
        f"{declared}<device><friendlyName> Living Room </friendlyName><serviceList>"
        "<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>"
        "<controlURL>/wrong</controlURL></service>"
        f"<service><serviceType>urn:schemas-upnp-org:service:AVTransport:{version}</serviceType>"
        f"<controlURL>{control}</controlURL></service></serviceList></device></root>"
    ).encode()


@pytest.mark.parametrize(
    "control,base,expected",
    [
        ("/upnp/control/AVTransport1", "", "http://192.0.2.7:8080/upnp/control/AVTransport1"),
        ("control/av", "", "http://192.0.2.7:8080/dmr/control/av"),
        ("http://192.0.2.7:9000/av", "", "http://192.0.2.7:9000/av"),
        ("av", "http://192.0.2.7:7000/base/", "http://192.0.2.7:7000/base/av"),
        ("\n /av?x=1 \n", "", "http://192.0.2.7:8080/av?x=1"),
    ],
)
def test_the_control_address_is_joined_like_a_web_address(control, base, expected):
    xml = devices_network.parse_device_xml(_description(control, base))
    entry = devices_network.read_renderer(xml, "http://192.0.2.7:8080/dmr/desc.xml")
    assert entry == {"name": "Living Room", "controlUrl": expected}


def test_a_newer_transport_is_found_and_a_control_address_off_the_web_is_refused():
    location = "http://192.0.2.7/desc.xml"
    newer = devices_network.parse_device_xml(_description("/av", version=2))
    assert devices_network.read_renderer(newer, location)["controlUrl"] == "http://192.0.2.7/av"
    with pytest.raises(ValueError):
        devices_network.read_renderer(devices_network.parse_device_xml(_description("file:///etc/passwd")), location)


def test_cast_needs_something_to_play(monkeypatch):
    monkeypatch.setattr(devices_network, "_soap", lambda *_a: pytest.fail("nothing may be sent"))
    for bad in ("", "C:/film.mp4", "file:///film.mp4"):
        assert "mediaUrl" in devices_network.cast("http://192.0.2.7/av", bad)["error"]


class _Ssdp:
    """A network where one speaker never stops answering."""

    def __init__(self, clock):
        self.clock = clock

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def setsockopt(self, *_a):
        return None

    def settimeout(self, _s):
        return None

    def sendto(self, *_a):
        return None

    def recvfrom(self, _n):
        self.clock[0] += 0.5
        return b"HTTP/1.1 200 OK\r\nLOCATION: http://192.0.2.7/d.xml\r\n\r\n", ("192.0.2.7", 1900)


def test_a_chatty_network_cannot_keep_the_search_going(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(devices_network.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(devices_network.socket, "socket", lambda *_a: _Ssdp(clock))

    def silent(*_a, **_k):
        raise OSError("no answer")

    monkeypatch.setattr(devices_network.urllib.request, "urlopen", silent)
    result = devices_network.discover_dlna(3)
    assert result["ok"] is True and clock[0] <= 3.5
    assert [row["address"] for row in result["devices"]] == ["192.0.2.7"]


def test_a_network_that_cannot_be_searched_is_not_an_empty_one(monkeypatch):
    class Down(_Ssdp):
        def sendto(self, *_a):
            raise OSError("Network is unreachable")

    monkeypatch.setattr(devices_network.socket, "socket", lambda *_a: Down([0.0]))
    result = devices_network.discover_dlna(1)
    assert result["ok"] is False and "unreachable" in result["error"]
