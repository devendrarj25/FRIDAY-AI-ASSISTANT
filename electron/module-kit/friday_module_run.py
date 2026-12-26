"""Runs one action of a Python module: the entry FRIDAY puts beside a copy of the module (electron/module-runner.cjs).

The module gets `tools` and its checked parameters. What it may touch is held here, by an audit hook the interpreter
calls before each file, program and connection: a safe action cannot write, start a program or go online by mistake or
by habit, and no action reaches outside the folders the owner allows or into a file that holds credentials. It is a
second belt, not a wall: Python code written to break out of its own process can. So an added Python module still counts
as one that starts programs, runs only as the exact files that were checked, and asks before each run.
"""

import asyncio
import ctypes  # noqa: F401 - loaded before the hook, so a package that only imports it still loads
import fnmatch
import importlib.util
import inspect
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
RUN_DIR = os.path.dirname(HERE)
SENSITIVE_FOLDERS = {".ssh", ".gnupg", ".aws", ".azure", ".kube", "voice-enrollment"}
SENSITIVE_NAMES = (".env", ".env.*", "*.pem")
GIT_READS = {
    "status",
    "log",
    "diff",
    "show",
    "branch",
    "rev-parse",
    "ls-files",
    "remote",
    "describe",
    "shortlog",
    "rev-list",
}
GIT_LISTS = {
    "branch": {"-a", "-r", "-v", "-vv", "--all", "--remotes", "--list", "--show-current"},
    "remote": {"-v", "--verbose"},
}
GIT_REFUSED = (
    "--exec",
    "--upload-pack",
    "--receive-pack",
    "--config",
    "--output",
    "--git-dir",
    "--work-tree",
    "-c",
    "-u",
)


def real(path):
    return os.path.normcase(os.path.realpath(path))


def inside(target, root):
    return target == root or target.startswith(root if root.endswith(os.sep) else root + os.sep)


def code_folders():
    found = {sys.prefix, sys.base_prefix, sys.exec_prefix, os.path.dirname(os.__file__), *(p for p in sys.path if p)}
    if os.name != "nt":
        found |= {
            "/usr/lib",
            "/usr/local/lib",
            "/usr/share",
            "/lib",
            "/lib64",
            "/dev",
            "/etc/localtime",
            "/etc/mime.types",
            "/etc/ssl",
            "/proc/self",
        }
    # Never the whole disk or a home folder, however Python was installed.
    broad = {real(os.path.expanduser("~")), real(os.path.abspath(os.sep))}
    return [root for root in (real(one) for one in found if os.path.exists(one)) if root not in broad]


