/**
 * The engine hands its saves and its forgets to the SQLite copy only when the owner runs dual or sqlite mode:
 * json mode (the default) never loads the client, dual mode copies the rows and follows every write and forget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memory, MEMORY_STORE_MODE_KEY } from "../../src/lib/friday/self/memory-engine";

type Call = { method: string; params: Record<string, unknown> };

function stubDesktop(mode: string | null) {
  const calls: Call[] = [];
  const stored = new Map<string, string>();
  const local = new Map<string, string>();
  if (mode) local.set(MEMORY_STORE_MODE_KEY, JSON.stringify({ mode }));
  const kernel = async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    const rows = (params["rows"] ?? []) as Array<{ id: string; body: string }>;
    if (method === "memstore.rebuild") {
      stored.clear();
      rows.forEach((row) => stored.set(row.id, row.body));
      return { ok: true, count: stored.size };
    }
    if (method === "memstore.upsert") {
      rows.forEach((row) => stored.set(row.id, row.body));
      return { ok: true };
    }
    if (method === "memstore.remove") {
      ((params["ids"] ?? []) as string[]).forEach((id) => stored.delete(id));
      return { ok: true };
    }
    if (method === "memstore.status") return { ok: true, count: -1, migratedFromJsonAt: 0 };
    return { ok: true, rows: [], total: 0 };
  };
  vi.stubGlobal("window", {
    friday: { isDesktop: true, kernel },
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => void local.set(key, value),
      removeItem: (key: string) => void local.delete(key),
    },
  });
  return { calls, stored };
}

describe("the engine and the stored SQLite copy", () => {
  beforeEach(async () => {
    // The client is a separate chunk the engine imports on demand; loading it first keeps the fake clock in charge.
    await import("../../src/lib/friday/self/memory-store");
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("json mode sends nothing to the kernel", async () => {
    const desk = stubDesktop(null);
    memory.resetForTests();
    memory.remember({
      tier: "semantic",
      title: "Quiet",
      text: "json mode stays local",
      source: "t",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.calls.filter((call) => call.method.startsWith("memstore."))).toEqual([]);
  });

  it("dual mode copies the rows, follows a write, and a forget leaves the copy", async () => {
    const desk = stubDesktop("dual");
    memory.resetForTests();
    // The first save loads the client, which compares and copies every row once.
    memory.remember({
      tier: "semantic",
      title: "First",
      text: "dual copy first fact",
      source: "t",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.calls.some((call) => call.method === "memstore.rebuild")).toBe(true);

    const added = memory.remember({
      tier: "semantic",
      title: "Second",
      text: "dual copy second fact",
      source: "t",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.stored.has(added.id)).toBe(true);
    expect(JSON.parse(desk.stored.get(added.id)!).text).toBe("dual copy second fact");

    memory.forget(added.id);
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.stored.has(added.id)).toBe(false);
    const removal = desk.calls.filter((call) => call.method === "memstore.remove").at(-1)!;
    expect(removal.params["tombstone"]).toBe(true);
    expect(JSON.stringify(removal.params)).not.toContain("dual copy second fact");
  });
});
