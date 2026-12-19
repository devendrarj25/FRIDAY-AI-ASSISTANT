#!/usr/bin/env node
/**
 * FRIDAY - update the installed FRIDAY (the Setup install or the Portable EXE) from its GitHub release, from a console.
 *
 *   npm run update:app           look for the newest release, download it, check it, back up your data, hand over
 *   npm run update:app:check     only look; nothing is downloaded or changed
 *
 * It uses the same engine as Settings > Updates in the app (electron/github-sync.cjs, update-safety.cjs,
 * portable-update.cjs, update-record.cjs), so there is one way to detect, pick, download, verify, back up and hand over.
 * A source folder is not an installed FRIDAY: it updates with `npm run update:root`.
 *
 * Eight steps, `update N/8`:
 *   1 the folder and the kind of install       5 check the file (SHA-256, signature)
 *   2 look for the newest release              6 close FRIDAY (Windows, after a yes) and back up your data
 *   3 choose the file for this install         7 close FRIDAY and hand over to Setup (or start the Portable file)
 *   4 download (resumable, other sources)      8 write the update record
 *
 * A private repository: a read-only token of the owner, typed hidden (or handed in by the app), kept in memory for this run,
 * sent only to api.github.com and never after a redirect to another host, never printed, logged, written or put in a URL.
 * GITHUB_TOKEN and a gh login are never read. Your data under the FRIDAY folder is copied, never deleted or overwritten.
 * The installed version is the program's own (App\resources\config), never the source folder's; a Portable EXE is backed
 * up and recorded in its own data folder (electron/portable-data.cjs portableRoot).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const table = require("./console-table.cjs");
const updateRoot = require("./update-root.cjs");

const { registerSecret, scrub, readSavedSource, publicVersion } = updateRoot;

const TOTAL_STEPS = 8;
const TOKEN_TRIES = 3;
const EXIT = Object.freeze({ OK: 0, FAILED: 1, REFUSED: 2, BUSY: 4, CANCELLED: 6 });

const HELP = `Usage: npm run update:app [-- options]    (or scripts\\update-app.cmd [options])
Updates the installed FRIDAY (Setup install or Portable EXE) from its GitHub release. A source folder uses npm run update:root.

  --check               only look for a newer release; nothing is downloaded or changed
  --channel stable|test the release channel (default: the one saved in Settings, else stable)
  --version <tag>       a specific release (an older one needs --allow-downgrade and asks)
  --allow-downgrade     allow an older version than the installed one (asks first)
  --allow-unverified    allow a release that publishes no checksum (asks first)
  --repo owner/name     another repository than the one saved in Settings
  --root <folder>       the FRIDAY folder (default: the folder this script belongs to)
  --portable <file>     update the Portable EXE at this path (default: a FRIDAY-Portable*.exe in the folder)
  --repair              put the previous program back after a Setup that was cut off; touches no data
  --yes                 answer the questions with yes (never for a private-repository token)
  --help

A private repository asks for a read-only token (hidden, in memory only, never saved).
Exit codes: 0 done or up to date, 1 failed, 2 refused (nothing changed), 4 another update is running, 6 stopped by you.`;

/** The command line, or { error } for something this tool does not know. */
function parseArgs(argv = []) {
  const options = {
    check: false,
    channel: "",
    version: "",
    allowDowngrade: false,
    allowUnverified: false,
    repo: "",
    root: "",
    portable: "",
    repair: false,
    yes: false,
    help: false,
  };
  const list = argv.slice();
  const value = (flag) => {
    const next = list.shift();
    if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return next;
  };
  try {
    while (list.length) {
      const arg = list.shift();
      const eq = arg.indexOf("=");
      const [flag, inline] =
        arg.startsWith("--") && eq > 0 ? [arg.slice(0, eq), arg.slice(eq + 1)] : [arg, null];
      if (inline !== null) list.unshift(inline);
      const take = () => (inline !== null ? list.shift() : value(flag));
      if (flag === "--check") options.check = true;
      else if (flag === "--repair") options.repair = true;
      else if (flag === "--yes" || flag === "-y") options.yes = true;
      else if (flag === "--help" || flag === "-h") options.help = true;
      else if (flag === "--allow-downgrade") options.allowDowngrade = true;
      else if (flag === "--allow-unverified") options.allowUnverified = true;
      else if (flag === "--channel") options.channel = String(take()).toLowerCase();
      else if (flag === "--version") options.version = String(take());
      else if (flag === "--repo") options.repo = String(take());
      else if (flag === "--root") options.root = String(take());
      else if (flag === "--portable") options.portable = String(take());
      else throw new Error(`Unknown option ${flag}. Run with --help.`);
    }
    if (options.channel && !["stable", "test"].includes(options.channel)) {
      throw new Error("--channel is stable or test.");
    }
    if (options.repo && !/^[\w.-]+\/[\w.-]+$/.test(options.repo)) {
      throw new Error("--repo is owner/name.");
    }
    if (options.version && !/^[\w.+-]{1,100}$/.test(options.version)) {
      throw new Error("--version is a release tag such as v1.2.5.8.");
    }
  } catch (error) {
    return { error: error.message };
  }
  return options;
}

