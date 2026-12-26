/**
 * Erase all data removes the complete FRIDAY root. Setup and the build put their own files in the folder before the first
 * install, so it is adopted (AdoptedRoot), never empty and never marked OwnedRoot, and the uninstaller used to treat it as
 * "not FRIDAY's own" and removed only <root>\App. These checks read installer.nsh, close-friday.ps1 and the in-app entry:
 * the interpreter-backed cases of the ownership proof are in uninstall-move-guard.test.ts. NSIS, Explorer and real process
 * handles do not run here: the Windows behaviour is unverified until the owner runs the uninstaller on Windows.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const uninstall = require("../../electron/app-uninstall.cjs") as {
  describe: (deps: Record<string, unknown>) => any;
  confirmation: (info: Record<string, unknown>, mode: string) => any;
  launchPlan: (info: Record<string, unknown>, mode: string, opts?: Record<string, unknown>) => any;
};

const nsh = readFileSync("installer/build/installer.nsh", "utf8").replace(/\r\n/g, "\n");
const ps1 = readFileSync("installer/build/close-friday.ps1", "utf8");
const fn = (name: string) => {
  const from = nsh.indexOf(`Function ${name}\n`);
  expect(from, name).toBeGreaterThan(-1);
  return nsh.slice(from, nsh.indexOf("FunctionEnd", from));
};
const macro = (name: string) => {
  const from = nsh.indexOf(`!macro ${name}\n`);
  expect(from, name).toBeGreaterThan(-1);
  return nsh.slice(from, nsh.indexOf("!macroend", from));
};

describe("ownership by proof", () => {
  const prove = fn("un.FridayProveRoot");

  it("needs the registry record, the pointer, the parent of App and FRIDAY's program to agree, for FRIDAY only", () => {
    expect(prove).toContain('"${PRODUCT_NAME}" != "FRIDAY Test"');
    expect(prove).toContain('${AndIf} $R0 == "$R1"');
    expect(prove).toContain('"WorkspacePath"');
    expect(prove).toContain('"AdoptedRoot"');
    expect(prove).toContain('"OwnedRoot"');
    expect(prove).toContain('${FileExists} "$INSTDIR\\FRIDAY.exe"');
    expect(prove).toContain('"$INSTDIR\\Uninstall ${PRODUCT_FILENAME}.exe"');
    // No emptiness test: setup and build output is the normal content of an adopted root.
    expect(prove).not.toContain("FridayRootIsEmpty");
  });

  it("is withdrawn for a link, and is called by the guard that also refuses drives and shell folders", () => {
    expect(prove).toContain("Call un.FridayIsLink");
    expect(prove).toContain('${If} $R3 != "000"');
    expect(prove).toContain('StrCpy $FridayUnProven "0"');
    const guard = fn("un.FridayRefuseUnsafeRoot");
    const refuse = guard.indexOf("a whole drive or a system folder");
    expect(refuse).toBeGreaterThan(-1);
    expect(guard.indexOf("Call un.FridayProveRoot")).toBeGreaterThan(refuse);
  });

  it("lifts a proven folder to owned only with the explicit confirmation and only in delete mode", () => {
    const guard = fn("un.FridayRefuseUnsafeRoot");
    const lift = guard.indexOf(
      '${If} $FridayUnProven == "1"\n      ${AndIf} $FridayUnConfirmRoot == "1"',
    );
    expect(lift).toBeGreaterThan(-1);
    const body = guard.slice(lift, guard.indexOf("${EndIf}", lift));
    expect(body).toContain('${AndIf} $FridayUnMode == "delete"');
    expect(body).toContain('StrCpy $FridayUnOwned "1"');
    // The confirmation is set in exactly two places: the page's YES and the silent /DELETEROOT. Nothing else sets it.
    const sets = nsh.match(/StrCpy \$FridayUnConfirmRoot "1"/g) ?? [];
    expect(sets).toHaveLength(2);
  });

  it("the page asks with a question that names what FRIDAY did not make, and a No removes nothing", () => {
    const leave = fn("un.FridayDataPageLeave");
    expect(leave).toContain("Call un.FridayListForeign");
    expect(leave).toContain("$FridayUnForeignNote");
    const yes = leave.indexOf("friday_confirm_delete:");
    expect(leave.slice(yes)).toContain('StrCpy $FridayUnConfirmRoot "1"');
    expect(leave).toContain("/SD IDNO IDYES friday_confirm_delete");
    const list = fn("un.FridayListForeign");
    expect(list).toContain("Call un.FridayIsOwnName");
    // What is named goes only after a yes of its own (No is the default, and what a silent answer gives).
    expect(leave).toContain("Delete them too?");
    expect(leave).toContain("/SD IDNO IDNO friday_others_stay IDCANCEL friday_others_cancel");
    // A silent run with no confirmation never asks and never deletes a folder it was not told to.
    expect(leave).toContain('StrCpy $FridayUnConfirmRoot "0"');
  });

  it("the page box for a proven folder is the whole-folder box, not the named-folders one", () => {
    const pre = fn("un.FridayDataPagePre");
    expect(pre).toContain('${AndIf} $FridayUnProven != "1"');
    expect(pre).toContain(
      "Delete all FRIDAY data too - the whole folder $FridayUnShown (cannot be undone)",
    );
  });
});

describe("the silent switch", () => {
  it("/DELETEROOT is a whole word, honoured only with /S and never for FRIDAY Test", () => {
    const detect = fn("un.FridayDetectRootSwitch");
    expect(detect).toContain('StrCmp $R1 "/DELETEROOT" friday_root_found');
    expect(detect).toContain('StrCmp $R1 "/deleteroot" friday_root_found');
    expect("/DELETEROOT".length).toBe(11);
    expect(detect).toContain('StrCmp $R1 " " friday_root_tail friday_root_next');
    const init = macro("customUnInit");
    const silent = init.indexOf("${If} ${Silent}");
    expect(silent).toBeGreaterThan(-1);
    const root = init.indexOf("Call un.FridayDetectRootSwitch");
    expect(root).toBeGreaterThan(silent);
    const set = init.indexOf('StrCpy $FridayUnConfirmRoot "1"');
    expect(set).toBeGreaterThan(root);
    expect(init.slice(root, set)).toContain('"${PRODUCT_NAME}" != "FRIDAY Test"');
  });

  it("the in-app uninstall passes it only for a proven folder, after its own confirmation", () => {
    const root = "D:\\Work\\FRIDAY";
    const read = (extra: Record<string, string>) => (_key: string, name: string) =>
      ({ WorkspacePath: root, ...extra })[name] ?? null;
    const info = (extra: Record<string, string>, exists: (f: string) => boolean = () => false) =>
      uninstall.describe({
        platform: "win32",
        packaged: true,
        execPath: `${root}\\App\\FRIDAY.exe`,
        exists: (f: string) => f === `${root}\\App\\Uninstall FRIDAY.exe` || exists(f),
        readRegistry: read(extra),
      });
    const adopted = info({ AdoptedRoot: root });
    expect(adopted).toMatchObject({ proven: true, owned: false, wholeFolder: true, source: false });
    const plan = uninstall.launchPlan(adopted, "erase", { pid: 5, platform: "win32" });
    expect(plan.options.env.FRIDAY_UNINSTALL_ARGS).toBe("/S /DELETEDATA /DELETEROOT");
    const keep = uninstall.launchPlan(adopted, "keep", { pid: 5, platform: "win32" });
    expect(keep.options.env.FRIDAY_UNINSTALL_ARGS).toBe("/S");
    // No Setup record for the folder, or another folder in the record: not proven, so only the named folders.
    for (const extra of [{}, { AdoptedRoot: "D:\\Other" }]) {
      const loose = info(extra);
      expect(loose).toMatchObject({ proven: false, wholeFolder: false });
      expect(
        uninstall.launchPlan(loose, "erase", { pid: 5, platform: "win32" }).options.env
          .FRIDAY_UNINSTALL_ARGS,
      ).toBe("/S /DELETEDATA");
      expect(uninstall.confirmation(loose, "erase").detail).not.toContain("goes, with everything");
    }
    const said = uninstall.confirmation(adopted, "erase").detail;
    expect(said).toContain(`FRIDAY's folder ${root} goes, with everything of FRIDAY's in it`);
    expect(said).toContain("named and removed at your next sign-in");
    const checkout = info(
      { AdoptedRoot: root },
      (f) => f === `${root}\\scripts\\build-windows.cmd`,
    );
    expect(checkout.source).toBe(true);
    expect(uninstall.confirmation(checkout, "erase").detail).toContain(
      "It is also the folder of FRIDAY's source code: FRIDAY asks about the code next.",
    );
  });

  it("waits for the whole program tree, not only this window's process, before the uninstaller starts", () => {
    const info = uninstall.describe({
      platform: "win32",
      packaged: true,
      execPath: "D:\\FRIDAY\\App\\FRIDAY.exe",
      exists: () => true,
      readRegistry: () => null,
    });
    const plan = uninstall.launchPlan(info, "erase", { pid: 9, platform: "win32" });
    const script = plan.args[plan.args.length - 1] as string;
    expect(script).toContain("Wait-Process -Id");
    expect(script).toContain("Get-CimInstance Win32_Process");
    expect(script.indexOf("Get-CimInstance")).toBeLessThan(script.indexOf("Start-Process"));
    expect(plan.options.env.FRIDAY_UNINSTALL_APPDIR).toBe("D:\\FRIDAY\\App");
    // The folder travels in the environment, never in the command line.
    expect(plan.args.join(" ")).not.toContain("D:\\FRIDAY");
  });
});

describe("stopping everything first, and retrying what is left", () => {
  const body = macro("customUnInstall");

  it("always passes -ReleaseRoot when the whole folder goes, and warns when the helper is missing or a holder remains", () => {
    expect(body).toContain('-InstallDir "$INSTDIR" -ReleaseRoot "$FridayUnRoot"');
    const stop = body.indexOf('-ReleaseRoot "$FridayUnRoot"');
    expect(body.slice(stop, stop + 4000)).toContain("WARNING: the helper that stops programs");
    expect(body).toContain("WARNING: a program still uses the FRIDAY folder");
  });

  it("stands outside the root before the recursive delete, and delete-on-reboot stays the fallback", () => {
    const whole = body.indexOf('RMDir /r /REBOOTOK "$FridayUnRoot"');
    expect(whole).toBeGreaterThan(-1);
    const out = body.lastIndexOf('SetOutPath "$TEMP"', whole);
    expect(out).toBeGreaterThan(body.lastIndexOf("Call un.FridayHasTestKeep", whole));
  });

  it("a whole delete with leftovers still reaches the sweeper, which forgets the pointer only after the folder is gone", () => {
    // The sweeper root is blanked for a folder that is not owned, and for a keep with leftovers, never for a whole delete.
    expect(body).toContain(
      '${If} $FridayUnKept != ""\n    ${AndIf} $FridayUnWhole != "1"\n    ${AndIf} $FridayUnGone != "1"\n      StrCpy $FridayUnRoot ""',
    );
    expect(body).not.toContain('${OrIf} $FridayUnKept != ""\n      StrCpy $FridayUnRoot ""');
    expect(body).toContain('"FRIDAY_SWEEP_FORGET"');
    const sweep = body.split("\n").find((line) => line.includes("Start-Sleep -Seconds 6")) ?? "";
    expect(sweep).toContain("$$n -lt 150");
    expect(sweep).toContain("friday-uninstall-result.txt");
    expect(sweep.indexOf("FRIDAY_SWEEP_FORGET")).toBeGreaterThan(
      sweep.indexOf("Start-Sleep -Seconds 2 }"),
    );
    expect(sweep).toContain("-not $$left");
  });

  it("keep data never reads the proof: its branch removes only the program folder", () => {
    const keep = body.slice(
      body.indexOf('DetailPrint "Keeping the FRIDAY data folder and its pointer:"'),
    );
    expect(keep.slice(0, 1500)).not.toContain("FridayUnProven");
    expect(keep.slice(0, 1500)).not.toContain("RMDir /r");
  });
});

describe("close-friday.ps1 stops everything that uses the root", () => {
  it("is 7-bit ASCII with CRLF, like its neighbours", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(ps1.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });

  it("matches workers and helpers by a command line under any released root, and a portable instance tied to the root", () => {
    expect(ps1).toContain("function Test-CommandLineUnderRoots");
    for (const name of ["'python'", "'node'", "'llama'", "'ollama'", "'whisper'"])
      expect(ps1).toContain(name);
    expect(ps1).toContain("function Test-PortableFriday");
    expect(ps1).toContain("(Test-PortableFriday $_)");
    // The helper list and the portable test apply only when the whole root is released.
    expect(ps1).toMatch(/if \(\$ReleaseRoot\) \{\s+foreach \(\$prefix in \$helperPrefixes\)/);
    expect(ps1).toMatch(
      /function Test-PortableFriday[\s\S]*?if \(-not \$ReleaseRoot\) \{ return \$false \}/,
    );
  });

  it("never stops the owner's shells and editors, and names what still runs when it exits non-zero", () => {
    for (const name of ["'cmd'", "'powershell'", "'explorer'", "'code'"])
      expect(ps1).toContain(name);
    expect(ps1).toMatch(
      /if \(\$ownerNames -contains \$base\) \{ return \$false \}[\s\S]*?\$workerNames -contains \$base/,
    );
    expect(ps1).toContain("Still running: {0} (process {1})");
    // 3 is "still running"; any other non-zero code means the helper itself could not run.
    expect(ps1.trimEnd().endsWith("exit 3")).toBe(true);
  });
});
