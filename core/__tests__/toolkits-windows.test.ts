/**
 * The Windows system toolkits (Windows Settings, Processes Services & Startup, Task Scheduler, Event Logs,
 * Apps & Packages, Window Layout, Printers). Their parsers are pure functions, so they run here on captured
 * fixture text on any OS; the actions run with a fake toolkit runtime that answers like the fixed .ps1 helpers,
 * which proves the whole action path (validation, helper call, parsing, shaping) without Windows. Every helper
 * script is 7-bit ASCII with CRLF line ends, and it parses with the PowerShell parser where pwsh exists (a visible
 * skip otherwise). The protected-process list, the \FRIDAY\ confinement of Task Scheduler, the Security-log
 * refusal and the tiers (kill, services, installs and window moves exec and off) are pinned.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");

type Result = { ok?: boolean; error?: string; [key: string]: unknown };
type Rect = { x: number; y: number; width: number; height: number };
type Toolkit = {
  run: (input: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<Result>;
  actions: string[];
};
type Manifest = {
  requires?: { platform?: string[] };
  actions: Record<
    string,
    { risk: string; default: string; sensitive?: boolean; phrases?: string[] }
  >;
};

const TOOLKITS = {
  settings: "tools/system/windows-settings",
  procs: "tools/system/task-manager",
  sched: "tools/system/task-scheduler",
  events: "tools/system/event-logs",
  packages: "tools/system/packages",
  layout: "tools/applications/window-layout",
  printers: "tools/devices/printers",
} as const;

const load = (id: string) => require_(path.join(ROOT, id, "index.cjs")) as Toolkit;
const lib = <T>(id: string, file: string) => require_(path.join(ROOT, id, "lib", file)) as T;
const manifest = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8")) as Manifest;

/** A fake toolkit runtime: each runPowerShell call is answered by `answer(op params)` and recorded. */
function fakeRuntime(
  answer: (params: Record<string, unknown>, script: string) => Result,
  extra: Record<string, unknown> = {},
) {
  const calls: { script: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    runtime: {
      async runPowerShell(script: string, params: Record<string, unknown>) {
        calls.push({ script: path.basename(script), params });
        return answer(params, path.basename(script));
      },
      async which(bin: string) {
        return { present: bin === "winget", path: bin === "winget" ? "C:\\winget.exe" : null };
      },
      ...extra,
    },
  };
}
const win = (runtime: unknown, more: Record<string, unknown> = {}) => ({
  deps: { runtime, platform: "win32", electron: null, ...more },
});

/* ------------------------------------------------------------------ fixtures */

const NETSH_INTERFACES = [
  "",
  "There is 1 interface on the system:",
  "",
  "    Name                   : Wi-Fi",
  "    Description            : Intel(R) Wi-Fi 6 AX201 160MHz",
  "    GUID                   : 5b6f1a2c-0000-4000-8000-000000000001",
  "    Physical address       : aa:bb:cc:dd:ee:ff",
  "    Interface type         : Primary",
  "    State                  : connected",
  "    SSID                   : HomeNet",
  "    AP BSSID               : 11:22:33:44:55:66",
  "    Band                   : 5 GHz",
  "    Channel                : 44",
  "    Network type           : Infrastructure",
  "    Radio type             : 802.11ax",
  "    Authentication         : WPA2-Personal",
  "    Cipher                 : CCMP",
  "    Connection mode        : Auto Connect",
  "    Receive rate (Mbps)    : 1201",
  "    Transmit rate (Mbps)   : 960",
  "    Signal                 : 88%",
  "    Profile                : HomeNet",
  "",
].join("\r\n");

const NETSH_NETWORKS = [
  "Interface name : Wi-Fi",
  "There are 2 networks currently visible.",
  "",
  "SSID 1 : CafeGuest",
  "    Network type            : Infrastructure",
  "    Authentication          : Open",
  "    Encryption              : None",
  "    BSSID 1                 : 10:10:10:10:10:10",
  "         Signal             : 40%",
  "         Radio type         : 802.11n",
  "         Band               : 2.4 GHz",
  "         Channel            : 6",
  "",
  "SSID 2 : HomeNet",
  "    Network type            : Infrastructure",
  "    Authentication          : WPA2-Personal",
  "    Encryption              : CCMP",
  "    BSSID 1                 : 11:22:33:44:55:66",
  "         Signal             : 88%",
  "         Band               : 5 GHz",
  "         Channel            : 44",
  "    BSSID 2                 : 11:22:33:44:55:67",
  "         Signal             : 70%",
  "         Band               : 2.4 GHz",
  "         Channel            : 1",
  "",
].join("\r\n");

const POWERCFG_LIST = [
  "",
  "Existing Power Schemes (* Active)",
  "-----------------------------------",
  "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *",
  "Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance)",
  "Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Power saver)",
  "",
].join("\r\n");

const BATTERY_XML = `<?xml version="1.0"?><BatteryReport><Batteries><Battery><Id>DELL 1234</Id><Manufacturer>SMP</Manufacturer><SerialNumber>9999</SerialNumber><DesignCapacity>56000</DesignCapacity><FullChargeCapacity>47600</FullChargeCapacity><CycleCount>312</CycleCount></Battery></Batteries></BatteryReport>`;

const TASK_XML = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>2026-12-21T09:30:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByWeek><DaysOfWeek><Monday /><Friday /></DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek>
    </CalendarTrigger>
    <LogonTrigger><Enabled>false</Enabled></LogonTrigger>
  </Triggers>
  <Principals><Principal id="Author"><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><Enabled>true</Enabled><Hidden>false</Hidden></Settings>
  <Actions Context="Author">
    <Exec><Command>C:\\Windows\\explorer.exe</Command><Arguments>"C:\\Users\\me\\Documents\\plan.docx"</Arguments></Exec>
  </Actions>
</Task>`;

/** Get-WinEvent rows as events.ps1 prints them (ConvertTo-Json), newest not first on purpose. */
const WINEVENT_JSON = JSON.stringify({
  ok: true,
  events: [
    {
      log: "System",
      time: "2026-12-19T08:00:00.0000000+05:30",
      id: 41,
      level: 1,
      provider: "Microsoft-Windows-Kernel-Power",
      message: "The system has rebooted without cleanly shutting down first.",
    },
    {
      log: "Application",
      time: "2026-12-20T10:15:00.0000000+05:30",
      id: 1000,
      level: 2,
      provider: "Application Error",
      message: `Faulting application name: notepad.exe, version: 10.0.1\r\n${"x".repeat(3000)}`,
    },
    {
      log: "System",
      time: "2026-12-20T07:00:00.0000000+05:30",
      id: 1001,
      level: 2,
      provider: "Microsoft-Windows-WER-SystemErrorReporting",
      message:
        "The computer has rebooted from a bugcheck.  The bugcheck was: 0x0000009F (0x0000000000000003).",
    },
  ],
});

const WINGET_SEARCH = [
  "   - \r   \\ \r",
  "Name              Id                         Version   Match           Source",
  "------------------------------------------------------------------------------",
  "VLC media player  VideoLAN.VLC               3.0.21    Tag: vlc        winget",
  "微信              Tencent.WeChat             3.9.12                    winget",
  "Notepad++         Notepad++.Notepad++        8.7.1                     winget",
  "",
].join("\r\n");

const WINGET_UPGRADE_NARROW = [
  "Name      Id            Version Available Source",
  "-------------------------------------------------",
  "Git       Git.Git       2.47.0  2.47.1    winget",
  "7-Zip     7zip.7zip     24.08   24.09     winget",
  "2 upgrades available.",
].join("\n");

const WINGET_SHOW = [
  "Found VLC media player [VideoLAN.VLC]",
  "Version: 3.0.21",
  "Publisher: VideoLAN",
  "Description: A free and open source cross-platform multimedia player.",
  "Homepage: https://www.videolan.org/vlc/",
  "License: GPL-2.0",
  "Tags:",
  "  media",
  "  player",
  "Installer:",
  "  Installer Type: nullsoft",
  "  Installer Url: https://get.videolan.org/vlc/3.0.21/win64/vlc-3.0.21-win64.exe",
].join("\r\n");

/* --------------------------------------------------------- shared contracts */

describe("Windows system toolkits: manifests and helper scripts", () => {
  const expectedCounts: Record<string, number> = {
    [TOOLKITS.settings]: 16,
    [TOOLKITS.procs]: 15,
    [TOOLKITS.sched]: 8,
    [TOOLKITS.events]: 8,
    [TOOLKITS.packages]: 10,
    [TOOLKITS.layout]: 12,
    [TOOLKITS.printers]: 6,
  };

  it("declares every action the code runs, Windows only, with honest tiers and phrases", () => {
    for (const [id, count] of Object.entries(expectedCounts)) {
      const m = manifest(id);
      const code = load(id);
      expect(Object.keys(m.actions).sort(), id).toEqual([...code.actions].sort());
      expect(code.actions.length, id).toBe(count);
      expect(m.requires?.platform, id).toEqual(["win32"]);
      for (const [name, action] of Object.entries(m.actions)) {
        const want = action.sensitive
          ? "off"
          : { safe: "on", write: "ask", exec: "off" }[action.risk];
        expect(action.default, `${id}#${name}`).toBe(want);
        expect((action.phrases || []).length, `${id}#${name} phrases`).toBeGreaterThan(0);
      }
    }
  });

  it("keeps changes that act on other programs exec and off", () => {
    const exec = (id: string, names: string[]) => {
      const m = manifest(id);
      for (const name of names) {
        expect(m.actions[name]?.risk, `${id}#${name}`).toBe("exec");
        expect(m.actions[name]?.default, `${id}#${name}`).toBe("off");
      }
    };
    exec(TOOLKITS.procs, ["kill", "service_start", "service_stop", "service_restart"]);
    exec(TOOLKITS.packages, ["install", "upgrade", "uninstall"]);
    exec(TOOLKITS.layout, [
      "snap",
      "move",
      "resize",
      "minimize",
      "restore",
      "pin_on_top",
      "apply_layout",
    ]);
    exec(TOOLKITS.sched, ["run_now", "create"]);
    expect(manifest(TOOLKITS.sched).actions["create"]?.sensitive).toBe(true);
    // Window titles can hold private text: listing them asks.
    expect(manifest(TOOLKITS.layout).actions["windows"]).toMatchObject({
      risk: "write",
      default: "ask",
    });
    // Every event-log action is a read.
    for (const action of Object.values(manifest(TOOLKITS.events).actions))
      expect(action.risk).toBe("safe");
    // There is no update-everything action.
    expect(manifest(TOOLKITS.packages).actions).not.toHaveProperty("upgrade_all");
    expect(JSON.stringify(manifest(TOOLKITS.packages))).not.toMatch(/--all\b/);
  });

  const scripts = Object.values(TOOLKITS).flatMap((id) => {
    const dir = path.join(ROOT, id, "ps");
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((name) => name.endsWith(".ps1"))
          .map((name) => path.join(dir, name))
      : [];
  });

  it("ships its .ps1 helpers as 7-bit ASCII with CRLF line ends and -Json parameters only", () => {
    expect(scripts.length).toBe(8);
    for (const file of scripts) {
      const bytes = fs.readFileSync(file);
      expect(
        [...bytes].every((b) => b < 0x80),
        `${file} is 7-bit ASCII`,
      ).toBe(true);
      const text = bytes.toString("ascii");
      expect(/(^|[^\r])\n/.test(text), `${file} has CRLF line ends only`).toBe(false);
      expect(text.endsWith("\r\n"), `${file} ends with CRLF`).toBe(true);
      expect(text).toMatch(/param\(\[string\]\$Json = ''\)/);
      expect(text).not.toMatch(/Invoke-Expression|\biex\b/i);
      // Wi-Fi keys are never read.
      expect(text).not.toMatch(/key\s*=\s*clear/i);
    }
  });

  const pwsh = ["pwsh", "powershell"].find(
    (exe) =>
      !spawnSync(exe, ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore", timeout: 20000 })
        .error,
  );
  it.skipIf(!pwsh)(
    `parses every helper with the PowerShell parser${pwsh ? "" : " (skipped: no pwsh on this machine)"}`,
    () => {
      for (const file of scripts) {
        const probe = spawnSync(
          pwsh as string,
          [
            "-NoProfile",
            "-Command",
            `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$t,[ref]$e);if($e.Count){$e|%{$_.Message};exit 1}`,
          ],
          { encoding: "utf8", timeout: 60000 },
        );
        expect(probe.status, `${file}: ${probe.stdout}${probe.stderr}`).toBe(0);
      }
    },
    120000,
  );

  it("answers honestly on another OS instead of failing obscurely", async () => {
    const settings = await load(TOOLKITS.settings).run(
      { action: "volume" },
      { deps: { platform: "linux" } },
    );
    expect(settings).toMatchObject({ ok: false, unsupported: true });
    const events = await load(TOOLKITS.events).run(
      { action: "boot_history" },
      { deps: { platform: "linux" } },
    );
    expect(events).toMatchObject({ ok: false, unsupported: true });
    const explained = await load(TOOLKITS.events).run(
      { action: "explain", source: "Kernel-Power", eventId: 41 },
      { deps: { platform: "linux" } },
    );
    expect(explained).toMatchObject({ ok: true, known: true });
  });
});

