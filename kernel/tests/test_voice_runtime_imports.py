"""Every third-party package the kernel's listen and speak modules import is checked by setup (or named on-demand).

scripts/setup-python.cjs VOICE_RUNTIME_CHECKS is the list the voice-runtimes step verifies ("checking what the kernel
imports to listen and speak"). A voice module that starts importing a new package fails here until that package is a row
there or is named in VOICE_IMPORTS_NOT_INSTALLED_BY_SETUP with a reason.
"""

from __future__ import annotations

import ast
import re
import sys
import unittest
from pathlib import Path

KERNEL = Path(__file__).resolve().parent.parent
SETUP = (KERNEL.parent / "scripts" / "setup-python.cjs").read_text(encoding="utf-8")
VOICE_FILE = re.compile(
    r"stt|voice|tts|vad|denoise|echo|wake|whisper|ear|audio|endpointer|ort_prov|mel_|hindi|speech|turn_|ctc|rnnt|"
    r"transducer|stream|hotword|lekhani|language_seg|transcript|text_norm|glossary|la2|shruti|nemo|hinglish"
)
# Packages that are the kernel's own startup surface (kernel/requirements.txt), not a voice runner.
NOT_VOICE_RUNTIME = {"fastapi", "uvicorn", "httpx", "pydantic", "yaml"}


def checks() -> list[dict]:
    block = SETUP[SETUP.index("const VOICE_RUNTIME_CHECKS = [") :]
    block = block[: block.index("];")]
    rows = re.findall(
        r'\{\s*id: "([^"]+)",\s*module: "([^"]+)",\s*pip: "([^"]+)",\s*required: (true|false),?\s*\}',
        block,
    )
    return [{"id": a, "module": b, "pip": c, "required": d == "true"} for a, b, c, d in rows]


def not_installed() -> set[str]:
    block = SETUP[SETUP.index("const VOICE_IMPORTS_NOT_INSTALLED_BY_SETUP = {") :]
    block = block[: block.index("};")]
    return set(re.findall(r"^\s+(\w+):", block, flags=re.M))


def local_modules() -> set[str]:
    return {path.stem for path in KERNEL.glob("*.py")}


def voice_imports() -> dict[str, set[str]]:
    """Top-level package -> the kernel voice files importing it (static imports and importlib/find_spec literals)."""
    found: dict[str, set[str]] = {}
    local = local_modules()
    for path in sorted(KERNEL.glob("*.py")):
        if not VOICE_FILE.search(path.stem):
            continue
        text = path.read_text(encoding="utf-8")
        names: set[str] = set()
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.Import):
                names.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                names.add(node.module.split(".")[0])
        names.update(re.findall(r'(?:find_spec|import_module|_import)\(\s*"([A-Za-z_]\w*)"', text))
        for name in names:
            if name in sys.stdlib_module_names or name in local or name == "__future__":
                continue
            found.setdefault(name, set()).add(path.name)
    return found


class VoiceRuntimeImportCoverage(unittest.TestCase):
    def test_the_table_parsed(self):
        rows = checks()
        self.assertGreaterEqual(len(rows), 12)
        self.assertTrue(not_installed())

    def test_every_voice_import_is_checked_or_named_as_on_demand(self):
        covered = {row["module"] for row in checks()} | not_installed() | NOT_VOICE_RUNTIME
        missing = {name: sorted(files) for name, files in voice_imports().items() if name not in covered}
        self.assertEqual(
            missing, {}, "add each package to VOICE_RUNTIME_CHECKS or VOICE_IMPORTS_NOT_INSTALLED_BY_SETUP"
        )

    def test_the_default_listen_and_speak_path_is_required(self):
        required = {row["id"] for row in checks() if row["required"]}
        for needed in ("faster-whisper", "av", "supertonic", "onnxruntime", "numpy", "soundfile"):
            self.assertIn(needed, required)
        optional = {row["id"] for row in checks() if not row["required"]}
        for name in ("edge-tts", "moonshine-voice", "pyaec", "sherpa-onnx", "sentencepiece", "sounddevice"):
            self.assertIn(name, optional)

    def test_a_package_is_not_both_checked_and_named_on_demand(self):
        self.assertEqual({row["module"] for row in checks()} & not_installed(), set())

    def test_every_checked_package_is_in_a_requirements_file_setup_installs(self):
        listed = ""
        for name in ("requirements.txt", "requirements-capabilities.txt"):
            listed += (KERNEL / name).read_text(encoding="utf-8").lower()
        for row in checks():
            if row["id"] == "ctranslate2":
                continue  # installed as faster-whisper's dependency
            self.assertTrue(
                re.search(rf"^{re.escape(row['pip'])}(\[[^\]]+\])?(>=|==)", listed, flags=re.M),
                f"{row['pip']} is in a requirements file",
            )

    def test_the_scan_sees_the_known_voice_imports(self):
        seen = voice_imports()
        for name in (
            "faster_whisper",
            "supertonic",
            "soundfile",
            "pyaec",
            "moonshine_voice",
            "sherpa_onnx",
            "sentencepiece",
        ):
            self.assertIn(name, seen)


if __name__ == "__main__":
    unittest.main()
