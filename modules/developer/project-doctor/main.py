"""Project Doctor: what a project is made of, what is missing, and what to fix first. Reads only; nothing of the project is run."""

from __future__ import annotations

import json
import re
import tempfile
import tomllib
from datetime import datetime
from pathlib import Path

from friday_kit import file_bytes, read_text, walk

CODE = set(
    "py ts tsx js jsx cjs mjs go rs c h cc cpp java kt cs php rb swift dart vue svelte sh ps1 bat sql css html".split()
)
TEXT = CODE | set("json md yml yaml toml".split())
STACK = (
    ("package.json", "Node"),
    ("pyproject.toml", "Python"),
    ("requirements.txt", "Python"),
    ("Cargo.toml", "Rust"),
    ("go.mod", "Go"),
    ("pom.xml", "Java"),
    ("build.gradle", "Java"),
    ("composer.json", "PHP"),
    ("Gemfile", "Ruby"),
    ("pubspec.yaml", "Flutter"),
)
LOCKS = {
    "Node": ("package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "npm-shrinkwrap.json"),
    "Python": ("poetry.lock", "uv.lock", "Pipfile.lock", "pdm.lock"),
    "Rust": ("Cargo.lock",),
    "Go": ("go.sum",),
}
LICENCES = (
    ("MIT License", "MIT"),
    ("Apache License", "Apache-2.0"),
    ("GNU AFFERO GENERAL PUBLIC", "AGPL"),
    ("GNU LESSER GENERAL PUBLIC", "LGPL"),
    ("GNU GENERAL PUBLIC LICENSE", "GPL"),
    ("Mozilla Public License", "MPL-2.0"),
    ("Redistribution and use in source and binary forms", "BSD"),
    ("ISC License", "ISC"),
    ("UNLICENSED", "not licensed to others"),
    ("All rights reserved", "all rights reserved"),
)
PRIVATE = (
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "credentials.json",
    "wallet.dat",
    ".htpasswd",
)
COVERAGE = {".coverage", "coverage.xml", "coverage.json", "lcov.info", "cobertura.xml"}
NOTE = re.compile(r"(?:#|//|/\*|<!--|\*|;|--)\s*\b(TODO|FIXME|HACK|XXX)\b[:\s-]*(.*)$")
MAX_ROWS = 300


def count(number: int, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _first(root: Path, *names: str) -> Path | None:
    """The file of the project that has one of these names, however it is written."""
    there = {path.name.lower(): path for path in root.iterdir() if path.is_file()}
    return next((there[name.lower()] for name in names if name.lower() in there), None)


def _json(path: Path | None) -> dict:
    """JSON, also with the comments a tsconfig has. Text in quotes is never cut."""
    if not path:
        return {}
    text = re.sub(
        r'("(?:\\.|[^"\\])*")|//[^\n]*|/\*[\s\S]*?\*/',
        lambda match: match.group(1) or "",
        read_text(path),
    )
    value = json.loads(re.sub(r'("(?:\\.|[^"\\])*")|,(\s*[}\]])', lambda match: match.group(1) or match.group(2), text))
    if not isinstance(value, dict):
        raise ValueError("it holds no settings")
    return value


def _toml(path: Path | None) -> dict:
    return tomllib.loads(read_text(path)) if path else {}


def row(name: object, value: object = "", note: str = "") -> dict:
    return {"name": str(name), "value": value if isinstance(value, (int, float)) else str(value), "note": note}


# ------------------------------------------------------------------ the parts


def npm_scripts(root: Path, file: Path | None) -> list[dict]:
    package = _json(file or _first(root, "package.json"))
    scripts = package.get("scripts") if isinstance(package.get("scripts"), dict) else {}
    engines = package.get("engines") if isinstance(package.get("engines"), dict) else {}
    return [row(f"npm run {name}", command) for name, command in scripts.items()] + [
        row(f"needs {name}", version) for name, version in engines.items()
    ]


def typescript(root: Path, file: Path | None) -> list[dict]:
    config = _json(file or _first(root, "tsconfig.json"))
    options = config.get("compilerOptions") if isinstance(config.get("compilerOptions"), dict) else {}
    rows = [
        row(name, json.dumps(options[name]) if isinstance(options[name], (dict, list)) else options[name])
        for name in ("target", "module", "strict", "jsx", "noEmit")
        if name in options
    ]
    rows += [
        row(f"short name {name}", ", ".join(map(str, places)) if isinstance(places, list) else places)
        for name, places in (options.get("paths") or {}).items()
    ]
    return rows + [
        row(name, json.dumps(config[name]) if isinstance(config[name], list) else config[name])
        for name in ("extends", "include", "exclude")
        if name in config
    ]


def rust(root: Path, file: Path | None) -> list[dict]:
    config = _toml(file or _first(root, "Cargo.toml"))
    package = config.get("package", {})
    rows = [row(name, package[name]) for name in ("name", "version", "edition") if name in package]
    rows += [row(f"program {one.get('name', '')}", one.get("path", "")) for one in config.get("bin", [])]
    return rows + [
        row(name, spec if isinstance(spec, str) else json.dumps(spec), "package")
        for name, spec in config.get("dependencies", {}).items()
    ]


def go(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, "go.mod")
    rows, inside = [], False
    for line in read_text(path).splitlines() if path else []:
        words = line.split("//")[0].split()
        if not words:
            continue
        if words[0] in ("module", "go") and len(words) > 1 and not inside:
            rows.append(row(words[0], words[1]))
        elif words[:2] == ["require", "("]:
            inside = True
        elif words[0] == ")":
            inside = False
        elif inside or words[0] == "require":
            name, *version = words if inside else words[1:]
            rows.append(row(name, version[0] if version else "", "package"))
    return rows


def dockerfile(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, "Dockerfile")
    if not path:
        return []
    found: dict[str, list[str]] = {}
    text = re.sub(r"\\\s*\n", " ", read_text(path))
    for line in text.splitlines():
        verb, _, rest = line.strip().partition(" ")
        if verb and not verb.startswith("#"):
            found.setdefault(verb.upper(), []).append(rest.strip())
    user = found.get("USER", [""])[-1]
    rows = [
        row("from", image, "no fixed version" if ":" not in image.split(" ")[0] or ":latest" in image else "")
        for image in found.get("FROM", [])
    ]
    rows.append(
        row(
            "runs as",
            user or "root",
            "" if user and user.split(":")[0] not in ("root", "0") else "give it a user of its own: USER app",
        )
    )
    rows += [row("port", port) for one in found.get("EXPOSE", []) for port in one.split()]
    rows += [row("works in", one) for one in found.get("WORKDIR", [])[-1:]]
    return rows + [
        row("RUN steps", len(found.get("RUN", []))),
        row("COPY and ADD steps", len(found.get("COPY", [])) + len(found.get("ADD", []))),
    ]


def _blocks(text: str) -> dict[str, list[str]]:
    """The top level of a YAML file: each key with its own lines."""
    blocks: dict[str, list[str]] = {}
    key = ""
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        top = re.match(r"^([\"']?)([^\s\"':#-][^\"':]*)\1\s*:(.*)$", line)
        if top:
            key = top.group(2)
            blocks[key] = [top.group(3).strip()] if top.group(3).strip() else []
        elif key:
            blocks[key].append(line)
    return blocks


def compose(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, "compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml")
    lines = _blocks(read_text(path)).get("services", []) if path else []
    services: dict[str, dict] = {}
    deep = min((len(line) - len(line.lstrip()) for line in lines), default=0)
    name = key = ""
    for line in lines:
        text, indent = line.strip(), len(line) - len(line.lstrip())
        if indent == deep and text.endswith(":"):
            name, key = text[:-1].strip("\"'"), ""
            services[name] = {"image": "", "ports": []}
        elif name and text.startswith("- "):
            if key == "ports":
                services[name]["ports"].append(text[2:].strip().strip("\"'"))
        elif name and ":" in text:
            key, _, value = text.partition(":")
            if key == "image":
                services[name]["image"] = value.strip().strip("\"'")
            elif key == "ports" and value.strip().startswith("["):
                services[name]["ports"] += [
                    one.strip().strip("\"'") for one in value.strip(" []").split(",") if one.strip()
                ]
    return [
        row(name, one["image"] or "built here", f"ports {', '.join(one['ports'])}" if one["ports"] else "")
        for name, one in services.items()
    ]


def makefile(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, "Makefile", "GNUmakefile")
    names = []
    for line in read_text(path).splitlines() if path else []:
        match = re.match(r"^([A-Za-z0-9][\w./-]*(?:\s+[A-Za-z0-9][\w./-]*)*)\s*:(?!=)", line)
        names += [one for one in match.group(1).split() if one not in names] if match else []
    return [row(f"make {name}") for name in names]


def workflows(root: Path, _file: Path | None) -> list[dict]:
    folder = root / ".github" / "workflows"
    rows = []
    for path in sorted(folder.glob("*.y*ml")) if folder.is_dir() else []:
        blocks = _blocks(read_text(path))
        starts = blocks.get("on") or blocks.get("true") or []
        deep = min((len(line) - len(line.lstrip()) for line in starts), default=0)
        names = [
            word
            for line in starts
            if len(line) - len(line.lstrip()) == deep
            for word in re.findall(
                r"[a-z_]{3,}",
                line.split("#")[0] if line.strip().startswith(("[", "-")) or ":" not in line else line.split(":")[0],
            )
        ]
        title = " ".join(blocks.get("name", [])).strip("\"'")
        rows.append(row(path.name, title or path.stem, f"starts on {', '.join(dict.fromkeys(names))}" if names else ""))
    return rows


def _test_kind(name: str) -> str:
    lower = name.lower()
    if re.search(r"(^test_.*|_test)\.py$", lower):
        return "pytest"
    if re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", lower):
        return "JavaScript or TypeScript"
    if lower.endswith("_test.go"):
        return "Go"
    if re.search(r"(tests?|spec)\.(java|kt|cs)$", lower):
        return "Java, Kotlin or C#"
    return ""


def tests(root: Path, _file: Path | None) -> list[dict]:
    return [row(path.relative_to(root).as_posix(), kind) for path in walk(root) if (kind := _test_kind(path.name))]


def coverage(root: Path, _file: Path | None) -> list[dict]:
    return [
        row(
            path.relative_to(root).as_posix(),
            "folder" if path.is_dir() else path.stat().st_size,
            "" if path.is_dir() else "bytes",
        )
        for path in walk(root, files_only=False)
        if path.name in COVERAGE or (path.name == "htmlcov" and path.is_dir())
    ]


def licence(root: Path, _file: Path | None) -> list[dict]:
    rows = []
    for path in walk(root):
        if not re.match(r"^(licen[cs]e|copying|notice)(\b|[-_.])", path.name, re.I) or path.suffix.lower() in (
            ".js",
            ".ts",
            ".py",
            ".json",
        ):
            continue
        head = " ".join(read_text(path, 6000).split()).lower()
        kind = next((label for words, label in LICENCES if words.lower() in head), "not recognised")
        rows.append(row(path.relative_to(root).as_posix(), kind))
    return rows


def headings(path: Path | None) -> list[dict]:
    rows, fenced = [], False
    for line in read_text(path).splitlines() if path else []:
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        match = None if fenced else re.match(r"^(#{1,6})\s+(.*?)\s*#*$", line)
        if match and match.group(2):
            rows.append(row(match.group(2), f"level {len(match.group(1))}"))
    return rows


def readme(root: Path, file: Path | None) -> list[dict]:
    return headings(file or _first(root, "README.md", "README", "README.txt", "README.rst"))


def changelog(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, "CHANGELOG.md", "CHANGELOG", "HISTORY.md", "CHANGES.md", "CHANGES")
    if not path:
        return []
    lines = [line.rstrip() for line in read_text(path).splitlines() if line.strip()]
    return headings(path)[:12] or [row(line) for line in lines[:12]]


def editor(root: Path, file: Path | None) -> list[dict]:
    path = file or _first(root, ".editorconfig")
    rows, section = [], "all files"
    for line in read_text(path).splitlines() if path else []:
        text = line.strip()
        if text.startswith("[") and text.endswith("]"):
            section = text[1:-1]
        elif "=" in text and not text.startswith(("#", ";")):
            key, _, value = text.partition("=")
            rows.append(row(key.strip(), value.strip(), section))
    return rows


def _patterns(root: Path) -> list[str]:
    path = _first(root, ".gitignore")
    return (
        [line.strip() for line in read_text(path).splitlines() if line.strip() and not line.strip().startswith("#")]
        if path
        else []
    )


def _ignored(name: str, patterns: list[str]) -> bool:
    """Whether a plain top-level name is left out by .gitignore; the last line that names it wins."""
    hidden = False
    for pattern in patterns:
        wanted = pattern.lstrip("!").strip("/").removeprefix("**/").removesuffix("/**").removesuffix("/*")
        if re.fullmatch(re.escape(wanted).replace(r"\*", "[^/]*").replace(r"\?", "."), name):
            hidden = not pattern.startswith("!")
    return hidden


HEAVY = ("node_modules", ".venv", "venv", "dist", "build", "__pycache__", "target", ".env")


def _unignored(root: Path) -> list[str]:
    patterns = _patterns(root)
    return [name for name in HEAVY if (root / name).exists() and not _ignored(name, patterns)]


def gitignore(root: Path, _file: Path | None) -> list[dict]:
    rows = [row(name, "there and not left out", f"add {name} to .gitignore") for name in _unignored(root)]
    return rows + [row(pattern, "left out") for pattern in _patterns(root)]


def _keys(path: Path) -> list[str]:
    found = [re.match(r"^(?:export\s+)?([A-Za-z_][\w.]*)\s*=", line.strip()) for line in read_text(path).splitlines()]
    return list(dict.fromkeys(match.group(1) for match in found if match))


def env_files(root: Path, _file: Path | None) -> list[dict]:
    """Names of the settings only; a value is never read out."""
    files = {path.name: _keys(path) for path in sorted(root.glob(".env*")) if path.is_file()}
    example = next((files[name] for name in (".env.example", ".env.sample", ".env.template") if name in files), None)
    rows = [row(name, count(len(keys), "setting"), ", ".join(keys[:20])) for name, keys in files.items()]
    if example is not None and ".env" in files:
        rows += [row(key, "missing in .env") for key in example if key not in files[".env"]]
        rows += [row(key, "missing in the example") for key in files[".env"] if key not in example]
    return rows


def _private(root: Path) -> list[Path]:
    return [
        path
        for path in walk(root)
        if any(path.name.lower().endswith(end) for end in PRIVATE)
        and not path.name.lower().endswith((".pub", ".example"))
    ]


def private_files(root: Path, _file: Path | None) -> list[dict]:
    return [
        row(
            path.relative_to(root).as_posix(),
            "looks like a key or password file",
            "keep it out of the project; if it was ever shared, make a new one",
        )
        for path in _private(root)
    ]


def python_packages(root: Path, file: Path | None) -> list[dict]:
    rows = []

    def add(spec: str, where: str) -> None:
        match = re.match(r"^\s*([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*([^;#]*)", spec)
        if match:
            rows.append(row(match.group(1), match.group(2).strip().strip("()") or "any version", where))

    files = [file] if file else sorted(root.glob("requirements*.txt"))
    for path in files:
        if path.suffix == ".txt":
            for line in read_text(path).splitlines():
                if line.strip() and not line.strip().startswith(("#", "-")):
                    add(line, path.name)
    config = _toml(_first(root, "pyproject.toml"))
    project = config.get("project", {})
    for spec in project.get("dependencies", []):
        add(spec, "pyproject.toml")
    for group, specs in project.get("optional-dependencies", {}).items():
        for spec in specs:
            add(spec, f"pyproject.toml, only for {group}")
    for name, spec in config.get("tool", {}).get("poetry", {}).get("dependencies", {}).items():
        rows.append(row(name, spec if isinstance(spec, str) else json.dumps(spec), "pyproject.toml"))
    return rows


def open_notes(root: Path, _file: Path | None) -> list[dict]:
    rows = []
    for path in walk(root):
        if path.suffix.lower().lstrip(".") not in CODE:
            continue
        for number, line in enumerate(read_text(path).splitlines(), 1):
            match = NOTE.search(line)
            if match:
                rows.append(
                    row(
                        f"{path.relative_to(root).as_posix()}:{number}",
                        match.group(1),
                        match.group(2).strip().removesuffix("*/").removesuffix("-->").strip()[:160],
                    )
                )
    return rows


def _lines(root: Path) -> list[dict]:
    found: dict[str, dict] = {}
    for path in walk(root):
        ending = path.suffix.lower().lstrip(".")
        raw = (
            file_bytes(path, 5_000_000)
            if ending in TEXT and path.name not in ("package-lock.json", "yarn.lock")
            else None
        )
        if raw is not None:
            one = found.setdefault(ending, {"type": f".{ending}", "files": 0, "lines": 0})
            one["files"] += 1
            one["lines"] += raw.count(b"\n") + (1 if raw and not raw.endswith(b"\n") else 0)
    return sorted(found.values(), key=lambda one: -one["lines"])


def code_lines(root: Path, _file: Path | None) -> list[dict]:
    return [row(one["type"], one["lines"], count(one["files"], "file")) for one in _lines(root)]


def git_state(tools, root: Path) -> dict | None:
    """What git says of this folder, or None when it is no git project."""
    done = tools.git(["-C", str(root), "status", "--porcelain=v1", "-b"])
    if not done["ok"]:
        if "not a git repository" in done.get("error", "").lower():
            return None
        return {"error": done.get("error", "Git did not answer."), "needsInstall": done.get("needsInstall")}
    branch, files = "", []
    for line in done["stdout"].splitlines():
        if line.startswith("## "):
            branch = line[3:]
        elif line.strip():
            state = "new" if line.startswith("??") else "staged" if line[0] != " " else "changed"
            files.append(row(line[3:].strip('"'), state))
    ahead = re.search(r"ahead (\d+)", branch)
    return {"branch": branch.split("...")[0], "files": files, "ahead": int(ahead.group(1)) if ahead else 0}


PART = {
    "npm scripts": npm_scripts,
    "TypeScript settings": typescript,
    "Rust package": rust,
    "Go module": go,
    "Dockerfile": dockerfile,
    "Docker Compose": compose,
    "Makefile": makefile,
    "GitHub workflows": workflows,
    "tests": tests,
    "coverage files": coverage,
    "licence": licence,
    "README": readme,
    "changelog": changelog,
    "editor settings": editor,
    "gitignore": gitignore,
    "env files": env_files,
    "private files": private_files,
    "Python packages": python_packages,
    "open notes": open_notes,
    "lines of code": code_lines,
}


def part(tools, part: str = "npm scripts", folder: str = "", path: str = "") -> dict:
    if not folder and not path:
        return {"ok": False, "error": "Tell me which project folder."}
    file = Path(path) if path else None
    root = Path(folder) if folder else file.parent
    if part == "git status":
        state = git_state(tools, root)
        if state is None:
            return {"ok": True, "answer": f"{root.name} is not a git project.", "rows": [], "count": 0}
        if "error" in state:
            return {
                "ok": False,
                "error": state["error"],
                **({"needsInstall": state["needsInstall"]} if state.get("needsInstall") else {}),
            }
        note = f"On {state['branch']}: " + (
            f"{count(len(state['files']), 'file')} not committed." if state["files"] else "everything is committed."
        )
        if state["ahead"]:
            note += f" {count(state['ahead'], 'commit')} not pushed."
        return {"ok": True, "answer": note, "rows": state["files"][:MAX_ROWS], "count": len(state["files"])}
    try:
        rows = PART[part](root, file)
    except (ValueError, KeyError, AttributeError, TypeError) as error:
        return {"ok": False, "error": f"The file for “{part}” cannot be read: {error}"}
    note = f"{root.name}, {part}: {len(rows)} found." if rows else f"{root.name} has nothing of that ({part})."
    return {"ok": True, "answer": note, "part": part, "count": len(rows), "rows": rows[:MAX_ROWS]}


# --------------------------------------------------------------- the check-up


def checkup(tools, folder: str) -> dict:
    root = Path(folder)
    stack = list(dict.fromkeys(kind for name, kind in STACK if _first(root, name)))
    findings: list[dict] = []
    good: list[dict] = []

    def rate(area: str, ok: bool, weight: int, found: str, bad: str = "", fix: str = "") -> None:
        if ok:
            good.append({"area": area, "found": found})
        else:
            findings.append({"area": area, "weight": weight, "found": bad, "fix": fix})

    def broken(area: str, name: str, error: Exception) -> None:
        findings.append(
            {
                "area": area,
                "weight": 15,
                "found": f"{name} cannot be read: {error}",
                "fix": f"Correct {name}; nothing works while it is broken.",
            }
        )

    package: dict = {}
    try:
        package = _json(_first(root, "package.json"))
    except ValueError as error:
        broken("Setup", "package.json", error)
    try:
        _toml(_first(root, "pyproject.toml"))
    except ValueError as error:
        broken("Setup", "pyproject.toml", error)

    rate(
        "Kind",
        bool(stack),
        5,
        f"Made with {', '.join(stack)}.",
        "No package file that says what this is.",
        "Add package.json, pyproject.toml or the file your language uses.",
    )
    secrets = _private(root)
    rate(
        "Secrets",
        not secrets,
        20,
        "No key or password file.",
        f"{count(len(secrets), 'file')} like a private key: {', '.join(path.name for path in secrets[:3])}.",
        "Take it out of the project, and make a new key if it was ever shared.",
    )
    git = git_state(tools, root) if not tools.checking else None
    has_git = (root / ".git").exists() or bool(git and "error" not in git)
    rate(
        "Git",
        has_git,
        10,
        f"On {git['branch']}." if git and "branch" in git else "It is a git project.",
        "Not under git, so there is no way back.",
        "Run git init and commit.",
    )
    left = _unignored(root)
    env_open = ".env" in left
    rate(
        ".env",
        not env_open,
        15,
        "No open .env file.",
        ".env is there and .gitignore does not leave it out.",
        "Add .env to .gitignore before the next commit.",
    )
    left = [name for name in left if name != ".env"]
    if has_git or left:
        rate(
            ".gitignore",
            not left,
            5,
            "Leaves out what is made by itself.",
            f"Not left out: {', '.join(left)}.",
            f"Add {', '.join(left)} to .gitignore.",
        )
    about = _first(root, "README.md", "README", "README.txt", "README.rst")
    enough = bool(about) and len(read_text(about, 5000).split()) >= 20
    rate(
        "README",
        enough,
        10 if not about else 5,
        "Says what the project is.",
        "No README." if not about else "The README says almost nothing.",
        "Write what it is, how to start it and how to test it.",
    )
    licences = licence(root, None)
    top = [one for one in licences if "/" not in one["name"]]
    rate(
        "Licence",
        bool(top) or package.get("license") not in (None, ""),
        5,
        f"{(top[0]['value'] if top else package.get('license'))}.",
        "No licence file.",
        "Add a LICENSE file, or “UNLICENSED” in package.json when it is only yours.",
    )
    suites = tests(root, None)
    rate(
        "Tests",
        bool(suites),
        15,
        f"{count(len(suites), 'test file')}.",
        "No tests found.",
        "Start with one test for the part that would hurt most when it breaks.",
    )
    for kind in stack:
        if kind in LOCKS and (kind != "Python" or (root / "pyproject.toml").is_file()):
            needs = kind != "Node" or package.get("dependencies") or package.get("devDependencies")
            if needs:
                rate(
                    f"{kind} lock file",
                    bool(_first(root, *LOCKS[kind])),
                    5,
                    "Everybody gets the same package versions.",
                    "No lock file, so tomorrow's install may differ.",
                    {
                        "Node": "Run npm install and commit package-lock.json.",
                        "Python": "Lock with uv lock or poetry lock.",
                        "Rust": "Run cargo build and commit Cargo.lock.",
                        "Go": "Run go mod tidy.",
                    }[kind],
                )
    if package:
        scripts = package.get("scripts") if isinstance(package.get("scripts"), dict) else {}
        real_test = scripts.get("test") and "no test specified" not in scripts["test"]
        rate(
            "Scripts",
            bool(scripts),
            5,
            f"npm run: {', '.join(list(scripts)[:6])}.",
            "package.json has no scripts.",
            "Add start, build and test.",
        )
        if scripts and not real_test:
            findings.append(
                {
                    "area": "Scripts",
                    "weight": 5,
                    "found": "npm test does nothing.",
                    "fix": "Let the test script run your tests.",
                }
            )
    if _first(root, "Dockerfile"):
        rows = dockerfile(root, None)
        root_user = next((one for one in rows if one["name"] == "runs as" and one["note"]), None)
        loose = next((one for one in rows if one["name"] == "from" and one["note"]), None)
        rate(
            "Dockerfile",
            not root_user and not loose,
            5,
            "Fixed image, own user.",
            " ".join(
                filter(
                    None,
                    (
                        "It runs as root." if root_user else "",
                        f"The image {loose['value']} has no fixed version." if loose else "",
                    ),
                )
            ),
            "Name a version in FROM, and add a USER line.",
        )
    env = [one for one in env_files(root, None) if one["value"] == "missing in .env"]
    if env:
        findings.append(
            {
                "area": ".env",
                "weight": 5,
                "found": f"Missing in .env: {', '.join(one['name'] for one in env[:6])}.",
                "fix": "Fill them in from the example.",
            }
        )
    if git and "files" in git:
        rate(
            "Open work",
            len(git["files"]) < 20,
            5,
            f"{count(len(git['files']), 'file')} not committed." if git["files"] else "Everything is committed.",
            f"{len(git['files'])} files are not committed.",
            "Commit in small steps so nothing gets lost.",
        )
    notes = open_notes(root, None)
    if notes:
        rate(
            "Open notes",
            len(notes) <= 25,
            5,
            f"{count(len(notes), 'TODO or FIXME note')}.",
            f"{len(notes)} TODO and FIXME notes.",
            "Do them, or turn them into tasks.",
        )
    findings.sort(key=lambda one: -one["weight"])
    score = max(0, 100 - sum(one["weight"] for one in findings))
    languages = _lines(root)
    earlier = [one for one in tools.data.list("checkups") if one.get("folder") == str(root)]
    if not tools.checking:
        tools.data.add(
            "checkups",
            {
                "name": root.name,
                "folder": str(root),
                "score": score,
                "open": len(findings),
                "at": datetime.now().isoformat(timespec="seconds"),
            },
        )
    note = f"{root.name}: {score} of 100. " + (
        f"{count(len(findings), 'thing')} to fix, first: {findings[0]['found']} {findings[0]['fix']}"
        if findings
        else "Nothing to fix."
    )
    return {
        "ok": True,
        "answer": note,
        "folder": str(root),
        "score": score,
        "before": earlier[-1]["score"] if earlier else None,
        "stack": ", ".join(stack) or "not known",
        "files": sum(one["files"] for one in languages),
        "lines": sum(one["lines"] for one in languages if one["type"][1:] in CODE),
        "tests": len(suites),
        "findings": findings,
        "good": good,
        "languages": [one for one in languages if one["type"][1:] in CODE][:12],
    }


def flaws(tools, folder: str, given: dict | None = None) -> dict:
    if not given:
        return {
            "ok": True,
            "calls": [
                {
                    "as": "scan",
                    "tool": "tools/developer/security-advisories#scan_lockfile",
                    "args": {"path": folder, "limit": 100},
                }
            ],
        }
    scan = given["scan"]
    rows = [
        {
            "name": one.get("package"),
            "version": one.get("version"),
            "severity": f"{one.get('worst')}{', attacked now' if one.get('exploited') else ''}",
            "fixed": one.get("upgradeTo") or "no fix yet",
            "id": ", ".join(str(flaw.get("cve") or flaw.get("id")) for flaw in one.get("vulnerabilities", [])[:4]),
        }
        for one in scan.get("packages", [])
    ]
    return {"ok": True, "answer": scan.get("answer", ""), "packages": rows}


def new_project(
    tools, name: str, template: str = "node", folder: str = "", git: bool = True, given: dict | None = None
) -> dict:
    if not given:
        args = {"name": name, "template": template, "git": git, **({"folder": folder} if folder else {})}
        return {"ok": True, "calls": [{"as": "made", "tool": "tools/developer/dev-env#new_project", "args": args}]}
    made = given["made"]
    return {
        "ok": True,
        "answer": f"{made.get('meaning', 'It is ready.')} It is in {made.get('folder')}. Next: {', '.join(made.get('next', []))}.",
        "folder": made.get("folder"),
        "files": made.get("files", []),
    }


class _Checking:
    checking = True

    class data:
        @staticmethod
        def list(_name):
            return []


def self_test(_payload=None) -> dict:
    with tempfile.TemporaryDirectory(prefix="friday-project-doctor-") as tmp:
        root = Path(tmp)
        (root / "package.json").write_text('{"name": "x", "scripts": {"test": "vitest"}}', encoding="utf-8")
        (root / "server.pem").write_text("x", encoding="utf-8")
        (root / "Dockerfile").write_text("FROM node\nEXPOSE 80 443\n", encoding="utf-8")
        (root / "a.test.ts").write_text("// TODO more\n", encoding="utf-8")
        (root / "requirements.txt").write_text(
            'requests>=2 # web\nflask[async]==3.0; python_version > "3"\n', encoding="utf-8"
        )
        found = checkup(_Checking, tmp)
        areas = {one["area"] for one in found["findings"]}
        if not {"Secrets", "README", "Dockerfile", "Git"} <= areas or found["findings"][0]["area"] != "Secrets":
            raise RuntimeError(f"a finding is missing: {areas}")
        packages = [(one["name"], one["value"]) for one in python_packages(root, None)]
        if packages != [("requests", ">=2"), ("flask", "==3.0")]:
            raise RuntimeError(f"the packages were read wrong: {packages}")
        if (
            len([one for one in dockerfile(root, None) if one["name"] == "port"]) != 2
            or len(open_notes(root, None)) != 1
        ):
            raise RuntimeError("a port or a note was missed")
    return {"ok": True}