/* -------------------------------------------------------- D1 Windows Settings */

describe("Windows Settings", () => {
  const p = lib<{
    SETTINGS_PAGES: Record<string, string>;
    parseWlanInterfaces: (t: string) => Record<string, unknown>[];
    parseWlanNetworks: (t: string) => Record<string, unknown>[];
    parsePowerPlans: (t: string) => { guid: string; name: string; active: boolean }[];
    findPlan: (plans: unknown[], w: string) => { name: string } | null;
    parseBatteryReport: (x: string) => Record<string, unknown> | null;
    themeMode: (f: unknown) => { apps: string | null; system: string | null };
  }>(TOOLKITS.settings, "parse-settings.cjs");

  it("parses netsh without any MAC address or key", () => {
    const [wifi] = p.parseWlanInterfaces(NETSH_INTERFACES);
    expect(wifi).toMatchObject({
      name: "Wi-Fi",
      state: "connected",
      ssid: "HomeNet",
      band: "5 GHz",
      channel: 44,
      signal: 88,
      receiveMbps: 1201,
    });
    const networks = p.parseWlanNetworks(NETSH_NETWORKS);
    expect(networks.map((n) => n["ssid"])).toEqual(["HomeNet", "CafeGuest"]);
    expect(networks[0]).toMatchObject({
      accessPoints: 2,
      signal: 88,
      bands: ["5 GHz", "2.4 GHz"],
      channels: [44, 1],
    });
    const text = JSON.stringify([wifi, networks]);
    expect(text).not.toMatch(/aa:bb|11:22:33/);
    expect(text).not.toMatch(/key content/i);
  });

  it("parses powercfg plans and finds one by name, prefix or GUID", () => {
    const plans = p.parsePowerPlans(POWERCFG_LIST);
    expect(plans).toHaveLength(3);
    expect(plans.find((x) => x.active)?.name).toBe("Balanced");
    expect(p.findPlan(plans, "high")?.name).toBe("High performance");
    expect(p.findPlan(plans, "a1841308-3541-4fab-bc81-f71556f20b4a")?.name).toBe("Power saver");
    expect(p.findPlan(plans, "zz")).toBeNull();
  });

  it("reads battery health from the report and nothing identifying", () => {
    const report = p.parseBatteryReport(BATTERY_XML);
    expect(report).toEqual({
      designCapacityMWh: 56000,
      fullChargeCapacityMWh: 47600,
      cycleCount: 312,
      healthPercent: 85,
    });
    expect(JSON.stringify(report)).not.toMatch(/9999|DELL/);
  });

  it("opens only the fixed ms-settings pages, never a free-form URI", async () => {
    for (const uri of Object.values(p.SETTINGS_PAGES)) expect(uri).toMatch(/^ms-settings:[a-z-]+$/);
    const opened: string[] = [];
    const electron = { shell: { openExternal: async (u: string) => opened.push(u) } };
    const kit = load(TOOLKITS.settings);
    const ok = await kit.run(
      { action: "open_page", page: "nightlight" },
      { deps: { platform: "win32", electron } },
    );
    expect(ok).toMatchObject({ ok: true, opened: "ms-settings:nightlight" });
    const bad = await kit.run(
      { action: "open_page", page: "ms-settings:../../calc" },
      { deps: { platform: "win32", electron } },
    );
    expect(bad.ok).toBe(false);
    expect(opened).toEqual(["ms-settings:nightlight"]);
  });

  it("returns the previous theme for undo, and power plans through the helper", async () => {
    const fake = fakeRuntime((params) => {
      if (params["op"] === "theme_set")
        return {
          ok: true,
          previous: { appsLight: 1, systemLight: 1 },
          now: { appsLight: 0, systemLight: 0 },
        };
      if (params["op"] === "power_list") return { ok: true, text: POWERCFG_LIST };
      if (params["op"] === "power_set") return { ok: true, guid: params["guid"] as string };
      return { ok: false, error: "unexpected" };
    });
    const kit = load(TOOLKITS.settings);
    const theme = await kit.run({ action: "set_theme", mode: "dark" }, win(fake.runtime));
    expect(theme).toMatchObject({
      ok: true,
      mode: "dark",
      previous: { apps: "light", system: "light" },
      now: { apps: "dark", system: "dark" },
    });
    expect(fake.calls[0]?.params).toMatchObject({
      op: "theme_set",
      light: 0,
      apps: true,
      system: true,
    });
    const set = await kit.run({ action: "set_power_plan", plan: "power saver" }, win(fake.runtime));
    expect(set).toMatchObject({
      ok: true,
      plan: { name: "Power saver" },
      previous: { name: "Balanced" },
    });
    expect(fake.calls.at(-1)?.params).toEqual({
      op: "power_set",
      guid: "a1841308-3541-4fab-bc81-f71556f20b4a",
    });
    expect(p.themeMode({ appsLight: 0, systemLight: 1 })).toEqual({
      apps: "dark",
      system: "light",
    });
  });

  it("holds the PC awake as a job and releases it", async () => {
    const started: string[] = [];
    const stopped: number[] = [];
    let n = 0;
    const powerSave = {
      start: (type: string) => {
        started.push(type);
        n += 1;
        return n;
      },
      stop: (id: number) => stopped.push(id),
      isStarted: (id: number) => !stopped.includes(id),
    };
    const jobs = new Map<string, () => void>();
    const services = {
      powerSave,
      jobs: {
        start: (job: { stop: () => void }) => {
          const id = `job-${jobs.size + 1}`;
          jobs.set(id, job.stop);
          return id;
        },
        stop: (id: string) => {
          jobs.get(id)?.();
          return jobs.delete(id);
        },
      },
    };
    const kit = load(TOOLKITS.settings);
    const held = await kit.run(
      { action: "keep_awake", minutes: 30, screen: true },
      { deps: { platform: "linux" }, services },
    );
    expect(held).toMatchObject({ ok: true, minutes: 30, screenOn: true });
    expect(started).toEqual(["prevent-display-sleep"]);
    const released = await kit.run(
      { action: "allow_sleep" },
      { deps: { platform: "linux" }, services },
    );
    expect(released).toMatchObject({ ok: true, released: 1 });
    expect(stopped).toEqual([1]);
    const tooLong = await kit.run({ action: "keep_awake", minutes: 9999 }, { services });
    expect(tooLong.ok).toBe(false);
  });
});

