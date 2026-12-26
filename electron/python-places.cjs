/**
 * Where FRIDAY's Python lives: the ONE list of places, the one question an interpreter is asked, and the one repair of an
 * environment whose base Python moved. The app (electron/python.cjs, toolkits, documents, downloads) and the scripts
 * (scripts/python-runtime.cjs and everything that loads it) read it, so no two of them pick a different interpreter.
 * Files and pure functions only: nothing here starts a program by itself, reads PATH or asks the registry, and nothing here
 * is Electron's, so a plain Node script loads it too (scripts/electron-module.cjs).
 *
 * The two kinds of Python, never mixed up:
 *   - an ENVIRONMENT (`environmentPlaces`): a `.venv` FRIDAY made and keeps her packages in. The service, the toolkits and
 *     every `pip install` use one of these and nothing else;
 *   - a BASE (`ownBases`, then a Python of the PC): only what an environment is built on.
 *
 * Why the repair exists: a virtual environment writes the absolute folder of its base Python into `pyvenv.cfg` (`home`), and
 * on Windows `Scripts\python.exe` is a small starter that reads it. When that base lies inside the FRIDAY folder
 * (runtime/FRIDAY_Python, runtime/python-uv) a renamed or moved folder leaves every environment dead, and a COPIED one goes on
 * running the old folder's Python. The same Python is there in the new place, so only the path has to be put right.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const isWin = (platform) => (platform || process.platform) === "win32";
const same = (a, b, win) => {
  const norm = (p) => {
    const text = path.resolve(String(p || "")).replace(/[\\/]+$/, "");
    return win ? text.toLowerCase() : text;
  };
  return norm(a) === norm(b);
};
const inside = (parent, child, win) => {
  const norm = (p) => {
    const text = path.resolve(String(p || ""));
    return win ? text.toLowerCase() : text;
  };
  const rel = path.relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const environmentPythonIn = (envDir, platform) =>
  isWin(platform) ? path.join(envDir, "Scripts", "python.exe") : path.join(envDir, "bin", "python");
/** The interpreter of the environment `<parent>/.venv`. */
const environmentPython = (parent, platform = process.platform) =>
  environmentPythonIn(path.join(parent, ".venv"), platform);

/**
 * The folders that may hold FRIDAY's `.venv`, best first: `<root>/runtime` (its one right place), the folder this run was
 * told to use, the folder the program is installed in, then a source checkout (development only). `{ parent, place }`
 * rows, each folder once.
 */
function environmentPlaces({
  root = "",
  workspaceRoot = "",
  installDir = "",
  programDir = "",
  checkout = "",
  app = "",
} = {}) {
  const rows = [
    [root && path.join(root, "runtime"), "root"],
    [workspaceRoot && path.join(workspaceRoot, "runtime"), "root"],
    [installDir && path.join(installDir, "runtime"), "installed"],
    // FRIDAY Test keeps an environment of its own beside its program (TestApp/runtime), rebuilt by each Test update.
    [programDir && path.join(programDir, "runtime"), "installed"],
    [checkout, "checkout"],
    [app, "checkout"],
  ];
  const out = [];
  for (const [parent, place] of rows)
    if (parent && !out.some((row) => same(row.parent, parent, isWin())))
      out.push({ parent, place });
  return out;
}

/**
 * The Pythons FRIDAY installed herself under `<runtime>`, newest first: the standalone copies (`FRIDAY_Python`,
 * `FRIDAY_Python313`, ... with `python/python.exe`) and uv's (`python-uv/cpython-x.y.z-...`; the folder without a patch
 * number is a junction that a move leaves dead, so it is never taken). `{ exe, dir, version }`; `version` is "" for a copy
 * whose folder does not name it.
 */
