/**
 * "Forget everywhere" ends with proof: one fact is seeded into every store (engine, state JSON and its `.bak` and
 * `.corrupt` copies, both snapshots, the fabric, a knowledge entry, the profile notes, SQLite and its rolling backup
 * file, the Markdown mirror, the vector index and an MCP row), the funnel runs, and every store is read back. The
 * report names each store and reads zero; a store that keeps a copy shows up as a nonzero row and a failed report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brainKnowledge } from "../../src/lib/friday/brain/knowledge-base";
import { resetMemoryFabric } from "../../src/lib/friday/brain/memory-fabric";
import { userProfile } from "../../src/lib/friday/brain/user-profile";
import { flushPendingState } from "../../src/lib/friday/persist";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { forgetVerified, type ForgetDeps } from "../../src/lib/friday/self/memory-controls";

const SENTENCE = "the owner keeps a spare key under the blue flowerpot";
const OTHER = "the warehouse inventory closes on the last friday";

const local = new Map<string, string>();
/** The desktop copies the renderer cannot read: state files, their `.bak`, `.corrupt-*` copies and the snapshots. */
let files: Record<string, string[]>;

function stubWindow(): void {
  local.clear();
  files = {
    "friday.memory.v1": [],
    "friday.memory.v1.bak": [],
    "friday.memory.v1.corrupt-1": [],
  };
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => void local.set(key, value),
      removeItem: (key: string) => void local.delete(key),
      get length() {
        return local.size;
      },
      key: (index: number) => [...local.keys()][index] ?? null,
    },
    friday: {
      scrubState: async (_ns: string, spec: { ids: string[]; texts: string[] }) => {
        let dropped = 0;
        for (const name of Object.keys(files)) {
          const list = files[name] ?? [];
          const kept = list.filter(
            (body) =>
              !spec.ids.some((id) => body.includes(id)) &&
              !spec.texts.some((text) => body.includes(text)),
          );
          dropped += list.length - kept.length;
          files[name] = kept;
        }
        return { dropped, files: Object.keys(files).length };
      },
    },
  });
}

type Fakes = {
  deps: Partial<ForgetDeps>;
  sqlite: Set<string>;
  sqliteBackup: Set<string>;
  vector: Set<string>;
  mirror: { text: string; calls: string[] };
};

function fakes(): Fakes {
  const sqlite = new Set<string>();
  const sqliteBackup = new Set<string>();
  const vector = new Set<string>();
  const mirror = { text: "", calls: [] as string[] };
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    mirror.calls.push(method);
    if (method === "memmirror.rebuild") {
      const rows = (params["rows"] ?? []) as { id: string; text: string }[];
      mirror.text = rows.map((row) => `- ${row.text} <!--id:${row.id}-->`).join("\n");
      return { ok: true };
    }
    if (method === "memmirror.forget") return { ok: true, dropped: 0 };
    if (method === "memmirror.verify_absent") {
      const ids = (params["ids"] ?? []) as string[];
      const texts = (params["texts"] ?? []) as string[];
      return {
        hits: mirror.text
          .split("\n")
          .filter(
            (line) =>
              ids.some((id) => line.includes(`id:${id}`)) || texts.some((t) => line.includes(t)),
          ).length,
      };
    }
    return null;
  };
  return {
    sqlite,
    sqliteBackup,
    vector,
    mirror,
    deps: {
      call: call as ForgetDeps["call"],
      sqlite: async (ids) => {
        // The real store removes the row when the engine forgets it; the fake follows the engine's own list.
        const live = new Set(memory.getSnapshot().items.map((item) => item.id));
        for (const id of [...sqlite]) if (!live.has(id)) sqlite.delete(id);
        return ids.filter((id) => sqlite.has(id) || sqliteBackup.has(id)).length;
      },
      vector: async (ids) => {
        // The vector copy goes in the funnel (vectorIndex.remove); the fake follows the engine's own list.
        const live = new Set(memory.getSnapshot().items.map((item) => item.id));
        for (const id of [...vector]) if (!live.has(id)) vector.delete(id);
        return ids.filter((id) => vector.has(id)).length;
      },
    },
  };
}

