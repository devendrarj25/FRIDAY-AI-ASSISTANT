/**
 * The faults of a staged import, found by reading its files, and the repairs that can be made without guessing. It works
 * on the staged copy only (<workspace>/updates/import-*): the owner's original and FRIDAY's own tree are not touched.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { sandboxEnv } = require("./sandbox.cjs");

/** Larger files are data, not something written by hand: they are not read here. */
const READ_LIMIT = 1024 * 1024;
/** A syntax check starts one Node for each script. More than this many is said, not silently left out. */
const SCRIPT_LIMIT = 80;
const AT_ONCE = 4;

const SCRIPT = /\.(cjs|mjs|js)$/i;
const BINARY = /\.(exe|dll|msi|scr|com|bat|cmd|ps1|vbs|jar)$/i;
const ENV_FILE = /(^|\/)\.env(\.[\w-]+)?$/i;
const ENV_EXAMPLE = /\.(example|sample|template|dist)$/i;
const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;
const TOKEN = /\b(?:ghp|gho|ghs|github_pat|xox[abps]|glpat)[_-][A-Za-z0-9_-]{20,}\b/;

const run = (cmd, args, { input = "", timeout = 20_000, env = {} } = {}) =>
  new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      {
        timeout,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...sandboxEnv(process.env), ...env },
      },
      (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout), err: String(stderr) }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });

/** `path` inside `dir`, or null for one that points out of it. */
function inside(dir, relative) {
  const full = path.resolve(dir, String(relative || ""));
  const rel = path.relative(path.resolve(dir), full);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? full : null;
}

const readText = (file) => {
  const buffer = fs.readFileSync(file);
  return buffer.includes(0) ? null : buffer.toString("utf8");
};

/** JSON with a byte order mark, comments or commas before a closing bracket, as plain JSON; strings are left alone. Pure. */
function plainJson(text) {
  const source = text.replace(/^\uFEFF/, "");
  let out = "";
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (c === '"') {
      const from = i;
      i += 1;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      out += source.slice(from, i + 1);
    } else if (c === "/" && source[i + 1] === "/") {
      while (i + 1 < source.length && source[i + 1] !== "\n") i += 1;
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 1;
    } else if (
      c === "," &&
      /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*[\]}]/.test(source.slice(i + 1))
    ) {
      // The comma before a closing bracket is dropped.
    } else out += c;
  }
  return out;
}

const parses = (text) => {
  try {
    JSON.parse(text);
    return "";
  } catch (error) {
    return String(error.message || error);
  }
};

/** Each repair by name: what it does to one staged file. Only these, and only when the file still has the fault. */
const REPAIRS = {
  json(full) {
    const text = readText(full);
    const fixed = plainJson(text ?? "");
    if (parses(fixed)) return "It still does not read as JSON.";
    fs.writeFileSync(full, fixed, "utf8");
    return "";
  },
  "line-ends"(full) {
    fs.writeFileSync(full, (readText(full) ?? "").replace(/\r\n/g, "\n"), "utf8");
    return "";
  },
  "leave-out"(full) {
    fs.rmSync(full, { force: true });
    return "";
  },
};