def make_guard(code_roots, own_dir):
    """The limits of the action that runs now, and the hook that holds them. The two share this closure only."""
    held = {
        "on": False,
        "read": [],
        "write": [],
        "keep": [],
        "refuse": [],
        "trusted": False,
        "exec": False,
        "network": False,
    }

    def sensitive(target):
        if any(inside(target, root) for root in held["refuse"]):
            return True
        if held["trusted"]:
            return False
        parts = target.replace("\\", "/").lower().split("/")
        return any(part in SENSITIVE_FOLDERS for part in parts) or any(
            fnmatch.fnmatch(parts[-1], name) for name in SENSITIVE_NAMES
        )

    def check(path, writes):
        if path is None or isinstance(path, int) or path == os.devnull:
            return
        target = real(os.fsdecode(path))
        if inside(target, own_dir):
            return
        if sensitive(target):
            raise PermissionError("That file holds credentials, so FRIDAY does not open it.")
        if any(inside(target, root) for root in held["write"]) and not (
            writes and any(inside(target, root) for root in held["keep"])
        ):
            return
        if writes:
            raise PermissionError("This action may not change files there.")
        if any(inside(target, root) for root in held["read"]) or any(inside(target, root) for root in code_roots):
            return
        raise PermissionError("That is outside the folders this module may read.")

    def opens_for_writing(mode, flags):
        if isinstance(mode, str):
            return any(letter in mode for letter in "wax+")
        wanted = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
        return bool(isinstance(flags, int) and flags & wanted)

    one = {
        "os.mkdir",
        "os.remove",
        "os.rmdir",
        "os.truncate",
        "os.chmod",
        "os.chown",
        "os.utime",
        "os.setxattr",
        "os.removexattr",
        "os.chflags",
    }
    two = {"os.rename", "os.link", "os.symlink"}
    looks = {"os.listdir", "os.scandir", "os.chdir", "os.walk", "os.fwalk", "glob.glob"}
    starts = {
        "subprocess.Popen",
        "os.system",
        "os.exec",
        "os.posix_spawn",
        "os.spawn",
        "os.fork",
        "os.forkpty",
        "pty.spawn",
        "os.startfile",
        "os.startfile/2",
        "_winapi.CreateProcess",
        "os.kill",
        "signal.pthread_kill",
    }
    native = {"ctypes.dlopen", "ctypes.dlsym", "ctypes.dlsym/handle", "ctypes.call_function", "ctypes.PyObj_FromPtr"}
    # The hook itself is out of reach: nothing may look through the objects of this process or add a tracer to it.
    prying = {
        "gc.get_objects",
        "gc.get_referrers",
        "gc.get_referents",
        "sys.setprofile",
        "sys.settrace",
        "sys.remote_exec",
    }
    online = {"socket.connect", "socket.bind", "socket.sendto", "socket.sendmsg"}
    registry = {
        "winreg.CreateKey",
        "winreg.DeleteKey",
        "winreg.DeleteValue",
        "winreg.SetValue",
        "winreg.SaveKey",
        "winreg.LoadKey",
    }

    def hook(event, args):
        if not held["on"]:
            return
        if event == "open":
            check(args[0], opens_for_writing(args[1], args[2] if len(args) > 2 else 0))
        elif event in looks:
            if args and args[0] is not None and event != "glob.glob":
                check(args[0], False)
        elif event in one:
            check(args[0], True)
        elif event in two:
            check(args[0], True)
            check(args[1], True)
        elif event == "sqlite3.connect":
            name = os.fsdecode(args[0]) if not isinstance(args[0], int) else ""
            if name in ("", ":memory:"):
                return
            if name.startswith("file:"):
                from urllib.parse import unquote

                place, _, query = name[5:].partition("?")
                check(unquote(place), "mode=ro" not in query and "immutable=1" not in query)
            else:
                check(name, True)
        elif event in starts:
            if not held["exec"]:
                raise PermissionError("This action may not start a program.")
        elif event in native or event in registry or event == "sqlite3.enable_load_extension":
            if not held["exec"]:
                raise PermissionError("This action may not use native code or change Windows settings.")
        elif event in prying:
            raise PermissionError("A module may not look into FRIDAY's own run.")
        elif event in online:
            where = args[1] if len(args) > 1 else None
            local = isinstance(where, tuple) and where and where[0] in ("127.0.0.1", "::1")
            if not held["network"] and not local and isinstance(where, tuple):
                raise PermissionError("This module did not ask for the internet, so it is not let on it.")

    def hold(policy):
        held.update(
            read=[real(p) for p in policy["read"]],
            write=[real(p) for p in policy["write"]],
            keep=[real(p) for p in policy["keep"]],
            refuse=[real(p) for p in policy["refuse"]],
            trusted=bool(policy["trusted"]),
            exec=bool(policy["exec"]),
            network=bool(policy["network"]),
            on=True,
        )

    def running(program):
        """Starts one of FRIDAY's own programs (git) for a module that may not start any."""
        before = held["exec"]
        held["exec"] = True
        try:
            return program()
        finally:
            held["exec"] = before

    sys.addaudithook(hook)
    return hold, running, check