function ownBases(
  runtimeDir,
  { platform = process.platform, list = (d) => fs.readdirSync(d), has } = {},
) {
  const win = isWin(platform);
  const exists = has || ((file) => fs.existsSync(file));
  const names = (dir) => {
    try {
      return list(dir).map(String);
    } catch {
      return [];
    }
  };
  const found = [];
  for (const name of names(runtimeDir)) {
    if (!/^FRIDAY_Python\d*$/.test(name)) continue;
    const dir = path.join(runtimeDir, name, "python");
    // The standalone copies are the Windows build; `bin/python3` is the layout of the same archive elsewhere.
    const exe = [path.join(dir, "python.exe"), path.join(dir, "bin", "python3")].find(exists);
    if (exe) found.push({ exe, dir: path.dirname(exe), label: name, version: "" });
  }
  const uvDir = path.join(runtimeDir, "python-uv");
  for (const name of names(uvDir)) {
    const version = /^cpython-(\d+\.\d+\.\d+)-/.exec(`${name}-`)?.[1];
    const exe = path.join(uvDir, name, win ? "python.exe" : path.join("bin", "python3"));
    if (version && exists(exe))
      found.push({ exe, dir: path.dirname(exe), label: `python-uv/${name}`, version });
  }
  const key = (v) =>
    String(v || "0")
      .split(".")
      .map((n) => String(Number(n) || 0).padStart(4, "0"))
      .join(".");
  return found.sort(
    (a, b) => key(b.version).localeCompare(key(a.version)) || a.exe.localeCompare(b.exe),
  );
}

/* ------------------------------------------------------------------ the one question */

/** The packages the service cannot start without. */
const CORE_MODULES = Object.freeze(["fastapi", "uvicorn", "httpx", "pydantic", "yaml"]);

/**
 * What an interpreter is asked, once: its own path, its version, the platform it was built for and the packages of
 * `CORE_MODULES` it lacks (looked up, not imported: cheap enough for every start). Answer: `readProbe`.
 */
const PROBE_CODE = [
  "import sys, sysconfig, importlib.util as u",
  "print(sys.executable)",
  "print('.'.join(map(str, sys.version_info[:3])))",
  "print(sysconfig.get_platform())",
  `print(','.join(m for m in ${JSON.stringify(CORE_MODULES)} if u.find_spec(m) is None))`,
].join("\n");

/** `{ executable, version, platform, missing: [] }` of a `PROBE_CODE` answer, or null when it is none. */
function readProbe(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim());
  if (!lines[0] || !/^\d+\.\d+\.\d+$/.test(lines[1] || "")) return null;
  return {
    executable: lines[0],
    version: lines[1],
    platform: (lines[2] || "").toLowerCase(),
    missing: (lines[3] || "").split(",").filter(Boolean),
  };
}

/** The one Windows build FRIDAY's packages exist for; a 32-bit or ARM64 Python finds no wheel for most of them. */
const WINDOWS_PYTHON_PLATFORM = "win-amd64";
function platformFits(platform, host = process.platform) {
  return !isWin(host) || String(platform || "").toLowerCase() === WINDOWS_PYTHON_PLATFORM;
}

/**
 * The environment for a Python FRIDAY starts: hers alone. An inherited `PYTHONHOME` ends an environment, an inherited
 * `PYTHONPATH` puts another program's packages before hers, the user's own site-packages are not hers, and `PIP_TARGET` or
 * `PIP_USER` would send her packages somewhere else. Whoever
 * needs a module path of FRIDAY's sets `PYTHONPATH` after this.
 */
function isolatedPythonEnv(env = process.env) {
  const out = { ...env, PYTHONNOUSERSITE: "1" };
  for (const key of Object.keys(out))
    if (
      /^(PYTHONHOME|PYTHONPATH|PYTHONSTARTUP|PYTHONEXECUTABLE|__PYVENV_LAUNCHER__)$/i.test(key) ||
      /^PIP_(USER|TARGET|PREFIX|ROOT)$/i.test(key)
    )
      delete out[key];
  return out;
}

/* ------------------------------------------------------------------ an environment that points to an old place */

const lineOf = (cfg, key) =>
  new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*(.*?)[ \\t]*$`, "im").exec(cfg)?.[1] ?? "";
const setLine = (cfg, key, value) =>
  cfg.replace(new RegExp(`^([ \\t]*${key}[ \\t]*=[ \\t]*).*$`, "im"), (_all, head) => head + value);

/** `{ home, version }` of an environment folder (`version` as `3.14.2`, or "" ), or null without a pyvenv.cfg. */
function environmentFacts(envDir, { read = (f) => fs.readFileSync(f, "utf8") } = {}) {
  try {
    const cfg = read(path.join(envDir, "pyvenv.cfg"));
    return {
      cfg,
      home: lineOf(cfg, "home"),
      version: /^\s*version(?:_info)?\s*=\s*(\d+\.\d+(?:\.\d+)?)/im.exec(cfg)?.[1] ?? "",
    };
  } catch {
    return null;
  }
}

const basePythonIn = (home, win) => {
  for (const name of win ? ["python.exe"] : ["python3", "python"]) {
    const exe = path.join(home, name);
    try {
      if (fs.existsSync(exe)) return exe;
    } catch {
      /* the next name */
    }
  }
  return "";
};

/**
 * Where the base Python of `envDir` should be read from, when that is not where its `pyvenv.cfg` says. "" = nothing to
 * change. Two cases, and no other:
 *   1. `home` is one of FRIDAY's own Pythons (`…/runtime/FRIDAY_Python*`, `…/runtime/python-uv/*`) of ANOTHER folder and the
 *      same Python lies in this folder: it moved or was copied with it;
 *   2. nothing is left at `home` and FRIDAY has a Python of the same series (`3.14`) in this folder, or the caller names one
 *      of the PC (`others`: `{ exe, version }`).
 * A Python of the PC that is still there is never exchanged.
 */
