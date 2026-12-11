import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const api = require("../../electron/windows-permissions.cjs");
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

type Answers = Record<string, { code?: number; out?: string }>;
/** A fake `reg`/PowerShell: the answer is looked up by the joined command line; anything else fails like a missing key. */
const fake = (answers: Answers) => async (file: string, args: string[]) => {
  const line = `${file} ${args.join(" ")}`;
  const hit = Object.entries(answers).find(([k]) => line.includes(k));
  return hit ? { code: hit[1].code ?? 0, out: hit[1].out ?? "" } : { code: 1, out: "" };
};
const val = (name: string, type: string, data: string) => `    ${name}    ${type}    ${data}\r\n`;

describe("parsers", () => {
  it("reads a registry value, a dword, a binary first byte and a subkey count", () => {
    const out = val("Value", "REG_SZ", "Deny");
    expect(api.parseRegValue(out, "Value")).toEqual({ type: "REG_SZ", data: "Deny" });
    expect(api.parseRegValue(out, "Other")).toBeNull();
    expect(api.dword({ type: "REG_DWORD", data: "0x1" })).toBe(1);
    expect(api.dword({ type: "REG_SZ", data: "1" })).toBeNull();
    expect(api.firstByte({ type: "REG_BINARY", data: "030000000000" })).toBe(3);
    expect(
      api.countSubkeys(
        "HKEY_LOCAL_MACHINE\\A\r\nHKEY_LOCAL_MACHINE\\A\\x\r\nHKEY_LOCAL_MACHINE\\A\\y\r\n",
      ),
    ).toBe(2);
    expect(api.countSubkeys("")).toBe(0);
  });
});

describe("the report", () => {
  const rowOf = async (answers: Answers, id: string, extra = {}) =>
    (await api.collect({ platform: "win32", run: fake(answers), ...extra })).find(
      (r: { id: string }) => r.id === id,
    );

  it("is empty off Windows and has one row per probe on Windows", async () => {
    expect(await api.collect({ platform: "linux", run: fake({}) })).toEqual([]);
    const rows = await api.collect({ platform: "win32", run: fake({}) });
    expect(rows.map((r: { id: string }) => r.id)).toEqual(
      api.PROBES.map((p: { id: string }) => p.id),
    );
  });

  it("an unreadable value is unknown, never off", async () => {
    const rows = await api.collect({ platform: "win32", run: fake({}) });
    for (const id of [
      "win-mic-privacy",
      "win-camera-privacy",
      "win-notifications",
      "win-startup-approved",
      "win-proxy",
    ]) {
      expect(rows.find((r: { id: string }) => r.id === id).state).toBe("unknown");
    }
  });

  it("microphone and camera: Deny for the user or for desktop apps is off, Allow is on", async () => {
    const mic = "ConsentStore\\microphone";
    expect(
      (
        await rowOf(
          { [`${mic} /v Value`]: { out: val("Value", "REG_SZ", "Deny") } },
          "win-mic-privacy",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          {
            [`${mic} /v`]: { out: val("Value", "REG_SZ", "Allow") },
            [`${mic}\\NonPackaged /v`]: { out: val("Value", "REG_SZ", "Deny") },
          },
          "win-mic-privacy",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          { "ConsentStore\\webcam": { out: val("Value", "REG_SZ", "Allow") } },
          "win-camera-privacy",
        )
      ).state,
    ).toBe("on");
  });

  it("notifications, startup approval, long paths, speech voices and OneDrive", async () => {
    expect(
      (
        await rowOf(
          { ToastEnabled: { out: val("ToastEnabled", "REG_DWORD", "0x0") } },
          "win-notifications",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          { StartupApproved: { out: val("FRIDAY", "REG_BINARY", "030000000000000000000000") } },
          "win-startup-approved",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          { StartupApproved: { out: val("FRIDAY", "REG_BINARY", "020000000000000000000000") } },
          "win-startup-approved",
        )
      ).state,
    ).toBe("on");
    expect(
      (
        await rowOf(
          { LongPathsEnabled: { out: val("LongPathsEnabled", "REG_DWORD", "0x0") } },
          "win-long-paths",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          {
            "Speech\\Voices\\Tokens": { out: "HKEY_LOCAL_MACHINE\\S\r\n" },
            Speech_OneCore: { out: "HKEY_LOCAL_MACHINE\\S\r\n" },
          },
          "win-speech-voices",
        )
      ).state,
    ).toBe("off");
    expect(
      (
        await rowOf(
          {
            Speech_OneCore: { out: "HKEY_LOCAL_MACHINE\\S\r\nHKEY_LOCAL_MACHINE\\S\\a\r\n" },
            "Speech\\Voices": { code: 1 },
          },
          "win-speech-voices",
        )
      ).state,
    ).toBe("on");
    expect(
      (await rowOf({}, "win-onedrive-redirect", { root: "C:\\Users\\a\\OneDrive\\FRIDAY" })).state,
    ).toBe("off");
    expect((await rowOf({}, "win-onedrive-redirect", { root: "C:\\FRIDAY" })).state).toBe("on");
  });

  it("the downloaded mark and Defender come from PowerShell reads", async () => {
    const exe = "C:\\FRIDAY\\FRIDAY.exe";
    expect(
      (
        await rowOf(
          { "Zone.Identifier": { out: "[ZoneTransfer]\r\nZoneId=3\r\n" } },
          "win-smartscreen-mark",
          { exe },
        )
      ).state,
    ).toBe("off");
    expect(
      (await rowOf({ "Zone.Identifier": { out: "" } }, "win-smartscreen-mark", { exe })).state,
    ).toBe("on");
    expect((await rowOf({}, "win-smartscreen-mark")).state).toBe("unknown");
    expect(
      (await rowOf({ RealTimeProtectionEnabled: { out: "True\r\n" } }, "win-defender-realtime"))
        .found,
    ).toMatch(/first start/);
  });

  it("a probe that throws is unknown, and unknown or on never becomes a failing Doctor row", async () => {
    const rows = await api.collect({
      platform: "win32",
      run: async () => {
        throw new Error("boom");
      },
    });
    expect(rows.every((r: { state: string }) => r.state === "unknown")).toBe(true);
    const doctor = api.doctorRows(rows);
    expect(
      doctor.every(
        (r: { ok: boolean; info: boolean; required: boolean }) => r.ok && r.info && !r.required,
      ),
    ).toBe(true);
    expect(api.appRows(rows)).toEqual([]);
    const off = api.appRows([
      { id: "x", feature: "F", state: "off", found: "It is off", fix: "Turn it on" },
    ]);
    expect(off[0]).toMatchObject({ status: "Warning", fixable: false });
  });

  it("runs only a few probes together, so a small PC never starts fifteen processes at once", async () => {
    let running = 0;
    let most = 0;
    const rows = await api.collect({
      platform: "win32",
      run: async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return { code: 1, out: "" };
      },
    });
    expect(most).toBeLessThanOrEqual(api.MAX_AT_ONCE);
    expect(most).toBeGreaterThan(1);
    // Every probe still answers, in the table's own order.
    expect(rows.map((row: { id: string }) => row.id)).toEqual(
      api.PROBES.map((probe: { id: string }) => probe.id),
    );
  });

  it("the cache reads once per session until refreshed", async () => {
    let calls = 0;
    const report = api.createReport({
      platform: "win32",
      run: async () => {
        calls += 1;
        return { code: 1, out: "" };
      },
    });
    await report.get();
    const first = calls;
    await report.get();
    expect(calls).toBe(first);
    await report.get({ refresh: true });
    expect(calls).toBe(first * 2);
  });
});

