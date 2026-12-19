/**
 * A step never hangs the console: no output, no growth and no CPU for the idle limit (or the hard limit) ends it, the
 * whole process tree is killed, a question that waits for a person is reported, stdin is closed, Ctrl+C stops safely,
 * and a step with no total shows a bouncing bar. Fake clocks, children and process objects only.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const ui = require_("../../scripts/live-console.cjs") as {
  Watchdog: new (o: Record<string, unknown>) => {
    touch: () => void;
    check: () => { kind: string; ms: number } | null;
  };
  STEP_LIMITS: Record<string, { idleMs: number | null; hardMs: number | null }>;
  limitsFor: (kind?: string) => { idleMs: number | null; hardMs: number | null };
  tripMessage: (t: { kind: string }, o: { idleMs: number; hardMs: number }) => string;
  killTree: (
    child: Record<string, unknown>,
    o: { platform: string; run: (...a: unknown[]) => unknown },
  ) => boolean;
  detectPrompt: (text: string) => boolean;
  installTrapHandlers: (step: string | number, o: Record<string, unknown>) => () => void;
  LIVE_CHILDREN: Set<unknown>;
  PROTECTED_CHILDREN: Set<unknown>;
  LiveLine: new (o: Record<string, unknown>) => {
    start: (l: string) => void;
    setIndeterminate: (on?: boolean) => void;
    draw: () => void;
    stop: () => void;
    frame: () => string;
  };
  runLive: (o: Record<string, unknown>) => Promise<{
    status: number;
    ms: number;
    tripped: string | null;
  }>;
};
const bars = require_("../../scripts/console-bar.cjs") as {
  bounceStart: (tick: number, total: number, width: number) => number;
  plainBounceOf: (tick: number, total?: number, o?: { width?: number }) => string;
};
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const MIN = 60_000;

function fakeStream() {
  const out: string[] = [];
  return { isTTY: true, columns: 100, out, write: (t: string) => void out.push(t) };
}

describe("the limits of a step", () => {
  it("keep one table: idle 90 s for children, hard limits as data, no limit for a model download", () => {
    expect(ui.limitsFor().idleMs).toBe(90_000);
    expect(ui.limitsFor("npm-ci").hardMs).toBe(20 * MIN);
    expect(ui.limitsFor("electron").hardMs).toBe(10 * MIN);
    expect(ui.limitsFor("winget").hardMs).toBe(15 * MIN);
    expect(ui.limitsFor("pip").hardMs).toBe(30 * MIN);
    expect(ui.limitsFor("vendor-installer").hardMs).toBe(15 * MIN);
    expect(ui.limitsFor("ollama-install").hardMs).toBe(10 * MIN);
    expect(ui.limitsFor("model-download")).toEqual({ idleMs: null, hardMs: null });
    expect(ui.limitsFor("no-such-step")).toEqual(ui.STEP_LIMITS["default"]);
    expect(Object.isFrozen(ui.STEP_LIMITS)).toBe(true);
  });

  it("trips on 90 s without a sign of life and on the hard limit, and any sign of life resets the idle clock", () => {
    let now = 0;
    const dog = new ui.Watchdog({ idleMs: 90_000, hardMs: 20 * MIN, now: () => now });
    now = 89_000;
    expect(dog.check()).toBeNull();
    dog.touch();
    now = 170_000;
    expect(dog.check()).toBeNull();
    now = 180_000;
    expect(dog.check()).toMatchObject({ kind: "idle" });
    now = 20 * MIN;
    dog.touch();
    expect(dog.check()).toMatchObject({ kind: "hard" });
  });

  it("has no limit at all when both are null (a model download)", () => {
    let now = 0;
    const dog = new ui.Watchdog({ idleMs: null, hardMs: null, now: () => now });
    now = 10 * 60 * MIN;
    expect(dog.check()).toBeNull();
  });

  it("says why it stopped, in the words the caller reacts to", () => {
    const limits = { idleMs: 90_000, hardMs: 20 * MIN };
    expect(ui.tripMessage({ kind: "idle" }, limits)).toBe(
      "no progress for 90 s, trying next source",
    );
    expect(ui.tripMessage({ kind: "hard" }, limits)).toBe(
      "time limit of 20 min reached, trying next source",
    );
  });
});

describe("killing the whole tree", () => {
  it("runs taskkill /T /F on Windows while the parent lives, then child.kill", () => {
    const calls: unknown[][] = [];
    const killed: unknown[] = [];
    const child = {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      kill: (s?: string) => killed.push(s),
    };
    ui.killTree(child, { platform: "win32", run: (...a: unknown[]) => calls.push(a) });
    expect(calls[0]!.slice(0, 2)).toEqual(["taskkill", ["/pid", "4242", "/T", "/F"]]);
    expect(killed).toHaveLength(1);
  });

  it("skips taskkill when the parent is already gone, and still calls kill", () => {
    const calls: unknown[][] = [];
    let killed = 0;
    const child = { pid: 7, exitCode: 1, signalCode: null, kill: () => killed++ };
    ui.killTree(child, { platform: "win32", run: (...a: unknown[]) => calls.push(a) });
    expect(calls).toHaveLength(0);
    expect(killed).toBe(1);
  });

  it("takes the direct children first elsewhere, and survives a failing killer", () => {
    const calls: unknown[][] = [];
    const child = {
      pid: 9,
      exitCode: null,
      signalCode: null,
      kill: () => {
        throw new Error("gone");
      },
    };
    expect(
      ui.killTree(child, {
        platform: "linux",
        run: (...a: unknown[]) => {
          calls.push(a);
          throw new Error("no pkill");
        },
      }),
    ).toBe(true);
    expect(calls[0]![0]).toBe("pkill");
  });
});

describe("questions that wait for a person", () => {
  it("recognises [Y/n], a password prompt, press any key and Do you accept", () => {
    for (const text of [
      "Install the tool? [Y/n] ",
      "Proceed (y/N)",
      "Password: ",
      "Enter your password?",
      "Press any key to continue . . .",
      "Do you accept the licence terms",
    ]) {
      expect(ui.detectPrompt(text), text).toBe(true);
    }
    for (const text of ["downloading 40%", "password hashing finished", "", "ok done\nnext line"]) {
      expect(ui.detectPrompt(text), text).toBe(false);
    }
  });

  it("prints `waiting for input` once when a command asks, and its stdin is closed", async () => {
    const stream = fakeStream();
    const script =
      "process.stdin.on('end',()=>console.log('stdin closed')); process.stdin.resume(); process.stdout.write('Install it? [Y/n] '); setTimeout(()=>process.exit(0),700);";
    const result = await ui.runLive({
      label: "asks",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env },
      idleMs: null,
    });
    const text = plain(stream.out.join(""));
    expect(result.status).toBe(0);
    expect(text.match(/waiting for input/g)).toHaveLength(1);
    expect(text).toContain("stdin closed");
  });
});

/**
 * A clock the guard itself drives: every check of the step reads `cpu` once, and that reading moves the clock by
 * `stepMs`, so a limit trips after a fixed number of checks and never by how fast this machine runs the child.
 */
