/**
 * FRIDAY · in-app uninstall entry.
 *
 * Settings -> Updates -> "Repair and remove" starts the REAL uninstaller (`<root>\App\Uninstall FRIDAY.exe`, the same file
 * Apps & Features and the Start-menu "Uninstall FRIDAY" link run). Nothing is deleted here: the uninstaller decides, with
 * the ownership marks it reads itself (installer/build/installer.nsh), what its two modes remove.
 *
 *   keep   `/S`              program only; data, installations, downloads and the pointer stay, a reinstall continues there.
 *   erase  `/S /DELETEDATA`  the WHOLE folder when FRIDAY made it, the named data folders of an adopted folder or a checkout.
 *
 * The uninstaller refuses to run (exit code 2, nothing removed) while FRIDAY is open, so FRIDAY asks once in a native
 * dialog, then a hidden helper waits for this process to exit and starts it. The path and the switches travel in the
 * helper's environment, never in its command line, so a folder name with an apostrophe or an ampersand stays whole.
 * Portable runs have no uninstaller: the answer names the data folder instead.
 *
 * Pure: the registry, the file system and the process spawner are injected, so tests run it anywhere.
 */
const path = require("node:path");

const PRODUCT_KEY = "HKCU\\Software\\FRIDAY";
const MODES = ["keep", "erase"];

const same = (a, b) =>
  !!a &&
  !!b &&
  path.win32.normalize(String(a)).replace(/\\+$/, "").toLowerCase() ===
    path.win32.normalize(String(b)).replace(/\\+$/, "").toLowerCase();

/**
 * What the in-app entry can do on this install.
 * deps: { platform, packaged, portable, portableData, execPath, readRegistry(key,name), exists(path) }
 * -> { supported, reason?, portable?, dataFolder?, product, uninstaller, appDir, root, owned, eraseAvailable }
 */
function describe(deps = {}) {
  const platform = deps.platform || process.platform;
  const base = {
    supported: false,
    product: "FRIDAY",
    uninstaller: "",
    appDir: "",
    root: "",
    owned: false,
    eraseAvailable: false,
  };
  if (platform !== "win32")
    return { ...base, reason: "Uninstalling from inside FRIDAY is available on Windows." };
  if (deps.portable) {
    return {
      ...base,
      portable: true,
      dataFolder: deps.portableData || "",
      reason:
        "This is the portable FRIDAY: it has no uninstaller. Close FRIDAY and delete the EXE; your data is in the FRIDAY-Portable-Data folder next to it, delete it only if you want the data gone too.",
    };
  }
  if (!deps.packaged)
    return { ...base, reason: "A source checkout has no installed program to uninstall." };
  const exec = String(deps.execPath || "");
  const appDir = path.win32.dirname(exec);
  const tail = path.win32.basename(appDir).toLowerCase();
  if (tail !== "app" && tail !== "testapp") {
    return {
      ...base,
      reason: "FRIDAY is not running from an installed program folder (<folder>\\App).",
    };
  }
  const product = tail === "testapp" ? "FRIDAY Test" : "FRIDAY";
  const uninstaller = path.win32.join(appDir, `Uninstall ${product}.exe`);
  const exists = deps.exists || (() => false);
  if (!exists(uninstaller)) {
    return {
      ...base,
      product,
      appDir,
      reason: `The uninstaller was not found at ${uninstaller}. Use Windows Settings, Apps, to remove FRIDAY.`,
    };
  }
  const root = path.win32.dirname(appDir);
  const read = deps.readRegistry || (() => null);
  const workspace = read(PRODUCT_KEY, "WorkspacePath");
  const ownedMark = read(PRODUCT_KEY, "OwnedRoot");
  const owned = product === "FRIDAY" && same(ownedMark, workspace) && same(workspace, root);
  return {
    supported: true,
    product,
    uninstaller,
    appDir,
    root,
    owned,
    eraseAvailable: product === "FRIDAY",
  };
}

/** The native confirmation for one mode: what the uninstaller will remove, said as plainly as the uninstaller says it. */
function confirmation(info, mode) {
  if (mode === "erase") {
    const what = info.owned
      ? `The WHOLE folder ${info.root} goes, with everything in it: chats, memory, settings, credentials, models, runtimes, voices, downloads, installations and any file of yours inside it.`
      : `FRIDAY's own data folders in ${info.root} go (only the ones FRIDAY added). The folder and your other files stay.`;
    return {
      message: "Uninstall FRIDAY and erase all data?",
      detail: `${what}\n\nFRIDAY closes first. This cannot be undone.`,
      buttons: ["Erase all data and uninstall", "Cancel"],
    };
  }
  return {
    message: "Uninstall FRIDAY and keep my data?",
    detail: `FRIDAY's program folder ${info.appDir} is removed. Your data, installations and downloads in ${info.root} stay, and installing FRIDAY again continues from them.\n\nFRIDAY closes first.`,
    buttons: ["Uninstall and keep my data", "Cancel"],
  };
}

/** The hidden helper that waits for this process to exit, then runs the uninstaller silently. null when it cannot be built. */
function launchPlan(
  info,
  mode,
  {
    pid = process.pid,
    systemRoot = process.env.SystemRoot || "C:\\Windows",
    platform = process.platform,
  } = {},
) {
  if (platform !== "win32" || !info?.supported || !MODES.includes(mode)) return null;
  if (mode === "erase" && !info.eraseAvailable) return null;
  const shell = path.win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script =
    "Set-Location -LiteralPath $env:TEMP; " +
    "try { Wait-Process -Id ([int]$env:FRIDAY_UNINSTALL_PID) -Timeout 90 -ErrorAction SilentlyContinue } catch { }; " +
    "Start-Sleep -Seconds 2; " +
    "Start-Process -FilePath $env:FRIDAY_UNINSTALL_EXE -ArgumentList $env:FRIDAY_UNINSTALL_ARGS";
  return {
    command: shell,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ],
    options: {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        FRIDAY_UNINSTALL_EXE: info.uninstaller,
        FRIDAY_UNINSTALL_ARGS: mode === "erase" ? "/S /DELETEDATA" : "/S",
        FRIDAY_UNINSTALL_PID: String(pid),
      },
    },
  };
}

/**
 * Ask, then hand over. deps: { confirm({message,detail,buttons}) -> Promise<boolean>, spawn(command,args,options) -> child,
 * shutdown() -> void, plus describe()'s deps }. Never throws: every outcome is a `{ ok, ... }` answer.
 */
async function run(mode, deps = {}) {
  if (!MODES.includes(mode)) return { ok: false, error: "Choose keep my data or erase all data." };
  const info = describe(deps);
  if (!info.supported) return { ok: false, error: info.reason, portable: !!info.portable };
  if (mode === "erase" && !info.eraseAvailable) {
    return {
      ok: false,
      error: "FRIDAY Test never erases data. Use FRIDAY's own uninstaller for that.",
    };
  }
  const plan = launchPlan(info, mode, {
    pid: deps.pid,
    systemRoot: deps.systemRoot,
    platform: deps.platform,
  });
  if (!plan) return { ok: false, error: "The uninstaller could not be prepared on this PC." };
  const approved = await deps.confirm(confirmation(info, mode));
  if (!approved) return { ok: false, declined: true };
  try {
    const child = deps.spawn(plan.command, plan.args, plan.options);
    child?.unref?.();
  } catch (e) {
    return { ok: false, error: `The uninstaller could not be started: ${e?.message || e}` };
  }
  deps.shutdown?.();
  return { ok: true, launched: true, mode, root: info.root, owned: info.owned };
}

module.exports = { describe, confirmation, launchPlan, run, MODES };
