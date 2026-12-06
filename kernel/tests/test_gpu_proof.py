"""The bounded GPU speech proof: every branch runs with injected fakes (no GPU, no package, no network)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

KERNEL = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(KERNEL))

import gpu_proof  # noqa: E402


class FakeCt2:
    def __init__(self, devices: int = 1, error: Exception | None = None):
        self.devices = devices
        self.error = error

    def get_cuda_device_count(self) -> int:
        if self.error:
            raise self.error
        return self.devices


class FakeModel:
    opened: list[tuple[str, str, str]] = []
    fail_kinds: set[str] = set()

    def __init__(self, folder, device="cpu", compute_type="int8", local_files_only=False):
        assert local_files_only is True, "the proof must never download"
        FakeModel.opened.append((Path(folder).name, device, compute_type))
        if compute_type in FakeModel.fail_kinds:
            raise ValueError(f"{compute_type} is not supported")

    def transcribe(self, clip, **kwargs):
        assert len(clip) == int(gpu_proof.CLIP_SECONDS * gpu_proof.SAMPLE_RATE)
        return iter(()), {}


def make_root(*sizes: str) -> str:
    tmp = tempfile.mkdtemp()
    for size in sizes:
        folder = Path(tmp) / "cache" / "stt" / size
        folder.mkdir(parents=True)
        (folder / "config.json").write_text("{}")
        (folder / "model.bin").write_bytes(b"x")
    return tmp


def proof(root, ct2=None, **kwargs):
    FakeModel.opened = []
    ticks = iter(range(0, 100000, 250))
    return gpu_proof.run_proof(
        kwargs.pop("planned", "large-v3-turbo"),
        kwargs.pop("compute", "int8_float16"),
        root,
        ct2=ct2 or FakeCt2(),
        model_cls=FakeModel,
        clock=lambda: next(ticks) / 1000,
        expose=lambda: None,
        **kwargs,
    )


class GpuProofTests(unittest.TestCase):
    def setUp(self):
        FakeModel.fail_kinds = set()

    def test_planned_model_on_cuda_passes(self):
        got = proof(make_root("large-v3-turbo", "small"))
        self.assertTrue(got["ok"])
        self.assertEqual(got["level"], "model")
        self.assertEqual(got["model"], "large-v3-turbo")
        self.assertEqual(got["compute"], "int8_float16")
        self.assertEqual(FakeModel.opened, [("large-v3-turbo", "cuda", "int8_float16")])
        self.assertGreater(got["ms"], 0)
        json.dumps(got)

    def test_falls_back_to_a_smaller_size_on_disk_and_says_so(self):
        got = proof(make_root("small"))
        self.assertTrue(got["ok"])
        self.assertEqual(got["model"], "small")
        self.assertIn("large-v3-turbo is not on disk", got["reason"])

    def test_float16_retry_like_the_live_worker(self):
        FakeModel.fail_kinds = {"int8_float16"}
        got = proof(make_root("large-v3-turbo"))
        self.assertTrue(got["ok"])
        self.assertEqual(got["compute"], "float16")
        self.assertEqual([row[2] for row in FakeModel.opened], ["int8_float16", "float16"])

    def test_both_computes_failing_is_a_failed_proof_with_the_reason(self):
        FakeModel.fail_kinds = {"int8_float16", "float16"}
        got = proof(make_root("large-v3-turbo"))
        self.assertFalse(got["ok"])
        self.assertIn("float16 on cuda", got["reason"])

    def test_no_cuda_device_fails(self):
        got = proof(make_root("small"), ct2=FakeCt2(devices=0))
        self.assertFalse(got["ok"])
        self.assertIn("no CUDA device", got["reason"])
        self.assertEqual(FakeModel.opened, [])

    def test_ctranslate2_error_fails_without_raising(self):
        got = proof(make_root("small"), ct2=FakeCt2(error=OSError("cublas64_12.dll not found")))
        self.assertFalse(got["ok"])
        self.assertIn("cublas64_12.dll", got["reason"])

    def test_no_weights_on_disk_proves_the_device_only(self):
        got = proof(make_root())
        self.assertTrue(got["ok"])
        self.assertEqual(got["level"], "device")
        self.assertEqual(FakeModel.opened, [])

    def test_a_folder_without_model_bin_is_not_a_model(self):
        root = make_root()
        folder = Path(root) / "cache" / "stt" / "small"
        folder.mkdir(parents=True)
        (folder / "config.json").write_text("{}")
        self.assertIsNone(gpu_proof.size_dir("small", root))


if __name__ == "__main__":
    unittest.main()
