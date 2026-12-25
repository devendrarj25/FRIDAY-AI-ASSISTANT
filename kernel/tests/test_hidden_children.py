"""Every child process the kernel starts is console-less or sits in an allow-list with a reason."""

import ast
from pathlib import Path

KERNEL = Path(__file__).resolve().parent.parent
SPAWNERS = {"run", "Popen", "check_output", "call", "check_call"}

#: (file, enclosing function) -> why this child is allowed to keep a console or window.
ALLOWED = {
    ("control.py", "launch_app"): "owner app launches must stay visible; control.py is covered by install() only",
    (
        "control.py",
        "_tesseract_languages",
    ): "control.py is not migrated here; covered by win_console.install() backstop",
    ("devices_android.py", "mirror"): "scrcpy is a GUI window the owner asked for, so it stays visible",
    ("devices_bluetooth.py", "send_file"): "fsquirt is a GUI wizard the owner asked for, so it stays visible",
    ("sandbox_runner.py", "run"): "Windows Sandbox is a GUI the owner asked for, so it stays visible",
    (
        "toolchain_gate.py",
        "ort_safe_pip_install",
    ): "stdlib-only gate run in the venv python as a hidden child of the runner; pip inherits its no-console",
    ("tools.py", "_run"): "protected policy file, never edited here; covered by win_console.install()",
}


def _is_subprocess_attr(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "subprocess"
        and node.attr in SPAWNERS
    )


def _hides(call: ast.Call) -> bool:
    for kw in call.keywords:
        if kw.arg == "creationflags":
            return True
        if kw.arg is None and isinstance(kw.value, ast.Call):
            func = kw.value.func
            if isinstance(func, ast.Attribute) and func.attr == "hidden":
                return True
    return False


def _sites(path: Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    parents: dict[ast.AST, ast.AST] = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parents[child] = parent
    for node in ast.walk(tree):
        if not _is_subprocess_attr(node):
            continue
        owner = parents.get(node)
        compliant = isinstance(owner, ast.Call) and owner.func is node and _hides(owner)
        scope = node
        name = "<module>"
        while scope in parents:
            scope = parents[scope]
            if isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef)):
                name = scope.name
                break
        yield node.lineno, name, compliant


def _scan():
    for path in sorted(KERNEL.glob("*.py")):
        if path.name == "win_console.py":  # the helper itself wraps subprocess
            continue
        for line, scope, compliant in _sites(path):
            yield path.name, line, scope, compliant


def test_every_child_is_hidden_or_allowed_with_a_reason():
    bad = [f"{name}:{line} in {scope}" for name, line, scope, ok in _scan() if not ok and (name, scope) not in ALLOWED]
    assert bad == [], "spawn without win_console.hidden() and not allow-listed: " + ", ".join(bad)


def test_allow_list_reasons_are_real_and_entries_still_exist():
    for key, reason in ALLOWED.items():
        assert len(reason) >= 20, key
    present = {(name, scope) for name, _line, scope, ok in _scan() if not ok}
    stale = [key for key in ALLOWED if key not in present]
    assert stale == [], f"allow-list entries with no matching spawn: {stale}"