/**
 * What kind of FRIDAY is in this folder.
 *   app       <root>\App\FRIDAY.exe exists (installed with Setup)
 *   portable  a Portable EXE was named (--portable) or lies in the folder
 *   source    a source folder (package.json and electron/main.cjs), updated by npm run update:root
 *   none      nothing recognisable
 */
function installKind({ root, portable = "", exists = fs.existsSync, readdir = fs.readdirSync }) {
  if (portable) {
    const file = path.resolve(portable);
    return exists(file) ? { kind: "portable", file } : { kind: "none", missing: file };
  }
  const appExe = path.join(root, "App", "FRIDAY.exe");
  if (exists(appExe)) return { kind: "app", appExe };
  let found = [];
  try {
    found = readdir(root).filter((name) => /^FRIDAY-Portable.*\.exe$/i.test(name));
  } catch {
    found = [];
  }
  if (found.length) {
    const newest = found.sort().reverse()[0];
    return { kind: "portable", file: path.join(root, newest) };
  }
  if (exists(path.join(root, "package.json")) && exists(path.join(root, "electron", "main.cjs"))) {
    return { kind: "source" };
  }
  return { kind: "none" };
}

/** The running version of a Portable file from its name (FRIDAY-Portable-1.2.5.7.exe), "" when it has none. */
function versionFromName(file) {
  const m = /(\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.]+)?)\.exe$/i.exec(path.basename(String(file || "")));
  return m ? m[1] : "";
}

/**
 * The version of the FRIDAY that is really installed, never the source folder's when there is a program to read:
 *   app       <root>\App\resources\config\friday-version.json, the identity the installed program reads itself
 *             (electron/friday-version.cjs); the root's own config is only a fallback when the program's is unreadable
 *   portable  the version in the Portable file's name, then the root's config
 * Returns { version, source } where `source` is the version of the folder's own config ("" when none), so a source
 * folder that update:root moved ahead of the installed program can be named.
 */
function installedVersion({ root, found, read = publicVersion }) {
  const source = String(read(root) || "");
  if (found && found.kind === "app") {
    const program = String(read(path.join(path.dirname(found.appExe), "resources")) || "");
    return { version: program || source, source, fromProgram: Boolean(program) };
  }
  if (found && found.kind === "portable") {
    const named = versionFromName(found.file);
    return { version: named || source, source, fromProgram: Boolean(named) };
  }
  return { version: source, source, fromProgram: false };
}

/**
 * The FRIDAY folder a Portable EXE keeps its data, records and update lock in (electron/portable-data.cjs portableRoot,
 * the same order the Portable app follows at start), or "" when none can be found. A Portable EXE never shares the
 * console's folder: its data lives beside it, in %LOCALAPPDATA%, or where the owner chose inside it.
 */
function portableHome({ file, env = process.env }) {
  const portableData = require("../electron/portable-data.cjs");
  const found = portableData.portableRoot({
    env: {
      ...env,
      PORTABLE_EXECUTABLE_FILE: file,
      PORTABLE_EXECUTABLE_DIR: path.dirname(file),
    },
  });
  if (!found || !found.root) return "";
  try {
    fs.mkdirSync(found.root, { recursive: true });
    return found.root;
  } catch {
    return "";
  }
}

/** Run PowerShell without a window and collect what it prints. Resolves { code, lines } (code -1: it could not run). */
function runPowerShell(d, args, env = {}) {
  return new Promise((resolve) => {
    let child;
    const out = [];
    let done = false;
    const end = (code) => {
      if (done) return;
      done = true;
      resolve({
        code: Number.isInteger(code) ? code : -1,
        lines: out
          .join("")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      });
    };
    try {
      child = d.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args],
        {
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
          env: { ...d.env, ...env },
        },
      );
    } catch {
      end(-1);
      return;
    }
    if (!child || typeof child.on !== "function") {
      end(-1);
      return;
    }
    if (child.stdout && typeof child.stdout.on === "function") {
      child.stdout.on("data", (chunk) => out.push(String(chunk)));
    }
    child.on("error", () => end(-1));
    child.on("close", (code) => end(code));
  });
}

// Lists every process that runs this very file ("Still running: <name> (process <id>)") and ends 3 when there is one,
// 0 when there is none. The path comes in an environment variable, never inside the command text.
const RUNNING_PROBE = [
  "$f = [IO.Path]::GetFullPath($env:FRIDAY_UPDATE_PROGRAM)",
  "$p = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and [string]::Equals([IO.Path]::GetFullPath($_.ExecutablePath), $f, [StringComparison]::OrdinalIgnoreCase) })",
  "foreach ($x in $p) { Write-Output ('Still running: {0} (process {1})' -f $x.Name, $x.ProcessId) }",
  "if ($p.Count -gt 0) { exit 3 }",
  "exit 0",
].join("; ");

/** Whether a program file is running now: { state: "running"|"closed"|"unknown", lines }. */
async function programRunning(d, file) {
  const got = await runPowerShell(d, ["-Command", RUNNING_PROBE], {
    FRIDAY_UPDATE_PROGRAM: file,
  });
  return {
    state: got.code === 3 ? "running" : got.code === 0 ? "closed" : "unknown",
    lines: got.lines.filter((line) => line.startsWith("Still running:")),
  };
}

