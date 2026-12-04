/**
 * The Install Manager side of the winget repair (the setup script has Repair-Winget): when winget is not on PATH the App
 * Installer package is registered once for this user and the source is updated, before the row gives up on winget.
 * Nothing runs: `run` and `which` are injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));

type Call = string[];
function fakes(opts: { repairWorks: boolean }) {
  const calls: Call[] = [];
  let registered = false;
  const which = async () =>
    registered ? "C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe" : null;
  const run = async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    if (cmd === "powershell") {
      registered = opts.repairWorks;
      return "";
    }
    if (args[0] === "--version") return "v1.9.25200";
    if (args[0] === "source")
      return "Name    Argument\nwinget  https://cdn.winget.microsoft.com/cache";
    return "";
  };
  return { calls, which, run };
}

describe("wingetHealth repairs a missing winget once", () => {
  it("registers App Installer, updates the source, then reports winget available", async () => {
    const f = fakes({ repairWorks: true });
    const health = await toolchain.wingetHealth({
      win: true,
      which: f.which,
      run: f.run,
      state: { tried: false },
    });
    expect(health).toMatchObject({ available: true, repaired: true });
    const ps = f.calls.find((c) => c[0] === "powershell")!.join(" ");
    expect(ps).toContain("Add-AppxPackage");
    expect(ps).toContain("-RegisterByFamilyName");
    expect(ps).toContain("Microsoft.DesktopAppInstaller_8wekyb3d8bbwe");
    const update = f.calls.findIndex(
      (c) => c.join(" ") === "winget source update --disable-interactivity",
    );
    expect(update).toBeGreaterThan(f.calls.findIndex((c) => c[0] === "powershell"));
  });

  it("tries only once: a second call with winget still missing runs nothing again and says why", async () => {
    const f = fakes({ repairWorks: false });
    const state = { tried: false };
    const first = await toolchain.wingetHealth({ win: true, which: f.which, run: f.run, state });
    const again = await toolchain.wingetHealth({ win: true, which: f.which, run: f.run, state });
    expect(first.available).toBe(false);
    expect(again.available).toBe(false);
    expect(f.calls.filter((c) => c[0] === "powershell")).toHaveLength(1);
    expect(first.reason).toMatch(/App Installer/);
    expect(first.reason).toMatch(/registering/i);
  });

  it("does not touch a PC whose winget answers", async () => {
    const f = fakes({ repairWorks: true });
    const present = async () => "C:\\winget.exe";
    const health = await toolchain.wingetHealth({
      win: true,
      which: present,
      run: f.run,
      state: { tried: false },
    });
    expect(health).toMatchObject({ available: true });
    expect(health.repaired).toBeUndefined();
    expect(f.calls.some((c) => c[0] === "powershell")).toBe(false);
  });

  it("is Windows-only", async () => {
    const f = fakes({ repairWorks: true });
    const health = await toolchain.wingetHealth({
      win: false,
      which: f.which,
      run: f.run,
      state: { tried: false },
    });
    expect(health.available).toBe(false);
    expect(f.calls).toEqual([]);
  });
});
