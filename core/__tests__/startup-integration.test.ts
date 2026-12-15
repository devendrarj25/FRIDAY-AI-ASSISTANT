import { createRequire } from "node:module";
import fs, { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);

const read = (file: string) => readFileSync(resolve(__dirname, "../..", file), "utf8");

describe("start-up round: contracts between the main process and the page", () => {
  it("the Doctor shows the window graphics row and its fix retries the card", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("graphicsDoctorRow()");
    expect(main).toMatch(/id: "graphics"[\s\S]*?fixable: faulted/);
    expect(main).toMatch(/String\(id\) === "graphics"\s*\?\s*retryGpuNow\(\)/);
    expect(main).toContain('ipcMain.handle("gpu:retry", () => retryGpuNow())');
  });

  it("the page shows one non-blocking background start-up line from the boot progress counters", () => {
    const note = read("src/components/friday/BackgroundStartupNote.tsx");
    expect(note).toContain("backgroundDone");
    expect(note).toContain("pointer-events-none");
    expect(read("src/components/friday/AppShell.tsx")).toContain("<BackgroundStartupNote />");
  });
});

describe("readDiskState batching", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("sends the reads of one tick as one state:getMany call and falls back to state:get when it fails", async () => {
    const getStateMany = vi.fn(async (names: string[]) =>
      Object.fromEntries(names.map((n) => [n, { n }])),
    );
    const getState = vi.fn(async (n: string) => ({ single: n }));
    vi.stubGlobal("window", { friday: { getState, getStateMany }, localStorage: {} });
    vi.resetModules();
    const { readDiskState } = await import("../../src/lib/friday/persist");
    const [a, b] = await Promise.all([readDiskState("a"), readDiskState("b")]);
    expect(getStateMany).toHaveBeenCalledTimes(1);
    expect(getStateMany).toHaveBeenCalledWith(["a", "b"]);
    expect(a).toEqual({ n: "a" });
    expect(b).toEqual({ n: "b" });
    expect(getState).not.toHaveBeenCalled();

    getStateMany.mockRejectedValueOnce(new Error("old shell"));
    const [c, d] = await Promise.all([readDiskState("c"), readDiskState("d")]);
    expect(c).toEqual({ single: "c" });
    expect(d).toEqual({ single: "d" });
  });
});

describe("the boot timeline of one start", () => {
  const trace = require_("../../electron/startup-trace.cjs") as {
    TIMELINE_FILE: string;
    createTimelineWriter: (o: { file: string; collect: () => Record<string, unknown> }) => {
      commit: () => Promise<unknown[] | null>;
      written: boolean;
    };
    readTimeline: (file: string) => Promise<Array<{ spanMs: number }>>;
  };
  const diagnostics = require_("../../electron/diagnostics.cjs") as {
    startupRow: (
      starts: unknown[],
      file?: string,
    ) => {
      id: string;
      label: string;
      group: string;
      status: string;
      detail: string;
      fixable: boolean;
    };
    runDiagnostics: (
      ctx: Record<string, unknown>,
    ) => Promise<{ checks: Array<{ id: string; label: string; status: string; detail: string }> }>;
  };
  const folders: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), "friday-timeline-"));
    folders.push(dir);
    return dir;
  };
  afterEach(() => {
    while (folders.length) rmSync(folders.pop()!, TEMP_RM_OPTIONS);
  });

  it("is collected and written once per start, however often FRIDAY ready is reported", async () => {
    const file = join(temp(), "logs", trace.TIMELINE_FILE);
    let collected = 0;
    const writer = trace.createTimelineWriter({
      file,
      collect: () => {
        collected += 1;
        return { startedAt: 1_700_000_000_000, milestones: [{ name: "interactive", ms: 3100 }] };
      },
    });
    expect(writer.written).toBe(false);
    await Promise.all([writer.commit(), writer.commit()]);
    await writer.commit();
    expect(writer.written).toBe(true);
    expect(collected).toBe(1);
    expect(await trace.readTimeline(file)).toHaveLength(1);
  });

  it("stays silent when collecting fails: a start never breaks on its own evidence", async () => {
    const writer = trace.createTimelineWriter({
      file: join(temp(), "boot-timeline.json"),
      collect: () => {
        throw new Error("no data");
      },
    });
    expect(await writer.commit()).toBeNull();
  });

  it("shows in the Doctor as one informational Start-up row that names the last start and never raises anything", async () => {
    const empty = diagnostics.startupRow([]);
    expect(empty).toMatchObject({
      id: "startup-timeline",
      label: "Start-up",
      status: "Ready",
      fixable: false,
    });
    expect(empty.detail).toContain("boot-timeline.json");
    const row = diagnostics.startupRow(
      [
        { spanMs: 9000, steps: [], stalls: [], cold: {} },
        {
          spanMs: 4200,
          steps: [
            { label: "Starting services", ms: 1500 },
            { label: "Loading plugins", ms: 300 },
          ],
          stalls: [{ kind: "ipc", ms: 920, phase: "self:index", label: "self:index" }],
          cold: { firstRun: true, noCache: false },
        },
      ],
      "boot-timeline.json",
    );
    expect(row.status).toBe("Ready");
    expect(row.detail).toContain("last start took 4.2 s");
    expect(row.detail).toContain("slowest step Starting services, 1.5 s");
    expect(row.detail).toContain("worst stall self:index, 920 ms");
    expect(row.detail).toContain("cold: firstRun");
    expect(row.detail).not.toContain("noCache");
    expect(row.detail).toContain("Last 2 starts: typical 9.0 s, slowest 9.0 s");
  });

  it("is read by the Doctor scan from <root>/logs", async () => {
    const root = temp();
    const file = join(root, "logs", trace.TIMELINE_FILE);
    await trace
      .createTimelineWriter({
        file,
        collect: () => ({
          startedAt: 1_700_000_000_000,
          milestones: [{ name: "interactive", ms: 2500 }],
        }),
      })
      .commit();
    const { checks } = await diagnostics.runDiagnostics({ root, userData: temp() });
    const row = checks.find((check) => check.id === "startup-timeline");
    expect(row).toMatchObject({ label: "Start-up", status: "Ready" });
    expect(row?.detail).toContain("last start took 2.5 s");
  });
});