function tickClock(stepMs: number) {
  let ticks = 0;
  return {
    now: () => ticks * stepMs,
    tick: () => void (ticks += 1),
    ticks: () => ticks,
  };
}

describe("a step that makes no progress", () => {
  it("is stopped, reported and handed back to the caller with status 124", async () => {
    const stream = fakeStream();
    const killed: unknown[] = [];
    const clock = tickClock(100);
    const result = await ui.runLive({
      label: "silent step",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>{}, 1000)"],
      stream,
      env: { ...process.env },
      idleMs: 400,
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
      kill: (child: { kill: () => void }) => {
        killed.push(child);
        child.kill();
      },
    });
    expect(result.status).toBe(124);
    expect(result.tripped).toBe("idle");
    expect(killed).toHaveLength(1);
    // idleMs 400 at 100 per check: the fourth check trips it, not the third, not the fifth
    expect(clock.ticks()).toBe(4);
    expect(plain(stream.out.join(""))).toContain("× silent step  FAILED (exit 124)");
    expect(ui.LIVE_CHILDREN.size).toBe(0);
  });

  it("picks both limits from the table when only a kind is named, and stops no step that asked for none", async () => {
    const stream = fakeStream();
    // The clock leaps an hour per check: a step with no limit is still never stopped.
    const clock = tickClock(3_600_000);
    const quiet = await ui.runLive({
      label: "unlimited",
      cmd: process.execPath,
      args: ["-e", "setTimeout(()=>process.exit(0), 300)"],
      stream,
      env: { ...process.env },
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
    });
    expect(quiet).toMatchObject({ status: 0, tripped: null });
    const named = await ui.runLive({
      label: "named",
      limit: "model-download",
      cmd: process.execPath,
      args: ["-e", "setTimeout(()=>process.exit(0), 300)"],
      stream,
      env: { ...process.env },
    });
    expect(named.tripped).toBeNull();
  });

  it("is stopped at the hard limit even while it keeps printing", async () => {
    const stream = fakeStream();
    const clock = tickClock(100);
    const result = await ui.runLive({
      label: "chatty step",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>console.log('tick'), 20)"],
      stream,
      env: { ...process.env },
      idleMs: 60_000,
      hardMs: 500,
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return null;
      },
    });
    expect(result.tripped).toBe("hard");
    expect(result.status).toBe(124);
    expect(clock.ticks()).toBe(5);
  });

  it("counts CPU as a sign of life", async () => {
    const run = async (label: string, reading: (check: number) => number) => {
      const clock = tickClock(100);
      return ui.runLive({
        label,
        cmd: process.execPath,
        args: ["-e", "setTimeout(()=>process.exit(0), 300)"],
        stream: fakeStream(),
        env: { ...process.env },
        idleMs: 300,
        checkEveryMs: 10,
        now: clock.now,
        cpu: () => {
          clock.tick();
          return reading(clock.ticks());
        },
      });
    };
    // CPU time that keeps growing is a sign of life: the idle limit never trips, however many checks run.
    const busy = await run("computing", (check) => check * 100);
    expect(busy.tripped).toBeNull();
    expect(busy.status).toBe(0);
    // The same step with a frozen reading goes idle on the fixed fake clock (it is stopped before it exits by itself).
    const stream = fakeStream();
    const clock = tickClock(100);
    const frozen = await ui.runLive({
      label: "stuck",
      cmd: process.execPath,
      args: ["-e", "setInterval(()=>{}, 1000)"],
      stream,
      env: { ...process.env },
      idleMs: 300,
      checkEveryMs: 10,
      now: clock.now,
      cpu: () => {
        clock.tick();
        return 500;
      },
    });
    expect(frozen.tripped).toBe("idle");
    expect(frozen.status).toBe(124);
  });

  it("log mode draws nothing: plain lines, a plain summary", async () => {
    const stream = fakeStream();
    const result = await ui.runLive({
      label: "log step",
      mode: "log",
      cmd: process.execPath,
      args: ["-e", "console.log('hello'); process.exit(2)"],
      stream,
      env: { ...process.env },
    });
    const text = stream.out.join("");
    expect(result.status).toBe(2);
    expect(text).toContain("hello\n");
    expect(text).toContain("× log step  FAILED (exit 2)");
    expect(text).not.toContain("\x1b");
  });
});