function baseForEnvironment(envDir, runtimeDir, { platform = process.platform, others = [] } = {}) {
  const win = isWin(platform);
  const facts = environmentFacts(envDir);
  if (!facts?.home) return "";
  const parts = facts.home.split(/[\\/]+/);
  const at = parts.findLastIndex(
    (part, i) =>
      /^(FRIDAY_Python\d*|python-uv)$/i.test(part) && /^runtime$/i.test(parts[i - 1] || ""),
  );
  const own = at > 0;
  if (own && inside(runtimeDir, facts.home, win) && basePythonIn(facts.home, win)) return "";
  if (own) {
    const moved = path.join(runtimeDir, ...parts.slice(at));
    if (basePythonIn(moved, win)) return moved;
  } else if (basePythonIn(facts.home, win)) return "";
  const series = facts.version.split(".").slice(0, 2).join(".");
  if (!series) return "";
  // An environment is no base: `home` written to its own Scripts folder would make the starter start itself for ever.
  const known = [...ownBases(runtimeDir, { platform }), ...others].filter(
    (base) => !isEnvironmentPython(base.exe),
  );
  const fits = known.find((base) => {
    const version = base.version || versionBeside(base.exe, win);
    return version.split(".").slice(0, 2).join(".") === series;
  });
  if (fits) return path.dirname(fits.exe);
  // The Python of another folder still answers: the environment works, and there is nothing better here.
  return "";
}

/** True for an interpreter that lies in a virtual environment (`<env>/Scripts/python.exe` beside `<env>/pyvenv.cfg`). */
function isEnvironmentPython(exe) {
  const dir = path.dirname(exe);
  return [dir, path.dirname(dir)].some((at) => fs.existsSync(path.join(at, "pyvenv.cfg")));
}

/** `3.14` of a standalone copy, read from the files beside it (`python314.dll`, `lib/python3.14`); "" when they do not say. */
function versionBeside(exe, win) {
  try {
    const dir = path.dirname(exe);
    const names = fs.readdirSync(win ? dir : path.join(dir, "..", "lib")).map(String);
    const hit = names
      .map((n) => /^python(3)\.?(\d{2,})(?:\.dll)?$/i.exec(n))
      .find((m) => m !== null);
    return hit ? `${hit[1]}.${hit[2]}` : "";
  } catch {
    return "";
  }
}

/**
 * Writes the right base path into one environment and hands back how to keep or undo it: `null` when nothing has to change,
 * else `{ python, from, to, keep(), undo() }`. The old `pyvenv.cfg` lies beside it (`pyvenv.cfg.before-move`) until one of the
 * two is called.
 */
function writeBasePath(envDir, runtimeDir, options = {}) {
  const win = isWin(options.platform);
  const home = baseForEnvironment(envDir, runtimeDir, options);
  if (!home) return null;
  const file = path.join(envDir, "pyvenv.cfg");
  const kept = `${file}.before-move`;
  const facts = environmentFacts(envDir);
  const exe = basePythonIn(home, win);
  fs.copyFileSync(file, kept);
  const relinked = [];
  const undo = () => {
    for (const row of relinked) relink(row.at, row.to);
    fs.copyFileSync(kept, file);
    fs.rmSync(kept, { force: true });
  };
  try {
    let cfg = setLine(facts.cfg, "home", home);
    cfg = setLine(cfg, "executable", exe);
    // Only a record of how the environment was made; nothing reads it, but it must not name a folder that is gone.
    cfg = setLine(cfg, "command", `${exe} -m venv ${envDir}`);
    const partial = `${file}.partial`;
    fs.writeFileSync(partial, cfg);
    fs.renameSync(partial, file);
    if (!win) {
      // Elsewhere the environment's interpreter is a link to the base, so the link is what points to the old place.
      const bin = path.join(envDir, "bin");
      for (const name of fs.readdirSync(bin).map(String)) {
        const at = path.join(bin, name);
        if (!/^python(3(\.\d+)?)?$/.test(name) || !fs.lstatSync(at).isSymbolicLink()) continue;
        const to = fs.readlinkSync(at);
        if (!path.isAbsolute(to)) continue;
        relinked.push({ at, to });
        relink(at, exe);
      }
    }
  } catch (error) {
    undo();
    throw error;
  }
  return {
    python: environmentPythonIn(envDir, options.platform),
    from: facts.home,
    to: home,
    keep: () => fs.rmSync(kept, { force: true }),
    undo,
  };
}
const relink = (at, to) => {
  fs.rmSync(at, { force: true });
  fs.symlinkSync(to, at);
};

