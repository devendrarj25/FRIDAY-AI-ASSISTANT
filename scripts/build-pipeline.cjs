#!/usr/bin/env node
/**
 * FRIDAY — one Windows build recipe.
 *
 * The CMD pack, FRIDAY Release, and FRIDAY Test Build call this file.
 * They differ only by the options below: channel, version stamp, targets,
 * signing, and whether a later job publishes. The phase order does not.
 *
 *   node scripts/build-pipeline.cjs --channel production
 *   node scripts/build-pipeline.cjs --channel test --version 1.0.1.2-test.1 --targets portable
 *   node scripts/build-pipeline.cjs --plan
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");
const layout = require("../electron/runtime-layout.cjs");
const stage = require("./stage-toolchain.cjs");
const setupNotices = require("./setup-notices.cjs");
const categories = require("./setup-categories.cjs");
const readiness = require("./setup-readiness.cjs");
const buildGate = require("./build-gate.cjs");
const verifiedStamp = require("./verified-stamp.cjs");
const consoleTable = require("./console-table.cjs");
const runStateLib = require("./run-state.cjs");
const { PREFIX } = require("./console-table.cjs");

const { formatBytes } = consoleTable;

const ROOT = path.resolve(__dirname, "..");

const PHASES = [
  "prepare-environment",
  "verify-versions",
  "stage-toolchain",
  "build-renderer",
  "package",
  "packaged-requires",
  "sign-hook",
  "manifest",
  "verify-artifacts",
  "verify-boot",
  "readiness",
  "packaged-self-check",
  "installer-smoke",
];

/** Command lines in phase order. Callers do not repeat this list. */
const PHASE_COMMANDS = {
  "prepare-environment": [
    // A local build (cmd, npm) runs the real setup once and ONE doctor pass (parts 1 and 2 of build-windows.cmd, or
    // here for npm) and then only the engines gate. Everything below the next line is the hosted-CI and other-caller
    // path, unchanged: it keeps its own commands, in its own order.
    "scripts/setup-windows.ps1",
    "scripts/doctor.cjs --once",
    "scripts/setup-windows.ps1 -ToolchainOnly",
    "scripts/check-engines.cjs",
    "scripts/prefetch-models.cjs --plan --delta",
    "npm ci --no-audit --no-fund",
    "scripts/ensure-electron.cjs",
    // The agent tools need no Python, so they come first; the Python setup then runs every phase in the owner's order.
    "scripts/prefetch-toolkit.cjs",
    "scripts/setup-python.cjs",
    "scripts/init-runtime.cjs",
    "scripts/check-environment.cjs --fix --summary",
    "scripts/env-registry.cjs repair",
  ],
  // canonical friday-version.json is the single truth
  "verify-versions": [
    "scripts/release-engine.cjs heal",
    "scripts/release-engine.cjs verify",
    "scripts/verify-deps.cjs",
  ],
  "stage-toolchain": ["scripts/stage-toolchain.cjs"],
  "build-renderer": ["npm run build:desktop"],
  package: ["scripts/builtins-manifest.cjs", "scripts/electron-pack.cjs"],
  "packaged-requires": ["scripts/packaged-requires.cjs"],
  "sign-hook": ["scripts/sign-windows.ps1"],
  manifest: ["scripts/release-manifest.cjs"],
  "verify-artifacts": ["scripts/verify-build.cjs", "scripts/builtins-manifest.cjs"],
  "verify-boot": ["scripts/verify-boot.cjs"],
  readiness: ["scripts/readiness-test.cjs --pack"],
  "packaged-self-check": [
    "python.exe get-pip.py",
    "python.exe -m pip --version",
    "python.exe -c import sys",
    "whisper-cli -h",
    "electron/friday-mcp.cjs initialize",
  ],
  "installer-smoke": ["scripts/windows-installer-smoke.ps1"],
};

const GITHUB_ASSET_LIMIT = 2147483648;

/** Node retries EBUSY, EPERM, EMFILE, ENFILE, and ENOTEMPTY. No second remover. */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

function removeTree(target) {
  fs.rmSync(target, REMOVE_OPTIONS);
}

/**
 * The longer budget of the two output folders (about 15 s of linear back-off: 200 ms x 1..12 = 15.6 s): an antivirus scan
 * or Explorer holds the freshly written installers of the last build for several seconds, which is no reason to stop.
 */
const REMOVE_PATIENT_OPTIONS = { recursive: true, force: true, maxRetries: 12, retryDelay: 200 };

function removeTreePatiently(target) {
  fs.rmSync(target, REMOVE_PATIENT_OPTIONS);
}

/** The package targets electron-pack understands: the NSIS installer, the portable EXE, or the unpacked folder only. */
const PACKAGE_TARGETS = ["nsis", "portable", "dir"];

function parseArgs(argv) {
  const options = {
    channel: "production",
    version: "",
    targets: ["nsis", "portable"],
    sign: "auto",
    publish: false,
    from: PHASES[0],
    through: PHASES[PHASES.length - 1],
    report: path.join(ROOT, "release", "build-report.json"),
    planOnly: false,
    offline: false,
    caller: "node",
    ref: "",
    commit: "",
    releaseType: "",
    strict: false,
    installerSmokeElsewhere: false,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--plan") options.planOnly = true;
    else if (arg === "--offline") options.offline = true;
    else if (arg === "--strict") options.strict = true;
    else if (arg === "--installer-smoke-elsewhere") options.installerSmokeElsewhere = true;
    else if (arg === "--publish") options.publish = true;
    else if (arg === "--channel") options.channel = String(args[++i] || "");
    else if (arg === "--version") options.version = String(args[++i] || "");
    else if (arg === "--targets") {
      options.targets = String(args[++i] || "")
        .split(/[,\s]+/)
        .filter(Boolean);
    } else if (arg === "--from") options.from = String(args[++i] || "");
    else if (arg === "--through") options.through = String(args[++i] || "");
    else if (arg === "--report") options.report = path.resolve(String(args[++i] || ""));
    else if (arg === "--caller") options.caller = String(args[++i] || "");
    else if (arg === "--sign") options.sign = String(args[++i] || "auto");
    else if (arg === "--ref") options.ref = String(args[++i] || "");
    else if (arg === "--commit") options.commit = String(args[++i] || "");
    else if (arg === "--release-type") options.releaseType = String(args[++i] || "");
    else if (arg === "dir" || arg === "nsis" || arg === "portable") {
      options.targets = [arg];
    } else if (arg === "--dir") options.targets = ["dir"];
    else throw new Error(`unknown build option: ${arg}`);
  }
  if (options.channel !== "production" && options.channel !== "test") {
    throw new Error(`channel must be production or test (got ${options.channel})`);
  }
  if (!options.targets.length) throw new Error("at least one package target is required");
  const unknown = options.targets.filter((target) => !PACKAGE_TARGETS.includes(target));
  if (unknown.length) {
    throw new Error(
      `unknown package target ${unknown.map((target) => `"${target}"`).join(", ")}: use ${PACKAGE_TARGETS.join(", ")}`,
    );
  }
  options.targets = [...new Set(options.targets)];
  if (process.env.FRIDAY_OFFLINE === "1") options.offline = true;
  return options;
}

/**
 * What verify-build checks for these targets. The strictest reading wins: an installer is verified whenever nsis is a
 * target, so `dir,nsis` is never verified as an unpacked folder only; `dir` alone verifies the folder.
 */
function verifyModeFor(targets) {
  const list = Array.isArray(targets) ? targets : [];
  const nsis = list.includes("nsis");
  const portable = list.includes("portable");
  if (nsis && portable) return "all";
  if (nsis) return "nsis";
  if (portable) return "portable";
  return "dir";
}

function selectedPhases(options) {
  const start = PHASES.indexOf(options.from);
  const end = PHASES.indexOf(options.through);
  if (start < 0 || end < 0 || end < start) {
    throw new Error(`phase range ${options.from}..${options.through} is not in the pipeline`);
  }
  return PHASES.slice(start, end + 1);
}

function commandsFor(phases = PHASES) {
  return phases.flatMap((phase) => PHASE_COMMANDS[phase] || []);
}

function installerBounds(manifest) {
  const plan = stage.stagePlan(manifest);
  const floor = Math.floor(plan.sum * 0.7);
  // The wheelhouse (offline Python wheels) is a second tier beside the toolchain budget.
  const wheelhouseBudget = Number(manifest.wheelhouse?.budgetBytes) || 0;
  const ceiling = Math.min(
    GITHUB_ASSET_LIMIT - 1,
    Number(manifest.budgetBytes) + wheelhouseBudget + 800 * 1024 * 1024,
  );
  return {
    floor,
    ceiling,
    sum: plan.sum,
    budget: Number(manifest.budgetBytes) || 0,
    assetLimit: GITHUB_ASSET_LIMIT,
  };
}

function readManifest(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, "config", "toolchain-manifest.json"), "utf8"));
}

/**
 * The manifest with every pack resolved (version, url, bytes, sha256), the same record the stage wrote: the copy that
 * ships beside the staged packs, else the one under the data root. The committed manifest alone carries no sizes, so
 * the size floor and the pack checks would read 0 from it. Never throws; an unresolved manifest comes back as is.
 */
function resolvedManifest(root = ROOT, deps = {}) {
  const raw = readManifest(root);
  const read = (file) => {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      return data && data.schema === 1 && data.packs && typeof data.packs === "object"
        ? data
        : null;
    } catch {
      return null;
    }
  };
  let record = read(
    path.join(root, "release", "win-unpacked", "resources", "toolchain", "toolchain-packs.json"),
  );
  if (!record) {
    try {
      const home =
        deps.home || require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
      record = stage.readRecord({ root: home });
    } catch {
      record = null;
    }
  }
  if (!record) return raw;
  return require("./electron-module.cjs").load("toolchain-pack.cjs").overlayRecord(raw, record);
}

/**
 * What the packed app carries under resources/toolchain and resources/speech must be exactly the plan: a pack id the
 * manifest does not know (a leftover of an older build, a model weight dropped there by hand) would ship inside the EXE,
 * and a pack.bin whose size differs from the manifest is a cut or swapped file. The offline wheelhouse is the one
 * extra folder, and only while it is switched on. Pure: the folder is read through `fsImpl`.
 */
function packLayoutProblems({
  resourcesDir,
  plan,
  manifest,
  env = process.env,
  fsImpl = fs,
  checkSha = false,
}) {
  const errors = [];
  const wheelhouseOn = Boolean(manifest?.wheelhouse) && String(env.FRIDAY_WHEELHOUSE || "") !== "0";
  for (const dest of ["toolchain", "speech"]) {
    const known = new Map(
      plan.packs.filter((pack) => pack.dest === dest).map((pack) => [pack.id, pack]),
    );
    let names = [];
    try {
      // Folders only: a tracked file beside the packs (LICENSE-NOTICES.txt) ships on purpose, and a link is not a pack
      // (the same rule as pruneStaged in scripts/stage-toolchain.cjs).
      names = fsImpl
        .readdirSync(path.join(resourcesDir, dest), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      continue; // a missing folder is reported pack by pack by the caller
    }
    for (const name of names) {
      if (known.has(name)) {
        const file = path.join(resourcesDir, dest, name, "pack.bin");
        let bytes = -1;
        try {
          bytes = fsImpl.statSync(file).size;
        } catch {
          continue; // a missing pack.bin is reported by the caller
        }
        const want = known.get(name).bytes;
        if (want && bytes !== want) {
          errors.push(
            `${dest}/${name}/pack.bin is ${bytes} bytes, the manifest pins ${want} — the pack is cut or was swapped; refusing it inside the EXE`,
          );
        } else if (checkSha && known.get(name).sha256) {
          // Streamed in 1 MiB pieces; a pack the source published no digest for (first seen) has nothing to compare.
          const got = fileSha256(file, fsImpl);
          if (got !== String(known.get(name).sha256).toLowerCase()) {
            errors.push(
              `${dest}/${name}/pack.bin has SHA-256 ${String(got).slice(0, 12)}, the toolchain record has ${String(known.get(name).sha256).slice(0, 12)} — the pack was changed after staging; refusing it inside the EXE`,
            );
          }
        }
      } else if (!(dest === "toolchain" && name === "wheelhouse" && wheelhouseOn)) {
        errors.push(
          `${dest}/${name} is not a pack of the plan (config/toolchain-manifest.json) — it would ship inside the EXE; remove it from resources/${dest} and build again`,
        );
      }
    }
  }
  return errors;
}

/**
 * The installer and the portable EXE of one version, by their exact names (`FRIDAY-Setup-<v>.exe`,
 * `FRIDAY-Test-Setup-<v>.exe`, `FRIDAY-Portable-<v>.exe`); null for a file that is not there. Another version's file
 * (a release/ that was not cleaned by `--from package`) is never returned.
 */
function releaseArtifacts(releaseDir, version) {
  let names = [];
  try {
    names = fs.readdirSync(releaseDir);
  } catch {
    names = [];
  }
  const exact = (candidates) => candidates.find((name) => names.includes(name)) || null;
  return {
    setup: exact([`FRIDAY-Setup-${version}.exe`, `FRIDAY-Test-Setup-${version}.exe`]),
    portable: exact([`FRIDAY-Portable-${version}.exe`]),
  };
}

/** The version the artifacts of this run are named by: the canonical identity, as electron-pack names them. */
function artifactVersion(root, options = {}) {
  try {
    const identity = require("./release-engine.cjs").readCanonicalIdentity({ root });
    if (identity && identity.releaseVersion) return identity.releaseVersion;
  } catch {
    /* fall through to the version the run was given */
  }
  return options.version || "";
}

/**
 * A Setup or Portable file below the toolchain floor means staging did not
 * land. A file at or above the ceiling cannot be a GitHub release asset.
 */
function assertPackagedLayout({
  releaseDir,
  manifest,
  targets = ["nsis", "portable"],
  env = process.env,
  wheels,
  version = "",
  checkSha = false,
}) {
  const plan = stage.stagePlan(manifest);
  const bounds = installerBounds(manifest);
  const errors = [];
  const unpacked = path.join(releaseDir, "win-unpacked");
  for (const pack of plan.packs) {
    const file = path.join(unpacked, "resources", ...layout.packRelative(pack.id).split("/"));
    if (!fs.existsSync(file)) {
      errors.push(
        `${pack.id} is missing at ${file} — toolchain staging did not land inside the app; refusing a small EXE`,
      );
    }
  }
  errors.push(
    ...packLayoutProblems({
      resourcesDir: path.join(unpacked, "resources"),
      plan,
      manifest,
      env,
      checkSha,
    }),
  );
  // The offline Python wheelhouse is part of every build unless FRIDAY_WHEELHOUSE=0 switched it off.
  if (manifest.wheelhouse && String(env.FRIDAY_WHEELHOUSE || "") !== "0") {
    const wheelhouse = require("./wheelhouse.cjs");
    const file = path.join(unpacked, "resources", ...wheelhouse.DEST.split("/"), "pack.bin");
    if (!fs.existsSync(file)) {
      errors.push(
        `the Python wheelhouse is missing at ${file} — wheelhouse staging did not land inside the app (FRIDAY_WHEELHOUSE=0 builds without it)`,
      );
    } else if (Array.isArray(wheels)) {
      for (const problem of wheelhouse.verifyWheelhouseZip(file, wheels)) {
        errors.push(`wheelhouse ${problem}`);
      }
    }
  }
  const names = fs.existsSync(releaseDir) ? fs.readdirSync(releaseDir) : [];
  const wantSetup = targets.includes("nsis");
  const wantPortable = targets.includes("portable");
  // The EXEs of THIS version by their exact names: a release/ that was not cleaned (--from package) may still hold an
  // older build's installer, which must never be the one that is measured.
  const found = version
    ? releaseArtifacts(releaseDir, version)
    : {
        setup: names.find((name) => /Setup-.+\.exe$/i.test(name)),
        portable: names.find((name) => /Portable-.+\.exe$/i.test(name)),
      };
  const { setup, portable } = found;
  const check = (label, name) => {
    if (!name) {
      errors.push(`${label} EXE is missing — refusing a small EXE`);
      return;
    }
    const bytes = fs.statSync(path.join(releaseDir, name)).size;
    if (bytes < bounds.floor) {
      errors.push(
        `${label} ${name} is ${bytes} bytes, below the toolchain floor ${bounds.floor} — staging did not produce a full build`,
      );
    }
    if (bytes > bounds.ceiling) {
      errors.push(
        `${label} ${name} is ${bytes} bytes, above the ceiling ${bounds.ceiling} (GitHub asset limit ${bounds.assetLimit})`,
      );
    }
  };
  if (wantSetup) check("Setup", setup);
  if (wantPortable) check("Portable", portable);
  if (errors.length) {
    const error = new Error(errors.join("\n"));
    error.errors = errors;
    throw error;
  }
  return { ok: true, bounds, setup: setup || null, portable: portable || null };
}

/** The wheels the lock pins, for the content check of the packed wheelhouse; undefined when it is switched off. */
function lockedWheels(root, manifest, env = process.env) {
  if (!manifest.wheelhouse || String(env.FRIDAY_WHEELHOUSE || "") === "0") return undefined;
  const wheelhouse = require("./wheelhouse.cjs");
  const lock = wheelhouse.readLock(path.join(root, manifest.wheelhouse.lock));
  return Array.isArray(lock.wheels) ? lock.wheels : [];
}

/**
 * Writes resources/builtins.json (scripts/builtins-manifest.cjs) from the checkout trees that electron-builder is
 * about to copy, so the installer and the portable EXE carry it. The generator needs electron/capabilities.cjs, which
 * lives inside app.asar once packed, so it runs here and verify-artifacts then proves it against the real pack.
 */
function writeBuiltins({ root = ROOT, outFile, version } = {}) {
  const out = outFile || path.join(root, "resources", "builtins.json");
  return require("./builtins-manifest.cjs").write(
    root,
    out,
    version ? { release: version } : undefined,
  );
}

/**
 * What this build is made from (electron/update-record.cjs): resources/build-info.json before packing, so the installer
 * and the portable EXE carry it, and release/build-info.json after packing, with the Setup installer's SHA-256 (the
 * packaged copy cannot hold the hash of the file it is inside). The same facts go to the shared update record, except on
 * hosted CI. The version number is never changed: two builds of one version differ by their build id. Never throws.
 */
function writeBuildInfoBefore({ root = ROOT, version } = {}) {
  const shared = require("../electron/update-record.cjs");
  const info = require("./update-git.cjs").makeBuildInfo({ root, version });
  try {
    shared.writeBuildInfo(path.join(root, "resources", shared.BUILD_INFO_NAME), info);
  } catch (error) {
    console.warn(`${PREFIX} build-info.json was not written: ${error && error.message}`);
  }
  return info;
}

/**
 * The build honours system/update.lock: while another update holds the lock (npm run update:root, the app's update, a
 * hand-over to Setup) the build would read a folder that is being replaced, so it stops before it starts. The build an
 * update itself runs (update:root:build) is told its holder through FRIDAY_UPDATE_LOCK_PID and goes on. A journal still
 * `running` with no live lock (an interrupted update) refuses too, with the command that finishes it.
 * Returns { ok:true } or { ok:false, message }.
 */
function updateLockGate(root = ROOT, env = process.env) {
  try {
    const status = require("../electron/update-record.cjs").lockStatus(root);
    if (!status.held) {
      // No live lock, but an update that began applying files and never finished (a power cut, a closed window, a dead
      // process) leaves its journal `running`: the folder may hold half old and half new files, so it is not built.
      const journal = require("../electron/source-update.cjs").readJournal(root);
      if (journal && journal.state === "running")
        return {
          ok: false,
          message:
            "An earlier update stopped in the middle (power cut or closed window). Run npm run update:root again (it puts it back or finishes it), then build. Nothing was changed.",
        };
      return { ok: true };
    }
    if (status.pid && String(status.pid) === String(env.FRIDAY_UPDATE_LOCK_PID || "")) {
      return { ok: true };
    }
    return {
      ok: false,
      message: `Another FRIDAY update is running (${status.who}, process ${status.pid}). Wait for it to finish, then run the build again. Nothing was changed.`,
    };
  } catch {
    return { ok: true };
  }
}

function writeBuildInfoAfter({ root = ROOT, info, version, env = process.env } = {}) {
  const shared = require("../electron/update-record.cjs");
  try {
    const found = releaseArtifacts(path.join(root, "release"), version || info.version);
    const installer = found.setup ? path.join(root, "release", found.setup) : "";
    const finalInfo = { ...info, installerSha256: installer ? fileSha256(installer) : null };
    shared.writeBuildInfo(path.join(root, "release", shared.BUILD_INFO_NAME), finalInfo);
    if (!env.CI && !env.GITHUB_ACTIONS) {
      shared.recordUpdate(root, {
        updatedBy: "build",
        sourceCommit: finalInfo.commit,
        branch: finalInfo.branch,
        builtCommit: finalInfo.commit,
        buildId: finalInfo.buildId,
        version: finalInfo.version,
        installerSha256: finalInfo.installerSha256 || "",
        installerPath: installer,
        pendingSetup: [],
        pendingVersion: "",
        localChanges: require("./update-git.cjs").gitStateSync(root).changed,
      });
    }
    return finalInfo;
  } catch (error) {
    console.warn(`${PREFIX} release/build-info.json was not written: ${error && error.message}`);
    return info;
  }
}

/**
 * The built-in items (the ones builtins.json lists, so the ones the EXE carries) that git does not track: an item the
 * owner made in skills/, tools/, plugins/, agents/ or workflows/ of this build folder. The installer's filters are
 * deny-lists of the seeded starter ids only, so such an item is packed. Returns their paths; [] when the folder is not
 * a git checkout or git cannot answer (never an error).
 */
function untrackedBuiltins({ root = ROOT, trees = {}, git } = {}) {
  try {
    if (!fs.existsSync(path.join(root, ".git"))) return [];
    const run =
      git ||
      ((args) =>
        spawnDirect("git", args, {
          cwd: root,
          encoding: "utf8",
          timeout: 30_000,
          maxBuffer: 256 * 1024 * 1024,
        }));
    const listed = run(["ls-files", "-z", "--", ...Object.keys(trees)]);
    if (!listed || listed.status !== 0) return [];
    const known = new Set();
    for (const file of String(listed.stdout || "").split("\0")) {
      if (!file) continue;
      known.add(file);
      for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
        known.add(file.slice(0, at));
      }
    }
    const out = [];
    for (const list of Object.values(trees)) {
      for (const item of list || [])
        if (item && item.path && !known.has(item.path)) out.push(item.path);
    }
    return out.sort();
  } catch {
    return [];
  }
}

