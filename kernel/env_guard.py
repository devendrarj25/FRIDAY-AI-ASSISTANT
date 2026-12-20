"""FRIDAY · environment and network guards for anything FRIDAY spawns or fetches.

Two rules live here, shared by every kernel module that runs a command or
opens a URL, so neither can be forgotten in one place and enforced in another:

1. A subprocess never sees a credential. Commands FRIDAY runs are written by a
   model or by a plugin; if such a command inherited the kernel environment it
   could print the tool-authority secret and mint its own approvals for shell,
   filesystem and PC control, defeating the whole permission system.
2. A "safe"-tier fetch never reaches a non-public address. Otherwise the one
   tool that runs WITHOUT owner approval becomes an SSRF lever pointed at
   FRIDAY's own kernel on loopback, at the LAN, or at a metadata endpoint.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import shutil
import socket
from urllib.parse import urlsplit

SECRET_ENV_PATTERN = re.compile(
    r"(SECRET|TOKEN|API_?KEY|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|SIGNING|SESSION)",
    re.IGNORECASE,
)

#: Kernel-internal vars a child never needs, secret-looking or not.
SECRET_ENV_NAMES = {
    "FRIDAY_TOOL_AUTHORITY_SECRET",
    "FRIDAY_BRIDGE_TOKEN",
}


#: The environment this kernel was started with. A refreshed variable from the desktop's record replaces a value only
#: while it is still the inherited one: a value the kernel set for itself (TESSDATA_PREFIX for OCR) is never undone.
_START_ENV = {key.upper(): value for key, value in os.environ.items()}

_VAR_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _record(root: str | None) -> dict:
    """runtime/managed-path.json (written by electron/managed-path.cjs), or {}."""
    base = root if root is not None else os.environ.get("FRIDAY_ROOT", "")
    if not base:
        return {}
    try:
        with open(os.path.join(base, "runtime", "managed-path.json"), encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _managed_list(key: str, root: str | None) -> list[str]:
    dirs = _record(root).get(key, [])
    if not isinstance(dirs, list):
        return []
    # An absolute folder only: "." or a relative name would resolve against whatever folder the kernel runs in.
    return [d for d in dirs if isinstance(d, str) and d and os.path.isabs(d) and os.path.isdir(d)]


def managed_dirs(root: str | None = None) -> list[str]:
    """Folders of tools FRIDAY installed for herself (runtime/managed-path.json).

    The desktop writes the list after every scan and install, so a command the
    kernel starts can use a tool FRIDAY installed after the kernel began.
    """
    return _managed_list("dirs", root)


def managed_first_dirs(root: str | None = None) -> list[str]:
    """Folders that go in FRONT of PATH ("first" in runtime/managed-path.json), as the desktop does."""
    return _managed_list("first", root)


def managed_registry_dirs(root: str | None = None) -> list[str]:
    """The Machine and User PATH folders of the Windows registry, as the desktop last read them ("registry").

    A program whose installer only added a PATH entry after the kernel started (Pandoc, Ollama, a winget portable)
    is found and run without a kernel restart.
    """
    return _managed_list("registry", root)


def _safe_name(name: object) -> bool:
    text = str(name or "")
    return bool(
        _VAR_NAME.match(text)
        and text.upper() != "PATH"
        and not text.upper().startswith("FRIDAY_")
        and text not in SECRET_ENV_NAMES
        and not SECRET_ENV_PATTERN.search(text)
    )


def managed_vars(root: str | None = None) -> dict[str, str]:
    """The allow-listed variables Windows holds now ("vars": CUDA_PATH, JAVA_HOME, TESSDATA_PREFIX ...).

    The desktop reads them from the registry (electron/windows-path.cjs ENV_NAMES); nothing secret-looking passes.
    """
    raw = _record(root).get("vars", {})
    if not isinstance(raw, dict):
        return {}
    return {
        str(name): value
        for name, value in raw.items()
        if _safe_name(name) and isinstance(value, str) and value and "\0" not in value
    }


def managed_unset(root: str | None = None) -> list[str]:
    """Variables Windows no longer holds ("unset"): an inherited copy of one is dropped from a child's environment."""
    raw = _record(root).get("unset", [])
    return [str(n) for n in raw if _safe_name(n)] if isinstance(raw, list) else []


