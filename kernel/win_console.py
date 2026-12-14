"""FRIDAY - keep child processes from flashing a console window on Windows.

The kernel is started without a window of its own, so a console program it
spawns would open (and flash) a fresh console unless it is created with
CREATE_NO_WINDOW. ``hidden()`` adds that flag to one call; ``install()`` is the
backstop for call sites nobody migrated. GUI children are never hidden: no
startupinfo or SW_HIDE is ever set, only the creation flag.
"""

from __future__ import annotations

import subprocess
import sys

CREATE_NO_WINDOW = 0x08000000
CREATE_NEW_CONSOLE = 0x00000010
DETACHED_PROCESS = 0x00000008
#: Popen.__init__ takes creationflags as its 14th positional argument after self.
_CREATIONFLAGS_POSITION = 13
_MARK = "_friday_win_console"


def hidden(kwargs: dict | None = None, platform: str | None = None) -> dict:
    """Keyword arguments that keep a child console-less: ``subprocess.run(cmd, **hidden())``."""
    if (platform if platform is not None else sys.platform) != "win32":
        return {}
    existing = int((kwargs or {}).get("creationflags") or 0)
    return {"creationflags": existing | CREATE_NO_WINDOW}


def run(*args, **kwargs):
    """``subprocess.run`` with no console window; looked up at call time so patches keep working."""
    return subprocess.run(*args, **{**kwargs, **hidden(kwargs)})


def Popen(*args, **kwargs):  # noqa: N802 - mirrors subprocess.Popen
    """``subprocess.Popen`` with no console window; looked up at call time."""
    return subprocess.Popen(*args, **{**kwargs, **hidden(kwargs)})


def install(platform: str | None = None, popen: type | None = None) -> bool:
    """Wrap ``Popen.__init__`` once so a child started without creationflags gets CREATE_NO_WINDOW.

    A call that asks for CREATE_NEW_CONSOLE or DETACHED_PROCESS, or passes creationflags positionally, is left
    alone. Returns True when the wrapper is in place (already or now), False off Windows.
    """
    if (platform if platform is not None else sys.platform) != "win32":
        return False
    target = popen if popen is not None else subprocess.Popen
    original = target.__init__
    if getattr(original, _MARK, False):
        return True

    def init(self, *args, **kwargs):
        if len(args) <= _CREATIONFLAGS_POSITION:
            flags = int(kwargs.get("creationflags") or 0)
            if not flags & (CREATE_NEW_CONSOLE | DETACHED_PROCESS):
                kwargs["creationflags"] = flags | CREATE_NO_WINDOW
        original(self, *args, **kwargs)

    setattr(init, _MARK, True)
    target.__init__ = init  # type: ignore[method-assign]
    return True
