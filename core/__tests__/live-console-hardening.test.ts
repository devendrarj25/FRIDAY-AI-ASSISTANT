/**
 * Console hardening: Ctrl+C is armed for every host (not only setup), a step that cannot be stopped is said so, the idle
 * clock is monotonic, a Windows process tree is read for CPU so a silent healthy step is not killed, the live line
 * fits a narrow console, `--log` forces log mode, and the activity wording does not blame the antivirus for a busy step.
 * Fake clocks, streams, pids and runners only: nothing here reads the real console, a real process tree or the date.
 */
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const ui: any = require_("../../scripts/live-console.cjs");
const activity: any = require_("../../electron/activity.cjs");
const withActivity: any = require_("../../scripts/with-activity.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const MIN = 60_000;

afterEach(() => vi.useRealTimers());

function fakeStream(columns = 100) {
  const out: string[] = [];
  return { isTTY: true, columns, out, write: (t: string) => void out.push(t) };
}

function tickClock(stepMs: number) {
  let ticks = 0;
  return { now: () => ticks * stepMs, tick: () => void (ticks += 1), ticks: () => ticks };
}

describe("Ctrl+C is armed for every host", () => {
  it("armCtrlC takes the step from FRIDAY_STEP, and says so only when there is one", () => {
    const run = (env: Record<string, string>) => {
      const proc = new EventEmitter() as EventEmitter & { stdin: Record<string, unknown> };
      proc.stdin = {};
      const out: string[] = [];
      const exits: number[] = [];
      const remove = ui.armCtrlC(env, {
        proc,
        stream: { isTTY: false, write: (t: string) => void out.push(t) },
        exit: (code: number) => exits.push(code),
        kill: () => {},
      });
      expect(proc.listenerCount("SIGINT")).toBe(1);
      proc.emit("SIGINT");
      remove();
      return { text: plain(out.join("")), exits };
    };
    const inSetup = run({ FRIDAY_STEP: "Step 4 of 11" });
    expect(inSetup.text).toContain("it continues at step 4");
    expect(inSetup.exits).toEqual([130]);
    // Doctor and the build have no step: the line must not send the owner to `npm run setup`.
    const alone = run({});
    expect(alone.text).toContain("Ctrl+C: stopped safely");
    expect(alone.text).not.toContain("npm run setup");
    expect(alone.exits).toEqual([130]);
  });

  it("erases the spinner row before it prints the line, so no frozen frame is left behind", () => {
    const proc = new EventEmitter() as EventEmitter & { stdin: Record<string, unknown> };
    proc.stdin = {};
    const out: string[] = [];
    ui.installTrapHandlers("3", {
      proc,
      stream: { isTTY: true, write: (t: string) => void out.push(t) },
      exit: () => {},
      kill: () => {},
    });
    proc.emit("SIGINT");
    const text = out.join("");
    expect(text.indexOf("\r\x1b[K")).toBeGreaterThan(-1);
    expect(text.indexOf("\r\x1b[K")).toBeLessThan(text.indexOf("Ctrl+C"));
  });
});

describe("a step that cannot be stopped", () => {
  it("is reported honestly (an elevated child survives taskkill) instead of starting the next source quietly", async () => {
    const stream = fakeStream();
    const clock = tickClock(100);
    const errors: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((text: string) => {
      errors.push(String(text));
      return true;
    }) as never);
    let seen: { kill: () => void } | null = null;
    const result = await ui.runLive({
      label: "elevated installer",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>{}, 1000)"],
      stream,
      env: { ...process.env },
      idleMs: 200,
      checkEveryMs: 10,
      graceMs: 40,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
      // A kill that does nothing: the way an unelevated taskkill treats an elevated tree.
      kill: (child: { kill: () => void }) => {
        seen = child;
      },
    });
    try {
      expect(result.status).toBe(124);
      expect(result.tripped).toBe("idle");
      expect(result.stillRunning).toBe(true);
      expect(plain(errors.join(""))).toContain("could not be stopped");
    } finally {
      spy.mockRestore();
      seen!.kill();
    }
  });

  it("does not say it when the kill worked", async () => {
    const stream = fakeStream();
    const clock = tickClock(100);
    const result = await ui.runLive({
      label: "plain step",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>{}, 1000)"],
      stream,
      env: { ...process.env },
      idleMs: 200,
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
    });
    expect(result.tripped).toBe("idle");
    expect(result.stillRunning).toBeFalsy();
    expect(plain(stream.out.join(""))).not.toContain("could not be stopped");
  });
});

describe("the idle clock", () => {
  it("is monotonic: a jump of the wall clock neither trips nor hides a limit", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const dog = new ui.Watchdog({ idleMs: 90_000 });
    vi.setSystemTime(new Date("2026-01-01T05:00:00Z"));
    expect(dog.check()).toBeNull();
  });
});

