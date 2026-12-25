/**
 * A relocatable CPython for Windows, kept under the FRIDAY runtime. This file keeps the CHOICE only (which
 * distribution, which asset, Windows x64). The newest release, its address and its official digest are read from the
 * source at run time through the pin resolver: an installed copy that is already current is reused, an older one is
 * replaced with a health check and a rollback, and offline the installed copy is kept with a notice. A system Python
 * and WinGet stay as a later path. This file does not change the installer.
 */
const fs = require("fs");
const path = require("path");

/** The choice only: no version, tag, address, digest or size. Those come from the resolver at run time. */
const CHOICE = {
  id: "FRIDAY Python",
  repo: "astral-sh/python-build-standalone",
  tagPattern: "^\\d{8}$",
  archive: "tar.gz",
  license: "PSF-2.0",
  archiveBin: "python/python.exe",
};

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The asset name of one minor: `cpython-3.14.<patch>+<tag>-x86_64-pc-windows-msvc-install_only.tar.gz`. */
function assetPattern(minor) {
  return `cpython-${escapeRegex(minor)}\\.\\d+\\+\\d{8}-x86_64-pc-windows-msvc-install_only\\.tar\\.gz$`;
}

/**
 * The version policy of config/toolchain-versions.json (`pythonPrefer`, `pythonFallback`), cut at the Python series
 * scripts/python-fit.cjs found for this data root (the newest series every kernel package installs on): `pythonPrefer`
 * of the answer is the list of series this runtime may be, newest first.
 */
function loadPolicy({ root, fit } = {}) {
  let value = {};
  try {
    value = require("./resource-paths.cjs").readConfigJson("toolchain-versions.json", {}).value;
  } catch {
    value = {};
  }
  const pack = require("./toolchain-pack.cjs");
  const base = root !== undefined ? root : pack.defaultRoot();
  return pack.versionPolicy(value, { ...(base ? { root: base } : {}), ...(fit ? { fit } : {}) });
}

/**
 * scripts/python-fit.cjs when this build ships it, else null. A checkout has it beside electron/; the installed app
 * keeps scripts/ in resources/ next to app.asar (electron-builder.yml extraResources), so that copy is the second place.
 * The path is built at run time because only the checkout path is inside app.asar.
 */
function pythonFitModule() {
  const places = [
    path.join(__dirname, "..", "scripts", "python-fit.cjs"),
    path.join(__dirname, "..", "..", "scripts", "python-fit.cjs"),
  ];
  for (const file of places) {
    try {
      if (fs.existsSync(file)) return require(file);
    } catch {
      /* the next place, or no python-fit: the kept answer or pythonFallback decides */
    }
  }
  return null;
}

/**
 * The python-fit answer for this data root: read from PyPI when it is older than six hours (and kept under
 * `<root>/cache`), the kept answer when PyPI cannot be read or the build ships no python-fit, `pythonFallback` when
 * nothing was ever kept. `input.fitModule` is injected by tests. Never throws; null when it cannot say.
 */
async function fitFor(input = {}) {
  const mod = input.fitModule === undefined ? pythonFitModule() : input.fitModule;
  if (!mod || !input.root) return null;
  try {
    const answer = await mod.resolve({
      root: input.root,
      ...(input.offline ? { offline: true } : {}),
      ...(input.fetchImpl ? { fetch: input.fetchImpl } : {}),
    });
    return answer && answer.minor ? answer : null;
  } catch {
    return null;
  }
}

/** The Python minors this runtime may be, newest first: `pythonPrefer` of the policy (already cut at the python-fit answer). */
function preferredMinors(policy = loadPolicy()) {
  return (policy.pythonPrefer || []).map(String).filter((m) => /^3\.\d+$/.test(m));
}

/** The spec the pin resolver gets for one minor: the release list of the distribution and the asset of that minor. */
function specFor(minor) {
  const asset = assetPattern(minor);
  return {
    id: `${CHOICE.id} ${minor}`,
    sources: [{ kind: "github-releases", repo: CHOICE.repo, tagPattern: CHOICE.tagPattern, asset }],
    download: { archive: CHOICE.archive, assetPattern: asset },
    compare: "integer",
  };
}