/**
 * Before the data is copied, FRIDAY and its kernel must be closed: a live kernel keeps writing friday.sqlite3 and its
 * -wal file, and a copy taken meanwhile can be torn. The installed FRIDAY is closed with the helper it ships
 * (App\resources\installer\build\close-friday.ps1, the one Setup uses) after the owner says yes; a running Portable
 * file is never closed from here, the owner closes it. Windows only. Returns { ok, reopen } or { ok: false, code, message }.
 */
async function closeForBackup({ d, root, found, confirm, say }) {
  if (d.platform !== "win32") return { ok: true, reopen: false };
  if (found.kind === "portable") {
    const probe = await programRunning(d, found.file);
    if (probe.state === "closed") return { ok: true, reopen: false };
    return {
      ok: false,
      code: probe.state === "running" ? EXIT.BUSY : EXIT.REFUSED,
      message: [
        ...probe.lines,
        probe.state === "running"
          ? `The Portable FRIDAY ${path.basename(found.file)} is open, so its data cannot be copied safely. Close it, then run update:app again. Nothing was changed.`
          : `Could not tell whether the Portable FRIDAY ${path.basename(found.file)} is open. Close it, then run update:app again. Nothing was changed.`,
      ].join("\n"),
    };
  }
  const probe = await programRunning(d, found.appExe);
  const helper = path.join(
    path.dirname(found.appExe),
    "resources",
    "installer",
    "build",
    "close-friday.ps1",
  );
  const closeFirst =
    "Close FRIDAY, then run update:app again, so its data is copied while nothing writes to it. Nothing was changed.";
  if (!fs.existsSync(helper)) {
    if (probe.state === "closed") return { ok: true, reopen: false };
    return { ok: false, code: EXIT.REFUSED, message: closeFirst };
  }
  if (probe.state !== "closed") {
    const ok = await confirm("FRIDAY will be closed so its data can be copied safely. Continue?");
    if (!ok)
      return { ok: false, code: EXIT.CANCELLED, message: "Not confirmed. Nothing was changed." };
  }
  say("Closing FRIDAY so its data can be copied safely.");
  const closed = await runPowerShell(d, [
    "-File",
    helper,
    "-InstallDir",
    path.dirname(found.appExe),
    "-HelperRoot",
    root,
  ]);
  const reopen = probe.state === "running";
  if (closed.code === 0) return { ok: true, reopen };
  return {
    ok: false,
    reopen,
    code: closed.code === 3 ? EXIT.BUSY : EXIT.REFUSED,
    message:
      closed.code === 3
        ? [
            ...closed.lines.filter((line) => line.startsWith("Still running:")),
            "FRIDAY could not be closed. Nothing was changed.",
          ].join("\n")
        : closeFirst,
  };
}

/** Start the installed FRIDAY again after it was closed for an update that then did not reach Setup. */
function reopenApp(d, appExe) {
  try {
    const child = d.spawn(appExe, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      // FRIDAY moves to the temp folder itself; it is not started standing in its own program folder.
      cwd: require("node:os").tmpdir(),
    });
    if (child && typeof child.on === "function") child.on("error", () => {});
    if (child && child.unref) child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Where the FRIDAY folder is: --root, else the folder this script sits in. */
function resolveRoot(options, scriptDir = __dirname) {
  return path.resolve(options.root || path.join(scriptDir, ".."));
}

/** The folder of a cut-off Setup: <root>\backup\App.previous holds the program Setup set aside, and App is gone or partial. */
function treeStats(dir) {
  const out = { files: 0, bytes: 0 };
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        try {
          out.bytes += fs.statSync(full).size;
          out.files += 1;
        } catch {
          /* a file that vanished does not count */
        }
      }
    }
  };
  walk(dir);
  return out;
}

/**
 * Put the previous program back after a Setup that was killed (power cut, closed window) and never ran again. The same
 * rules as installer.nsh FridayAppSettle: nothing is restored while "App.previous.extracted" says the new program was
 * whole, or while the program folder is the same size and file count as the copy. Data folders are never touched.
 * Returns { state: "none"|"whole"|"restored"|"failed"|"busy", message }.
 */