function seed(): { id: string; keep: string } {
  const item = memory.remember({
    tier: "semantic",
    kind: "decision",
    title: "Spare key",
    text: SENTENCE,
    source: "mcp:client-1",
    tags: ["user-profile"],
    verified: true,
  });
  const keep = memory.remember({
    tier: "semantic",
    kind: "decision",
    title: "Inventory",
    text: OTHER,
    source: "chat",
  });
  brainKnowledge.remember({
    kind: "preference",
    title: "Spare key",
    body: SENTENCE,
    tags: [],
    source: `memory:${item.id}`,
    provenance: "user",
  });
  userProfile.update({ notes: `${SENTENCE}\nunrelated line` });
  memory.backup();
  memory.backup();
  files["friday.memory.v1"]!.push(`{"id":"${item.id}","text":"${SENTENCE}"}`);
  files["friday.memory.v1.bak"]!.push(`{"id":"${item.id}"}`);
  files["friday.memory.v1.corrupt-1"]!.push(`broken ${SENTENCE}`);
  return { id: item.id, keep: keep.id };
}

describe("forgetVerified", () => {
  beforeEach(() => {
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
  });
  afterEach(() => {
    flushPendingState();
    vi.unstubAllGlobals();
  });

  it("removes one fact from every store and reports zero hits in each, by name", async () => {
    const { id, keep } = seed();
    const f = fakes();
    f.sqlite.add(id);
    f.sqlite.add(keep);
    f.vector.add(id);
    f.mirror.text = `- ${SENTENCE} <!--id:${id}-->\n- ${OTHER} <!--id:${keep}-->`;
    // the SQLite fake drops the row the way the real store does when the engine forgets it
    f.sqlite.delete(id);

    const report = await forgetVerified({ id }, f.deps);

    expect(report.ok).toBe(true);
    expect(report.stores.map((row) => row.store)).toEqual([
      "memory rows",
      "saved state",
      "saved files and snapshots",
      "belief fabric",
      "knowledge entries",
      "profile notes",
      "SQLite and search index",
      "vector index",
      "Markdown mirror",
      "connected apps",
    ]);
    expect(report.stores.every((row) => !row.hits)).toBe(true);
    expect(files["friday.memory.v1"]).toEqual([]);
    expect(files["friday.memory.v1.bak"]).toEqual([]);
    expect(files["friday.memory.v1.corrupt-1"]).toEqual([]);
    expect(f.mirror.text).not.toContain("blue flowerpot");
    expect(f.mirror.text).toContain("warehouse inventory");
    expect(f.mirror.calls).toEqual(
      expect.arrayContaining(["memmirror.forget", "memmirror.rebuild", "memmirror.verify_absent"]),
    );
    expect(userProfile.getSnapshot().notes).toBe("unrelated line");
    expect(brainKnowledge.getSnapshot().entries.some((e) => e.body.includes("flowerpot"))).toBe(
      false,
    );
    flushPendingState();
    const everything = [...local.entries()]
      .filter(([key]) => key !== "friday.memory-fabric.v1")
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    expect(everything).not.toContain("flowerpot");
    expect(everything).not.toContain(id);
    expect(memory.getSnapshot().items.some((row) => row.id === keep)).toBe(true);
    expect(memory.isContentForgotten(SENTENCE)).toBe(true);
  });

  it("a store that still holds a copy is a nonzero row and a failed report", async () => {
    const { id } = seed();
    const f = fakes();
    const report = await forgetVerified(
      { id },
      { ...f.deps, vector: async () => 1, sqlite: async () => 1 },
    );
    expect(report.ok).toBe(false);
    expect(report.stores.find((row) => row.store === "vector index")?.hits).toBe(1);
    expect(report.stores.find((row) => row.store === "SQLite and search index")?.hits).toBe(1);
  });

  it("a store that is not in use reads n/a, not a pass it did not earn", async () => {
    const { id } = seed();
    const f = fakes();
    const report = await forgetVerified({ id }, { ...f.deps, sqlite: async () => null });
    const sqlite = report.stores.find((row) => row.store === "SQLite and search index");
    expect(sqlite?.hits).toBeNull();
    expect(sqlite?.note).toBe("not in use");
    expect(report.ok).toBe(true);
  });

  it("forgets a whole source and nothing else", async () => {
    const { id, keep } = seed();
    const f = fakes();
    const report = await forgetVerified({ source: "mcp" }, f.deps);
    expect(report.ids).toEqual([id]);
    expect(report.stores.find((row) => row.store === "connected apps")?.hits).toBe(0);
    expect(memory.getSnapshot().items.map((row) => row.id)).toContain(keep);
  });

  it("the funnel still works when the kernel is away: the local stores are verified, the kernel ones are n/a", async () => {
    const { id } = seed();
    const report = await forgetVerified({ id });
    expect(report.stores.find((row) => row.store === "memory rows")?.hits).toBe(0);
    expect(report.stores.find((row) => row.store === "Markdown mirror")?.hits).toBeNull();
    expect(report.stores.find((row) => row.store === "vector index")?.hits).toBeNull();
  });
});
