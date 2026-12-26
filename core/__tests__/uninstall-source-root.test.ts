/**
 * The folder setup and `build:win` run in is the FRIDAY folder, so the FRIDAY folder can be a Git checkout of the
 * source. "Delete all FRIDAY data" used to remove the whole folder, which would have deleted the owner's code, Git
 * history and build output with it. The uninstaller now detects a source checkout and removes only FRIDAY's own data.
 * Text-level checks on the NSIS script and its PowerShell helper (no NSIS or PowerShell runs here), plus the lists the
 * helper carries, pinned to the contract they copy.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const nsh = read("installer/build/installer.nsh");
const ps1 = read("installer/build/remove-source-root-data.ps1");
const contract = require_("../../electron/friday-contract.cjs") as {
  OWNERSHIP: { data: string[]; program: string[] };
  PATHS: { path: string; kind: string }[];
  isHers: (rel: string) => boolean;
};

const WHOLE_FOLDER = ["RMDir", "/r", "/REBOOTOK", '"$FridayUnRoot"'].join(" ");

function listIn(name: string): string[] {
  const match = new RegExp(`\\$${name} = @\\(([^)]*)\\)`).exec(ps1);
  expect(match, name).toBeTruthy();
  return [...match![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

describe("uninstall never deletes a source checkout used as the FRIDAY folder unless the owner asks for it", () => {
  it("whole-folder removal is reachable only when the folder is not a source checkout, or the owner chose complete removal", () => {
    const remove = nsh.indexOf(WHOLE_FOLDER);
    expect(remove).toBeGreaterThan(-1);
    expect(nsh.indexOf(WHOLE_FOLDER, remove + 1)).toBe(-1);
    const before = nsh.slice(nsh.lastIndexOf("Call un.FridayDetectSource", remove), remove);
    expect(before).toContain('${If} $FridayUnSource == "1"');
    // A checkout is kept unless the owner's own choice (set only after the second confirmation) says otherwise.
    expect(before).toContain('${AndIf} $FridayUnWipeSource != "1"');
    expect(before).toContain("remove-source-root-data.ps1");
    expect(before).toContain("${Else}");
  });

  it("only the confirmed page choice, or the switch the app passes after its own question, can wipe a checkout", () => {
    const wipeSets = nsh.match(/StrCpy \$FridayUnWipeSource "1"/g) ?? [];
    expect(wipeSets).toHaveLength(2);
    const leave = nsh.slice(
      nsh.indexOf("Function un.FridayDataPageLeave"),
      nsh.indexOf("FunctionEnd", nsh.indexOf("Function un.FridayDataPageLeave")),
    );
    // The only place that sets it sits behind the "Delete all of it?" question, after the Abort of a No.
    expect(leave.indexOf('StrCpy $FridayUnWipeSource "1"')).toBeGreaterThan(leave.indexOf("Abort"));
    expect(leave).toContain("IDYES friday_confirm_wipe");
    expect(leave).toContain("friday_confirm_wipe:");
    // Every other start is "0": the silent path (customUnInit), the page's Pre and Leave.
    const init = nsh.slice(
      nsh.indexOf("!macro customUnInit"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInit")),
    );
    expect(init).toContain('StrCpy $FridayUnWipeSource "0"');
    // The silent one: only with /S, only in an erase, only for the whole word /DELETESOURCE.
    const silent = init.indexOf('StrCpy $FridayUnWipeSource "1"');
    expect(silent).toBeGreaterThan(init.indexOf('StrCpy $FridayUnPath "/DELETESOURCE"'));
    expect(init.indexOf('StrCpy $FridayUnPath "/DELETESOURCE"')).toBeGreaterThan(
      init.lastIndexOf('${If} $FridayUnMode == "delete"', silent),
    );
    expect(init.indexOf("${If} ${Silent}")).toBeLessThan(silent);
    expect(leave).toContain('StrCpy $FridayUnWipeSource "0"');
    // The checkbox that keeps the code is offered only for a checkout and starts unticked.
    expect(nsh).toContain(
      "This is also FRIDAY's source folder (package.json): the source code and its Git history go too. Tick here to keep the code.",
    );
    expect(nsh).toMatch(/\$\{NSD_SetState\} \$FridayUnKeepSource \$\{BST_UNCHECKED\}/);
  });

  it("the detached sweeper that runs after the uninstaller exits also spares a source checkout", () => {
    const sweeper = nsh
      .split("\n")
      .filter((line) => line.includes("nsExec::Exec 'cmd.exe /c start"));
    expect(sweeper).toHaveLength(1);
    const at = nsh.indexOf(sweeper[0]!);
    const before = nsh.slice(nsh.lastIndexOf("Call un.FridayDetectSource", at), at);
    // In a source checkout the root entry is emptied first; the sweeper skips an empty entry (Where-Object { $$_ }).
    expect(before).toContain('${If} $FridayUnSource == "1"');
    expect(before).toContain('${AndIf} $FridayUnWipeSource != "1"');
    expect(before).toContain('StrCpy $FridayUnRoot ""');
    expect(sweeper[0]).toContain("Where-Object { $$_ }");
  });

  it("recognises FRIDAY's own checkout by its build script, never by a bare .git folder", () => {
    const start = nsh.indexOf("Function un.FridayDetectSource");
    const fn = nsh.slice(start, nsh.indexOf("FunctionEnd", start));
    expect(fn).toContain('"$FridayUnRoot\\scripts\\build-windows.cmd"');
    // Every project has a .git: it would hand the broad data cleaner to a foreign repository.
    expect(fn.replace(/^\s*;.*$/gm, "")).not.toContain(".git");
    expect(ps1.replace(/^\s*#.*$/gm, "")).not.toMatch(/\.git'/);
    expect(ps1).toMatch(
      /\$isSource = Test-Path -LiteralPath \(Join-Path \$full 'scripts\\build-windows\.cmd'\)/,
    );
  });

  it("the helper never follows or deletes through a junction or a symbolic link, and refuses a folder that is not FRIDAY's source", () => {
    expect(ps1).toContain("[IO.FileAttributes]::ReparsePoint");
    // A link goes itself (Directory.Delete on a folder link removes the link only); what it points at is not touched.
    expect(ps1).toContain("[IO.Directory]::Delete($Item.FullName)");
    // The FRIDAY folder itself as a link is refused before anything in it is read or removed.
    const guard = ps1.search(
      /\$self\.Attributes -band \[IO\.FileAttributes\]::ReparsePoint\)\) \{ exit 2 \}/,
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(ps1.indexOf("foreach ($name in ($dataFolders + $otherFolders))"));
    // No Get-ChildItem -Recurse is left: Windows PowerShell follows folder links with it.
    expect(ps1.replace(/^\s*#.*$/gm, "")).not.toMatch(/-Recurse/);
    expect(ps1).toMatch(/function Remove-Tree/);
    expect(ps1).toMatch(/function Remove-Weights/);
  });

  it("says so on the uninstall page and in both confirmations", () => {
    // Keep the code: the data-only question.
    expect(nsh).toContain("Your source code and Git history in that folder are not touched.");
    // Complete removal: the question names the code, the history and the build output, and tells what to close.
    expect(nsh).toContain("This permanently deletes FRIDAY, all her data AND her source code in:");
    expect(nsh).toContain("and the source code, Git history and build output go too.");
    expect(nsh).toContain("Close any command window or editor that is open inside it first.");
    expect(nsh).toContain("Delete all of it?");
  });

  it("runs the helper from the program's installer resources, and the helper refuses anything else", () => {
    expect(nsh).toContain("$INSTDIR\\resources\\installer\\build\\remove-source-root-data.ps1");
    expect(ps1).toMatch(/\.git/);
    expect(ps1).toMatch(/scripts\\build-windows\.cmd/);
    expect(ps1).toMatch(/\$full\.Length -le 3 -or -not \$isSource\) \{ exit 2 \}/);
  });

  it("removes exactly the data folders of the ownership contract, and never a program folder", () => {
    const all = listIn("dataFolders");
    const folders = all.filter((name) => name !== ".friday-dev");
    expect([...folders].sort()).toEqual([...contract.OWNERSHIP.data].sort());
    for (const program of contract.OWNERSHIP.program) {
      expect(all, program).not.toContain(program);
    }
    for (const never of [
      "src",
      "kernel",
      "electron",
      "scripts",
      "docs",
      "node_modules",
      ".git",
      "release",
      "installer",
    ]) {
      expect(all, never).not.toContain(never);
    }
  });

  /** What stays with the code when he keeps it, each with its reason. */
  const STAYS: [RegExp, string][] = [
    [/^\.env\*$/, "his own file beside the code"],
    [/^(?:App|TestApp|profiles)\/$/, "the program and FRIDAY Test have rules of their own"],
    [
      /^\.(?:git|output|ruff_cache|tanstack|venv)\/$/,
      "Git history and what building the code made",
    ],
    [/^(?:dist|dist-desktop|node_modules|release|releases)\/$|^release-notes\.md$/, "build output"],
    [/^installer\/(?:installers|manifests)\/$/, "the Setup he built"],
    [/^resources\/[a-z-]+\.json$/, "facts of the build"],
    [/^system\//, "which files of the code are FRIDAY's, for the next update of it"],
    [/^core\/[a-z_]+\/$/, "empty folders of an older FRIDAY between the tests"],
  ];

  it("names every other place of his in the table, so keeping the code keeps no data, key or item", () => {
    const folders = [...listIn("otherFolders"), ...listIn("emptyFolders")].map(
      (name) => `${name.replace(/\\/g, "/")}/`,
    );
    const data = listIn("dataFolders").map((name) => `${name}/`);
    const files = [
      ...listIn("configState").map((name) => `config/${name}`),
      ...listIn("rootFiles"),
      "testing/memory-bench/owner*",
    ];
    const his = contract.PATHS.filter((one) => !["source", "shipped"].includes(one.kind));
    // A folder with files of hers in it is never taken whole: its other places stand one by one.
    const mixed = (at: string) =>
      contract.PATHS.some((one) => one.path.startsWith(at) && contract.isHers(one.path));
    const under = (at: string) => [...folders, ...data].some((top) => at.startsWith(top));
    const forgotten = his
      .map((one) => one.path)
      .filter((at) => !under(at) && !files.includes(at) && !(at.endsWith("/") && mixed(at)))
      .filter((at) => !STAYS.some(([known]) => known.test(at)));
    expect(forgotten).toEqual([]);
    // And nothing of hers, nor a name the table does not know, is on a list.
    const known = new Set(his.map((one) => one.path));
    expect([...folders, ...files].filter((at) => !known.has(at))).toEqual([]);
    expect(folders.filter((at) => mixed(at))).toEqual([]);
  });

  it("takes a folder an older FRIDAY only made while nothing is in it, never his files in one", () => {
    const { emptyNames } = require_("../../electron/app-uninstall.cjs") as {
      emptyNames: () => { always: string[]; data: string[] };
    };
    expect(listIn("emptyFolders").sort()).toEqual([...emptyNames().always].sort());
    expect(ps1).toMatch(
      /foreach \(\$name in \$emptyFolders\) \{\r?\n {2}if \(@\(Get-LeftIn .*\$false\)\.Count -eq 0\)/,
    );
  });

  it("leaves the tracked .gitkeep files so the checkout keeps the layout it commits", () => {
    expect(ps1).toContain("'.gitkeep'");
    expect(ps1).toMatch(/\$item\.Name -like \$pattern/);
    expect(ps1).toMatch(/foreach \(\$pattern in \$weightPatterns\)/);
  });

  it("is plain ASCII with CRLF line ends, like the other installer helpers", () => {
    expect(/[^\x00-\x7F]/.test(ps1)).toBe(false);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

describe("the installed runtime reuses the FRIDAY folder's Python environment", () => {
  const repair = read("installer/build/repair-runtime.ps1");

  it("repairs, reuses and builds <root>\\runtime\\.venv, so an update finds it and does not download it again", () => {
    expect(repair).toContain("(Split-Path -Leaf $InstallDir) -ieq 'App'");
    expect(repair).toContain("Join-Path (Split-Path -Parent $InstallDir) 'runtime'");
    const reuse = repair.indexOf("$rootVenv");
    expect(reuse).toBeGreaterThan(-1);
    // The choice is made before the health check and before anything is built.
    expect(reuse).toBeLessThan(repair.indexOf("function Test-Runtime"));
    expect(reuse).toBeLessThan(repair.indexOf("& $basePython -m venv $venvDir"));
    // It no longer depends on setup having made the environment first: the program folder is replaced by every update.
    const choice = repair.slice(
      repair.indexOf("if ((Split-Path -Leaf $InstallDir)"),
      repair.indexOf("function Finish("),
    );
    expect(choice).not.toContain("Test-Path");
    expect(choice).toContain("$venvDir = $rootVenv");
  });

  it("keeps the program folder's environment as the fallback and stays plain ASCII with CRLF", () => {
    expect(repair).toContain("$runtimeDir = Join-Path $InstallDir 'runtime'");
    expect(/[^\x00-\x7F]/.test(repair)).toBe(false);
    expect(repair.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
});

describe("the installer and uninstaller never treat a whole drive as the FRIDAY folder", () => {
  it("Setup refuses a drive root on the folder page and for /D=, and keeps one spelling of the folder", () => {
    const leave = nsh.slice(
      nsh.indexOf("Function FridayRootPageLeave"),
      nsh.indexOf("FunctionEnd", nsh.indexOf("Function FridayRootPageLeave")),
    );
    expect(leave).toContain("${If} $1 < 4");
    expect(leave).toContain("not a whole drive");
    // A trailing backslash is dropped (only above a drive root), before the checks that follow.
    expect(leave.indexOf('StrCpy $FridayRoot "$FridayRoot" -1')).toBeGreaterThan(-1);
    expect(leave.indexOf('StrCpy $FridayRoot "$FridayRoot" -1')).toBeLessThan(
      leave.indexOf("!insertmacro FridayRejectProtected"),
    );
    const init = nsh.slice(
      nsh.indexOf("!macro customInit"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customInit")),
    );
    expect(init).toContain("${If} $1 < 4");
    expect(init.indexOf("${If} $1 < 4")).toBeLessThan(
      init.indexOf('StrCpy $INSTDIR "$FridayRoot\\${FRIDAY_APP_DIR}"'),
    );
  });

  it("the uninstaller empties the root of a drive-root pointer before anything is stopped or deleted", () => {
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    const guard = body.indexOf('StrLen $0 "$FridayUnRoot"');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("close-friday.ps1"));
    expect(guard).toBeLessThan(body.indexOf(WHOLE_FOLDER));
    expect(body.slice(guard, guard + 400)).toContain('StrCpy $FridayUnRoot ""');
  });
});

describe("the uninstaller's root guard names what it protects", () => {
  const nsh = read("installer/build/installer.nsh").replace(/\r\n/g, "\n");
  const fn = nsh.slice(
    nsh.indexOf("Function un.FridayRefuseUnsafeRoot"),
    nsh.indexOf("FunctionEnd", nsh.indexOf("Function un.FridayRefuseUnsafeRoot")),
  );

  it("tests the normalised pointer against a drive, the profile, Windows, both Program Files and the program's parent", () => {
    expect(fn.indexOf("Call un.FridayNormalizePath")).toBeLessThan(fn.indexOf("StrLen $R2"));
    for (const folder of ["$PROFILE", "$WINDIR", "$PROGRAMFILES", "$PROGRAMFILES64"])
      expect(fn, folder).toContain(`$R0 == "${folder}"`);
    for (const length of [1, 2, 3]) expect(fn).toContain(`$R2 == ${length}`);
    // The program folder's parent is asked of Windows the same way, so a junction there reads as what it is.
    expect(fn).toContain('StrCpy $FridayUnPath "$INSTDIR\\.."');
    // The pointer, the program folder's parent, and the registered pointer once more (ownership needs all three to agree).
    expect([...fn.matchAll(/Call un\.FridayNormalizePath/g)]).toHaveLength(3);
    expect(fn).toContain('StrCpy $FridayUnRoot ""');
  });

  it("keeps the older raw drive test in front of it, for a pointer Windows could not normalise", () => {
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    expect(body.indexOf('StrLen $0 "$FridayUnRoot"')).toBeGreaterThan(-1);
    expect(body.indexOf('StrLen $0 "$FridayUnRoot"')).toBeLessThan(
      body.indexOf("Call un.FridayRefuseUnsafeRoot"),
    );
  });
});

describe("the installed-runtime helpers", () => {
  const python = read("installer/build/install-python.ps1");
  const repair = read("installer/build/repair-runtime.ps1");

  it("runs a downloaded Python installer only when the Python Software Foundation signed it", () => {
    expect(python).toContain("Get-AuthenticodeSignature -LiteralPath $file");
    expect(python).toContain("Python Software Foundation");
    const check = python.indexOf("if (-not (Test-PythonInstallerSignature $file))");
    expect(check).toBeGreaterThan(-1);
    // The check sits between the download and the silent run, and a refused file is deleted.
    expect(check).toBeLessThan(python.indexOf("Start-Process -FilePath $file"));
    expect(check).toBeGreaterThan(python.indexOf("$downloaded = $true"));
    expect(python.slice(check, check + 400)).toContain("Remove-Item -LiteralPath $file");
  });

  it("rebuilds the environment only when its check fails twice", () => {
    expect(repair).toContain("function Test-RuntimeTwice");
    expect(repair).toMatch(/if \(Test-RuntimeTwice\) \{\r?\n {2}Install-VoiceCore/);
  });
});

/** PowerShell 7 where this machine has it (PATH, FRIDAY_PWSH, or a FRIDAY_PWSH_PREFIX/<version>/pwsh install). */
function findPwsh(): string | null {
  const own = process.env["FRIDAY_PWSH"];
  if (own && existsSync(own)) return own;
  if (hasCommand("pwsh")) return "pwsh";
  const prefix = process.env["FRIDAY_PWSH_PREFIX"];
  if (prefix && existsSync(prefix)) {
    for (const version of readdirSync(prefix)) {
      const exe = path.join(prefix, version, "pwsh");
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}
const pwsh = findPwsh();

describe("the source-checkout helper, run for real in PowerShell 7", () => {
  /** A FRIDAY checkout with data in it: the build script, FRIDAY's memory and the owner's code. */
  const checkout = (dir: string): void => {
    for (const [file, text] of [
      ["scripts/build-windows.cmd", "@echo off"],
      ["memory/notes.db", "memory"],
      ["src/app.ts", "export {}"],
    ] as const) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
  };
  const helper = (target: string): number | null =>
    spawnSync(
      pwsh!,
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        path.join(root, "installer/build/remove-source-root-data.ps1"),
        "-Root",
        target,
      ],
      {
        encoding: "utf8",
        timeout: 60_000,
      },
    ).status;

  it.runIf(pwsh !== null)(
    "takes his items, keys with their copies, models and records, and leaves the code and what the build made",
    () => {
      const base = mkdtempSync(path.join(tmpdir(), "friday \u092e\u0947\u0930\u093e & (1) "));
      try {
        checkout(base);
        const put = (file: string) => {
          mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
          writeFileSync(path.join(base, file), "x");
        };
        const gone = [
          "config/provider-keys.json",
          "config/provider-keys.json.bak",
          "config/mcp-servers.json",
          "config/connector-imports/mine.json",
          "skills/custom/mine/SKILL.md",
          "plugins/data/core__radio/state.json",
          "workflows/history/run.json",
          "models/hindi-ear/config.json",
          "Restored/letter.txt",
          "profiles/test/database/friday.sqlite3",
          "registry.json.bak",
          "config/github.json.812.3.tmp",
          "FRIDAY-FOLDERS.txt",
          "testing/memory-bench/owner-bench.json",
        ];
        const kept = [
          "config/friday-version.json",
          "config/my-notes.txt",
          "skills/core/gst/SKILL.md",
          "testing/memory-bench/questions.json",
          "installer/installers/1.3.5.7/FRIDAY-Setup.exe",
          "system/update-archive.json",
          "node_modules/a/index.js",
          "package.json",
          // An older FRIDAY made this folder and left it empty: what is in it is his.
          "backend/server.js",
        ];
        for (const file of [...gone, ...kept]) put(file);
        mkdirSync(path.join(base, "ai", "old"), { recursive: true });
        expect(helper(base)).toBe(0);
        expect(gone.filter((file) => existsSync(path.join(base, file)))).toEqual([]);
        expect(kept.filter((file) => !existsSync(path.join(base, file)))).toEqual([]);
        expect(existsSync(path.join(base, "ai"))).toBe(false);
        // FRIDAY Test is installed here too: its data is not this uninstall's.
        put("TestApp/FRIDAY.exe");
        put("profiles/test/database/friday.sqlite3");
        expect(helper(base)).toBe(0);
        expect(existsSync(path.join(base, "profiles/test/database/friday.sqlite3"))).toBe(true);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it.runIf(pwsh !== null && process.platform !== "win32")(
    "never cleans through a FRIDAY folder that is itself a junction or a symbolic link, and still cleans a real one",
    () => {
      const base = mkdtempSync(path.join(tmpdir(), "friday-source-root-"));
      try {
        const real = path.join(base, "real");
        checkout(real);
        const link = path.join(base, "link");
        symlinkSync(real, link, "dir");
        // The link names the owner's checkout: refused, and nothing behind it is touched.
        expect(helper(link)).toBe(2);
        expect(readFileSync(path.join(real, "memory", "notes.db"), "utf8")).toBe("memory");
        // The real folder is cleaned as before: FRIDAY's data goes, the code stays.
        expect(helper(real)).toBe(0);
        expect(existsSync(path.join(real, "memory"))).toBe(false);
        expect(readFileSync(path.join(real, "src", "app.ts"), "utf8")).toBe("export {}");
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
});