function repairProgram({ root, appDir = "App", isBusy = () => false }) {
  const app = path.join(root, appDir);
  const copy = path.join(root, "backup", `${appDir}.previous`);
  if (!fs.existsSync(path.join(copy, "FRIDAY.exe"))) {
    return {
      state: "none",
      message: "There is no safe copy of an earlier program to put back. Nothing was changed.",
    };
  }
  if (isBusy()) {
    return {
      state: "busy",
      message:
        "A Setup or an update is still running. Wait for it to end, then run this again. Nothing was changed.",
    };
  }
  if (fs.existsSync(`${copy}.extracted`) && fs.existsSync(path.join(app, "FRIDAY.exe"))) {
    return {
      state: "whole",
      message: "The new program was written completely. Nothing to repair.",
    };
  }
  if (fs.existsSync(path.join(app, "FRIDAY.exe"))) {
    const a = treeStats(app);
    const b = treeStats(copy);
    if (a.files === b.files && a.bytes === b.bytes) {
      return { state: "whole", message: "The program folder is whole. Nothing to repair." };
    }
  }
  try {
    fs.rmSync(app, { recursive: true, force: true });
    try {
      fs.renameSync(copy, app);
    } catch {
      fs.cpSync(copy, app, { recursive: true });
    }
  } catch (error) {
    return {
      state: "failed",
      message: `The previous program could not be put back (${scrub(error.message)}). It is still kept in ${copy}; rename that folder to ${app} by hand.`,
    };
  }
  if (!fs.existsSync(path.join(app, "FRIDAY.exe"))) {
    return {
      state: "failed",
      message: `The previous program could not be put back. It is still kept in ${copy}; rename that folder to ${app} by hand.`,
    };
  }
  fs.rmSync(copy, { recursive: true, force: true });
  fs.rmSync(`${copy}.extracted`, { force: true });
  return {
    state: "restored",
    message: `The previous FRIDAY program was put back in ${app}. Your data folders were not touched. Start FRIDAY, then update again.`,
  };
}

/** The coloured console of an interactive run; null (plain lines) when this is not one or the module is not beside this file. */
function liveConsole() {
  try {
    return require("./update-console.cjs").create();
  } catch {
    return null;
  }
}

const defaults = () => ({
  out: (line) => process.stdout.write(`${line}\n`),
  platform: process.platform,
  // A test seam for the signature probe (production runs PowerShell); undefined uses the real one.
  signatureRun: undefined,
  env: process.env,
  fetch: undefined,
  downloader: undefined,
  spawn: (...args) => require("node:child_process").spawn(...args),
  askHidden: (question) => require("./update-root-archive.cjs").askHidden(question),
  askYes: undefined,
  canAsk: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  token: "",
  hosts: {},
  signal: undefined,
  freeSpace: undefined,
  now: () => Date.now(),
});

function askYesDefault(question) {
  return new Promise((resolve) => {
    const rl = require("node:readline").createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close();
      resolve(/^y(es)?$/i.test(String(answer).trim()));
    });
    rl.once("close", () => resolve(false));
  });
}

