"""friday.inventory: the planner's read-only view of what FRIDAY has installed (<root>/inventory.json)."""

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest  # noqa: E402

pytest.importorskip("httpx", reason="tool registry needs the kernel runtime deps")
from authority import Authority  # noqa: E402

tools = pytest.importorskip("tools")


class _Storage:
    def enabled_tools(self):
        return {}


def _root_with_inventory(tmp_path: Path) -> Path:
    root = tmp_path / "FRIDAY"
    (root / "cache" / "stt" / "large-v3-turbo").mkdir(parents=True)
    inventory = {
        "schemaVersion": 2,
        "root": str(root),
        "scannedAt": "2026-12-20T00:00:00.000Z",
        "totals": {"items": 3},
        "items": [
            {
                "id": "faster-whisper-large-v3-turbo",
                "name": "Whisper large-v3-turbo",
                "home": "friday-speech",
                "kind": "voice",
                "state": "ready",
                "path": str(root / "cache" / "stt" / "large-v3-turbo"),
                "sha256": "deadbeef",
                "setup": {"state": "verified", "raw": "x"},
            },
            {
                "id": "qwen3.5:2b",
                "home": "ollama-store",
                "kind": "model",
                "state": "ready",
                "path": str(Path.home() / ".ollama" / "models"),
            },
            {"id": "git", "home": "machine", "kind": "tool", "version": "2.47.0", "updateAvailable": True},
        ],
    }
    (root / "inventory.json").write_text(json.dumps(inventory), encoding="utf-8")
    return root


def test_the_tool_is_safe_and_model_callable():
    assert tools.RISK["friday.inventory"] == "safe"
    assert "friday.inventory" in tools.SUMMARY
    assert "friday.inventory" in tools.MODEL_TOOL_PARAMS
    assert tools.from_wire_name("friday_inventory") == "friday.inventory"


def test_filters_by_name_home_and_kind(tmp_path):
    root = _root_with_inventory(tmp_path)
    by_name = tools.read_inventory(root, {"name": "whisper"})
    assert by_name["ok"] is True and by_name["matched"] == 1
    assert by_name["items"][0]["id"] == "faster-whisper-large-v3-turbo"
    assert by_name["items"][0]["setup"] == "verified"
    assert tools.read_inventory(root, {"home": "machine"})["items"][0]["id"] == "git"
    assert [row["id"] for row in tools.read_inventory(root, {"kind": "model"})["items"]] == ["qwen3.5:2b"]
    assert tools.read_inventory(root, {"limit": 1})["truncated"] is True


def test_paths_are_root_relative_and_no_home_path_leaks(tmp_path):
    root = _root_with_inventory(tmp_path)
    result = tools.read_inventory(root, {})
    text = json.dumps(result)
    assert "<root>/cache/stt/large-v3-turbo" in text
    assert str(Path.home()) not in text
    assert "deadbeef" not in text and "raw" not in text


def test_a_missing_or_broken_file_is_a_reason_not_an_error(tmp_path):
    missing = tools.read_inventory(tmp_path, {})
    assert missing["ok"] is False and "inventory" in missing["reason"]
    (tmp_path / "inventory.json").write_text("{not json", encoding="utf-8")
    assert tools.read_inventory(tmp_path, {})["ok"] is False
    assert tools.read_inventory(None, {})["ok"] is False


def test_it_runs_without_an_authorization_and_never_writes(tmp_path):
    root = _root_with_inventory(tmp_path)
    before = (root / "inventory.json").read_bytes()
    registry = tools.ToolRegistry(_Storage(), workspace=tmp_path / "ws", authority=Authority("s"), root=root)
    result = asyncio.run(registry.execute("friday.inventory", {"name": "git"}))
    assert result["ok"] is True and result["items"][0]["version"] == "2.47.0"
    assert (root / "inventory.json").read_bytes() == before


def test_real_index_rows_show_ready_state_and_relative_paths(tmp_path):
    """The desktop's own row shape (installed, status, manager, bytes) reaches the planner; relative and scrubbed
    paths stay relative to the root, never to the kernel's working folder; setup's note loses any full path."""
    root = tmp_path / "FRIDAY"
    root.mkdir()
    inventory = {
        "schemaVersion": 2,
        "scannedAt": "2026-12-20T00:00:00.000Z",
        "items": [
            {
                "id": "llama-server",
                "category": "engine",
                "installed": True,
                "status": "Ready",
                "manager": "friday",
                "home": "friday-engines",
                "path": "engines/llama.cpp",
                "bytes": 1234,
                "version": "b9000",
            },
            {
                "id": "ffmpeg",
                "category": "tool",
                "installed": False,
                "status": "Missing",
                "manager": "winget",
                "home": "machine",
                "path": "<home>/scoop/apps/ffmpeg",
                "setup": {"state": "failed", "note": r"download failed into C:\Users\someone\Downloads\ffmpeg.zip"},
            },
            {"id": "speech", "category": "voice", "installed": None, "status": "Unverified", "path": ".cache/stt"},
        ],
    }
    (root / "inventory.json").write_text(json.dumps(inventory), encoding="utf-8")
    result = tools.read_inventory(root, {})
    rows = {row["id"]: row for row in result["items"]}
    assert rows["llama-server"]["installed"] is True and rows["llama-server"]["status"] == "Ready"
    assert rows["llama-server"]["manager"] == "friday" and rows["llama-server"]["bytes"] == 1234
    assert rows["llama-server"]["path"] == "<root>/engines/llama.cpp"
    assert rows["ffmpeg"]["installed"] is False and rows["ffmpeg"]["path"] == "<home>/scoop/apps/ffmpeg"
    assert rows["ffmpeg"]["setup"] == "failed" and "someone" not in rows["ffmpeg"]["setupNote"]
    assert "<path>" in rows["ffmpeg"]["setupNote"]
    # A hidden folder keeps its dot; "installed: null" (unverified) is kept, not dropped.
    assert rows["speech"]["path"] == "<root>/.cache/stt"
    assert rows["speech"]["installed"] is None
    assert tools.read_inventory(root, {"kind": "engine"})["items"][0]["id"] == "llama-server"


def test_engine_row_shows_backend_and_tag_but_no_folder_paths(tmp_path):
    root = tmp_path / "FRIDAY"
    root.mkdir()
    inventory = {
        "schemaVersion": 2,
        "items": [
            {
                "id": "llama.cpp",
                "category": "Engine",
                "installed": True,
                "status": "Ready",
                "langs": ["hin", "eng"],
                "engine": {"backend": "cuda", "tag": "b9000", "trusted": True, "folders": ["b9000", "b8900"]},
            }
        ],
    }
    (root / "inventory.json").write_text(json.dumps(inventory), encoding="utf-8")
    row = tools.read_inventory(root, {"name": "llama"})["items"][0]
    assert row["engine"] == {"backend": "cuda", "tag": "b9000", "trusted": True}
    assert row["status"] == "Ready" and row["installed"] is True and row["langs"] == ["hin", "eng"]
