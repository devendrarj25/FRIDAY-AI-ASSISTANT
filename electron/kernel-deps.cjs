/**
 * FRIDAY · Python packages of the local AI service after an update.
 *
 * A new version can add a package to kernel/requirements.txt. The installer
 * ships the kernel code but the packages live in the managed Python
 * environment under the FRIDAY folder, which an update does not touch, so a
 * newly required package would be missing until something failed. Once per
 * change of that file (remembered by hash in <root>/updates/kernel-deps.json)
 * this runs `pip install -r` in the background:
 *
 *   - only the owner's managed interpreter is used, never a system one that
 *     could not take the packages;
 *   - nothing is uninstalled or downgraded (plain `install -r`);
 *   - a failure is remembered for a day so a broken network does not retry on
 *     every start, and it never blocks or crashes start-up.
 */
const fs = require("node:fs");
const { stopChild, trackOwned, isQuitting } = require("./app-lifecycle.cjs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const STAMP = path.join("updates", "kernel-deps.json");
const RETRY_AFTER_FAILURE_MS = 24 * 3600_000;
const PIP_TIMEOUT_MS = 20 * 60_000;

/** Same hash for the same requirements: comments, blank lines and CRLF do not count. */
function hashRequirements(file) {
  const lines = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+#.*$/, "").trim())
    .filter((line) => line && !line.startsWith("#"));
  return crypto.createHash("sha256").update(lines.join("\n")).digest("hex");
}

function readStamp(root) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(root, STAMP), "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeStamp(root, value) {
  try {
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(path.join(root, STAMP), JSON.stringify(value, null, 2));
  } catch {
    /* the next start decides again */
  }
}

/** What would happen on the next sync, without doing it. */
function status({ root, file, now = Date.now() }) {
  if (!root || !file || !fs.existsSync(file)) return { needed: false, reason: "no requirements" };
  const hash = hashRequirements(file);
  const stamp = readStamp(root);
  if (stamp.hash === hash) return { needed: false, hash, reason: "current" };
  if (stamp.failed?.hash === hash && now - Number(stamp.failed.at || 0) < RETRY_AFTER_FAILURE_MS) {
    return { needed: false, hash, reason: "failed recently", error: stamp.failed.error || "" };
  }
  return { needed: true, hash, reason: stamp.hash ? "requirements changed" : "not recorded yet" };
}

/**
 * The packages pip really installed, from its own output ("Successfully installed a-1.0 b-2.0"). Empty when pip only
 * found everything "already satisfied": a successful exit alone never means anything changed.
 */
function installedPackages(out) {
  const names = [];
  for (const line of String(out || "").split(/\r?\n/)) {
    const match = /^\s*Successfully installed\s+(.+)$/i.exec(line);
    if (!match) continue;
    for (const token of match[1].trim().split(/\s+/)) {
      const name = token.replace(/-\d[\w.!+]*$/, "");
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** Real pip run: resolves { code, out } and never throws. */
function runPip(exe, args, { timeoutMs = PIP_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out: out.slice(-4000) });
    };
    let child;
    // Nothing is started inside an app that is closing: pip would outlive her and hold the FRIDAY folder.
    if (isQuitting()) {
      resolve({ code: -3, out: "FRIDAY is closing" });
      return;
    }
    try {
      child = spawn(exe, args, {
        windowsHide: true,
        // Never the program folder or a Portable extraction: a helper that stands there blocks deleting it.
        cwd: require("node:os").tmpdir(),
        env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONIOENCODING: "utf-8" },
      });
    } catch (error) {
      out = String(error?.message || error);
      resolve({ code: -1, out });
      return;
    }
    trackOwned("installer", child, exe);
    const timer = setTimeout(() => {
      out += "\npip timed out";
      try {
        stopChild(child);
      } catch {
        /* already gone */
      }
      finish(-2);
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    child.on("error", (error) => {
      out += String(error?.message || error);
      finish(-1);
    });
    child.on("close", (code) => finish(code ?? -1));
  });
}

