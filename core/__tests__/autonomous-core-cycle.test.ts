/**
 * The idle pass of the autonomous core is quiet: the first pass waits for the boot screen, the settle delay and an
 * idle slot; a pass that fails is recorded as a failed pass, never left as an unhandled rejection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boot = vi.hoisted(() => ({ done: false, waiters: [] as (() => void)[] }));
vi.mock("../../src/lib/friday/desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/friday/desktop")>()),
  isBootHolding: () => !boot.done,
  whenBootDone: (fn: () => void) => {
    if (boot.done) {
      fn();
      return () => undefined;
    }
    let live = true;
    boot.waiters.push(() => live && fn());
    return () => {
      live = false;
    };
  },
}));

import { autonomy } from "../../src/lib/friday/self/autonomy";
import { autonomousCore } from "../../src/lib/friday/self/autonomous-core";
import { governance } from "../../src/lib/friday/self/governance";
import { ledger } from "../../src/lib/friday/self/task-ledger";

const finishBoot = () => {
  boot.done = true;
  boot.waiters.splice(0).forEach((fn) => fn());
};

describe("the idle pass", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    boot.done = false;
    boot.waiters = [];
    governance.resetForTests();
    ledger.clearHistory();
    autonomy.reset();
    autonomy.update({ autonomyEnabled: false, halted: false });
    vi.stubGlobal("window", {});
  });
  afterEach(() => {
    autonomousCore.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("runs its first pass only after the boot screen has gone, the settle delay and an idle slot", async () => {
    const idle: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => idle.push(cb));
    const cycle = vi.spyOn(autonomousCore, "cycle").mockResolvedValue(null);

    autonomousCore.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cycle).not.toHaveBeenCalled();

    finishBoot();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(idle).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(idle).toHaveLength(1);
    expect(cycle).not.toHaveBeenCalled();

    idle[0]?.();
    expect(cycle).toHaveBeenCalledTimes(1);
    cycle.mockRestore();
  });

  it("does not start the first pass after the core was stopped", async () => {
    const cycle = vi.spyOn(autonomousCore, "cycle").mockResolvedValue(null);
    autonomousCore.start();
    autonomousCore.stop();
    finishBoot();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cycle).not.toHaveBeenCalled();
    cycle.mockRestore();
  });

  it("records a failed pass instead of rejecting, and the next pass can run", async () => {
    const failing = vi
      .spyOn(autonomousCore as unknown as { mineFailures: () => number }, "mineFailures")
      .mockImplementationOnce(() => {
        throw new Error("ledger unreadable");
      });
    const failed = await autonomousCore.cycle();
    expect(failed?.note).toContain("idle pass failed");
    expect(failed?.note).toContain("ledger unreadable");
    expect(autonomousCore.getSnapshot().cycles[0]?.note).toBe(failed?.note);

    const next = await autonomousCore.cycle();
    expect(next).not.toBeNull();
    expect(next?.note).not.toContain("idle pass failed");
    failing.mockRestore();
  });

  it("keeps a rejection from the timer or the first pass off the unhandled path", () => {
    vi.spyOn(autonomousCore, "cycle").mockRejectedValue(new Error("late"));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    autonomousCore.start();
    finishBoot();
    vi.advanceTimersByTime(8_000);
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
