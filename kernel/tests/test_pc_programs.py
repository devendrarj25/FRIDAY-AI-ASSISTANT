"""The kernel sees what is installed on this PC the way the desktop does (runtime/managed-path.json).

The desktop records the registry PATH folders, the allow-listed variables (CUDA_PATH, TESSDATA_PREFIX ...) and the
App Paths programs; env_guard.child_env and env_guard.which read them, so a program installed after the kernel
started is found and run without a restart.
"""

import json
import os
import re
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import env_guard

KERNEL = Path(__file__).resolve().parents[1]


def _write_record(root: str, record: dict) -> None:
    os.makedirs(os.path.join(root, "runtime"), exist_ok=True)
    with open(os.path.join(root, "runtime", "managed-path.json"), "w", encoding="utf-8") as handle:
        json.dump(record, handle)


# Windows finds a program only through PATHEXT, so the test program there carries ".exe";
# the lookups still use the bare name, as callers do.
_EXE = ".exe" if os.name == "nt" else ""


def _same(found: "str | None", expected: str) -> bool:
    return found is not None and os.path.normcase(found) == os.path.normcase(expected)


def _program(folder: str, name: str) -> str:
    os.makedirs(folder, exist_ok=True)
    file = os.path.join(folder, name + (_EXE if "." not in name else ""))
    with open(file, "w", encoding="utf-8") as handle:
        handle.write("#!/bin/sh\nexit 0\n")
    os.chmod(file, stat.S_IRWXU)
    return file


class RegistryPathTests(unittest.TestCase):
    def test_registry_dirs_follow_the_process_path_and_come_before_managed_dirs(self):
        with tempfile.TemporaryDirectory() as root:
            registry = os.path.join(root, "pandoc")
            managed = os.path.join(root, "runtime", "gh")
            os.makedirs(registry)
            os.makedirs(managed)
            _write_record(root, {"registry": [registry, os.path.join(root, "gone")], "dirs": [managed, registry]})
            env = env_guard.child_env({"PATH": "/usr/bin", "FRIDAY_ROOT": root})
            parts = env["PATH"].split(os.pathsep)
            self.assertEqual(parts, ["/usr/bin", registry, managed])
            self.assertNotIn(os.path.join(root, "gone"), parts)

    def test_which_finds_a_program_only_the_record_knows(self):
        with tempfile.TemporaryDirectory() as root:
            folder = os.path.join(root, "WinGet", "Links")
            exe = _program(folder, "ffprobe-friday-test")
            _write_record(root, {"registry": [folder]})
            with mock.patch.dict(os.environ, {"FRIDAY_ROOT": root, "PATH": "/nonexistent"}):
                import shutil

                self.assertIsNone(shutil.which("ffprobe-friday-test"))
                self.assertTrue(_same(env_guard.which("ffprobe-friday-test"), exe))
                import media_tools

                self.assertTrue(_same(media_tools._binary("ffprobe-friday-test"), exe))

    def test_which_falls_back_to_app_paths_programs(self):
        with tempfile.TemporaryDirectory() as root:
            exe = _program(os.path.join(root, "LibreOffice", "program"), "soffice.exe")
            _write_record(root, {"programs": {"soffice.exe": exe, "gone.exe": os.path.join(root, "gone.exe")}})
            env = {"FRIDAY_ROOT": root, "PATH": "/nonexistent"}
            self.assertEqual(env_guard.which("soffice", env), exe)
            self.assertEqual(env_guard.which("SOFFICE.EXE", env), exe)
            self.assertIsNone(env_guard.which("gone", env))
            self.assertIsNone(env_guard.which("", env))

    def test_runner_default_lookup_uses_the_child_path(self):
        with tempfile.TemporaryDirectory() as root:
            folder = os.path.join(root, "nodejs")
            exe = _program(folder, "npm-friday-test")
            _write_record(root, {"registry": [folder]})
            with mock.patch.dict(os.environ, {"FRIDAY_ROOT": root, "PATH": "/nonexistent"}):
                import runner

                self.assertTrue(_same(runner.find_program("npm-friday-test", windows=False), exe))