/* ------------------------------------------------ D2 Processes, Services & Startup */

describe("Processes, Services & Startup", () => {
  const p = lib<{
    PROTECTED_PROCESSES: readonly string[];
    PROTECTED_SERVICES: readonly string[];
    protectedReason: (
      proc: { pid: number; name: string },
      o?: { own?: Set<number>; allowShell?: boolean },
    ) => string | null;
    ownTree: (list: { pid: number; ppid: number; name: string }[], self: number) => Set<number>;
    computeTop: (
      s: unknown,
      by: string,
      limit: number,
    ) => { pid: number; cpuPercent: number; memoryMB: number }[];
    redactCommandLine: (t: string) => string;
    startupEnabled: (hex: string | null) => boolean;
    approvedBytes: (enable: boolean, now?: number) => string;
    buildTree: (
      list: unknown[],
      root: number | null,
      depth: number,
    ) => { pid: number; children: unknown[] }[];
  }>(TOOLKITS.procs, "parse-procs.cjs");

  it("keeps the protected-process list", () => {
    for (const name of ["csrss", "wininit", "winlogon", "lsass", "services", "smss", "svchost"])
      expect(p.PROTECTED_PROCESSES, name).toContain(name);
    expect(p.protectedReason({ pid: 0, name: "" })).toMatch(/core Windows/);
    expect(p.protectedReason({ pid: 4, name: "System" })).toMatch(/core Windows/);
    expect(p.protectedReason({ pid: 700, name: "LSASS.EXE" })).toMatch(/core Windows/);
    expect(p.protectedReason({ pid: 900, name: "explorer.exe" })).toMatch(/desktop shell/);
    expect(p.protectedReason({ pid: 900, name: "explorer.exe" }, { allowShell: true })).toBeNull();
    expect(p.protectedReason({ pid: 1234, name: "notepad.exe" }, { own: new Set([1234]) })).toMatch(
      /FRIDAY/,
    );
    expect(p.protectedReason({ pid: 4321, name: "notepad.exe" })).toBeNull();
    for (const name of ["windefend", "eventlog", "rpcss", "mpssvc"])
      expect(p.PROTECTED_SERVICES).toContain(name);
  });

  const LIST = [
    { pid: 4, ppid: 0, name: "System" },
    { pid: 900, ppid: 880, name: "explorer.exe" },
    { pid: 5000, ppid: 900, name: "FRIDAY.exe" },
    { pid: 5001, ppid: 5000, name: "FRIDAY.exe" },
    { pid: 5002, ppid: 5001, name: "python.exe" },
    { pid: 6000, ppid: 900, name: "notepad.exe" },
    { pid: 6001, ppid: 900, name: "lsass.exe" },
  ];

  it("refuses to end FRIDAY's own tree and core processes, whatever the switch says", async () => {
    expect([...p.ownTree(LIST, 5001)].sort()).toEqual([5000, 5001, 5002]);
    const fake = fakeRuntime((params) =>
      params["op"] === "list"
        ? { ok: true, processes: LIST }
        : params["op"] === "stop"
          ? {
              ok: true,
              results: (params["pids"] as number[]).map((pid) => ({ pid, stopped: true })),
            }
          : { ok: false, error: "unexpected" },
    );
    const kit = load(TOOLKITS.procs);
    const ctx = win(fake.runtime, { selfPid: 5001 });
    expect(await kit.run({ action: "kill", pid: 5002 }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(await kit.run({ action: "kill", name: "FRIDAY" }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(await kit.run({ action: "kill", pid: 6001 }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(
      await kit.run({ action: "kill", name: "csrss.exe" }, { deps: { platform: "linux" } }),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      await kit.run({ action: "kill", pid: 4 }, { deps: { platform: "linux" } }),
    ).toMatchObject({ ok: false, refused: true });
    expect(fake.calls.some((c) => c.params["op"] === "stop")).toBe(false);
    const ended = await kit.run({ action: "kill", name: "notepad", force: true }, ctx);
    expect(ended).toMatchObject({ ok: true, results: [{ pid: 6000, stopped: true }] });
    expect(fake.calls.at(-1)?.params).toEqual({ op: "stop", pids: [6000], force: true });
  });

  it("refuses to stop a protected service before any administrator prompt", async () => {
    let elevated = 0;
    const kit = load(TOOLKITS.procs);
    const ctx = {
      deps: { platform: "win32", elevated: async () => ((elevated += 1), { ok: true }) },
    };
    expect(await kit.run({ action: "service_stop", name: "WinDefend" }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(await kit.run({ action: "service_restart", name: "EventLog" }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(await kit.run({ action: "service_start", name: "bad name; calc" }, ctx)).toMatchObject({
      ok: false,
    });
    expect(elevated).toBe(0);
  });

  it("computes CPU from two samples, builds the tree and hides secrets in command lines", () => {
    const top = p.computeTop(
      {
        first: [
          { pid: 10, cpu: 1 },
          { pid: 11, cpu: 5 },
        ],
        second: [
          { pid: 10, name: "busy", cpu: 3, ws: 104857600 },
          { pid: 11, name: "idle", cpu: 5, ws: 209715200 },
          { pid: 0, name: "Idle", cpu: 99, ws: 0 },
        ],
        elapsedMs: 1000,
        cores: 4,
      },
      "cpu",
      5,
    );
    expect(top).toEqual([
      { pid: 10, name: "busy", cpuPercent: 50, memoryMB: 100 },
      { pid: 11, name: "idle", cpuPercent: 0, memoryMB: 200 },
    ]);
    const tree = p.buildTree(LIST, 900, 5);
    expect(tree[0]?.pid).toBe(900);
    expect(tree[0]?.children).toHaveLength(3);
    const red = p.redactCommandLine(
      'app.exe --token=abc123 --password "p w" https://user:secret@host/x api_key: zzz',
    );
    expect(red).not.toMatch(/abc123|p w|secret@|zzz/);
    expect(red).toMatch(/--token=\*\*\*/);
  });

  it("writes StartupApproved bytes the way Task Manager does (02 on, 03 off)", () => {
    expect(p.approvedBytes(true)).toBe("02" + "00".repeat(11));
    const off = p.approvedBytes(false, Date.UTC(2026, 11, 20));
    expect(off.slice(0, 8)).toBe("03000000");
    expect(off).toHaveLength(24);
    expect(p.startupEnabled(null)).toBe(true);
    expect(p.startupEnabled("020000000000000000000000")).toBe(true);
    expect(p.startupEnabled("060000000000000000000000")).toBe(true);
    expect(p.startupEnabled(off)).toBe(false);
  });

  it("switches a per-user startup entry and returns the previous value; for-all-users ones need admin", async () => {
    const fake = fakeRuntime((params) => {
      if (params["op"] === "startup")
        return {
          ok: true,
          entries: [
            {
              name: "Spotify",
              command: "C:\\Spotify.exe /minimized",
              location: "user-run",
              approved: "020000000000000000000000",
            },
            { name: "Vendor", command: "C:\\v.exe", location: "machine-run", approved: null },
          ],
        };
      if (params["op"] === "startup_set")
        return { ok: true, previous: "020000000000000000000000", now: params["bytes"] as string };
      return { ok: false, error: "unexpected" };
    });
    const kit = load(TOOLKITS.procs);
    const off = await kit.run({ action: "startup_disable", name: "spotify" }, win(fake.runtime));
    expect(off).toMatchObject({ ok: true, name: "Spotify", enabled: false, wasEnabled: true });
    expect(fake.calls.at(-1)?.params).toMatchObject({
      op: "startup_set",
      hive: "HKCU",
      sub: "Run",
      name: "Spotify",
    });
    expect(String(fake.calls.at(-1)?.params["bytes"]).slice(0, 2)).toBe("03");
    expect(
      await kit.run({ action: "startup_disable", name: "Vendor" }, win(fake.runtime)),
    ).toMatchObject({ ok: false, needsAdmin: true });
  });
});

/* -------------------------------------------------------- D3 Task Scheduler */

describe("Task Scheduler", () => {
  const s = lib<{
    FRIDAY_FOLDER: string;
    fridayTask: (n: unknown) => Result & { name?: string; full?: string };
    readTask: (n: unknown, f?: unknown) => Result & { name?: string; folder?: string };
    checkCreate: (
      i: Record<string, unknown>,
      o?: { exists?: (p: string) => boolean; isWindows?: boolean },
    ) => Result;
    parseTaskXml: (x: string) => Record<string, unknown>;
    resultWords: (c: unknown) => { hex: string; meaning: string } | null;
  }>(TOOLKITS.sched, "parse-sched.cjs");

  it("confines every change to the \\FRIDAY\\ folder", () => {
    expect(s.FRIDAY_FOLDER).toBe("\\FRIDAY\\");
    expect(s.fridayTask("Morning brief")).toMatchObject({
      ok: true,
      name: "Morning brief",
      full: "\\FRIDAY\\Morning brief",
    });
    expect(s.fridayTask("\\FRIDAY\\Morning brief")).toMatchObject({
      ok: true,
      name: "Morning brief",
    });
    for (const outside of [
      "\\Microsoft\\Windows\\Defrag\\ScheduledDefrag",
      "\\FRIDAY\\..\\Microsoft\\x",
      "..\\x",
      "a/b",
      "\\OtherApp\\Updater",
    ])
      expect(s.fridayTask(outside), outside).toMatchObject({ ok: false });
    expect(s.fridayTask("\\Microsoft\\Windows\\Defrag\\ScheduledDefrag")).toMatchObject({
      refused: true,
    });
    // Reads may look anywhere; a bare name is read from \FRIDAY\.
    expect(s.readTask("\\Microsoft\\Windows\\Defrag\\ScheduledDefrag")).toMatchObject({
      ok: true,
      folder: "\\Microsoft\\Windows\\Defrag\\",
      name: "ScheduledDefrag",
    });
    expect(s.readTask("Backup")).toMatchObject({ ok: true, folder: "\\FRIDAY\\" });
  });

  it("refuses an action outside \\FRIDAY\\ before any helper runs", async () => {
    const fake = fakeRuntime(() => ({ ok: true }));
    const kit = load(TOOLKITS.sched);
    for (const action of ["enable", "disable", "run_now", "delete"]) {
      const out = await kit.run(
        { action, name: "\\Microsoft\\Windows\\Defrag\\ScheduledDefrag" },
        win(fake.runtime),
      );
      expect(out, action).toMatchObject({ ok: false, refused: true });
    }
    expect(fake.calls).toHaveLength(0);
    await kit.run({ action: "disable", name: "Backup" }, win(fake.runtime));
    expect(fake.calls[0]?.params).toEqual({ op: "disable", name: "Backup" });
    const script = fs.readFileSync(path.join(ROOT, TOOLKITS.sched, "ps", "sched.ps1"), "ascii");
    // Changes use the fixed folder in the script itself.
    expect(script).toMatch(/\$Folder = '\\FRIDAY\\'/);
    for (const verb of ["Enable-ScheduledTask", "Disable-ScheduledTask", "Start-ScheduledTask"])
      expect(script).toMatch(new RegExp(`\\$t = Own \\$p\\.name; ${verb}`));
    expect(script).toMatch(/Unregister-ScheduledTask -TaskName \$t\.TaskName -TaskPath \$Folder/);
    expect(script).toMatch(
      /Register-ScheduledTask -TaskName \(\[string\]\$p\.name\) -TaskPath \$Folder/,
    );
  });

  it("creates only open-a-document or run-a-FRIDAY-workflow tasks, never a free-form command", () => {
    const exists = (p: string) => p === "C:\\Users\\me\\plan.docx";
    expect(
      s.checkCreate(
        {
          name: "Plan",
          trigger: "daily",
          at: "09:30",
          kind: "open_file",
          target: "C:\\Users\\me\\plan.docx",
        },
        { exists },
      ),
    ).toMatchObject({ ok: true, full: "\\FRIDAY\\Plan" });
    expect(
      s.checkCreate({
        name: "Flow",
        trigger: "weekly",
        at: "08:00",
        day: "friday",
        kind: "run_friday_workflow",
        target: "weekly-report",
      }),
    ).toMatchObject({ ok: true, day: "Friday" });
    expect(
      s.checkCreate({
        name: "Bad",
        trigger: "daily",
        at: "09:30",
        kind: "run_command",
        target: "calc.exe",
      }),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      s.checkCreate(
        {
          name: "Bad",
          trigger: "daily",
          at: "09:30",
          kind: "open_file",
          target: "C:\\Windows\\System32\\cmd.exe",
        },
        { exists: () => true },
      ),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      s.checkCreate(
        {
          name: "Bad",
          trigger: "daily",
          at: "09:30",
          kind: "open_file",
          target: "C:\\x.docx",
          command: "calc",
        },
        { exists: () => true },
      ),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      s.checkCreate({
        name: "Bad",
        trigger: "daily",
        at: "09:30",
        kind: "run_friday_workflow",
        target: "x & calc",
      }),
    ).toMatchObject({ ok: false });
    expect(
      s.checkCreate({
        name: "\\Microsoft\\x",
        trigger: "logon",
        kind: "run_friday_workflow",
        target: "w",
      }),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      s.checkCreate({
        name: "Late",
        trigger: "daily",
        at: "soon",
        kind: "run_friday_workflow",
        target: "w",
      }),
    ).toMatchObject({ ok: false });
  });

  it("parses a task's XML and words its last result", () => {
    const info = s.parseTaskXml(TASK_XML);
    expect(info).toMatchObject({
      triggers: [
        {
          kind: "calendar",
          start: "2026-12-21T09:30:00",
          enabled: true,
          days: ["Monday", "Friday"],
        },
        { kind: "logon", enabled: false },
      ],
      actions: [
        {
          kind: "exec",
          command: "C:\\Windows\\explorer.exe",
          arguments: '"C:\\Users\\me\\Documents\\plan.docx"',
        },
      ],
      runLevel: "LeastPrivilege",
      enabled: true,
      hidden: false,
    });
    expect(s.resultWords(0)).toMatchObject({ hex: "0x0", meaning: "completed successfully" });
    expect(s.resultWords(267011)).toMatchObject({ meaning: "has not run yet" });
    expect(s.resultWords(-2147024894)?.hex).toBe("0x80070002");
  });
});

/* ------------------------------------------------------------- D4 Event Logs */

describe("Event Logs", () => {
  const e = lib<{
    LOGS: readonly string[];
    MESSAGE_MAX: number;
    checkLog: (l: unknown) => Result & { log?: string };
    shapeEvents: (
      rows: unknown[],
      limit?: number,
    ) => { id: number; level: string; message: string; source: string; time: string }[];
    crashedApp: (m: string) => string | null;
    bugcheckCode: (m: string) => string | null;
  }>(TOOLKITS.events, "parse-events.cjs");
  const kb = lib<{ explainEvent: (s: string, id: number) => { meaning: string } | null }>(
    TOOLKITS.events,
    "event-kb.cjs",
  );

  it("reads only allowlisted logs and refuses the Security log", async () => {
    expect(e.LOGS.map((l) => l.toLowerCase())).not.toContain("security");
    expect(e.checkLog("system")).toEqual({ ok: true, log: "System" });
    expect(e.checkLog("Security")).toMatchObject({ ok: false, refused: true });
    expect(e.checkLog("Microsoft-Windows-Security-Auditing/Security")).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(e.checkLog("Microsoft-Windows-PowerShell/Operational")).toMatchObject({ ok: false });
    const fake = fakeRuntime(() => ({ ok: true, events: [] }));
    const kit = load(TOOLKITS.events);
    expect(await kit.run({ action: "query", log: "Security" }, win(fake.runtime))).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(
      await kit.run({ action: "recent_errors", log: "security" }, win(fake.runtime)),
    ).toMatchObject({ ok: false, refused: true });
    expect(fake.calls).toHaveLength(0);
    expect(fs.readFileSync(path.join(ROOT, TOOLKITS.events, "ps", "events.ps1"), "ascii")).toMatch(
      /-match '\^security\$'\) \{ throw/,
    );
  });

  it("shapes Get-WinEvent JSON newest first with capped, untrusted messages", async () => {
    const rows = (JSON.parse(WINEVENT_JSON) as { events: unknown[] }).events;
    const shaped = e.shapeEvents(rows, 10);
    expect(shaped.map((x) => x.id)).toEqual([1000, 1001, 41]);
    expect(shaped[0]).toMatchObject({ level: "error", source: "Application Error" });
    expect(shaped[2]?.level).toBe("critical");
    expect(shaped[0]?.message.length).toBe(e.MESSAGE_MAX);
    expect(e.crashedApp(String(shaped[0]?.message))).toBe("notepad.exe");
    expect(e.bugcheckCode(String(shaped[1]?.message))).toBe("0x0000009f");
    const fake = fakeRuntime(() => JSON.parse(WINEVENT_JSON) as Result);
    const out = await load(TOOLKITS.events).run(
      { action: "recent_errors", hours: 48 },
      win(fake.runtime),
    );
    expect(out).toMatchObject({ ok: true, hours: 48, count: 3, untrusted: true });
    expect(fake.calls[0]?.params).toMatchObject({
      op: "query",
      logs: ["System", "Application"],
      levels: [1, 2],
      sinceHours: 48,
      messageMax: 1000,
    });
  });

  it("explains common event ids from its local table", () => {
    expect(kb.explainEvent("Microsoft-Windows-Kernel-Power", 41)?.meaning).toMatch(/restarted/);
    expect(kb.explainEvent("Application Error", 1000)?.meaning).toMatch(/crashed/);
    expect(kb.explainEvent("Nobody", 1)).toBeNull();
  });
});

/* -------------------------------------------------------- D5 Apps & Packages */

describe("Apps & Packages", () => {
  const w = lib<{
    PACKAGE_ID: RegExp;
    QUERY: RegExp;
    parseTable: (t: string) => Record<string, string | null>[];
    parseShow: (t: string) => Record<string, unknown>;
    parseChoco: (t: string) => { name: string; version: string }[];
    catalogRow: (c: unknown, id: string) => { id: string } | null;
    charWidth: (c: number) => number;
  }>(TOOLKITS.packages, "parse-winget.cjs");

  it("parses winget tables by display width, a CJK name included", () => {
    const rows = w.parseTable(WINGET_SEARCH);
    expect(rows.map((r) => r["id"])).toEqual([
      "VideoLAN.VLC",
      "Tencent.WeChat",
      "Notepad++.Notepad++",
    ]);
    expect(rows[1]).toMatchObject({ name: "微信", version: "3.9.12", source: "winget" });
    expect(rows[0]).toMatchObject({ name: "VLC media player", match: "Tag: vlc" });
    expect(w.charWidth("微".codePointAt(0) as number)).toBe(2);
    const narrow = w.parseTable(WINGET_UPGRADE_NARROW);
    expect(narrow).toEqual([
      { name: "Git", id: "Git.Git", version: "2.47.0", available: "2.47.1", source: "winget" },
      { name: "7-Zip", id: "7zip.7zip", version: "24.08", available: "24.09", source: "winget" },
    ]);
    expect(w.parseShow(WINGET_SHOW)).toMatchObject({
      name: "VLC media player",
      id: "VideoLAN.VLC",
      version: "3.0.21",
      publisher: "VideoLAN",
      tags: ["media", "player"],
    });
    expect(w.parseChoco("ripgrep|14.1.1\nChocolatey v2\n")).toEqual([
      { name: "ripgrep", version: "14.1.1", source: "chocolatey" },
    ]);
  });

  it("validates package ids and search words so nothing reads as a flag", () => {
    for (const ok of [
      "VideoLAN.VLC",
      "Notepad++.Notepad++",
      "Microsoft.VisualStudioCode",
      "9NBLGGH4NNS1",
    ])
      expect(w.PACKAGE_ID.test(ok), ok).toBe(true);
    for (const bad of ["--all", "-h", "a", "x; calc", "Foo Bar", "a&b", "a".repeat(200)])
      expect(w.PACKAGE_ID.test(bad), bad).toBe(false);
    expect(w.QUERY.test("-all")).toBe(false);
    expect(w.QUERY.test("vlc player")).toBe(true);
  });

  it("hands an Install Manager tool to its queue and runs any other id through winget", async () => {
    const catalog = JSON.parse(
      fs.readFileSync(path.join(ROOT, "config", "agent-toolkit.json"), "utf8"),
    );
    expect(w.catalogRow(catalog, "sharkdp.fd")?.id).toBeTruthy();
    expect(w.catalogRow(catalog, "ripgrep")?.id).toBe("ripgrep");
    const asked: string[] = [];
    const ran: string[][] = [];
    const runtime = {
      async which() {
        return { present: true, path: "C:\\winget.exe" };
      },
      async runBin(_bin: string, args: string[]) {
        ran.push(args);
        return { ok: true, stdout: "Successfully installed\r\n" };
      },
    };
    const kit = load(TOOLKITS.packages);
    const services = {
      requestInstall: (id: string) => (
        asked.push(id),
        { ok: true, asked: true, message: `${id} is waiting` }
      ),
    };
    const queued = await kit.run(
      { action: "install", id: "ripgrep" },
      { deps: { runtime, platform: "win32" }, services },
    );
    expect(queued).toMatchObject({
      ok: true,
      installManager: true,
      queued: true,
      catalogId: "ripgrep",
    });
    expect(asked).toEqual(["ripgrep"]);
    expect(ran).toHaveLength(0);
    // Upgrading or removing an Install Manager tool stays in the Install Manager.
    expect(
      await kit.run(
        { action: "uninstall", id: "ripgrep" },
        { deps: { runtime, platform: "win32" }, services },
      ),
    ).toMatchObject({ ok: false, installManager: true });
    const other = await kit.run(
      { action: "install", id: "VideoLAN.VLC" },
      { deps: { runtime, platform: "win32" }, services },
    );
    expect(other).toMatchObject({ ok: true, id: "VideoLAN.VLC", action: "install", scope: "user" });
    expect(ran[0]).toEqual(
      expect.arrayContaining([
        "install",
        "--id",
        "VideoLAN.VLC",
        "--exact",
        "--silent",
        "--scope",
        "user",
        "--disable-interactivity",
      ]),
    );
    expect(ran.flat()).not.toContain("--all");
    expect(
      await kit.run({ action: "install", id: "--all" }, { deps: { runtime, platform: "win32" } }),
    ).toMatchObject({ ok: false });
  });

  it("reads search results through winget with an argument list", async () => {
    const ran: string[][] = [];
    const runtime = {
      async which() {
        return { present: true, path: "C:\\winget.exe" };
      },
      async runBin(_bin: string, args: string[]) {
        ran.push(args);
        return { ok: true, stdout: WINGET_SEARCH };
      },
    };
    const out = await load(TOOLKITS.packages).run(
      { action: "search", query: "vlc" },
      { deps: { runtime, platform: "win32" } },
    );
    expect(out).toMatchObject({ ok: true, count: 3, query: "vlc" });
    expect(ran[0]?.slice(0, 2)).toEqual(["search", "vlc"]);
  });

  it("bounds every winget read and says so when winget does not answer in time", async () => {
    const limits: number[] = [];
    const runtime = {
      async which() {
        return { present: true, path: "C:\\winget.exe" };
      },
      async runBin(_bin: string, _args: string[], opts: { timeoutMs: number }) {
        limits.push(opts.timeoutMs);
        return { ok: false, timedOut: true, stdout: "", error: "Stopped after 45 s." };
      },
    };
    const kit = load(TOOLKITS.packages);
    const ctx = { deps: { runtime, platform: "win32" } };
    for (const input of [
      { action: "installed", filter: "Microsoft" },
      { action: "upgrades" },
      { action: "search", query: "vlc" },
      { action: "show", id: "VideoLAN.VLC" },
    ]) {
      const out = await kit.run(input, ctx);
      expect(out, input.action).toMatchObject({ ok: false, timedOut: true });
      expect(String(out.error), input.action).toMatch(/did not answer within 45 s/);
    }
    // Under a minute each, so a stuck winget never holds a chat turn for minutes.
    expect(limits).toHaveLength(4);
    for (const limit of limits) expect(limit).toBeLessThanOrEqual(60_000);
  });
});

/* ---------------------------------------------------------- D6 Window Layout */

describe("Window Layout", () => {
  const z = lib<{
    ZONES: readonly string[];
    workArea: (m: Record<string, number>) => {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    zoneRect: (
      w: { x: number; y: number; width: number; height: number },
      zone: string,
    ) => Record<string, number> | null;
    relocate: (
      r: Record<string, number>,
      from: Record<string, number>,
      to: Record<string, number>,
    ) => Record<string, number>;
    monitorFor: (
      m: Record<string, number | boolean>[],
      r: Record<string, number>,
    ) => { device?: string } | null;
    matchWindow: (
      w: Record<string, unknown>[],
      q: Record<string, unknown>,
    ) => Result & { window?: { hwnd: number } };
    readLayouts: (root: string) => { layouts: Record<string, unknown> };
    writeLayouts: (root: string, d: unknown) => string;
    pairLayout: (
      saved: unknown[],
      windows: unknown[],
    ) => { entry: unknown; window: { hwnd: number } | null }[];
    LAYOUT_FILE: string;
  }>(TOOLKITS.layout, "zones.cjs");

  const MONITORS = [
    {
      left: 1920,
      top: 0,
      right: 3840,
      bottom: 1080,
      workLeft: 1920,
      workTop: 0,
      workRight: 3840,
      workBottom: 1080,
      primary: false,
      device: "\\\\.\\DISPLAY2",
    },
    {
      left: 0,
      top: 0,
      right: 1920,
      bottom: 1080,
      workLeft: 0,
      workTop: 0,
      workRight: 1920,
      workBottom: 1040,
      primary: true,
      device: "\\\\.\\DISPLAY1",
    },
  ];

  it("computes snap zones inside each monitor's work area", () => {
    const work = z.workArea(MONITORS[1] as unknown as Record<string, number>);
    expect(work).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
    expect(z.zoneRect(work, "left")).toEqual({ x: 0, y: 0, width: 960, height: 1040 });
    expect(z.zoneRect(work, "bottom_right")).toEqual({ x: 960, y: 520, width: 960, height: 520 });
    expect(z.zoneRect(work, "center")).toEqual({ x: 320, y: 130, width: 1280, height: 780 });
    const odd = { x: 1920, y: 0, width: 1921, height: 1081 };
    const l = z.zoneRect(odd, "left") as Rect;
    const r = z.zoneRect(odd, "right") as Rect;
    expect(l["width"] + r["width"]).toBe(1921);
    expect(r["x"]).toBe(l["x"] + l["width"]);
    expect(z.zoneRect(work, "nowhere")).toBeNull();
    expect(z.ZONES).toHaveLength(10);
    expect(
      z.monitorFor(MONITORS as unknown as Record<string, number | boolean>[], {
        x: 2000,
        y: 100,
        width: 400,
        height: 300,
      })?.device,
    ).toBe("\\\\.\\DISPLAY2");
    const moved = z.relocate(
      { x: 100, y: 100, width: 960, height: 520 },
      work,
      z.workArea(MONITORS[0] as unknown as Record<string, number>),
    ) as Rect;
    expect(moved["x"]).toBeGreaterThanOrEqual(1920);
    expect(moved["x"] + moved["width"]).toBeLessThanOrEqual(3840);
  });

  const WINDOWS = [
    {
      hwnd: 101,
      pid: 1,
      title: "Inbox - Mail",
      process: "olk",
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      minimized: false,
      maximized: false,
      topmost: false,
    },
    {
      hwnd: 102,
      pid: 2,
      title: "notes.txt - Notepad",
      process: "notepad",
      left: 100,
      top: 100,
      right: 900,
      bottom: 700,
      minimized: false,
      maximized: false,
      topmost: false,
    },
    {
      hwnd: 103,
      pid: 3,
      title: "todo.txt - Notepad",
      process: "notepad",
      left: 200,
      top: 200,
      right: 1000,
      bottom: 800,
      minimized: true,
      maximized: false,
      topmost: false,
    },
  ];

  it("names one window or lists the candidates, never guesses", () => {
    expect(z.matchWindow(WINDOWS, { title: "inbox" })).toMatchObject({
      ok: true,
      window: { hwnd: 101 },
    });
    expect(z.matchWindow(WINDOWS, { hwnd: 103 })).toMatchObject({
      ok: true,
      window: { hwnd: 103 },
    });
    expect(z.matchWindow(WINDOWS, { title: "notepad" })).toMatchObject({
      ok: false,
      ambiguous: true,
    });
    expect(z.matchWindow(WINDOWS, { title: "excel" })).toMatchObject({ ok: false });
  });

  it("snaps a window through the helper with the zone's rectangle", async () => {
    const fake = fakeRuntime((params) =>
      params["op"] === "list"
        ? { ok: true, windows: WINDOWS }
        : params["op"] === "monitors"
          ? { ok: true, monitors: MONITORS }
          : { ok: true },
    );
    const out = await load(TOOLKITS.layout).run(
      { action: "snap", title: "Inbox", zone: "right" },
      win(fake.runtime),
    );
    expect(out).toMatchObject({
      ok: true,
      zone: "right",
      window: { hwnd: 101 },
      rect: { x: 960, y: 0, width: 960, height: 1040 },
    });
    expect(fake.calls.at(-1)?.params).toEqual({
      op: "place",
      hwnd: 101,
      x: 960,
      y: 0,
      width: 960,
      height: 1040,
    });
  });

  it("saves, lists, applies and deletes layouts in the workspace store", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-layouts-"));
    try {
      const fake = fakeRuntime((params) =>
        params["op"] === "list" ? { ok: true, windows: WINDOWS } : { ok: true },
      );
      const kit = load(TOOLKITS.layout);
      const ctx = win(fake.runtime);
      expect(await kit.run({ action: "save_layout", name: "Writing", root }, ctx)).toMatchObject({
        ok: true,
        windows: 3,
        replaced: false,
      });
      expect(fs.existsSync(path.join(root, z.LAYOUT_FILE))).toBe(true);
      expect(await kit.run({ action: "layouts", root }, ctx)).toMatchObject({
        ok: true,
        count: 1,
        layouts: [{ name: "Writing", windows: 3 }],
      });
      const applied = await kit.run({ action: "apply_layout", name: "Writing", root }, ctx);
      expect(applied).toMatchObject({ ok: true, placed: 3, notOpen: [] });
      expect(
        fake.calls.filter((c) => c.params["op"] === "show" && c.params["state"] === "minimize"),
      ).toHaveLength(1);
      const pairs = z.pairLayout(
        (z.readLayouts(root).layouts["Writing"] as { windows: unknown[] }).windows,
        [WINDOWS[1]],
      );
      expect(pairs.filter((pair) => pair.window).length).toBe(1);
      expect(await kit.run({ action: "delete_layout", name: "Writing", root }, ctx)).toMatchObject({
        ok: true,
      });
      expect(z.readLayouts(root).layouts).toEqual({});
      expect(await kit.run({ action: "save_layout", name: "../evil", root }, ctx)).toMatchObject({
        ok: false,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* -------------------------------------------------------------- D7 Printers */

describe("Printers", () => {
  const plan = lib<{
    routeFor: (f: string) => string | null;
    printOptions: (i: Record<string, unknown>) => Record<string, unknown>;
    sofficeArgs: (f: string, p?: string) => string[];
    mergePrinters: (
      e: unknown[] | null,
      w: unknown[] | null,
    ) => { name: string; isDefault: boolean; status?: string }[];
    PRINTER_NAME: RegExp;
  }>(TOOLKITS.printers, "print-plan.cjs");

  it("routes each file type and maps the owner's options", () => {
    expect(plan.routeFor("a.TXT")).toBe("window");
    expect(plan.routeFor("photo.jpeg")).toBe("window");
    expect(plan.routeFor("report.pdf")).toBe("pdf");
    expect(plan.routeFor("sheet.xlsx")).toBe("office");
    expect(plan.routeFor("setup.exe")).toBeNull();
    expect(
      plan.printOptions({ printer: "Office", copies: 3, duplex: "long", color: false }),
    ).toEqual({
      silent: true,
      printBackground: true,
      deviceName: "Office",
      copies: 3,
      duplexMode: "longEdge",
      color: false,
    });
    expect(plan.printOptions({ copies: 99 })["copies"]).toBe(1);
    expect(plan.sofficeArgs("C:\\a.docx")).toEqual(["--headless", "-p", "C:\\a.docx"]);
    expect(plan.sofficeArgs("C:\\a.docx", "Office")).toEqual([
      "--headless",
      "--pt",
      "Office",
      "C:\\a.docx",
    ]);
    expect(plan.PRINTER_NAME.test('a" & calc')).toBe(false);
  });

  it("main's print window applies the duplex and colour choices, each only from its known values", () => {
    const main = fs.readFileSync(path.join(ROOT, "electron", "main.cjs"), "utf8");
    const body = main.slice(main.indexOf("async function toolkitPrintFile("));
    const print = body.slice(0, body.indexOf("\n}\n"));
    expect(print).toContain("PRINT_DUPLEX.has(options.duplexMode)");
    expect(print).toContain('typeof options.color === "boolean"');
    expect(print).toContain('typeof options.printBackground === "boolean"');
    expect(main).toContain('const PRINT_DUPLEX = new Set(["simplex", "shortEdge", "longEdge"]);');
  });

  it("merges Electron's printers with Windows' status, default first", () => {
    const merged = plan.mergePrinters(
      [
        { name: "Zebra", displayName: "Zebra", isDefault: false },
        { name: "Office", displayName: "Office", isDefault: true },
      ],
      [
        { name: "Office", status: "Normal", driver: "HP", jobs: 2 },
        { name: "Microsoft Print to PDF", status: "Normal" },
      ],
    );
    expect(merged.map((p) => p.name)).toEqual(["Office", "Microsoft Print to PDF", "Zebra"]);
    expect(merged[0]).toMatchObject({ isDefault: true, status: "Normal" });
  });

  it("prints a workspace file through FRIDAY's hidden window and refuses files outside its folders", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-print-"));
    try {
      fs.writeFileSync(path.join(root, "notes.txt"), "hello");
      const printed: { file: string; options: Record<string, unknown> }[] = [];
      const services = {
        printFile: async (file: string, options: Record<string, unknown>) => (
          printed.push({ file, options }),
          { ok: true }
        ),
      };
      const runtime = require_(path.join(ROOT, "electron", "toolkit-runtime.cjs"));
      const kit = load(TOOLKITS.printers);
      const ctx = {
        deps: { runtime, platform: "win32" },
        services,
        folders: { workspace: root, read: [], write: [], readOnly: [] },
      };
      const ok = await kit.run({ action: "print", path: "notes.txt", copies: 2, root }, ctx);
      expect(ok).toMatchObject({ ok: true, via: "FRIDAY", copies: 2 });
      expect(printed[0]?.file).toBe(path.join(root, "notes.txt"));
      const outside = await kit.run(
        { action: "print", path: path.join(os.tmpdir(), "elsewhere.txt"), root },
        ctx,
      );
      expect(outside.ok).toBe(false);
      expect(printed).toHaveLength(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------- review: guards in depth */

describe("Windows system toolkits: guards in depth", () => {
  const ps1 = (id: string, file: string) =>
    fs.readFileSync(path.join(ROOT, id, "ps", file), "utf8").replace(/\r\n/g, "\n");

  it("refuses the protected processes in procs.ps1's stop op too, and reads Run entries named PS…", () => {
    const procs = lib<{ PROTECTED_PROCESSES: readonly string[] }>(
      TOOLKITS.procs,
      "parse-procs.cjs",
    );
    const text = ps1(TOOLKITS.procs, "procs.ps1");
    const line = /^\$Protected = @\((.*)\)$/m.exec(text);
    expect(line, "procs.ps1 keeps its own protected list").not.toBeNull();
    const inScript = [...(line?.[1] || "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    for (const name of procs.PROTECTED_PROCESSES) expect(inScript, name).toContain(name);
    for (const name of ["msmpeng", "securityhealthservice", "sihost"])
      expect(procs.PROTECTED_PROCESSES).toContain(name);
    expect(text).toMatch(/\$Protected -contains/);
    // A startup entry whose own name starts with "PS" is a real entry, not one of PowerShell's PS* properties.
    expect(text).not.toMatch(/-like 'PS\*'/);
  });

  it("keeps an open-a-file task away from every runnable file type, in Node and in sched.ps1", () => {
    const s = lib<{
      PROGRAM_TYPE: RegExp;
      checkCreate: (i: Record<string, unknown>, o: Record<string, unknown>) => Result;
    }>(TOOLKITS.sched, "parse-sched.cjs");
    const base = { name: "Open", trigger: "daily", at: "08:00", kind: "open_file" };
    const opts = { exists: () => true, isWindows: true };
    for (const target of [
      "C:\\x\\link.url",
      "C:\\x\\app.appref-ms",
      "C:\\x\\tool.psm1",
      "C:\\x\\setup.msix",
      "C:\\x\\run.pif",
      "C:\\x\\script.py",
      "C:\\x\\evil.exe.",
      "C:\\x\\evil.exe ",
      "C:\\x\\notes.pdf:payload.exe",
    ])
      expect(s.checkCreate({ ...base, target }, opts), target).toMatchObject({
        ok: false,
        refused: true,
      });
    expect(s.checkCreate({ ...base, target: "C:\\x\\notes.pdf" }, opts)).toMatchObject({
      ok: true,
    });
    const text = ps1(TOOLKITS.sched, "sched.ps1");
    const listed = /^\$ProgramType = '(.*)'$/m.exec(text);
    expect(listed?.[1]).toBe(s.PROGRAM_TYPE.source);
    expect(text).toMatch(/\$target -match \$ProgramType/);
  });

  it("switches the per-user startup entry when an all-users one has the same name", async () => {
    const fake = fakeRuntime((params) => {
      if (params["op"] === "startup")
        return {
          ok: true,
          entries: [
            { name: "Sync", command: "C:\\m.exe", location: "machine-run", approved: null },
            { name: "Sync", command: "C:\\u.exe", location: "user-run", approved: null },
          ],
        };
      if (params["op"] === "startup_set") return { ok: true, previous: null };
      return { ok: false, error: "unexpected" };
    });
    const kit = load(TOOLKITS.procs);
    const off = await kit.run({ action: "startup_disable", name: "Sync" }, win(fake.runtime));
    expect(off).toMatchObject({ ok: true, name: "Sync", enabled: false });
    expect(fake.calls.at(-1)?.params).toMatchObject({ op: "startup_set", hive: "HKCU" });
  });

  it("hands only a PDF to the PrintTo verb", () => {
    expect(ps1(TOOLKITS.printers, "printers.ps1")).toMatch(/GetExtension\(\$file\) -ne '\.pdf'/);
  });

  it("says to turn location on when netsh withholds Wi-Fi details", async () => {
    const notice =
      "Network shell commands need location permission to access WLAN information. Turn on Location services on the Location page in Privacy & security settings.";
    const fake = fakeRuntime(() => ({ ok: true, text: notice }));
    const kit = load(TOOLKITS.settings);
    for (const action of ["wifi_status", "wifi_networks"])
      expect(await kit.run({ action }, win(fake.runtime))).toMatchObject({
        ok: false,
        needsLocation: true,
        settingsPage: "ms-settings:privacy-location",
      });
  });

  it("never leaves a keep-awake hold behind when Stop everything refuses the job", async () => {
    const stopped: number[] = [];
    const powerSave = {
      start: () => 7,
      stop: (id: number) => stopped.push(id),
      isStarted: (id: number) => !stopped.includes(id),
    };
    const services = {
      powerSave,
      jobs: {
        start: () => {
          throw Object.assign(new Error("Stop everything is on."), { halted: true });
        },
        stop: () => false,
      },
    };
    const kit = load(TOOLKITS.settings);
    const held = await kit.run({ action: "keep_awake", minutes: 5 }, { services });
    expect(held).toMatchObject({ ok: false, halted: true });
    expect(stopped).toEqual([7]);
    expect(await kit.run({ action: "allow_sleep" }, { services })).toMatchObject({ released: 0 });
  });

  it("forgets a keep-awake hold the Tools page stopped", async () => {
    const stopped: number[] = [];
    const powerSave = {
      start: () => 9,
      stop: (id: number) => stopped.push(id),
      isStarted: (id: number) => !stopped.includes(id),
    };
    const jobs = new Map<string, () => void>();
    const services = {
      powerSave,
      jobs: {
        start: (job: { stop: () => void }) => (jobs.set("job-1", job.stop), "job-1"),
        stop: (id: string) => {
          jobs.get(id)?.();
          return jobs.delete(id);
        },
      },
    };
    const kit = load(TOOLKITS.settings);
    expect(await kit.run({ action: "keep_awake", minutes: 5 }, { services })).toMatchObject({
      ok: true,
      jobId: "job-1",
    });
    services.jobs.stop("job-1"); // the Stop button on "Running now"
    expect(stopped).toEqual([9]);
    expect(await kit.run({ action: "allow_sleep" }, { services })).toMatchObject({ released: 0 });
  });

  it("refuses an event id that is not a whole number before PowerShell runs", async () => {
    const fake = fakeRuntime(() => ({ ok: true, events: [] }));
    const kit = load(TOOLKITS.events);
    const bad = await kit.run({ action: "query", log: "System", eventId: 4.5 }, win(fake.runtime));
    expect(bad.ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
    const good = await kit.run({ action: "query", log: "System", eventId: 41 }, win(fake.runtime));
    expect(good.ok).toBe(true);
    expect(fake.calls[0]?.params).toMatchObject({ ids: [41], logs: ["System"] });
  });

  it("brings a minimized window back on its monitor when it is resized or moved", async () => {
    const minimized = {
      hwnd: 42,
      pid: 10,
      title: "Notepad",
      process: "notepad",
      minimized: true,
      maximized: false,
      topmost: false,
      left: -32000,
      top: -32000,
      right: -31840,
      bottom: -31972,
    };
    const monitor = {
      left: 0,
      top: 0,
      right: 1920,
      bottom: 1080,
      workLeft: 0,
      workTop: 0,
      workRight: 1920,
      workBottom: 1040,
      primary: true,
      device: "\\\\.\\DISPLAY1",
    };
    const fake = fakeRuntime((params) => {
      if (params["op"] === "list") return { ok: true, windows: [minimized] };
      if (params["op"] === "monitors") return { ok: true, monitors: [monitor] };
      if (params["op"] === "place") return { ok: true };
      return { ok: false, error: "unexpected" };
    });
    const kit = load(TOOLKITS.layout);
    const sized = await kit.run(
      { action: "resize", hwnd: 42, width: 1000, height: 600 },
      win(fake.runtime),
    );
    expect(sized.ok).toBe(true);
    expect(fake.calls.at(-1)?.params).toMatchObject({ op: "place", x: 460, y: 220 });
    const moved = await kit.run({ action: "move", hwnd: 42, monitor: 1 }, win(fake.runtime));
    expect(moved.ok).toBe(true);
    const placed = fake.calls.at(-1)?.params as Record<string, number>;
    expect(placed["x"]).toBeGreaterThanOrEqual(0);
    expect(placed["width"]).toBeGreaterThan(1000);
  });

  it("exports the winget list only where FRIDAY may write", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-export-"));
    try {
      const runtime = require_(path.join(ROOT, "electron", "toolkit-runtime.cjs"));
      const kit = load(TOOLKITS.packages);
      const ctx = {
        deps: { runtime, platform: "win32" },
        folders: { workspace: root, read: [], write: [], readOnly: [] },
      };
      const outside = await kit.run(
        { action: "export", out: path.join(os.tmpdir(), "elsewhere.json"), root, probe: true },
        ctx,
      );
      expect(outside.ok).toBe(false);
      const inside = await kit.run({ action: "export", out: "list.json", root, probe: true }, ctx);
      expect(inside).toMatchObject({ ok: true, probe: true, file: path.join(root, "list.json") });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------- answers that used to be wrong */

describe("Windows toolkits: honest answers", () => {
  const ps = (id: string, file: string) =>
    fs.readFileSync(path.join(ROOT, id, "ps", file), "ascii");

  it("schedules a workflow only when it is installed and on, and starts it on battery too", async () => {
    const workflows = [
      { tree: "workflows", id: "workflows/saved/morning", name: "Morning", enabled: true },
      { tree: "workflows", id: "workflows/saved/off", name: "Off one", enabled: false },
    ];
    const fake = fakeRuntime(() => ({ ok: true, created: "\\FRIDAY\\Brief" }));
    const ctx = win(fake.runtime, { workflows, fridayExe: "C:\\FRIDAY\\FRIDAY.exe" });
    const create = (target: string) =>
      load(TOOLKITS.sched).run(
        {
          action: "create",
          name: "Brief",
          trigger: "daily",
          at: "08:30",
          kind: "run_friday_workflow",
          target,
        },
        ctx,
      );
    const unknown = await create("nope");
    expect(unknown).toMatchObject({ ok: false });
    expect(unknown.error).toMatch(/"nope" is not installed.*not created/);
    expect((await create("off")).error).toMatch(/turned off/);
    expect(fake.calls).toHaveLength(0);
    expect(await create("morning")).toMatchObject({ ok: true });
    expect(fake.calls[0]?.params).toMatchObject({ op: "create", target: "morning" });
    expect(ps(TOOLKITS.sched, "sched.ps1")).toMatch(
      /New-ScheduledTaskSettingsSet .*-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries/,
    );
    // The example's own workflow ships with FRIDAY.
    const example = JSON.parse(
      fs.readFileSync(path.join(ROOT, TOOLKITS.sched, "tool.json"), "utf8"),
    ).actions.create.example.target as string;
    expect(fs.existsSync(path.join(ROOT, "workflows", "saved", example))).toBe(true);
  });

  it("lists and places a window by the same visible frame", () => {
    const text = ps(TOOLKITS.layout, "windows.ps1");
    // Attribute 9 is DWMWA_EXTENDED_FRAME_BOUNDS: Place adds the invisible borders, so the list must not count them.
    expect(text).toMatch(
      /static RECT Seen\(IntPtr h\)[\s\S]{0,200}DwmGetWindowAttribute\(h, 9, out frame/,
    );
    expect(text).toMatch(/RECT r = Seen\(h\);/);
    const listing = text.slice(text.indexOf("Windows()"), text.indexOf("Monitors()"));
    expect(listing).not.toContain("GetWindowRect");
  });

  it("lists apps winget did not install, and lets them be shown and uninstalled only", async () => {
    const w = lib<{
      parseTable: (t: string) => Record<string, unknown>[];
      LOCAL_ID: RegExp;
    }>(TOOLKITS.packages, "parse-winget.cjs");
    const cols = [28, 52, 12, 10];
    const line = (...cells: string[]) => cells.map((c, i) => c.padEnd(cols[i] ?? 0)).join("");
    const firefox = "ARP\\Machine\\X64\\Mozilla Firefox 121.0 (x64 en-US)";
    const text = [
      line("Name", "Id", "Version", "Source"),
      "-".repeat(102),
      line("Mozilla Firefox (x64 en-US)", firefox, "121.0"),
      line("Tally.ERP 9", "ARP\\Machine\\X86\\Tally.ERP 9", "6.6.3"),
      line("7-Zip", "7zip.7zip", "24.08", "winget"),
      line("Office", "ARP\\Machine\\X64\\{90160000-008C-0000-1000-0000000FF\u2026", "16.0"),
      "3 packages have version numbers that cannot be determined. Use --include-unknown to see all.",
    ].join("\r\n");
    const table = w.parseTable(text);
    expect(table.map((r) => r["id"])).toEqual([
      firefox,
      "ARP\\Machine\\X86\\Tally.ERP 9",
      "7zip.7zip",
      expect.stringMatching(/\u2026$/),
    ]);
    expect(table[3]).toMatchObject({ idCut: true });
    for (const ok of [
      firefox,
      "ARP\\User\\X64\\{GUID-1}",
      "MSIX\\Microsoft.Paint_11.2_x64__8wekyb",
    ])
      expect(w.LOCAL_ID.test(ok), ok).toBe(true);
    for (const bad of [
      'ARP\\Machine\\X64\\a" --all',
      "ARP\\Machine\\X64\\",
      "C:\\x",
      "ARP\\M\\X64\\a",
      "MSIX\\a\nb",
    ])
      expect(w.LOCAL_ID.test(bad), bad).toBe(false);

    const ran: string[][] = [];
    const runtime = {
      which: async () => ({ present: true, path: "C:\\winget.exe" }),
      runBin: async (_bin: string, args: string[]) => {
        ran.push(args);
        return { ok: true, stdout: args[0] === "list" ? text : "Successfully uninstalled" };
      },
    };
    const ctx = win(runtime, { catalog: { prefetch: [], onDemand: [] } });
    const kit = load(TOOLKITS.packages);
    expect(await kit.run({ action: "show", id: firefox }, ctx)).toMatchObject({
      ok: true,
      version: "121.0",
    });
    expect(await kit.run({ action: "uninstall", id: firefox }, ctx)).toMatchObject({ ok: true });
    expect(ran.at(-1)?.slice(0, 4)).toEqual(["uninstall", "--id", firefox, "--exact"]);
    const before = ran.length;
    expect((await kit.run({ action: "upgrade", id: firefox }, ctx)).error).toMatch(
      /did not come from WinGet/,
    );
    expect(
      (await kit.run({ action: "uninstall", id: String(table[3]?.["id"]) }, ctx)).error,
    ).toMatch(/cut off/);
    expect(ran).toHaveLength(before);
  });

  it("counts one crash once and names the app that hung", async () => {
    const at = (time: string) => `2026-12-20T${time}.0000000+05:30`;
    const row = (id: number, time: string, provider: string, message: string) => ({
      log: "Application",
      id,
      level: 2,
      time: at(time),
      provider,
      message,
    });
    const report = (event: string, app: string, id: string) =>
      `Fault bucket , type 0\r\nEvent Name: ${event}\r\nProblem signature:\r\nP1: ${app}\r\nP2: 1.0\r\nReport Id: ${id}`;
    const one = "11111111-1111-1111-1111-111111111111";
    const events = [
      row(
        1000,
        "10:00:00",
        "Application Error",
        "Faulting application name: paint.exe, version: 1",
      ),
      row(1001, "10:00:04", "Windows Error Reporting", report("APPCRASH", "paint.exe", one)),
      row(1001, "10:03:00", "Windows Error Reporting", report("APPCRASH", "paint.exe", one)),
      row(
        1002,
        "11:00:00",
        "Application Hang",
        "The program tally.exe version 6.6 stopped interacting with Windows and was closed.",
      ),
      row(
        1001,
        "11:00:09",
        "Windows Error Reporting",
        report("AppHangB1", "tally.exe", "22222222-2222-2222-2222-222222222222"),
      ),
      row(
        1001,
        "12:00:00",
        "Windows Error Reporting",
        report("CLR20r3", "report.exe", "33333333-3333-3333-3333-333333333333"),
      ),
      row(
        1001,
        "12:30:00",
        "Windows Error Reporting",
        report("WindowsUpdateFailure3", "10.0", "44444444-4444-4444-4444-444444444444"),
      ),
    ];
    const out = await load(TOOLKITS.events).run(
      { action: "app_crashes" },
      win(fakeRuntime(() => ({ ok: true, events })).runtime),
    );
    expect(out).toMatchObject({
      ok: true,
      count: 3,
      crashed: 2,
      hung: 1,
      byApp: { "paint.exe": 1, "tally.exe": 1, "report.exe": 1 },
    });
  });

  it("counts a Fast Startup start, once, and not a wake from hibernation", async () => {
    const row = (id: number, time: string, provider: string, message = "") => ({
      log: "System",
      id,
      level: 4,
      time: `2026-12-20T${time}.0000000+05:30`,
      provider,
      message,
    });
    const boot = "Microsoft-Windows-Kernel-Boot";
    const fake = fakeRuntime((params) => ({
      ok: true,
      events: (params["providers"] as string[]).length
        ? [
            row(12, "08:00:00", "Microsoft-Windows-Kernel-General", "The operating system started"),
            row(27, "08:00:01", boot, "The boot type was 0x0."),
            row(27, "13:00:00", boot, "The boot type was 0x1."),
            row(27, "18:00:00", boot, "The boot type was 0x2."),
          ]
        : [row(6005, "08:00:20", "EventLog"), row(6006, "12:00:00", "EventLog")],
    }));
    const out = await load(TOOLKITS.events).run({ action: "boot_history" }, win(fake.runtime));
    expect(out).toMatchObject({ ok: true, boots: 2, unexpected: 0 });
    const what = (out["events"] as { what: string }[]).map((ev) => ev.what);
    expect(what).toContain("started (Fast Startup)");
    expect(what).toContain("woke from hibernation");
  });

  it("reads Wi-Fi in any display language, and repeats what Windows said when it cannot", async () => {
    const run = (action: string, text: string) =>
      load(TOOLKITS.settings).run({ action }, win(fakeRuntime(() => ({ ok: true, text })).runtime));
    const hindi = [
      "\u0938\u093f\u0938\u094d\u091f\u092e \u092a\u0930 1 \u0907\u0902\u091f\u0930\u092b\u093c\u0947\u0938:",
      "    \u0928\u093e\u092e                   : Wi-Fi",
      "    \u0935\u093f\u0935\u0930\u0923              : Intel(R) Wi-Fi 6",
      "    GUID                   : 5b6f1a2c-0000-4000-8000-000000000001",
      "    \u092d\u094c\u0924\u093f\u0915 \u092a\u0924\u093e          : aa:bb:cc:dd:ee:ff",
      "    \u0938\u094d\u0925\u093f\u0924\u093f               : \u0915\u0928\u0947\u0915\u094d\u091f",
      "    SSID                   : HomeNet",
      "    AP BSSID               : 11:22:33:44:55:66",
      "    \u0938\u093f\u0917\u094d\u0928\u0932               : 88%",
    ].join("\r\n");
    const read = await run("wifi_status", hindi);
    expect(read["interfaces"]).toEqual([
      {
        name: "Wi-Fi",
        description: "Intel(R) Wi-Fi 6",
        state: "connected",
        ssid: "HomeNet",
        signal: 88,
      },
    ]);
    const off = "The Wireless AutoConfig Service (wlansvc) is not running.";
    expect(await run("wifi_status", off)).toMatchObject({
      interfaces: [],
      note: `Windows said: ${off}`,
    });
    expect(await run("wifi_networks", off)).toMatchObject({
      count: 0,
      note: `Windows said: ${off}`,
    });
    expect(NETSH_INTERFACES).toContain("HomeNet");
  });

  it("says why a program or a service did not stop", async () => {
    const list = [{ pid: 6000, ppid: 900, name: "notepad.exe" }];
    const kill = (results: unknown[]) =>
      load(TOOLKITS.procs).run(
        { action: "kill", name: "notepad" },
        win(
          fakeRuntime((params) =>
            params["op"] === "list" ? { ok: true, processes: list } : { ok: true, results },
          ).runtime,
          { selfPid: 1 },
        ),
      );
    expect((await kill([{ pid: 6000, stopped: false, asked: true }])).error).toMatch(
      /asking to save/,
    );
    expect(
      (
        await kill([
          { pid: 6000, stopped: true },
          {
            pid: 6001,
            stopped: false,
            error: "It has no window to close; ask again with force to end it.",
          },
        ])
      ).error,
    ).toMatch(/^1 of 2 are still running: It has no window/);

    const service = (states: string[]) => {
      const waits: number[] = [];
      return load(TOOLKITS.procs)
        .run(
          { action: "service_stop", name: "Spooler" },
          win(
            fakeRuntime(() => ({
              ok: true,
              name: "Spooler",
              state: states.length > 1 ? states.shift() : states[0],
            })).runtime,
            { elevated: async () => ({ ok: true }), wait: async (ms: number) => waits.push(ms) },
          ),
        )
        .then((out) => ({ out, waits }));
    };
    const slow = await service(["Running", "Stop Pending", "Stopped"]);
    expect(slow.out).toMatchObject({ ok: true, previous: "Running", state: "Stopped" });
    expect(slow.waits).toHaveLength(2);
    const stuck = await service(["Running"]);
    expect(stuck.out).toMatchObject({ ok: false, state: "Running" });
    expect(stuck.out.error).toMatch(/is running, not stopped/);
  });

  it("reads graphics memory from the driver's 64-bit value, never the 32-bit one", () => {
    const text = ps(TOOLKITS.settings, "settings.ps1");
    expect(text).toContain("HardwareInformation.qwMemorySize");
    expect(text).not.toMatch(/ramBytes = \$_\.AdapterRAM/);
  });
});
