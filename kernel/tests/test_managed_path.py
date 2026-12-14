"""Commands the kernel starts can use tools FRIDAY installed under runtime/."""

import json
import os
import tempfile
import unittest

import env_guard


class ManagedPathTests(unittest.TestCase):
    def test_child_env_appends_managed_dirs_after_system_path(self):
        with tempfile.TemporaryDirectory() as root:
            tool = os.path.join(root, "runtime", "gh", "bin")
            os.makedirs(tool)
            with open(os.path.join(root, "runtime", "managed-path.json"), "w", encoding="utf-8") as f:
                json.dump({"dirs": [tool, os.path.join(root, "gone")]}, f)
            env = env_guard.child_env({"PATH": os.pathsep.join(["/usr/bin", "/bin"]), "FRIDAY_ROOT": root})
            parts = env["PATH"].split(os.pathsep)
            self.assertEqual(parts[:2], ["/usr/bin", "/bin"])
            self.assertIn(tool, parts)
            self.assertNotIn(os.path.join(root, "gone"), parts)
            self.assertEqual(env_guard.child_env({"PATH": env["PATH"], "FRIDAY_ROOT": root})["PATH"], env["PATH"])

    def test_child_env_puts_first_dirs_in_front(self):
        with tempfile.TemporaryDirectory() as root:
            front = os.path.join(root, "runtime", "node")
            after = os.path.join(root, "runtime", "gh")
            os.makedirs(front)
            os.makedirs(after)
            with open(os.path.join(root, "runtime", "managed-path.json"), "w", encoding="utf-8") as f:
                json.dump({"first": [front, os.path.join(root, "gone"), front], "dirs": [after]}, f)
            env = env_guard.child_env({"PATH": os.pathsep.join(["/usr/bin", front]), "FRIDAY_ROOT": root})
            parts = env["PATH"].split(os.pathsep)
            self.assertEqual(parts[0], front)
            self.assertEqual(parts.count(front), 1)
            self.assertEqual(parts[1], "/usr/bin")
            self.assertEqual(parts[-1], after)
            self.assertNotIn(os.path.join(root, "gone"), parts)

    def test_missing_or_broken_list_changes_nothing(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(env_guard.managed_dirs(root), [])
            os.makedirs(os.path.join(root, "runtime"))
            with open(os.path.join(root, "runtime", "managed-path.json"), "w", encoding="utf-8") as f:
                f.write("{not json")
            self.assertEqual(env_guard.managed_dirs(root), [])
            self.assertEqual(env_guard.child_env({"PATH": "/usr/bin"})["PATH"], "/usr/bin")

    def test_relative_entries_never_reach_the_path(self):
        with tempfile.TemporaryDirectory() as root:
            runtime = os.path.join(root, "runtime")
            os.makedirs(os.path.join(runtime, "rel"))
            good = os.path.join(runtime, "good")
            os.makedirs(good)
            system = os.path.join(root, "sysbin")  # absolute on every host (a bare "/usr/bin" has no drive on Windows)
            with open(os.path.join(runtime, "managed-path.json"), "w", encoding="utf-8") as f:
                json.dump({"first": [".", "rel", "..", good], "dirs": [".", "rel", good]}, f)
            before = os.getcwd()
            os.chdir(runtime)  # "." and "rel" exist here, so only the absolute check can refuse them
            try:
                self.assertEqual(env_guard.managed_first_dirs(root), [good])
                self.assertEqual(env_guard.managed_dirs(root), [good])
                env = env_guard.child_env({"PATH": system, "FRIDAY_ROOT": root})
            finally:
                os.chdir(before)
            parts = env["PATH"].split(os.pathsep)
            self.assertEqual(parts, [good, system])
            self.assertTrue(all(os.path.isabs(p) for p in parts))


if __name__ == "__main__":
    unittest.main()
