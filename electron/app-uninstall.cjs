/**
 * FRIDAY · in-app uninstall entry.
 *
 * Settings -> Updates -> "Repair and remove" starts the REAL uninstaller (`<root>\App\Uninstall FRIDAY.exe`, the same file
 * Apps & Features and the Start-menu "Uninstall FRIDAY" link run). Nothing is deleted here: the uninstaller decides, with
 * the ownership marks it reads itself (installer/build/installer.nsh), what its two modes remove.
 *
 *   keep   `/S`              program only; data, installations, downloads and the pointer stay, a reinstall continues there.
 *   erase  `/S /DELETEDATA` everything of FRIDAY's in the folder, and the folder, when FRIDAY made it (OwnedRoot), else the named
 *          data folders of a folder FRIDAY cannot prove.
 *          `/S /DELETEDATA /DELETEROOT` the WHOLE folder of a PROVEN install: Setup adopted the folder (AdoptedRoot) and put its own
 *          files in it first, so the folder is never "empty" and never marked, yet it is FRIDAY's install folder (the pointer,
 *          the registry record and the parent of App are one folder). The confirmation below names it, and the uninstaller
 *          proves it again from the registry before it deletes anything: a folder that is a drive, a shell folder, or reached
 *          through a link is refused there.
 *          `/DELETESOURCE` the source code too, when the folder is also FRIDAY's source folder: a question of its own.
 *          `/DELETEOTHERS` the files and folders no class of the contract knows (foreignNames): they are named, and a question of
 *          their own decides. Without these two switches the uninstaller keeps the code, or his files and the folder they lie in.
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
const fs = require("node:fs");
const { COPY_SUFFIX, PATHS, isOnlyMade } = require("./friday-contract.cjs");

const PRODUCT_KEY = "HKCU\\Software\\FRIDAY";
const MODES = ["keep", "erase"];

const same = (a, b) =>
  !!a &&
  !!b &&
  path.win32.normalize(String(a)).replace(/\\+$/, "").toLowerCase() ===
    path.win32.normalize(String(b)).replace(/\\+$/, "").toLowerCase();

// Made by setup and the build in the source folder. In a folder without FRIDAY's source such a name is not hers.
const MADE_IN_SOURCE = [
  ".env*",
  ".git",
  ".output",
  ".ruff_cache",
  ".tanstack",
  ".venv",
  "dist",
  "dist-desktop",
  "node_modules",
  "release",
  "release-notes.md",
];
// Source folders of today whose names an earlier FRIDAY also made in every data folder.
const MADE_BEFORE = ["core", "docs", "installer", "testing"];
// The program folders and FRIDAY Test's data have rules of their own.
const APART = ["App", "TestApp", "profiles"];

/**
 * The names at the top of the FRIDAY folder that "Erase all data" may take, from the one table of the contract:
 * { own: in every FRIDAY folder, source: only where the folder is also the source folder, apart: rules of their own }.
 * The lists in installer/build/installer.nsh (FridayUnNames, FridayUnSourceNames) are held equal to these by a test.
 */
function uninstallNames() {
  const names = { own: [], source: [], apart: [...APART] };
  for (const { path: at, kind } of PATHS) {
    const top = at.replace(/\/$/, "");
    if (top.includes("/") || APART.includes(top)) continue;
    if (MADE_BEFORE.includes(top) || (kind !== "source" && !MADE_IN_SOURCE.includes(top)))
      names.own.push(top);
    else names.source.push(top);
  }
  return names;
}

/**
 * Of these names, the folders an older FRIDAY made and never put anything in: hers only while no file is in them.
 * `data`: only where the folder holds no source (there they are the project's own). Held equal to installer.nsh by a test.
 */
function emptyNames() {
  return {
    always: PATHS.filter((one) => isOnlyMade(one) && !one.path.slice(0, -1).includes("/")).map(
      (one) => one.path.slice(0, -1),
    ),
    data: [...MADE_BEFORE.filter((name) => name !== "installer"), "releases"],
  };
}

/** Does anything but folders and Git's placeholders lie in it? A folder that cannot be read counts as one that holds something. */
function holdsSomething(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .some((entry) =>
        entry.isDirectory()
          ? holdsSomething(path.join(dir, entry.name))
          : ![".gitkeep", ".gitignore"].includes(entry.name),
      );
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

// What FRIDAY herself writes at the root under a name anybody could use: hers only when the first line is hers.
const FIRST_LINES = {
  "readme.md": "# FRIDAY Workspace",
  "changelog.md": "# FRIDAY workspace changelog",
  ".gitignore": "cache/",
};

/** The names in the root that no class of the contract knows: his, named to him, and gone only after a yes of their own. */
function foreignNames(root, { source = false, list, firstLine, holds = holdsSomething } = {}) {
  const read = list || ((dir) => fs.readdirSync(dir));
  const line =
    firstLine ||
    ((file) => {
      try {
        return fs.readFileSync(file, "utf8").split(/\r?\n/, 1)[0];
      } catch {
        return "";
      }
    });
  const names = uninstallNames();
  const known = new Set(
    [...names.own, ...names.apart, ...(source ? names.source : [])].map((n) => n.toLowerCase()),
  );
  const isKnown = (name) =>
    known.has(name) ||
    (source && name.startsWith(".env")) ||
    // A half-written or set-aside copy belongs to the file it is a copy of.
    known.has(name.replace(COPY_SUFFIX, ""));
  const empty = emptyNames();
  const onlyMade = new Set([...empty.always, ...(source ? [] : empty.data)]);
  let entries;
  try {
    entries = read(root);
  } catch {
    return [];
  }
  return entries.filter((entry) => {
    const name = String(entry).toLowerCase();
    if (onlyMade.has(name)) return holds(path.join(root, entry));
    if (isKnown(name)) return false;
    const hers = FIRST_LINES[name];
    return !(hers && line(path.join(root, entry)) === hers);
  });
}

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
    // He moved his data to another folder in Settings: the program still lies here, and an erase does not reach there.
    dataFolder: workspace && !same(workspace, root) ? workspace : root,
    owned,
    proven,
    wholeFolder: owned || proven,
    source,
    foreign:
      owned || proven
        ? foreignNames(root, {
            source,
            list: deps.list,
            firstLine: deps.firstLine,
            holds: deps.holds,
          })
        : [],
    eraseAvailable: product === "FRIDAY",
  };
}

