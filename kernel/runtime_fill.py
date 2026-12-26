"""Fill FRIDAY's Python environment with what is missing from a requirements file, and touch nothing else.

Setup's repair (``installer/build/repair-runtime.ps1``) runs it with the environment's own Python, after every
install, update and reinstall. Plain ``pip install -r`` is wrong there in two ways:

* it asks the network on every run, so an update without the net reports packages that are all there as failed;
* it does not know that ``onnxruntime-gpu`` and ``onnxruntime-directml`` ARE ``onnxruntime``: several packages name
  the plain wheel, so pip puts the CPU build over the files of the GPU build and speech falls back to the processor.

So the file is compared with what is installed first (packages, versions, and what those need in turn). Nothing
missing: no pip, no network. Something missing: only that is installed, and with a GPU build present the plain
``onnxruntime`` is taken out of the resolved set before anything is written.

``--pins`` names the hashed closure of the Setup EXE instead (``requirements-<tag>.txt``, checked by the caller against
the pack): every line keeps its SHA-256, first from ``--find-links`` offline, then from the net at the same pins.

Exit code: 0 everything is there, 1 something is still missing, 11 a file did not match its SHA-256 (never retried).
"""

from __future__ import annotations

import argparse
import importlib.metadata as metadata
import io
import json
import os
import re
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterable
from pathlib import Path

GPU_BUILDS = ("onnxruntime-gpu", "onnxruntime-directml")
PLAIN = "onnxruntime"
HASH_MISMATCH = 11

Run = Callable[[list[str]], "tuple[int, str]"]


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name or "").strip().lower()


def requirement_lines(text: str) -> list[str]:
    """The requirement lines of a file, without comments, options and empty lines."""
    out = []
    for raw in text.replace("\\\r\n", " ").replace("\\\n", " ").splitlines():
        line = re.sub(r"(^|\s)#.*$", "", raw).strip()
        if line and not line.startswith("-"):
            out.append(line)
    return out


def installed_versions() -> dict[str, str]:
    found: dict[str, str] = {}
    for dist in metadata.distributions():
        try:
            name = norm(dist.metadata["Name"])
            if name and dist.version:
                found.setdefault(name, dist.version)
        except Exception as error:  # noqa: BLE001 - one broken record says nothing about the others
            print(f"FRIDAY: a package record could not be read ({error})")
    return found


def gpu_build(installed: dict[str, str]) -> str:
    """The GPU or DirectML build that stands for ``onnxruntime`` here, or ""."""
    return next((name for name in GPU_BUILDS if name in installed), "")


def missing_lines(lines: Iterable[str], installed: dict[str, str], requires=metadata.requires) -> list[str]:
    """The lines that are not met: absent, too old, or with a missing package below them."""
    from pip._vendor.packaging.requirements import InvalidRequirement, Requirement

    stands_in = bool(gpu_build(installed))
    seen: dict[str, bool] = {}

    def met(req: Requirement, extra: str = "") -> bool:
        if req.marker and not req.marker.evaluate({"extra": extra}):
            return True
        name = norm(req.name)
        if name == PLAIN and stands_in:
            return True
        have = installed.get(name)
        if have is None or (req.specifier and not req.specifier.contains(have, prereleases=True)):
            return False
        extras = sorted(req.extras) or [""]
        return all(whole(name, one) for one in extras)

    def whole(name: str, extra: str) -> bool:
        key = f"{name}[{extra}]"
        if key not in seen:
            seen[key] = True  # a circle of packages is met by its own members
            try:
                needs = requires(name) or []
            except metadata.PackageNotFoundError:
                needs = []
            seen[key] = all(met(Requirement(line), extra) for line in needs)
        return seen[key]

    out = []
    for line in lines:
        try:
            if not met(Requirement(line)):
                out.append(line)
        except InvalidRequirement:
            out.append(line)
    return out


