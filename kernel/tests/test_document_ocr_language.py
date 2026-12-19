"""A scanned PDF is read with the same OCR language the screen reader uses: hin+eng when Hindi data is installed."""

from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import control  # noqa: E402
import document_ocr  # noqa: E402


class FakePage:
    def __init__(self):
        self.textpage_language: str | None = None

    def get_pixmap(self, dpi=200, alpha=False):
        return types.SimpleNamespace(tobytes=lambda fmt: b"png")

    def get_textpage_ocr(self, language="eng", dpi=200, full=True):
        self.textpage_language = language
        return object()

    def get_text(self, kind, textpage=None):
        return "text from the page"


def _modules(langs: list[str], cmd: str = "/opt/tesseract"):
    pytesseract = types.SimpleNamespace(
        pytesseract=types.SimpleNamespace(tesseract_cmd=cmd),
        image_to_string=lambda image, lang: langs.append(lang) or "नमस्ते hello world",
    )
    image_module = types.SimpleNamespace(open=lambda data: object())
    pil = types.SimpleNamespace(Image=image_module)
    return {"pytesseract": pytesseract, "PIL": pil, "PIL.Image": image_module}


class DocumentOcrLanguageTests(unittest.TestCase):
    def _ocr(self, installed: list[str]):
        used: list[str] = []
        with (
            mock.patch.dict(sys.modules, _modules(used)),
            mock.patch.object(document_ocr.shutil, "which", return_value="/opt/tesseract"),
            mock.patch.object(control, "_tesseract_languages", return_value=installed),
            mock.patch.object(control, "_user_tessdata", return_value=None),
            mock.patch.dict(control._OCR_LANG_CACHE, clear=True),
        ):
            text, error = document_ocr._ocr_page(FakePage())
        return used, text, error

    def test_uses_hindi_plus_english_when_the_hindi_data_is_installed(self):
        used, text, error = self._ocr(["eng", "hin", "osd"])
        self.assertEqual(used, ["hin+eng"])
        self.assertIsNone(error)
        self.assertIn("नमस्ते", text)

    def test_keeps_english_when_there_is_no_hindi_data(self):
        used, _text, error = self._ocr(["eng", "osd"])
        self.assertEqual(used, ["eng"])
        self.assertIsNone(error)

    def test_falls_back_to_english_when_the_language_probe_breaks(self):
        used: list[str] = []
        with (
            mock.patch.dict(sys.modules, _modules(used)),
            mock.patch.object(document_ocr.shutil, "which", return_value="/opt/tesseract"),
            mock.patch.object(control, "ocr_language", side_effect=RuntimeError("probe failed")),
        ):
            document_ocr._ocr_page(FakePage())
        self.assertEqual(used, ["eng"])

    def test_the_pymupdf_textpage_fallback_uses_the_same_language(self):
        page = FakePage()
        broken = {"pytesseract": None}
        with (
            mock.patch.dict(sys.modules, broken),
            mock.patch.object(document_ocr.shutil, "which", return_value="/opt/tesseract"),
            mock.patch.object(control, "_tesseract_languages", return_value=["eng", "hin"]),
            mock.patch.object(control, "_user_tessdata", return_value=None),
            mock.patch.dict(control._OCR_LANG_CACHE, clear=True),
        ):
            document_ocr._ocr_page(page)
        self.assertEqual(page.textpage_language, "hin+eng")

    def test_finds_the_engine_in_its_install_folder_when_it_is_not_on_path(self):
        used: list[str] = []
        modules = _modules(used, cmd="tesseract")
        installed = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(document_ocr.shutil, "which", return_value=None),
            mock.patch.object(control, "_tesseract_binary", return_value=installed),
            mock.patch.object(control, "_tesseract_languages", return_value=["eng", "hin", "osd"]),
            mock.patch.object(control, "_user_tessdata", return_value=None),
            mock.patch.dict(control._OCR_LANG_CACHE, clear=True),
        ):
            text, error = document_ocr._ocr_page(FakePage())
        self.assertIsNone(error)
        self.assertEqual(modules["pytesseract"].pytesseract.tesseract_cmd, installed)
        self.assertEqual(used, ["hin+eng"])
        self.assertIn("नमस्ते", text)

    def test_keeps_a_command_the_owner_already_configured(self):
        used: list[str] = []
        modules = _modules(used, cmd="/custom/tesseract")
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(document_ocr.shutil, "which", return_value="/usr/bin/tesseract"),
            mock.patch.object(control, "_tesseract_languages", return_value=["eng"]) as probed,
            mock.patch.object(control, "_user_tessdata", return_value=None),
            mock.patch.dict(control._OCR_LANG_CACHE, clear=True),
        ):
            document_ocr._ocr_page(FakePage())
        self.assertEqual(modules["pytesseract"].pytesseract.tesseract_cmd, "/custom/tesseract")
        self.assertEqual(used, ["eng"])
        # the language is read from the engine that really runs, not from another one on PATH
        self.assertTrue(probed.call_args_list)
        self.assertTrue(all(call.args[0] == "/custom/tesseract" for call in probed.call_args_list))

    def test_says_the_engine_is_missing_instead_of_calling_the_bare_default(self):
        used: list[str] = []
        with (
            mock.patch.dict(sys.modules, _modules(used, cmd="tesseract")),
            mock.patch.object(document_ocr.shutil, "which", return_value=None),
            mock.patch.object(control, "_tesseract_binary", return_value=None),
        ):
            text, error = document_ocr._ocr_page(FakePage())
        self.assertEqual(text, "")
        self.assertIn("not found", error or "")
        self.assertEqual(used, [])

    def test_the_textpage_fallback_finds_the_engine_in_its_install_folder(self):
        page = FakePage()
        installed = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        probed: list[str] = []

        def languages(binary, env=None):
            probed.append(binary)
            return ["eng", "hin"]

        with (
            mock.patch.dict(sys.modules, {"pytesseract": None}),
            mock.patch.object(document_ocr.shutil, "which", return_value=None),
            mock.patch.object(control, "_tesseract_binary", return_value=installed),
            mock.patch.object(control, "_tesseract_languages", side_effect=languages),
            mock.patch.object(control, "_user_tessdata", return_value=None),
            mock.patch.dict(control._OCR_LANG_CACHE, clear=True),
        ):
            document_ocr._ocr_page(page)
        self.assertEqual(page.textpage_language, "hin+eng")
        self.assertEqual(probed[0], installed)

    def test_probe_reports_the_engine_in_its_install_folder(self):
        installed = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        with (
            mock.patch.object(document_ocr.shutil, "which", return_value=None),
            mock.patch.object(control, "_tesseract_binary", return_value=installed),
        ):
            report = document_ocr.probe()
        self.assertTrue(report["tesseract"])
        self.assertEqual(report["tesseractPath"], installed)


if __name__ == "__main__":
    unittest.main()
