"""The free memory of the voice loop proof, as FRIDAY's speech workers read it (see ../surroundings.cjs).

Python imports this file by itself when its folder is on the module path. Only the proof puts it there, and only
/proc/meminfo reads differently.
"""

import builtins
import io
import os

_open = builtins.open
_FILE = os.environ.get("FRIDAY_PROOF_FREE_MB", "")


def _with_proof_memory(name, *args, **kwargs):
    if name != "/proc/meminfo":
        return _open(name, *args, **kwargs)
    with _open(name, encoding="utf-8") as handle:
        rows = handle.read().splitlines()
    try:
        with _open(_FILE, encoding="utf-8") as handle:
            free = int(handle.read())
        rows = [f"MemAvailable: {free * 1024} kB" if row.startswith("MemAvailable:") else row for row in rows]
    except (OSError, ValueError):
        pass  # no figure of the proof: the real one
    return io.StringIO("\n".join(rows))


if _FILE:
    builtins.open = _with_proof_memory
