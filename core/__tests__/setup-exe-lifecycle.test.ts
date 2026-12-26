/**
 * The Setup EXE's install, reinstall and update, read from the installer script and driven where a test can:
 * the registry pointer to the FRIDAY folder moves only when files are really installed (a cancelled Setup must not
 * move an installed FRIDAY onto an empty folder), the Python environment is built in the FRIDAY folder where an
 * update finds it again, a OneDrive folder is questioned once, and an update's installer is checksummed without
 * holding the window.
 */
import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const safety = require_("../../electron/update-safety.cjs") as {
  sha256Async: (file: string) => Promise<string>;
  verifyArtifact: (o: Record<string, unknown>) => Record<string, unknown>;
  verifyArtifactAsync: (o: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

describe("the installer script", () => {
  const nsh = read("installer/build/installer.nsh");
  const leave = nsh.slice(
    nsh.indexOf("Function FridayRootPageLeave"),
    nsh.indexOf("!macro customInstall"),
  );
  const install = nsh.slice(nsh.indexOf("!macro customInstall"), nsh.indexOf("runtime_done:"));

  it("writes the FRIDAY folder pointer when files are installed, not when the folder page is left", () => {
    expect(leave).not.toContain("WriteRegStr");
    expect(leave).toContain('StrCpy $INSTDIR "$FridayRoot\\${FRIDAY_APP_DIR}"');
    expect(install).toContain('WriteRegStr HKCU "Software\\FRIDAY" "WorkspacePath" "$FridayRoot"');
  });

  it("asks once before using a OneDrive folder, with No as the default", () => {
    expect(nsh).toContain("!macro FridayWarnSynced Prefix Label");
    expect(nsh).toContain('!insertmacro FridayWarnSynced "$PROFILE\\OneDrive" "OneDrive"');
    const macro = nsh.slice(
      nsh.indexOf("!macro FridayWarnSynced"),
      nsh.indexOf("Function FridayRootPageLeave"),
    );
    expect(macro).toContain("MB_DEFBUTTON2");
    expect(macro).toContain("IDYES +2");
    expect(macro).toContain("Abort");
    // It runs in the interactive page only, after the protected folders are refused.
    expect(leave.indexOf("FridayRejectProtected")).toBeLessThan(leave.indexOf("FridayWarnSynced"));
  });
});

describe("the Python environment an update finds again", () => {
  it("is built in <root>\\runtime\\.venv, which an update and a normal uninstall do not remove", () => {
    const repair = read("installer/build/repair-runtime.ps1");
    expect(repair).toContain("$venvDir = $rootVenv");
    // The program folder's runtime\\ is removed with the program at every update and uninstall.
    expect(read("installer/build/installer.nsh")).toContain('RMDir /r "$INSTDIR\\runtime"');
    const contract = read("docs/FRIDAY_STORAGE_CONTRACT.md");
    expect(contract).toContain("runtime\\.venv");
  });
});

describe("what Setup and the uninstaller leave for Setup & Doctor and for the next install", () => {
  const nsh = read("installer/build/installer.nsh").replace(/\r\n/g, "\n");
  const install = nsh.slice(nsh.indexOf("!macro customInstall"), nsh.indexOf("runtime_done:"));

  it("an installation drops the move note only for FRIDAY itself, and only when the folder it names holds no data", () => {
    const guard = install.indexOf('${If} "${PRODUCT_NAME}" != "FRIDAY Test"');
    const read_ = install.indexOf('ReadRegStr $0 HKCU "Software\\FRIDAY" "DataMoveFrom"');
    const drop = install.indexOf('DeleteRegValue HKCU "Software\\FRIDAY" "DataMoveNote"');
    expect(guard).toBeGreaterThan(-1);
    expect(read_).toBeGreaterThan(guard);
    expect(drop).toBeGreaterThan(read_);
    expect(install.slice(read_, drop)).toContain('${FileExists} "$0\\*.*"');
    // The FRIDAY Test installation leaves the FRIDAY key's note alone: nothing before the guard deletes it.
    expect(install.slice(0, guard)).not.toContain('"DataMoveNote"');
  });

  it("keeps the program folder's runtime removal and never names the FRIDAY folder's runtime in an uninstall", () => {
    const body = nsh.slice(
      nsh.indexOf("!macro customUnInstall"),
      nsh.indexOf("!macroend", nsh.indexOf("!macro customUnInstall")),
    );
    expect(body).toContain('RMDir /r "$INSTDIR\\runtime"');
    expect(body).not.toMatch(/RMDir \/r "\$FridayUnRoot\\runtime/);
  });
});

describe("an update's installer is checksummed in chunks", () => {
  const made: string[] = [];
  afterEach(() => {
    while (made.length) fs.rmSync(made.pop()!, { recursive: true, force: true });
  });
  const installer = (bytes = 1_200_000) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-"));
    made.push(dir);
    const file = path.join(dir, "FRIDAY-Setup-1.1.5.8.exe");
    fs.writeFileSync(file, crypto.randomBytes(bytes));
    return { file, sha: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
  };

  it("gives the same digest as the synchronous check and accepts the published checksum", async () => {
    const { file, sha } = installer();
    expect(await safety.sha256Async(file)).toBe(sha);
    const out = await safety.verifyArtifactAsync({
      file,
      expected: sha,
      version: "1.1.5.8",
      currentVersion: "1.1.5.7",
    });
    expect(out).toMatchObject({ ok: true, sha256: sha, verified: true });
    expect(
      safety.verifyArtifact({ file, expected: sha, version: "1.1.5.8", currentVersion: "1.1.5.7" }),
    ).toMatchObject({
      ok: true,
      sha256: sha,
    });
  });

  it("refuses a wrong checksum, a file that is too small, a missing file and a version that is not newer", async () => {
    const { file, sha } = installer();
    expect(await safety.verifyArtifactAsync({ file, expected: "0".repeat(64) })).toMatchObject({
      ok: false,
    });
    expect(
      await safety.verifyArtifactAsync({
        file,
        expected: sha,
        version: "1.1.5.7",
        currentVersion: "1.1.5.7",
      }),
    ).toMatchObject({ ok: false });
    expect(await safety.verifyArtifactAsync({ file: `${file}.gone` })).toMatchObject({ ok: false });
    const small = installer(2048);
    expect(
      await safety.verifyArtifactAsync({ file: small.file, expected: small.sha }),
    ).toMatchObject({
      ok: false,
    });
  });

  it("the update handler uses it", () => {
    expect(read("electron/main.cjs")).toContain("await updateSafety.verifyArtifactAsync({");
  });
});

describe("uninstall with all data erased removes the FRIDAY folder itself", () => {
  const nsh = read("installer/build/installer.nsh");
  const script = read("installer/build/close-friday.ps1");

  it("stops everything that runs from the folder or stands in it before the folder is deleted", () => {
    const erase = nsh.slice(
      nsh.indexOf("Stopping everything that uses"),
      nsh.indexOf("Every other trace FRIDAY"),
    );
    expect(erase).toContain('-ReleaseRoot "$FridayUnRoot"');
    expect(erase.indexOf("close-friday.ps1")).toBeLessThan(
      erase.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"'),
    );
    // A source checkout is the owner's code: nothing in it is stopped or removed as a whole.
    const source = nsh.slice(
      nsh.indexOf("The FRIDAY folder is a source checkout"),
      nsh.indexOf("Stopping everything that uses"),
    );
    expect(source).not.toContain("-ReleaseRoot");
    expect(nsh).toContain("FRIDAY and every program running from that folder are stopped first");
  });

  it("the stop script reads each program's own current directory, in 64-bit PowerShell, and spares the owner's shells", () => {
    expect(script).toContain("[string]$ReleaseRoot = ''");
    expect(script).toContain("sysnative\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(script).toContain("Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess");
    expect(script).toContain("NtQueryInformationProcess");
    expect(script).toContain("0x20");
    expect(script).toContain("0x38");
    for (const shell of [
      "cmd",
      "powershell",
      "pwsh",
      "explorer",
      "windowsterminal",
      "code",
      "git",
      "nvim",
      "cursor",
      "lazygit",
      "totalcmd",
    ]) {
      expect(script).toContain(`'${shell}'`);
    }
    // A failure to compile the reader leaves the old behaviour, never an aborted Setup.
    expect(script).toContain("$cwdReader = $false");
    expect(script).toContain("Test-CwdHolder");
  });

  it("FRIDAY and the engines it starts no longer stand in the program folder", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('process.chdir(require("node:os").tmpdir());');
    expect(main.indexOf("if (app.isPackaged) {\n  try {\n    process.chdir")).toBeGreaterThan(-1);
    const models = read("electron/models.cjs");
    // every engine start (Ollama hidden, the others detached) goes through the one service starter with that folder
    const spawnAt = models.indexOf('require("./hidden-process.cjs").spawnService(cmd, args, {');
    expect(spawnAt).toBeGreaterThan(-1);
    expect(models.slice(spawnAt, spawnAt + 200)).toContain('cwd: require("node:os").tmpdir()');
    expect(models).not.toMatch(/spawn\(cmd, args, \{\s*detached: true/);
    // and the starter hands `cwd` on to the child, in both its hidden and its detached form
    const hidden = require_(path.join(root, "electron/hidden-process.cjs"));
    for (const form of ["hidden", "detached"]) {
      const plan = hidden.servicePlan("C:\\Tools\\ollama.exe", ["serve"], {
        platform: "win32",
        comspec: "cmd.exe",
        cwd: "C:\\Temp",
        form,
      });
      expect(plan?.options.cwd, form).toBe("C:\\Temp");
    }
  });

  it("Setup and the update installer stop the same holders of the program folder", () => {
    const check = nsh.slice(
      nsh.indexOf("!macro customCheckAppRunning"),
      nsh.indexOf("!macro customInit"),
    );
    expect(check).toContain("close-friday.ps1");
    expect(check).toContain('-InstallDir "$INSTDIR"');
    // Setup runs the helper it ships (the installed copy is the previous build's); the uninstaller runs its own copy.
    const macro = check.slice(0, check.indexOf("!macroend"));
    const [unBranch, setupBranch] = macro
      .slice(macro.indexOf("friday_close_again:"), macro.indexOf("friday_inline_close:"))
      .split("!else");
    expect(unBranch).toContain("!ifdef __UNINSTALL__");
    expect(unBranch).toContain('-File "$INSTDIR\\resources\\installer\\build\\close-friday.ps1"');
    expect(setupBranch).toContain('-File "$PLUGINSDIR\\close-friday.ps1"');
    expect(setupBranch).not.toContain("$INSTDIR\\resources\\installer");
    const extract = macro.indexOf(
      'File "/oname=$PLUGINSDIR\\close-friday.ps1" "${BUILD_RESOURCES_DIR}\\close-friday.ps1"',
    );
    expect(extract).toBeGreaterThan(-1);
    expect(extract).toBeLessThan(macro.indexOf("friday_close_again:"));
    expect(macro.lastIndexOf("!ifdef __UNINSTALL__", extract)).toBeGreaterThan(-1);
    expect(read("electron-builder.yml")).toMatch(/^\s*buildResources: installer\/build\s*$/m);
    expect(fs.existsSync(path.join(root, "installer/build/close-friday.ps1"))).toBe(true);
  });
});

describe("closing FRIDAY before Setup or the uninstaller changes anything", () => {
  const nsh = read("installer/build/installer.nsh");
  const at = nsh.indexOf("!macro customCheckAppRunning");
  const check = nsh.slice(at, nsh.indexOf("!macroend", at));
  const builtin = nsh.slice(
    nsh.indexOf("!macro FridayBuiltinCloseBody"),
    nsh.indexOf("!macroend", nsh.indexOf("!macro FridayBuiltinCloseBody")),
  );
  const lines = check.split(/\r?\n/).map((l) => l.trim());

  it("only the helper's 'still running' code (3) means FRIDAY could not be closed; any other code falls back", () => {
    const closer = read("installer/build/close-friday.ps1");
    expect(closer.trimEnd().endsWith("exit 3")).toBe(true);
    // Each closer's output is captured (the "Still running:" lines), not only sent to the details log.
    expect(check).not.toContain("nsExec::ExecToLog");
    expect(check.match(/nsExec::ExecToStack/g)?.length).toBe(3);
    // Each call is fenced by a marker, so the stack stays balanced whether or not nsExec pushed any output.
    expect(check.match(/Push "@friday-close@"\r?\n\s*nsExec::ExecToStack/g)?.length).toBe(3);
    expect(
      check.match(/nsExec::ExecToStack[^\n]*\r?\n\s*!insertmacro FridayCloseResult/g)?.length,
    ).toBe(3);
    const result = nsh.slice(nsh.indexOf("!macro FridayCloseResult"), at);
    expect(result).toMatch(
      /Pop \$0\s+Pop \$1\s+\$\{If\} \$1 == "@friday-close@"\s+StrCpy \$1 ""\s+\$\{Else\}\s+Exch \$1\s+Pop \$1/,
    );
    // After each PowerShell closer: 0 and 3 are answers, everything else (an execution policy, a blocked script, "error")
    // goes on to the next closer.
    const helper = lines.indexOf('StrCmp $0 "0" friday_close_done');
    expect(helper).toBeGreaterThan(-1);
    expect(lines[helper + 1]).toBe('StrCmp $0 "3" friday_close_done');
    expect(lines.indexOf("friday_inline_close:")).toBeGreaterThan(helper + 1);
    const inline = lines.indexOf('StrCmp $0 "0" friday_close_done', helper + 2);
    expect(inline).toBeGreaterThan(lines.indexOf("friday_inline_close:"));
    expect(lines[inline + 1]).toBe('StrCmp $0 "3" friday_close_done');
    expect(lines.indexOf("friday_builtin_close:")).toBeGreaterThan(inline + 1);
    // The inline closer names what is left and answers 3 too, and no program folder is spelled into its command.
    const command = lines.find((l) => l.includes("-Command")) ?? "";
    expect(command).toContain("Still running: ");
    expect(command.endsWith("exit 3\"'")).toBe(true);
    expect(command).not.toContain("exit 1");
    expect(command).not.toContain("$INSTDIR");
    // With no FRIDAY.exe in the program folder the built-in closer still looks for anything running from it.
    expect(lines).toContain('IfFileExists "$INSTDIR\\FRIDAY.exe" 0 friday_builtin_close');
    expect(check).toMatch(
      /!ifdef __UNINSTALL__\s+Call un\.FridayBuiltinClose\s+!else\s+Call FridayBuiltinClose\s+!endif/,
    );
  });

  it("the built-in closer ends only what runs from the program folder, never this process, an uninstaller or a tree", () => {
    expect(nsh).toMatch(
      /Function FridayBuiltinClose\r?\n\s+!insertmacro FridayBuiltinCloseBody\r?\nFunctionEnd/,
    );
    expect(nsh).toMatch(
      /Function un\.FridayBuiltinClose\r?\n\s+!insertmacro FridayBuiltinCloseBody\r?\nFunctionEnd/,
    );
    // Each in its own pass: the un. one after the uninstaller guard, the Setup one inside Setup's block.
    expect(nsh.indexOf("Function un.FridayBuiltinClose")).toBeGreaterThan(
      nsh.indexOf("!ifdef BUILD_UNINSTALLER"),
    );
    const setupFn = nsh.indexOf("Function FridayBuiltinClose");
    expect(setupFn).toBeGreaterThan(nsh.indexOf("!ifndef BUILD_UNINSTALLER"));
    expect(setupFn).toBeLessThan(nsh.indexOf("!ifdef BUILD_UNINSTALLER"));
    expect(builtin).toContain("CreateToolhelp32Snapshot(i 2, i 0)");
    expect(builtin).toContain("QueryFullProcessImageNameW");
    expect(builtin).toContain('StrLen $R8 "$INSTDIR\\"');
    expect(builtin).toContain('${AndIf} $R5 == "$INSTDIR\\"');
    expect(builtin).toContain("GetCurrentProcessId");
    expect(builtin).toContain('${If} $R2 != "$R6"');
    expect(builtin).toContain('${If} $R4 != "Uninstall "');
    expect(builtin).toContain("TerminateProcess");
    expect(builtin).not.toMatch(/taskkill|\/T\b|powershell/i);
    // Ten seconds at most, then the names of what is left, with code 3.
    expect(builtin).toContain("${If} $R7 < 40");
    expect(builtin).toContain("Sleep 250");
    expect(builtin).toContain('StrCpy $R5 "Still running: $R5 (process $R2)"');
    expect(builtin).toContain('StrCpy $0 "3"');
    // Every register it uses is saved and restored, in reverse order.
    const pushes = [...builtin.matchAll(/^\s*Push (\$R\d)\s*$/gm)].map((m) => m[1]);
    const pops = [...builtin.matchAll(/^\s*Pop (\$R\d)\s*$/gm)].map((m) => m[1]);
    expect(pushes).toEqual(["$R0", "$R1", "$R2", "$R3", "$R4", "$R5", "$R6", "$R7", "$R8", "$R9"]);
    expect(pops).toEqual([...pushes].reverse());
  });

  it("a failure names what is still running and offers Retry; the uninstaller sends the owner to the uninstaller, not Setup", () => {
    const boxes = lines.filter((l) => l.startsWith("MessageBox"));
    expect(boxes).toHaveLength(2);
    const [un, setup] = boxes as [string, string];
    for (const box of boxes) {
      expect(box).toContain("MB_RETRYCANCEL|MB_ICONSTOP");
      expect(box).toContain("$\\r$\\n$1$\\r$\\n");
      expect(box).toContain(
        "Close FRIDAY (and the portable FRIDAY, if it is open), then click Retry.",
      );
      expect(box.endsWith("/SD IDCANCEL IDRETRY friday_close_again")).toBe(true);
    }
    expect(un).toContain("so nothing was removed");
    expect(un).toContain("run the uninstaller again later");
    expect(un).not.toContain("Setup");
    expect(setup).toContain("so nothing was changed");
    expect(setup).toContain("run Setup again later");
    expect(setup).not.toContain("uninstaller");
    // The uninstaller's wording is chosen in its own code (NSIS marks it __UNINSTALL__); Retry closes again from the start.
    expect(check.lastIndexOf("!ifdef __UNINSTALL__", check.indexOf(un))).toBeGreaterThan(
      check.lastIndexOf("!else", check.indexOf(un)),
    );
    expect(check.indexOf("friday_close_again:")).toBeLessThan(check.indexOf("nsExec::ExecToStack"));
    // Cancel and a silent run keep the exit code the app's updater reads.
    const cancel = check.indexOf("SetErrorLevel 2");
    expect(cancel).toBeGreaterThan(check.indexOf(setup));
    expect(check.indexOf("Quit", cancel)).toBeGreaterThan(cancel);
  });

  // electron-builder runs makensis with -WX, so a label nothing jumps to (warning 6012) fails the whole build. The macro
  // is compiled twice, into Setup's install section and into the uninstaller's un.checkAppRunning (NSIS marks that code
  // __UNINSTALL__), so each label must be named by a jump in each pass.
  it("every label of the closing steps is jumped to in Setup's pass and in the uninstaller's pass", () => {
    const pass = (body: string, uninstall: boolean) => {
      const kept: string[] = [];
      const frames: { mine: boolean; on: boolean }[] = [];
      for (const raw of body.split(/\r?\n/)) {
        const line = raw.trim();
        const opens = /^!if(n?def|macrodef|macrondef)?\b/.exec(line);
        if (opens) {
          const mine = line === "!ifdef __UNINSTALL__";
          frames.push({ mine, on: mine ? uninstall : true });
          continue;
        }
        if (line === "!else" && frames.length > 0) {
          const top = frames[frames.length - 1]!;
          if (top.mine) top.on = !top.on;
          continue;
        }
        if (line === "!endif") {
          frames.pop();
          continue;
        }
        if (frames.every((frame) => frame.on)) kept.push(line);
      }
      return kept;
    };
    const bodies = [check, builtin];
    for (const uninstall of [false, true]) {
      for (const body of bodies) {
        const kept = pass(body, uninstall);
        const labels = kept.filter((l) => /^\w+:$/.test(l)).map((l) => l.slice(0, -1));
        expect(labels.length).toBeGreaterThan(0);
        for (const label of labels) {
          const jumps = kept.filter(
            (l) => l !== `${label}:` && !l.startsWith(";") && new RegExp(`\\b${label}\\b`).test(l),
          );
          expect(
            jumps.length,
            `${label} in the ${uninstall ? "uninstaller" : "Setup"} pass`,
          ).toBeGreaterThan(0);
        }
      }
    }
  });
});
