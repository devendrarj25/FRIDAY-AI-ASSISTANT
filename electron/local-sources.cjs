/**
 * FRIDAY · locally built assets
 *
 * A CMD build leaves a `friday-bundle.json` next to its files. This module finds those folders and says which pinned
 * model a bundle can serve, so the installed app uses what a build on this PC already holds before it downloads
 * anything. The order of the download chain is: a local bundle, then the official upstream. It never writes, moves or
 * deletes: the copy itself is `model-download.cjs`.
 *
 * Where a bundle is looked for, in this order (a folder counts only when it holds a bundle that
 * `build-bundle.cjs` reads and validates):
 *   1. `install-source`  the folder Setup was started from (`InstallSourceDir` under HKCU\Software\FRIDAY, or under
 *                        HKCU\Software\FRIDAY Test for the Test channel: the running channel's key first, then the other)
 *   2. `installers`      `<root>/installer/installers/<app version>`, then the newest other version
 *   3. `release`         `<root>/release`, only when the root is a checkout (package.json name is friday)
 *   4. `portable`        the folder of the portable EXE
 *   5. `build-root`      each recorded build root (`staged-assets.cjs`), the root itself or its `release` folder
 * Paths are compared case-insensitively after their real path, so one folder is listed once.
 *
 * Off with `FRIDAY_LOCAL_BUNDLES=0` or the setting `install.useLocalBuilds` (stored as the toggle
 * `installUseLocalBuilds`, default on). A model is usable only when the bundle lists exactly the files of the config
 * pin with the pin's size and SHA-256 (`pinWins`), and the files on disk match the bundle (`bundleFilesMatch`). The
 * config pins always win over what a bundle says.
 */
"use strict";

const nodeFs = require("node:fs");
const nodePath = require("node:path");
const bundleLib = require("./build-bundle.cjs");
const { isLocalPath } = require("./staged-assets.cjs");

const ENV_OFF = "FRIDAY_LOCAL_BUNDLES";
const SETTING_TOGGLE = "installUseLocalBuilds";
const REGISTRY_KEY = "HKCU\\Software\\FRIDAY";
const REGISTRY_KEY_TEST = "HKCU\\Software\\FRIDAY Test";
const REGISTRY_VALUE = "InstallSourceDir";
const LOCAL_LABEL = "local build";
const PRODUCT_PACKAGE = "friday";

const key = (value) => nodePath.resolve(String(value)).toLowerCase();

function realOf(fs, dir) {
  try {
    const real = fs.realpathSync.native || fs.realpathSync;
    return real(dir);
  } catch {
    return nodePath.resolve(dir);
  }
}

function isDir(fs, dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The value of one HKCU registry string, or null. Windows only; tests inject their own reader. It never spawns on the
 * calling thread: it answers from the last read and starts one background read for a value never asked for
 * (`electron/registry-read.cjs`). `discoverLocalBundlesAsync` awaits the reads first.
 */
function defaultReadRegistry(keyPath, name, { platform = process.platform } = {}) {
  return require("./registry-read.cjs").peekRegistryString(keyPath, name, { platform });
}

/** The stored setting: the toggle `installUseLocalBuilds` in `<root>/config/friday-preferences.json`. Default true. */
function settingOn(root, fs = nodeFs) {
  if (!root) return true;
  try {
    const raw = JSON.parse(
      fs.readFileSync(nodePath.join(root, "config", "friday-preferences.json"), "utf8"),
    );
    return raw?.toggles?.[SETTING_TOGGLE] !== false;
  } catch {
    return true;
  }
}

/**
 * Is local discovery on? `FRIDAY_LOCAL_BUNDLES=0` and `install.useLocalBuilds=false` turn it off. The caller may pass
 * the setting as `useLocalBuilds` (a boolean); without it the stored preferences file under `root` is read.
 */
function enabled(root, { env = process.env, useLocalBuilds, fs = nodeFs } = {}) {
  if (String(env?.[ENV_OFF] ?? "1").trim() === "0") return false;
  if (typeof useLocalBuilds === "boolean") return useLocalBuilds;
  return settingOn(root, fs);
}

/** Dotted numbers compared part by part, newest first. A name that is not a version sorts last. */
function newestFirst(a, b) {
  const num = (v) => (/^\d+(\.\d+)*$/.test(v) ? v.split(".").map(Number) : null);
  const [x, y] = [num(a), num(b)];
  if (!x || !y) return x ? -1 : y ? 1 : a < b ? 1 : -1;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function isCheckout(root, fs) {
  try {
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(root, "package.json"), "utf8"));
    return pkg?.name === PRODUCT_PACKAGE;
  } catch {
    return false;
  }
}

/** Is this the Test channel? `opts.testChannel` (a boolean) wins; otherwise the running build's own channel. */
function testChannel(opts) {
  if (typeof opts.testChannel === "boolean") return opts.testChannel;
  try {
    return require("./build-channel.cjs").isTest() === true;
  } catch {
    return false;
  }
}

