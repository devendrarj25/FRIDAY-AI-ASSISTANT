"""Importing the voice, transliteration and PDF modules must not load a heavy library (numpy, ONNX, PDF engines)."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

KERNEL = Path(__file__).resolve().parents[1]
HEAVY = ("numpy", "sherpa_onnx", "onnxruntime", "pdfplumber", "pypdfium2", "fitz", "pymupdf")
MODULES = (
    "stt",
    "voice_runtime",
    "tts_chain",
    "voice_text_frontend",
    "tts_kokoro",
    "lekhani_translit",
    "pdf_text",
    "document_ocr",
    "doc_writer",
)


@pytest.mark.parametrize("module", MODULES)
def test_importing_the_module_loads_no_heavy_library(module: str) -> None:
    code = (
        f"import sys; sys.path.insert(0, {str(KERNEL)!r}); import {module}; "
        f"print(sorted(m for m in {HEAVY!r} if m in sys.modules))"
    )
    done = subprocess.run([sys.executable, "-I", "-c", code], capture_output=True, text=True, timeout=60, check=False)
    assert done.returncode == 0, done.stderr[-400:]
    assert done.stdout.strip().splitlines()[-1] == "[]", (module, done.stdout)