const minorOf = (version) =>
  String(version || "")
    .split(".")
    .slice(0, 2)
    .join(".");

/** `3.14.2` out of an asset name or a download address (the plus sign may be percent-encoded). */
function pythonVersionOf(text) {
  let value = String(text || "");
  try {
    value = decodeURIComponent(value);
  } catch {
    /* keep the raw text */
  }
  const match = /cpython-(\d+\.\d+\.\d+)\+/.exec(value);
  return match ? match[1] : "";
}

/** The copy FRIDAY installed before, from the pin stamp and the interpreter on disk, or null. */
function installedOf(input, resolver) {
  const exists = input.exists || fs.existsSync;
  let stamp = null;
  try {
    stamp = resolver.stampOf(CHOICE.id, { root: input.root });
  } catch {
    stamp = null;
  }
  const exe = interpreterPath(input.runtimeDir);
  if (!stamp || !stamp.version || !exists(exe)) return null;
  const version = pythonVersionOf(stamp.url);
  if (!version) return null;
  return {
    version: String(stamp.version),
    pythonVersion: version,
    minor: minorOf(version),
    path: exe,
    ...(stamp.sha256 ? { sha256: String(stamp.sha256) } : {}),
  };
}

/** The minor of the standalone copy installed under `runtimeDir` ("3.14"), or "" when none is recorded. */
function installedMinor(input = {}, resolver = require("./pin-resolver.cjs")) {
  const found = installedOf(input, resolver);
  return found ? found.minor : "";
}

/**
 * What to do about the standalone runtime: ask the resolver for each preferred minor (newest first) and take the first
 * that answers. `{ ok, action: install | update | reuse | none, spec, notice, reason, installed }`. `spec` carries the
 * resolved version, address and official digest for install and update; reuse and none carry none. Never throws.
 * input: { root, runtimeDir, policy?, resolver?, offline?, fetchImpl?, runId?, exists? }
 */