def run_pip(args: list[str]) -> tuple[int, str]:
    """pip of this environment; what it prints is shown and returned."""
    child = subprocess.Popen(
        [sys.executable, "-m", "pip", *args, "--disable-pip-version-check"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    text = []
    for line in child.stdout or ():
        text.append(line)
        print(line, end="", flush=True)
    return child.wait(), "".join(text)


# The same roads as Setup's own install of the core packages: wheels only, then wheels first, then past a damaged cache,
# then the official index whatever pip.ini says.
METHODS: tuple[tuple[str, ...], ...] = (
    ("--only-binary=:all:",),
    ("--prefer-binary",),
    ("--prefer-binary", "--no-cache-dir"),
    ("--prefer-binary", "--index-url", "https://pypi.org/simple"),
)


def exact_without_plain(specs: list[str], run: Run) -> list[str] | None:
    """What pip would install for ``specs``, as exact lines without the plain onnxruntime; None when it cannot say."""
    with tempfile.TemporaryDirectory(prefix="friday-fill-") as folder:
        report = Path(folder) / "report.json"
        code, _ = run(["install", "--dry-run", "--quiet", "--prefer-binary", "--report", str(report), *specs])
        if code != 0:
            return None
        try:
            rows = json.loads(report.read_text(encoding="utf-8")).get("install") or []
        except (OSError, ValueError):
            return None
    pairs = [(row["metadata"]["name"], row["metadata"]["version"]) for row in rows]
    return [f"{name}=={version}" for name, version in pairs if norm(name) != PLAIN]


def fill(lines: list[str], run: Run = run_pip, versions=installed_versions, requires=metadata.requires) -> list[str]:
    """Install what is missing of ``lines``; returns what is still missing."""
    missing = missing_lines(lines, versions(), requires)
    if not missing:
        return []

    def attempt(specs: list[str]) -> bool:
        if gpu_build(versions()):
            exact = exact_without_plain(specs, run)
            if exact is not None:
                return not exact or run(["install", "--no-deps", "--prefer-binary", *exact])[0] == 0
            return False
        return any(run(["install", *method, *specs])[0] == 0 for method in METHODS)

    if not attempt(missing) and len(missing) > 1:
        # One package without a wheel for this Python must not keep all the others out.
        for line in missing:
            attempt([line])
    return missing_lines(lines, versions(), requires)


def install_pins(pins: Path, folder: str, run: Run = run_pip) -> int:
    """The hashed closure without the plain onnxruntime (a GPU build stands for it), offline first, then the net."""
    kept = [line for line in requirement_lines(pins.read_text(encoding="utf-8")) if pin_name(line) != PLAIN]
    if not kept or any("--hash=sha256:" not in line for line in kept):
        return 1
    with tempfile.TemporaryDirectory(prefix="friday-fill-") as private:
        chosen = Path(private) / "pins.txt"
        chosen.write_text("\n".join(kept) + "\n", encoding="utf-8")
        common = ["install", "--require-hashes", "--no-deps", "--find-links", folder, "-r", str(chosen)]
        for extra in (["--no-index"], ["--only-binary=:all:"]):
            code, said = run([*common, *extra])
            if code == 0:
                return 0
            if "DO NOT MATCH THE HASHES" in said:
                return HASH_MISMATCH
    return 1


def pin_name(line: str) -> str:
    return norm(re.split(r"[\s\[<>=!~;@]", line, maxsplit=1)[0])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--requirements", type=Path)
    parser.add_argument("--pins", type=Path)
    parser.add_argument("--find-links", default="")
    parser.add_argument(
        "--has-gpu-build", action="store_true", help="exit 0 when a GPU or DirectML ONNX Runtime is installed"
    )
    args = parser.parse_args(argv)
    os.environ.setdefault("PIP_NO_INPUT", "1")
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(errors="replace")  # Setup's console cannot show every letter of a Hindi folder name
    if args.has_gpu_build:
        return 0 if gpu_build(installed_versions()) else 1
    if args.pins:
        return install_pins(args.pins, args.find_links)
    if not args.requirements:
        parser.error("--requirements or --pins is needed")
    lines = requirement_lines(args.requirements.read_text(encoding="utf-8"))
    left = fill(lines)
    if left:
        print(f"FRIDAY: still missing: {', '.join(left)}")
        return 1
    print("FRIDAY: every package is there")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
