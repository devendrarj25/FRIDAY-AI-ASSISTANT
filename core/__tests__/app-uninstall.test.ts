/**
 * The in-app uninstall entry (electron/app-uninstall.cjs): it starts the real uninstaller after FRIDAY exits, asks once in
 * a native dialog, passes the path in the environment (never the command line), and says what each mode removes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const uninstall = require("../../electron/app-uninstall.cjs") as {
  describe: (deps: Record<string, unknown>) => any;
  confirmation: (info: Record<string, unknown>, mode: string) => any;
  failureMessage: (info: Record<string, unknown>, mode: string) => string;
  launchPlan: (
    info: Record<string, unknown>,
    mode: string,
    opts?: Record<string, unknown>,
  ) => any | null;
  run: (mode: string, deps: Record<string, unknown>) => Promise<any>;
};

const ROOT = "D:\\Work & Play\\FRIDAY";
const EXE = `${ROOT}\\App\\FRIDAY.exe`;
const UNINSTALLER = `${ROOT}\\App\\Uninstall FRIDAY.exe`;

const deps = (over: Record<string, unknown> = {}) => ({
  platform: "win32",
  packaged: true,
  portable: false,
  execPath: EXE,
  exists: (file: string) => file === UNINSTALLER,
  readRegistry: (_key: string, name: string) =>
    name === "WorkspacePath" || name === "OwnedRoot" ? ROOT : null,
  ...over,
});

describe("what the in-app entry can do on this install", () => {
  it("finds the installed uninstaller next to FRIDAY.exe and knows a folder FRIDAY made", () => {
    const info = uninstall.describe(deps());
    expect(info).toMatchObject({
      supported: true,
      product: "FRIDAY",
      uninstaller: UNINSTALLER,
      root: ROOT,
      owned: true,
      eraseAvailable: true,
    });
  });

  it("an adopted folder (no OwnedRoot mark, or another folder) is not owned", () => {
    expect(
      uninstall.describe(
        deps({ readRegistry: (_k: string, n: string) => (n === "WorkspacePath" ? ROOT : null) }),
      ).owned,
    ).toBe(false);
    expect(
      uninstall.describe(
        deps({
          readRegistry: (_k: string, n: string) => (n === "WorkspacePath" ? ROOT : "D:\\Other"),
        }),
      ).owned,
    ).toBe(false);
    // The same folder spelled differently still matches.
    expect(
      uninstall.describe(
        deps({
          readRegistry: (_k: string, n: string) =>
            n === "OwnedRoot" ? `${ROOT.toLowerCase()}\\` : ROOT,
        }),
      ).owned,
    ).toBe(true);
  });

  it("is unavailable, with a plain reason, for a portable run, a source checkout, another OS and a missing uninstaller", () => {
    const portable = uninstall.describe(
      deps({ portable: true, portableData: "E:\\FRIDAY-Portable-Data" }),
    );
    expect(portable).toMatchObject({
      supported: false,
      portable: true,
      dataFolder: "E:\\FRIDAY-Portable-Data",
    });
    expect(portable.reason).toContain("no uninstaller");
    expect(uninstall.describe(deps({ packaged: false })).supported).toBe(false);
    expect(uninstall.describe(deps({ platform: "linux" })).supported).toBe(false);
    expect(uninstall.describe(deps({ exists: () => false })).reason).toContain("Apps");
    expect(uninstall.describe(deps({ execPath: "D:\\Tools\\FRIDAY.exe" })).supported).toBe(false);
  });

  it("FRIDAY Test uses its own uninstaller and never erases", () => {
    const testExe = `${ROOT}\\TestApp\\FRIDAY.exe`;
    const info = uninstall.describe(
      deps({
        execPath: testExe,
        exists: (f: string) => f === `${ROOT}\\TestApp\\Uninstall FRIDAY Test.exe`,
      }),
    );
    expect(info).toMatchObject({
      supported: true,
      product: "FRIDAY Test",
      eraseAvailable: false,
      owned: false,
    });
    expect(uninstall.launchPlan(info, "erase", { platform: "win32" })).toBeNull();
  });
});

describe("the confirmation names exactly what the uninstaller will remove", () => {
  it("erase on an owned folder names the whole folder; on an adopted one only the data folders", () => {
    const owned = uninstall.confirmation(uninstall.describe(deps()), "erase");
    expect(owned.detail).toContain(
      `FRIDAY's folder ${ROOT} goes, with everything of FRIDAY's in it`,
    );
    expect(owned.detail).toContain("scheduled task and start-up entry of FRIDAY is stopped first");
    expect(owned.detail).toContain("such as Python or Ollama, stay");
    expect(owned.detail).toContain("cannot be undone");
    const adopted = uninstall.confirmation(
      uninstall.describe(deps({ readRegistry: () => null })),
      "erase",
    );
    expect(adopted.detail).not.toContain("goes, with everything");
    expect(adopted.detail).toContain("your other files stay");
    expect(owned.buttons).toEqual(["Erase all data and uninstall", "Cancel"]);
  });

  it("keep says the data, installations and downloads stay and a reinstall continues from them", () => {
    const keep = uninstall.confirmation(uninstall.describe(deps()), "keep");
    expect(keep.detail).toContain(
      "chats, memory, settings, keys, projects, models, downloads and installations",
    );
    expect(keep.detail).toContain("FRIDAY installed into this folder again finds them");
    expect(keep.detail).toContain("her caches and her start-up entries are removed");
  });
});

describe("the launch", () => {
  const info = uninstall.describe(deps());

  it("waits for FRIDAY to exit and runs the uninstaller silently, with the path in the environment only", () => {
    const keep = uninstall.launchPlan(info, "keep", {
      pid: 4242,
      systemRoot: "C:\\Windows",
      platform: "win32",
    })!;
    expect(keep.command).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(keep.args.join(" ")).toContain("Wait-Process -Id");
    expect(keep.args.join(" ")).not.toContain(ROOT);
    expect(keep.options.env).toMatchObject({
      FRIDAY_UNINSTALL_EXE: UNINSTALLER,
      FRIDAY_UNINSTALL_ARGS: "/S",
      FRIDAY_UNINSTALL_PID: "4242",
    });
    expect(keep.options).toMatchObject({ detached: true, windowsHide: true });
    const erase = uninstall.launchPlan(info, "erase", { pid: 1, platform: "win32" })!;
    expect(erase.options.env.FRIDAY_UNINSTALL_ARGS).toBe("/S /DELETEDATA");
  });

  it("refuses an unknown mode and a plan for something that is not installed", () => {
    expect(uninstall.launchPlan(info, "everything", { platform: "win32" })).toBeNull();
    expect(
      uninstall.launchPlan({ ...info, supported: false }, "keep", { platform: "win32" }),
    ).toBeNull();
  });
});

describe("a stop of the silent uninstaller is reported, not hidden", () => {
  const info = uninstall.describe(deps());
  const plan = uninstall.launchPlan(info, "keep", { pid: 7, platform: "win32" })!;
  const script = plan.args[plan.args.length - 1] as string;

  it("runs a %TEMP% copy with _?=<program folder> and waits for its real exit code", () => {
    // A plain NSIS uninstaller re-launches itself from %TEMP% and exits 0 at once; the copy with _?= runs in place.
    expect(script).toContain("Copy-Item -LiteralPath $env:FRIDAY_UNINSTALL_EXE -Destination $copy");
    expect(script).toContain("Join-Path $env:TEMP ('FRIDAY-uninstall-'");
    expect(script).toContain(
      "Start-Process -FilePath $copy -ArgumentList ($env:FRIDAY_UNINSTALL_ARGS + ' _?=' + $env:FRIDAY_UNINSTALL_APPDIR) -PassThru",
    );
    expect(script).toContain("$p.WaitForExit(); $code = $p.ExitCode");
    // `_?=` is the last argument (NSIS takes the rest of the line as the folder).
    expect(script).toMatch(/' _\?=' \+ \$env:FRIDAY_UNINSTALL_APPDIR\)/);
    // The copy is removed afterwards, and the helper waits for FRIDAY's tree before any of it.
    expect(script).toContain("Remove-Item -LiteralPath $copy");
    // The helper waits for the uninstaller now, so its process directory is %TEMP%, never the folder being removed.
    expect(script).toContain("[Environment]::CurrentDirectory = $env:TEMP;");
    expect(script.indexOf("[Environment]::CurrentDirectory")).toBeLessThan(
      script.indexOf("Start-Process"),
    );
    expect(script.indexOf("Get-CimInstance")).toBeLessThan(script.indexOf("Copy-Item"));
    // When no copy can be made, the original still starts, as before.
    expect(script).toContain(
      "if (-not $copy) { Start-Process -FilePath $env:FRIDAY_UNINSTALL_EXE -ArgumentList $env:FRIDAY_UNINSTALL_ARGS; exit 0 }",
    );
  });

  it("on a non-zero exit writes one line to <root>\\logs\\setup.log and shows a plain message", () => {
    expect(script).toContain("if ($code -ne 0) {");
    expect(script).toContain("Join-Path $env:FRIDAY_UNINSTALL_ROOT 'logs'");
    expect(script).toContain("Test-Path -LiteralPath $logs -PathType Container");
    expect(script).toContain("Add-Content -LiteralPath (Join-Path $logs 'setup.log')");
    expect(script).toContain(
      "[System.Windows.Forms.MessageBox]::Show($env:FRIDAY_UNINSTALL_FAILMSG, $env:FRIDAY_UNINSTALL_TITLE, 'OK', 'Warning')",
    );
    expect(plan.options.env).toMatchObject({
      FRIDAY_UNINSTALL_ROOT: ROOT,
      FRIDAY_UNINSTALL_TITLE: "FRIDAY Uninstall",
      FRIDAY_UNINSTALL_FAILMSG: uninstall.failureMessage(info, "keep"),
    });
    expect(plan.options.env.FRIDAY_UNINSTALL_LOGLINE).toContain("keep data");
  });

  it("keeps every path and switch out of the command line and the script 7-bit and free of PowerShell 7 syntax", () => {
    expect(plan.args.join(" ")).not.toContain(ROOT);
    expect(plan.args.join(" ")).not.toContain("/DELETEDATA");
    expect(/^[\x20-\x7e]*$/.test(script)).toBe(true);
    expect(script).not.toContain("??");
    expect(script).not.toMatch(/\)\s*\?\s*\S+\s*:/);
    expect(script).not.toContain("&&");
    expect(script).not.toContain("||");
  });

  it("the message says the uninstall stopped and where to see why, per mode, without claiming data was kept", () => {
    const keep = uninstall.failureMessage(info, "keep");
    expect(keep).toContain("The FRIDAY uninstall stopped before it finished");
    expect(keep).toContain("Windows Settings, Apps");
    expect(keep).toContain(info.appDir);
    const erase = uninstall.failureMessage(info, "erase");
    expect(erase).toContain("uninstall and erase stopped");
    const eraseEnv = uninstall.launchPlan(info, "erase", { pid: 7, platform: "win32" })!.options
      .env;
    expect(eraseEnv.FRIDAY_UNINSTALL_FAILMSG).toBe(erase);
    expect(eraseEnv.FRIDAY_UNINSTALL_LOGLINE).toContain("erase all data");
  });
});

describe("running it", () => {
  it("asks first; a No starts nothing and does not close FRIDAY", async () => {
    const spawn = vi.fn();
    const shutdown = vi.fn();
    const result = await uninstall.run("erase", {
      ...deps(),
      confirm: async () => false,
      spawn,
      shutdown,
    });
    expect(result).toMatchObject({ ok: false, declined: true });
    expect(spawn).not.toHaveBeenCalled();
    expect(shutdown).not.toHaveBeenCalled();
  });

  it("a Yes starts the hidden helper, then closes FRIDAY", async () => {
    const child = { unref: vi.fn() };
    const spawn = vi.fn(() => child);
    const shutdown = vi.fn();
    const confirm = vi.fn(async () => true);
    const result = await uninstall.run("keep", { ...deps(), pid: 7, confirm, spawn, shutdown });
    expect(result).toMatchObject({ ok: true, launched: true, mode: "keep", root: ROOT });
    expect(confirm).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    expect(child.unref).toHaveBeenCalled();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it("a helper that cannot start is an error and FRIDAY stays open", async () => {
    const shutdown = vi.fn();
    const result = await uninstall.run("keep", {
      ...deps(),
      confirm: async () => true,
      spawn: () => {
        throw new Error("EACCES");
      },
      shutdown,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("EACCES");
    expect(shutdown).not.toHaveBeenCalled();
  });

  it("portable, an unknown mode and a missing uninstaller never reach the dialog", async () => {
    const confirm = vi.fn(async () => true);
    expect((await uninstall.run("keep", { ...deps({ portable: true }), confirm })).ok).toBe(false);
    expect((await uninstall.run("wipe", { ...deps(), confirm })).ok).toBe(false);
    expect((await uninstall.run("keep", { ...deps({ exists: () => false }), confirm })).ok).toBe(
      false,
    );
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("the wiring", () => {
  const root = path.resolve(__dirname, "../..");
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

  it("is one handler pair in main, exposed by preload and the typed bridge, and mounted in Settings -> Updates", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('ipcMain.handle("app:uninstall-info"');
    expect(main).toContain('ipcMain.handle("app:uninstall"');
    expect(main).toContain('require("./app-uninstall.cjs")');
    expect(read("electron/preload.cjs")).toContain('ipcRenderer.invoke("app:uninstall", { mode })');
    expect(read("electron/ipc-budget-table.cjs")).toContain('"app:uninstall": "long-job"');
    expect(read("src/lib/friday/desktop.ts")).toContain("export async function uninstallApp");
    expect(read("src/components/friday/settings/updates/HistoryTab.tsx")).toContain(
      "<RepairAndRemove />",
    );
  });

  it("the page has loading, unavailable, error-with-Retry states and no path in its text", () => {
    const ui = read("src/components/friday/settings/RepairAndRemove.tsx");
    expect(ui).toContain("Checking how FRIDAY is installed...");
    expect(ui).toContain("Retry");
    expect(ui).toContain("Uninstall, keep my data");
    expect(ui).toContain("Uninstall and erase all data");
    expect(ui).not.toContain("Uninstall FRIDAY.exe");
  });
});
