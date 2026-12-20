"""Speech uses the graphics card when the CUDA 12 libraries that pip installs are present, and only then."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import stt  # noqa: E402


def _fake_nvidia(tmp_path: Path, with_cudnn: bool = True) -> list[Path]:
    sub = "bin" if os.name == "nt" else "lib"
    cublas = tmp_path / "nvidia" / "cublas" / sub
    cublas.mkdir(parents=True)
    (cublas / ("cublas64_12.dll" if os.name == "nt" else "libcublas.so.12")).write_bytes(b"x")
    folders = [cublas]
    if with_cudnn:
        cudnn = tmp_path / "nvidia" / "cudnn" / sub
        cudnn.mkdir(parents=True)
        (cudnn / ("cudnn64_9.dll" if os.name == "nt" else "libcudnn.so.9")).write_bytes(b"x")
        if os.name == "nt":  # the cuDNN 9 sub-libraries CTranslate2 opens beside it (stt.CUDNN9_WINDOWS_PARTS)
            for part in stt.CUDNN9_WINDOWS_PARTS:
                (cudnn / part).write_bytes(b"x")
        folders.append(cudnn)
    return folders


def _clean_env(monkeypatch):
    for key in ("FRIDAY_GPU", "FRIDAY_STT_CUDA", "CUDA_PATH", "LD_LIBRARY_PATH"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("PATH", "")


def test_nothing_asked_means_cpu_even_with_libraries(tmp_path, monkeypatch):
    _clean_env(monkeypatch)
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: _fake_nvidia(tmp_path))
    assert stt.cuda_runtime_ready() is False
    assert stt.choose_stt_device(False)["device"] == "cpu"


def test_asked_with_both_pip_libraries_uses_the_card(tmp_path, monkeypatch):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    folders = _fake_nvidia(tmp_path)
    exposed: list[list[Path]] = []
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: folders)
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda dirs: exposed.append(list(dirs)))
    assert stt.cuda_runtime_ready() is True
    assert exposed == [folders]
    assert stt.choose_stt_device(True)["device"] == "cuda"


def test_one_missing_library_stays_on_the_cpu(tmp_path, monkeypatch):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: _fake_nvidia(tmp_path, with_cudnn=False))
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda dirs: None)
    assert stt.cuda_runtime_ready() is False


def test_pip_folders_are_found_from_the_installed_wheels(tmp_path, monkeypatch):
    _fake_nvidia(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    import importlib

    importlib.invalidate_caches()
    found = stt.nvidia_pip_dirs()
    names = sorted(folder.parent.name for folder in found)
    assert names == ["cublas", "cudnn"]


def test_exposing_folders_puts_them_on_the_path(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", "")
    folders = _fake_nvidia(tmp_path)
    stt.expose_cuda_dirs(folders)
    assert str(folders[0]) in os.environ["PATH"].split(os.pathsep)


def _toolkit(tmp_path: Path, name: str) -> Path:
    """A CUDA toolkit folder with both libraries in bin/ (Windows) or lib64/ (Linux)."""
    folder = tmp_path / name / ("bin" if os.name == "nt" else "lib64")
    folder.mkdir(parents=True)
    for lib in ("cublas64_12.dll", "cudnn64_9.dll") if os.name == "nt" else ("libcublas.so.12", "libcudnn.so.9"):
        (folder / lib).write_bytes(b"x")
    if os.name == "nt":
        for part in stt.CUDNN9_WINDOWS_PARTS:
            (folder / part).write_bytes(b"x")
    return folder


def _record(root: Path, values: dict) -> None:
    (root / "runtime").mkdir(parents=True, exist_ok=True)
    (root / "runtime" / "managed-path.json").write_text(json.dumps({"vars": values}), encoding="utf-8")


def test_a_cuda_install_made_after_start_is_read_from_the_refreshed_record(tmp_path, monkeypatch):
    _clean_env(monkeypatch)
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    monkeypatch.setattr(stt, "nvidia_pip_dirs", lambda: [])
    exposed: list[list[Path]] = []
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda dirs: exposed.append(list(dirs)))
    root = tmp_path / "FRIDAY"
    root.mkdir()
    monkeypatch.setenv("FRIDAY_ROOT", str(root))
    assert stt.cuda_runtime_ready() is False
    # The desktop re-read Windows after the CUDA 12 install: only the versioned CUDA_PATH_V12_6 names it.
    libs = _toolkit(tmp_path, "cuda12")
    _record(root, {"CUDA_PATH_V12_6": str(tmp_path / "cuda12")})
    assert stt.cuda_runtime_ready() is True
    # The process's own PATH never had that folder, so it is exposed to the loader.
    assert exposed and libs in exposed[-1]


def test_cuda_toolkit_dirs_lists_cuda_path_then_versioned_newest_first():
    env = {
        "CUDA_PATH": "/opt/cuda13",
        "CUDA_PATH_V12_4": "/opt/cuda124",
        "cuda_path_v12_10": "/opt/cuda1210",
        "CUDA_PATH_V13_0": "/opt/cuda13",
        "CUDA_PATH_X": "/nope",
    }
    assert stt.cuda_toolkit_dirs(env) == ["/opt/cuda13", "/opt/cuda1210", "/opt/cuda124"]
    assert stt.cuda_toolkit_dirs({}) == []
