/**
 * The Install Manager parallel-jobs stepper: the engine clamps to 1..6 (it never wraps), so a value past a bound stays
 * at that bound. The desktop runs one installer at a time from its first paint.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { installer } from "../../src/lib/friday/installer-engine";

const jobs = () => installer.getSnapshot().concurrency;

describe("installer parallel jobs", () => {
  it("keeps a value inside 1..6 as it is", () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      installer.setConcurrency(n);
      expect(jobs()).toBe(n);
    }
  });

  it("clamps a request above 6 to 6, never wrapping to 1", () => {
    installer.setConcurrency(7);
    expect(jobs()).toBe(6);
    installer.setConcurrency(60);
    expect(jobs()).toBe(6);
  });

  it("turns a request below 1 (or not a number) into 1", () => {
    installer.setConcurrency(3);
    installer.setConcurrency(0);
    expect(jobs()).toBe(1);
    installer.setConcurrency(-4);
    expect(jobs()).toBe(1);
    installer.setConcurrency(4);
    installer.setConcurrency(Number.NaN);
    expect(jobs()).toBe(1);
  });

  it("+1 from 1 climbs 1..6 and then stays at 6; -1 from 6 comes down to 1 and stays", () => {
    installer.setConcurrency(1);
    const up = [jobs()];
    for (let i = 0; i < 6; i += 1) {
      installer.setConcurrency(jobs() + 1);
      up.push(jobs());
    }
    expect(up).toEqual([1, 2, 3, 4, 5, 6, 6]);
    const down = [jobs()];
    for (let i = 0; i < 6; i += 1) {
      installer.setConcurrency(jobs() - 1);
      down.push(jobs());
    }
    expect(down).toEqual([6, 5, 4, 3, 2, 1, 1]);
  });

  it("logs the value that was really set", () => {
    installer.setConcurrency(5);
    installer.setConcurrency(7);
    expect(installer.getSnapshot().log[0]?.line).toBe("parallel jobs set to 6");
  });
});

describe("the desktop queue", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("starts at one installer at a time on its first paint and stays there", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {
      addEventListener: () => {},
      removeEventListener: () => {},
      friday: { isDesktop: true, detectTools: async () => ({ tools: [] }) },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    });
    const { installer: desktop } = await import("../../src/lib/friday/installer-engine");
    expect(desktop.getSnapshot().concurrency).toBe(2);
    (desktop as unknown as { hydrate: () => void }).hydrate();
    expect(desktop.state.bridge).toBe("desktop");
    expect(desktop.state.concurrency).toBe(1);
    expect(desktop.parallelSupported()).toBe(false);
    desktop.setConcurrency(4);
    expect(desktop.state.concurrency).toBe(1);
  });
});
