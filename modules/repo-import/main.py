"""Project import: copies a Git project into a new folder and says what it is. Runs none of its code."""

from __future__ import annotations

import datetime
import json
import re
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from friday_kit import read_text, walk

# What a file in the top folder says about the project, and the command that usually starts it.
MARKS = (
    ("package.json", "Node.js", "npm install"),
    ("pyproject.toml", "Python", "pip install ."),
    ("requirements.txt", "Python", "pip install -r requirements.txt"),
    ("Cargo.toml", "Rust", "cargo run"),
    ("go.mod", "Go", "go run ."),
    ("pom.xml", "Java", "mvn package"),
    ("build.gradle", "Java", "gradle build"),
    ("composer.json", "PHP", "composer install"),
    ("Gemfile", "Ruby", "bundle install"),
    ("pubspec.yaml", "Flutter", "flutter run"),
    ("docker-compose.yml", "Docker", "docker compose up"),
    ("compose.yaml", "Docker", "docker compose up"),
    ("Dockerfile", "Docker", "docker build ."),
)
SCRIPTS = ("dev", "start", "build", "test")


def _check(url: str) -> tuple[str, str]:
    """The clean address and the project's name, or a ValueError the owner can act on."""
    parts = urlsplit(str(url).strip())
    if parts.scheme != "https" or not parts.hostname:
        raise ValueError("Give the https address of a Git project, like https://github.com/owner/project.")
    if parts.username or parts.password or "@" in parts.netloc:
        raise ValueError("Take the name and password out of the address.")
    if parts.query or parts.fragment:
        raise ValueError("Give the plain address, without ? or #.")
    name = re.sub(r"\.git$", "", parts.path.rstrip("/").rsplit("/", 1)[-1])
    if not re.fullmatch(r"[A-Za-z0-9][\w.-]{0,99}", name):
        raise ValueError("That address does not name a project.")
    return f"https://{parts.netloc}{parts.path.rstrip('/')}", name


def _target(tools, folder: str, name: str) -> Path:
    return tools.path(folder or f"projects/{name}")


def look(folder: Path) -> dict:
    """What a project folder is made of, how it starts, and what its README says first."""
    stack: list[str] = []
    commands: list[dict] = []
    for mark, kind, command in MARKS:
        if not (folder / mark).is_file():
            continue
        if kind not in stack:
            stack.append(kind)
        commands.append({"command": command, "from": mark})
    if (folder / "package.json").is_file():
        try:
            scripts = json.loads(read_text(folder / "package.json")).get("scripts") or {}
        except (ValueError, AttributeError):
            scripts = {}
        if isinstance(scripts, dict):
            commands += [{"command": f"npm run {name}", "from": "package.json"} for name in SCRIPTS if name in scripts]
    about = ""
    for name in ("README.md", "readme.md", "README.rst", "README.txt", "README"):
        if (folder / name).is_file():
            lines = [line.strip("#= \t") for line in read_text(folder / name, 20_000).splitlines()]
            about = " ".join(line for line in lines if line and not line.startswith(("<", "[!", "![")))[:600]
            break
    sizes = [path.stat().st_size for path in walk(folder)]
    return {
        "stack": ", ".join(stack) or "Not recognised",
        "commands": commands,
        "about": about,
        "files": len(sizes),
        "bytes": sum(sizes),
    }


def preview(tools, url: str, folder: str = "") -> dict:
    clean, name = _check(url)
    target = _target(tools, folder, name)
    if target.exists():
        return {"ok": False, "error": f"{target} is already there. Name a new folder."}
    return {"ok": True, "url": clean, "name": name, "folder": str(target)}


def apply(tools, url: str, folder: str = "") -> dict:
    planned = preview(tools, url, folder)
    if not planned["ok"] or tools.checking:
        return planned
    target = Path(planned["folder"])
    target.parent.mkdir(parents=True, exist_ok=True)
    copied = tools.git(["clone", "--", planned["url"], str(target)], timeout=540)
    if not copied["ok"]:
        return copied
    found = look(target)
    tools.data.put(
        "imports",
        {
            "folder": str(target),
            "name": planned["name"],
            "url": planned["url"],
            "stack": found["stack"],
            "at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
        },
    )
    return {**planned, **found}


def self_test(_payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-repo-import-") as tmp:
        folder = Path(tmp)
        (folder / "package.json").write_text('{"scripts":{"dev":"vite"}}', encoding="utf-8")
        (folder / "README.md").write_text("# Demo\n\nA small demo.\n", encoding="utf-8")
        found = look(folder)
        wanted = [row["command"] for row in found["commands"]] == ["npm install", "npm run dev"]
        if found["stack"] != "Node.js" or not wanted or found["about"] != "Demo A small demo." or found["files"] != 2:
            raise RuntimeError(found)
        for bad in ("http://example.com/a", "https://me:x@example.com/a", "file:///etc", "https://example.com/"):
            try:
                _check(bad)
            except ValueError:
                continue
            raise RuntimeError(f"{bad} was accepted")
        return {"ok": True}
