/**
 * The Install Manager "+1" control only counts up. The engine wraps instead of clamping at the top, so the same
 * click cycles 1 to 6 and back to 1 and never gets stuck.
 */
import { describe, expect, it } from "vitest";

import { installer } from "../../src/lib/friday/installer-engine";

const jobs = () => installer.getSnapshot().concurrency;

describe("installer parallel jobs", () => {
  it("keeps a value inside 1..6 as it is", () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      installer.setConcurrency(n);
      expect(jobs()).toBe(n);
    }
  });

  it("wraps a request above 6 to 1", () => {
    installer.setConcurrency(7);
    expect(jobs()).toBe(1);
    installer.setConcurrency(60);
    expect(jobs()).toBe(1);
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

  it("a full cycle of +1 from 1 visits 1..6 and comes back to 1", () => {
    installer.setConcurrency(1);
    const seen = [jobs()];
    for (let i = 0; i < 6; i += 1) {
      installer.setConcurrency(jobs() + 1);
      seen.push(jobs());
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 1]);
  });

  it("logs the value that was really set", () => {
    installer.setConcurrency(5);
    installer.setConcurrency(7);
    expect(installer.getSnapshot().log[0]?.line).toBe("parallel jobs set to 1");
  });
});