const CUSTOM_ITEMS_NOTICE = "other:custom-items";

/**
 * Detection only: nothing is excluded, the EXE of a local build is the owner's own. A local CMD or npm build prints one
 * notice line naming up to ten such items and records the setup notice `other:custom-items` (cleared when none are
 * left). A hosted or CI build fails with the list: an official release is made from tracked files only.
 */
function checkCustomItems({
  root = ROOT,
  trees = {},
  env = process.env,
  git,
  noticeRoot,
  log = console.log,
} = {}) {
  const items = untrackedBuiltins({ root, trees, git });
  if (!items.length) {
    setupNotices.clearNotice(CUSTOM_ITEMS_NOTICE, { root: noticeRoot });
    return { items, action: "none" };
  }
  if (env.CI || env.GITHUB_ACTIONS) {
    const shown = items.slice(0, 50).join(", ");
    const more = items.length > 50 ? ` (and ${items.length - 50} more)` : "";
    throw new Error(
      `a release is built from tracked files only, but git does not track these items that would ship inside the EXE: ${shown}${more}`,
    );
  }
  const names = [];
  let length = 0;
  for (const item of items.slice(0, 10)) {
    if (names.length && length + item.length > 200) break;
    names.push(item);
    length += item.length + 2;
  }
  const rest = items.length - names.length;
  const text = `these custom items of yours will ship inside the EXE: ${names.join(", ")}${rest ? ` (+${rest} more)` : ""}`;
  setupNotices.recordNotice(
    {
      id: CUSTOM_ITEMS_NOTICE,
      kind: "other",
      label: "Custom items",
      reason: text,
      repair: "move them out of this folder if they should not ship",
    },
    { root: noticeRoot, print: false },
  );
  log(`${PREFIX} NOTICE Custom items: ${text}. They are not tracked by git; the build keeps them.`);
  return { items, action: "notice" };
}

/** Fails the build when win-unpacked\resources\builtins.json is missing or does not describe the packed trees. */
function assertBuiltins(resourcesDir) {
  const result = require("./builtins-manifest.cjs").verify(
    resourcesDir,
    path.join(resourcesDir, "builtins.json"),
  );
  if (!result.ok) {
    const shown = result.problems.slice(0, 10).join("; ");
    const more = result.problems.length > 10 ? ` (and ${result.problems.length - 10} more)` : "";
    throw new Error(`builtins.json does not match the packed app: ${shown}${more}`);
  }
  return result;
}

function runtimeSmokePlan(manifest = readManifest()) {
  const plan = stage.stagePlan(manifest);
  const byId = Object.fromEntries(plan.packs.map((pack) => [pack.id, pack]));
  return {
    python: {
      id: "python-embed",
      pack: byId["python-embed"]
        ? `resources/${byId["python-embed"].dest}/python-embed/pack.bin`
        : null,
      version: byId["python-embed"] ? byId["python-embed"].version : null,
      sha256: byId["python-embed"] ? byId["python-embed"].sha256 : "",
      bytes: byId["python-embed"] ? byId["python-embed"].bytes : 0,
      command: ["python.exe", "-m", "pip", "--version"],
    },
    getPip: byId["get-pip"]
      ? {
          id: "get-pip",
          pack: `resources/${byId["get-pip"].dest}/get-pip/pack.bin`,
          sha256: byId["get-pip"].sha256,
          bytes: byId["get-pip"].bytes,
          command: ["python.exe", "get-pip.py"],
        }
      : null,
    whisper: {
      id: "whisper-cpp",
      pack: byId["whisper-cpp"]
        ? `resources/${byId["whisper-cpp"].dest}/whisper-cpp/pack.bin`
        : null,
      sha256: byId["whisper-cpp"] ? byId["whisper-cpp"].sha256 : "",
      bytes: byId["whisper-cpp"] ? byId["whisper-cpp"].bytes : 0,
      command: ["Release/whisper-cli.exe", "-h"],
    },
    sandbox: {
      command: ["python.exe", "-c", "import sys; print(sys.executable)"],
    },
    mcp: {
      command: ["node", "electron/friday-mcp.cjs"],
      // A live server echoes the handshake. A build machine has no server,
      // and the launcher then reports that FRIDAY is not running.
      expect: "initialize",
      also: "FRIDAY is not running",
    },
    node: byId["node-win"]
      ? {
          id: "node-win",
          pack: `resources/${byId["node-win"].dest}/node-win/pack.bin`,
          sha256: byId["node-win"].sha256,
          bytes: byId["node-win"].bytes,
          command: ["node.exe", "--version"],
        }
      : null,
    model: byId["ggml-base"]
      ? {
          id: "ggml-base",
          pack: `resources/${byId["ggml-base"].dest}/ggml-base/pack.bin`,
          sha256: byId["ggml-base"].sha256,
          bytes: byId["ggml-base"].bytes,
          kind: "header",
          file: "ggml-base.bin",
        }
      : null,
  };
}

function signingStatusLines(env = process.env) {
  const secret = String(
    env.CSC_KEY_PASSWORD || env.FRIDAY_PFX_PASSWORD || env.CERTIFICATE_PASSWORD || "",
  );
  // Wrapped to the console (the second sentence hangs under the first one's text).
  const width = consoleTable.lineWidth(env);
  const lines = [
    ...consoleTable
      .say(
        "unsigned build. Set CSC_LINK and CSC_KEY_PASSWORD to a CA-issued PFX to Authenticode-sign.",
        { width, prefix: PREFIX },
      )
      .split("\n"),
    ...consoleTable
      .say("Signing a new publisher does not by itself remove SmartScreen warnings.", {
        width,
        prefix: " ".repeat(PREFIX.length),
      })
      .split("\n"),
  ];
  if (secret && lines.some((line) => line.includes(secret))) {
    throw new Error("signing status leaked a secret");
  }
  return lines;
}

/**
 * How long each packaged probe may run. get-pip downloads and installs, and the speech self-test loads a model; the
 * rest answer at once. A probe that outlives its time is stopped and reported as a timeout, so a hung child can no
 * longer hold the whole build.
 */
const PROBE_TIMEOUT_MS = Object.freeze({
  "get-pip": 120_000,
  wheelhouse: 120_000,
  "stt-self-test": 300_000,
  "stt-self-test-runtime": 300_000,
});
const DEFAULT_PROBE_TIMEOUT_MS = 60_000;
const probeTimeout = (name) => PROBE_TIMEOUT_MS[name] || DEFAULT_PROBE_TIMEOUT_MS;

function defaultSelfCheckRunner({ command, cwd, stdin, timeoutMs, env }) {
  const result = spawnDirect(command[0], command.slice(1), {
    cwd,
    input: stdin,
    ...(env ? { env } : {}),
    encoding: "utf8",
    ...(timeoutMs ? { timeout: timeoutMs, killSignal: "SIGKILL" } : {}),
  });
  return {
    status: result.status,
    timedOut: Boolean(result.error && result.error.code === "ETIMEDOUT"),
    stdout: `${result.stdout || ""}${result.stderr || ""}${result.error ? result.error.message : ""}`,
  };
}

function whisperProbeCommand(whisperDir, fallback) {
  const nested = path.join(whisperDir, "Release", "whisper-cli.exe");
  const flat = path.join(whisperDir, "whisper-cli.exe");
  if (fs.existsSync(flat) && !fs.existsSync(nested)) return ["whisper-cli.exe", "-h"];
  return fallback;
}

function extractZipPack(packFile, dest) {
  try {
    require("../electron/archive-safe.cjs").extractArchiveFile(packFile, dest);
  } catch (error) {
    throw new Error(
      `packaged self-check: could not extract ${path.basename(packFile)} (${error.message})`,
    );
  }
}

function materialisePack(unpackDir, relativePack, dest, extract, expect) {
  if (!relativePack) {
    throw new Error("packaged self-check: pack path is missing from the manifest");
  }
  const packFile = path.join(unpackDir, relativePack);
  if (!fs.existsSync(packFile)) {
    throw new Error(`packaged self-check: missing ${relativePack}`);
  }
  if (expect && expect.sha256) {
    const body = fs.readFileSync(packFile);
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    if (expect.bytes && body.length !== expect.bytes) {
      throw new Error(`packaged self-check: ${relativePack} size does not match the manifest`);
    }
    if (hash !== expect.sha256) {
      throw new Error(`packaged self-check: ${relativePack} hash does not match the manifest`);
    }
  }
  fs.mkdirSync(dest, { recursive: true });
  extract(packFile, dest);
  return dest;
}

/**
 * The offline wheelhouse proof of the packaged self-check: pip resolves requirements-<tag>.txt with
 * constraints-<tag>.txt from the packed wheels alone (--no-index, --dry-run), for the cp tag of the packaged Python,
 * the same files and flags the first offline repair uses. It installs nothing and never reads the network. Answers a
 * probe, or a line that says why it did not run: the wheelhouse is off, the build is offline, or pip is not bundled.
 */
function packagedWheelhouseProbe({
  manifest,
  env,
  unpackDir,
  work,
  pythonDir,
  pythonVersion,
  pipReady,
  offline,
  extract,
}) {
  if (!manifest || !manifest.wheelhouse || String((env || {}).FRIDAY_WHEELHOUSE || "") === "0") {
    return "wheelhouse not staged";
  }
  // get-pip is the only road to pip in the embeddable Python, and it reads PyPI.
  if (offline) return "wheelhouse not run: offline build";
  if (!pipReady) return "wheelhouse not run: pip is not bundled in this build";
  // The committed manifest carries no version (the build resolves the newest at run time), so the series is read from
  // the standard library zip of the unpacked embeddable Python itself (python313.zip). The _pth is not read: with no
  // version, writeEmbedPth may have written one for its own default series.
  let series = /^(\d+)\.(\d+)/.exec(String(pythonVersion || ""));
  if (!series) {
    let names = [];
    try {
      names = fs.readdirSync(pythonDir);
    } catch {
      names = [];
    }
    const stem = names.map((name) => /^python(\d)(\d{1,2})\.zip$/i.exec(name)).find(Boolean);
    if (stem) series = stem;
  }
  if (!series) {
    throw new Error(
      "packaged self-check: wheelhouse failed: the packaged Python version is unknown, so no wheel tag can be chosen",
    );
  }
  const tag = `cp${series[1]}${series[2]}`;
  const pythonLabel = pythonVersion || `${series[1]}.${series[2]}`;
  const { DEST } = require("./wheelhouse.cjs");
  const dir = materialisePack(
    unpackDir,
    ["resources", ...DEST.split("/"), "pack.bin"].join("/"),
    path.join(work, "wheelhouse"),
    extract,
  );
  const indexFile = path.join(dir, "wheelhouse.json");
  let index;
  try {
    index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
  } catch (error) {
    throw new Error(
      `packaged self-check: wheelhouse failed: wheelhouse.json is missing or unreadable in the pack (${error.message})`,
    );
  }
  const requirements = path.join(dir, `requirements-${tag}.txt`);
  const constraints = path.join(dir, `constraints-${tag}.txt`);
  const tags = Array.isArray(index.pythonTags) ? index.pythonTags : [];
  if (!tags.includes(tag) || !fs.existsSync(requirements) || !fs.existsSync(constraints)) {
    throw new Error(
      `packaged self-check: wheelhouse failed: the pack has no ${tag} set for the packaged Python ${pythonLabel} (it holds ${tags.join(", ") || "none"})`,
    );
  }
  const count = (Array.isArray(index.wheels) ? index.wheels : []).filter(
    (wheel) => !Array.isArray(wheel.tags) || wheel.tags.includes(tag),
  ).length;
  return {
    name: "wheelhouse",
    command: [
      path.join(pythonDir, "python.exe"),
      "-m",
      "pip",
      "install",
      "--dry-run",
      "--isolated",
      "--no-index",
      "--find-links",
      dir,
      "--only-binary=:all:",
      "--require-hashes",
      "--disable-pip-version-check",
      "--no-input",
      "--quiet",
      "-r",
      requirements,
      "-c",
      constraints,
    ],
    cwd: pythonDir,
    okLine: `wheelhouse resolves (${count} wheels, ${tag})`,
  };
}

/**
 * On Windows, extract the staged Python and whisper packs from the packaged
 * app and run the probes. Any other OS returns an explicit skip. A missing
 * pack or a failing probe throws.
 */
