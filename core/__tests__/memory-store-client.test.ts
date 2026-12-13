/**
 * The memory store client: the SQLite copy follows the engine in dual mode, a kernel that is down loses no write
 * (the outbox replays once, in order), the flip to sqlite is refused until the two copies are provably equal, and a
 * kernel that cannot be reached at boot leaves the JSON rows as they are.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { memory, type MemoryItem } from "../../src/lib/friday/self/memory-engine";
import {
  canonicalJson,
  MEMORY_STORE_MODE_KEY,
  MEMORY_STORE_OUTBOX_KEY,
  MemoryStoreClient,
  rowChecksums,
  sha256Hex,
} from "../../src/lib/friday/self/memory-store";

type Call = { method: string; params: Record<string, unknown> };

function item(id: string, text: string, patch: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id,
    tier: "semantic",
    title: `Title ${id}`,
    text,
    tags: ["t"],
    source: "test",
    confidence: 0.9,
    createdAt: 1,
    updatedAt: 2,
    lastUsedAt: 3,
    uses: 0,
    pinned: false,
    ...patch,
  };
}

/** A kernel stand-in with the semantics of kernel/memory_store.py: verbatim bodies, the same two checksums. */
function fakeKernel() {
  const store = new Map<string, string>();
  const tombs = new Map<string, string>();
  const calls: Call[] = [];
  const state = { down: false, dropOnRebuild: null as string | null, migratedAt: 0 };
  type Params = {
    rows?: Array<{ id: string; body: string }>;
    ids?: string[];
    tombstone?: boolean;
    fingerprints?: Record<string, string>;
    fromJson?: boolean;
    offset?: number;
    limit?: number;
  };
  const call = async (method: string, params: Params = {}) => {
    if (state.down) return null;
    calls.push({ method, params });
    const rows = (params.rows ?? []) as Array<{ id: string; body: string }>;
    switch (method) {
      case "memstore.upsert":
        rows.forEach((row) => store.set(row.id, row.body));
        return { ok: true, written: rows.length, count: store.size };
      case "memstore.remove": {
        const ids = (params.ids ?? []) as string[];
        ids.forEach((id) => {
          store.delete(id);
          if (params.tombstone)
            tombs.set(id, ((params.fingerprints ?? {}) as Record<string, string>)[id] ?? "");
        });
        return { ok: true, removed: ids.length, count: store.size };
      }
      case "memstore.rebuild":
        store.clear();
        rows.forEach((row) => {
          if (row.id !== state.dropOnRebuild) store.set(row.id, row.body);
        });
        if (params.fromJson) state.migratedAt = 1700000000000;
        return { ok: true, count: store.size };
      case "memstore.status":
        return {
          ok: true,
          count: store.size,
          migratedFromJsonAt: state.migratedAt,
          ...rowChecksums(store),
        };
      case "memstore.export": {
        const all = [...store]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([id, body]) => ({ id, body }));
        const offset = Number(params.offset ?? 0);
        return {
          ok: true,
          total: all.length,
          rows: all.slice(offset, offset + Number(params.limit ?? 1000)),
        };
      }
      case "memstore.backup":
        return { ok: true };
      default:
        return { ok: true };
    }
  };
  return { call, store, tombs, calls, state };
}

function harness(initialMode: "json" | "dual" | "sqlite" = "dual") {
  const kernel = fakeKernel();
  const saved = new Map<string, unknown>([[MEMORY_STORE_MODE_KEY, { mode: initialMode }]]);
  const engine = { rows: [] as MemoryItem[], adopted: [] as MemoryItem[][] };
  const clock = { now: Date.UTC(2026, 11, 13, 9) };
  const timers: Array<() => void> = [];
  const client = new MemoryStoreClient({
    call: kernel.call,
    rows: () => engine.rows,
    importance: () => 0.5,
    adopt: (rows) => engine.adopted.push(rows),
    now: () => clock.now,
    load: <T>(key: string) => (saved.get(key) as T | undefined) ?? null,
    save: (key, value) => void saved.set(key, JSON.parse(JSON.stringify(value))),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => undefined,
  });
  return { kernel, saved, engine, clock, client, timers };
}

