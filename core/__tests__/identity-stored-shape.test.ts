/**
 * The identity store reads its saved state from the browser copy and from the desktop copy. A value of another
 * shape (an old file, or another store's data under the same key) is not an identity: she starts from the seed
 * rules and never throws while the page loads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "friday.brain.identity.v1";

function stubWindow(stored: unknown, desktop: unknown): void {
  const store = new Map<string, string>();
  if (stored !== undefined) store.set(KEY, JSON.stringify(stored));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
    friday: { getState: async () => desktop, setState: async () => undefined },
  });
}

describe("identity: a stored value of another shape", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falls back to the seed rules when the browser copy has no rule list", async () => {
    stubWindow({ items: [{ id: "x" }] }, null);
    const { identity } = await import("../../src/lib/friday/brain/identity");
    expect(Array.isArray(identity.getSnapshot().rules)).toBe(true);
    expect(identity.getSnapshot().rules.length).toBeGreaterThan(0);
  });

  it("does not throw when the desktop copy has no rule list", async () => {
    const errors: unknown[] = [];
    const onRejection = (reason: unknown) => errors.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      stubWindow(undefined, { items: [] });
      const { identity } = await import("../../src/lib/friday/brain/identity");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(identity.getSnapshot().rules.length).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});