async function resolveStandalone(input = {}) {
  const resolver = input.resolver || require("./pin-resolver.cjs");
  let policy = input.policy;
  if (!policy) {
    const answer = await fitFor(input);
    policy = loadPolicy({ root: input.root, ...(answer ? { fit: answer.minor } : {}) });
  }
  const prefer = preferredMinors(policy);
  const installed = input.installed || installedOf(input, resolver);
  const notes = [];
  for (const minor of prefer) {
    let answer = null;
    const same = installed && installed.minor === minor ? installed : null;
    try {
      answer = await resolver.resolve(specFor(minor), {
        root: input.root,
        ...(same
          ? { installed: { version: same.version, path: same.path, sha256: same.sha256 } }
          : {}),
        ...(input.offline ? { offline: true } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
      });
    } catch (error) {
      notes.push(String(error?.message || error));
      continue;
    }
    if (!answer || answer.ok !== true) {
      if (answer?.reason) notes.push(String(answer.reason));
      continue;
    }
    if (answer.action === "reuse" && same) {
      return {
        ok: true,
        action: "reuse",
        spec: null,
        installed: same,
        notice: answer.notice || null,
        reason: null,
      };
    }
    const pyVersion = pythonVersionOf(answer.assetName) || pythonVersionOf(answer.url);
    const pyMinor = minorOf(pyVersion);
    if (!pyVersion || !prefer.includes(pyMinor)) {
      notes.push(`Python ${pyVersion || "of an unknown version"} is not one this runtime may be`);
      continue;
    }
    if (!answer.url) {
      notes.push("the source named no download address");
      continue;
    }
    return {
      ok: true,
      action: installed ? "update" : "install",
      spec: {
        id: CHOICE.id,
        version: pyVersion,
        minor: pyMinor,
        tag: String(answer.tag || answer.version || ""),
        file: String(answer.assetName || path.posix.basename(String(answer.url))),
        url: String(answer.url),
        sha256: answer.sha256 ? String(answer.sha256) : "",
        bytes: Number(answer.size) || 0,
        digestSource: String(answer.digestSource || "none"),
        license: CHOICE.license,
        archiveBin: CHOICE.archiveBin,
        resolved: answer,
      },
      installed,
      notice: answer.notice || null,
      reason: null,
    };
  }
  if (installed) {
    return {
      ok: true,
      action: "reuse",
      spec: null,
      installed,
      notice: input.offline
        ? "Python version not re-checked (offline)"
        : `Python version not re-checked${notes[0] ? ` (${notes[0]})` : ""}`,
      reason: null,
    };
  }
  return {
    ok: false,
    action: "none",
    spec: null,
    installed: null,
    notice: null,
    reason: notes[0] || "no Python runtime could be resolved",
  };
}

function windowsLongPath(file, platform = process.platform) {
  const full = path.resolve(file);
  if (platform !== "win32") return full;
  if (full.startsWith("\\\\?\\")) return full;
  if (full.length < 240) return full;
  return `\\\\?\\${full}`;
}

function interpreterPath(runtimeDir) {
  return path.join(runtimeDir, "FRIDAY_Python", CHOICE.archiveBin);
}

/** The managed venv of a minor (`py314`); no minor is the series FRIDAY takes now (the python-fit answer, see toolchain-pack `pythonSeries`). */
function venvDirName(minor) {
  const pack = require("./toolchain-pack.cjs");
  return pack.pythonNames(minor || pack.pythonSeries()).venv;
}

function venvExe(runtimeDir, platform = "win32", minor = "") {
  const envDir = path.join(runtimeDir, venvDirName(minor));
  return platform === "win32"
    ? path.join(envDir, "Scripts", "python.exe")
    : path.join(envDir, "bin", "python");
}

function pipArgs(packages, cacheDir) {
  const args = ["-m", "pip", "install", "--upgrade", "--disable-pip-version-check"];
  if (cacheDir) args.push("--find-links", cacheDir);
  args.push(...packages);
  return args;
}

/**
 * pipArgs through the guard every pip road of the app shares (electron/kernel-deps.cjs guardPipInstallArgs): with a GPU
 * or DirectML build of ONNX Runtime in the venv the CPU wheel is kept out. Resolves `{ args, before }`, or
 * `{ args: null, reason }` when the guard refused (the venv could not be read): the caller runs nothing then. `guard`
 * replaces the guard (tests). Never throws.
 */
async function guardedPipArgs({ exe, prefix = [], packages, cacheDir, root = "", guard } = {}) {
  const asked = pipArgs(packages || [], cacheDir);
  const lead = asked.slice(0, 3);
  try {
    const check = guard || require("./kernel-deps.cjs").guardPipInstallArgs;
    const out = await check({
      python: { exe, prefix, executable: exe },
      args: asked.slice(3),
      root,
      what: (packages || []).join(", ") || "pip",
    });
    if (out?.refuse) return { args: null, reason: out.reason || "the venv could not be read" };
    if (out?.nothing) return { args: [], before: out.before, nothing: true };
    return { args: [...lead, ...(out?.args || asked.slice(3))], before: out?.before };
  } catch {
    return { args: asked };
  }
}

function classifyBootstrapError(text) {
  const value = String(text || "");
  if (/antivirus|smartscreen|virus/i.test(value)) {
    return {
      cause: "antivirus",
      line: "Security software blocked the runtime file. Allow it, then retry.",
    };
  }
  if (/EPERM|EACCES|permission denied/i.test(value)) {
    return {
      cause: "permission",
      line: "The runtime folder could not be written. A per-user folder is enough.",
    };
  }
  if (/ENOSPC|disk full|no space/i.test(value)) {
    return { cause: "disk", line: "The disk filled up. Free space, then retry." };
  }
  if (/proxy|407/i.test(value))
    return { cause: "proxy", line: "A proxy blocked the runtime download." };
  if (/ENOTFOUND|getaddrinfo|offline|network/i.test(value)) {
    return {
      cause: "network",
      line: "The runtime download needs a network. Retry when it returns.",
    };
  }
  if (/checksum|sha256|hash/i.test(value)) {
    return {
      cause: "corrupt",
      line: "The runtime file did not match the digest its source published. It was discarded.",
    };
  }
  return {
    cause: "runtime",
    line: value.replace(/\s+/g, " ").trim().slice(-180) || "The runtime could not be prepared.",
  };
}

/**
 * Ordered install. The first failed fact is the cause. A later retry is safe.
 */
function installChain(facts) {
  const steps = [
    ["python", facts?.python, "no-python"],
    ["venv", facts?.venv, "no-python"],
    ["pip", facts?.pip, "no-pip"],
    ["packages", facts?.packages, "import-failed"],
    ["import", facts?.imported, "import-failed"],
    ["weights", facts?.weights, "downloading"],
    ["worker", facts?.worker, "model-failed"],
  ];
  for (const [step, ok, cause] of steps) {
    if (!ok) return { ok: false, step, cause, retry: true };
  }
  return { ok: true, step: "ready", cause: "ok", retry: false };
}

/**
 * Replace (or first place) the standalone runtime from a resolved plan, and keep it only when `python --version`
 * answers the resolved version: otherwise the previous copy is put back and a notice says so. Download, extract and run
 * are injected so a test never touches the network. `{ state: UPDATED | KEPT | FAILED | NOTICE, reason, notice }`.
 * input: { plan, runtimeDir, root, resolver?, download(spec), extract(file, dest), run(cmd, args), exists?, log? }
 */
async function updateStandalone(input = {}) {
  const resolver = input.resolver || require("./pin-resolver.cjs");
  const spec = input.plan && input.plan.spec;
  if (!spec) return { state: "NOTICE", reason: "nothing to install", notice: null };
  const exists = input.exists || fs.existsSync;
  const dest = path.join(input.runtimeDir, "FRIDAY_Python");
  const previous = `${dest}.previous`;
  const hadOld = exists(dest);
  const before = input.plan.installed || null;
  const exe = interpreterPath(input.runtimeDir);
  const outcome = await resolver.withRollback(CHOICE.id, {
    root: input.root,
    version: spec.version,
    ...(before ? { previous: before.pythonVersion } : {}),
    ...(input.log ? { log: input.log } : {}),
    apply: async () => {
      if (hadOld) {
        fs.rmSync(previous, { recursive: true, force: true });
        fs.renameSync(dest, previous);
      }
      const file = await input.download(spec);
      if (!file) throw new Error("the download gave no file");
      await input.extract(file, dest);
    },
    health: async () => {
      const out = String(await input.run(exe, ["--version"]));
      const got = /Python\s+(\d+\.\d+\.\d+)/.exec(out);
      if (!got || got[1] !== spec.version)
        return { ok: false, reason: `python --version said "${out.trim().slice(0, 60)}"` };
      // Interpreters built on this copy (a venv) must still start on it.
      for (const other of input.alsoCheck || []) {
        try {
          await input.run(other, ["--version"]);
        } catch (error) {
          return {
            ok: false,
            reason: `${path.basename(String(other))} no longer starts (${String(error?.message || error).slice(0, 60)})`,
          };
        }
      }
      return { ok: true, reason: "" };
    },
    restore: async () => {
      fs.rmSync(dest, { recursive: true, force: true });
      if (hadOld) fs.renameSync(previous, dest);
    },
  });
  if (outcome.state === "UPDATED") {
    resolver.recordInstall(
      CHOICE.id,
      {
        version: spec.tag,
        sha256: spec.sha256,
        path: exe,
        url: spec.url,
        digestSource: spec.digestSource,
        ...(before
          ? { previous: { version: before.version, sha256: before.sha256, path: before.path } }
          : {}),
      },
      { root: input.root },
    );
    fs.rmSync(previous, { recursive: true, force: true });
  }
  return outcome;
}

/**
 * Check an installed standalone runtime against its official source and bring it current. Only the installed minor is
 * asked for, so a venv built on it keeps working (a newer minor is taken on a fresh install, never over a venv).
 * Nothing installed is `NONE`; current, offline or unanswered is `CURRENT` (with the notice); otherwise the outcome of
 * `updateStandalone`. Never throws. input: as `resolveStandalone` and `updateStandalone`, plus `alsoCheck` (executables
 * that must still answer `--version` on the new copy).
 */
async function refreshStandalone(input = {}) {
  const resolver = input.resolver || require("./pin-resolver.cjs");
  try {
    let installed = installedOf(input, resolver);
    // A copy installed before stamps existed has no record: its own `--version` names it, and any release is newer.
    const exists = input.exists || fs.existsSync;
    const exe = interpreterPath(input.runtimeDir);
    if (!installed && typeof input.run === "function" && exists(exe)) {
      const said = /Python\s+(\d+\.\d+\.\d+)/.exec(String(await input.run(exe, ["--version"])));
      if (said) {
        installed = { version: "0", pythonVersion: said[1], minor: minorOf(said[1]), path: exe };
      }
    }
    if (!installed) return { state: "NONE", notice: null };
    const policy = {
      ...(input.policy || loadPolicy({ root: input.root })),
      pythonPrefer: [installed.minor],
    };
    const plan = await resolveStandalone({ ...input, resolver, policy, installed });
    if (plan.action !== "update" || !plan.spec) return { state: "CURRENT", notice: plan.notice };
    const out = await updateStandalone({ ...input, resolver, plan });
    return { ...out, version: plan.spec.version };
  } catch (error) {
    return {
      state: "CURRENT",
      notice: `Python runtime not re-checked (${String(error?.message || error).slice(0, 80)})`,
    };
  }
}

/**
 * Create the managed venv from the interpreter already placed under the runtime folder (`minor` names the folder).
 * Run is injected so a test never touches the machine.
 */
async function materialise(input) {
  const runtimeDir = input.runtimeDir;
  const platform = input.platform || "win32";
  const exists = input.exists || (() => false);
  const onLine = input.onLine || (() => {});
  const minor = input.minor || "";
  const exe = venvExe(runtimeDir, platform, minor);
  if (exists(exe)) return { exe, prefix: [], via: "venv" };
  let base = interpreterPath(runtimeDir);
  if (!exists(base) && input.resourcesRoots) {
    const bundled = require("./bundled-runtime.cjs");
    const landed = bundled.materialise({
      resourcesRoots: input.resourcesRoots,
      runtimeRoot: runtimeDir,
      ids: ["python-embed", "get-pip"],
      prove: false,
      run: (cmd, args) => input.run(cmd, args),
    });
    const file = landed.tools && landed.tools["python-embed"] && landed.tools["python-embed"].file;
    if (file) base = file;
  }
  if (!exists(base)) return null;
  const envDir = path.join(runtimeDir, venvDirName(minor));
  onLine(`creating a managed runtime at ${envDir}`);
  await input.run(base, ["-m", "venv", windowsLongPath(envDir, platform)]);
  if (!exists(exe)) return null;
  const cache = input.wheelCache || "";
  const upgrade = await guardedPipArgs({
    exe,
    packages: ["pip"],
    cacheDir: cache,
    root: input.root || "",
    ...(input.guard ? { guard: input.guard } : {}),
  });
  if (upgrade.args?.length) await input.run(exe, upgrade.args);
  else if (!upgrade.args) onLine(`pip was not upgraded: ${upgrade.reason}`);
  return { exe, prefix: [], via: "standalone" };
}

module.exports = {
  CHOICE,
  loadPolicy,
  installedMinor,
  preferredMinors,
  specFor,
  pythonVersionOf,
  resolveStandalone,
  updateStandalone,
  refreshStandalone,
  windowsLongPath,
  interpreterPath,
  venvExe,
  venvDirName,
  pipArgs,
  guardedPipArgs,
  classifyBootstrapError,
  installChain,
  materialise,
};