/** The native confirmation for one mode: what the uninstaller will remove, said as plainly as the uninstaller says it. */
function confirmation(info, mode) {
  const isElsewhere = Boolean(info.dataFolder) && !same(info.dataFolder, info.root);
  if (mode === "erase") {
    let what = isElsewhere
      ? `Only FRIDAY's program folder ${info.appDir} goes. Your data is in another folder, ${info.dataFolder}, and what you had before is still in ${info.root}: FRIDAY erases neither of them from here, so delete them yourself when you want them gone.`
      : `FRIDAY's own data folders in ${info.root} go (only the ones FRIDAY added). The folder and your other files stay.`;
    if (info.owned || info.proven)
      what =
        `FRIDAY's folder ${info.root} goes, with everything of FRIDAY's in it: chats, memory, settings, keys, projects, your agents and skills, models, downloads, installations and safety copies.` +
        (info.source
          ? " It is also the folder of FRIDAY's source code: FRIDAY asks about the code next."
          : "") +
        (info.foreign?.length
          ? " It also holds files FRIDAY did not make: FRIDAY names them and asks about them next."
          : "") +
        "\n\nEvery program, service, scheduled task and start-up entry of FRIDAY is stopped first. What a program still holds is named and removed at your next sign-in. Programs installed elsewhere on this PC, such as Python or Ollama, stay.";
    return {
      message: "Uninstall FRIDAY and erase all data?",
      detail: `${what}\n\nFRIDAY closes first. This cannot be undone.`,
      buttons: ["Erase all data and uninstall", "Cancel"],
    };
  }
  return {
    message: "Uninstall FRIDAY and keep my data?",
    detail: `FRIDAY's program folder ${info.appDir}, her caches and her start-up entries are removed. Your chats, memory, settings, keys, projects, models, downloads and installations in ${info.dataFolder || info.root} stay, and FRIDAY installed into this folder again finds them.\n\nFRIDAY closes first.`,
    buttons: ["Uninstall and keep my data", "Cancel"],
  };
}

/** The source folder's own question. The second button (and Escape) keeps the code. */
function sourceConfirmation(info) {
  return {
    message: "Erase FRIDAY's source code too?",
    detail: `${info.root} is also the folder of FRIDAY's source code (package.json, src, electron, kernel, scripts), with its Git history and build output. If the code goes too, the whole folder goes. If you keep it, only FRIDAY's data and her program go.`,
    buttons: ["Erase the source code too", "Keep the source code"],
  };
}

/** The question about what no class of the contract knows. The second button (and Escape) keeps it. */
function foreignConfirmation(info) {
  const shown = info.foreign.slice(0, 20).join("\n");
  const more = info.foreign.length > 20 ? `\nand ${info.foreign.length - 20} more` : "";
  return {
    message: "Delete the files FRIDAY did not make too?",
    detail: `These are in ${info.root}, and FRIDAY did not make them:\n\n${shown}${more}\n\nIf you keep them, they stay where they are, and so does the folder around them. Everything of FRIDAY's goes.`,
    buttons: ["Delete them too", "Keep them"],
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
    eraseSource = false,
    eraseOthers = false,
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
          mode === "erase"
            ? "/S /DELETEDATA" +
              (info.proven ? " /DELETEROOT" : "") +
              (eraseSource && info.wholeFolder && info.source ? " /DELETESOURCE" : "") +
              (eraseOthers && info.wholeFolder ? " /DELETEOTHERS" : "")
            : "/S",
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
  const prepare = (answers) =>
    launchPlan(info, mode, {
      pid: deps.pid,
      systemRoot: deps.systemRoot,
      platform: deps.platform,
      ...answers,
    });
  if (!prepare()) return { ok: false, error: "The uninstaller could not be prepared on this PC." };
  const approved = await deps.confirm(confirmation(info, mode));
  if (!approved) return { ok: false, declined: true };
  const whole = mode === "erase" && info.wholeFolder;
  const eraseSource =
    whole && info.source ? (await deps.confirm(sourceConfirmation(info))) === true : false;
  // A kept source folder keeps every other file as well: only her data goes from it, so there is nothing to ask.
  const eraseOthers =
    whole && info.foreign.length > 0 && (!info.source || eraseSource)
      ? (await deps.confirm(foreignConfirmation(info))) === true
      : false;
  const plan = prepare({ eraseSource, eraseOthers });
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
    eraseSource,
    eraseOthers,
  };
}

module.exports = {
  describe,
  confirmation,
  sourceConfirmation,
  foreignConfirmation,
  foreignNames,
  uninstallNames,
  emptyNames,
  failureMessage,
  launchPlan,
  run,
  MODES,
};