/** The folders to look in, in order, each with its origin. Existence is not checked here. */
function candidateFolders(root, opts, fs) {
  const env = opts.env || process.env;
  const out = [];
  // An external source (registry value, portable folder, recorded build root) must be an absolute local path: a
  // relative one would resolve against whatever the working folder is, and a UNC share or device path would open a
  // network connection. A folder derived from the FRIDAY folder (`installers`, `release`) is joined onto that root.
  const add = (origin, dir, { derived = false } = {}) => {
    if (typeof dir !== "string" || !dir.trim()) return;
    const value = dir.trim();
    if (derived ? /^[\\/]{2}/.test(value) || value.includes("\0") : !isLocalPath(value)) return;
    out.push({ origin, dir: nodePath.resolve(value) });
  };
  const read = opts.readRegistry || ((k, n) => defaultReadRegistry(k, n));
  const keys = testChannel(opts)
    ? [REGISTRY_KEY_TEST, REGISTRY_KEY]
    : [REGISTRY_KEY, REGISTRY_KEY_TEST];
  for (const registryKey of keys) {
    try {
      add("install-source", read(registryKey, REGISTRY_VALUE));
    } catch {
      /* an unreadable registry is no source */
    }
  }
  if (root) {
    const base = nodePath.join(root, "installer", "installers");
    let names = [];
    try {
      names = fs.readdirSync(base).filter((name) => isDir(fs, nodePath.join(base, name)));
    } catch {
      names = [];
    }
    const wanted = opts.appVersion ? String(opts.appVersion) : "";
    const first = names.filter((name) => wanted && name.toLowerCase() === wanted.toLowerCase());
    const rest = names.filter((name) => !first.includes(name)).sort(newestFirst);
    for (const name of [...first, ...rest])
      add("installers", nodePath.join(base, name), { derived: true });
    if (isCheckout(root, fs)) add("release", nodePath.join(root, "release"), { derived: true });
  }
  add("portable", opts.portableDir === undefined ? env.PORTABLE_EXECUTABLE_DIR : opts.portableDir);
  let roots = [];
  try {
    roots = (opts.readBuildRoots || (() => require("./staged-assets.cjs").readBuildRoots(env)))();
  } catch {
    roots = [];
  }
  for (const build of Array.isArray(roots) ? roots : []) {
    if (!build?.root) continue;
    add("build-root", build.root);
    add("build-root", nodePath.join(build.root, "release"));
  }
  return out;
}

/**
 * Every folder that holds a parseable `friday-bundle.json`, in the order above, each real folder once.
 * Returns `[{ origin, dir, bundle }]`. Never throws; off (setting or env) returns `[]`.
 * Options (all injectable): `env`, `readRegistry(keyPath, name)`, `portableDir`, `fs`, `appVersion`, `useLocalBuilds`,
 * `readBuildRoots()`.
 */
function discoverLocalBundles(root, opts = {}) {
  const fs = opts.fs || nodeFs;
  try {
    if (!enabled(root, { env: opts.env, useLocalBuilds: opts.useLocalBuilds, fs })) return [];
    const seen = new Set();
    const found = [];
    for (const { origin, dir } of candidateFolders(root, opts, fs)) {
      if (!isDir(fs, dir)) continue;
      const real = realOf(fs, dir);
      if (seen.has(key(real))) continue;
      const bundle = bundleLib.read(nodePath.join(dir, bundleLib.FILE_NAME), { fs });
      if (!bundle) continue;
      seen.add(key(real));
      found.push({ origin, dir, bundle });
    }
    return found;
  } catch {
    return [];
  }
}

/**
 * `discoverLocalBundles` with the registry read awaited first, so the first answer already holds the install-source
 * folder and nothing blocks the main loop. `opts.readRegistry` still wins when given.
 */
async function discoverLocalBundlesAsync(root, opts = {}) {
  if (opts.readRegistry) return discoverLocalBundles(root, opts);
  const registry = require("./registry-read.cjs");
  const platform = opts.platform || process.platform;
  const values = new Map();
  await Promise.all(
    [REGISTRY_KEY, REGISTRY_KEY_TEST].map(async (k) =>
      values.set(k, await registry.readRegistryStringAsync(k, REGISTRY_VALUE, { platform })),
    ),
  );
  return discoverLocalBundles(root, { ...opts, readRegistry: (k) => values.get(k) ?? null });
}

/**
 * The folders a bundle's relative paths can start from: the bundle folder, its parent (a `release` folder sits in
 * its checkout) and, for a folder placed as `<root>/installer/installers/<version>` (what Setup records as
 * `InstallSourceDir` after the build is placed), the FRIDAY root three levels up, whatever the origin says.
 */
function isPlacedSetupFolder(dir) {
  const parts = nodePath
    .resolve(dir)
    .split(/[\\/]+/)
    .filter(Boolean);
  const n = parts.length;
  return (
    n >= 3 &&
    parts[n - 2].toLowerCase() === "installers" &&
    parts[n - 3].toLowerCase() === "installer"
  );
}

