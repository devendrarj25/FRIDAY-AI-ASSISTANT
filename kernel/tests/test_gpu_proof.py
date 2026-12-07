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

    fail_sizes: set[str] = set()
    clip_seconds = gpu_proof.CLIP_SECONDS

    def __init__(self, folder, device="cpu", compute_type="int8", local_files_only=False, **kwargs):
        assert local_files_only is True, "the proof must never download"
        FakeModel.opened.append((Path(folder).name, device, compute_type))
        if compute_type in FakeModel.fail_kinds or Path(folder).name in FakeModel.fail_sizes:
            raise ValueError(f"{compute_type} is not supported")

    def transcribe(self, clip, **kwargs):
        assert len(clip) == int(FakeModel.clip_seconds * gpu_proof.SAMPLE_RATE)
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
        FakeModel.fail_sizes = set()
        FakeModel.clip_seconds = gpu_proof.CLIP_SECONDS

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

    def test_a_planned_size_that_is_on_disk_and_fails_hands_the_card_to_the_stand_in_and_says_so(self):
        FakeModel.fail_sizes = {"large-v3-turbo"}
        got = proof(make_root("large-v3-turbo", "small"))
        self.assertTrue(got["ok"])
        self.assertEqual(got["model"], "small")
        self.assertEqual(got["planned"], "large-v3-turbo")
        self.assertIn("did not run on the card", got["reason"])
        self.assertIn("large-v3-turbo", got["plannedFailed"])
        self.assertIn(("small", "cuda", "int8_float16"), FakeModel.opened)

    def test_a_planned_size_that_runs_records_no_failure(self):
        got = proof(make_root("large-v3-turbo", "small"))
        self.assertNotIn("plannedFailed", got)

    def test_every_size_failing_is_a_failed_proof_for_the_planned_size(self):
        FakeModel.fail_sizes = {"large-v3-turbo", "small"}
        got = proof(make_root("large-v3-turbo", "small"))
        self.assertFalse(got["ok"])
        self.assertEqual(got["model"], "large-v3-turbo")
        self.assertNotIn("plannedFailed", got)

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


class CpuBenchTests(unittest.TestCase):
    def setUp(self):
        FakeModel.fail_sizes = set()
        FakeModel.clip_seconds = gpu_proof.CPU_BENCH_CLIP_SECONDS

    def bench(self, root, seconds_per_pass=2.0, **kwargs):
        ticks = iter([0.0, seconds_per_pass, 10.0, 10.0 + seconds_per_pass])
        FakeModel.opened = []
        return gpu_proof.run_cpu_bench(root, model_cls=FakeModel, clock=lambda: next(ticks), **kwargs)

    def test_the_second_pass_is_measured_against_the_clip_length(self):
        got = self.bench(make_root("large-v3-turbo"), 2.0, ram_gb=32, cores=8)
        self.assertTrue(got["ok"])
        self.assertEqual(got["rtf"], 0.25)
        self.assertEqual((got["model"], got["compute"], got["ramGb"], got["cores"]), ("large-v3-turbo", "int8", 32, 8))
        self.assertTrue(got["synthetic"])
        self.assertEqual(FakeModel.opened, [("large-v3-turbo", "cpu", "int8")])
        json.dumps(got)

    def test_a_slow_cpu_measures_above_the_line(self):
        self.assertEqual(self.bench(make_root("large-v3-turbo"), 8.0)["rtf"], 1.0)

    def test_no_weights_means_nothing_is_measured(self):
        got = self.bench(make_root("small"))
        self.assertFalse(got["ok"])
        self.assertEqual(got["rtf"], 0.0)
        self.assertEqual(FakeModel.opened, [])

    def test_a_model_that_cannot_open_is_a_reason_not_a_crash(self):
        FakeModel.fail_sizes = {"large-v3-turbo"}
        got = self.bench(make_root("large-v3-turbo"))
        self.assertFalse(got["ok"])
        self.assertIn("could not be measured", got["reason"])


if __name__ == "__main__":
    unittest.main()
