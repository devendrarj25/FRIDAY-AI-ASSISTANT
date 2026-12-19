/**
 * FRIDAY · in-app uninstall entry.
 *
 * Settings -> Updates -> "Repair and remove" starts the REAL uninstaller (`<root>\App\Uninstall FRIDAY.exe`, the same file
 * Apps & Features and the Start-menu "Uninstall FRIDAY" link run). Nothing is deleted here: the uninstaller decides, with
 * the ownership marks it reads itself (installer/build/installer.nsh), what its two modes remove.
 *
 *   keep   `/S`              program only; data, installations, downloads and the pointer stay, a reinstall continues there.
 *   erase  `/S /DELETEDATA` the WHOLE folder when FRIDAY made it (OwnedRoot), else the named data folders of a folder FRIDAY cannot prove.
 *          `/S /DELETEDATA /DELETEROOT` the WHOLE folder of a PROVEN install: Setup adopted the folder (AdoptedRoot) and put its own
 *          files in it first, so the folder is never "empty" and never marked, yet it is FRIDAY's install folder (the pointer,
 *          the registry record and the parent of App are one folder). The confirmation below names it, and the uninstaller
 *          proves it again from the registry before it deletes anything: a folder that is a drive, a shell folder, or reached
 *          through a link is refused there. A source checkout keeps its code (only its data goes) on this silent route.
 *
 * The uninstaller refuses to run (exit code 2, nothing removed) while FRIDAY is open, so FRIDAY asks once in a native
 * dialog, then a hidden helper waits for this process to exit and starts it. The path and the switches travel in the
 * helper's environment, never in its command line, so a folder name with an apostrophe or an ampersand stays whole.
 * The helper runs a %TEMP% copy of the uninstaller with `_?=<program folder>` and waits for it, so it reads the real exit
 * code: a stop (a silent run answers its own messages) is written to <root>\logs\setup.log and shown in a plain message.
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
    proven: false,
    wholeFolder: false,
    source: false,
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
  // Proven by Setup's own record: the adoption mark names the pointer's folder, which is the parent of App.
  const proven =
    product === "FRIDAY" &&
    !owned &&
    same(workspace, root) &&
    same(read(PRODUCT_KEY, "AdoptedRoot"), root);
  const source = exists(path.win32.join(root, "scripts", "build-windows.cmd"));
  return {
    supported: true,
    product,
    uninstaller,
    appDir,
    root,
    owned,
    proven,
    wholeFolder: owned || proven,
    source,
    eraseAvailable: product === "FRIDAY",
  };
}

/** The native confirmation for one mode: what the uninstaller will remove, said as plainly as the uninstaller says it. */
function confirmation(info, mode) {
  if (mode === "erase") {
    let what = `FRIDAY's own data folders in ${info.root} go (only the ones FRIDAY added). The folder and your other files stay.`;
    if (info.owned || info.proven) {
      what = `The WHOLE folder ${info.root} goes, with everything in it: chats, memory, settings, credentials, models, runtimes, voices, downloads, installations and any file of yours inside it.`;
      if (info.proven && info.source)
        what = `FRIDAY's own data in ${info.root} goes (chats, memory, settings, credentials, models, runtimes, voices). This folder is a source checkout: your source code, Git history and build output stay.`;
      else if (info.proven)
        what += ` FRIDAY made some of what is in it (setup and build output) and not everything: it stops every program using the folder first, then removes it, and keeps retrying after it closes until the folder is gone.`;
    }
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

/** What the helper shows when the silent uninstaller stopped: the silent run answers its own stop messages, so this one says it. */
function failureMessage(info, mode) {
  const product = info?.product || "FRIDAY";
  const what = mode === "erase" ? "uninstall and erase" : "uninstall";
  return (
    `The ${product} ${what} stopped before it finished, so ${product} may still be installed.\r\n\r\n` +
    `A silent uninstall cannot show the reason. Open Windows Settings, Apps, and uninstall ${product} from there ` +
    `(or run "Uninstall ${product}" in ${info?.appDir || "its program folder"}): it shows why it stopped and what to do.`
  );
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
  // FRIDAY's whole process tree must be gone before the uninstaller starts, not only this window's process: the kernel, a
  // model server or a tray helper outlives it for a moment and would make the uninstaller stop and ask. The tree is every
  // program running from the program folder; the wait is bounded, and the uninstaller stops what is still left.
  const script =
    // The helper now stays alive while the uninstaller runs, so its own process directory must not hold the program
    // folder or the FRIDAY folder (Set-Location alone does not move it in Windows PowerShell).
    "Set-Location -LiteralPath $env:TEMP; [Environment]::CurrentDirectory = $env:TEMP; " +
    "try { Wait-Process -Id ([int]$env:FRIDAY_UNINSTALL_PID) -Timeout 90 -ErrorAction SilentlyContinue } catch { }; " +
    "$prefix = $env:FRIDAY_UNINSTALL_APPDIR + [char]92; " +
    "for ($n = 0; $n -lt 60; $n++) { " +
    "$left = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne $PID -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }); " +
    "if ($left.Count -eq 0) { break }; Start-Sleep -Seconds 1 }; " +
    "Start-Sleep -Seconds 2; " +
    // A plain NSIS uninstaller copies itself to %TEMP%, starts that copy and exits 0 at once, so its exit code says nothing.
    // The helper makes that copy itself and runs it with `_?=<program folder>` (last and unquoted, NSIS reads the rest of
    // the line), the way electron-builder runs an old uninstaller: the copy runs in place of the original, the original in
    // App is free to be removed, and the real exit code comes back. Only when the copy cannot be made does it start the
    // original as before.
    "$copy = Join-Path $env:TEMP ('FRIDAY-uninstall-' + [guid]::NewGuid().ToString('N') + '.exe'); " +
    "try { Copy-Item -LiteralPath $env:FRIDAY_UNINSTALL_EXE -Destination $copy -Force -ErrorAction Stop } catch { $copy = $null }; " +
    "if (-not $copy) { Start-Process -FilePath $env:FRIDAY_UNINSTALL_EXE -ArgumentList $env:FRIDAY_UNINSTALL_ARGS; exit 0 }; " +
    "$code = 1; " +
    "try { $p = Start-Process -FilePath $copy -ArgumentList ($env:FRIDAY_UNINSTALL_ARGS + ' _?=' + $env:FRIDAY_UNINSTALL_APPDIR) -PassThru -ErrorAction Stop; " +
    "$null = $p.Handle; $p.WaitForExit(); $code = $p.ExitCode } catch { $code = 1 }; " +
    "for ($n = 0; $n -lt 10 -and (Test-Path -LiteralPath $copy); $n++) { Remove-Item -LiteralPath $copy -Force -ErrorAction SilentlyContinue; if (Test-Path -LiteralPath $copy) { Start-Sleep -Seconds 1 } }; " +
    // A silent uninstaller answers every stop message itself, so a stop is reported here: one line in FRIDAY's own install
    // log (when the folder still has one) and one plain message, both from the environment.
    "if ($code -ne 0) { " +
    "$logs = $null; if ($env:FRIDAY_UNINSTALL_ROOT) { $logs = Join-Path $env:FRIDAY_UNINSTALL_ROOT 'logs' }; " +
    "if ($logs -and (Test-Path -LiteralPath $logs -PathType Container)) { " +
    "try { Add-Content -LiteralPath (Join-Path $logs 'setup.log') -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $env:FRIDAY_UNINSTALL_LOGLINE + ' (exit code ' + $code + ')') -Encoding ASCII -ErrorAction Stop } catch { } }; " +
    "try { Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:FRIDAY_UNINSTALL_FAILMSG, $env:FRIDAY_UNINSTALL_TITLE, 'OK', 'Warning') } catch { } }";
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
        FRIDAY_UNINSTALL_ARGS:
          mode === "erase" ? (info.proven ? "/S /DELETEDATA /DELETEROOT" : "/S /DELETEDATA") : "/S",
        FRIDAY_UNINSTALL_APPDIR: info.appDir,
        FRIDAY_UNINSTALL_PID: String(pid),
        FRIDAY_UNINSTALL_ROOT: info.root || "",
        FRIDAY_UNINSTALL_TITLE: `${info.product || "FRIDAY"} Uninstall`,
        FRIDAY_UNINSTALL_LOGLINE: `${info.product || "FRIDAY"} uninstall from the app (${mode === "erase" ? "erase all data" : "keep data"}): the uninstaller stopped before it finished.`,
        FRIDAY_UNINSTALL_FAILMSG: failureMessage(info, mode),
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
  return {
    ok: true,
    launched: true,
    mode,
    root: info.root,
    owned: info.owned,
    wholeFolder: info.wholeFolder,
  };
}

module.exports = { describe, confirmation, failureMessage, launchPlan, run, MODES };