/** The whole update. Returns { code, message, ...details }; prints as it goes. */
async function updateApp(argv, deps = {}) {
  const d = { ...defaults(), ...deps };
  const options = Array.isArray(argv) ? parseArgs(argv) : argv;
  // A real colour console gets the coloured head, spinner, download bar and DONE rows (scripts/update-console.cjs); a test
  // that injects `out` keeps the plain lines.
  const ui = deps.out || options.fromApp || options.jsonEvents ? null : (deps.ui ?? liveConsole());
  if (ui) {
    d.out = ui.write;
    const askHidden = d.askHidden;
    d.askHidden = (question) => ui.quiet(() => askHidden(question));
  }
  const say = (text) =>
    String(text)
      .split("\n")
      .forEach((line, at) =>
        d.out(table.say(scrub(line), { prefix: at === 0 ? table.PREFIX : "" })),
      );
  const finish = (code, message, extra = {}) => {
    if (ui) ui.endStep(code === 0, code);
    if (message && ui && code === 0) {
      ui.message(table.say(scrub(message), { prefix: table.PREFIX }), true);
    } else if (message) say(message);
    return { code, message: message || "", ...extra };
  };
  if (options.error) return finish(EXIT.REFUSED, options.error);
  if (options.help) {
    d.out(HELP);
    return { code: EXIT.OK, message: "" };
  }
  const step = (n, text) =>
    ui ? ui.step(n, TOTAL_STEPS, text) : say(`update ${n}/${TOTAL_STEPS}  ${text}`);
  const askPlain = d.askYes || (d.canAsk ? askYesDefault : async () => false);
  const ask = ui ? (question) => ui.quiet(() => askPlain(question)) : askPlain;
  const confirm = async (question) => (options.yes ? true : ask(question));

  const root = resolveRoot(options, d.scriptDir);
  const record = require("../electron/update-record.cjs");

  // ---- the cut-off Setup: no download, no network
  if (options.repair) {
    const lock = record.lockStatus(root);
    const result = repairProgram({ root, isBusy: () => lock.held });
    return finish(
      result.state === "restored" || result.state === "whole" || result.state === "none"
        ? EXIT.OK
        : result.state === "busy"
          ? EXIT.BUSY
          : EXIT.FAILED,
      result.message,
      {
        repair: result.state,
      },
    );
  }

  // ---- 1 the folder and the kind of install
  step(1, "Looking at this FRIDAY folder");
  const found = installKind({
    root,
    portable: options.portable ? path.resolve(root, options.portable) : "",
  });
  if (found.kind === "source") {
    return finish(
      EXIT.REFUSED,
      "This is a source folder, not an installed FRIDAY. Update it with: npm run update:root (add --build to build a new Setup).",
      { kind: "source" },
    );
  }
  if (found.kind === "none") {
    return finish(
      EXIT.REFUSED,
      found.missing
        ? `The Portable file ${found.missing} was not found. Give the path of the FRIDAY-Portable EXE you run with --portable.`
        : `No installed FRIDAY was found in ${root} (it has no App\\FRIDAY.exe). Run this from the FRIDAY folder, give it with --root, or name a Portable EXE with --portable.`,
      { kind: "none" },
    );
  }
  const portable = found.kind === "portable";
  const saved = readSavedSource(root);
  const identity = require("./identity.cjs");
  const repo =
    options.repo ||
    saved.repo ||
    String(identity.REPOSITORY || "").replace(/^https:\/\/github\.com\//i, "");
  const channel = options.channel || (saved.channel === "test" ? "test" : "stable");
  const versions = installedVersion({ root, found });
  const currentVersion = versions.version;
  say(
    `${portable ? "Portable EXE" : "Installed FRIDAY"} in ${root}. Repository ${repo}${options.repo ? "" : saved.repo ? " (from Settings)" : ""}, ${channel} channel, ${currentVersion ? `installed version ${currentVersion}` : "version not readable"}.`,
  );
  if (!portable && versions.fromProgram && versions.source && versions.source !== currentVersion) {
    say(
      `The source folder holds version ${versions.source}; the installed program is ${currentVersion}. A source folder is built with npm run update:root:build.`,
    );
  }
  // The installed program's version is what the release is compared with. When it cannot be read, nothing is installed
  // on a guess (it could be the same version again, or an older one): name the release with --version.
  if (!portable && !currentVersion && !options.version) {
    return finish(
      EXIT.REFUSED,
      `The installed version cannot be read (${path.join("App", "resources", "config", "friday-version.json")} is missing or damaged), so FRIDAY cannot tell whether a release is newer. Name the release with --version <tag>. Nothing was changed.`,
      { kind: found.kind },
    );
  }
  // A Portable EXE keeps its data, records and lock in its own FRIDAY folder, never in this one (which may hold an
  // installed FRIDAY whose next start would read a Portable update as its own).
  const home = portable ? portableHome({ file: found.file, env: d.env }) : root;
  if (!home) {
    return finish(
      EXIT.REFUSED,
      `The data folder of the Portable FRIDAY ${found.file} could not be found. Start it once, then run update:app again. Nothing was changed.`,
      { kind: found.kind },
    );
  }
  if (portable) say(`Its data folder is ${home}.`);

  const githubSync = require("../electron/github-sync.cjs");
  const safety = require("../electron/update-safety.cjs");
  const { compareBuilds } = require("./release-engine.cjs");

  // ---- the one update at a time
  const lockNow = record.lockStatus(home);
  if (!options.check && lockNow.held) {
    return finish(
      EXIT.BUSY,
      `Another FRIDAY update is running (${lockNow.who || "another update"}, process ${lockNow.pid}). Wait for it to finish. Nothing was changed.`,
    );
  }

  let token = String(d.token || "");
  if (token) registerSecret(token);
  const checkOptions = (extra = {}) => ({
    channel: "release",
    updateChannel: channel,
    currentVersion,
    repo,
    ...(token ? { updateToken: token } : {}),
    ...extra,
  });

  // ---- 2 look for the newest release
  step(
    2,
    options.version ? `Looking for release ${options.version}` : "Looking for the newest release",
  );
  const detect = async () => {
    if (!options.version) return githubSync.checkUpdate(root, checkOptions());
    const cfg = githubSync.updateCfg({ ...githubSync.readConfig(root), ...checkOptions() });
    const tag = options.version;
    const got = await githubSync.api(
      cfg,
      `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    );
    if (!got.ok) return got;
    const body = got.body || {};
    const assets = (body.assets || []).map(githubSync.mapReleaseAsset);
    const { manifest, status } = await githubSync.readReleaseManifest(cfg, assets);
    const testBuild = githubSync.isTestRelease(body);
    return {
      ok: true,
      ref: body.tag_name,
      version: String(body.tag_name || "").replace(/^v/i, ""),
      testBuild,
      assets,
      manifest,
      manifestStatus: status,
      updateAvailable: true,
      currentVersion,
    };
  };
  let check = await detect();
  const needsToken = (c) =>
    !c.ok && [401, 403, 404].includes(Number(c.status)) && !c.rateLimited && !c.offline;
  if (needsToken(check) && !token && d.canAsk) {
    say(
      `GitHub shows nothing for ${repo} without a sign-in (it is private, or the name is wrong). A read-only token of yours can read it: github.com/settings/personal-access-tokens/new, this repository only, Contents: Read-only (a classic token needs the repo scope).`,
    );
    for (let tries = 0; tries < TOKEN_TRIES && needsToken(check); tries += 1) {
      const typed = await d.askHidden(
        "Paste a read-only token for this repository (hidden, used in memory only, never saved) or press Enter to stop:",
      );
      if (typed === null || !typed) return finish(EXIT.CANCELLED, "Stopped. Nothing was changed.");
      registerSecret(typed);
      const probe = await require("./update-root-archive.cjs").probeToken({
        repo,
        token: typed,
        hosts: d.hosts,
        fetchImpl: d.fetch || globalThis.fetch,
      });
      if (!probe.ok) {
        say(probe.message);
        if (probe.limited) return finish(EXIT.FAILED, "Nothing was changed.");
        continue;
      }
      token = typed;
      check = await detect();
    }
  }
  if (!check.ok) {
    const hint = needsToken(check)
      ? ` This repository may be private: run this in a normal console, where it asks for a read-only token (hidden, in memory only).`
      : "";
    return finish(
      EXIT.FAILED,
      `${check.error || "The release could not be read."}${hint} Nothing was changed.`,
      {
        status: check.status || 0,
      },
    );
  }
  const crossing = (check.testBuild === true) !== (channel === "test");
  const version = String(check.version || "");
  const newer =
    currentVersion && version
      ? compareBuilds(version, currentVersion) > 0
      : check.updateAvailable !== false;
  if (!options.version && check.updateAvailable === false) {
    return finish(
      EXIT.OK,
      `FRIDAY is up to date${currentVersion ? ` (version ${currentVersion})` : ""}. Nothing was changed.`,
      { upToDate: true, version: currentVersion },
    );
  }
  const downgrade = Boolean(options.version) && Boolean(currentVersion) && !newer;
  if (downgrade && !options.allowDowngrade) {
    return finish(
      EXIT.REFUSED,
      `Release ${version} is not newer than the installed ${currentVersion}. Add --allow-downgrade to install it anyway. Nothing was changed.`,
    );
  }
  say(
    `Found release ${version}${check.testBuild ? " (TEST build)" : ""}${downgrade ? ", older than the installed version" : ""}.`,
  );

  // ---- 3 the file for this install
  step(3, portable ? "Choosing the Portable file" : "Choosing the Setup installer");
  const asset = githubSync.installerAsset(check.assets || [], { portable });
  if (!asset || (!asset.url && !asset.apiUrl)) {
    return finish(
      EXIT.REFUSED,
      portable
        ? `Release ${version} publishes no Portable file, so the Portable EXE cannot be updated from it. Nothing was changed.`
        : `Release ${version} publishes no Setup installer for the installed FRIDAY (a Portable file is not an installer and is never run as one). Nothing was changed.`,
      { version },
    );
  }
  if (
    check.manifestStatus === "unreadable" ||
    check.manifestStatus === "denied" ||
    check.manifestStatus === "rate-limited"
  ) {
    return finish(
      EXIT.FAILED,
      check.manifestStatus === "denied"
        ? "GitHub did not let this token read the release files. Check that the token is still valid and can read this repository (Contents: Read-only). Nothing was changed."
        : check.manifestStatus === "rate-limited"
          ? "GitHub's rate limit is used up for now, so the release checksum list could not be read. Try again in a little while. Nothing was changed."
          : "Could not read the release checksum list. Check the connection and try again. Nothing was changed.",
    );
  }
  const checksum = githubSync.checksumInfo(check.manifest, asset.name, asset);
  if (checksum.conflict) {
    return finish(
      EXIT.REFUSED,
      "The release publishes two different checksums for this file, so it was not downloaded. Nothing was changed.",
    );
  }
  say(
    `File ${asset.name}${checksum.sha256 ? `, checked by SHA-256 (${checksum.source})` : ", with no published checksum"}.`,
  );
  if (!checksum.sha256 && !(options.allowUnverified && !options.check)) {
    return finish(
      EXIT.REFUSED,
      options.check
        ? `Release ${version} publishes no checksum for ${asset.name}; installing it needs --allow-unverified.`
        : `Release ${version} publishes no checksum for ${asset.name}, so it cannot be checked. Add --allow-unverified to install it anyway (it asks first). Nothing was changed.`,
    );
  }
  if (options.check) {
    return finish(
      EXIT.OK,
      `A newer release is available: ${version}${currentVersion ? ` (installed ${currentVersion})` : ""}. Run npm run update:app to install it.`,
      { available: true, version, file: asset.name },
    );
  }
  if (crossing || check.testBuild) {
    const ok = await confirm(
      check.testBuild
        ? `Release ${version} is a TEST build. Install it over this FRIDAY?`
        : "This switches back from the TEST channel to an official release. Install it?",
    );
    if (!ok) return finish(EXIT.CANCELLED, "Not confirmed. Nothing was changed.");
  }
  if (downgrade) {
    const ok = await confirm(
      `Install the OLDER version ${version} over ${currentVersion}? Data written by a newer FRIDAY may not open in it.`,
    );
    if (!ok) return finish(EXIT.CANCELLED, "Not confirmed. Nothing was changed.");
  }
  if (!checksum.sha256) {
    const ok = await confirm(
      `${asset.name} has no published checksum. Install it without that proof?`,
    );
    if (!ok) return finish(EXIT.CANCELLED, "Not confirmed. Nothing was changed.");
  }

  // ---- the work itself holds the one update lock of this folder
  let reopen = false;
  // Set once Setup (or the new Portable file) really took over: from then on it reopens FRIDAY itself.
  let handedOver = false;
  const locked = record.withUpdateLock(
    home,
    "cmd",
    async () => {
      // ---- 4 download
      step(4, `Downloading ${asset.name}`);
      let lastShown = -1;
      const dl = ui ? ui.download({ id: asset.name, approxBytes: asset.bytes || 0 }) : null;
      const blockmap =
        (check.assets || []).find((a) => a.name === `${asset.name}.blockmap`) || null;
      const staged = await githubSync.downloadInstaller({
        root,
        url: asset.url,
        apiUrl: asset.apiUrl,
        assetId: asset.id,
        name: asset.name,
        bytes: asset.bytes,
        sha256: checksum.sha256,
        repo,
        blockmap,
        token,
        downloader: d.downloader,
        signal: d.signal,
        updatesRoot: home,
        onProgress: (info) => {
          const percent = Number(info && info.percent);
          if (!Number.isFinite(percent)) return;
          if (dl) return dl.progress(info);
          const bucket = Math.floor(percent / 25) * 25;
          if (bucket > lastShown) {
            lastShown = bucket;
            say(`${info.phase || "Downloading"} ${percent}%`);
          }
        },
      });
      if (dl) {
        dl.finish({
          ok: Boolean(staged && staged.ok),
          bytes: (staged && staged.bytes) || 0,
          sha: Boolean(staged && staged.ok && staged.verified === true),
          note:
            staged && staged.ok ? "" : String((staged && staged.error) || "failed").slice(0, 80),
        });
      }
      if (!staged || !staged.ok) {
        return {
          code: staged && staged.cancelled ? EXIT.CANCELLED : EXIT.FAILED,
          message: `${(staged && staged.error) || "The installer could not be downloaded."} Nothing was changed.`,
        };
      }

      // ---- 5 check the file
      step(5, "Checking the downloaded file");
      const verified = await safety.verifyArtifactAsync({
        file: staged.file,
        expected: checksum.sha256,
        published: staged.verified,
        version,
        currentVersion,
        channelSwitch: crossing || downgrade,
      });
      if (!verified.ok)
        return { code: EXIT.FAILED, message: `${verified.error} Nothing was changed.` };
      const signature = await safety.checkSignature({
        file: staged.file,
        publisher: String(identity.PUBLISHER || ""),
        pinned: pinnedSigners(root),
        platform: d.platform,
        run: d.signatureRun,
      });
      if (!signature.ok)
        return { code: EXIT.FAILED, message: `${signature.error} Nothing was changed.` };
      say(
        verified.verified
          ? `Checked by SHA-256${signature.signed === false ? "; the installer is not code-signed, so Windows may show a SmartScreen note and the checksum is the proof" : ""}.`
          : "No published checksum was available; you confirmed to go on.",
      );

      // ---- 6 back up your data (FRIDAY closed first, so nothing writes while it is copied)
      step(6, "Backing up your data");
      const closed = await closeForBackup({ d, root, found, confirm, say });
      reopen = Boolean(closed.reopen);
      if (!closed.ok) return { code: closed.code, message: closed.message };
      const backup = await safety.backupStateAsync({
        root: home,
        version,
        product: "production",
        freeSpace: d.freeSpace,
        extraBytes: (() => {
          try {
            return fs.statSync(staged.file).size;
          } catch {
            return 0;
          }
        })(),
      });
      if (!backup.ok) return { code: EXIT.FAILED, message: `${backup.error} Nothing was changed.` };
      const pending = safety.beginInstall({
        root: home,
        product: "production",
        version,
        currentVersion,
        installer: staged.file,
        backup: backup.backup,
        sha256: verified.sha256,
        signed: signature.signed,
        channel: crossing ? (check.testBuild ? "test" : "stable") : null,
      });
      if (!pending.ok)
        return { code: EXIT.FAILED, message: `${pending.error} Nothing was changed.` };

      // ---- 7 hand over
      step(
        7,
        portable ? "Starting the new Portable file" : "Closing FRIDAY and handing over to Setup",
      );
      const unchanged = await safety
        .sha256Async(staged.file)
        .then((digest) => digest.toLowerCase() === String(verified.sha256).toLowerCase())
        .catch(() => false);
      if (!unchanged) {
        safety.cancelInstall({ root: home });
        return {
          code: EXIT.FAILED,
          message:
            "The installer changed after it was checked, so it was not run. Nothing was changed.",
        };
      }
      const handed = portable
        ? await handOverPortable({
            d,
            found,
            staged,
            verified,
            home,
            version,
            currentVersion,
            backup,
            safety,
          })
        : await handOverSetup({ d, root, found, staged, safety });
      if (!handed.ok) {
        safety.cancelInstall({ root: home });
        return { code: EXIT.FAILED, message: `${handed.error} FRIDAY was not changed.` };
      }
      handedOver = !handed.staged;

      // ---- 8 the record
      step(8, "Writing the update record");
      record.recordUpdate(home, {
        updatedBy: "cmd",
        // Handed to Setup: the next start of the app settles it into `version` (electron/update-record.cjs settlePending).
        ...(handed.staged ? {} : { pendingVersion: version }),
        installerPath: handed.launched || staged.file,
        installerSha256: String(verified.sha256 || ""),
      });
      return {
        code: EXIT.OK,
        message: handed.staged
          ? `The installer was checked and kept at ${staged.file}. Setup runs on Windows only; run it there over your FRIDAY folder.`
          : portable
            ? `The new Portable file ${handed.launched} was started. Close the old one when it asks; your data stays in ${home}. The next start confirms the update.`
            : `Setup was started for ${version}. It closes FRIDAY, installs in place and reopens it; your data stays. The next start confirms the update.`,
        handoffPid: handed.pid,
        launched: handed.launched || staged.file,
        backup: backup.backup,
        version,
      };
    },
    {
      keepWhen: (r) => Boolean(r && r.code === EXIT.OK && r.handoffPid),
      handoffOf: (r) =>
        r && Number.isInteger(r.handoffPid)
          ? { pid: r.handoffPid, file: String(r.launched || "") }
          : null,
    },
  );
  const outcome = await locked.finally(() => {
    // FRIDAY was closed for the backup but Setup never took over (it reopens FRIDAY itself when it runs): start it
    // again, also when a step after the close failed with an error.
    if (reopen && !portable && !handedOver && reopenApp(d, found.appExe)) {
      say("FRIDAY was started again.");
    }
  });
  if (outcome && outcome.busy) return finish(EXIT.BUSY, `${outcome.message} Nothing was changed.`);
  return finish(outcome.code, outcome.message, outcome);
}

/** Thumbprints FRIDAY's own signed builds may carry (config/security/update-signer.json), when the file is there. */
function pinnedSigners(root) {
  try {
    const list = JSON.parse(
      fs.readFileSync(path.join(root, "config", "security", "update-signer.json"), "utf8"),
    ).thumbprints;
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

/** Run Setup silently over the installed program through the batch launcher; FRIDAY reopens if Setup refuses. */
async function handOverSetup({ d, root, found, staged, safety }) {
  const launch = safety.installerLaunch({
    file: staged.file,
    appExe: found.appExe,
    root: safety.installFolderFor({ execPath: found.appExe, root, platform: d.platform }),
    scriptDir: path.join(root, "updates"),
    platform: d.platform,
  });
  if (!launch) {
    if (d.platform !== "win32") return { ok: true, staged: true, launched: staged.file };
    return {
      ok: false,
      error: "The update launcher could not be prepared for this folder, so Setup was not started.",
    };
  }
  try {
    const child = d.spawn(launch.command, launch.args, launch.options);
    const started = await require("../electron/portable-update.cjs").confirmStarted(child);
    if (!started.ok)
      return { ok: false, error: `The update could not be started (${started.error}).` };
    if (child.unref) child.unref();
    return { ok: true, launched: staged.file, pid: child.pid };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

/** Copy the Portable file beside the running one (never over it), record it as pending, and start it. */
async function handOverPortable({
  d,
  found,
  staged,
  verified,
  home,
  version,
  currentVersion,
  backup,
  safety,
}) {
  const portableUpdate = require("../electron/portable-update.cjs");
  const portableData = require("../electron/portable-data.cjs");
  if (!portableData.isPortableAsset(path.basename(staged.file))) {
    return {
      ok: false,
      error: "This is the Setup installer. The Portable EXE updates with the Portable file.",
    };
  }
  const target = portableData.updateTarget({
    file: staged.file,
    env: {
      PORTABLE_EXECUTABLE_FILE: found.file,
      PORTABLE_EXECUTABLE_DIR: path.dirname(found.file),
    },
    fallbackDir: path.dirname(staged.file),
  });
  if (!target) {
    return {
      ok: false,
      error:
        "The new Portable file would take the name of the one that runs, or its folder cannot be written.",
    };
  }
  try {
    if (path.resolve(target).toLowerCase() !== path.resolve(staged.file).toLowerCase()) {
      const copied = await portableUpdate.stageCopy({
        file: staged.file,
        target,
        sha256: verified.sha256,
        hash: (candidate) => safety.sha256Async(candidate),
        freeSpace: d.freeSpace
          ? (dir) => d.freeSpace(dir)
          : (dir) => require("../electron/resilient-download.cjs").freeBytes(dir),
      });
      if (!copied.ok) return { ok: false, error: copied.error };
    }
    portableUpdate.beginUpdate({
      home,
      from: found.file,
      to: target,
      version,
      fromVersion: currentVersion,
      sha256: verified.sha256,
      backup: backup.backup,
    });
    const child = d.spawn(target, ["--friday-restart=1"], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    const started = await portableUpdate.confirmStarted(child);
    if (!started.ok) {
      portableUpdate.failUpdate({ home, reason: String(started.error) });
      return { ok: false, error: `The new file could not be started (${started.error}).` };
    }
    if (child.unref) child.unref();
    return { ok: true, launched: target, pid: child.pid };
  } catch (error) {
    portableUpdate.failUpdate({ home, reason: String(error.message || error) });
    return { ok: false, error: String(error.message || error) };
  }
}

async function cli(argv = process.argv.slice(2)) {
  const result = await updateApp(argv, { scriptDir: __dirname });
  return result.code;
}

module.exports = {
  EXIT,
  HELP,
  parseArgs,
  installKind,
  versionFromName,
  installedVersion,
  portableHome,
  repairProgram,
  updateApp,
  cli,
};

if (require.main === module) {
  cli().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(
        `${table.PREFIX} ${scrub(error && error.message ? error.message : error)}\n`,
      );
      process.exit(EXIT.FAILED);
    },
  );
}