function baseRootsOf(entry) {
  const out = [entry.dir, nodePath.dirname(entry.dir)];
  if (entry.origin === "installers" || isPlacedSetupFolder(entry.dir))
    out.push(nodePath.resolve(entry.dir, "..", "..", ".."));
  const seen = new Set();
  return out.filter((dir) => !seen.has(key(dir)) && seen.add(key(dir)));
}

const lastSegment = (dir) => String(dir).split("/").filter(Boolean).pop() || "";

function sizeIs(fs, file, bytes) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size === bytes;
  } catch {
    return false;
  }
}

const insideOf = (base, full) => {
  const rel = nodePath.relative(base, full);
  return rel !== "" && !rel.startsWith("..") && !nodePath.isAbsolute(rel);
};

/**
 * Which local bundle can serve the pinned model `modelId`, or null.
 *
 * `pinFiles` is the config pin as `[{ path, bytes, sha256 }]` (or `{ files }`).
 *
 * A bundle model is usable only when `pinWins` is true (exactly the pinned files, same size and SHA-256), its files
 * are on disk with the listed size and, with `deep` (default), `bundleFilesMatch` says the SHA-256 of every file
 * matches too. `deep: false` skips the hash pass here: the copy then holds every file to the pinned SHA-256 while it
 * streams, so a main process is not blocked for a multi-GB hash. A model folder that is the install root's own is never
 * a source (it is already in place).
 *
 * Returns `{ origin, dir, via: "models", files: [{ name, bytes, sha256, parts: [{ path, bytes }] }] }`.
 */
function planLocalModel({ bundles, installRoot, modelId, pinFiles, deep = true, fs = nodeFs }) {
  const pinned = Array.isArray(pinFiles) ? pinFiles : pinFiles?.files;
  if (!modelId || !Array.isArray(pinned) || !pinned.length || !Array.isArray(bundles)) return null;
  const home = installRoot ? key(realOf(fs, installRoot)) : "";
  for (const entry of bundles) {
    const model = (entry.bundle.models || []).find(
      (m) => lastSegment(m.dir).toLowerCase() === String(modelId).toLowerCase(),
    );
    if (!model || !bundleLib.pinWins(model, { files: pinned })) continue;
    for (const base of baseRootsOf(entry)) {
      if (home && key(realOf(fs, base)) === home) continue;
      const folder = nodePath.resolve(base, ...model.dir.split("/"));
      if (!insideOf(nodePath.resolve(base), folder)) continue;
      const present = model.files.every((f) =>
        sizeIs(fs, nodePath.resolve(folder, ...f.path.split("/")), f.bytes),
      );
      if (!present) continue;
      if (deep) {
        const single = { ...entry.bundle, models: [model] };
        if (
          !bundleLib.bundleFilesMatch(entry.dir, single, {
            scope: "models",
            modelsRoot: base,
            fs,
          }).ok
        )
          continue;
      }
      return {
        origin: entry.origin,
        dir: entry.dir,
        via: "models",
        files: model.files.map((f) => ({
          name: f.path,
          bytes: f.bytes,
          sha256: f.sha256.toLowerCase(),
          parts: [{ path: nodePath.resolve(folder, ...f.path.split("/")), bytes: f.bytes }],
        })),
      };
    }
  }
  return null;
}

/**
 * Which local bundle holds one FRIDAY Core file (`models/friday-core/<disk>` in a bundle model), or null. `file` is the
 * manifest entry `{ disk, bytes, sha256 }`. Returns `{ origin, dir, via, parts: [{ path, bytes }] }`.
 */
function planLocalCoreFile({ bundles, installRoot, file, fs = nodeFs }) {
  if (!Array.isArray(bundles) || !file?.disk || !/^[0-9a-f]{64}$/.test(String(file.sha256)))
    return null;
  const home = installRoot ? key(realOf(fs, installRoot)) : "";
  for (const entry of bundles) {
    for (const base of baseRootsOf(entry)) {
      if (home && key(realOf(fs, base)) === home) continue;
      for (const model of entry.bundle.models || []) {
        if (lastSegment(model.dir) !== "friday-core") continue;
        const row = model.files.find((f) => f.path === file.disk);
        if (!row || row.bytes !== file.bytes || row.sha256.toLowerCase() !== file.sha256) continue;
        const full = nodePath.resolve(base, ...model.dir.split("/"), file.disk);
        if (insideOf(nodePath.resolve(base), full) && sizeIs(fs, full, file.bytes))
          return {
            origin: entry.origin,
            dir: entry.dir,
            via: "models",
            parts: [{ path: full, bytes: file.bytes }],
          };
      }
    }
  }
  return null;
}

function isFile(fs, file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

module.exports = {
  ENV_OFF,
  SETTING_TOGGLE,
  LOCAL_LABEL,
  defaultReadRegistry,
  enabled,
  discoverLocalBundles,
  discoverLocalBundlesAsync,
  baseRootsOf,
  planLocalModel,
  planLocalCoreFile,
};