describe("Ctrl+C", () => {
  it("kills the children, shows the cursor, says where setup continues and exits 130", () => {
    const proc = new EventEmitter() as EventEmitter & { stdin: Record<string, unknown> };
    const raw: boolean[] = [];
    proc.stdin = { isTTY: true, setRawMode: (on: boolean) => raw.push(on) };
    const out: string[] = [];
    const exits: number[] = [];
    const killed: unknown[] = [];
    const child = { pid: 11 };
    ui.LIVE_CHILDREN.add(child);
    const remove = ui.installTrapHandlers("Step 4 of 11", {
      proc,
      stream: { isTTY: false, write: (t: string) => void out.push(t) },
      exit: (code: number) => exits.push(code),
      kill: (c: unknown) => killed.push(c),
    });
    proc.emit("SIGINT");
    proc.emit("SIGINT");
    const text = out.join("");
    expect(text).toContain("\x1b[?25h");
    expect(plain(text)).toContain(
      "Ctrl+C: stopped safely, run npm run setup again, it continues at step 4 (npm not found? powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\setup-windows.ps1)",
    );
    expect(exits).toEqual([130]);
    expect(killed).toEqual([child]);
    expect(raw).toEqual([false]);
    expect(ui.LIVE_CHILDREN.size).toBe(0);
    remove();
    expect(proc.listenerCount("SIGINT")).toBe(0);
  });
});

