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
      erase.indexOf('RMDir /r "$FridayUnRoot"'),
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
    for (const shell of ["cmd", "powershell", "pwsh", "explorer", "windowsterminal", "code"]) {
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
  });
});