/** What a proof decided: `{ state: "repaired" | "failed", from, to, reason? }`. */
function settle(step, proven, envDir, runtimeDir, log) {
  if (!proven) {
    step.undo();
    return { state: "failed", from: step.from, to: step.to, reason: "it did not start there" };
  }
  step.keep();
  log?.(
    `the FRIDAY folder moved: the path of Python was put right in ${path.relative(path.dirname(runtimeDir), envDir)}`,
  );
  return { state: "repaired", from: step.from, to: step.to };
}
const failure = (error) => ({
  state: "failed",
  reason: String(error?.message || error).slice(0, 160),
});

/**
 * Puts the path of the base Python right in one environment. `prove(python)` is a real start of the environment's
 * interpreter (true or false; a promise of one in the asynchronous form): a no puts the old path back, so a repair never
 * leaves an environment worse than it was. No package is touched and nothing is downloaded.
 * Returns `{ state: "same" | "repaired" | "failed", from?, to?, reason? }`; never throws.
 */
async function repairEnvironment(envDir, runtimeDir, { prove, log, ...options } = {}) {
  let step = null;
  try {
    step = writeBasePath(envDir, runtimeDir, options);
    if (!step) return { state: "same" };
    return settle(step, prove ? await prove(step.python) : true, envDir, runtimeDir, log);
  } catch (error) {
    return failure(error);
  }
}

/** `repairEnvironment` for the scripts, whose steps wait for each program: `prove` answers at once. */
function repairEnvironmentSync(envDir, runtimeDir, { prove, log, ...options } = {}) {
  try {
    const step = writeBasePath(envDir, runtimeDir, options);
    if (!step) return { state: "same" };
    return settle(step, prove ? prove(step.python) : true, envDir, runtimeDir, log);
  } catch (error) {
    return failure(error);
  }
}

/** Every environment of a FRIDAY folder: the service's, FRIDAY Test's own, the Python series beside it, the tools' and the training kits'. */
function environmentsOf(root) {
  const runtime = path.join(root, "runtime");
  const names = (dir) => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(dir, entry.name));
    } catch {
      return [];
    }
  };
  return [
    path.join(runtime, ".venv"),
    path.join(root, "TestApp", "runtime", ".venv"),
    ...names(runtime).filter((dir) => /^py3\d+$/.test(path.basename(dir))),
    ...names(runtime).map((dir) => path.join(dir, ".venv")),
    ...names(path.join(root, "training", "envs")),
  ].filter((dir) => fs.existsSync(path.join(dir, "pyvenv.cfg")));
}

/** `repairEnvironment` for all of them, one after the other; only rows that had something to repair are returned. */
async function repairEnvironments(root, options = {}) {
  const out = [];
  for (const envDir of environmentsOf(root)) {
    const row = await repairEnvironment(envDir, path.join(root, "runtime"), options);
    if (row.state !== "same") out.push({ envDir, ...row });
  }
  return out;
}

/** False when the environment's own `pyvenv.cfg` names a base Python that is not there; true when nothing says so. */
function environmentStands(envDir, platform = process.platform) {
  const facts = environmentFacts(envDir);
  return !facts?.home || basePythonIn(facts.home, isWin(platform)) !== "";
}

module.exports = {
  CORE_MODULES,
  PROBE_CODE,
  WINDOWS_PYTHON_PLATFORM,
  baseForEnvironment,
  environmentFacts,
  environmentPlaces,
  environmentPython,
  environmentStands,
  environmentsOf,
  isolatedPythonEnv,
  ownBases,
  platformFits,
  readProbe,
  repairEnvironment,
  repairEnvironmentSync,
  repairEnvironments,
};
