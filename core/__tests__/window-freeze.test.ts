/**
 * A frozen window is recorded, then reloaded after a grace period.
 * Long IPC work does not trigger that reload. The event loop and the
 * renderer heartbeat are real stall signals.
 */
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const watchdog = require_(path.join(__dirname, "../../electron/watchdog.cjs")) as {
  FREEZE_GRACE_MS: number;
  planRecovery: (row: { kind: string }) => { action: string; owner: string };
  BOOT_RELOADS: number;
  planFreezeRecovery: (input: {
    responsive?: boolean;
    elapsedMs?: number;
    longWork?: boolean;
    mounted?: boolean;
    ready?: boolean;
    bootReloads?: number;
  }) => {
    recover: boolean;
    action: string;
    killsProcesses: boolean;
    owner: string;
    modal?: boolean;
  };
  start: (hooks: Record<string, unknown>) => void;
  stop: () => void;
  createLoopMonitor: (options: {
    intervalMs?: number;
    stallMs?: number;
    now: () => number;
    setInterval: (fn: () => void, ms: number) => number;
    clearInterval: (id: number) => void;
    onLag: (lag: number) => void;
  }) => { stop: () => void };
  createHeartbeat: (options: { now: () => number; missMs?: number }) => {
    beat: (at?: number) => void;
    stalled: (at?: number) => boolean;
  };
  watchWindow: (
    win: EventEmitter,
    hooks: {
      now: () => number;
      longWork: () => boolean;
      mounted?: () => boolean;
      ready?: () => boolean;
      recover: (plan: { action: string; killsProcesses: boolean; modal?: boolean }) => void;
    },
  ) => { stop: () => void };
  HEARTBEAT_MISS_MS: number;
};

describe("window freeze recovery", () => {
  it("keeps the kernel plan and reloads a window only after the grace period", () => {
    expect(watchdog.planRecovery({ kind: "kernel" })).toEqual({
      recover: true,
      owner: "lifecycle",
      action: "restart-kernel",
    });
    expect(
      watchdog.planFreezeRecovery({ responsive: false, elapsedMs: 1000, longWork: false }).action,
    ).toBe("grace");
    expect(
      watchdog.planFreezeRecovery({ responsive: false, elapsedMs: 1000, longWork: true }).action,
    ).toBe("wait");
    const plan = watchdog.planFreezeRecovery({
      responsive: false,
      elapsedMs: watchdog.FREEZE_GRACE_MS,
      longWork: false,
    });
    expect(plan).toMatchObject({
      recover: true,
      owner: "lifecycle",
      action: "reload-renderer",
      killsProcesses: false,
    });
    expect(watchdog.planFreezeRecovery({ responsive: true, elapsedMs: 60_000 }).action).toBe(
      "none",
    );
  });

  it("waits through long work, then reloads on a fake unresponsive window", async () => {
    vi.useFakeTimers();
    const win = new EventEmitter();
    let longWork = true;
    const recovered: Array<{ action: string; killsProcesses: boolean }> = [];
    const handle = watchdog.watchWindow(win, {
      now: () => Date.now(),
      longWork: () => longWork,
      recover: (plan) => recovered.push(plan),
    });
    win.emit("unresponsive");
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS);
    expect(recovered).toEqual([]);
    longWork = false;
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS);
    expect(recovered).toEqual([
      expect.objectContaining({ action: "reload-renderer", killsProcesses: false }),
    ]);
    win.emit("responsive");
    handle.stop();
    vi.useRealTimers();
  });

  it("records event-loop lag and a missed renderer heartbeat", () => {
    let clock = 1_000;
    const ticks: Array<() => void> = [];
    const lags: number[] = [];
    const monitor = watchdog.createLoopMonitor({
      intervalMs: 500,
      stallMs: 2000,
      now: () => clock,
      setInterval: (fn) => {
        ticks.push(fn);
        return 1;
      },
      clearInterval: () => {
        ticks.length = 0;
      },
      onLag: (lag) => lags.push(lag),
    });
    clock += 500;
    ticks[0]?.();
    expect(lags).toEqual([]);
    clock += 3000;
    ticks[0]?.();
    expect(lags[0]).toBeGreaterThanOrEqual(2000);
    monitor.stop();

    const heart = watchdog.createHeartbeat({
      now: () => clock,
      missMs: watchdog.HEARTBEAT_MISS_MS,
    });
    heart.beat(clock);
    expect(heart.stalled(clock + 1000)).toBe(false);
    expect(heart.stalled(clock + watchdog.HEARTBEAT_MISS_MS + 1)).toBe(true);
  });
});