function runPackagedSelfCheck(input = {}) {
  const platform = input.platform || process.platform;
  if (platform !== "win32") {
    return "not run: the packaged self-check runs on Windows only";
  }
  const root = input.root || ROOT;
  const unpackDir = input.unpackDir || path.join(root, "release", "win-unpacked");
  if (!unpackDir || !fs.existsSync(unpackDir)) {
    throw new Error(`packaged self-check: packaged app directory is missing (${unpackDir})`);
  }
  const plan = runtimeSmokePlan(input.manifest || readManifest(root));
  const runner = input.runner || defaultSelfCheckRunner;
  const extract = input.extract || extractZipPack;
  const work = input.workDir || path.join(path.dirname(unpackDir), "self-check");
  fs.mkdirSync(work, { recursive: true });
  const pythonDir = materialisePack(
    unpackDir,
    plan.python.pack,
    path.join(work, "python"),
    extract,
    plan.python,
  );
  if (plan.getPip) {
    // The embeddable zip has no pip. First run copies the pinned script,
    // enables site, then runs it. The same order is the proof here.
    materialisePack(
      unpackDir,
      plan.getPip.pack,
      pythonDir,
      (file, dest) => {
        fs.copyFileSync(file, path.join(dest, "get-pip.py"));
      },
      plan.getPip,
    );
    require("../electron/toolchain-pack.cjs").writeEmbedPth(
      pythonDir,
      plan.python.version || undefined,
    );
  }
  const whisperDir = materialisePack(
    unpackDir,
    plan.whisper.pack,
    path.join(work, "whisper"),
    extract,
    plan.whisper,
  );
  let nodeDir = "";
  if (plan.node) {
    nodeDir = materialisePack(
      unpackDir,
      plan.node.pack,
      path.join(work, "node"),
      extract,
      plan.node,
    );
    require("../electron/bundled-runtime.cjs").flattenSingleRoot(nodeDir);
  }
  let modelDir = "";
  if (plan.model) {
    const copyModel = (file, dest) => {
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(file, path.join(dest, plan.model.file));
    };
    modelDir = materialisePack(
      unpackDir,
      plan.model.pack,
      path.join(work, "model"),
      copyModel,
      plan.model,
    );
  }
  const offline =
    input.offline === true || String((input.env || process.env).FRIDAY_OFFLINE || "") === "1";
  const probes = [];
  const lines = [];
  if (plan.getPip && offline) {
    // get-pip downloads pip from PyPI; an offline build cannot and must not fail on it.
    lines.push("get-pip not run: offline build");
  } else if (plan.getPip) {
    probes.push({ name: "get-pip", command: plan.getPip.command, cwd: pythonDir });
  }
  const wheelhouseProbe = packagedWheelhouseProbe({
    manifest: input.manifest || readManifest(root),
    env: input.env || process.env,
    unpackDir,
    work,
    pythonDir,
    pythonVersion: plan.python.version,
    pipReady: Boolean(plan.getPip) && !offline,
    offline,
    extract,
  });
  if (typeof wheelhouseProbe === "string") lines.push(wheelhouseProbe);
  // The packaged copy of the launcher (asarUnpack), run with the packaged Node when there is one.
  const mcpDir = path.join(unpackDir, "resources", "app.asar.unpacked", "electron");
  const mcpFile = path.join(mcpDir, "friday-mcp.cjs");
  if (!fs.existsSync(mcpFile)) {
    throw new Error(
      "packaged self-check: mcp failed: resources/app.asar.unpacked/electron/friday-mcp.cjs is missing from the packaged app",
    );
  }
  const packagedNode = nodeDir
    ? ["node.exe", "bin/node.exe"].map((n) => path.join(nodeDir, n)).find((n) => fs.existsSync(n))
    : "";
  const mcpCommand = [packagedNode || plan.mcp.command[0], mcpFile];
  probes.push(
    { name: "python", command: plan.python.command, cwd: pythonDir },
    { name: "sandbox", command: plan.sandbox.command, cwd: pythonDir },
    {
      name: "whisper",
      command: whisperProbeCommand(whisperDir, plan.whisper.command),
      cwd: whisperDir,
    },
    {
      name: "mcp",
      command: mcpCommand,
      cwd: mcpDir,
      stdin: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n',
      expect: plan.mcp.expect,
      also: plan.mcp.also,
    },
  );
  if (plan.node) probes.push({ name: "node", command: plan.node.command, cwd: nodeDir });
  if (plan.model) {
    probes.push({ name: "model", kind: "header", file: plan.model.file, cwd: modelDir });
  }
  // After the python probe proved pip answers: the wheelhouse resolves offline for the packaged Python.
  if (wheelhouseProbe && typeof wheelhouseProbe === "object") probes.push(wheelhouseProbe);
  for (const probe of probes) {
    if (probe.kind === "header") {
      const file = path.join(probe.cwd, probe.file);
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(16);
      let read = 0;
      try {
        read = fs.readSync(fd, buf, 0, 16, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (read < 16 || (buf[0] === 0x50 && buf[1] === 0x4b)) {
        throw new Error(`packaged self-check: ${probe.name} failed (header)`);
      }
      lines.push(`${probe.name} ok`);
      continue;
    }
    const result = runner({ ...probe, timeoutMs: probeTimeout(probe.name) }) || {};
    const status = result.status;
    const stdout = String(result.stdout || "");
    if (result.timedOut) {
      throw new Error(
        `packaged self-check: ${probe.name} timed out after ${probeTimeout(probe.name) / 1000} s and was stopped`,
      );
    }
    if (status !== 0) {
      const detail = stdout.replace(/\s+/g, " ").trim().slice(0, 300);
      throw new Error(
        `packaged self-check: ${probe.name} failed (${status === null || status === undefined ? "no exit" : status})${detail ? `: ${detail}` : ""}`,
      );
    }
    const accepted =
      !probe.expect || stdout.includes(probe.expect) || (probe.also && stdout.includes(probe.also));
    if (!accepted) {
      const detail = stdout.replace(/\s+/g, " ").trim().slice(0, 300);
      throw new Error(
        `packaged self-check: ${probe.name} did not answer ${probe.expect}${detail ? `: ${detail}` : ""}`,
      );
    }
    lines.push(probe.okLine || `${probe.name} ok`);
  }
  const sttScript = [
    path.join(unpackDir, "resources", "kernel", "stt.py"),
    path.join(unpackDir, "kernel", "stt.py"),
  ].find((file) => fs.existsSync(file));
  if (!sttScript) {
    lines.push("stt-self-test not run: the kernel script is not in this unpack");
  } else {
    const pythonExe = path.join(pythonDir, "python.exe");
    const speech = runner({
      name: "stt-self-test",
      command: [pythonExe, sttScript, "--self-test"],
      cwd: path.dirname(sttScript),
      timeoutMs: probeTimeout("stt-self-test"),
    });
    const speechOut = String((speech && speech.stdout) || "");
    const speechStatus = speech && speech.status;
    if (speech && speech.timedOut) {
      throw new Error(
        `packaged self-check: stt-self-test timed out after ${probeTimeout("stt-self-test") / 1000} s and was stopped`,
      );
    }
    // The verdict is the self-test's own JSON answer, never a word search: stt.py writes `"skipped": false` on every real
    // run, and a crash can print "skipped" in a log line (the decode patch, the av guard) before its traceback.
    const answer = selfTestAnswer(speechOut);
    const skipped = Boolean(answer && answer.skipped);
    if (!skipped && (speechStatus !== 0 || !answer || answer.ok !== true)) {
      // The tail names the cause (an import error, a missing DLL, the error of the answer) in the build log.
      const detail = speechOut.replace(/\s+/g, " ").trim().slice(-300);
      throw new Error(
        `packaged self-check: stt-self-test failed (${speechStatus === null || speechStatus === undefined ? "no exit" : speechStatus}${speechStatus === 0 ? (answer ? ", ok is not true" : ", no answer") : ""})${detail ? `: ${detail}` : ""}`,
      );
    }
    // The bundled embeddable Python carries no speech packages by design: the installed app runs the ear with the runtime
    // venv of this PC (electron/python.cjs puts <root>\runtime first). That venv is checked too, so the build proves
    // the ear the EXE will run; its result is a notice in the line, never a stop.
    lines.push(
      skipped
        ? `stt-self-test not run${skipReason(speechOut)}: the bundled Python carries no speech packages (the app uses <root>\\runtime); ${runtimeSpeechCheck(input, sttScript, runner)}`
        : "stt-self-test ok",
    );
  }
  return lines.join("; ");
}

/** The FRIDAY folder the app and setup share (`input.dataRoot`, else FRIDAY_ROOT or the folder setup picked); "" when none. */
function speechDataRoot(input = {}) {
  try {
    return String(
      input.dataRoot ||
        require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root ||
        "",
    );
  } catch {
    return "";
  }
}

/** True when setup's GPU speech proof on this PC passed (<root>/runtime/gpu-smoke.json `proof.ok`). Never throws. */
function speechProofOnCuda(input = {}) {
  try {
    const dataRoot = speechDataRoot(input);
    return (
      Boolean(dataRoot) &&
      require("./gpu-speech-proof.cjs").readRecord(dataRoot)?.proof?.ok === true
    );
  } catch {
    return false;
  }
}

/**
 * The speech model the runtime check opens: the very pick of setup's load probe (electron/voice-install.cjs
 * setupProbeModel), so the build checks the folder the app and setup use, never a bare size looked up in a cache that
 * holds nothing. The planned size is `input.sttPlan`, else the size setup's GPU speech proof was asked for
 * (<root>/runtime/gpu-smoke.json `proof.plannedSize`), else the plan of this PC (voice-weights budgetForProbe), else
 * small; the size opened is the nearest one on disk in <root>/cache/stt. `{ root, size, dir }`, `dir` "" when no speech
 * model is on disk. Never throws.
 */
function runtimeSpeechModel(input = {}) {
  const root = speechDataRoot(input);
  const none = { root, size: "", dir: "" };
  if (!root) return none;
  try {
    const modules = require("./electron-module.cjs");
    const weights = modules.load("voice-weights.cjs");
    let planned = String(input.sttPlan || "");
    if (!planned) {
      try {
        const proof = require("./gpu-speech-proof.cjs").readRecord(root)?.proof;
        planned = String(proof?.plannedSize || proof?.size || "");
      } catch {
        planned = "";
      }
    }
    if (!planned) {
      try {
        planned = String(weights.budgetForProbe(weights.probeHardware()).sttSize || "");
      } catch {
        planned = "";
      }
    }
    const pick = modules.load("voice-install.cjs").setupProbeModel({
      planned: planned || "small",
      root,
      weights,
      exists: fs.existsSync,
    });
    return { root, size: pick.dir ? pick.size : "", dir: pick.dir || "" };
  } catch {
    return none;
  }
}

/**
 * The speech self-test with the Python the installed app uses (`input.venvPython`, default the runtime venv of this PC,
 * scripts/python-runtime.cjs resolveVenvPython), with FRIDAY_STT_CUDA=1 when setup proved speech on the card
 * (`input.sttCuda`, default the GPU speech proof), so the planned size loads where it will run. It opens the model setup's
 * load probe opens (`runtimeSpeechModel`); with no speech model on disk it says so and runs nothing. Returns the words for
 * the self-check line: "checked with the runtime venv: ok (<size>)", or a NOTICE with the cause; never throws, never
 * stops the build.
 */
function runtimeSpeechCheck(input, sttScript, runner) {
  let python = "";
  try {
    python =
      input.venvPython !== undefined
        ? String(input.venvPython || "")
        : require("./python-runtime.cjs").resolveVenvPython() || "";
  } catch {
    python = "";
  }
  if (!python || !fs.existsSync(python))
    return "no runtime venv on this PC to check it with (setup and Doctor check the ear)";
  const cuda = input.sttCuda !== undefined ? Boolean(input.sttCuda) : speechProofOnCuda(input);
  const where = `checked with the runtime venv${cuda ? " on CUDA" : ""}`;
  // The same folder and size setup's load probe opens (FRIDAY_ROOT, FRIDAY_STT_MODEL, FRIDAY_STT_MODEL_PATH): without
  // them the self-test looked up "small" by name in a cache that holds nothing and printed the hub's raw error.
  const model = runtimeSpeechModel(input);
  if (!model.dir)
    return `${where}: not run (no speech model is on disk in <root>\\cache\\stt; npm run setup fetches it)`;
  let got;
  try {
    got =
      runner({
        name: "stt-self-test-runtime",
        command: [python, sttScript, "--self-test"],
        cwd: path.dirname(sttScript),
        timeoutMs: probeTimeout("stt-self-test-runtime"),
        env: {
          ...process.env,
          FRIDAY_ROOT: model.root,
          FRIDAY_STT_MODEL: model.size,
          FRIDAY_STT_MODEL_PATH: model.dir,
          HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
          ...(cuda ? { FRIDAY_STT_CUDA: "1", FRIDAY_GPU: "1" } : {}),
        },
      }) || {};
  } catch (error) {
    return `NOTICE ${where}: it did not run (${String(error?.message || error).slice(0, 160)})`;
  }
  const out = String(got.stdout || "");
  if (got.timedOut)
    return `NOTICE ${where}: timed out after ${probeTimeout("stt-self-test-runtime") / 1000} s`;
  const answer = selfTestAnswer(out);
  if (answer && answer.skipped) return `${where}: not run${skipReason(out)}`;
  if (got.status === 0 && answer && answer.ok === true) return `${where}: ok (${model.size})`;
  // The tail names the cause (an import error, a missing DLL); the user folder is not printed.
  const home = os.homedir();
  const tail = (home ? out.split(home).join("~") : out).replace(/\s+/g, " ").trim().slice(-200);
  return `NOTICE ${where}: failed (${got.status === null || got.status === undefined ? "no exit" : got.status}${got.status === 0 ? (answer ? ", ok is not true" : ", no answer") : ""})${tail ? `: ${tail}` : ""}`;
}

/**
 * `npm ci` downloads the Electron zip into the default shared cache; the build then looks in
 * `.cache/electron` and would fetch the same ~100 MB again. Copy the matching zip folder across once.
 */
function seedElectronCache(target, source = defaultElectronCache()) {
  const copied = [];
  try {
    if (!source || !fs.existsSync(source) || path.resolve(source) === path.resolve(target))
      return copied;
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const from = path.join(source, entry.name);
      const zips = fs.readdirSync(from).filter((f) => /^electron-v[\d.]+-.*\.zip$/.test(f));
      for (const zip of zips) {
        const to = path.join(target, entry.name, zip);
        if (fs.existsSync(to)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(path.join(from, zip), to);
        copied.push(zip);
      }
    }
  } catch {
    // A cache that cannot be read only means the build downloads once, as before.
  }
  return copied;
}

/**
 * The last JSON object line of a self-test's output (its answer; stderr is merged in before it), or null when there is none.
 */
function selfTestAnswer(stdout) {
  for (const line of String(stdout || "")
    .trim()
    .split(/\r?\n/)
    .reverse()) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      /* not the JSON line */
    }
  }
  return null;
}

/**
 * Why the speech self-test did not run, from its JSON answer (` (faster-whisper is not installed)`), so the build table
 * names the cause instead of a bare "not run". "" when the answer has no reason.
 */
function skipReason(stdout) {
  for (const line of String(stdout || "")
    .trim()
    .split(/\r?\n/)
    .reverse()) {
    try {
      const answer = JSON.parse(line) || {};
      // A reason, else a skip that is itself the reason (`"skipped": "no model"`).
      const reason = String(
        answer.reason || (typeof answer.skipped === "string" ? answer.skipped : ""),
      )
        .replace(/\s+/g, " ")
        .trim();
      return reason ? ` (${reason.length > 90 ? `${reason.slice(0, 87)}...` : reason})` : "";
    } catch {
      /* not the JSON line */
    }
  }
  return "";
}

/**
 * electron-builder 26 hands the Electron zip to @electron/get with no cache folder, so it reads the default shared
 * cache (where `npm run setup` put the zip). A cache hit is still checked against `SHASUMS256.txt`, which
 * @electron/get fetches from GitHub on every build unless `SHASUMS256.txt-<version>` sits at that cache root (the
 * `downloaded label=electron progress=100%` line of a build that should download nothing). Those checksums are the
 * ones the Electron npm package ships (`node_modules/electron/checksums.json`, locked by package-lock.json), so
 * they are written there once and the check runs offline. Returns the file written, or "" when nothing changed.
 */
function seedElectronChecksums(
  cacheRoot = defaultElectronCache(),
  electronDir = path.join(ROOT, "node_modules", "electron"),
) {
  try {
    if (!cacheRoot) return "";
    const version = JSON.parse(
      fs.readFileSync(path.join(electronDir, "package.json"), "utf8"),
    ).version;
    const sums = JSON.parse(fs.readFileSync(path.join(electronDir, "checksums.json"), "utf8"));
    const rows = Object.entries(sums)
      .filter(
        ([name, sha]) => /^[a-f0-9]{64}$/i.test(String(sha)) && name.includes(`-v${version}-`),
      )
      .map(([name, sha]) => `${String(sha).toLowerCase()} *${name}`);
    if (!version || rows.length === 0) return "";
    const file = path.join(cacheRoot, `SHASUMS256.txt-${version}`);
    const text = `${rows.join("\n")}\n`;
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return "";
    fs.mkdirSync(cacheRoot, { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  } catch {
    // Without the seed the build only fetches the small checksum list, as before.
    return "";
  }
}

function defaultElectronCache() {
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "electron", "Cache") : "";
  }
  return path.join(
    process.env.XDG_CACHE_HOME || path.join(require("node:os").homedir(), ".cache"),
    "electron",
  );
}

function applyBuildCache(root = ROOT) {
  const cache = path.join(root, ".cache");
  if (!process.env.ELECTRON_BUILDER_CACHE) {
    process.env.ELECTRON_BUILDER_CACHE = require("./ensure-electron.cjs").builderCacheDir({}, root);
  }
  if (!process.env.ELECTRON_CACHE) process.env.ELECTRON_CACHE = path.join(cache, "electron");
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  fs.mkdirSync(process.env.ELECTRON_BUILDER_CACHE, { recursive: true });
  fs.mkdirSync(process.env.ELECTRON_CACHE, { recursive: true });
  seedElectronCache(process.env.ELECTRON_CACHE);
  seedElectronChecksums();
  for (const dir of [
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "electron-builder", "Cache", "winCodeSign")
      : "",
    path.join(process.env.ELECTRON_BUILDER_CACHE, "winCodeSign"),
  ].filter(Boolean)) {
    removeTree(dir);
  }
}

/**
 * The install-and-chat check (start the packaged app in a throwaway folder, talk to a model, speak, restart it) is
 * for PR Validation and the release. A build on the owner's own PC ends once the installer and portable EXE are
 * built, verified and boot: installing and chatting is the owner's next step. `FRIDAY_BUILD_READINESS=1` (or
 * `npm run readiness`) runs it anyway.
 */
function readinessSkip(options, env = process.env) {
  const local = options && (options.caller === "cmd" || options.caller === "npm");
  if (!local || String(env.FRIDAY_BUILD_READINESS ?? "").trim() === "1") return "";
  return "not run: a local build stops at a verified, bootable installer; set FRIDAY_BUILD_READINESS=1 (or run npm run verify:install) to run the install-and-chat check";
}

/**
 * The installer lifecycle (install, run, update, uninstall) installs FRIDAY on the PC that runs it, and restores
 * the per-user pointer files and registry key it touched. That belongs to PR Validation's clean runners. A build on
 * the owner's own PC builds the installer and leaves installing it to the owner. `FRIDAY_BUILD_INSTALLER_SMOKE=1`
 * runs it anyway.
 */
/**
 * PR Validation runs the installer lifecycle in its own job (lifecycle-windows, beside the pack), so the pack job
 * passes --installer-smoke-elsewhere and its build accounts the smoke as run there: the detail says so, and the
 * strict build reports READY instead of PARTIAL. Only a CI caller may hand the smoke elsewhere. A local build (cmd,
 * npm) ignores the flag, so it can never claim a smoke it did not run: it keeps its own skip rule, and under --strict
 * that skip fails the build before the FRIDAY BUILD READY table.
 */
function installerSmokeElsewhere(options, env = process.env) {
  if (!options || !options.installerSmokeElsewhere) return "";
  if (options.caller !== "pr-validation") return "";
  // Only inside GitHub Actions, where the lifecycle job really exists: a PC that copies the CI flags still runs its smoke.
  if (String((env && env.GITHUB_ACTIONS) || "") !== "true") return "";
  return "run elsewhere: the installer lifecycle (install, boot, reinstall, silent update while running, keep-uninstall) runs in the lifecycle-windows job of PR Validation on an installer built from the same commit";
}

function installerSmokeSkip(options, env = process.env) {
  const local = options && (options.caller === "cmd" || options.caller === "npm");
  if (!local || String(env.FRIDAY_BUILD_INSTALLER_SMOKE ?? "").trim() === "1") return "";
  return "not run: a local build does not install FRIDAY on this PC; run the installer yourself, or set FRIDAY_BUILD_INSTALLER_SMOKE=1 to run the install-and-uninstall check";
}

// Each node script of the pipeline can run for minutes without printing (electron-builder compressing the
// installer, the boot and readiness checks). A "still working" line every few seconds shows it is alive; the
// pack also reports how much of the installer exists so far.
const ACTIVITY_WATCH = { "scripts/electron-pack.cjs": ["release"] };

// Scripts that draw their own progress (download boards and bars, a live line of their own steps) run as they are:
// a second line over their output would only fight with it.
const SELF_DISPLAY = new Set([
  "scripts/setup-python.cjs",
  "scripts/prefetch-toolkit.cjs",
  "scripts/prefetch-models.cjs",
  "scripts/stage-toolchain.cjs",
  "scripts/doctor.cjs",
]);
const STEP_LABEL = {
  "scripts/electron-pack.cjs": "packing the installer and portable EXE",
  "scripts/verify-build.cjs": "verifying the build",
  "scripts/verify-boot.cjs": "booting the packaged app",
  "scripts/ensure-electron.cjs": "Electron",
  "scripts/check-environment.cjs": "checking the environment",
  "scripts/packaged-requires.cjs": "checking the packaged files",
  "scripts/release-manifest.cjs": "writing the update manifest",
  "scripts/env-registry.cjs": "recording the environment",
  // The same script runs twice in a row; two lines that both said "release-engine" read like a repeat.
  "scripts/release-engine.cjs heal": "checking the version files",
  "scripts/release-engine.cjs verify": "verifying the version",
};

/**
 * The scripts whose failure is a NOTICE, not a stop: the agent tools are extras, the build does not need them. A script
 * here that exits non-zero is recorded (scripts/setup-notices.cjs) and the build goes on; every other script is a
 * blocker (check-engines, npm ci, the Electron binary, the Python environment, init-runtime, the environment check,
 * the packing steps) and a non-zero exit stops the build with its reason. FRIDAY_SETUP_STRICT=1 makes every notice a stop.
 */
const NOTICE_TIER = Object.freeze({
  "scripts/prefetch-toolkit.cjs": Object.freeze({
    id: "agent-toolkit",
    kind: "tool",
    label: "Agent toolkit",
  }),
});