/**
 * Install what the shipped requirements.txt asks for when it changed.
 * Returns { ok, skipped?, installed?, packages?, recorded?, current?, error? }. `installed` is true only when pip
 * reported "Successfully installed": a missing stamp on a Python that already imports the core packages is recorded
 * silently (`recorded`), and pip finding everything "already satisfied" changes nothing, so neither asks for a restart.
 */
async function syncKernelDeps({
  root,
  file,
  python,
  run = runPip,
  log = () => {},
  now = Date.now(),
}) {
  const state = status({ root, file, now });
  if (!state.needed)
    return { ok: true, skipped: true, current: state.reason === "current", reason: state.reason };
  if (!python?.exe) return { ok: true, skipped: true, reason: "no managed Python found" };
  if (!readStamp(root).hash && (await canImportCore(python, run))) {
    writeStamp(root, { hash: state.hash, at: now, python: python.executable || python.exe });
    log("kernel packages: already importable, recorded without installing");
    return { ok: true, installed: false, recorded: true, packages: [] };
  }
  log(`kernel packages: ${state.reason}, running pip install -r`);
  const args = [
    ...(python.prefix || []),
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--prefer-binary",
    "-r",
    file,
  ];
  const result = await run(python.exe, args);
  const stamp = readStamp(root);
  if (result.code === 0) {
    writeStamp(root, { hash: state.hash, at: now, python: python.executable || python.exe });
    const packages = installedPackages(result.out);
    log(
      packages.length
        ? `kernel packages: installed ${packages.join(", ")}`
        : "kernel packages: everything was already satisfied",
    );
    return { ok: true, installed: packages.length > 0, packages };
  }
  const error = String(result.out || `pip exited with ${result.code}`)
    .trim()
    .slice(-600);
  writeStamp(root, { ...stamp, failed: { hash: state.hash, at: now, error } });
  log(`kernel packages: failed — ${error.split("\n").pop()}`);
  return { ok: false, error };
}

/** The packages the kernel cannot start without. */
const CORE_IMPORTS = "import fastapi, uvicorn, httpx, pydantic, yaml";

/** Real check: can this interpreter import the kernel's core packages? Resolves a boolean and never throws. */
function canImportCore(python, run = runPip) {
  return run(python.exe, [...(python.prefix || []), "-c", CORE_IMPORTS], {
    timeoutMs: 60_000,
  }).then((result) => result.code === 0);
}

/**
 * First start of a fresh Python (the portable EXE's own, in its own folder): the kernel cannot start until its core
 * packages are installed, and waiting for the idle task after the boot meant a broken first start and a restart.
 * Installs `requirements.txt` now when the core packages do not import, then checks again. Never throws.
 * Returns { ok, ready, installed?, error? }.
 */
async function ensureCoreImportable({ root, file, python, run = runPip, log = () => {} }) {
  if (!python?.exe) return { ok: false, ready: false, error: "no managed Python found" };
  if (!file || !fs.existsSync(file)) return { ok: false, ready: false, error: "no requirements" };
  if (await canImportCore(python, run)) return { ok: true, ready: true, installed: false };
  log("kernel packages: the core packages do not import, running pip install -r");
  const result = await run(python.exe, [
    ...(python.prefix || []),
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "--prefer-binary",
    "-r",
    file,
  ]);
  if (result.code !== 0) {
    const error = String(result.out || `pip exited with ${result.code}`)
      .trim()
      .slice(-600);
    log(`kernel packages: failed — ${error.split("\n").pop()}`);
    return { ok: false, ready: false, installed: false, error };
  }
  const ready = await canImportCore(python, run);
  if (ready && root) {
    writeStamp(root, {
      hash: hashRequirements(file),
      at: Date.now(),
      python: python.executable || python.exe,
    });
  }
  log(ready ? "kernel packages: installed" : "kernel packages: installed but still not importable");
  return {
    ok: ready,
    ready,
    installed: true,
    ...(ready ? {} : { error: "the packages installed but the kernel still cannot import them" }),
  };
}

module.exports = {
  hashRequirements,
  installedPackages,
  status,
  syncKernelDeps,
  ensureCoreImportable,
  canImportCore,
  runPip,
  CORE_IMPORTS,
  STAMP,
};