class RefreshedVariableTests(unittest.TestCase):
    def test_vars_from_the_record_reach_a_child(self):
        with tempfile.TemporaryDirectory() as root:
            _write_record(root, {"vars": {"CUDA_PATH_FRIDAY_TEST": "C:\\CUDA\\v13.5", "JAVA_HOME": "C:\\jdk"}})
            env = env_guard.child_env({"PATH": "/usr/bin", "FRIDAY_ROOT": root})
            self.assertEqual(env["CUDA_PATH_FRIDAY_TEST"], "C:\\CUDA\\v13.5")
            self.assertEqual(env["JAVA_HOME"], "C:\\jdk")

    def test_extra_always_wins_over_the_record(self):
        with tempfile.TemporaryDirectory() as root:
            _write_record(root, {"vars": {"TESSDATA_PREFIX": "C:\\Tesseract\\tessdata"}})
            env = env_guard.child_env({"FRIDAY_ROOT": root}, extra={"TESSDATA_PREFIX": "D:\\mine"})
            self.assertEqual(env["TESSDATA_PREFIX"], "D:\\mine")

    def test_a_value_the_kernel_set_for_itself_is_kept(self):
        with tempfile.TemporaryDirectory() as root:
            _write_record(root, {"vars": {"TESSDATA_PREFIX": "C:\\Tesseract\\tessdata"}, "unset": ["TESSDATA_PREFIX"]})
            with mock.patch.dict(env_guard._START_ENV, {"TESSDATA_PREFIX": "C:\\old"}, clear=False):
                env = env_guard.child_env({"FRIDAY_ROOT": root, "TESSDATA_PREFIX": "D:\\set-by-ocr"})
                self.assertEqual(env["TESSDATA_PREFIX"], "D:\\set-by-ocr")
                env = env_guard.child_env({"FRIDAY_ROOT": root, "TESSDATA_PREFIX": "C:\\old"})
                self.assertEqual(env["TESSDATA_PREFIX"], "C:\\Tesseract\\tessdata")

    def test_a_variable_windows_dropped_is_removed_only_while_it_is_the_inherited_one(self):
        with tempfile.TemporaryDirectory() as root:
            _write_record(root, {"vars": {}, "unset": ["TESSDATA_PREFIX"]})
            with mock.patch.dict(env_guard._START_ENV, {"TESSDATA_PREFIX": "C:\\cleared-by-setup"}):
                env = env_guard.child_env({"FRIDAY_ROOT": root, "TESSDATA_PREFIX": "C:\\cleared-by-setup"})
                self.assertNotIn("TESSDATA_PREFIX", env)
                env = env_guard.child_env({"FRIDAY_ROOT": root, "TESSDATA_PREFIX": "D:\\set-by-ocr"})
                self.assertEqual(env["TESSDATA_PREFIX"], "D:\\set-by-ocr")

    def test_no_secret_path_or_friday_variable_passes_through_the_record(self):
        with tempfile.TemporaryDirectory() as root:
            _write_record(
                root,
                {
                    "vars": {
                        "OPENAI_API_KEY": "x",
                        "GH_TOKEN": "x",
                        "FRIDAY_TOOL_AUTHORITY_SECRET": "x",
                        "FRIDAY_PORT": "1",
                        "PATH": "C:\\evil",
                        "bad name": "x",
                        "GOROOT": "C:\\Go",
                    },
                    "unset": ["PATH", "FRIDAY_ROOT"],
                },
            )
            env = env_guard.child_env({"PATH": "/usr/bin", "FRIDAY_ROOT": root})
            for name in ("OPENAI_API_KEY", "GH_TOKEN", "FRIDAY_TOOL_AUTHORITY_SECRET", "FRIDAY_PORT", "bad name"):
                self.assertNotIn(name, env)
            self.assertEqual(env["PATH"], "/usr/bin")
            self.assertEqual(env["FRIDAY_ROOT"], root)
            self.assertEqual(env["GOROOT"], "C:\\Go")

    def test_a_broken_record_changes_nothing(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "runtime"))
            with open(os.path.join(root, "runtime", "managed-path.json"), "w", encoding="utf-8") as handle:
                handle.write("[1, 2")
            env = env_guard.child_env({"PATH": "/usr/bin", "FRIDAY_ROOT": root})
            self.assertEqual(env["PATH"], "/usr/bin")
            _write_record(root, {"vars": ["x"], "unset": "x", "programs": [], "registry": "x"})
            env = env_guard.child_env({"PATH": "/usr/bin", "FRIDAY_ROOT": root})
            self.assertEqual(env["PATH"], "/usr/bin")


class OneLocatorRuleTests(unittest.TestCase):
    def test_no_kernel_module_looks_a_program_up_on_the_kernel_start_path(self):
        """shutil.which without path= reads only the kernel start PATH: env_guard.which is the one locator."""
        offenders = []
        for file in sorted(KERNEL.glob("*.py")):
            if file.name == "env_guard.py":
                continue
            for number, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
                if re.search(r"shutil\.which\(", line) and "path=" not in line:
                    offenders.append(f"{file.name}:{number}")
        self.assertEqual(offenders, [])


if __name__ == "__main__":
    unittest.main()
