"""Setup's repair fills the environment: nothing missing means no pip, and no CPU ONNX Runtime over a GPU build."""

from __future__ import annotations

import hashlib
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import runtime_fill


def wheel(folder: Path, name: str, version: str, files: dict[str, str], requires: tuple[str, ...] = ()) -> Path:
    """A small pure wheel, built by hand (no build tool, no network)."""
    dist = name.replace("-", "_")
    info = f"{dist}-{version}.dist-info"
    meta = f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n"
    meta += "".join(f"Requires-Dist: {line}\n" for line in requires)
    entries = {
        **files,
        f"{info}/METADATA": meta,
        f"{info}/WHEEL": "Wheel-Version: 1.0\nGenerator: t\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    }
    record = "".join(f"{path},,\n" for path in [*entries, f"{info}/RECORD"])
    path = folder / f"{dist}-{version}-py3-none-any.whl"
    with zipfile.ZipFile(path, "w") as archive:
        for entry, text in {**entries, f"{info}/RECORD": record}.items():
            archive.writestr(entry, text)
    return path


def never(_args: list[str]) -> tuple[int, str]:
    raise AssertionError("pip was started")


def test_nothing_missing_starts_no_pip() -> None:
    have = {"numpy": "2.4.0", "rapidocr": "3.9.0", "onnxruntime-gpu": "1.29.0"}
    needs = {"rapidocr": ["onnxruntime>=1.20", "tomli; python_version < '3'"]}
    lines = ["numpy>=2", "onnxruntime>=1.32.0", "rapidocr>=3", "pywin32; sys_platform == 'nowhere'"]
    left = runtime_fill.fill(lines, never, lambda: have, lambda name: needs.get(name))
    assert left == []


def test_what_is_absent_old_or_lacks_a_part_is_missing() -> None:
    have = {"numpy": "1.0", "chromadb": "1.5.0"}
    needs = {"chromadb": ["tokenizers>=0.20"]}
    lines = ["numpy>=2", "chromadb>=1", "bleak"]
    assert runtime_fill.missing_lines(lines, have, lambda name: needs.get(name)) == lines


def test_one_package_without_a_wheel_does_not_keep_the_others_out() -> None:
    have: dict[str, str] = {}

    def pip(args: list[str]) -> tuple[int, str]:
        specs = [a for a in args[1:] if not a.startswith("-") and not a.startswith("http")]
        if "never-built" in specs:
            return 1, ""
        have.update(dict.fromkeys(specs, "1.0"))
        return 0, ""

    left = runtime_fill.fill(["bleak", "never-built", "mss"], pip, lambda: have, lambda _name: None)
    assert left == ["never-built"]


def test_with_a_gpu_build_the_plain_wheel_is_taken_out_of_the_set(tmp_path: Path) -> None:
    """Real pip in a real environment: the package that names the plain wheel is installed, the GPU files stay."""
    house = tmp_path / "घर & wheels (1)"
    house.mkdir()
    gpu = wheel(house, "onnxruntime-gpu", "1.29.0", {"onnxruntime/build.txt": "gpu"})
    wheel(house, "onnxruntime", "1.32.0", {"onnxruntime/build.txt": "cpu"})
    ocr = wheel(house, "rapidocr", "3.9.0", {"rapidocr/__init__.py": ""}, ("onnxruntime>=1.20",))
    env = tmp_path / "env"
    subprocess.run([sys.executable, "-m", "venv", str(env)], check=True)
    python = env / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    subprocess.run([str(python), "-m", "pip", "install", "--no-index", "-q", str(gpu)], check=True)
    build = next(env.rglob("onnxruntime/build.txt"))
    script = Path(runtime_fill.__file__)
    wanted = tmp_path / "capabilities.txt"
    wanted.write_text("# extras\nonnxruntime>=1.32.0\nrapidocr>=3  # reads pictures\n", encoding="utf-8")
    offline = {**os.environ, "PIP_NO_INDEX": "1", "PIP_FIND_LINKS": house.as_uri()}

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(python), str(script), *args],
            env=offline,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

    assert run("--has-gpu-build").returncode == 0
    done = run("--requirements", str(wanted))
    assert done.returncode == 0, done.stdout + done.stderr
    assert build.read_text() == "gpu"
    assert list(env.rglob("rapidocr/__init__.py"))
    assert not list(env.rglob("onnxruntime-1.32.0.dist-info"))
    again = run("--requirements", str(wanted))
    assert again.stdout.strip() == "FRIDAY: every package is there"

    def pin(name: str, version: str, file: Path, digest: str = "") -> str:
        digest = digest or hashlib.sha256(file.read_bytes()).hexdigest()
        return f"{name}=={version} --hash=sha256:{digest}\n"

    pins = tmp_path / "requirements-cp314.txt"
    cpu = house / "onnxruntime-1.32.0-py3-none-any.whl"
    pins.write_text(pin("onnxruntime", "1.32.0", cpu) + pin("rapidocr", "3.9.0", ocr), encoding="utf-8")
    done = run("--pins", str(pins), "--find-links", str(house))
    assert done.returncode == 0, done.stdout + done.stderr
    assert build.read_text() == "gpu"
    subprocess.run([str(python), "-m", "pip", "uninstall", "-y", "-q", "rapidocr"], check=True)
    pins.write_text(pin("rapidocr", "3.9.0", ocr, "0" * 64), encoding="utf-8")
    assert run("--pins", str(pins), "--find-links", str(house)).returncode == runtime_fill.HASH_MISMATCH