async function scriptFaults(scripts) {
  const faults = [];
  const queue = scripts.slice(0, SCRIPT_LIMIT);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-import-"));
  try {
    const next = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        // A .js file is a module or not by what it says; Node decides by its name, so a copy gets the right one.
        const text = readText(file.full) ?? "";
        const module =
          /\.mjs$/i.test(file.path) ||
          (/\.js$/i.test(file.path) && /^\s*(?:import\b(?!\s*\()|export\b)/m.test(text));
        const copy = path.join(temp, `${faults.length}-${queue.length}${module ? ".mjs" : ".cjs"}`);
        fs.writeFileSync(copy, text, "utf8");
        const checked = await run(process.execPath, ["--check", copy], {
          env: { ELECTRON_RUN_AS_NODE: "1" },
        });
        fs.rmSync(copy, { force: true });
        if (checked.ok) continue;
        const line = /:(\d+)\r?\n/.exec(checked.err)?.[1];
        const said = /^(?:\w*Error): .+$/m.exec(checked.err)?.[0];
        // No sentence of Node about the code: Node itself could not run, which is no fault of the file.
        if (said) faults.push({ path: file.path, says: `${said}${line ? `, line ${line}` : ""}` });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return faults;
}

const PYTHON_CHECK = `
import ast, json, sys
out = []
for name in json.load(sys.stdin):
    try:
        with open(name, "rb") as f:
            ast.parse(f.read(), name)
    except (SyntaxError, ValueError) as e:
        out.append([name, "%s, line %s" % (getattr(e, "msg", e), getattr(e, "lineno", "?"))])
    except OSError:
        pass
print(json.dumps(out))
`;

async function pythonFaults(files, python) {
  if (!files.length) return { faults: [], note: "" };
  if (!python)
    return {
      faults: [],
      note: `${files.length} Python file(s) were not checked: Python is not on this PC.`,
    };
  const answer = await run(python, ["-I", "-c", PYTHON_CHECK], {
    input: JSON.stringify(files.map((file) => file.full)),
    timeout: 60_000,
  });
  try {
    const rows = JSON.parse(answer.out);
    return {
      faults: rows.map(([full, says]) => ({
        path: files.find((file) => file.full === full)?.path ?? full,
        says: `SyntaxError: ${says}`,
      })),
      note: "",
    };
  } catch {
    return {
      faults: [],
      note: `${files.length} Python file(s) were not checked: Python did not answer.`,
    };
  }
}

/**
 * Reads every staged file and says what is wrong. `files` are `{path, full, size, dest}`. A finding has an id that stays
 * the same while the fault does, and `repair` when it can be fixed without guessing.
 */
async function inspectStaged({ files, python = null }) {
  const findings = [];
  const add = (level, file, message, fix, repair) =>
    findings.push({
      id: `${repair ?? level}:${file}:${message.slice(0, 24)}`,
      level,
      file,
      message,
      fix,
      ...(repair ? { repair } : {}),
    });
  const scripts = [];
  const pythons = [];
  const homes = new Map();
  for (const file of files) {
    if (file.dest) homes.set(file.dest, [...(homes.get(file.dest) ?? []), file.path]);
    if (ENV_FILE.test(file.path) && !ENV_EXAMPLE.test(file.path)) {
      add(
        "error",
        file.path,
        "A settings file that may hold passwords or keys",
        "Leave it out of the import",
        "leave-out",
      );
      continue;
    }
    if (BINARY.test(file.path)) {
      add(
        "warn",
        file.path,
        "A program or script that runs on Windows",
        "FRIDAY never starts it by herself. Run it only when you trust where it came from",
      );
    }
    if (file.size > READ_LIMIT) continue;
    let text = null;
    try {
      text = readText(file.full);
    } catch {
      add("warn", file.path, "The file could not be read", "Bring the import in again");
      continue;
    }
    if (text === null) continue;
    if (PRIVATE_KEY.test(text) || TOKEN.test(text)) {
      add(
        "error",
        file.path,
        "It holds a key or token in plain text",
        "Take the key out of the file, and store it in FRIDAY where it is asked for",
      );
    }
    if (/\.json$/i.test(file.path) && text.trim()) {
      const problem = parses(text);
      if (problem) {
        const fixable = !parses(plainJson(text));
        add(
          "error",
          file.path,
          `Not valid JSON: ${problem}`,
          fixable
            ? "Take out the comments, the extra commas or the hidden first character"
            : "Correct the file and bring it in again",
          fixable ? "json" : undefined,
        );
      }
    } else if (SCRIPT.test(file.path)) scripts.push(file);
    else if (/\.py$/i.test(file.path)) pythons.push(file);
    if (/\.(sh|bash)$/i.test(file.path) && text.includes("\r\n"))
      add(
        "warn",
        file.path,
        "Windows line ends in a shell script, which Linux and WSL refuse",
        "Write it with plain line ends",
        "line-ends",
      );
  }
  for (const [dest, from] of homes)
    if (from.length > 1)
      add(
        "error",
        from[1],
        `${from.length} files would land on ${dest}, so only one would stay`,
        `Rename one of: ${from.slice(0, 3).join(", ")}`,
      );
  for (const fault of await scriptFaults(scripts))
    add(
      "error",
      fault.path,
      fault.says,
      "Correct the code and bring it in again, or edit it in Friday Hub",
    );
  const python_ = await pythonFaults(pythons, python);
  for (const fault of python_.faults)
    add(
      "error",
      fault.path,
      fault.says,
      "Correct the code and bring it in again, or edit it in Friday Hub",
    );
  const notes = [
    ...(python_.note ? [python_.note] : []),
    ...(scripts.length > SCRIPT_LIMIT
      ? [`Only ${SCRIPT_LIMIT} of ${scripts.length} scripts were checked for syntax.`]
      : []),
  ];
  return {
    ok: true,
    findings,
    notes,
    checked: {
      json: files.filter((f) => /\.json$/i.test(f.path)).length,
      scripts: Math.min(scripts.length, SCRIPT_LIMIT),
      python: python_.note ? 0 : pythons.length,
    },
  };
}

/** Makes the asked repairs in the staged copy. `wanted` are findings of inspectStaged. */
function repairStaged({ dir, wanted }) {
  const fixed = [];
  const failed = [];
  for (const finding of Array.isArray(wanted) ? wanted : []) {
    const repair = Object.hasOwn(REPAIRS, finding?.repair) ? REPAIRS[finding.repair] : null;
    const full = inside(dir, finding?.file);
    if (!repair || !full || !fs.existsSync(full)) {
      failed.push({ id: String(finding?.id ?? ""), error: "This cannot be repaired by itself." });
      continue;
    }
    try {
      const problem = repair(full);
      if (problem) failed.push({ id: finding.id, error: problem });
      else fixed.push(finding.id);
    } catch (error) {
      failed.push({ id: finding.id, error: String(error.message || error) });
    }
  }
  return { ok: failed.length === 0, fixed, failed };
}

module.exports = { inspectStaged, repairStaged, plainJson, REPAIRS, SCRIPT_LIMIT };