class Records:
    """`tools.data`: the module's saved records. A change is asked for here and made by FRIDAY after the run."""

    def __init__(self, declared, collections):
        self._declared = declared
        self._rows = {name: [dict(row) for row in rows] for name, rows in collections.items()}
        self.changes = []

    def _at(self, collection):
        if collection not in self._declared:
            raise KeyError(f"this module declares no collection {collection!r}")
        return self._rows.setdefault(collection, []), self._declared[collection]["key"]

    def list(self, collection):
        return [dict(row) for row in self._at(collection)[0]]

    def get(self, collection, key):
        rows, name = self._at(collection)
        return next((dict(row) for row in rows if str(row.get(name)) == str(key)), None)

    def add(self, collection, record):
        rows, name = self._at(collection)
        row = dict(record)
        if not row.get(name):
            row[name] = os.urandom(6).hex()
        return self.put(collection, row)

    def put(self, collection, record):
        rows, name = self._at(collection)
        row = dict(record)
        if not row.get(name):
            row[name] = os.urandom(6).hex()
        old = next((one for one in rows if str(one.get(name)) == str(row[name])), None)
        if old is None:
            rows.append(row)
        else:
            old.update(row)
        self.changes.append({"op": "put", "collection": collection, "key": row[name], "record": row})
        return dict(old or row)

    def remove(self, collection, key):
        rows, name = self._at(collection)
        found = next((one for one in rows if str(one.get(name)) == str(key)), None)
        if found is None:
            return False
        rows.remove(found)
        self.changes.append({"op": "remove", "collection": collection, "key": str(key)})
        return True

    def clear(self, collection):
        self._at(collection)[0].clear()
        self.changes.append({"op": "clear", "collection": collection})


class Tools:
    """What a module is given: files inside the allowed folders, git, its records. `execute` is the older way in."""

    def __init__(self, job, running, check):
        self.workspace = Path(job["workspace"])
        self.root = self.workspace
        self.action = job["action"]
        self.checking = bool(job["checking"])
        self.data = Records(job["collections"], job["data"])
        self._allowed = set(job["permissions"])
        self._online = bool(job["policy"]["network"])
        self._running = running
        self._check = check

    def path(self, value="."):
        given = Path(str(value if value not in (None, "") else "."))
        return given if given.is_absolute() else self.workspace / given

    def read_text(self, value):
        import friday_kit

        return friday_kit.read_text(self.path(value))

    def write_text(self, value, content):
        target = self.path(value)
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(f"{target.name}.friday-part")
        try:
            part.write_text(str(content), encoding="utf-8", newline="")
            os.replace(part, target)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
        return str(target)

    def git(self, args, timeout=60):
        args = [str(item) for item in args]
        folder = self.workspace
        while len(args) > 1 and args[0] == "-C":
            folder, args = self.path(args[1]), args[2:]
        verb = args[0] if args else ""
        if "git" not in self._allowed:
            return {"ok": False, "error": "This module did not ask to use git."}
        cloning = verb == "clone" and self._online
        if verb not in GIT_READS and not cloning:
            return {"ok": False, "error": f"A module may not run git {verb or '(nothing)'}."}
        if any(item.startswith(GIT_REFUSED) or item.startswith("ext::") for item in args[1:]):
            return {"ok": False, "error": "That git option is not one a module may use."}
        if verb in GIT_LISTS and not set(args[1:]) <= GIT_LISTS[verb]:
            return {"ok": False, "error": f"A module may only list with git {verb}."}
        self._check(self.path(args[-1]) if cloning else folder, cloning)
        if verb in ("log", "diff", "show"):
            args[1:1] = ["--no-ext-diff", "--no-textconv"]
        safe = ["-c", "protocol.ext.allow=never", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devnull]
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0", "GIT_PAGER": ""}
        try:
            done = self._running(
                lambda: subprocess.run(
                    ["git", *safe, *args],
                    cwd=str(folder),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=timeout,
                    env=env,
                    stdin=subprocess.DEVNULL,
                )
            )
        except FileNotFoundError:
            return {"ok": False, "needsInstall": {"id": "git", "name": "Git"}, "error": "Git is not installed."}
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "Git took too long."}
        answer = {"ok": done.returncode == 0, "stdout": done.stdout, "stderr": done.stderr, "code": done.returncode}
        if done.returncode:
            answer["error"] = (done.stderr or done.stdout or "git failed").strip()[-600:]
        return answer

    async def execute(self, name, payload=None, **_kwargs):
        payload = payload if isinstance(payload, dict) else {}
        try:
            if name == "fs.read" and self._allowed & {"fs.read", "fs.write"}:
                target = self.path(payload.get("path", "."))
                if target.is_dir():
                    return {"ok": True, "entries": sorted(os.listdir(target)), "path": str(target)}
                if not target.is_file():
                    return {"ok": False, "error": f"{target.name or target} is not there."}
                return {"ok": True, "path": str(target), "content": self.read_text(target)}
            if name == "fs.write" and "fs.write" in self._allowed:
                return {"ok": True, "path": self.write_text(payload.get("path"), payload.get("content") or "")}
            if (name == "git" or name.startswith("git.")) and self._allowed & {"git", name}:
                args = list(payload.get("args") or [])
                return self.git([name[4:], *args] if name.startswith("git.") else args)
            return {"ok": False, "error": f"{name} is not in this module's permissions"}
        except OSError as error:
            return {"ok": False, "error": reason(error)}


