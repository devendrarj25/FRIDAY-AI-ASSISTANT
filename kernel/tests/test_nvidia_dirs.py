"""The onnxruntime CUDA provider finds the pip CUDA wheels it opens (runtime, NVRTC, nvJitLink, cuFFT, cuRAND).

No GPU, no wheel: a fake ``nvidia`` package tree on ``sys.path``.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import stt  # noqa: E402

SUB = "bin" if sys.platform == "win32" else "lib"


@pytest.fixture
def fake_nvidia(tmp_path, monkeypatch):
    root = tmp_path / "site"
    for name in ("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc", "nvjitlink", "cufft", "curand"):
        (root / "nvidia" / name / SUB).mkdir(parents=True)
        (root / "nvidia" / name / "__init__.py").write_text("", encoding="utf-8")
    monkeypatch.syspath_prepend(str(root))
    for key in [k for k in sys.modules if k == "nvidia" or k.startswith("nvidia.")]:
        monkeypatch.delitem(sys.modules, key)
    return root


def _names(folders):
    return sorted(Path(f).parent.name for f in folders)


def test_the_ctranslate2_set_is_cublas_and_cudnn_alone(fake_nvidia):
    assert _names(stt.nvidia_pip_dirs()) == ["cublas", "cudnn"]


def test_the_ort_kind_adds_the_runtime_nvrtc_nvjitlink_cufft_and_curand(fake_nvidia):
    got = _names(stt.nvidia_ort_dirs())
    assert got == sorted(["cublas", "cudnn", "cuda_runtime", "cuda_nvrtc", "nvjitlink", "cufft", "curand"])


def test_the_worker_exposes_the_ort_folders_only_when_the_card_is_wanted(fake_nvidia, monkeypatch):
    seen = []
    monkeypatch.setattr(stt, "expose_cuda_dirs", lambda folders: seen.append(list(folders)))
    monkeypatch.delenv("FRIDAY_GPU", raising=False)
    monkeypatch.delenv("FRIDAY_STT_CUDA", raising=False)
    assert stt.expose_ort_cuda_dirs() == [] and seen == []
    monkeypatch.setenv("FRIDAY_STT_CUDA", "1")
    assert len(stt.expose_ort_cuda_dirs()) == 7 and len(seen[0]) == 7


def test_a_broken_lookup_never_stops_the_worker(monkeypatch):
    monkeypatch.setenv("FRIDAY_GPU", "1")

    def boom():
        raise RuntimeError("no")

    monkeypatch.setattr(stt, "nvidia_ort_dirs", boom)
    assert stt.expose_ort_cuda_dirs() == []
