/**
 * The one owner of the work a toolkit leaves running (electron/toolkit-jobs.cjs): timers, alarms, a stopwatch, a
 * recording, a download, the keep-awake hold. Stop everything ends every one of them and refuses new ones, and so does
 * quitting FRIDAY; the main process wires both (a source contract below).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
type Job = {
  id: string;
  toolkitId: string;
  kind: string;
  label: string;
  startedAt: number;
  meta: Record<string, unknown>;
};
type Jobs = {
  configure: (opts: { isHalted?: () => boolean; onChange?: (jobs: Job[]) => void }) => Jobs;
  start: (job: Record<string, unknown>) => string;
  list: () => Job[];
  get: (id: string) => Job | null;
  update: (id: string, meta: Record<string, unknown>) => boolean;
  end: (id: string) => boolean;
  stop: (id: string, reason?: string) => boolean;
  stopAll: (reason?: string) => number;
};
const mod = require_("../../electron/toolkit-jobs.cjs") as Jobs & {
  createJobs: (opts?: Record<string, unknown>) => Jobs;
  KINDS: readonly string[];
};

describe("toolkit jobs", () => {
  it("starts, lists, updates and stops a job; the stop function runs once", () => {
    const changes: number[] = [];
    const jobs = mod.createJobs({ onChange: (list: Job[]) => changes.push(list.length) });
    const stops: string[] = [];
    const id = jobs.start({
      toolkitId: "tools/time/timers",
      kind: "timer",
      label: "Tea, 5 min",
      stop: (reason: string) => stops.push(reason),
      meta: { endsAt: 123 },
    });
    expect(jobs.list()).toEqual([
      expect.objectContaining({
        id,
        toolkitId: "tools/time/timers",
        kind: "timer",
        label: "Tea, 5 min",
        meta: { endsAt: 123 },
      }),
    ]);
    // The list never hands out the stop function.
    expect(Object.keys(jobs.list()[0]!)).not.toContain("stop");
    expect(jobs.update(id, { left: 60 })).toBe(true);
    expect(jobs.get(id)!.meta).toEqual({ endsAt: 123, left: 60 });
    expect(jobs.stop(id, "owner")).toBe(true);
    expect(jobs.stop(id, "owner")).toBe(false);
    expect(stops).toEqual(["owner"]);
    expect(jobs.list()).toEqual([]);
    expect(changes).toEqual([1, 1, 0]);
  });

  it("stopAll('halted') stops every kind at once", () => {
    const jobs = mod.createJobs();
    const stopped: string[] = [];
    expect([...mod.KINDS].sort()).toEqual(
      [
        "alarm",
        "download",
        "keep-awake",
        "media",
        "recording",
        "setup",
        "share",
        "stopwatch",
        "timer",
        "work",
      ].sort(),
    );
    for (const kind of mod.KINDS)
      jobs.start({
        toolkitId: "tools/x/y",
        kind,
        label: kind,
        stop: (reason: string) => stopped.push(`${kind}:${reason}`),
      });
    expect(jobs.list()).toHaveLength(mod.KINDS.length);
    expect(jobs.stopAll("halted")).toBe(mod.KINDS.length);
    expect(stopped.sort()).toEqual(mod.KINDS.map((kind) => `${kind}:halted`).sort());
    expect(jobs.list()).toEqual([]);
    expect(jobs.stopAll("halted")).toBe(0);
  });

  it("refuses a new job while Stop everything is on, and when the halt state cannot be read", () => {
    let halted = true;
    const jobs = mod.createJobs({ isHalted: () => halted });
    const start = () => jobs.start({ kind: "recording", label: "Screen", stop: () => {} });
    expect(start).toThrow(/Stop everything is on/);
    try {
      start();
    } catch (error) {
      expect((error as { code?: string }).code).toBe("HALTED");
    }
    halted = false;
    expect(typeof start()).toBe("string");
    const broken = mod.createJobs({
      isHalted: () => {
        throw new Error("unreadable");
      },
    });
    expect(() => broken.start({ kind: "timer", stop: () => {} })).toThrow(/Stop everything/);
  });

  it("refuses an unknown kind or a job without a stop, and never lets a failing stop keep a job", () => {
    const jobs = mod.createJobs();
    expect(() => jobs.start({ kind: "miner", stop: () => {} })).toThrow(/Unknown job kind/);
    expect(() => jobs.start({ kind: "timer" })).toThrow(/stop function/);
    const id = jobs.start({
      kind: "download",
      stop: () => {
        throw new Error("boom");
      },
    });
    expect(jobs.stop(id)).toBe(true);
    jobs.start({ kind: "download", stop: () => Promise.reject(new Error("late")) });
    expect(jobs.stopAll("quit")).toBe(1);
    expect(jobs.list()).toEqual([]);
  });

  it("removes a job that finished on its own without calling its stop", () => {
    const jobs = mod.createJobs();
    let called = false;
    const id = jobs.start({ kind: "alarm", stop: () => (called = true) });
    expect(jobs.end(id)).toBe(true);
    expect(called).toBe(false);
    expect(jobs.end(id)).toBe(false);
  });
});

describe("main wires Stop everything and quit to the jobs", () => {
  const main = fs.readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
  const slice = (from: string, to: string) => {
    const start = main.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf(to, start));
  };

  it("stops every job on the Stop everything halt path", () => {
    const halt = slice('ipcMain.on("autonomy:halt-sync"', "\n});");
    expect(halt).toContain('if (halted === true) stopToolkitJobs("halted");');
    expect(slice("function stopToolkitJobs(reason)", "\n}\n")).toContain(
      'require("./toolkit-jobs.cjs").stopAll(reason)',
    );
  });

  it("stops every job when FRIDAY quits or restarts", () => {
    expect(slice('app.on("before-quit"', "\n});")).toContain('stopToolkitJobs("quit");');
    expect(slice("appLifecycle.setQuitting(true);", "\n});")).toContain('stopToolkitJobs("quit");');
  });

  it("refuses new jobs while halted and tells the page about every change", () => {
    const wire = slice("function wireToolkitJobs()", "\n}\n");
    expect(wire).toContain("isHalted: () => ownerAutonomyState().halted === true");
    expect(wire).toContain('send("toolpacks:jobs-changed", { jobs })');
    const preload = fs.readFileSync(path.join(process.cwd(), "electron/preload.cjs"), "utf8");
    for (const channel of ["toolpacks:jobs", "toolpacks:jobs-stop", "toolpacks:jobs-changed"])
      expect(preload).toContain(`"${channel}"`);
  });
});