describe("the boot timeline is written from the main process", () => {
  const main = read("electron/main.cjs");
  const trace = require_("../../electron/startup-trace.cjs") as {
    TIMELINE_FILE: string;
    readTimeline: (file: string) => Promise<Array<Record<string, any>>>;
  };
  const folders: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), "friday-main-timeline-"));
    folders.push(dir);
    return dir;
  };
  afterEach(() => {
    while (folders.length) rmSync(folders.pop()!, TEMP_RM_OPTIONS);
  });

  /** One top-level function of main.cjs, run in a bare context with only the names it is given. */
  function lift(name: string, scope: Record<string, unknown>) {
    const at = main.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
    expect(at, `${name} is declared in main.cjs`).toBeGreaterThan(0);
    const end = main.indexOf("\n}\n", at);
    const context = vm.createContext({ ...scope });
    vm.runInContext(`${main.slice(at, end + 2)}\nthis.${name} = ${name};`, context);
    return (context as Record<string, any>)[name];
  }

  it("commits once, only when FRIDAY is ready and the window is interactive, and never for a test run", () => {
    const body = main.slice(main.indexOf("function commitBootTimeline()"));
    const commit = body.slice(0, body.indexOf("\n}\n"));
    expect(commit).toContain("bootTimelineCommitted || !fridayReadyFlag");
    expect(commit).toContain('row.name === "interactive"');
    expect(commit).toContain('process.env.FRIDAY_READINESS === "1"');
    expect(commit).toContain("process.env.FRIDAY_BOOT_SELFTEST");
    expect(commit.indexOf("bootTimelineCommitted = true")).toBeGreaterThan(
      commit.indexOf("FRIDAY_BOOT_SELFTEST"),
    );
    // The folder first, the user-data one before any folder is chosen: the Doctor reads both.
    expect(commit).toContain('getWorkspaceRoot() || app.getPath("userData")');
    expect(commit).toContain('path.join(base, "logs", startupTrace.TIMELINE_FILE)');
    for (const field of [
      "startedAt: bootTracker.startedAt",
      "version: productVersion()",
      "tier: scheduler.tier()",
      "milestones: scheduler.timeline()",
      "steps: timelineSteps()",
      "stalls: stallJournal.shared.worstRows()",
      "cold,",
    ]) {
      expect(commit).toContain(field);
    }
    // Both ends of the start call it: whichever of "FRIDAY ready" and "interactive" comes last writes the row.
    expect(main.match(/commitBootTimeline\(\);/g)).toHaveLength(2);
    const ready = main.slice(main.indexOf('if (label === "FRIDAY ready") {'));
    expect(ready.slice(0, ready.indexOf("\n  }\n"))).toContain("commitBootTimeline();");
    expect(main).toMatch(/noteStartup\("interactive"\);\s+commitBootTimeline\(\);/);
    expect(main).toContain('noteStartup("friday-ready");');
  });

  it("reads the cold flags before the window opens, so what is written is what the start found", () => {
    const find = main.indexOf("bootTimelineCold = readColdFlags(root,");
    expect(find).toBeGreaterThan(main.indexOf("const root = await resolveWorkspaceRoot();"));
    expect(find).toBeLessThan(main.indexOf("createWindow();", find));
    expect(main).toContain("bootPlanState && bootPlanState.mode");
  });

  it("reports a flag only where it could be read, as plain booleans", async () => {
    const root = temp();
    const userData = temp();
    const readColdFlags = lift("readColdFlags", {
      fs,
      path,
      app: { getPath: () => userData },
    });
    // Nothing exists yet: a first start with no cache and no index.
    expect(await readColdFlags(root, "first-run")).toEqual({
      firstRun: true,
      noCodeCache: true,
      noIndex: true,
    });
    fs.mkdirSync(path.join(userData, "Code Cache", "js"), { recursive: true });
    fs.writeFileSync(path.join(userData, "Code Cache", "js", "a_0"), "x");
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(path.join(root, "database", "architecture-index.json"), "{}");
    expect(await readColdFlags(root, "start")).toEqual({
      firstRun: false,
      noCodeCache: false,
      noIndex: false,
    });
    // No folder chosen yet: the index flag is left out, not guessed.
    expect(await readColdFlags(null, "start")).toEqual({ firstRun: false, noCodeCache: false });
  });

  it("keeps one row per boot step and adds the kernel start steps with their own durations", async () => {
    const steps = [
      { label: "Starting services", status: "running", detail: "waiting", ms: undefined },
      { label: "Detecting installation", status: "ok", detail: "C:\\Users\\me\\FRIDAY", ms: 40 },
      { label: "Starting services", status: "ok", detail: "answered", ms: 5200 },
      { label: "Activating plugins", status: "running", detail: "" },
    ];
    const timelineSteps = lift("timelineSteps", {
      bootSteps: steps,
      kernelStartSteps: {
        snapshot: () => [
          { id: "python", label: "Locating Python", state: "done", ms: 300 },
          { id: "spawned", label: "Python started", state: "done", ms: 0 },
          { id: "import", label: "Importing the AI service", state: "done", ms: 4100 },
          { id: "health", label: "Waiting for /health", state: "running", ms: 90 },
        ],
      },
    });
    const rows = timelineSteps() as Array<{ label: string; status: string; ms?: number }>;
    expect(rows.map((row) => `${row.label}:${row.status}`)).toEqual([
      "Detecting installation:ok",
      "Starting services:ok",
      "Activating plugins:running",
      "Services python:ok",
      "Services spawned:ok",
      "Services import:ok",
    ]);
    // What the file keeps of them: names, statuses and milliseconds, and no detail text.
    const row = (
      require_("../../electron/startup-trace.cjs") as {
        buildRecord: (input: unknown) => { steps: Array<{ label: string }> };
      }
    ).buildRecord({ steps: rows });
    expect(row.steps.find((step) => step.label === "Services import")).toEqual({
      label: "Services import",
      status: "ok",
      ms: 4100,
    });
    expect(JSON.stringify(row)).not.toContain("Users");
  });

  it("writes the row the Doctor reads, through the collector main hands the writer", async () => {
    const root = temp();
    const file = join(root, "logs", trace.TIMELINE_FILE);
    await (
      require_("../../electron/startup-trace.cjs") as {
        createTimelineWriter: (o: unknown) => { commit: () => Promise<unknown> };
      }
    )
      .createTimelineWriter({
        file,
        collect: () => ({
          startedAt: 1_700_000_000_000,
          version: "1.2.5.8",
          tier: "T1",
          milestones: [
            { name: "window-shown", ms: 1400 },
            { name: "friday-ready", ms: 5100 },
            { name: "interactive", ms: 3100 },
          ],
          steps: [{ label: "Services import", status: "ok", ms: 4100 }],
          stalls: [{ kind: "ipc", ms: 600, phase: "self:index", label: "self:index" }],
          cold: { firstRun: false, noCodeCache: true },
        }),
      })
      .commit();
    const [start] = await trace.readTimeline(file);
    expect(start).toMatchObject({ tier: "T1", spanMs: 5100, cold: { noCodeCache: true } });
    const { checks } = await (
      require_("../../electron/diagnostics.cjs") as {
        runDiagnostics: (
          ctx: unknown,
        ) => Promise<{ checks: Array<{ id: string; detail: string }> }>;
      }
    ).runDiagnostics({ root, userData: temp() });
    const doctor = checks.find((check) => check.id === "startup-timeline");
    expect(doctor?.detail).toContain("last start took 5.1 s");
    expect(doctor?.detail).toContain("slowest step Services import, 4.1 s");
    expect(doctor?.detail).toContain("cold: noCodeCache");
  });
});
