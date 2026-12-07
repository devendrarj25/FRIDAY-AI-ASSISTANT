"""Start-up hang evidence: print every thread's stack to stderr when the kernel has not finished starting in time.

``FRIDAY_KERNEL_HANG_DUMP=<seconds>`` arms it when this module is imported, which is the first project import of
``main.py``, so a stall inside any later import is covered too. The readiness run sets it, and a kernel that never
listens then says where it is stuck in ``<FRIDAY root>/logs/kernel-output.log``. The lifespan calls ``disarm()`` once
the kernel is up. Unset or not a positive number: nothing happens.
"""

from __future__ import annotations

import faulthandler
import os
import sys
from contextlib import suppress

ENV = "FRIDAY_KERNEL_HANG_DUMP"


def arm(environ: dict[str, str] | None = None) -> float:
    """Arm the dump; the seconds it was armed for (0 when it is off)."""
    env = os.environ if environ is None else environ
    try:
        seconds = float(env.get(ENV, "") or 0)
    except ValueError:
        return 0.0
    if seconds <= 0:
        return 0.0
    with suppress(Exception):
        faulthandler.dump_traceback_later(seconds, exit=False, file=sys.stderr)
        return seconds
    return 0.0


def disarm() -> None:
    with suppress(Exception):
        faulthandler.cancel_dump_traceback_later()


arm()
