"""Kernel tests import a sibling test module by its own name, never as ``tests.<name>``.

``kernel/tests`` has no ``__init__.py``, so ``tests`` would be a namespace package, and any wheel that installs a
top-level ``tests`` package or module (indic-transliteration and roman both do) wins over it: every file that wrote
``from tests.test_x import ...`` then failed to collect on the hosted kernel lanes. conftest.py puts this folder on
``sys.path``, so ``from test_x import ...`` finds the sibling whatever else is installed.
"""

from __future__ import annotations

import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE_IMPORT = re.compile(r"^\s*(from\s+tests\.|import\s+tests\.)", re.MULTILINE)


def test_no_test_file_imports_a_sibling_through_the_tests_package() -> None:
    offenders = [p.name for p in sorted(HERE.rglob("*.py")) if PACKAGE_IMPORT.search(p.read_text(encoding="utf-8"))]
    assert offenders == []


def test_the_sibling_folder_is_on_the_path_first() -> None:
    import sys

    assert str(HERE) in sys.path
