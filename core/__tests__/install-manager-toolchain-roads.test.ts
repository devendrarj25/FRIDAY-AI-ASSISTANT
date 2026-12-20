/**
 * The Install Manager's toolchain roads (electron/toolchain.cjs and its helpers): every winget command selects one
 * package exactly, a fresh install asks for the per-user installer where the row allows it, Rollback goes back only to
 * a recorded version, a finished job re-reads only its own newest version, Cancel tells the truth about an elevated
 * installer, winget tables are read in any display language, and the hardware rows (drivers, HIP SDK, Windows ML) read
 * this PC honestly. Pure or injected: no winget, network, clock or Windows needed.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");

type Tool = {
  id: string;
  category?: string;
  winget?: string;
  cmd?: unknown;
  pip?: string;
  pipDist?: string;
  npm?: string;
  url?: string;
  installerUrl?: string;
  noUninstall?: boolean;
  requirements?: Record<string, unknown>;
  detect?: unknown;
  latest?: unknown;
  deprecated?: unknown;
  customCommand?: unknown;
  wingetMissingRoad?: (action: string) => { label: string; cmd: [string, string[]] } | null;
  [key: string]: any;
};
type Cmd = [string, string[]] | null;
type Emitted = Record<string, unknown>;

const toolchain = require_(path.join(root, "electron/toolchain.cjs")) as {
  TOOLS: Tool[];
  toolById: (id: string) => Tool | null;
  syncExtensions: (root: string) => {
    tools: string[];
    problems: Array<{ id?: string | null; reason: string }>;
  };
  commandFor: (tool: Tool, action: string, opts?: Record<string, unknown>) => Promise<Cmd>;
  relaxedWingetCommand: (cmd: Cmd, code: number) => { cmd: [string, string[]]; why: string } | null;
  wingetUserScope: (tool: Tool) => boolean;
  WINGET_NO_APPLICABLE_INSTALLER: number;
  rollbackTarget: (
    tool: Tool,
    installed: string | null,
    opts?: { root?: string; history?: Record<string, unknown> | null },
  ) => { ok: boolean; previous?: string; reason?: string };
  rollbackCommand: (tool: Tool, version: string, opts?: Record<string, unknown>) => Promise<Cmd>;
  runRollback: (
    job: { tool: Tool; id: string; root: string },
    emit: (event: Emitted) => void,
    deps: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  noteVersionChange: (root: string, tool: Tool, before: string, after: string) => boolean;
  readVersionHistory: (root: string) => Record<string, { previous: string; current: string }>;
  runJob: (
    args: Record<string, unknown>,
    emit: (event: Emitted) => void,
  ) => Promise<Record<string, unknown>>;
  latestFor: (tool: Tool, context?: Record<string, unknown>) => Promise<string | null>;
  forgetLatest: (tool: Tool | null, succeeded?: boolean) => void;
  wingetUpgradeSnapshot: (next?: { at: number; table: Record<string, string> }) => {
    at: number;
    table: Record<string, string>;
  };
  cancelJob: (job: { id: string; action: string }) => boolean;
  cancelJobDetailed: (job: { id: string; action: string }) => {
    cancelled: boolean;
    stillRunning: boolean;
    reason?: string;
  };
  wingetPackage: (tool: Tool, text: string) => { version: string | null } | null;
  probeCandidates: (file: string, readdir?: (dir: string) => string[]) => string[];
  toolkitLocations: (
    tool: Tool,
    opts: Record<string, unknown>,
  ) => { fallbackBins?: string[] } | null;
  detectHipSdk: (deps: Record<string, unknown>) => { installed: boolean; version?: string | null };
  detectDriverRow: (
    vendor: string,
    kind: string,
    deps: Record<string, unknown>,
  ) => Promise<{
    installed: boolean;
    version?: string | null;
    path?: string | null;
    status?: string;
    note?: string;
  }>;
  pythonManagerRoad: (
    series: string,
    action?: string,
  ) => { label: string; cmd: [string, string[]] } | null;
  pythonSeriesOfWingetId: (id: string) => string;
  builtInTwinOf: (tool: Tool, rows: Tool[]) => string | null;
  altManagerId: (tool: Tool) => string;
  withToolkitPin: (tool: Tool, resolved: Record<string, unknown>) => Tool;
  addExtension: (root: string, entry: unknown) => { ok: boolean; id?: string; error?: string };
};
const vendor = require_(path.join(root, "electron/vendor-sources.cjs")) as {
  parseWingetUpgrade: (text: string) => Record<string, string>;
  wingetTableValue: (
    table: Record<string, string>,
    id: string,
    known?: string[],
  ) => string | undefined;
  githubRelease: (ref: string) => Promise<{ tag: string } | null>;
};
const engines = require_(path.join(root, "electron/sandbox-engines.cjs")) as {
  wingetInstallArgs: (id: string) => string[];
};
const gpuDriver = require_(path.join(root, "electron/gpu-driver.cjs")) as {
  PNP_DRIVER_SCRIPT: string;
  pnpAnswered: (text: unknown) => boolean;
  driversFromPnp: (text: string) => Array<{ vendor: string; kind: string; version: string | null }>;
  driverOf: (
    list: Array<{ vendor: string; kind: string; version: string | null }>,
    vendor: string,
    kind: string,
  ) => { version: string | null } | null;
};
const fit = require_(path.join(root, "electron/engine-fit.cjs")) as {
  classify: (
    row: Record<string, unknown>,
    facts: Record<string, unknown>,
  ) => { state: string; reasons: Array<{ code: string }> };
};

const NOT_FOUND = 2316632084; // 0x8A150014
const folders: string[] = [];
const tempRoot = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-roads-"));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  while (folders.length) rmSync(folders.pop()!, { recursive: true, force: true });
});

describe("winget selects exactly one package", () => {
  it("every winget command the catalog builds carries --exact and --source winget", async () => {
    const rows = toolchain.TOOLS.filter((t) => t.winget && typeof t.customCommand !== "function");
    expect(rows.length).toBeGreaterThan(60);
    for (const tool of rows) {
      for (const action of ["install", "update", "repair", "uninstall"]) {
        const cmd = await toolchain.commandFor(tool, action);
        if (!cmd) continue;
        expect(cmd[0], `${tool.id} ${action}`).toBe("winget");
        expect(cmd[1], `${tool.id} ${action}`).toContain("--exact");
        const at = cmd[1].indexOf("--source");
        expect(cmd[1][at + 1], `${tool.id} ${action}`).toBe("winget");
        expect(cmd[1][cmd[1].indexOf("--id") + 1], `${tool.id} ${action}`).toBe(tool.winget);
      }
    }
  });

  it("asks for the per-user installer only on a fresh install of a row that does not live machine-wide", async () => {
    const userRow: Tool = {
      id: "Roads user row",
      category: "Developer Tools",
      winget: "Example.Tool",
    };
    expect(toolchain.wingetUserScope(userRow)).toBe(true);
    const install = (await toolchain.commandFor(userRow, "install"))!;
    expect(
      install[1].slice(install[1].indexOf("--scope"), install[1].indexOf("--scope") + 2),
    ).toEqual(["--scope", "user"]);
    for (const action of ["update", "repair", "uninstall"]) {
      expect((await toolchain.commandFor(userRow, action))![1], action).not.toContain("--scope");
    }
    for (const machine of [
      { ...userRow, machineWide: true },
      { ...userRow, elevate: true },
      { ...userRow, home: "machine" },
      { ...userRow, wingetArgs: ["--override", "x"] },
    ]) {
      expect(toolchain.wingetUserScope(machine)).toBe(false);
      expect((await toolchain.commandFor(machine, "install"))![1]).not.toContain("--scope");
    }
    // Git and Python live machine-wide (toolkit `uac`, `machineWide`): no scope is asked for.
    expect(toolchain.wingetUserScope(toolchain.toolById("Git")!)).toBe(false);
    expect(toolchain.wingetUserScope(toolchain.toolById("Python")!)).toBe(false);
  });

  it("tries once more without --scope on 'no applicable installer', and without --exact on 'no package found'", () => {
    const install: Cmd = [
      "winget",
      ["install", "--id", "A.B", "--exact", "--source", "winget", "--scope", "user"],
    ];
    const noScope = toolchain.relaxedWingetCommand(
      install,
      toolchain.WINGET_NO_APPLICABLE_INSTALLER,
    )!;
    expect(noScope.cmd[1]).toEqual(["install", "--id", "A.B", "--exact", "--source", "winget"]);
    const noExact = toolchain.relaxedWingetCommand(install, NOT_FOUND)!;
    expect(noExact.cmd[1]).not.toContain("--exact");
    expect(noExact.cmd[1]).toContain("--source");
    const uninstall: Cmd = [
      "winget",
      ["uninstall", "--id", "A.B", "--exact", "--silent", "--source", "winget"],
    ];
    // An uninstall keeps --exact (a substring match could remove another package) and drops only the source.
    expect(toolchain.relaxedWingetCommand(uninstall, NOT_FOUND)!.cmd[1]).toEqual([
      "uninstall",
      "--id",
      "A.B",
      "--exact",
      "--silent",
    ]);
    expect(
      toolchain.relaxedWingetCommand(
        ["winget", ["uninstall", "--id", "A.B", "--exact"]],
        NOT_FOUND,
      ),
    ).toBeNull();
    // Any other answer, a command without the flag, or a command that is not winget: nothing to relax.
    expect(toolchain.relaxedWingetCommand(install, 1)).toBeNull();
    expect(
      toolchain.relaxedWingetCommand(["winget", ["install", "--id", "A.B"]], NOT_FOUND),
    ).toBeNull();
    expect(toolchain.relaxedWingetCommand(["npm", ["install", "-g", "x"]], NOT_FOUND)).toBeNull();
  });

  it("the job asks the easier command right after the stricter one, and the row's own road when winget has no package", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const first = source.indexOf("last = await attempt(pmMethodLabel(tool), pmCmd);");
    const relaxed = source.indexOf("relaxedWingetCommand(pmCmd, last.code)", first);
    const road = source.indexOf("tool.wingetMissingRoad(action)", relaxed);
    expect(first).toBeGreaterThan(0);
    expect(relaxed).toBeGreaterThan(first);
    expect(road).toBeGreaterThan(relaxed);
    // An easier command that fails never replaces an answer that worked (an update winget does not manage).
    expect(source.slice(relaxed, road)).toContain("if (!last.ok && strict.ok) last = strict;");
  });

  it("the sandbox engines install with the same exact winget command", () => {
    expect(engines.wingetInstallArgs("Docker.DockerDesktop")).toEqual([
      "install",
      "--id",
      "Docker.DockerDesktop",
      "--exact",
      "--silent",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--source",
      "winget",
    ]);
    const source = readFileSync(path.join(root, "electron/sandbox-engines.cjs"), "utf8");
    const wingetSteps = [...source.matchAll(/file: "winget",\s*\n\s*args: ([^\n]+)/g)].map(
      (m) => m[1],
    );
    expect(wingetSteps.length).toBeGreaterThanOrEqual(5);
    for (const args of wingetSteps) expect(args).toMatch(/^wingetInstallArgs\("[A-Za-z.]+"\),$/);
  });

  it("the managed Python runtime asks winget for its series exactly, from the winget source", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const at = source.indexOf("`Python.Python.${series}`,");
    expect(source.slice(at, at + 260)).toMatch(/"--exact"[\s\S]*"--source",\s*"winget"/);
  });
});

describe("Rollback goes back only to a recorded version", () => {
  const winRow: Tool = {
    id: "Roads Rollback Tool",
    category: "Developer Tools",
    winget: "Example.Rollback",
  };

  it("with no recorded version it says so and offers no road", () => {
    const answer = toolchain.rollbackTarget(winRow, "2.0.0", { history: {} });
    expect(answer.ok).toBe(false);
    expect(answer.reason).toMatch(/no earlier version .* is recorded/);
  });

  it("a recorded update gives the version before it, and a copy changed outside FRIDAY gives none", () => {
    const history = { [winRow.id]: { previous: "1.4.0", current: "2.0.0" } };
    expect(toolchain.rollbackTarget(winRow, "2.0.0", { history })).toMatchObject({
      ok: true,
      previous: "1.4.0",
    });
    expect(toolchain.rollbackTarget(winRow, "2.1.0", { history }).reason).toMatch(
      /changed outside FRIDAY/,
    );
    const vendorOnly: Tool = { id: winRow.id, category: "x", url: "https://example.com/" };
    expect(toolchain.rollbackTarget(vendorOnly, "2.0.0", { history }).reason).toMatch(
      /no package manager/,
    );
  });

  it("the command installs that exact version, never a plain install of the newest", async () => {
    const winget = (await toolchain.rollbackCommand(winRow, "1.4.0"))!;
    expect(winget[0]).toBe("winget");
    expect(winget[1]).toEqual(expect.arrayContaining(["install", "--exact", "--force"]));
    expect(winget[1][winget[1].indexOf("--version") + 1]).toBe("1.4.0");
    expect(winget[1][winget[1].indexOf("--id") + 1]).toBe("Example.Rollback");
    const npm = (await toolchain.rollbackCommand({ id: "n", category: "x", npm: "pkg" }, "3.2.1"))!;
    expect(npm[1]).toEqual(["install", "-g", "pkg@3.2.1"]);
    const pip = (await toolchain.rollbackCommand({ id: "p", category: "x", pip: "pkg" }, "0.9", {
      python: { exe: "python", prefix: [] },
    }))!;
    expect(pip[1].at(-1)).toBe("pkg==0.9");
    // A version that is not a plain version string is never put on a command line.
    expect(await toolchain.rollbackCommand(winRow, "1.0; calc")).toBeNull();
  });

  it("runs the recorded version, succeeds only when the probe reads it, and records the change", async () => {
    const dir = tempRoot();
    expect(toolchain.noteVersionChange(dir, winRow, "1.4.0", "2.0.0")).toBe(true);
    expect(toolchain.readVersionHistory(dir)[winRow.id]).toMatchObject({
      previous: "1.4.0",
      current: "2.0.0",
    });
    const probes = [
      { installed: true, version: "2.0.0" },
      { installed: true, version: "1.4.0" },
    ];
    const launched: Cmd[] = [];
    const events: Emitted[] = [];
    const out = await toolchain.runRollback(
      { tool: winRow, id: winRow.id, root: dir },
      (e) => events.push(e),
      {
        probe: async () => probes.shift(),
        launch: async (cmd: Cmd) => {
          launched.push(cmd);
          return 0;
        },
      },
    );
    expect(out).toMatchObject({ ok: true, version: "1.4.0" });
    expect(launched).toHaveLength(1);
    expect(launched[0]![1]).toContain("1.4.0");
    expect(events.at(-1)).toMatchObject({ phase: "Done", ok: true });
    expect(toolchain.readVersionHistory(dir)[winRow.id]).toMatchObject({
      previous: "2.0.0",
      current: "1.4.0",
    });
  });

  it("the version record is read again only when the file changed, and a caller cannot change the kept copy", () => {
    const dir = tempRoot();
    expect(toolchain.readVersionHistory(dir)).toEqual({});
    toolchain.noteVersionChange(dir, winRow, "1.4.0", "2.0.0");
    const first = toolchain.readVersionHistory(dir);
    expect(first[winRow.id]).toMatchObject({ previous: "1.4.0", current: "2.0.0" });
    delete first[winRow.id];
    expect(toolchain.readVersionHistory(dir)[winRow.id]).toMatchObject({ current: "2.0.0" });
    // Another writer (a second FRIDAY window, a restore) changes the file: the next read sees it.
    const file = path.join(dir, "temporary", "downloads", "tool-versions.json");
    writeFileSync(
      file,
      `${JSON.stringify({ schema: 1, tools: { other: { previous: "1", current: "2", at: "x" } } })}\n`,
    );
    expect(Object.keys(toolchain.readVersionHistory(dir))).toEqual(["other"]);
    // The next recorded change is read back at once.
    toolchain.noteVersionChange(dir, winRow, "2.0.0", "2.1.0");
    expect(toolchain.readVersionHistory(dir)[winRow.id]).toMatchObject({ current: "2.1.0" });
    expect(toolchain.readVersionHistory(dir)["other"]).toBeTruthy();
  });

  it("an installer that leaves the newer version is a failure, and no record means nothing runs", async () => {
    const dir = tempRoot();
    toolchain.noteVersionChange(dir, winRow, "1.4.0", "2.0.0");
    const stays = await toolchain.runRollback(
      { tool: winRow, id: winRow.id, root: dir },
      () => {},
      {
        probe: async () => ({ installed: true, version: "2.0.0" }),
        launch: async () => 0,
      },
    );
    expect(stays["ok"]).toBe(false);
    expect(String(stays["error"])).toMatch(/still at 2\.0\.0/);

    let ran = false;
    const none = await toolchain.runRollback(
      { tool: winRow, id: winRow.id, root: tempRoot() },
      () => {},
      {
        probe: async () => ({ installed: true, version: "2.0.0" }),
        launch: async () => {
          ran = true;
          return 0;
        },
      },
    );
    expect(none).toMatchObject({ ok: false, manual: true });
    expect(ran).toBe(false);
  });

  it("a rollback job never reaches the install command builder", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const steps = source.slice(source.indexOf("function runJobSteps("));
    const rollback = steps.indexOf('if (action === "rollback") return runRollback(');
    expect(rollback).toBeGreaterThan(0);
    expect(rollback).toBeLessThan(steps.indexOf("await commandFor(tool, action, installOpts)"));
  });
});

describe("a finished job re-reads only its own newest version", () => {
  it("forgetLatest drops that tool's remembered newest, and winget's upgrade row only after a job that worked", async () => {
    const tool: Tool = {
      id: "Roads Latest Tool",
      category: "x",
      latest: { kind: "github", ref: "o/r" },
    };
    const original = vendor.githubRelease;
    try {
      vendor.githubRelease = async () => ({ tag: "v1.0.0" });
      expect(await toolchain.latestFor(tool)).toBe("1.0.0");
      vendor.githubRelease = async () => ({ tag: "v2.0.0" });
      expect(await toolchain.latestFor(tool)).toBe("1.0.0"); // remembered
      toolchain.forgetLatest(tool, false);
      expect(await toolchain.latestFor(tool)).toBe("2.0.0");
    } finally {
      vendor.githubRelease = original;
    }
    const before = toolchain.wingetUpgradeSnapshot();
    try {
      toolchain.wingetUpgradeSnapshot({
        at: 1,
        table: { "Example.Done": "3.0", "Example.Other": "5.0", "Example.LongPackag…": "9.0" },
      });
      toolchain.forgetLatest({ id: "d", category: "x", winget: "Example.Done" }, false);
      expect(toolchain.wingetUpgradeSnapshot().table["Example.Done"]).toBe("3.0");
      toolchain.forgetLatest({ id: "d", category: "x", winget: "Example.Done" }, true);
      toolchain.forgetLatest({ id: "l", category: "x", winget: "Example.LongPackageName" }, true);
      expect(toolchain.wingetUpgradeSnapshot().table).toEqual({ "Example.Other": "5.0" });
    } finally {
      toolchain.wingetUpgradeSnapshot(before);
    }
  });

  it("runJob forgets the tool's newest when its job ends, without forcing a re-read of every tool", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    const job = source.slice(
      source.indexOf("function runJob(args, emit)"),
      source.indexOf("function forgetLatest"),
    );
    expect(job).toContain("forgetLatest(tool, Boolean(outcome?.ok))");
    expect(job).not.toContain("latestCache.clear()");
  });
});

describe("Cancel says whether the installer really stopped", () => {
  it("a job that is not running is neither cancelled nor still running", () => {
    expect(toolchain.cancelJobDetailed({ id: "Roads none", action: "install" })).toEqual({
      cancelled: false,
      stillRunning: false,
    });
    expect(toolchain.cancelJob({ id: "Roads none", action: "install" })).toBe(false);
  });

  it("an installer started through UAC is left running and reported as still running", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    expect(source).toContain("if (viaUac) elevatedJobs.add(key);");
    const cancel = source.slice(
      source.indexOf("function cancelJobDetailed"),
      source.indexOf("function cancelJob(job)"),
    );
    const elevated = cancel.indexOf("if (elevatedJobs.has(key))");
    expect(elevated).toBeGreaterThan(0);
    expect(cancel.slice(elevated, cancel.indexOf("killProcessTree"))).toContain(
      "stillRunning: true",
    );
  });
});

describe("winget tables in any display language", () => {
  const row = (name: string, id: string, version: string, available: string, source = "winget") =>
    `${name.padEnd(22)}${id.padEnd(32)}${version.padEnd(10)}${available.padEnd(11)}${source}`;

  it("reads a German table by its columns, not its words, and drops the spinner and CR endings", () => {
    const text = [
      "\r-\r\\\r|",
      row("Name", "ID", "Version", "Verfügbar", "Quelle"),
      "-".repeat(80),
      row("Git", "Git.Git", "2.50.0", "2.51.0"),
      row("Visual Studio Build", "Microsoft.VisualStudio.2022.B…", "17.13", "17.14"),
      "2 Aktualisierungen verfügbar.",
    ].join("\r\n");
    const table = vendor.parseWingetUpgrade(text);
    expect(table).toEqual({ "Git.Git": "2.51.0", "Microsoft.VisualStudio.2022.B…": "17.14" });
    expect(vendor.wingetTableValue(table, "Microsoft.VisualStudio.2022.BuildTools")).toBe("17.14");
    expect(vendor.wingetTableValue(table, "Git.Git")).toBe("2.51.0");
    expect(vendor.wingetTableValue(table, "Microsoft.Edge")).toBeUndefined();
  });

  it("counts a wide character as two cells, the way winget pads its columns", () => {
    const text = [
      `${"名称".padEnd(20)}${"ID".padEnd(32)}${"版本".padEnd(8)}${"可用".padEnd(9)}源`,
      "-".repeat(80),
      row("Git", "Git.Git", "2.50.0", "2.51.0"),
    ].join("\n");
    expect(vendor.parseWingetUpgrade(text)).toEqual({ "Git.Git": "2.51.0" });
  });

  it("finds a package in `winget list` by a shortened Id, and never by a name that only starts the same", () => {
    const tool: Tool = {
      id: "VS",
      category: "x",
      winget: "Microsoft.VisualStudio.2022.BuildTools",
    };
    expect(
      toolchain.wingetPackage(
        tool,
        "Visual Studio Build Tools 2022  Microsoft.VisualStudio.2022.Bu…  17.14.5  winget",
      ),
    ).toMatchObject({ version: "17.14.5" });
    expect(toolchain.wingetPackage(tool, "Microsoft…  Microsoft.Edge  120.0.1  winget")).toBeNull();
  });
});

describe("tools are found where they install", () => {
  it("a probe folder with * finds the newest series first (Ruby40-x64 before Ruby34-x64)", () => {
    const dirs: Record<string, string[]> = { "C:\\": ["Ruby34-x64", "Ruby40-x64", "Windows"] };
    expect(toolchain.probeCandidates("C:\\Ruby*-x64\\bin\\ruby.exe", (d) => dirs[d] || [])).toEqual(
      ["C:\\Ruby40-x64\\bin\\ruby.exe", "C:\\Ruby34-x64\\bin\\ruby.exe"],
    );
    expect(toolchain.probeCandidates("C:\\Tools\\x.exe")).toEqual(["C:\\Tools\\x.exe"]);
  });

  it("the Ruby probe covers the folder of the series the row installs", () => {
    const ruby = toolchain.toolById("Ruby")!;
    const series = /\.(\d+)\.(\d+)$/.exec(String(ruby.winget))!;
    const folder = `Ruby${series[1]}${series[2]}-x64`;
    const where = toolchain.toolkitLocations(ruby, {
      env: { SystemDrive: "C:" },
      platform: "win32",
    })!;
    const found = (where.fallbackBins || []).flatMap((bin) =>
      toolchain.probeCandidates(bin, (d) => (d === "C:\\" ? ["Ruby34-x64", folder] : [])),
    );
    expect(found[0]).toBe(`C:\\${folder}\\bin\\ruby.exe`);
  });

  it("Git, Tesseract and Pandoc are also looked for in their per-user folders", () => {
    const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" };
    const bins = (id: string) =>
      toolchain.toolkitLocations(toolchain.toolById(id)!, { env, platform: "win32" })!
        .fallbackBins || [];
    expect(bins("Git")).toContain("C:\\Users\\o\\AppData\\Local\\Programs\\Git\\cmd\\git.exe");
    expect(bins("Tesseract OCR")).toContain(
      "C:\\Users\\o\\AppData\\Local\\Programs\\Tesseract-OCR\\tesseract.exe",
    );
    expect(bins("Pandoc")).toContain("C:\\Users\\o\\AppData\\Local\\Pandoc\\pandoc.exe");
  });
});

describe("one row per program", () => {
  it("scrcpy and delta are their built-in rows under the agent kit's names, also for Chocolatey and Scoop", () => {
    const scrcpy = toolchain.toolById("scrcpy")!;
    expect(scrcpy.id).toBe("scrcpy (phone screen mirroring)");
    expect(toolchain.toolById("delta")!.id).toBe("git-delta (diff viewer)");
    expect(toolchain.altManagerId(scrcpy)).toBe("scrcpy");
    expect(toolchain.altManagerId(toolchain.toolById("delta")!)).toBe("delta");
    const kit = JSON.parse(readFileSync(path.join(root, "config/agent-toolkit.json"), "utf8"));
    const record = (id: string) =>
      [...kit.prefetch, ...kit.onDemand].find((r: Tool) => r.id === id);
    expect(record("scrcpy").catalog).toBe("scrcpy (phone screen mirroring)");
    expect(record("delta").catalog).toBe("git-delta (diff viewer)");
  });

  it("an extension naming a built-in row's program is skipped with the row it repeats", () => {
    const dir = tempRoot();
    mkdirSync(path.join(dir, "config"));
    writeFileSync(
      path.join(dir, "config", "install-extensions.user.json"),
      JSON.stringify({
        tools: [
          {
            id: "Phone mirror",
            cmd: "scrcpy-x",
            winget: "Genymobile.scrcpy",
            url: "https://example.com/",
          },
          {
            id: "Roads Own Tool",
            cmd: "roadsown",
            winget: "Example.RoadsOwn",
            url: "https://example.com/",
          },
        ],
      }),
    );
    try {
      const report = toolchain.syncExtensions(dir);
      expect(report.tools).toContain("Roads Own Tool");
      expect(report.tools).not.toContain("Phone mirror");
      expect(report.problems).toContainEqual({
        id: "Phone mirror",
        reason: 'the same program as the row "scrcpy (phone screen mirroring)"',
      });
    } finally {
      toolchain.syncExtensions("");
    }
    expect(toolchain.toolById("Phone mirror")).toBeNull();
  });

  it("no shipped row repeats another's winget id, command or pip package outside the known shared ones", () => {
    toolchain.syncExtensions("");
    const seen = new Map<string, string>();
    const twins: string[] = [];
    const keys = (t: Tool) => {
      const out: string[] = [];
      if (t.winget) out.push(`winget:${String(t.winget).toLowerCase()}`);
      if (typeof t.cmd === "string" && t.cmd) out.push(`cmd:${t.cmd.toLowerCase()}`);
      const dist = t.pipDist || t.pip;
      if (typeof dist === "string" && dist) out.push(`pip:${dist.toLowerCase()}`);
      return out;
    };
    for (const tool of toolchain.TOOLS) {
      for (const key of keys(tool)) {
        if (seen.has(key)) twins.push(`${key} ${seen.get(key)} | ${tool.id}`);
        else seen.set(key, tool.id);
      }
    }
    // Shared on purpose: `pip` runs as `python -m pip` (python3 off Windows); the YAML engine is PyYAML; the two CUDA ONNX rows are one
    // wheel per CUDA line; Docker Compose comes with Docker; the CUDA libraries and cuDNN are one wheel set.
    expect(twins.sort()).toEqual(
      [
        "cmd:docker Docker Desktop | Docker Compose",
        `cmd:${process.platform === "win32" ? "python" : "python3"} Python | pip`,
        "pip:nvidia-cudnn-cu12 CUDA runtime libraries | cuDNN",
        "pip:onnxruntime-gpu ONNX Runtime (GPU) | ONNX Runtime (GPU, CUDA 12)",
        "pip:pyyaml PyYAML (YAML) | YAML workflow engine",
      ].sort(),
    );
  });
});

describe("Tectonic and ExifTool", () => {
  it("Tectonic installs from the digest-checked GitHub release, not by hand", () => {
    toolchain.syncExtensions("");
    const tectonic = toolchain.toolById("Tectonic")!;
    expect(String(tectonic["manual"])).not.toMatch(/put tectonic\.exe on PATH/i);
    const sha = "f".repeat(64);
    const road = toolchain.withToolkitPin(tectonic, {
      ok: true,
      url: "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip",
      sha256: sha,
      version: "0.17.0",
    });
    expect(road["installerUrl"]).toContain("tectonic-0.17.0-x86_64-pc-windows-msvc.zip");
    expect(road["sha256"]).toBe(sha);
    expect(road["archiveBin"]).toBe("tectonic.exe");
  });

  it("the ExifTool winget fallback is the plain package id", () => {
    const kit = readFileSync(path.join(root, "config/agent-toolkit.json"), "utf8");
    expect(kit).not.toContain("(id unverified)");
    expect(kit).toContain('"ref": "OliverBetz.ExifTool"');
  });
});

describe("hardware rows read this PC honestly", () => {
  const pnp = JSON.stringify([
    {
      name: "AMD Radeon RX 7800 XT",
      manufacturer: "Advanced Micro Devices, Inc.",
      deviceId: "PCI\\VEN_1002&DEV_747E",
      driverVersion: "32.0.21025.10016",
      deviceClass: "DISPLAY",
    },
    {
      name: "Intel(R) AI Boost",
      manufacturer: "Intel Corporation",
      deviceId: "PCI\\VEN_8086&DEV_7D1D",
      driverVersion: "32.0.100.3104",
      deviceClass: "NEURALPROCESSORS",
    },
    {
      name: "NVIDIA GeForce RTX 4070",
      manufacturer: "NVIDIA",
      deviceId: "PCI\\VEN_10DE&DEV_2786",
      driverVersion: "32.0.15.8097",
      deviceClass: "DISPLAY",
    },
  ]);

  it("the driver list names each vendor's display and NPU driver in its own version form", () => {
    const list = gpuDriver.driversFromPnp(pnp);
    expect(gpuDriver.driverOf(list, "amd", "display")?.version).toBe("32.0.21025.10016");
    expect(gpuDriver.driverOf(list, "intel", "npu")?.version).toBe("32.0.100.3104");
    expect(gpuDriver.driverOf(list, "nvidia", "display")?.version).toBe("580.97");
    expect(gpuDriver.driverOf(list, "intel", "display")).toBeNull();
    expect(gpuDriver.driversFromPnp("not json")).toEqual([]);
  });

  it("the driver rows are installed only where that hardware has a driver, and never off Windows", async () => {
    const run = async () => pnp;
    expect(
      await toolchain.detectDriverRow("amd", "display", { platform: "win32", run }),
    ).toMatchObject({
      installed: true,
      version: "32.0.21025.10016",
    });
    expect(
      await toolchain.detectDriverRow("intel", "display", { platform: "win32", run }),
    ).toMatchObject({
      installed: false,
    });
    expect(await toolchain.detectDriverRow("amd", "display", { platform: "linux", run })).toEqual({
      installed: false,
    });
    for (const id of ["AMD Graphics Driver", "Intel Graphics Driver", "Intel NPU Driver"]) {
      const row = toolchain.toolById(id)!;
      expect(row, id).toBeTruthy();
      // Notify only: no package manager, no installer, no uninstall.
      expect(row.winget || row.pip || row.npm || row.installerUrl, id).toBeFalsy();
      expect(row.noUninstall, id).toBe(true);
      expect(String(row.url), id).toMatch(/^https:\/\/www\.(amd|intel)\.com\//);
    }
  });

  it("a driver query that gave no answer reads as not read, never as a missing driver", async () => {
    // The script always prints a JSON array (`-InputObject`), so "[]" is "no such device" and empty text is a failure.
    expect(gpuDriver.PNP_DRIVER_SCRIPT).toMatch(/ConvertTo-Json -Compress -InputObject @\(/);
    expect(gpuDriver.pnpAnswered("[]")).toBe(true);
    expect(gpuDriver.pnpAnswered(pnp)).toBe(true);
    for (const bad of [null, undefined, "", "   ", "Get-CimInstance : Access denied", "null", "42"])
      expect(gpuDriver.pnpAnswered(bad), String(bad)).toBe(false);
    for (const answer of [null, "", "Get-CimInstance : Invalid class"]) {
      const row = await toolchain.detectDriverRow("amd", "display", {
        platform: "win32",
        run: async () => answer,
      });
      expect(row, String(answer)).toMatchObject({ installed: false, status: "Error" });
      expect(row.note).toMatch(/could not be read/);
    }
    // A real answer with no AMD device is the honest "Missing".
    expect(
      await toolchain.detectDriverRow("amd", "display", {
        platform: "win32",
        run: async () => "[]",
      }),
    ).toEqual({ installed: false, status: "Missing" });
  });

  it("the HIP SDK (ROCm on Windows) is found by HIP_PATH or the newest Program Files folder", () => {
    const exists = (f: string) =>
      f === "C:\\Program Files\\AMD\\ROCm\\6.4\\bin\\hipInfo.exe" ||
      f === "D:\\HIP\\7.1\\bin\\hipInfo.exe";
    const readdir = (d: string) => (d === "C:\\Program Files\\AMD\\ROCm" ? ["6.2", "6.4"] : []);
    expect(
      toolchain.detectHipSdk({ env: { ProgramFiles: "C:\\Program Files" }, exists, readdir }),
    ).toMatchObject({
      installed: true,
      version: "6.4",
    });
    expect(
      toolchain.detectHipSdk({
        env: { HIP_PATH: "D:\\HIP\\7.1\\", ProgramFiles: "C:\\Program Files" },
        exists,
        readdir,
      }),
    ).toMatchObject({ installed: true, version: "7.1" });
    expect(
      toolchain.detectHipSdk({ env: {}, exists: () => false, readdir: () => [] }).installed,
    ).toBe(false);
    const rocm = toolchain.toolById("AMD ROCm")!;
    expect(rocm.requirements).toMatchObject({ gpu: "amd" });
    if (process.platform !== "win32") expect(rocm.cmd).toBe("rocminfo");
    else expect(typeof rocm.detect).toBe("function");
  });

  it("the fit says unsupported without that maker's hardware and limited when it is not measured", () => {
    const gpus = (vendor: string) => ({ gpus: [{ vendor }], sources: ["probe"] });
    expect(fit.classify({ requirements: { gpu: "amd" } }, gpus("nvidia")).state).toBe(
      "unsupported",
    );
    expect(fit.classify({ requirements: { gpu: "amd" } }, gpus("amd")).state).toBe("supported");
    expect(fit.classify({ requirements: { gpu: "intel" } }, {}).state).toBe("limited");
    const npu = (present: boolean, name: string | null) => ({ npuDevice: { present, name } });
    expect(
      fit.classify({ requirements: { npu: "intel" } }, npu(true, "Intel(R) AI Boost")).state,
    ).toBe("supported");
    expect(
      fit.classify({ requirements: { npu: "intel" } }, npu(true, "AMD IPU Device")).state,
    ).toBe("unsupported");
    expect(fit.classify({ requirements: { npu: "intel" } }, npu(false, null)).state).toBe(
      "unsupported",
    );
    // `npu: false` is the value before any probe answered: unknown, never "none".
    expect(fit.classify({ requirements: { npu: "intel" } }, { npu: false }).state).toBe("limited");
  });

  it("Windows ML is limited below Windows 11 24H2 and is never installed over FRIDAY's ONNX Runtime", () => {
    const row = toolchain.toolById("Windows ML (ONNX Runtime)")!;
    expect(row.pip).toBeUndefined();
    expect(row.pipDist).toBe("onnxruntime-windowsml");
    expect(row.latest).toEqual({ kind: "pypi", ref: "onnxruntime-windowsml" });
    const on = (build: number) =>
      fit.classify({ requirements: row.requirements }, { os: { build } });
    expect(on(22631).state).toBe("limited");
    expect(on(22631).reasons.map((r) => r.code)).toContain("os-build-limited");
    expect(on(26100).state).toBe("supported");
    expect(
      fit.classify({ requirements: { osBuildMin: 26100 } }, { os: { build: 22631 } }).state,
    ).toBe("unsupported");
    expect(String(toolchain.toolById("DirectML")!["notice"])).toMatch(/no new features/);
  });

  it("the NVIDIA row names the NVIDIA app, not the retired GeForce Experience as the way", () => {
    const manual = String(toolchain.toolById("NVIDIA Driver")!["manual"]);
    expect(manual).toMatch(/NVIDIA app/);
    expect(manual).not.toMatch(/install via GeForce Experience/);
  });
});

describe("archived and successor packages", () => {
  it("AutoGPTQ is never installed or updated again, names GPTQModel, and can still be removed", async () => {
    const row = toolchain.toolById("AutoGPTQ")!;
    expect(row.deprecated).toMatchObject({ successor: "GPTQModel" });
    expect(row.latest).toBeUndefined();
    for (const action of ["install", "update", "repair"]) {
      const events: Emitted[] = [];
      const out = await toolchain.runJob({ id: "AutoGPTQ", action }, (e) => events.push(e));
      expect(out, action).toMatchObject({ ok: false, manual: true, deprecated: true });
      expect(events.at(-1), action).toMatchObject({ phase: "Manual" });
    }
    expect(row.pip).toBe("auto-gptq");
  });
});

describe("Python past the traditional installer", () => {
  it("a series winget has no package for installs through the Python install manager with py install <series>", () => {
    const road = toolchain.pythonManagerRoad("3.16", "install")!;
    const script = road.cmd[1].at(-1)!;
    expect(road.cmd[0]).toBe("powershell");
    expect(script).toContain("--id 9NQ7512CXL7T --exact --source msstore");
    expect(script).toMatch(/py install 3\.16; exit \$LASTEXITCODE$/);
    expect(toolchain.pythonManagerRoad("3.16", "update")!.cmd[1].at(-1)).toContain(
      "py install --update 3.16",
    );
    expect(toolchain.pythonManagerRoad("3.16", "uninstall")).toBeNull();
    expect(toolchain.pythonManagerRoad("3.16; calc")).toBeNull();
    expect(toolchain.pythonSeriesOfWingetId("Python.Python.3.16")).toBe("3.16");
    expect(toolchain.pythonSeriesOfWingetId("Git.Git")).toBe("");
  });

  it("the catalog Python row takes that road for its own configured series", () => {
    const python = toolchain.toolById("Python")!;
    const series = toolchain.pythonSeriesOfWingetId(String(python.winget));
    expect(series).toMatch(/^3\.\d+$/);
    expect(python.wingetMissingRoad!("install")!.cmd[1].at(-1)).toContain(`py install ${series}`);
  });
});

describe("review: no wrong package, no wrong road", () => {
  it("rollback refuses rows whose package manager is not their update road", () => {
    const node = toolchain.toolById("Node.js LTS")!;
    const history = { [node.id]: { previous: "22.1.0", current: "22.2.0" } };
    expect(toolchain.rollbackTarget(node, "22.2.0", { history })).toMatchObject({ ok: false });
    const cuda = toolchain.TOOLS.find((t) => t["pipIndex"])!;
    const cudaHistory = { [cuda.id]: { previous: "2.5.0", current: "2.6.0" } };
    expect(toolchain.rollbackTarget(cuda, "2.6.0", { history: cudaHistory }).ok).toBe(false);
    const archived = toolchain.toolById("AutoGPTQ")!;
    const archivedHistory = { [archived.id]: { previous: "0.6.0", current: "0.7.1" } };
    expect(toolchain.rollbackTarget(archived, "0.7.1", { history: archivedHistory }).ok).toBe(
      false,
    );
  });

  it("a shortened winget Id that is the start of two known ids answers for neither", () => {
    const table = { "Microsoft.DotNet.DesktopRu…": "9.0.1" };
    const known = ["Microsoft.DotNet.DesktopRuntime.8", "Microsoft.DotNet.DesktopRuntime.9"];
    expect(vendor.wingetTableValue(table, known[0]!, known)).toBeUndefined();
    expect(vendor.wingetTableValue(table, known[1]!, known)).toBeUndefined();
    expect(vendor.wingetTableValue(table, known[1]!, [known[1]!])).toBe("9.0.1");
  });

  it("an owner's tool that is the same program as a built-in row is refused and not written", () => {
    const dir = tempRoot();
    const answer = toolchain.addExtension(dir, {
      id: "Review Twin Git",
      cmd: "reviewtwingit",
      winget: toolchain.toolById("Git")!.winget,
      url: "https://git-scm.com/",
    });
    expect(answer.ok).toBe(false);
    expect(answer.error).toMatch(/same program as the row "Git"/);
    expect(() =>
      readFileSync(path.join(dir, "config", "install-extensions.user.json"), "utf8"),
    ).toThrow();
  });
});
