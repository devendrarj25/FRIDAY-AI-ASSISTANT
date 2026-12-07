"""A kernel that never finishes starting says where it is stuck."""

import subprocess
import sys
from pathlib import Path

import boot_hang_dump

KERNEL = Path(__file__).resolve().parents[1]


def test_off_without_the_variable_or_with_a_bad_one():
    assert boot_hang_dump.arm({}) == 0.0
    assert boot_hang_dump.arm({"FRIDAY_KERNEL_HANG_DUMP": "soon"}) == 0.0
    assert boot_hang_dump.arm({"FRIDAY_KERNEL_HANG_DUMP": "0"}) == 0.0
    assert boot_hang_dump.arm({"FRIDAY_KERNEL_HANG_DUMP": "-3"}) == 0.0


def test_a_stalled_start_prints_every_thread_stack_to_stderr():
    code = "import time, boot_hang_dump\ndef stuck_in_startup():\n    time.sleep(4)\nstuck_in_startup()\n"
    env = {"FRIDAY_KERNEL_HANG_DUMP": "1", "PYTHONPATH": str(KERNEL), "PATH": ""}
    done = subprocess.run(
        [sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=30, check=False
    )
    assert "most recent call first" in done.stderr
    assert "stuck_in_startup" in done.stderr


def test_a_start_that_finishes_prints_nothing():
    code = "import time, boot_hang_dump\ntime.sleep(0.2)\nboot_hang_dump.disarm()\ntime.sleep(2)\n"
    env = {"FRIDAY_KERNEL_HANG_DUMP": "1", "PYTHONPATH": str(KERNEL), "PATH": ""}
    done = subprocess.run(
        [sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=30, check=False
    )
    assert done.stderr == ""