/**
 * An exit code that is a NOTICE for one script and a stop for every other: ensure-electron exits 3 when Electron is verified
 * and only the NSIS installer tools could not be fetched. electron-builder fetches them again while packaging, and a failed
 * fetch there stays the real stop. Any other exit of that script, and exit 3 of any other script, still throws.
 */
const NOTICE_EXIT = Object.freeze({ "scripts/ensure-electron.cjs": 3 });

/**
 * Time limits of a step that has none of its own. Packing (electron-builder, 7-Zip, NSIS) can hang without end on a stuck
 * makensis or a file another program holds. Idle means no output, no growth in the watched release and builder cache
 * folders and no CPU (scripts/live-console.cjs), so a long compression that is still writing is never stopped; the idle
 * limit is generous because the compressors run as grandchildren. The hard limit sits far above a real pack.
 */
const STEP_LIMITS = Object.freeze({
  "scripts/electron-pack.cjs": Object.freeze({ idleMs: 15 * 60_000, hardMs: 90 * 60_000 }),
});
const LIMIT_STOPPED = 124;

function runNode(script, args, root, deps = {}) {
  const { withActivityCommand } = require("./with-activity.cjs");
  const watched = (ACTIVITY_WATCH[script] || []).map((dir) => path.join(root, dir));
  // electron-builder reports no bytes of its own downloads (NSIS tools, winCodeSign, the Electron zip): they are written
  // into its cache folders, so the live line watches those too and shows the size and speed of a download as it grows.
  if (script === "scripts/electron-pack.cjs" && !deps.run) {
    try {
      watched.push(
        ...require("./electron-pack.cjs").builderCacheFolders(deps.childEnv || process.env),
      );
    } catch {
      /* the release folder alone is watched then */
    }
  }
  const target = [path.join(root, script), ...args];
  // `deps.childEnv`: the environment the child gets, when it must differ from this process's own.
  const childEnv = deps.childEnv ? { env: deps.childEnv } : {};
  const result = deps.run
    ? deps.run(process.execPath, target, { cwd: root, ...childEnv })
    : SELF_DISPLAY.has(script)
      ? spawnDirect(process.execPath, target, { cwd: root, stdio: "inherit", ...childEnv })
      : withActivityCommand(
          STEP_LABEL[`${script} ${args[0] || ""}`] ||
            STEP_LABEL[script] ||
            path.basename(script, ".cjs"),
          watched,
          process.execPath,
          target,
          { cwd: root, ...childEnv },
          // A log has no live line: the step still ends with its one closing line (`√ packing ...  done in 4m33s · 2.15 GB`).
          { summary: true, ...(STEP_LIMITS[script] || {}) },
        );
  if (result.status === 0) return { notice: false };
  if (NOTICE_EXIT[script] === result.status && !setupNotices.isStrict(deps.env || process.env)) {
    (deps.log || console.log)(
      `${PREFIX} NOTICE the NSIS installer tools could not be fetched now (Electron is verified);`,
    );
    (deps.log || console.log)(
      `${PREFIX} electron-builder fetches them while packaging. Finish them with: npm run setup:electron`,
    );
    return { notice: true };
  }
  const notice = NOTICE_TIER[script];
  if (notice && !setupNotices.isStrict(deps.env || process.env)) {
    setupNotices.recordNotice(
      {
        ...notice,
        reason: `${script} ended with exit ${result.status === null ? "no exit" : result.status}`,
        repair: "npm run doctor",
      },
      { root: deps.noticeRoot, log: deps.log || console.log },
    );
    return { notice: true };
  }
  if (
    script === "scripts/electron-pack.cjs" &&
    result.status === require("./electron-pack.cjs").SEVENZIP_FAILED_EXIT
  ) {
    throw new Error(
      `${script} failed (${result.status}): 7-Zip's compressor stopped with its own internal error while packing, also on a retry at a lower compression level`,
    );
  }
  if (STEP_LIMITS[script] && result.status === LIMIT_STOPPED && !deps.run) {
    const { idleMs, hardMs } = STEP_LIMITS[script];
    throw new Error(
      `${script} failed (${LIMIT_STOPPED}): stopped by its time limit (no progress for ${idleMs / 60_000} min, or ${hardMs / 60_000} min in all); the packing tools were stopped with it`,
    );
  }
  throw new Error(`${script} failed (${result.status === null ? "no exit" : result.status})`);
}

/**
 * `npm ci` wipes node_modules and installs them again, which `npm run setup`
 * has just done. node_modules is current when npm's own hidden lockfile is
 * newer than package.json and package-lock.json and the Electron binary is in
 * place (npm ci does not download it, ensure-electron does); anything else (a pull, an edit, a missing piece) installs again.
 * FRIDAY_FORCE_NPM_CI=1 always installs.
 */
/**
 * The scripts the build runs from node_modules: vite's own script (`build:desktop` starts it with node) and
 * electron-builder's cli.js (electron-pack starts it with node). Neither needs a command link in node_modules\\.bin,
 * which an npm 12 install on Windows did not make runnable by cmd.exe ("'vite' is not recognized"). A folder
 * without these files is not current, so the build and Doctor run `npm ci`.
 */
const BUILD_TOOLS = {
  vite: path.join("vite", "bin", "vite.js"),
  "electron-builder": path.join("electron-builder", "cli.js"),
};
function missingBuildTools(root) {
  return Object.entries(BUILD_TOOLS)
    .filter(([, file]) => !fs.existsSync(path.join(root, "node_modules", file)))
    .map(([name]) => name);
}

/** The file in node_modules that records which package-lock.json the last good install came from. */
const LOCK_STAMP = ".friday-lock-sha";

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** SHA-256 of package-lock.json, or "" when it cannot be read. */
function lockSha(root) {
  try {
    return sha256Hex(fs.readFileSync(path.join(root, "package-lock.json")));
  } catch {
    return "";
  }
}

/** Records the package-lock.json this node_modules was installed from. Returns the hash, "" when it was not written. */
function writeLockStamp(root) {
  const sha = lockSha(root);
  if (!sha) return "";
  try {
    fs.writeFileSync(path.join(root, "node_modules", LOCK_STAMP), `${sha}\n`);
    return sha;
  } catch {
    return "";
  }
}

/**
 * Whether what is installed is what package-lock.json asks for. File times alone cannot tell: a repository ZIP
 * unpacked over the folder keeps its old times, so a lock that now wants a@2 sits older than node_modules that holds
 * a@1. A stamp (the lock's SHA-256, written after a good install) answers exactly. Without one (setup and Doctor run
 * their own install) npm's hidden lockfile in node_modules is compared package by package: a package the lock wants
 * that is installed at another version, or not at all, makes it stale; an optional or platform-only package that this
 * machine did not install does not.
 */