describe("Ctrl+C while an installer runs", () => {
  it("lets a protected winget finish first, then stops with 130; a second Ctrl+C stops it anyway", async () => {
    const proc = new EventEmitter() as EventEmitter & { stdin: Record<string, unknown> };
    proc.stdin = { isTTY: false };
    const out: string[] = [];
    const exits: number[] = [];
    const killed: unknown[] = [];
    const installer = { pid: 21 };
    ui.LIVE_CHILDREN.add(installer);
    ui.PROTECTED_CHILDREN.add(installer);
    const remove = ui.installTrapHandlers("Step 2 of 11", {
      proc,
      stream: { isTTY: false, write: (t: string) => void out.push(t) },
      exit: (code: number) => exits.push(code),
      kill: (c: unknown) => killed.push(c),
    });
    proc.emit("SIGINT");
    expect(plain(out.join(""))).toContain("an installer is running and is let finish first");
    expect(killed).toEqual([]);
    expect(exits).toEqual([]);
    // the installer ends on its own: the pending Ctrl+C then ends the step
    ui.LIVE_CHILDREN.delete(installer);
    ui.PROTECTED_CHILDREN.delete(installer);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(exits).toEqual([130]);
    expect(killed).toEqual([]);
    remove();

    // a second Ctrl+C while the installer still runs kills it
    const again = new EventEmitter() as EventEmitter & { stdin: Record<string, unknown> };
    again.stdin = { isTTY: false };
    const exits2: number[] = [];
    const killed2: unknown[] = [];
    const stuck = { pid: 22 };
    ui.LIVE_CHILDREN.add(stuck);
    ui.PROTECTED_CHILDREN.add(stuck);
    const remove2 = ui.installTrapHandlers("Step 2 of 11", {
      proc: again,
      stream: { isTTY: false, write: () => undefined },
      exit: (code: number) => exits2.push(code),
      kill: (c: unknown) => killed2.push(c),
    });
    again.emit("SIGINT");
    again.emit("SIGINT");
    expect(exits2).toEqual([130]);
    expect(killed2).toEqual([stuck]);
    ui.PROTECTED_CHILDREN.clear();
    remove2();
  });

  it("starts every winget of setup protected, in the live and in the log mode", () => {
    const ps1 = fs.readFileSync(path.join(root, "scripts", "setup-windows.ps1"), "utf8");
    expect(ps1).toContain("$logMode = @('--protect')");
    expect(ps1).toContain("$logMode = @('--log', '--protect')");
  });
});

describe("a step with no total", () => {
  it("bounces a lit window to the end of the bar and back", () => {
    const starts = Array.from({ length: 13 }, (_, tick) => bars.bounceStart(tick, 10, 4));
    expect(starts).toEqual([0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0]);
    expect(bars.plainBounceOf(0, 10, { width: 4 })).toBe("####------");
    expect(bars.plainBounceOf(3, 10, { width: 4 })).toBe("---####---");
    expect(bars.bounceStart(5, 4, 4)).toBe(0);
  });

  it("draws the bounce on the live line only when asked, and the line keeps its words", () => {
    const stream = fakeStream();
    const make = (on: boolean) => {
      const live = new ui.LiveLine({
        stream,
        frames: ["a"],
        now: () => 0,
        boardActive: () => false,
      });
      live.start("npm ci");
      if (on) live.setIndeterminate(true);
      return live;
    };
    const still = make(false);
    const moving = make(true);
    expect(plain(still.frame())).not.toContain("▬");
    expect(plain(moving.frame())).toContain("▬");
    expect(plain(moving.frame())).toContain("npm ci");
    still.stop();
    moving.stop();
  });
});

describe("a step whose command exits while a helper still holds its pipes", () => {
  it("ends with the command's own exit code after a short grace, never spinning on or turning into 124", async () => {
    const stream = fakeStream();
    // The command starts a helper that inherits its stdout and stderr and lives on for 4 s, then exits 0 at once.
    const script =
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 4000)'], { stdio: 'inherit', detached: true }).unref(); process.exit(0)";
    const began = Date.now();
    const result = await ui.runLive({
      label: "leaves a helper",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env },
      idleMs: 60_000,
      exitGraceMs: 150,
    });
    expect(result).toMatchObject({ status: 0, tripped: null });
    // Released by the grace, well before the helper lets go of the pipes.
    expect(Date.now() - began).toBeLessThan(3_000);
    expect(ui.LIVE_CHILDREN.size).toBe(0);
  });

  it("keeps the failing exit code of a command that exits with one", async () => {
    const script =
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 4000)'], { stdio: 'inherit', detached: true }).unref(); process.exit(3)";
    const result = await ui.runLive({
      label: "fails with a helper",
      cmd: process.execPath,
      args: ["-e", script],
      stream: fakeStream(),
      env: { ...process.env },
      exitGraceMs: 150,
    });
    expect(result.status).toBe(3);
  });
});