describe("the pages and the read-only guarantee", () => {
  it("every page is a Microsoft Learn ms-settings link; unknown ids and web links open nothing", () => {
    for (const page of Object.values(api.SETTINGS_PAGES))
      expect(page).toMatch(/^ms-settings:[a-z-]+$/);
    expect(api.settingsPage("graphics")).toBe("ms-settings:display-advancedgraphics");
    expect(api.settingsPage("microphone")).toBe("ms-settings:privacy-microphone");
    expect(api.settingsPage("graphicsettings")).toBe("");
    expect(api.settingsPage("constructor")).toBe("");
    expect(api.isSettingsPage("https://example.com")).toBe(false);
    expect(Object.values(api.SETTINGS_PAGES)).not.toContain("ms-settings:privacy-backgroundapps");
    for (const probe of api.PROBES)
      expect(!probe.settingsId || api.settingsPage(probe.settingsId)).toBeTruthy();
  });

  it("the module only reads: no sync child process, no registry write, no elevation, no firewall or Defender change", () => {
    const source = read("electron/windows-permissions.cjs");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(
      /spawnSync|execFileSync|execSync|reg add|reg delete|Set-|Add-MpPreference|netsh|runas|Unblock-File|Start-Process/,
    );
  });

  it("main wires the report and the page opener, preload exposes them, and the CLI script exists", () => {
    const main = read("electron/main.cjs");
    for (const ch of ["permissions:report", "permissions:open-page"]) {
      expect(main).toContain(`"${ch}"`);
      expect(read("electron/preload.cjs")).toContain(`"${ch}"`);
      expect(read("electron/ipc-budget-table.cjs")).toContain(`"${ch}"`);
    }
    expect(main).toContain("windows-permissions.cjs");
    expect(main).not.toMatch(/doctor-probes[^\n]*windowsState/);
    expect(read("package.json")).toContain('"doctor:permissions"');
  });

  it("the Permissions page lists the extra checks that are off, with Open and Check again", () => {
    const panel = read("src/components/friday/PermissionsPanel.tsx");
    for (const text of [
      "useWindowsChecks",
      "Other Windows checks that are off",
      "Open Windows settings",
      "Check again",
    ]) {
      expect(panel).toContain(text);
    }
    const lib = read("src/lib/friday/permissions.ts");
    expect(lib).toContain("permissionsReport");
    expect(lib).toContain("permissionsOpenPage");
  });
});
