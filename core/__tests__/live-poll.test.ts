import { describe, expect, it } from "vitest";
import {
  backoffMs,
  createPoller,
  MAX_RUNS_PER_TICK,
  STAGGER_CAP_MS,
  STAGGER_STEP_MS,
  type PollerEnv,
} from "../../src/lib/friday/live-poll";

function fakeEnv() {
  let t = 0;
  let hidden = false;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  let visible: (() => void) | null = null;
  const env: PollerEnv = {
    now: () => t,
    setTimer: (fn, ms) => {
      const h = ++id;
      timers.set(h, { at: t + ms, fn });
      return h;
    },
    clearTimer: (h) => void timers.delete(h as number),
    hidden: () => hidden,
    onVisible: (fn) => {
      visible = fn;
      return () => {
        visible = null;
      };
    },
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      t = Math.max(t, next[1].at);
      next[1].fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    t = end;
  };
  return {
    env,
    advance,
    timers,
    setHidden(v: boolean) {
      hidden = v;
      visible?.();
    },
    hasVisible: () => visible !== null,
  };
}

describe("shared poller", () => {
  it("backs off on failures up to 8x", () => {
    expect(backoffMs(1000, 0)).toBe(1000);
    expect(backoffMs(1000, 2)).toBe(4000);
    expect(backoffMs(1000, 9)).toBe(8000);
  });

  it("runs a shared key once per interval for every subscriber", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    const seen: unknown[] = [];
    const offA = p.subscribe(
      "k",
      () => void runs++,
      1000,
      (e) => seen.push(e),
    );
    const offB = p.subscribe(
      "k",
      () => void runs++,
      1000,
      (e) => seen.push(e),
    );
    await f.advance(0);
    expect(runs).toBe(1);
    expect(seen).toHaveLength(2);
    await f.advance(1000);
    expect(runs).toBe(2);
    offA();
    offB();
    expect(p.size()).toBe(0);
    expect(f.timers.size).toBe(0);
    expect(f.hasVisible()).toBe(false);
  });

  it("does not run while hidden and catches up when visible again", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    p.subscribe("k", () => void runs++, 1000);
    await f.advance(0);
    f.setHidden(true);
    expect(f.timers.size).toBe(0);
    await f.advance(10_000);
    expect(runs).toBe(1);
    f.setHidden(false);
    await f.advance(0);
    expect(runs).toBe(2);
  });

  it("backs off after a failure, reports it, and recovers", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let ok = false;
    let runs = 0;
    const results: boolean[] = [];
    p.subscribe(
      "k",
      () => {
        runs++;
        if (!ok) throw new Error("down");
      },
      1000,
      (e) => results.push(e === null),
    );
    await f.advance(0);
    expect(results).toEqual([false]);
    await f.advance(1000);
    expect(runs).toBe(1); // next try is at 2000 after one failure
    await f.advance(1000);
    expect(runs).toBe(2);
    ok = true;
    await f.advance(4000);
    expect(results.at(-1)).toBe(true);
  });

  it("refresh runs the job now", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    p.subscribe("k", () => void runs++, 60_000, undefined, false);
    await p.refresh("k");
    expect(runs).toBe(1);
  });

  it("staggers the first runs of jobs that subscribe in one burst", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    const ran: string[] = [];
    for (const key of ["a", "b", "c"]) p.subscribe(key, () => void ran.push(key), 60_000);
    await f.advance(0);
    expect(ran).toEqual(["a"]);
    await f.advance(STAGGER_STEP_MS);
    expect(ran).toEqual(["a", "b"]);
    await f.advance(STAGGER_STEP_MS);
    expect(ran).toEqual(["a", "b", "c"]);
  });

  it("caps the stagger, so a long burst has fully started a few seconds after it began", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    for (let i = 0; i < 40; i++) p.subscribe(`k${i}`, () => void runs++, 60_000);
    // Every first run is due by the cap; the two-per-tick limit then drains them 50 ms apart (20 ticks).
    await f.advance(STAGGER_CAP_MS + 1500);
    expect(runs).toBe(40);
  });

  it("runs the kernel status job at once and does not count it in the burst", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    const ran: string[] = [];
    p.subscribe("a", () => void ran.push("a"), 60_000);
    p.subscribe("kernel.status", () => void ran.push("kernel"), 60_000);
    p.subscribe("b", () => void ran.push("b"), 60_000);
    await f.advance(0);
    expect(ran).toEqual(["a", "kernel"]);
    await f.advance(STAGGER_STEP_MS);
    expect(ran).toEqual(["a", "kernel", "b"]);
  });

  it("starts a new burst after a quiet moment", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    const ran: string[] = [];
    p.subscribe("a", () => void ran.push("a"), 60_000);
    p.subscribe("b", () => void ran.push("b"), 60_000);
    await f.advance(5000);
    p.subscribe("c", () => void ran.push("c"), 60_000);
    await f.advance(0);
    expect(ran.at(-1)).toBe("c");
  });

  it("starts at most two due jobs per tick and the rest a moment later", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    for (let i = 0; i < 5; i++) p.subscribe(`k${i}`, () => void runs++, 1000, undefined, false);
    await f.advance(1000);
    expect(runs).toBe(MAX_RUNS_PER_TICK);
    await f.advance(50);
    expect(runs).toBe(4);
    await f.advance(50);
    expect(runs).toBe(5);
  });

  it("catches up on what went stale while hidden two jobs at a time", async () => {
    const f = fakeEnv();
    const p = createPoller(f.env);
    let runs = 0;
    for (let i = 0; i < 4; i++) p.subscribe(`k${i}`, () => void runs++, 1000, undefined, false);
    f.setHidden(true);
    await f.advance(10_000);
    expect(runs).toBe(0);
    f.setHidden(false);
    await f.advance(0);
    expect(runs).toBe(MAX_RUNS_PER_TICK);
    await f.advance(50);
    expect(runs).toBe(4);
  });
});