def reason(error):
    if isinstance(error, PermissionError) and error.args and isinstance(error.args[0], str):
        return error.args[0]
    if isinstance(error, FileNotFoundError):
        return f"{os.path.basename(str(error.filename or '')) or 'That file'} is not there."
    if isinstance(error, OSError) and error.strerror:
        return f"{os.path.basename(str(error.filename or ''))}: {error.strerror}".lstrip(": ")
    text = str(error).strip()
    return f"{type(error).__name__}: {text}" if text else type(error).__name__


def load(job):
    home = HERE
    sys.path.insert(0, home)
    spec = importlib.util.spec_from_file_location("friday_module_pack", os.path.join(home, *job["entry"].split("/")))
    if spec is None or spec.loader is None:
        raise RuntimeError("the module's code cannot be loaded")
    module = importlib.util.module_from_spec(spec)
    sys.modules["friday_module_pack"] = module
    spec.loader.exec_module(module)
    register = getattr(module, "register", None)
    if callable(register):
        register(job["manifest"])
    return module


def call(function, first, args, preset):
    given = {**args, **preset}
    accepted = inspect.signature(function).parameters.values()
    if not any(one.kind is inspect.Parameter.VAR_KEYWORD for one in accepted):
        names = {one.name for one in accepted}
        given = {name: value for name, value in given.items() if name in names}
    answer = function(first, **given)
    return asyncio.run(answer) if inspect.iscoroutine(answer) else answer


GUARD = None


def run(job, _ctx=None):
    """One action, the module's own self-test, or a look at what it defines (`probe`), as `{ok, value, changes}`."""
    if job["op"] == "batch":
        return {"ok": True, "value": [run(one) for one in job["jobs"]]}
    global GUARD
    if GUARD is None:
        scratch = os.path.join(RUN_DIR, "scratch")
        os.makedirs(scratch, exist_ok=True)
        tempfile.tempdir = scratch
        GUARD = make_guard(code_folders(), real(RUN_DIR))
    hold, running, check = GUARD
    import friday_kit

    friday_kit.take_report()
    hold(job["policy"])
    tools = Tools(job, running, check)
    try:
        module = sys.modules.get("friday_module_pack") or load(job)
        if job["op"] == "probe":
            named = [name for name in job["names"] if callable(getattr(module, name, None))]
            return {"ok": True, "value": {"functions": named}}
        if job["op"] == "self-test":
            function = getattr(module, job["selfTest"]["export"], None)
            if not callable(function):
                return {
                    "ok": False,
                    "error": f"the module declares the self-test {job['selfTest']['export']} but does not define it",
                }
            value = function(job["selfTest"]["input"]) if inspect.signature(function).parameters else function()
            value = asyncio.run(value) if inspect.iscoroutine(value) else value
        else:
            function = getattr(module, job["function"], None)
            args = dict(job["args"])
            if not callable(function):
                function = getattr(module, "run", None)
                args["action"] = job["action"]
            if not callable(function):
                return {"ok": False, "error": f"the module defines neither {job['function']}() nor run()"}
            value = call(function, tools, args, job["preset"])
    except Exception as error:  # noqa: BLE001 - every failure of a module is an answer, in one line
        return {"ok": False, "error": reason(error)}
    seen = friday_kit.take_report()
    answer = {"ok": True, "value": value, "changes": tools.data.changes}
    if seen and isinstance(value, dict):
        answer["value"] = {**seen, **value}
    if isinstance(value, dict) and value.get("ok") is False:
        answer["ok"] = False
        answer["error"] = str(value.get("error") or "the module said it failed")
        for fact in ("needsInstall", "unsupported", "offline"):
            if value.get(fact):
                answer[fact] = value[fact]
    return answer