describe("a Windows step that is silent but busy", () => {
  const csv = [
    '"ProcessId","ParentProcessId","KernelModeTime","UserModeTime"',
    '"4","0","0","0"',
    '"100","4","10000000","20000000"',
    '"101","100","5000000","5000000"',
    '"102","101","0","10000000"',
    '"200","4","99999999","99999999"',
  ].join("\r\n");

  it("reads the process table and adds the CPU of the command and everything it started (100 ns units to ms)", () => {
    const rows = ui.parseProcessCsv(csv);
    expect(rows).toHaveLength(5);
    expect(ui.treeCpuMs(rows, 100)).toBe((1 + 2 + 0.5 + 0.5 + 1) * 1000);
    expect(ui.treeCpuMs(rows, 999)).toBeNull();
    expect(ui.parseProcessCsv("")).toEqual([]);
    expect(ui.parseProcessCsv("garbage")).toEqual([]);
  });

  it("samples at most once per interval, answers from the last reading and never throws", async () => {
    let now = 0;
    const calls: number[] = [];
    let answer: string | null = csv;
    const sampler = ui.createTreeCpuSampler({
      now: () => now,
      everyMs: 10_000,
      run: (done: (text: string | null) => void) => {
        calls.push(now);
        done(answer);
      },
    });
    // The first call starts a reading; the answer arrives for the next call.
    expect(sampler.read(100)).toBeNull();
    expect(sampler.read(100)).toBe(5000);
    now = 5_000;
    sampler.read(100);
    expect(calls).toEqual([0]);
    now = 10_000;
    sampler.read(100);
    expect(calls).toEqual([0, 10_000]);
    // A failed reading keeps the last good number.
    answer = null;
    now = 20_000;
    sampler.read(100);
    expect(sampler.read(100)).toBe(5000);
  });

  it("defaultCpuMs asks the sampler on win32 and has no reading on a platform that cannot say", () => {
    const sampler = { read: (pid: number) => pid * 2 };
    expect(ui.defaultCpuMs(21, { platform: "win32", sampler })).toBe(42);
    expect(ui.defaultCpuMs(21, { platform: "darwin", sampler })).toBeNull();
  });

  it("a step with a named limit and no CPU reading at all waits 10 minutes, not 90 s, before it is called idle", async () => {
    const clock = tickClock(20_000);
    const result = await ui.runLive({
      label: "pip with no cpu reading",
      limit: "pip",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>{}, 1000)"],
      stream: fakeStream(),
      env: { ...process.env },
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
    });
    expect(result.tripped).toBe("idle");
    // 20 s per check: 90 s would trip at the fifth check, 10 min at the thirtieth.
    expect(clock.ticks()).toBe(600_000 / 20_000);
    expect(ui.STEP_LIMITS.pip.idleMs).toBe(90_000);
  });

  it("an explicit idle limit is still obeyed with no reading (the callers that ask for one)", () => {
    expect(ui.idleWithoutCpu(90_000, { fromKind: false })).toBe(90_000);
    expect(ui.idleWithoutCpu(90_000, { fromKind: true })).toBe(10 * MIN);
    expect(ui.idleWithoutCpu(null, { fromKind: true })).toBeNull();
    expect(ui.idleWithoutCpu(15 * MIN, { fromKind: true })).toBe(15 * MIN);
  });
});

describe("the live line on a narrow console", () => {
  it("never draws more columns than the console has, down to 20", () => {
    for (const columns of [20, 24, 33, 40]) {
      const stream = fakeStream(columns);
      const live = new ui.LiveLine({
        stream,
        frames: ["|"],
        now: () => 0,
        boardActive: () => false,
      });
      live.start("Ollama + llama.cpp + Hugging Face");
      live.setDetail("12 MB / 95 MB · 4.1 MB/s");
      live.draw();
      const drawn = plain(stream.out[stream.out.length - 1]!.replace("\r\x1b[K", ""));
      expect(table.displayWidth(drawn), `${columns} columns`).toBeLessThanOrEqual(columns - 1);
      live.stop();
    }
  });
});

describe("the mode of the host", () => {
  it("--log forces plain log lines even on a real console", () => {
    expect(ui.hostMode({ tty: true, colorOk: true, options: ["--label", "x"] })).toBe("live");
    expect(ui.hostMode({ tty: true, colorOk: true, options: ["--log"] })).toBe("log");
    expect(ui.hostMode({ tty: false, colorOk: true, options: [] })).toBe("log");
    expect(ui.hostMode({ tty: true, colorOk: false, options: [] })).toBe("log");
  });
});

describe("what a quiet step is believed to be doing", () => {
  it("a step that burns CPU is not blamed on the antivirus: it says what is known", () => {
    const base = { recentBytes: 0, sinceGrowthMs: 45_000, sinceOutputMs: null, watching: true };
    expect(activity.activityCause({ ...base, cpuBusy: false })).toBe("waiting for antivirus?");
    expect(activity.activityCause(base)).toBe("waiting for antivirus?");
    expect(activity.activityCause({ ...base, cpuBusy: true })).toBe("no disk growth for 45 s");
    expect(activity.activityCause({ ...base, sinceGrowthMs: 10_000, cpuBusy: true })).toBe("");
  });

  it("the ticker asks the step whether it is busy", () => {
    let now = 0;
    const lines: string[] = [];
    let timer: (() => void) | null = null;
    const ticker = activity.startTicker({
      label: "pip",
      watch: ["x"],
      first: 1,
      every: 1,
      now: () => now,
      size: () => 0,
      cause: "stall",
      cpuBusy: () => true,
      boardActive: () => false,
      setTimer: (fn: () => void) => {
        timer = fn;
        return { unref() {} };
      },
      clearTimer: () => {},
      write: (_line: string, text: string) => void lines.push(text),
    });
    now = 31_000;
    timer!();
    ticker.stop();
    expect(lines[0]).toContain("no disk growth for 31 s");
    expect(lines[0]).not.toContain("antivirus");
  });
});

describe("the ticker process does not outlive its parent", () => {
  it("parentAlive is false once the pid is gone, true while it answers, and an EPERM still means alive", () => {
    const gone = () => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    };
    const denied = () => {
      throw Object.assign(new Error("not allowed"), { code: "EPERM" });
    };
    expect(withActivity.parentAlive(4321, () => true)).toBe(true);
    expect(withActivity.parentAlive(4321, gone)).toBe(false);
    expect(withActivity.parentAlive(4321, denied)).toBe(true);
    expect(withActivity.parentAlive(0, gone)).toBe(true);
  });
});