const bodies = (rows: MemoryItem[]) => new Map(rows.map((row) => [row.id, canonicalJson(row)]));

describe("memory store checksum", () => {
  it("sha256 agrees with node:crypto, including long and Devanagari input", () => {
    for (const text of [
      "",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "चाय पसंद है ".repeat(40),
    ]) {
      expect(sha256Hex(new TextEncoder().encode(text))).toBe(
        createHash("sha256").update(text, "utf8").digest("hex"),
      );
    }
  });

  it("sorts ids by their UTF-8 bytes like the database does", () => {
    const sums = rowChecksums(
      new Map([
        ["b", "{}"],
        ["a", "{}"],
      ]),
    );
    const expected = createHash("sha256").update("a\nb\n").digest("hex");
    expect(sums.idChecksum).toBe(expected);
  });
});

describe("memory store checksum, cross-checked with the kernel", () => {
  it("gives the digests kernel/memory_store.py reports for the same rows (computed there with hashlib)", () => {
    const sums = rowChecksums(
      new Map([
        ["a", '{"id":"a","text":"x"}'],
        ["चाय", '{"id":"चाय","text":"y"}'],
        ["B", '{"id":"B"}'],
      ]),
    );
    expect(sums.idChecksum).toBe(
      "fd15da3233843f6d76e954a0b3f40312a5920d32a6845e77c35eb7279a3d7a94",
    );
    expect(sums.bodyChecksum).toBe(
      "4f7b9203a8b8a9639a6ca63e9bdf43cbf849611eab5a7b5b26e875279e691de7",
    );
  });
});

