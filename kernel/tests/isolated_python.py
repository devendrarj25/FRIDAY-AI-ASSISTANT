"""The interpreter flags a test uses to run a toolkit helper the way the app does: isolated.

The app runs a helper with ``python -I`` from FRIDAY's own venv, whose packages live in the venv's site-packages,
so ``-I`` (no user site, no PYTHON* variables, no script folder on the path) still finds them. A hosted runner's
``pip install`` falls back to the user site (``~/.local``) when the system site is not writable, and ``-I`` hides
that. There the test drops only the user-site part of ``-I``: ``-E -P`` still ignores the PYTHON* variables and
the script folder, so the helper is as isolated as it can be while it sees the packages that were installed.
"""

from __future__ import annotations

import site
import sys
from importlib.util import find_spec
from pathlib import Path


def _in_user_site(module: str) -> bool:
    spec = find_spec(module)
    origin = getattr(spec, "origin", None) if spec else None
    if not origin:
        return False
    user = site.getusersitepackages() if site.ENABLE_USER_SITE else None
    return bool(user) and Path(origin).resolve().is_relative_to(Path(user).resolve())


def isolated_argv(script: str | Path, *needs: str) -> list[str]:
    """``[python, flags..., script]``: ``-I``, or ``-E -P`` when a needed package sits in the user site."""
    flags = ["-E", "-P"] if any(_in_user_site(name) for name in needs) else ["-I"]
    return [sys.executable, *flags, str(script)]