describe("the freeze guard while FRIDAY starts", () => {
  const frozen = { responsive: false, elapsedMs: watchdog.FREEZE_GRACE_MS, longWork: false };

  it("is not armed before the interface reports it is mounted", () => {
    expect(watchdog.planFreezeRecovery({ ...frozen, ready: false, mounted: false })).toMatchObject({
      recover: false,
      action: "unarmed",
      killsProcesses: false,
    });
    // Even a long freeze reloads nothing until the interface is mounted.
    expect(
      watchdog.planFreezeRecovery({
        ...frozen,
        elapsedMs: 10 * 60_000,
        ready: false,
        mounted: false,
      }).recover,
    ).toBe(false);
  });

  it("allows one reload once mounted, without a dialog, and no second one before ready", () => {
    expect(watchdog.BOOT_RELOADS).toBe(1);
    const first = watchdog.planFreezeRecovery({
      ...frozen,
      ready: false,
      mounted: true,
      bootReloads: 0,
    });
    expect(first).toMatchObject({ recover: true, action: "reload-renderer", modal: false });
    const second = watchdog.planFreezeRecovery({
      ...frozen,
      ready: false,
      mounted: true,
      bootReloads: 1,
    });
    expect(second).toMatchObject({ recover: false, action: "limit", killsProcesses: false });
    // The grace period and long work still come first.
    expect(
      watchdog.planFreezeRecovery({ ...frozen, elapsedMs: 1000, ready: false, mounted: true })
        .action,
    ).toBe("grace");
    expect(
      watchdog.planFreezeRecovery({ ...frozen, longWork: true, ready: false, mounted: true })
        .action,
    ).toBe("wait");
  });

  it("recovers after ready exactly as before: a dialog, no start-up limit, mounted or not", () => {
    for (const mounted of [true, false]) {
      expect(
        watchdog.planFreezeRecovery({ ...frozen, ready: true, mounted, bootReloads: 5 }),
      ).toMatchObject({ recover: true, action: "reload-renderer", modal: true });
    }
    // A caller that reports nothing about the start gets the running behaviour.
    expect(watchdog.planFreezeRecovery(frozen)).toMatchObject({ recover: true, modal: true });
  });

  it("a stuck window is reloaded once while starting, then waits for ready and recovers again", async () => {
    vi.useFakeTimers();
    watchdog.stop();
    const win = new EventEmitter();
    let mounted = false;
    let ready = false;
    const recovered: Array<{ action: string; modal?: boolean }> = [];
    const handle = watchdog.watchWindow(win, {
      now: () => Date.now(),
      longWork: () => false,
      mounted: () => mounted,
      ready: () => ready,
      recover: (plan) => recovered.push(plan),
    });
    win.emit("unresponsive");
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS * 3);
    expect(recovered).toEqual([]);
    mounted = true;
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS);
    expect(recovered).toEqual([
      expect.objectContaining({ action: "reload-renderer", modal: false }),
    ]);
    // Still stuck: the start-up reload is used, so nothing more happens until FRIDAY is ready.
    win.emit("unresponsive");
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS * 3);
    expect(recovered).toHaveLength(1);
    ready = true;
    await vi.advanceTimersByTimeAsync(watchdog.FREEZE_GRACE_MS);
    expect(recovered).toHaveLength(2);
    expect(recovered[1]).toMatchObject({ action: "reload-renderer", modal: true });
    handle.stop();
    watchdog.stop();
    vi.useRealTimers();
  });

  it("the heartbeat guard counts missed beats only from the moment the interface is mounted", async () => {
    vi.useFakeTimers();
    watchdog.stop();
    let mounted = false;
    const recovered: Array<{ modal?: boolean }> = [];
    watchdog.start({
      longWork: () => false,
      mounted: () => mounted,
      ready: () => false,
      recover: (plan: { modal?: boolean }) => recovered.push(plan),
    });
    // A very slow start: no beat for 90 s, nothing is reloaded.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(recovered).toEqual([]);
    mounted = true;
    // Mounted but silent: the missed-beat window and the grace period begin now, then one reload without a dialog.
    await vi.advanceTimersByTimeAsync(
      watchdog.HEARTBEAT_MISS_MS + watchdog.FREEZE_GRACE_MS + 10_000,
    );
    expect(recovered).toEqual([expect.objectContaining({ modal: false })]);
    // The one start-up reload is spent: still silent, nothing more before ready.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(recovered).toHaveLength(1);
    watchdog.stop();
    vi.useRealTimers();
  });
});