describe("memory store client", () => {
  it("json mode sends nothing", async () => {
    const h = harness("json");
    h.engine.rows = [item("a", "one")];
    h.client.start();
    h.client.noteRows(h.engine.rows);
    h.client.noteForgotten("a", "fp1:x");
    await h.client.flush();
    expect(h.kernel.calls).toEqual([]);
    expect(h.client.getSnapshot().state).toBe("idle");
  });

  it("dual mode copies the rows once, then follows every change and forget", async () => {
    const h = harness();
    h.engine.rows = Array.from({ length: 30 }, (_, n) => item(`m${n}`, `fact number ${n} चाय`));
    h.client.start();
    await h.client.sync();
    expect(h.kernel.store.size).toBe(30);
    expect(h.kernel.state.migratedAt).toBeGreaterThan(0);
    expect(h.kernel.calls.filter((c) => c.method === "memstore.rebuild")).toHaveLength(1);

    h.engine.rows = [...h.engine.rows, item("new", "added later")];
    h.client.noteRows(h.engine.rows);
    h.engine.rows = h.engine.rows.map((row) =>
      row.id === "m3" ? { ...row, uses: 4, updatedAt: 9 } : row,
    );
    h.client.noteRows(h.engine.rows);
    h.engine.rows = h.engine.rows.filter((row) => row.id !== "m5");
    h.client.noteForgotten("m5", "fp1:abc");
    h.client.noteRows(h.engine.rows);
    await h.client.flush();

    expect([...h.kernel.store.keys()].sort()).toEqual(h.engine.rows.map((r) => r.id).sort());
    expect(h.kernel.store.get("m3")).toBe(canonicalJson(h.engine.rows.find((r) => r.id === "m3")));
    expect(h.kernel.tombs.get("m5")).toBe("fp1:abc");
    expect(h.client.getSnapshot()).toMatchObject({ state: "synced", pending: 0 });
    // A second sync with equal copies sends no rebuild.
    await h.client.reconcile();
    expect(h.kernel.calls.filter((c) => c.method === "memstore.rebuild")).toHaveLength(1);
  });

  it("a sweep removal is a plain remove, not a forget", async () => {
    const h = harness();
    h.engine.rows = [item("a", "one"), item("b", "two")];
    h.client.start();
    await h.client.sync();
    h.engine.rows = [h.engine.rows[0]!];
    h.client.noteRows(h.engine.rows);
    await h.client.flush();
    const removal = h.kernel.calls.find((c) => c.method === "memstore.remove")!;
    expect(removal.params).toMatchObject({ ids: ["b"], tombstone: false });
    expect(h.kernel.tombs.size).toBe(0);
  });

  it("a kernel that is down loses no write: the outbox replays once, in order, without duplicates", async () => {
    const h = harness();
    h.engine.rows = [item("a", "one"), item("b", "two")];
    h.client.start();
    await h.client.sync();
    h.kernel.calls.length = 0;
    h.kernel.state.down = true;

    h.engine.rows = [...h.engine.rows, item("c", "three")];
    h.client.noteRows(h.engine.rows);
    h.engine.rows = h.engine.rows.map((row) =>
      row.id === "a" ? { ...row, text: "one edited", updatedAt: 5 } : row,
    );
    h.client.noteRows(h.engine.rows);
    h.engine.rows = h.engine.rows.map((row) =>
      row.id === "a" ? { ...row, text: "one edited twice", updatedAt: 6 } : row,
    );
    h.client.noteRows(h.engine.rows);
    h.engine.rows = h.engine.rows.filter((row) => row.id !== "b");
    h.client.noteForgotten("b", "fp1:b");
    h.client.noteRows(h.engine.rows);
    await h.client.flush();
    expect(h.client.getSnapshot()).toMatchObject({ state: "waiting" });
    expect(h.client.getSnapshot().pending).toBeGreaterThan(0);
    expect(h.timers).toHaveLength(1);
    const persisted = h.saved.get(MEMORY_STORE_OUTBOX_KEY) as { entries: Array<{ id: string }> };
    expect(persisted.entries.map((e) => e.id)).toEqual(["c", "a", "b"]);

    h.kernel.state.down = false;
    h.timers[0]!();
    await h.client.flush();
    const sent = h.kernel.calls.filter(
      (c) => c.method === "memstore.upsert" || c.method === "memstore.remove",
    );
    const ids = sent.flatMap(
      (c) =>
        (c.params["rows"] as Array<{ id: string }> | undefined)?.map((r) => r.id) ??
        (c.params["ids"] as string[]),
    );
    expect(ids).toEqual(["c", "a", "b"]);
    expect(h.kernel.store.get("a")).toBe(canonicalJson(h.engine.rows.find((r) => r.id === "a")));
    expect([...h.kernel.store.keys()].sort()).toEqual(["a", "c"]);
    expect(h.kernel.tombs.get("b")).toBe("fp1:b");
    expect(h.client.getSnapshot()).toMatchObject({ state: "synced", pending: 0 });
  });

  it("a restart replays the persisted outbox before it compares", async () => {
    const h = harness();
    h.engine.rows = [item("a", "one")];
    h.client.start();
    await h.client.sync();
    h.kernel.state.down = true;
    h.engine.rows = [...h.engine.rows, item("b", "two")];
    h.client.noteRows(h.engine.rows);
    await h.client.flush();

    const again = new MemoryStoreClient({
      call: h.kernel.call,
      rows: () => h.engine.rows,
      importance: () => 0.5,
      adopt: () => undefined,
      now: () => h.clock.now,
      load: <T>(key: string) => (h.saved.get(key) as T | undefined) ?? null,
      save: (key, value) => void h.saved.set(key, JSON.parse(JSON.stringify(value))),
      setTimer: () => undefined,
      clearTimer: () => undefined,
    });
    h.kernel.state.down = false;
    again.start();
    await again.sync();
    expect([...h.kernel.store.keys()].sort()).toEqual(["a", "b"]);
    expect(again.getSnapshot().pending).toBe(0);
  });

  it("the flip to sqlite is refused until the copies are equal, and allowed when they are", async () => {
    const h = harness("json");
    h.engine.rows = [item("a", "one"), item("b", "two")];
    expect((await h.client.setMode("sqlite")).ok).toBe(false);

    expect((await h.client.setMode("dual")).ok).toBe(true);
    await h.client.sync();
    // The stored copy loses a row behind the client's back.
    h.kernel.store.delete("b");
    const refused = await h.client.setMode("sqlite");
    expect(refused.ok).toBe(false);
    expect(refused.reasons.join(" ")).toMatch(/row count differs/);
    expect(h.saved.get(MEMORY_STORE_MODE_KEY)).toEqual({ mode: "dual" });

    h.kernel.store.set("b", canonicalJson(h.engine.rows[1]));
    expect((await h.client.setMode("sqlite")).ok).toBe(true);
    expect(h.saved.get(MEMORY_STORE_MODE_KEY)).toEqual({ mode: "sqlite" });
  });

  it("the flip is refused when a rebuild does not read back identically", async () => {
    const h = harness("json");
    h.engine.rows = [item("a", "one"), item("b", "two")];
    await h.client.setMode("dual");
    await h.client.sync();
    h.kernel.state.dropOnRebuild = "b";
    const refused = await h.client.setMode("sqlite");
    expect(refused.ok).toBe(false);
    expect(refused.reasons.join(" ")).toMatch(/did not read back|rebuild/);
  });

  it("sqlite mode: stored rows rejoin the engine; an unreachable kernel leaves the JSON rows", async () => {
    const h = harness("sqlite");
    h.engine.rows = [item("a", "one")];
    h.kernel.store.set("z", canonicalJson(item("z", "only stored")));
    h.client.start();
    await h.client.sync();
    expect(h.engine.adopted).toHaveLength(1);
    expect(h.engine.adopted[0]!.map((r) => r.id)).toEqual(["z"]);

    const down = harness("sqlite");
    down.engine.rows = [item("a", "one")];
    down.kernel.state.down = true;
    down.client.start();
    await down.client.sync();
    expect(down.engine.adopted).toEqual([]);
    expect(down.engine.rows.map((r) => r.id)).toEqual(["a"]);
    expect(down.client.getSnapshot().state).toBe("waiting");
  });

  it("backs the store up once a UTC day", async () => {
    const h = harness();
    h.engine.rows = [item("a", "one")];
    h.client.start();
    expect(await h.client.maintain()).toBe("stored memory backed up");
    expect(await h.client.maintain()).toBe("");
    h.clock.now += 86_400_000;
    expect(await h.client.maintain()).toBe("stored memory backed up");
    expect(h.kernel.calls.filter((c) => c.method === "memstore.backup")).toHaveLength(2);
  });

  it("export gives back every stored row as an engine item", async () => {
    const h = harness();
    h.engine.rows = [item("a", "one"), item("b", "two")];
    h.client.start();
    await h.client.sync();
    expect(await h.client.exportRows()).toEqual(h.engine.rows);
    expect(bodies(h.engine.rows).size).toBe(2);
  });
});

describe("engine adoption of stored rows", () => {
  it("never takes back a forgotten row, and replaces only with a newer one", () => {
    memory.resetForTests();
    const kept = memory.remember({
      tier: "semantic",
      title: "Keep",
      text: "unique adopt keep fact",
      source: "t",
    });
    const forgot = memory.remember({
      tier: "semantic",
      title: "Gone",
      text: "unique adopt forgotten fact",
      source: "t",
    });
    memory.forget(forgot.id);
    const older = { ...kept, text: "older body", updatedAt: kept.updatedAt - 10 };
    const newer = { ...kept, title: "Keep newer", updatedAt: kept.updatedAt + 10 };
    expect(memory.adoptStoreRows([older, { ...forgot }])).toBe(0);
    expect(memory.adoptStoreRows([newer, item("fresh-1", "stored only")])).toBe(2);
    const ids = memory.getSnapshot().items.map((row) => row.id);
    expect(ids).toContain("fresh-1");
    expect(ids).not.toContain(forgot.id);
    expect(memory.getSnapshot().items.find((row) => row.id === kept.id)?.title).toBe("Keep newer");
  });
});