def managed_programs(root: str | None = None) -> dict[str, str]:
    """Programs registered under App Paths ("programs": exe name -> full path), only files that exist."""
    raw = _record(root).get("programs", {})
    if not isinstance(raw, dict):
        return {}
    return {
        str(name).lower(): file
        for name, file in raw.items()
        if isinstance(file, str) and file and os.path.isabs(file) and os.path.isfile(file)
    }


def _key(env: dict, name: str) -> str | None:
    lower = name.lower()
    return next((key for key in env if key.lower() == lower), None)


def _apply_vars(clean: dict, root: str | None) -> None:
    """Fresh registry values replace inherited ones; a value this kernel changed for itself is left alone."""
    for name, value in managed_vars(root).items():
        key = _key(clean, name)
        if key is None or clean[key] == _START_ENV.get(name.upper()):
            clean[key or name] = value
    for name in managed_unset(root):
        key = _key(clean, name)
        if key is not None and clean[key] == _START_ENV.get(name.upper()):
            del clean[key]


def child_env(base: dict | None = None, extra: dict | None = None) -> dict:
    """The environment a spawned tool/command/app is allowed to see."""
    source = dict(os.environ if base is None else base)
    clean = {
        key: value
        for key, value in source.items()
        if key not in SECRET_ENV_NAMES and not SECRET_ENV_PATTERN.search(key)
    }
    root = clean.get("FRIDAY_ROOT") or (extra or {}).get("FRIDAY_ROOT")
    # What Windows holds now (CUDA_PATH after a CUDA install, a TESSDATA_PREFIX setup cleared), before `extra`, which
    # always wins for this one spawn.
    _apply_vars(clean, root)
    if extra:
        clean.update(extra)
    # The process's own entries first, then the registry PATH folders the desktop read (Machine;User, as Windows
    # orders them), then FRIDAY's managed tools, so an installed Git or Node still wins and FRIDAY's copy only fills
    # a gap.
    managed = managed_dirs(root)
    first = managed_first_dirs(root)
    registry = managed_registry_dirs(root)
    if managed or first or registry:
        key = "Path" if "Path" in clean and "PATH" not in clean else "PATH"
        front: list[str] = []
        for d in first:
            if d.lower() not in {f.lower() for f in front}:
                front.append(d)
        front_seen = {f.lower() for f in front}
        parts = [p for p in clean.get(key, "").split(os.pathsep) if p and p.lower() not in front_seen]
        seen = {p.lower() for p in parts} | front_seen
        for d in registry + managed:
            if d.lower() not in seen:
                parts.append(d)
                seen.add(d.lower())
        clean[key] = os.pathsep.join(front + parts)
    return clean


def which(name: str, env: dict | None = None) -> str | None:
    """Find a program the way a spawned child will run it: on child_env()'s PATH, then under App Paths.

    The one kernel-side locator: plain shutil.which reads only the PATH the kernel started with, so a tool installed
    afterwards (winget, setup, the Install Manager) read as missing while the desktop showed it Ready. PATHEXT
    stays Windows' own rule.
    """
    if not name:
        return None
    current = child_env(env)
    search = current.get("PATH") or current.get("Path") or None
    found = shutil.which(name, path=search)
    if found:
        return found
    programs = managed_programs(current.get("FRIDAY_ROOT"))
    base = os.path.basename(str(name)).lower()
    for candidate in (base, base if base.endswith(".exe") else f"{base}.exe"):
        if candidate in programs:
            return programs[candidate]
    return None


def _blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local  # covers 169.254.169.254 (cloud metadata)
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    )


def guard_public_url(url: str, resolve=None) -> None:
    """Refuse anything that is not a plain public http(s) address.

    Blocks loopback, private ranges, link-local/metadata, reserved space and
    non-http schemes (file:, ftp:, gopher:), resolving the host first so a
    name that points at 127.0.0.1 is caught too. Raises PermissionError.

    `resolve` defaults to `socket.getaddrinfo`. Tests pass a fake so a public
    name is classified without a live DNS lookup. Production callers omit it.
    """
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise PermissionError(f"blocked URL scheme: {parts.scheme or 'none'}")
    host = (parts.hostname or "").strip("[]")
    if not host:
        raise PermissionError("blocked URL: no host")
    lookup = socket.getaddrinfo if resolve is None else resolve
    port = parts.port or (443 if parts.scheme == "https" else 80)
    try:
        infos = lookup(host, port)
    except OSError as exc:
        raise PermissionError(f"blocked URL: {host} does not resolve ({exc})") from exc
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if _blocked_ip(address):
            raise PermissionError(f"blocked URL: {host} resolves to non-public {address}")