function installedMatchesLock(root) {
  const modules = path.join(root, "node_modules");
  let stamp = "";
  try {
    stamp = fs.readFileSync(path.join(modules, LOCK_STAMP), "utf8").trim();
  } catch {
    stamp = "";
  }
  if (stamp) return stamp === lockSha(root);
  try {
    const wanted = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    const have = JSON.parse(fs.readFileSync(path.join(modules, ".package-lock.json"), "utf8"));
    const installed = (have && have.packages) || {};
    for (const [key, entry] of Object.entries((wanted && wanted.packages) || {})) {
      if (!key || !entry || entry.link) continue;
      const found = installed[key];
      if (!found) {
        if (entry.optional || entry.os || entry.cpu || entry.peer) continue;
        return false;
      }
      if (entry.version && found.version !== entry.version) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function nodeModulesCurrent(root, env = process.env) {
  if (String(env.FRIDAY_FORCE_NPM_CI || "") === "1") return false;
  try {
    const modules = path.join(root, "node_modules");
    const installed = fs.statSync(path.join(modules, ".package-lock.json")).mtimeMs;
    const wanted = Math.max(
      fs.statSync(path.join(root, "package.json")).mtimeMs,
      fs.statSync(path.join(root, "package-lock.json")).mtimeMs,
    );
    const electron = path.join(modules, "electron");
    const binary = process.platform === "win32" ? "electron.exe" : "electron";
    const present =
      fs.existsSync(path.join(electron, "path.txt")) ||
      fs.existsSync(path.join(electron, "dist", binary));
    // The times are the fast pre-check; the lock's content decides.
    return (
      installed >= wanted &&
      present &&
      missingBuildTools(root).length === 0 &&
      installedMatchesLock(root)
    );
  } catch {
    return false;
  }
}

/**
 * The sources `npm ci` tries, in order (the same ladder as `npm run setup`, scripts/setup-windows.ps1): the registry npm is
 * set to, registry.npmjs.org, then the npmmirror mirror. package-lock.json carries the integrity hashes, so every source
 * must deliver the same bytes.
 */
const NPM_CI_REGISTRIES = Object.freeze([
  "",
  "https://registry.npmjs.org/",
  "https://registry.npmmirror.com/",
]);

/**
 * The environment of an `npm ci`: npm waits 10 s before its first retry of a failed fetch (a blip on a good line costs
 * 10 s each), so the first retry is made after 1 s and a fourth try is allowed. A value the owner set wins.
 */
function npmFetchEnv(env = process.env, { ipv4First = false } = {}) {
  const has = (name) => Object.keys(env).some((key) => key.toLowerCase() === name);
  return {
    ...env,
    ...(has("npm_config_fetch_retry_mintimeout")
      ? {}
      : { npm_config_fetch_retry_mintimeout: "1000" }),
    ...(has("npm_config_fetch_retries") ? {} : { npm_config_fetch_retries: "4" }),
    // package-lock.json carries every tarball's integrity, so a package the npm cache already holds is not asked for
    // again: a line that drops mid-install then costs only what is still missing (npm itself never retries ENOTFOUND).
    ...(has("npm_config_prefer_offline") ? {} : { npm_config_prefer_offline: "true" }),
    ...(ipv4First ? { NODE_OPTIONS: require("./net-env.cjs").ipv4FirstOptions(env) } : {}),
  };
}

/** The host a registry argument names ("" is the registry npm is set to: registry.npmjs.org unless the owner moved it). */
function npmRegistryHost(registry, env = process.env) {
  const own = registry || env.npm_config_registry || env.NPM_CONFIG_REGISTRY || "";
  try {
    return new URL(own || "https://registry.npmjs.org/").hostname;
  } catch {
    return "registry.npmjs.org";
  }
}

/** One `npm ci` against one registry, under the npm-ci limit (STEP_LIMITS in scripts/live-console.cjs): exit 124 = no progress. */
function npmCiAttempt(root, registry, deps = {}) {
  const run = deps.run || require("./with-activity.cjs").withActivityCommand;
  const args = ["ci", "--no-audit", "--no-fund", ...(registry ? ["--registry", registry] : [])];
  // npm does not retry a name that does not resolve: wait for the registry's name to resolve first (a hotspot's DNS
  // waking up, a cached "not found"), within a minute, then go on whatever the answer (npm itself reports a real outage).
  const gate = (deps.gate || require("./net-env.cjs").waitForDnsSync)([npmRegistryHost(registry)]);
  // A log has no live line: the step still ends with `√ npm ci  done in 44s · 311 MB · 7.1 MB/s`.
  return run(
    "npm ci",
    [path.join(root, "node_modules")],
    "npm",
    args,
    { cwd: root, env: npmFetchEnv(process.env, { ipv4First: Boolean(gate && gate.ipv4Only) }) },
    { summary: true, limit: "npm-ci" },
  );
}

/** Why an attempt ended, in words: a limit (124) is not an exit code the owner can act on. */
function npmCiWhy(result) {
  return result.status === 124
    ? "no progress for too long, trying the next source"
    : `exit code ${result.status === null || result.status === undefined ? "none" : result.status}, trying the next source`;
}

/**
 * After the first source failed: `npm cache verify` once (limited; a failed verify is not a stop), then
 * registry.npmjs.org and the npmmirror mirror. The first success ends the ladder; the last result is returned.
 */
function npmCiFallbacks(root, deps = {}) {
  const log = deps.log || console.error;
  const run = deps.run || require("./with-activity.cjs").withActivityCommand;
  log(`${PREFIX} npm cache verify, then the next sources (registry.npmjs.org, npmmirror)`);
  // Best effort: five quiet minutes without a sign of life, ten at the most.
  run(
    "npm cache verify",
    [],
    "npm",
    ["cache", "verify"],
    { cwd: root },
    { idleMs: 5 * 60_000, hardMs: 10 * 60_000 },
  );
  let result = { status: 1 };
  for (const registry of NPM_CI_REGISTRIES.slice(1)) {
    result = npmCiAttempt(root, registry, deps);
    if (result.status === 0) return result;
    log(`${PREFIX} npm ci (${registry}): ${npmCiWhy(result)}`);
  }
  return result;
}

function npmCi(root, force = false, deps = {}) {
  if (!force && nodeModulesCurrent(root)) {
    console.log(`${PREFIX} node_modules already matches package-lock.json; npm ci not needed`);
    return;
  }
  const once = npmCiAttempt(root, NPM_CI_REGISTRIES[0], deps);
  if (once.status === 0) {
    writeLockStamp(root);
    return;
  }
  (deps.log || console.error)(`${PREFIX} npm ci: ${npmCiWhy(once)}`);
  const again = npmCiFallbacks(root, deps);
  if (again.status !== 0) {
    throw new Error("npm ci failed after every source (default registry, npmjs, npmmirror)");
  }
  writeLockStamp(root);
}

/**
 * The processes whose executable lives under `dir` (Windows only: FRIDAY.exe of release\\win-unpacked, its Uninstall, a
 * portable extract). Matched by full path, never by image name, so another app called FRIDAY.exe elsewhere is left alone.
 * Returns [{ pid, name }]; an unreadable list is empty.
 */
function processesUnder(dir, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== "win32") return [];
  const run = deps.run || spawnDirect;
  const prefix = path.resolve(dir).replace(/'/g, "''");
  const script =
    "$p = '" +
    prefix +
    '\\\'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($p, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { "$($_.ProcessId)|$($_.Name)" }';
  const out = run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (!out || out.status !== 0) return [];
  const own = deps.pid || process.pid;
  return String(out.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim().split("|"))
    .filter(([pid, name]) => /^\d+$/.test(pid) && name && Number(pid) !== own)
    .map(([pid, name]) => ({ pid: Number(pid), name }));
}

/** Stops FRIDAY's own processes under `dir` by pid (whole tree). Returns the names it stopped; never throws. */
function stopProcessesUnder(dir, deps = {}) {
  const found = processesUnder(dir, deps);
  const run = deps.run || spawnDirect;
  for (const { pid } of found) {
    try {
      run("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
      /* the removal below reports what stayed locked */
    }
  }
  return found.map((item) => item.name);
}

/** The text of a removal that a running or scanned file blocked, naming what to close. */
function lockedOutputMessage(dir, error) {
  const code = error && error.code ? ` (${error.code})` : "";
  return (
    `cannot clear ${dir}${code}: a file in it is in use. Close FRIDAY (release\\win-unpacked), any Explorer window ` +
    `or antivirus scan on that folder, then run the build again.`
  );
}

function cleanOutputs(root, deps = {}) {
  const log = deps.log || console.log;
  const remove = deps.remove || removeTree;
  // An injected remover is the only one there is: the same function is tried again, the real one gets the longer budget.
  const removePatiently = deps.removePatiently || (deps.remove ? remove : removeTreePatiently);
  const release = path.join(root, "release");
  const stopped = stopProcessesUnder(release, deps);
  if (stopped.length) {
    log(
      `${PREFIX} stopped ${[...new Set(stopped)].join(", ")} still running from release\\ so it can be rebuilt`,
    );
  }
  for (const dir of [release, path.join(root, "dist-desktop")]) {
    const locked = (error) => error && /^(EBUSY|EPERM|ENOTEMPTY|EACCES)$/.test(String(error.code));
    try {
      remove(dir);
    } catch (first) {
      if (!locked(first)) throw first;
      log(
        `${PREFIX} clearing ${path.basename(dir)}\\ (waiting up to 15 s for antivirus or Explorer to let go)`,
      );
      try {
        removePatiently(dir);
      } catch (error) {
        if (locked(error)) throw new Error(lockedOutputMessage(dir, error));
        throw error;
      }
    }
  }
}

/**
 * Free space the build needs on the checkout's drive: release (installer, portable, unpacked), caches and the self-check.
 * The one number is `buildNeedGb` of config/setup-thresholds.json, which setup's plan also holds back when the build runs it.
 */
const BUILD_NEED_GB = require("../electron/setup-thresholds.cjs").load().buildNeedGb;

/**
 * Stops a Windows build early, before any download or pack, when the drive the build writes to is too small.
 * Returns "" when fine or unknown; otherwise the message.
 */
function buildDiskProblem(root, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== "win32") return "";
  const measured = (deps.freeBytes || require("./doctor-probes.cjs").freeBytesSync)(root);
  if (typeof measured !== "number" || !Number.isFinite(measured)) return "";
  // The old release\ and dist-desktop\ are deleted by this build before it writes (cleanOutputs): their bytes are free
  // space to it, so a rebuild on a near-full drive is not refused for its own previous output.
  const outputs = deps.outputBytes || ((dir) => folderBytes(dir));
  let reclaim = 0;
  for (const dir of [path.join(root, "release"), path.join(root, "dist-desktop")]) {
    const bytes = fs.existsSync(dir) || deps.outputBytes ? outputs(dir) : 0;
    if (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0) reclaim += bytes;
  }
  const free = measured + reclaim;
  const freeGb = free / 1e9;
  if (freeGb >= BUILD_NEED_GB) return "";
  const drive = path.parse(path.resolve(root)).root || root;
  return `free ${freeGb.toFixed(1)} GB on ${drive}, the build needs ${BUILD_NEED_GB} GB (release, caches and the packaged self-check are written under ${root}). Free some space or move the checkout, then run the build again.`;
}

function applyChannel(root, options) {
  const file = path.join(root, "resources", "build-channel.json");
  if (options.channel === "production") {
    removeTree(file);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        channel: "test",
        ref: options.ref || "",
        commit: options.commit || "",
        runId: process.env.GITHUB_RUN_ID || "",
        builtAt: "pipeline",
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * Who is building, as the update manifest and friday-bundle.json record it. A hosted workflow (GITHUB_ACTIONS) is
 * `test` on the test channel and `release` otherwise; every local run (the CMD build, an npm script, a plain node call)
 * is `cmd`, so a local `--channel test` run is not labelled as a hosted one.
 */
function manifestCaller(options, env = process.env) {
  if (String(env.GITHUB_ACTIONS || "") !== "true") return "cmd";
  return options.channel === "test" ? "test" : "release";
}

/** The arguments of scripts/release-manifest.cjs for this run. */
function manifestArgs(options, { version, notes = false, env = process.env } = {}) {
  const args = [
    "--version",
    version,
    "--channel",
    options.channel === "test" ? "test" : "stable",
    "--caller",
    manifestCaller(options, env),
  ];
  if (notes) args.push("--notes", "release-notes.md");
  if (options.releaseType) args.push("--type", options.releaseType);
  // The commit the build record names is the tree that was built, given by the caller (Test Build passes the ref's
  // HEAD); without it release-manifest reads git HEAD of this checkout itself.
  if (/^[0-9a-f]{7,64}$/i.test(String(options.commit || ""))) args.push("--commit", options.commit);
  // A portable-only build has no installer to list: the manifest then takes the portable EXE as its primary artifact.
  // Named only then, so a build with an NSIS target keeps the strict rule (a stable manifest needs an installer).
  const targets = Array.isArray(options.targets)
    ? options.targets.filter((target) => target !== "dir")
    : [];
  if (targets.length && !targets.includes("nsis")) args.push("--targets", targets.join(","));
  return args;
}

/**
 * The signing certificate file this environment names: CSC_LINK (electron-builder's own name, which the inline hook
 * scripts/no-sign.cjs reads), WIN_CSC_LINK, or FRIDAY_PFX (what the friday-build action and the owner's own setup
 * pass). One answer for the request check, the electron-builder environment and the sign-hook phase.
 */
function certificatePath(env = process.env) {
  return String(env.CSC_LINK || env.WIN_CSC_LINK || env.FRIDAY_PFX || "");
}

function signingRequested(options, env = process.env) {
  if (options.sign === "off" || options.sign === "false") return false;
  return Boolean(certificatePath(env));
}

/** Names under which a signing certificate or its password reaches electron-builder, signtool and our own hook. */
const SIGNING_ENV = Object.freeze([
  "CSC_LINK",
  "WIN_CSC_LINK",
  "CSC_KEY_PASSWORD",
  "WIN_CSC_KEY_PASSWORD",
  "FRIDAY_PFX",
  "FRIDAY_PFX_PASSWORD",
]);

/**
 * The signing names, held by this process alone. The build starts dozens of children (the toolchain staging, the
 * renderer bundle, the packaged app at verify-boot, a kernel at readiness, the installer smoke) and several of them
 * run packages installed at run time; none of them needs the certificate or its password. `holdSigningEnv` takes the
 * names out of the process environment (so no child inherits them), `withSigningEnv` hands them to the two phases
 * that sign (electron-builder with its inline hook at package, sign-windows.ps1 at sign-hook), and
 * `releaseSigningEnv` forgets them once the last of those phases is over. A certificate file the friday-build action
 * wrote for this one run (`FRIDAY_PFX_DISPOSABLE=1`) is deleted then as well; the owner's own PFX never is.
 */
const signingVault = { held: null, disposable: false };

function holdSigningEnv(env = process.env) {
  const held = signingVault.held ? { ...signingVault.held } : {};
  for (const name of SIGNING_ENV) {
    if (env[name] !== undefined && env[name] !== "") held[name] = String(env[name]);
    delete env[name];
  }
  if (String(env.FRIDAY_PFX_DISPOSABLE ?? "") === "1") signingVault.disposable = true;
  delete env.FRIDAY_PFX_DISPOSABLE;
  signingVault.held = Object.keys(held).length ? held : null;
  return signingVault.held ? Object.keys(signingVault.held) : [];
}

function withSigningEnv(env = process.env) {
  return signingVault.held ? { ...env, ...signingVault.held } : { ...env };
}

function releaseSigningEnv({ removeFile = true } = {}) {
  const held = signingVault.held;
  const disposable = signingVault.disposable;
  signingVault.held = null;
  signingVault.disposable = false;
  if (!held || !removeFile || !disposable) return "";
  const pfx = certificatePath(held);
  if (!pfx) return "";
  try {
    fs.rmSync(pfx, { force: true });
    return pfx;
  } catch {
    // The friday-build action removes the file again in an always() step.
    return "";
  }
}

/**
 * The environment electron-builder runs in. With `--sign off` the certificate is taken out of it: the inline signing
 * hook (scripts/no-sign.cjs) reads CSC_LINK itself, so an environment that still carried it would sign the files while
 * the report said "unsigned". The caller's own environment is not edited.
 */
function builderChildEnv(options, env = withSigningEnv(process.env)) {
  const out = { ...env };
  if (options && (options.sign === "off" || options.sign === "false")) {
    for (const name of SIGNING_ENV) delete out[name];
    return out;
  }
  // A certificate named only as FRIDAY_PFX is handed on as CSC_LINK, so the inline hook signs the installer before
  // electron-builder measures it for latest.yml and the block map. Without this the sign-hook phase signed it
  // afterwards and the update metadata no longer matched the file.
  if (!out.CSC_LINK && !out.WIN_CSC_LINK && out.FRIDAY_PFX) {
    out.CSC_LINK = out.FRIDAY_PFX;
    if (!out.CSC_KEY_PASSWORD && out.FRIDAY_PFX_PASSWORD)
      out.CSC_KEY_PASSWORD = out.FRIDAY_PFX_PASSWORD;
  }
  return out;
}

/** SHA-512 (base64, as latest.yml records it) of a file, read in 1 MiB steps. */
function sha512Base64(file) {
  const hash = crypto.createHash("sha512");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("base64");
}

/**
 * Whether latest.yml and the block maps in release/ still describe the installers there. electron-builder writes them
 * from the installer it just built; a signature appended afterwards changes the size and the hash, and an update
 * that trusts them would reject the file or download it whole. Returns the problems (an empty list is clean).
 */
function updateMetadataProblems(releaseDir) {
  const problems = [];
  const latest = path.join(releaseDir, "latest.yml");
  if (fs.existsSync(latest)) {
    const entries = [];
    let current = null;
    for (const line of fs.readFileSync(latest, "utf8").split(/\r?\n/)) {
      const url = /^\s*-\s+url:\s*(.+?)\s*$/.exec(line);
      if (url) {
        current = { name: url[1].replace(/^['"]|['"]$/g, ""), sha512: "", size: NaN };
        entries.push(current);
        continue;
      }
      if (!current) continue;
      if (/^\S/.test(line)) {
        current = null;
        continue;
      }
      const sha = /^\s+sha512:\s*(\S+)/.exec(line);
      const size = /^\s+size:\s*(\d+)/.exec(line);
      if (sha) current.sha512 = sha[1];
      if (size) current.size = Number(size[1]);
    }
    for (const entry of entries) {
      const file = path.join(releaseDir, entry.name);
      if (!fs.existsSync(file)) continue;
      const actual = fs.statSync(file).size;
      if (Number.isFinite(entry.size) && entry.size !== actual) {
        problems.push(
          `latest.yml says ${entry.name} is ${entry.size} bytes (size), the file is ${actual} bytes`,
        );
      }
      if (entry.sha512 && entry.sha512 !== sha512Base64(file)) {
        problems.push(`latest.yml sha512 of ${entry.name} is not the file's SHA-512`);
      }
    }
  }
  let names = [];
  try {
    names = fs.readdirSync(releaseDir).filter((name) => /\.exe\.blockmap$/i.test(name));
  } catch {
    names = [];
  }
  for (const mapName of names) {
    const exe = path.join(releaseDir, mapName.replace(/\.blockmap$/i, ""));
    if (!fs.existsSync(exe)) continue;
    try {
      const diff = require("../electron/differential-download.cjs");
      const described = diff.mapSize(
        diff.parseBlockMap(fs.readFileSync(path.join(releaseDir, mapName))),
      );
      const actual = fs.statSync(exe).size;
      if (described !== actual) {
        problems.push(
          `the block map ${mapName} describes ${described} bytes, the installer is ${actual} bytes`,
        );
      }
    } catch (error) {
      problems.push(`the block map ${mapName} cannot be read: ${error.message}`);
    }
  }
  return problems;
}

/**
 * The sign-hook phase. The PFX password goes to the signing script through the environment, never on a command line
 * (a process list shows arguments). The script skips a file that already carries a Valid signature, so an installer
 * that was signed inline stays byte for byte as electron-builder measured it; after the script, latest.yml and the
 * block maps are checked against the files, and a build whose installer changed afterwards stops here.
 */
function signHook(options, root, deps = {}) {
  const env = deps.env || withSigningEnv(process.env);
  if (!signingRequested(options, env)) {
    for (const line of signingStatusLines(env)) console.log(line);
    return "unsigned";
  }
  const pfx = certificatePath(env);
  if (!pfx || !fs.existsSync(pfx))
    throw new Error("signing certificate path is set but the PFX file is missing");
  const signArgs = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(root, "scripts", "sign-windows.ps1"),
    "-PfxPath",
    pfx,
    "-TargetDir",
    path.join(root, "release"),
  ];
  if (env.EXPECTED_PUBLISHER) signArgs.push("-ExpectedPublisher", env.EXPECTED_PUBLISHER);
  const childEnv = {
    ...env,
    CSC_KEY_PASSWORD:
      env.CSC_KEY_PASSWORD || env.WIN_CSC_KEY_PASSWORD || env.FRIDAY_PFX_PASSWORD || "",
  };
  const run = deps.run || spawnDirect;
  const result = run("powershell", signArgs, { cwd: root, stdio: "inherit", env: childEnv });
  if (!result || result.status !== 0) throw new Error("Authenticode signing failed");
  const problems = updateMetadataProblems(path.join(root, "release"));
  if (problems.length) {
    throw new Error(
      `signing changed the installer after electron-builder wrote latest.yml and the block map, so an update would not match: ${problems.join("; ")}. Sign inline (CSC_LINK with the Windows SDK signtool.exe installed) so the signature exists before they are written`,
    );
  }
  return "signed";
}

/** A build started by the owner on this PC (CMD or npm), not by a hosted workflow. */
function localBuild(options, env = process.env, platform = process.platform) {
  const local = options && (options.caller === "cmd" || options.caller === "npm");
  return Boolean(local) && !env.CI && !env.GITHUB_ACTIONS && platform === "win32";
}

/**
 * Why Doctor does not run inside the build, or "" when it does. A hosted workflow keeps its own checks, a caller that
 * is not the CMD or npm build is not the owner's PC, and an offline build cannot reach the hosts Doctor probes.
 */
function doctorSkip(options, env = process.env, platform = process.platform) {
  if (env.CI || env.GITHUB_ACTIONS) return "hosted CI keeps its own checks";
  if (platform !== "win32") return "Doctor runs on Windows only (setup fetches its models there)";
  if (!localBuild(options, env, platform)) return "Doctor runs in the CMD and npm builds only";
  if (options.offline === true || String(env.FRIDAY_OFFLINE || "") === "1") return "offline build";
  return "";
}

/**
 * Prints this PC's plan once, before anything is downloaded, and sets FRIDAY_PLAN_PRINTED=1 so no later step prints it
 * again. `npm run setup` printed and recorded the full table already, so the build prints only the rows that changed since
 * (`--delta --read-only`; the whole table when nothing was recorded). Never a stop: a plan that could not be made is left to the step
 * that needs it.
 */
function printPcPlan(root, env = process.env, run = spawnDirect) {
  if (String(env.FRIDAY_PLAN_PRINTED ?? "") === "1") return "already printed";
  try {
    console.log(
      consoleTable.say("this PC's plan below decides every model and GPU package", {
        width: consoleTable.lineWidth(env),
      }),
    );
    // Read-only: the build reads the plan setup recorded and never writes setup-plan.json; the closing "PC measure" line
    // (recorded date, or measured now) is printed by the planner after it answered.
    const result = run(
      process.execPath,
      [path.join(root, "scripts", "prefetch-models.cjs"), "--plan", "--delta", "--read-only"],
      {
        cwd: root,
        stdio: "inherit",
      },
    );
    if (result && result.status === 0) {
      env.FRIDAY_PLAN_PRINTED = "1";
      return "printed";
    }
  } catch {
    /* the plan is information; the download steps measure the PC again */
  }
  return "not printed";
}

/**
 * Doctor, once: `doctor.cjs --once` probes everything, repairs what it can and records what it could not (the ledger
 * `<FRIDAY_ROOT>/runtime/doctor-run.json`). A leftover is a NOTICE listed at the end of the build, never a stop, so this
 * never throws for a doctor that exited non-zero; only Ctrl+C (exit 130) propagates. Returns the reason, "" when it passed.
 */
function runDoctorStep(root, env, runNode, log = console.log) {
  try {
    // Doctor reads the recorded plan: it never writes setup-plan.json (one replan after this PC changed is the exception).
    runNode("scripts/doctor.cjs", ["--once"], root, {
      childEnv: { ...env, FRIDAY_PLAN_READONLY: "1" },
    });
    return "";
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    if (/\(130\)/.test(reason)) throw error;
    log(
      consoleTable.say(
        `NOTICE Doctor could not finish (${reason}). The build goes on only when no required item is open (NOT READY FOR BUILD otherwise); what is open is listed at the end.`,
      ),
    );
    return reason;
  }
}

/**
 * The real setup (scripts/setup-windows.ps1, all of it), once. A setup that ends with an error is a NOTICE: the build
 * goes on with what is installed; only Ctrl+C (exit 130) stops it, like Doctor. Returns the exit code.
 */
function runSetupStep(root, env, run = spawnDirect, log = console.log) {
  const result = run(
    "powershell",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      path.join(root, "scripts", "setup-windows.ps1"),
    ],
    { cwd: root, stdio: "inherit", env: { ...env } },
  );
  const code = result && typeof result.status === "number" ? result.status : 1;
  if (code === 130) throw new Error("scripts/setup-windows.ps1 failed (130)");
  if (code !== 0) {
    log(
      consoleTable.say(
        `NOTICE setup ended with exit code ${code}: the reasons are listed above. Doctor runs once next; a required item still open stops the build with NOT READY FOR BUILD.`,
      ),
    );
  }
  return code;
}

const nodeRunner = runNode;
const setupRunner = runSetupStep;
const toolchainRunner = ensureToolchain;
const npmCiRunner = npmCi;

/**
 * The first phase. A build the owner starts on this PC (build-windows.cmd, an npm script) runs the real setup once and
 * ONE `doctor --once` before the 13 phases: build-windows.cmd does both as its parts 1 and 2 and the shared run id
 * (scripts/run-state.cjs) tells this phase so, which then prints one line and runs only the engines gate; an npm build
 * without the cmd runs both here, each once. A doctor leftover is a NOTICE, never a stop. Hosted CI and every other
 * caller keep the old list (the toolchain, the engines gate, npm ci, Electron, the agent tools, the Python setup, the
 * runtime folders, the environment check, the registry): the workflow already ran setup and doctor as its own steps.
 * The injected functions are for the tests.
 */
function prepareEnvironment(
  options,
  root,
  {
    runNode = nodeRunner,
    runSetup = setupRunner,
    ensureToolchain = toolchainRunner,
    npmCi = npmCiRunner,
    printPlan = printPcPlan,
    env = process.env,
    platform = process.platform,
    stamps = verifiedStamp,
    nodeModulesCurrent: modulesCurrent = nodeModulesCurrent,
    state = runStateLib,
    stateRoot,
    gate = buildGate.decide,
    refresh = buildGate.refresh,
    log = console.log,
  } = {},
) {
  const withDoctor = doctorSkip(options, env, platform) === "";
  const local = localBuild(options, env, platform);
  // The build is the owner of the closing blocks of this command: every step it starts prints "N items open, listed at
  // the end" and shares one record of what was already listed, so the open items appear once, in the FRIDAY BUILD READY table.
  if (!setupNotices.summaryOwner(env)) env.FRIDAY_SUMMARY_OWNER = "build";
  if (!env.FRIDAY_NOTICE_LIST_FILE) {
    env.FRIDAY_NOTICE_LIST_FILE = path.join(
      os.tmpdir(),
      `friday-notices-listed-${process.pid}-${Date.now()}.json`,
    );
  }
  const ownerRun =
    Boolean(options && (options.caller === "cmd" || options.caller === "npm")) &&
    !env.CI &&
    !env.GITHUB_ACTIONS;
  if (ownerRun) {
    const at = { root: stateRoot };
    const { runId } = state.begin({ by: "build", env, ...at });
    // A step that FAILED or is still `running` (a crash, a reboot, a closed window) is not finished: it continues from
    // the setup ledger (scripts/setup-ledger.cjs), which names the items that are not verified yet.
    const finished = (step) => {
      const record = state.ran(step, { ...at, runId });
      return record && record.state !== "running" && record.state !== "failed" ? record : null;
    };
    const resume = (step) => {
      const record = state.ran(step, { ...at, runId });
      return record && (record.state === "failed" || record.state === "running")
        ? resumeLine(step, record.state, stateRoot)
        : "";
    };
    state.mark("build", { state: "running" }, { ...at, runId });
    // The ONE readiness verdict (scripts/setup-readiness.cjs): a REQUIRED item still open after setup and the one Doctor pass
    // ends the build here with NOT READY FOR BUILD and the fix of each item, before any phase packages anything. An item
    // FRIDAY installs later from Install Manager / Models never stops or repeats anything.
    const requireReady = () => {
      const verdict = readiness.assessNotices(setupNotices.readNotices(stateRoot));
      readiness.persist(verdict, { ...(stateRoot ? { root: stateRoot } : {}), by: "build" });
      if (verdict.ready) return;
      for (const line of readiness.verdictLines(verdict)) log(consoleTable.say(line));
      throw new Error(
        `NOT READY FOR BUILD: ${verdict.blockers.map((row) => row.label).join(", ")}`,
      );
    };
    // The recorded readiness of this PC (scripts/build-gate.cjs) decides what runs before the phases: ready -> neither setup
    // nor Doctor; setup done but a required item open -> Doctor once and never setup again; nothing recorded -> both. The
    // CMD file asked the same question first and passes its answer (FRIDAY_SKIP_SETUP, FRIDAY_SKIP_DOCTOR).
    const skipped = {
      setup: env.FRIDAY_SKIP_SETUP === "1",
      doctor: env.FRIDAY_SKIP_DOCTOR === "1",
    };
    // A step that already has a record IN THIS RUN (finished, failed or interrupted) is continued by the logic below instead.
    const freshRun =
      !state.ran("setup", { ...at, runId }) && !state.ran("doctor", { ...at, runId });
    if (freshRun && !skipped.setup && !skipped.doctor && options.caller !== "cmd" && withDoctor) {
      let verdict = gate({ root: stateRoot, env });
      if (verdict && verdict.state === "refresh") {
        // Only the dependency files changed: the packages are refreshed here and the build starts; Doctor runs only when that fails.
        log(consoleTable.say(`${PREFIX} ${verdict.reason}`));
        const done = refresh({ root: stateRoot, project: root, env, log });
        verdict =
          done && done.ok
            ? {
                state: "ready",
                reason: "the packages are refreshed; neither setup nor Doctor runs",
                record: verdict.record,
                quiet: true,
              }
            : {
                state: "doctor",
                reason: `the refresh did not finish (${(done && done.reason) || "unknown"}); Doctor runs once`,
                record: verdict.record,
              };
      }
      if (verdict && verdict.state !== "setup") {
        if (!verdict.quiet) log(consoleTable.say(`${PREFIX} ${verdict.reason}`));
        skipped.setup = true;
        skipped.doctor = verdict.state === "ready" || verdict.state === "notReady";
        if (verdict.state === "notReady") {
          for (const step of ["setup", "doctor"])
            state.mark(
              step,
              { state: "done", mode: "recorded", exit: 0, skipped: true, ready: false },
              { ...at, runId },
            );
          const open = ((verdict.record && verdict.record.blockers) || []).map(
            (row) => row.label || row.id,
          );
          for (const line of buildGate.finalCheck({ root: stateRoot }).lines)
            log(consoleTable.say(line));
          throw new Error(`NOT READY FOR BUILD: ${open.join(", ")}`);
        }
      }
    }
    for (const step of ["setup", "doctor"]) {
      if (skipped[step] && !finished(step))
        state.mark(
          step,
          { state: "done", mode: "recorded", exit: 0, skipped: true, ready: skipped.doctor },
          { ...at, runId },
        );
    }
    if (skipped.setup && skipped.doctor) {
      runNode("scripts/check-engines.cjs", [], root);
      // The ready road skips setup, so the lockfile lag is still reported here: read-only, never written, cached six hours.
      if (local)
        runNode("scripts/npm-newest.cjs", [], root, {
          childEnv: { ...env, FRIDAY_LOCK_READONLY: "1" },
        });
      return "environment ready; setup and doctor not repeated (readiness recorded on this PC)";
    }
    if (finished("setup") && finished("doctor")) {
      log(`${PREFIX} setup and doctor ran in parts 1 and 2 of this build; nothing repeats`);
      requireReady();
      runNode("scripts/check-engines.cjs", [], root);
      return "environment ready; setup and doctor ran once";
    }
    if (withDoctor) {
      if (!finished("setup") && options.caller === "cmd") {
        // The cmd ran setup as its part 1; it left no record (it ended before it began one). Never a second setup.
        const open = resume("setup");
        const recorded = state.ran("setup", { ...at, runId });
        if (open) log(consoleTable.say(`NOTICE ${open}`));
        log(
          consoleTable.say(
            recorded
              ? `NOTICE setup ended as ${recorded.state} in this run, so it is not run a second time. Doctor runs once next; a required item still open stops the build with NOT READY FOR BUILD.`
              : "NOTICE setup left no record in this run, so it is not run a second time. Doctor runs once next; a required item still open stops the build with NOT READY FOR BUILD.",
          ),
        );
      } else if (!finished("setup")) {
        const open = resume("setup");
        if (open) log(`${PREFIX} ${open}`);
        state.mark("setup", { state: "running" }, { ...at, runId });
        const code = runSetup(root, env, undefined, log);
        const exit = typeof code === "number" ? code : code && code.status === 0 ? 0 : 1;
        if (!finished("setup")) {
          state.mark("setup", { state: exit === 0 ? "done" : "failed", exit }, { ...at, runId });
        }
      }
      const setupReady =
        typeof state.readyOf === "function" && state.readyOf("setup", { ...at, runId });
      if (!finished("doctor") && setupReady) {
        // Setup ended ready (nothing required open): Doctor has nothing to repair and does not run.
        log(consoleTable.say(`${PREFIX} setup left nothing required open; doctor does not run`));
        state.mark(
          "doctor",
          { state: "done", mode: "once", exit: 0, ready: true, blockers: 0 },
          { ...at, runId },
        );
      }
      if (!finished("doctor")) {
        state.mark("doctor", { state: "running", mode: "once" }, { ...at, runId });
        const problem = runDoctorStep(root, env, runNode, log);
        if (!finished("doctor")) {
          state.mark(
            "doctor",
            { state: problem ? "failed" : "done", mode: "once", exit: problem ? 1 : 0 },
            { ...at, runId },
          );
        }
      }
      requireReady();
      runNode("scripts/check-engines.cjs", [], root);
      return "environment ready; setup and doctor ran once";
    }
  }
  // Only the owner's own build reads and writes the verified stamps (<FRIDAY_ROOT>/runtime/verified-stamps.json).
  const record = local ? stamps : null;
  ensureToolchain(root, env, platform, { stamps: record, log });
  runNode("scripts/check-engines.cjs", [], root);
  if (local) printPlan(root, env);
  // The newest stable npm packages inside the declared ranges (electron, electron-builder, vite, ...): package-lock.json is
  // brought up to them before npm ci reads it. Silent when the lockfile already holds them; once per run.
  // The build never rewrites the tracked package-lock.json: it only reports how far behind it is (npm run setup updates it).
  if (local)
    runNode("scripts/npm-newest.cjs", [], root, {
      childEnv: { ...env, FRIDAY_LOCK_READONLY: "1" },
    });
  // npm ci and the Electron binary: one line when they were verified a short while ago and are still in place.
  const reused = verifiedHit("node-deps", {
    env,
    stamps: record,
    log,
    present: () => modulesCurrent(root, env),
  });
  if (!reused) {
    npmCi(root);
    const electron = runNode("scripts/ensure-electron.cjs", ["--quiet"], root);
    // Not stamped as verified while the NSIS tools are open: the next build checks them again.
    if (record && !electron.notice) record.record("node-deps", { by: "build" });
  }
  // The agent tools (search, Git, build tools, Docker, Sandbox, CUDA), before Python (they need none): a tool that cannot be installed is a NOTICE.
  runNode("scripts/prefetch-toolkit.cjs", ["--no-update"], root);
  // Every phase of the Python environment, the engines and the models in the owner's order (no flag = all of them).
  // Each phase prints one line when it was verified a short while ago, so a build right after setup repeats nothing.
  runNode("scripts/setup-python.cjs", [], root);
  runNode("scripts/init-runtime.cjs", [], root);
  runNode("scripts/check-environment.cjs", ["--fix", "--summary"], root);
  runNode("scripts/env-registry.cjs", ["repair"], root);
  return "environment ready";
}

/** The check counts verify-build wrote (`{passed, skipped, failed}`), or null when the file is not there or unreadable. */
function readVerifyTally(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
    const counts = {
      passed: number(parsed.passed),
      skipped: number(parsed.skipped),
      failed: number(parsed.failed),
    };
    fs.rmSync(file, { force: true });
    return counts;
  } catch {
    return null;
  }
}

function runPhase(phase, options, root) {
  if (phase === "prepare-environment") {
    const diskProblem = buildDiskProblem(root);
    if (diskProblem) throw new Error(diskProblem);
    applyBuildCache(root);
    // A step the build cannot run without (the toolchain, Node.js and npm, npm ci, the Electron binary, the Python
    // environment, the runtime folders, the build tools) stops the build with the reason. What can wait (the agent
    // tools, a model, a voice package, a Tesseract language) is a NOTICE: recorded, listed at the end of the build,
    // finished later in FRIDAY > Install Manager / Models. The toolchain comes first: Git, PowerShell, FFmpeg,
    // Tesseract and the Visual C++ runtime are checked (and installed from the official source when missing) before
    // npm ci, so a PC that has Node.js but not the rest is not discovered late.
    const stale = require("./explicit-python.cjs").dropStalePython(process.env);
    if (stale)
      console.log(
        `${PREFIX} FRIDAY_PYTHON pointed at ${stale}, which is gone; using the Python setup created.`,
      );
    // A Node.js / npm update left by the last `npm run setup` finishes before anything starts.
    // The phase fails with the reason (so the closing table and the last-build result are written); Doctor, which has no table, exits.
    require("./running-tools-upgrade.cjs").waitForPending({
      onBusy: () => {
        throw new Error(
          "the Node.js / npm update window from the last setup is still open: answer its Windows prompt and wait until it says it is done, then run the build again",
        );
      },
    });
    return prepareEnvironment(options, root);
  }
  if (phase === "verify-versions") {
    runNode("scripts/release-engine.cjs", ["heal"], root);
    runNode("scripts/release-engine.cjs", ["verify"], root);
    runNode("scripts/verify-deps.cjs", [], root);
    return "version verified";
  }
  if (phase === "stage-toolchain") {
    if (options.version) {
      runNode("scripts/release-engine.cjs", ["stamp", "--version", options.version], root);
    }
    if (process.env.FRIDAY_SKIP_TOOLCHAIN_STAGE === "1") {
      throw new Error(
        "toolchain staging was turned off — refusing to build a small EXE. Unset FRIDAY_SKIP_TOOLCHAIN_STAGE.",
      );
    }
    const offline = options.offline === true || process.env.FRIDAY_OFFLINE === "1";
    return stage
      .beforePack({ offline, buildPhase: true })
      .then((result) => {
        if (!result || result.skipped) {
          throw new Error("toolchain staging produced nothing — refusing a small EXE");
        }
        const stamped = options.version ? `stamped ${options.version}; ` : "";
        // The packs AND the wheelhouse, in the words of the command line run (stage.stageSummary), never the packs alone.
        return `${stamped}staged ${stage.stageSummary(result)}`;
      })
      .catch((error) => {
        const message = error && error.message ? error.message : String(error);
        throw new Error(
          `toolchain staging failed (${message}). No network, or a SHA-256 mismatch, stops the build before a small EXE is written.`,
        );
      });
  }
  if (phase === "build-renderer") {
    cleanOutputs(root);
    // Heal first: a node_modules without the build scripts gets a real install instead of a "not recognized" stop.
    const missing = missingBuildTools(root);
    if (missing.length) {
      console.log(
        `${PREFIX} build tools missing from node_modules (${missing.join(", ")}); installing the dependencies again`,
      );
      npmCi(root, true);
      const still = missingBuildTools(root);
      if (still.length)
        throw new Error(`build tools are still missing after npm ci: ${still.join(", ")}`);
    }
    // On a real console the bundle builds under the live line: no list of 170 files, one moving line while it works
    // and one summary at the end. A log (CI, a file) keeps vite's own report.
    const winSpawn = require("./win-spawn.cjs");
    const plan = winSpawn.viteBuildPlan(root);
    const built = require("./with-activity.cjs").liveWanted()
      ? require("./with-activity.cjs").withActivityCommand(
          "building the interface",
          [path.join(root, "dist-desktop")],
          plan.file,
          [...plan.args, "--logLevel", "warn"],
          { cwd: root },
        )
      : winSpawn.spawnViteBuild(root);
    if (built.status !== 0) throw new Error("renderer bundle failed");
    if (!fs.existsSync(path.join(root, "dist-desktop", "index.html"))) {
      throw new Error("renderer bundle missing — build failed");
    }
    return "renderer built";
  }
  if (phase === "package") {
    applyChannel(root, options);
    const packArgs = ["--win"];
    if (options.targets.includes("dir") && options.targets.length === 1) packArgs.push("--dir");
    else packArgs.push(...options.targets.filter((target) => target !== "dir"));
    if (options.channel === "test") {
      packArgs.push(
        "-c.appId=dev.friday.desk.test",
        "-c.productName=FRIDAY Test",
        "-c.win.executableName=FRIDAY",
        "-c.nsis.shortcutName=FRIDAY Test",
        "-c.nsis.menuCategory=FRIDAY Test",
        "-c.nsis.uninstallDisplayName=FRIDAY Test - Personal AI Assistant",
      );
    }
    const written = writeBuiltins({ root, version: options.version });
    const builtinCount = Object.values(written.trees).reduce((sum, list) => sum + list.length, 0);
    checkCustomItems({ root, trees: written.trees });
    const buildVersion = artifactVersion(root, options);
    const info = writeBuildInfoBefore({ root, version: buildVersion });
    runNode("scripts/electron-pack.cjs", packArgs, root, { childEnv: builderChildEnv(options) });
    writeBuildInfoAfter({ root, info, version: buildVersion });
    return `packaged ${packArgs.join(" ")}; builtins.json lists ${builtinCount} built-ins`;
  }
  if (phase === "packaged-requires") {
    runNode("scripts/packaged-requires.cjs", [], root);
    return "packaged requires resolved";
  }
  if (phase === "sign-hook") return signHook(options, root);
  if (phase === "manifest") {
    if (options.targets.length === 1 && options.targets[0] === "dir") {
      return "not run: an unpacked folder has no installer manifest";
    }
    const engine = require("./release-engine.cjs");
    const identity = engine.readCanonicalIdentity({ root });
    const version = options.version || identity.releaseVersion;
    const args = manifestArgs(options, {
      version,
      notes: fs.existsSync(path.join(root, "release-notes.md")),
    });
    runNode("scripts/release-manifest.cjs", args, root);
    return options.channel === "test"
      ? "test checksums written; stable channel files are this run's test manifest only"
      : "update manifest written";
  }
  if (phase === "verify-artifacts") {
    const mode = verifyModeFor(options.targets);
    const verifyArgs = [mode, "--skip-packaged-requires"];
    if (options.strict) verifyArgs.push("--strict");
    if (options.channel === "production" && mode !== "dir") {
      const engine = require("./release-engine.cjs");
      const identity = engine.readCanonicalIdentity({ root });
      verifyArgs.push("--version", options.version || identity.releaseVersion, "--manifest");
    }
    // verify-build writes how many checks passed and were skipped to this file; the closing table prints the counts.
    const tally = path.join(root, "release", ".verify-build-tally.json");
    fs.rmSync(tally, { force: true });
    let counts = null;
    try {
      runNode("scripts/verify-build.cjs", verifyArgs, root, {
        childEnv: { ...process.env, FRIDAY_VERIFY_TALLY: tally },
      });
    } finally {
      counts = readVerifyTally(tally);
    }
    assertBuiltins(path.join(root, "release", "win-unpacked", "resources"));
    if (!options.targets.includes("dir") || options.targets.length > 1) {
      const manifest = resolvedManifest(root);
      if (stage.stagePlan(manifest).packs.length && !installerBounds(manifest).sum) {
        throw new Error(
          "the toolchain record has no pack sizes, so the size floor of the installer cannot be checked - run the build from the toolchain step (npm run build:win) so the packs are resolved and staged",
        );
      }
      assertPackagedLayout({
        releaseDir: path.join(root, "release"),
        manifest,
        checkSha: true,
        targets: options.targets,
        wheels: lockedWheels(root, manifest),
        version: artifactVersion(root, options),
      });
    }
    return counts
      ? `artifacts verified: ${consoleTable.countText(counts.passed, "check")} passed`
      : "artifacts verified";
  }
  if (phase === "verify-boot") {
    // Only the packaged FRIDAY.exe is booted, and nothing is repaired in the middle of a build: setup and Doctor already
    // vouch for the Python environment, the kernel storage and the development Electron.
    runNode("scripts/verify-boot.cjs", ["--packaged", "--no-repair"], root);
    return "boot verified";
  }
  if (phase === "readiness") {
    const skip = readinessSkip(options);
    if (skip) return skip;
    runNode("scripts/readiness-test.cjs", ["--pack"], root);
    return "readiness passed";
  }
  if (phase === "packaged-self-check") {
    // The unpacking and the probes run synchronously in this process: a ticker process beside them prints what is going on
    // and the time (a runner injected by a test is called as it is).
    const selfCheck = (input) =>
      options.runner
        ? runPackagedSelfCheck(input)
        : require("./with-activity.cjs").withActivity(
            "unpacking the packaged Python, whisper and Node, then probing them",
            [path.join(root, "release", "self-check")],
            () => runPackagedSelfCheck(input),
            { first: 4000, every: 10000 },
          );
    const detail = selfCheck({
      platform: options.platform,
      unpackDir: options.unpackDir,
      root,
      runner: options.runner,
      extract: options.extract,
      manifest: options.manifest,
      workDir: options.workDir,
      offline: options.offline === true,
    });
    // The check unpacks Python, whisper and Node (hundreds of MB, plus the pip it installed) beside the installer.
    // On the owner's PC that folder is not an output, so it is removed once the check has passed.
    if ((options.caller === "cmd" || options.caller === "npm") && !options.workDir) {
      try {
        removeTree(path.join(root, "release", "self-check"));
      } catch {
        /* a folder that stays only costs disk; the next build clears release\ */
      }
    }
    return detail;
  }
  if (phase === "installer-smoke") {
    const elsewhere = installerSmokeElsewhere(options);
    if (elsewhere && options.targets.includes("nsis")) return elsewhere;
    if (process.platform !== "win32" || !options.targets.includes("nsis")) {
      return "not run: the installer check runs on Windows when an NSIS target was packaged";
    }
    const skip = installerSmokeSkip(options);
    if (skip) return skip;
    const releaseDir = path.join(root, "release");
    const version = artifactVersion(root, options);
    const setup = releaseArtifacts(releaseDir, version).setup;
    if (!setup) throw new Error(`installer smoke found no Setup EXE for version ${version}`);
    const product = options.channel === "test" ? "FRIDAY Test" : "FRIDAY";
    const result = require("./with-activity.cjs").withActivityCommand(
      "installing, starting and uninstalling FRIDAY to prove the installer",
      [],
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(root, "scripts", "windows-installer-smoke.ps1"),
        "-Installer",
        path.join(releaseDir, setup),
        "-Product",
        product,
        "-ReleaseDir",
        releaseDir,
      ],
      { cwd: root },
      // A smoke test that prints nothing for 10 minutes, or runs 25 minutes, is stopped and said so.
      { idleMs: 10 * 60_000, hardMs: 25 * 60_000, summary: true },
    );
    if (result.status !== 0) throw new Error("installer lifecycle smoke failed");
    return "installer smoke passed";
  }
  throw new Error(`unknown phase ${phase}`);
}

/**
 * The PC-level toolchain, checked and installed before anything else on Windows:
 * scripts/setup-windows.ps1 -ToolchainOnly reuses every tool that meets its floor and
 * installs the latest stable release of a missing or older one from the official
 * source. Not run on hosted CI (the runner image owns its toolchain). A tool that
 * cannot be installed throws, with the reason printed above.
 */
function ensureToolchain(root, env = process.env, platform = process.platform, deps = {}) {
  if (platform !== "win32") return "not run: toolchain setup runs on Windows only";
  if (env.CI || env.GITHUB_ACTIONS) return "not run: hosted CI keeps its own toolchain";
  // The Windows PATH is read once (a PowerShell start), whichever step asks.
  let latest;
  const read = () =>
    latest === undefined ? (latest = (deps.readPath || readWindowsPath)()) : latest;
  const stamps = deps.stamps || null;
  const log = deps.log || console.log;
  // A caller that already ran the -ToolchainOnly pass sets FRIDAY_TOOLCHAIN_DONE=1: it is not run a second time, but
  // the PATH is still read below. (build-windows.cmd runs the whole setup instead; this is the path of the other callers.)
  let verified = null;
  if (String(env.FRIDAY_TOOLCHAIN_DONE || "") !== "1" && stamps) {
    // Setup (or an earlier build) verified the toolchain a short while ago on this same PC and its key tools are still
    // on PATH: one line instead of the whole PowerShell pass.
    const merged = mergedPath(env, read);
    verified = verifiedHit("toolchain", {
      env,
      stamps,
      log,
      present: () => toolsOnPath(["git", "ffmpeg"], merged, deps.exists || fs.existsSync),
    });
  }
  if (!verified && String(env.FRIDAY_TOOLCHAIN_DONE || "") !== "1") {
    const run = deps.run || spawnDirect;
    const result = run(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(root, "scripts", "setup-windows.ps1"),
        "-ToolchainOnly",
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (!result || result.status !== 0) {
      throw new Error(
        "the Windows toolchain is not complete (scripts\\setup-windows.ps1 -ToolchainOnly failed, see above). Fix it, then run npm run doctor",
      );
    }
  }
  // A tool installed just now is not on this process's PATH yet; read the new PATH once.
  mergedPath(env, read, true);
  if (stamps && !verified && String(env.FRIDAY_TOOLCHAIN_DONE || "") !== "1") {
    // The pass stamps itself (its own counts stay). The build stamps only a pass that left no open toolchain notice: a
    // pass that raised one (a runtime that did not install) is not verified, and a stamp would say it was.
    try {
      const open = deps.openToolchainNotices
        ? deps.openToolchainNotices()
        : setupNotices
            .readNotices(root)
            .some(
              (item) =>
                setupNotices.isRealFailure(item) &&
                require("./setup-categories.cjs").categoryOf(item) === 2,
            );
      if (!open && !stamps.fresh("toolchain", 1)) stamps.record("toolchain", { by: "build" });
    } catch {
      /* the stamp is a convenience: the next run then runs the pass in full */
    }
  }
  return "toolchain ready";
}

/**
 * The PATH this process would have after the Windows PATH was read (a tool installed a moment ago is not in it yet).
 * With `apply` the merged value is written into `env`; without, `env` is left alone. One key, each folder once.
 */
function mergedPath(env, read, apply = false) {
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path") || "PATH";
  const latest = read();
  const value = latest ? require("./win-path.cjs").mergePaths(env[key], latest) : env[key];
  if (apply && latest) env[key] = value;
  return String(value || "");
}

/** True when every command in `names` is a .exe, .cmd or .bat in some folder of the Windows `pathText`. */
function toolsOnPath(names, pathText, exists = fs.existsSync) {
  const folders = String(pathText || "")
    .split(";")
    .map((folder) => folder.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  return names.every((name) =>
    folders.some((folder) =>
      [".exe", ".cmd", ".bat"].some((ext) => exists(path.win32.join(folder, `${name}${ext}`))),
    ),
  );
}

/**
 * `stamps.fresh` for one step of the build: the stamp is believed only when it is younger than FRIDAY_VERIFIED_MINUTES
 * (default 360), FRIDAY_FORCE is not 1 and `present()` (a stat-only check of what the step leaves behind) still holds.
 * Prints the one line `[FRIDAY] ok  <step>  verified N min ago` and returns the hit, else null (the step then runs in
 * full). Never throws.
 */
function verifiedHit(name, { env = process.env, stamps, log = console.log, present } = {}) {
  if (!stamps || String(env.FRIDAY_FORCE || "") === "1") return null;
  try {
    const hit = stamps.fresh(name, stamps.verifiedMinutes(env));
    if (!hit || (present && !present())) return null;
    log(stamps.stageLine(name, hit));
    return hit;
  } catch {
    return null;
  }
}

/**
 * The one true line a build prints when a step it would skip ended badly: how it ended and what the setup ledger still
 * lists as not verified (the next run continues with exactly those). "" when the ledger lists nothing.
 */
function resumeLine(step, endedAs, root) {
  try {
    const summary = require("./setup-ledger.cjs").resumeSummary({ root });
    if (!summary.open) return "";
    const how = endedAs === "failed" ? "ended with errors" : "did not finish";
    return `${step} ${how}; ${summary.open} of ${summary.total} planned items are not verified yet (${summary.failed} failed, ${summary.reboot} waiting for a restart) and are continued from the ledger`;
  } catch {
    return "";
  }
}

function readWindowsPath() {
  // One reader for the registry PATH (Base64 of its UTF-8 bytes): a Hindi or accented folder name stays intact.
  return require("./win-path.cjs").readRegistryPath();
}

function outputText(out) {
  return out && out.status === 0 ? String(out.stdout || "").trim() : "";
}

/** A phase detail that says the phase did not run (the older `skipped:` spelling still counts, so a stored record reads the same). */
function isNotRun(detail) {
  return /^(?:not run|skipped):/.test(String(detail));
}

/**
 * With --strict (PR Validation) a phase that reports "not run:" is a failure.
 * On the Windows runner nothing may be left out, so a silently left-out smoke or
 * self-check can never turn into a green check.
 */
function assertNotSkipped(phase, detail, options) {
  if (options && options.strict && isNotRun(detail)) {
    throw new Error(`${phase} did not run, and --strict does not allow that: ${detail}`);
  }
}

async function runPipeline(options, root = ROOT) {
  const phases = selectedPhases(options);
  // No child of the build inherits the certificate or its password: only package and sign-hook receive them, and
  // after the last of those two that runs they are forgotten (an unselected pair forgets them at once).
  holdSigningEnv(process.env);
  const signingPhases = phases.filter((phase) => phase === "package" || phase === "sign-hook");
  const lastSigningPhase = signingPhases[signingPhases.length - 1] || "";
  const sign = signingRequested(options, withSigningEnv(process.env)) ? "requested" : "unsigned";
  if (!lastSigningPhase) releaseSigningEnv();
  const report = {
    ok: false,
    channel: options.channel,
    version: options.version || null,
    targets: options.targets,
    publish: options.publish,
    sign,
    caller: options.caller,
    phases: [],
    notices: [],
  };
  const runStarted = Date.now();
  const openNotices = () => {
    try {
      return Array.isArray(options.notices) ? options.notices : setupNotices.readNotices();
    } catch {
      return [];
    }
  };
  for (const [index, phase] of phases.entries()) {
    const started = Date.now();
    // The head of every phase, so a long build reads as numbered steps: `build 4/13: build-renderer`.
    console.log(`${PREFIX} build ${index + 1}/${phases.length}: ${phase}`);
    try {
      let detail;
      try {
        detail = await runPhase(phase, options, root);
      } finally {
        if (phase === lastSigningPhase) releaseSigningEnv();
      }
      const text = String(detail);
      assertNotSkipped(phase, text, options);
      report.phases.push({
        name: phase,
        status: isNotRun(text) ? "skipped" : "ok",
        ms: Date.now() - started,
        detail: text,
      });
      console.log(`${PREFIX} ${phase}: ${detail}`);
    } catch (error) {
      releaseSigningEnv();
      const message = error && error.message ? error.message : String(error);
      report.phases.push({
        name: phase,
        status: "failed",
        ms: Date.now() - started,
        detail: message,
      });
      report.ok = false;
      report.notices = openNotices();
      report.totalMs = Date.now() - runStarted;
      fs.mkdirSync(path.dirname(options.report), { recursive: true });
      fs.writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`);
      console.error(`${PREFIX} ${phase} failed: ${message}`);
      return report;
    }
  }
  report.ok = true;
  report.notices = openNotices();
  report.totalMs = Date.now() - runStarted;
  fs.mkdirSync(path.dirname(options.report), { recursive: true });
  fs.writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

/**
 * The Build id line. A folder with no Git record (a downloaded copy) has no commit: say so and what it means for updates,
 * instead of a commit that reads `unknown`.
 */
function buildIdText(info) {
  const commit = String(info.commit || "").slice(0, 7);
  if (commit && info.source === "archive")
    return `Build id ${info.buildId} from commit ${commit}${info.branch ? ` of ${info.branch}` : ""} (the downloaded archive of this folder)`;
  if (commit) return `Build id ${info.buildId} from commit ${commit}`;
  return `Build id ${info.buildId}; this folder is not a Git checkout, so the build names no commit. Settings > Updates > Update the folder brings it up to date from the repository archive.`;
}

/** The one line of total time: `Built in 9m41s`, or how long a build that stopped ran. */
function totalTimeText(report) {
  const phases = Array.isArray(report?.phases) ? report.phases : [];
  const ms = Number.isFinite(Number(report?.totalMs))
    ? Number(report.totalMs)
    : phases.reduce((sum, phase) => sum + (Number(phase.ms) || 0), 0);
  if (!(ms > 0)) return "";
  return report?.ok
    ? `Total time: built in ${consoleTable.formatDuration(ms)}`
    : `Total time: stopped after ${consoleTable.formatDuration(ms)}`;
}

/** What the closing table calls each step: a title the owner reads, not the phase id. */
const STEP_TITLES = {
  "prepare-environment": "PC, setup and doctor",
  "verify-versions": "Version files",
  "stage-toolchain": "Toolchain packs",
  "build-renderer": "App window",
  package: "Installer and portable EXE",
  "packaged-requires": "Packaged files",
  "sign-hook": "Signing",
  manifest: "Update manifest",
  "verify-artifacts": "Build checks",
  "verify-boot": "Boot of the packed app",
  readiness: "Install and chat check",
  "packaged-self-check": "Packaged self-check",
  "installer-smoke": "Installer smoke test",
  placed: "Copy to the FRIDAY folder",
};
const stepTitle = (name) => STEP_TITLES[name] || String(name);

/** The honest next step of a phase that failed, printed under its first error. */
const FAILED_NEXT = {
  "prepare-environment":
    "the message above names the missing tool or folder; run npm run doctor, then npm run build:win",
  "verify-versions":
    "a version in the repository disagrees with config/friday-version.json; run npm run verify:version and fix the file it names",
  "stage-toolchain":
    "a pack named above has no working official source right now; check the network, then run npm run build:win (every source is tried again)",
  "build-renderer":
    "read the build error above (the file and line), run npm run typecheck, then npm run build:win",
  package:
    "the packaging error above names the file or tool; close FRIDAY if it runs from release\\win-unpacked, add an antivirus exclusion for the FRIDAY folder, fix that, then run npm run build:win",
  "packaged-requires":
    "a file the app needs is missing from the package; the line above names it, run npm run build:win again",
  "sign-hook":
    "check the signing certificate path and password in the environment named above, or clear them for an unsigned build, then npm run build:win",
  manifest:
    "the update manifest could not be written; the line above names the file, then run npm run build:win",
  "verify-artifacts":
    "the build check named above failed; fix what it names, then run npm run build:win",
  "verify-boot": "the packed app did not start; run npm run doctor, then npm run verify:install",
  readiness: "the install-and-chat check failed; run npm run doctor, then npm run verify:install",
  "packaged-self-check":
    "the packed app failed its own check; run npm run doctor, then npm run verify:install",
  "installer-smoke":
    "close FRIDAY if it runs, then set FRIDAY_BUILD_INSTALLER_SMOKE=1 and run npm run build:win again",
};

/** The next step of a package phase whose 7-Zip compressor failed twice (electron-pack exit 75): not a locked file, not antivirus. */
const SEVENZIP_NEXT =
  "7-Zip stopped with its own internal error (it blames RAM, CPU, the OS or the program) twice, also at a lower compression level; close large programs, turn off memory or CPU overclocking (XMP/EXPO), run Windows Memory Diagnostic if it repeats, then run npm run build:win again";

/** The next step printed under the first failed phase: the phase's own line, or the 7-Zip one for that cause. */
function failedNext(phase) {
  const detail = String(phase?.detail || "");
  if (phase?.name === "package" && /7-Zip's compressor stopped/.test(detail)) return SEVENZIP_NEXT;
  return FAILED_NEXT[phase?.name] || "";
}

/**
 * The open items of the report as the table shows them: each once (the same id, or the same label and reason, is one
 * item), the real failures apart from the items that are not a fault (a planned decision, FRIDAY Core).
 */
function readyNotices(notices) {
  const list = (Array.isArray(notices) ? notices : [])
    .filter((entry) => entry && (entry.id || entry.label))
    .map((entry) => ({ ...entry, id: entry.id || entry.label }));
  const items = setupNotices.dedupeNotices(list);
  return {
    open: items.filter((item) => setupNotices.isRealFailure(item)),
    left: items.filter((item) => !setupNotices.isRealFailure(item)),
  };
}

/** The doctor ledger of THIS run (its rows STILL BROKEN and NEEDS YOU are open items), or null. Never throws. */
function runLedger(env, deps = {}) {
  try {
    const runId = deps.runId || runStateLib.currentRunId(env);
    if (!runId) return null;
    const ledger =
      "ledger" in deps
        ? deps.ledger
        : require("./doctor-fix.cjs").readLedger({
            root: require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root,
          });
    return ledger && ledger.runId === runId && Array.isArray(ledger.rows) ? ledger : null;
  } catch {
    return null;
  }
}

/** Every open item once, as ITEM | WHY | NEXT: the doctor's leftovers first, then the setup notices not already listed. */
function openItems(open, ledger) {
  const rows = [];
  const seen = new Set();
  const note = (id, name) => {
    for (const key of [id, name]) if (key) seen.add(String(key).toLowerCase());
  };
  const known = (id, name) => [id, name].some((key) => key && seen.has(String(key).toLowerCase()));
  // The Install Manager id a later item is installed by: the one its own row or its notice (found by id, by the alias
  // setup recorded it under, or by its label) carries, so Doctor, setup and the build name an item by the same word.
  const managerIdOf = (row, aliases) => {
    const same = (entry) =>
      [row.id, ...aliases].includes(entry.id) ||
      (row.name && String(entry.label || "").toLowerCase() === String(row.name).toLowerCase());
    const entry = open.find((item) => same(item) && item.installManagerId);
    return String(row.installManagerId || (entry && entry.installManagerId) || "");
  };
  for (const row of ledger ? ledger.rows : []) {
    if (!row || (row.state !== "STILL BROKEN" && row.state !== "NEEDS YOU")) continue;
    if (known(row.id, row.name)) continue;
    note(row.id, row.name);
    // The notice a setup step recorded for the same item (ONNX Runtime GPU build) is this row, not a second item.
    const aliases = require("./doctor-fix.cjs").ROW_NOTICE_IDS[row.id] || [];
    for (const alias of aliases) note(alias);
    const manager = managerIdOf(row, aliases);
    rows.push({
      ...(manager ? { installManagerId: manager } : {}),
      later: row.blocker !== true && !categories.blocksBuild({ id: row.id, stage: row.stage }),
      id: String(row.id || ""),
      item: String(row.name || row.id || "item"),
      why: String(row.why || "not finished"),
      // A row Doctor attempted never sends the owner back to Doctor: its own manual step, or the later install.
      next: String(row.next || require("./doctor-fix.cjs").afterAttemptNext(null, {}, [], row)),
    });
  }
  for (const entry of open) {
    if (known(entry.id, entry.label)) continue;
    note(entry.id, entry.label);
    rows.push({
      later: !categories.blocksBuild(entry),
      ...(entry.installManagerId ? { installManagerId: String(entry.installManagerId) } : {}),
      id: String(entry.id || ""),
      item: String(entry.label || entry.id),
      why: String(entry.reason || "not finished"),
      next: String(entry.repair || `finish it in ${setupNotices.WHERE}`),
    });
  }
  return rows;
}

/** SHA-256 of a file, read in 1 MiB pieces (the installers are hundreds of MB); null when it cannot be read. */
function fileSha256(file, fsImpl = fs) {
  try {
    if (typeof fsImpl.openSync !== "function") return null;
    const hash = crypto.createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const fd = fsImpl.openSync(file, "r");
    try {
      for (;;) {
        const n = fsImpl.readSync(fd, buffer, 0, buffer.length, null);
        if (n === 0) break;
        hash.update(buffer.subarray(0, n));
      }
    } finally {
      fsImpl.closeSync(fd);
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

/** Bytes of every file under a folder (bounded); null when it cannot be read. */
function folderBytes(dir, fsImpl = fs, limit = 400000) {
  try {
    let total = 0;
    let seen = 0;
    const stack = [dir];
    while (stack.length && seen < limit) {
      const here = stack.pop();
      for (const entry of fsImpl.readdirSync(here, { withFileTypes: true })) {
        seen += 1;
        const full = path.join(here, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else total += fsImpl.statSync(full).size;
      }
    }
    return total;
  } catch {
    return null;
  }
}

/** The build's own check counts, from the detail of the verify-artifacts phase. */
function checkCounts(phases) {
  const found = phases.find((phase) => phase.name === "verify-artifacts");
  const match = /(\d+) checks? passed(?:, (\d+) skipped)?/.exec(String(found?.detail || ""));
  return match ? { passed: Number(match[1]), skipped: Number(match[2] || 0) } : null;
}

/**
 * The last thing a local build prints: what was built, what was checked and what is left. READY only when the whole
 * recipe ran and nothing failed. Pure (the file system, the doctor ledger and the hashing are injectable), every line at
 * most the console width (FRIDAY_COLUMNS, 60 to 80).
 */
function readySummary(options, report, root = ROOT, fsImpl = fs, deps = {}) {
  const env = deps.env || process.env;
  const width = consoleTable.consoleWidth(env, deps.stream || process.stdout);
  const limit = consoleTable.lineWidth(env, deps.stream || process.stdout);
  const lines = [];
  const phases = Array.isArray(report?.phases) ? report.phases : [];
  const whole = options.from === PHASES[0] && options.through === PHASES[PHASES.length - 1];
  const rule = "=".repeat(Math.min(78, limit));
  const say = (text) => consoleTable.say(text, { width: limit, prefix: "" }).split("\n");
  const { open } = readyNotices(report?.notices);
  const everyItem = openItems(open, runLedger(env, deps));
  // What FRIDAY installs later is a short list of its own, never a notice left by the build.
  const laterItems = everyItem.filter((row) => row.later);
  const items = everyItem.filter((row) => !row.later);
  // A copy into the FRIDAY folder that did not happen for a reason the owner did not choose is an open item.
  const notPlaced = phases.find((phase) => phase.name === "placed" && phase.notice);
  if (notPlaced) {
    items.push({
      item: stepTitle("placed"),
      why: String(notPlaced.detail || "not placed").replace(/^not placed \((.*)\)$/s, "$1"),
      next: "npm run build:win again (FRIDAY_PLACE_BUILD=0 turns the copy off)",
    });
  }
  lines.push(rule);
  if (report?.ok && whole) {
    const installable = (() => {
      try {
        return fsImpl
          .readdirSync(path.join(root, "release"))
          .some((name) => /^FRIDAY(?:[- ]Test)?-(?:Setup|Portable)-.+\.exe$/i.test(String(name)));
      } catch {
        return true;
      }
    })();
    lines.push(installable ? "FRIDAY BUILD READY - ready to install" : "FRIDAY BUILD READY");
    lines.push(
      ...say(
        items.length
          ? `The build passed. ${consoleTable.countText(items.length)} left to finish later (listed at the end).`
          : laterItems.length
            ? `Every check passed. ${consoleTable.countText(laterItems.length)} ${laterItems.length === 1 ? "installs" : "install"} later from ${setupNotices.WHERE}.`
            : "Every check passed.",
      ),
    );
  } else if (report?.ok) {
    lines.push(
      ...say(`FRIDAY BUILD PARTIAL - phases ${options.from} .. ${options.through} passed`),
    );
  } else {
    // The first failed phase is the first error: it is repeated here with its cause, so the closing table alone says why.
    const first = phases.find((phase) => phase.status === "failed");
    const detail = String(first?.detail || "").trim();
    const notReady = /^NOT READY FOR BUILD/i.test(detail);
    lines.push(
      notReady
        ? "NOT READY FOR BUILD - a required item is open"
        : "FRIDAY BUILD FAILED - see the first error above",
    );
    if (first) {
      const causes = detail.split(/\r?\n/).filter((line) => line.trim());
      lines.push(
        ...say(
          `First error: ${stepTitle(first.name)}: ${(causes[0] || "no message").slice(0, 300)}`,
        ),
      );
      // A check that lists several problems shows the next two as well; the whole text is in BUILD-RESULT.txt.
      for (const more of causes.slice(1, 3))
        lines.push(...say(`  also: ${more.trim().slice(0, 300)}`));
      if (causes.length > 3)
        lines.push(...say(`  and ${causes.length - 3} more in BUILD-RESULT.txt`));
      const next = failedNext(first);
      if (next) lines.push(...say(`Next: ${next}`));
    }
  }
  lines.push(rule);
  const render = (rows, columns) => consoleTable.renderTable(rows, columns, { width }).split("\n");
  const release = path.join(root, "release");
  if (report?.ok) {
    // WHAT WAS BUILT: the files the owner uses, with their size and the first 12 hex of their SHA-256.
    const built = [];
    const sha = deps.hash || ((file) => fileSha256(file, fsImpl));
    const dirSize = deps.dirSize || ((dir) => folderBytes(dir, fsImpl));
    const named = [];
    try {
      for (const name of fsImpl.readdirSync(release)) {
        if (/^FRIDAY(?:[- ]Test)?-(?:Setup|Portable)-.+\.exe$/i.test(name)) named.push(name);
      }
    } catch {
      /* no release folder: nothing was packaged by this run */
    }
    // Setup first, then Portable; the unpacked folder and the placed folder after them.
    for (const name of named.sort(
      (x, y) => Number(/Portable/i.test(x)) - Number(/Portable/i.test(y)),
    )) {
      const full = path.join(release, name);
      let bytes = null;
      try {
        bytes = fsImpl.statSync(full).size;
      } catch {
        bytes = null;
      }
      const digest = sha(full);
      built.push({
        file: path.join("release", name),
        size: formatBytes(bytes),
        sha: digest ? String(digest).slice(0, 12) : "-",
      });
    }
    const unpacked = path.join(release, "win-unpacked");
    if (fsImpl.existsSync(path.join(unpacked, "FRIDAY.exe"))) {
      built.push({
        file: path.join("release", "win-unpacked"),
        size: formatBytes(dirSize(unpacked)),
        sha: "-",
      });
    }
    const placed = phases.find((phase) => phase.name === "placed" && phase.status === "ok");
    if (placed) {
      const dir = String(placed.detail || "").replace(/\s*\(already there, unchanged\)\s*$/, "");
      built.push({ file: dir, size: formatBytes(dirSize(dir)), sha: "-" });
    }
    lines.push("WHAT WAS BUILT");
    lines.push(
      ...(built.length
        ? render(built, [
            { key: "file", title: "FILE", wrap: true, flex: 1 },
            { key: "size", title: "SIZE", cut: "never", align: "right" },
            { key: "sha", title: "SHA-256", cut: "never" },
          ])
        : ["nothing was packaged by this run"]),
    );
    lines.push("");
  }
  // CHECKS AND TESTS: one row per step with its title and result, then the counts.
  // A phase this build never runs (a local build does not install FRIDAY or chat with it) is not a result: the tables list
  // what ran, and it is not part of the count (the `build N/13` headers above are unchanged).
  const ranPhases = phases.filter((phase) => phase.status !== "skipped" || phase.notice);
  const checks = ranPhases.map((phase) => ({
    mark: phase.notice ? "NOTICE" : phase.status === "ok" ? "PASS" : "FAIL",
    step: stepTitle(phase.name),
    // The placed folder is listed once, under WHAT WAS BUILT; its row says so instead of repeating a long path.
    result:
      phase.name === "placed" && phase.status === "ok"
        ? "copied to the folder listed under WHAT WAS BUILT"
        : String(phase.detail || "")
            .split(/\r?\n/)[0]
            .slice(0, 400),
  }));
  if (items.length) {
    checks.push({
      mark: "NOTICE",
      step: "Open items",
      result: `${consoleTable.countText(items.length)} left, listed below`,
    });
  }
  lines.push("CHECKS AND TESTS");
  lines.push(
    ...render(checks, [
      { key: "mark", title: "MARK", cut: "never" },
      { key: "step", title: "STEP", wrap: true, max: 26 },
      { key: "result", title: "RESULT", wrap: true, flex: 1 },
    ]),
  );
  const steps = phases.filter((phase) => PHASES.includes(phase.name));
  const count = (state) => steps.filter((phase) => phase.status === state).length;
  const notRun = count("skipped");
  // The total is the 'build N/13' count, so the line reconciles with the header; a phase a local build leaves out is named.
  const total = report?.ok && whole ? PHASES.length : steps.length;
  const tally = checkCounts(phases);
  lines.push(
    ...say(
      `Phases passed ${count("ok")} of ${total} (${count("failed")} failed${notRun ? `, ${notRun} left to run on request` : ""}).` +
        (tally ? ` Build checks: ${tally.passed} passed.` : ""),
    ),
  );
  lines.push("");
  // NOTICES LEFT: what the build did not finish, with the command that does.
  lines.push("NOTICES LEFT");
  lines.push(
    ...(items.length
      ? render(items, [
          { key: "item", title: "ITEM", wrap: true, max: 24 },
          { key: "why", title: "WHY", wrap: true, flex: 1 },
          { key: "next", title: "NEXT", wrap: true, flex: 1 },
        ])
      : laterItems.length
        ? say(
            `none to finish now: ${consoleTable.countText(laterItems.length)} ${laterItems.length === 1 ? "installs" : "install"} later (listed below)`,
          )
        : ["none: nothing is left to finish"]),
  );
  if (laterItems.length) {
    lines.push("");
    lines.push(`LATER, IN ${setupNotices.WHERE}`);
    lines.push(
      ...laterItems.flatMap((row) =>
        say(
          `- ${row.item}${setupNotices.laterHintOf(row) && setupNotices.laterHintOf(row) !== row.item ? ` (${setupNotices.laterHintOf(row)})` : ""}`,
        ),
      ),
    );
  }
  lines.push("");
  // The hints under the table: printed once, the colon of each in the same column, wrapped under the text.
  const hint = (name, text) =>
    consoleTable
      .wrap(text, Math.max(10, limit - 12))
      .map((part, at) => (at === 0 ? `  ${name.padEnd(8)}: ${part}` : `${" ".repeat(12)}${part}`));
  // A file path is never cut in the middle of a name: it breaks only after a folder separator, and sits on its own lines.
  const pathLines = (file) => {
    const room = Math.max(10, limit - 12);
    const out = [];
    let row = "";
    for (const part of String(file).match(/[^\\/]*[\\/]?/g) || []) {
      if (!part) continue;
      if (row && consoleTable.displayWidth(row + part) > room) {
        out.push(row);
        row = "";
      }
      row += part;
    }
    if (row) out.push(row);
    return out.map((part) => `${" ".repeat(12)}${part}`);
  };
  // `  Name   : text`, then the path alone, then the closing text.
  const pathHint = (name, before, file, after) => [
    ...hint(name, before),
    ...pathLines(file),
    ...(after
      ? consoleTable.wrap(after, Math.max(10, limit - 12)).map((part) => `${" ".repeat(12)}${part}`)
      : []),
  ];
  if (report?.ok) {
    let files = [];
    try {
      files = fsImpl.readdirSync(release).map(String);
    } catch {
      files = [];
    }
    // Each hint follows the file it is about: a Setup EXE, a Portable EXE, or only the unpacked folder.
    const setup = files.some((name) => /^FRIDAY(?:[- ]Test)?-Setup-.+\.exe$/i.test(name));
    const portable = files.some((name) => /^FRIDAY(?:[- ]Test)?-Portable-.+\.exe$/i.test(name));
    const where = (kind) => {
      const name = files.find((file) =>
        new RegExp(`^FRIDAY(?:[- ]Test)?-${kind}-.+\\.exe$`, "i").test(file),
      );
      return name ? path.resolve(release, name) : "";
    };
    const placedOk = phases.find((phase) => phase.name === "placed" && phase.status === "ok");
    const keptDir = placedOk
      ? String(placedOk.detail || "").replace(/\s*\(already there, unchanged\)\s*$/, "")
      : "";
    lines.push("INSTALL GUIDE");
    if (setup || portable || files.length)
      lines.push(...pathHint("Built", "the files are in", release, ""));
    if (keptDir) {
      lines.push(...pathHint("Kept", "a copy that the next build keeps:", keptDir, ""));
    } else {
      lines.push(
        ...hint("Kept", "release\\ is cleared by the next build: copy the file you keep."),
      );
    }
    if (setup) {
      lines.push(
        ...pathHint(
          "Install",
          "close FRIDAY if it runs, then run",
          where("Setup"),
          "(Next, choose the SAME FRIDAY folder, Install). Your data stays in your FRIDAY folder.",
        ),
      );
    }
    if (portable) {
      lines.push(
        ...pathHint(
          "Portable",
          "close FRIDAY if it runs, then run",
          where("Portable"),
          "No install needed. Your data stays in your FRIDAY folder.",
        ),
      );
    }
    if (
      !setup &&
      !portable &&
      fsImpl.existsSync(path.join(release, "win-unpacked", "FRIDAY.exe"))
    ) {
      lines.push(
        ...hint(
          "Run",
          "release\\win-unpacked\\FRIDAY.exe (the unpacked folder; no installer was built).",
        ),
      );
    }
    if (phases.some((phase) => phase.name === "readiness" && phase.status === "skipped")) {
      lines.push(
        ...hint("Check", "npm run verify:install runs this build once and chats with it."),
      );
    }
    lines.push(...hint("Repair", "npm run doctor checks and fixes this PC at any time."));
    lines.push(
      ...hint(
        "Update",
        "npm run update:root:build (CMD: newest code and a new build), or Settings > Updates in the app.",
      ),
    );
    // The two checks a local build leaves to run on request, each with the one line that runs it.
    const left = (name) =>
      phases.some((phase) => phase.name === name && phase.status === "skipped");
    if (left("readiness") || left("installer-smoke")) {
      lines.push(
        ...hint(
          "Later",
          `run the rest on request: set ${left("readiness") ? "FRIDAY_BUILD_READINESS=1" : ""}${left("readiness") && left("installer-smoke") ? " and " : ""}${left("installer-smoke") ? "FRIDAY_BUILD_INSTALLER_SMOKE=1 (installs and removes a test copy)" : ""}, then npm run build:win.`,
        ),
      );
    }
    try {
      const info = JSON.parse(fsImpl.readFileSync(path.join(release, "build-info.json"), "utf8"));
      if (info && info.buildId) lines.push(...say(buildIdText(info)));
    } catch {
      /* an older or partial build has no build-info: the closing simply has no such line */
    }
  } else {
    // Doctor already tried what it can before the build started: the fix is the item's own NEXT step, never another Doctor run.
    const notReady = phases.some(
      (phase) =>
        phase.status === "failed" && /^NOT READY FOR BUILD/i.test(String(phase.detail || "")),
    );
    lines.push(
      ...say(
        notReady
          ? "After fixing the cause of each item above (the NEXT column): npm run build:win"
          : "After fixing the cause: npm run build:win",
      ),
    );
  }
  const timeLine = totalTimeText(report);
  if (timeLine) lines.push(...say(timeLine));
  if (report?.ok && whole) {
    const installable = (() => {
      try {
        return fsImpl
          .readdirSync(release)
          .some((name) => /^FRIDAY(?:[- ]Test)?-(?:Setup|Portable)-.+\.exe$/i.test(String(name)));
      } catch {
        return false;
      }
    })();
    if (installable) lines.push("READY TO INSTALL FRIDAY");
  }
  lines.push(rule);
  return lines;
}

/**
 * The `placed` row of the FRIDAY BUILD READY table: after a whole green run, the CMD build copies its outputs to
 * `<FRIDAY folder>/installer/installers/<version>/` (scripts/place-build.cjs). It is not a phase: `build N/13`
 * counts PHASES only, and the row is added to the printed table after the report file was written. Null when the run
 * was partial or failed; a SKIP row for another caller, CI and FRIDAY_PLACE_BUILD=0. Never throws.
 */
function placedRow(options, report, root = ROOT, deps = {}) {
  const whole = options.from === PHASES[0] && options.through === PHASES[PHASES.length - 1];
  if (!report?.ok || !whole) return null;
  const lib = require("./place-build.cjs");
  const env = deps.env || process.env;
  try {
    const skip = lib.skipReason({ caller: options.caller, env });
    if (skip) return lib.rowFor({ status: "skipped", reason: skip });
    const home =
      deps.home || require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    const place = deps.place || lib.placeBuild;
    return lib.rowFor(
      place({
        root: home,
        releaseDir: path.join(root, "release"),
        caller: options.caller,
        env,
        log: (line) => console.log(line),
      }),
    );
  } catch (error) {
    return lib.rowFor({ status: "failed", reason: error && error.message ? error.message : error });
  }
}

/** Removes the shared open-items record this build made (prepareEnvironment); a file the caller named is left alone. */
function dropNoticeListFile(env = process.env) {
  const file = String(env.FRIDAY_NOTICE_LIST_FILE || "");
  if (!file || !path.basename(file).startsWith(`friday-notices-listed-${process.pid}-`)) return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* a temp file: the system cleans it */
  }
}

/** Tells the run state how the build ended (the owner's own builds only; hosted CI never writes it). Never throws. */
function closeRunState(options, report, env = process.env, state = runStateLib, placed = null) {
  try {
    const owner = options.caller === "cmd" || options.caller === "npm";
    const runId = state.currentRunId(env);
    if (!owner || env.CI || env.GITHUB_ACTIONS || !runId) return;
    state.mark(
      "build",
      {
        state: report.ok ? "done" : "failed",
        ...(placed && placed.notice ? { notice: String(placed.detail || "not placed") } : {}),
      },
      { runId },
    );
    state.done({ runId, exit: report.ok ? 0 : 1 });
  } catch {
    /* the run state is a record, never a reason to fail the build */
  }
}

async function main() {
  // A direct `npm run build:win` has none of what setup-windows.ps1 exports: the Windows store's roots and proxy. The
  // children of every step inherit them.
  await require("./net-env.cjs").prepareNetworkEnv();
  // Build parallelism follows the PC's cores (the one thread rule); FRIDAY_BUILD_JOBS set by the owner wins.
  {
    const os = require("node:os");
    const cores = require("../electron/cpu-topology.cjs").coreEnv(
      { logicalThreads: os.cpus().length || null },
      { ramGb: require("../electron/setup-thresholds.cjs").planRamGb(os.totalmem() / 1024 ** 3) },
      process.env,
    );
    for (const key of ["FRIDAY_BUILD_JOBS", "FRIDAY_TRAIN_CORES"])
      if (cores[key]) process.env[key] = cores[key];
    // The jobs reach every child of the build as the variables compilers and packers read (an own value wins).
    for (const [key, value] of Object.entries(require("./core-env.cjs").buildJobsEnv(process.env)))
      process.env[key] = value;
  }
  const options = parseArgs(process.argv);
  if (options.planOnly) {
    console.log(
      JSON.stringify(
        { phases: selectedPhases(options), commands: commandsFor(selectedPhases(options)) },
        null,
        2,
      ),
    );
    return;
  }
  const gate = updateLockGate();
  if (!gate.ok) {
    console.error(`${PREFIX} ${gate.message}`);
    require("./leave.cjs").leave(2);
    return;
  }
  const report = await runPipeline(options);
  dropNoticeListFile();
  // The copy into the FRIDAY folder runs first, so the run record says how the whole build ended.
  const placed =
    options.caller === "cmd" || options.caller === "npm" ? placedRow(options, report) : null;
  closeRunState(options, report, process.env, runStateLib, placed);
  if (options.caller === "cmd" || options.caller === "npm") {
    if (placed) report.phases.push(placed);
    const closing = readySummary(options, report);
    for (const line of closing) console.log(line);
    const saved = writeBuildResult(closing, report);
    if (saved.length) console.log(`${PREFIX} result saved to ${saved.join(" and ")}`);
  }
  if (!report.ok) require("./leave.cjs").leave(1);
}

/**
 * Keeps the closing table as plain text, so a window that closed or scrolled away loses nothing: release\BUILD-RESULT.txt
 * after a green build (the next build clears release\), and <FRIDAY folder>\runtime\last-build-result.txt after every
 * build. The full text of every failed phase follows the table. A write that fails is never a reason to fail the build.
 * Returns the paths that were written.
 */
function writeBuildResult(closing, report, root = ROOT, deps = {}) {
  const fsImpl = deps.fs || fs;
  const plain = (text) => String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const body = [
    ...closing.map(plain),
    ...(report?.phases || [])
      .filter((phase) => phase.status === "failed")
      .flatMap((phase) => [
        "",
        `${stepTitle(phase.name)} (${phase.name}):`,
        String(phase.detail || "no message"),
      ]),
    "",
  ].join("\n");
  const targets = [];
  if (report?.ok) targets.push(path.join(root, "release", "BUILD-RESULT.txt"));
  try {
    const home =
      deps.home || require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    if (home) targets.push(path.join(home, "runtime", "last-build-result.txt"));
  } catch {
    /* no FRIDAY folder known: only the release copy is written */
  }
  const written = [];
  for (const file of targets) {
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      fsImpl.writeFileSync(file, body, "utf8");
      written.push(file);
    } catch {
      /* a read-only or missing folder: the console already printed the same text */
    }
  }
  return written;
}

/** The closing of a run that threw before any table could be built: the same red banner, the error and the exit code. */
function crashSummary(error) {
  const message = String(error && error.message ? error.message : error || "unknown error");
  return [
    "FRIDAY BUILD FAILED - see the first error above",
    `First error: ${message.split(/\r?\n/).find((line) => line.trim()) || "no message"}`,
    "Next: npm run doctor, then npm run build:win (exit code 1)",
  ];
}

module.exports = {
  npmFetchEnv,
  npmRegistryHost,
  readinessSkip,
  installerSmokeSkip,
  applyBuildCache,
  seedElectronCache,
  seedElectronChecksums,
  skipReason,
  selfTestAnswer,
  STEP_LIMITS,
  PHASES,
  PHASE_COMMANDS,
  GITHUB_ASSET_LIMIT,
  parseArgs,
  assertNotSkipped,
  isNotRun,
  installerSmokeElsewhere,
  buildIdText,
  totalTimeText,
  ensureToolchain,
  readySummary,
  writeBuildResult,
  crashSummary,
  FAILED_NEXT,
  failedNext,
  SEVENZIP_NEXT,
  runNode,
  NOTICE_TIER,
  NOTICE_EXIT,
  placedRow,
  selectedPhases,
  commandsFor,
  installerBounds,
  resolvedManifest,
  assertPackagedLayout,
  releaseArtifacts,
  artifactVersion,
  verifyModeFor,
  PACKAGE_TARGETS,
  packLayoutProblems,
  prepareEnvironment,
  runDoctorStep,
  runSetupStep,
  closeRunState,
  dropNoticeListFile,
  doctorSkip,
  printPcPlan,
  writeBuiltins,
  writeBuildInfoBefore,
  writeBuildInfoAfter,
  updateLockGate,
  untrackedBuiltins,
  checkCustomItems,
  assertBuiltins,
  runtimeSmokePlan,
  applyChannel,
  signingRequested,
  certificatePath,
  builderChildEnv,
  holdSigningEnv,
  withSigningEnv,
  releaseSigningEnv,
  signHook,
  updateMetadataProblems,
  SIGNING_ENV,
  manifestCaller,
  manifestArgs,
  signingStatusLines,
  runPackagedSelfCheck,
  defaultSelfCheckRunner,
  PROBE_TIMEOUT_MS,
  runPipeline,
  nodeModulesCurrent,
  writeLockStamp,
  installedMatchesLock,
  missingBuildTools,
  npmCi,
  NPM_CI_REGISTRIES,
  npmCiAttempt,
  npmCiFallbacks,
  REMOVE_OPTIONS,
  REMOVE_PATIENT_OPTIONS,
  removeTree,
  runPhase,
  processesUnder,
  stopProcessesUnder,
  buildDiskProblem,
  BUILD_NEED_GB,
  cleanOutputs,
};

// Colour that means something on a real console; plain text everywhere else.
require("./live-console.cjs").installColorConsole();
if (require.main === module) {
  main().catch((error) => {
    for (const line of crashSummary(error)) console.error(line);
    require("./leave.cjs").leave(1);
  });
}
