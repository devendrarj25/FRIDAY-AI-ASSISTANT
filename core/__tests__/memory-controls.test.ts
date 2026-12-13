/**
 * The owner's memory verbs, each separate: pause leaves every row, reset snapshots first and needs a second
 * confirmation, off the record writes nothing in any path (engine, episode, extractor gate, consolidator, library
 * chunk, mirror), delete by source removes only that source, and "what did you use" lists the real ids of the last turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { admitMemory, resetMemoryFabric } from "../../src/lib/friday/brain/memory-fabric";
import { recordEpisode } from "../../src/lib/friday/brain/memory-capture";
import { gateWrite } from "../../src/lib/friday/brain/memory-policy";
import { userProfile } from "../../src/lib/friday/brain/user-profile";
import { everydayPlan } from "../../src/lib/friday/everyday";
import { flushPendingState } from "../../src/lib/friday/persist";
import { preferences } from "../../src/lib/friday/preferences";
import { consolidateEvent } from "../../src/lib/friday/self/memory-consolidate";
import {
  RESET_CONFIRM_MS,
  RESET_SNAPSHOT_KEY,
  cancelReset,
  confirmReset,
  decideImport,
  deleteBySource,
  forgetVerified,
  IMPORT_MAX_LINES,
  memoryPaused,
  offRecord,
  pauseMemory,
  requestReset,
  restoreReset,
  scheduleMirrorSync,
  setOffRecord,
  sourceGroups,
  sourceKeyOf,
  whatDidYouUse,
} from "../../src/lib/friday/self/memory-controls";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { isUntrustedOriginName } from "../../src/lib/friday/self/memory-cues";
import { useMemoryVaultForTests, primeMemoryVault } from "../../src/lib/friday/self/memory-vault";

const local = new Map<string, string>();
const kernelCalls: string[] = [];
/** The engine starts with its first-run rows; the tests count against them. */
let base = 0;

function stubWindow(): void {
  local.clear();
  kernelCalls.length = 0;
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
      isDesktop: true,
      kernel: async (method: string) => {
        kernelCalls.push(method);
        return { ok: true };
      },
    },
  });
}

const fact = (text: string, source = "chat") =>
  memory.remember({
    tier: "semantic",
    kind: "decision",
    title: text.slice(0, 30),
    text,
    source,
  });

describe("memory controls", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
    preferences.reset();
    cancelReset();
    base = memory.getSnapshot().items.length;
  });
  afterEach(() => {
    flushPendingState();
    preferences.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("pause stops new chat memory and changes no stored row", () => {
    fact("the courier comes on tuesday mornings at nine");
    fact("the printer is on the second floor near stairs");
    const before = JSON.stringify(memory.getSnapshot().items);
    pauseMemory(true);
    expect(memoryPaused()).toBe(true);
    expect(JSON.stringify(memory.getSnapshot().items)).toBe(before);
    expect(
      gateWrite({
        text: "the sofa is green and large",
        title: "sofa",
        durability: "lasting",
      } as never).action,
    ).toBe("refuse");
    pauseMemory(false);
    expect(memoryPaused()).toBe(false);
    expect(memory.getSnapshot().items).toHaveLength(base + 2);
  });

  it("reset takes the snapshot first, deletes nothing until the second confirmation, and can be undone", () => {
    fact("the courier comes on tuesday mornings at nine");
    fact("the printer is on the second floor near stairs");
    const offer = requestReset(1_000);
    expect(offer.rows).toBe(base + 2);
    expect(memory.getSnapshot().items).toHaveLength(base + 2);
    expect(JSON.parse(local.get(RESET_SNAPSHOT_KEY) ?? flushAndGet()).items).toHaveLength(base + 2);

    expect(confirmReset("reset-wrong", 2_000).ok).toBe(false);
    expect(memory.getSnapshot().items).toHaveLength(base + 2);
    // the first confirmation attempt with the wrong token must not have spent the offer
    const done = confirmReset(offer.token, 2_000);
    expect(done.ok).toBe(true);
    expect(memory.getSnapshot().items).toHaveLength(0);
    // a token works once
    expect(confirmReset(offer.token, 2_001).ok).toBe(false);
    expect(restoreReset()).toBeGreaterThan(0);
    expect(memory.getSnapshot().items.some((row) => row.text.includes("printer"))).toBe(true);
  });

  it("an expired reset offer is refused and deletes nothing", () => {
    fact("the courier comes on tuesday mornings at nine");
    const offer = requestReset(1_000);
    const late = confirmReset(offer.token, 1_000 + RESET_CONFIRM_MS + 1);
    expect(late.ok).toBe(false);
    expect(memory.getSnapshot().items).toHaveLength(base + 1);
  });

  it("off the record writes no row, episode, consolidated row, library chunk or mirror call", () => {
    setOffRecord(true);
    expect(offRecord()).toBe(true);
    expect(fact("the spare key is under the blue flowerpot").id).toBe("withheld");
    expect(
      recordEpisode({ text: "I told you the spare key is under the pot", context: "chat" }),
    ).toBeNull();
    const admitted = admitMemory({
      title: "Key",
      text: "the spare key is under the blue flowerpot",
      source: "chat",
      explicit: true,
    });
    expect(admitted.item === null || admitted.item.id === "withheld").toBe(true);
    const consolidated = consolidateEvent({
      title: "Key",
      text: "the owner always keeps the spare key under the blue flowerpot",
      source: "chat",
      ok: true,
      sourced: true,
    } as never);
    expect(consolidated.item === null || consolidated.item.id === "withheld").toBe(true);
    expect(
      memory.remember({
        tier: "semantic",
        kind: "episodic",
        title: "Doc · chunk 1/1",
        text: "an imported document chunk about invoices and their dates",
        source: "library:doc1/chunk-0",
        provenance: "imported-document",
      }).id,
    ).toBe("withheld");
    expect(memory.getSnapshot().items).toHaveLength(base);
    scheduleMirrorSync();
    vi.advanceTimersByTime(10_000);
    expect(kernelCalls).toEqual([]);

    setOffRecord(false);
    expect(fact("the spare key is under the blue flowerpot").id).not.toBe("withheld");
  });

  it("delete by source removes only that source and groups rows the way the owner names them", () => {
    fact("alpha fact from a pdf about invoices and dates", "library:doc1/chunk-0");
    fact("beta fact from a pdf about contracts and terms", "library:doc2/chunk-0");
    fact("gamma fact the owner said in chat about the printer", "chat");
    fact("delta fact from a connected app about the calendar", "mcp:client-1");
    const groups = sourceGroups(
      memory.getSnapshot().items.filter((row) => sourceKeyOf(row) !== "other"),
    );
    expect(groups.map((group) => group.key).sort()).toEqual([
      "chat",
      "library:doc1",
      "library:doc2",
      "mcp",
    ]);
    expect(sourceKeyOf({ source: "voice" })).toBe("voice");
    expect(sourceKeyOf({ source: "dreaming" })).toBe("dreaming");

    const report = deleteBySource("library:doc1");
    expect(report.ids).toHaveLength(1);
    const left = memory
      .getSnapshot()
      .items.filter((row) => sourceKeyOf(row) !== "other" && row.source !== "first-run")
      .map((row) => row.source)
      .sort();
    expect(left).toEqual(["chat", "library:doc2/chunk-0", "mcp:client-1"]);
  });

  it("what did you use lists the real ids of the last turn, and says so when nothing was used", () => {
    expect(whatDidYouUse().ids).toEqual([]);
    expect(whatDidYouUse().text).toContain("did not draw");
    const a = fact("the courier comes on tuesday mornings at nine");
    const b = fact("the printer is on the second floor near stairs");
    memory.noteRecall([a.id, b.id], {
      used: [
        {
          id: a.id,
          title: a.title,
          score: 1,
          source: "chat",
          tier: "semantic",
          channels: ["lexical"],
        },
        {
          id: b.id,
          title: b.title,
          score: 0.8,
          source: "chat",
          tier: "semantic",
          channels: ["lexical"],
        },
      ],
      withheld: [{ id: "x9", reason: "stale" }],
      strategy: "hybrid",
      degraded: false,
      tokens: 40,
      ms: 3,
    });
    const used = whatDidYouUse();
    expect(used.ids).toEqual([a.id, b.id]);
    expect(used.text).toContain(`[${a.id}]`);
    expect(used.text).toContain("held back 1");
    expect(everydayPlan("what did you use")?.text).toBe(used.text);
    expect(everydayPlan("kya tum yaad se bol rahe ho")?.text).toBe(used.text);
  });

  it("'forget that' still removes the recalled row through the verified funnel", () => {
    const a = fact("the courier comes on tuesday mornings at nine");
    memory.noteRecall([a.id]);
    const plan = everydayPlan("forget that", Date.now());
    expect(plan?.kind).toBe("forget");
    expect(memory.getSnapshot().items.some((row) => row.id === a.id)).toBe(false);
  });
});

describe("forget and the Markdown mirror", () => {
  const stubbed = () => {
    const calls: string[] = [];
    const call = (async (method: string) => {
      calls.push(method);
      return { ok: true, hits: 0 };
    }) as never;
    return {
      calls,
      deps: {
        call,
        scrub: async () => ({ dropped: 0, files: 0 }),
        sqlite: async () => null,
        vector: async () => null,
      },
    };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
    preferences.reset();
  });
  afterEach(() => {
    flushPendingState();
    preferences.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rebuilds the mirror after a forget while the mirror is on", async () => {
    const row = fact("the courier comes on tuesday mornings at nine");
    const { calls, deps } = stubbed();
    await forgetVerified({ id: row.id }, deps);
    expect(calls).toContain("memmirror.rebuild");
  });

  it("writes no mirror after a forget while the mirror is switched off", async () => {
    preferences.setToggle("memMirror", false);
    const row = fact("the courier comes on tuesday mornings at nine");
    const { calls, deps } = stubbed();
    await forgetVerified({ id: row.id }, deps);
    expect(calls).not.toContain("memmirror.rebuild");
    expect(calls).toContain("memmirror.verify_absent");
  });

  it("writes no mirror after a forget while memory is off the record", async () => {
    preferences.setToggle("memIncognito", true);
    const row = fact("the courier comes on tuesday mornings at nine");
    const { calls, deps } = stubbed();
    await forgetVerified({ id: row.id }, deps);
    expect(calls).not.toContain("memmirror.rebuild");
  });
});

describe("an approved import goes through the write funnel", () => {
  const entry = {
    id: "imp1",
    name: "notes.md",
    chars: 100,
    preview: "",
    taint: true,
    status: "pending" as const,
    sha256: "ab".repeat(32),
  };
  const callWith = (lines: string[], seen: Record<string, unknown>[] = []) =>
    (async (method: string, params: Record<string, unknown>) => {
      seen.push({ method, ...params });
      return { ok: true, lines };
    }) as never;
  const importedRows = () =>
    memory.getSnapshot().items.filter((row) => row.source === "import:notes.md");

  beforeEach(() => {
    stubWindow();
    memory.resetForTests();
    resetMemoryFabric();
    userProfile.resetForTests();
    preferences.reset();
  });
  afterEach(() => {
    useMemoryVaultForTests(undefined);
    vi.unstubAllGlobals();
  });

  it("names the import origin as untrusted", () => {
    expect(isUntrustedOriginName("import:notes.md")).toBe(true);
  });

  it("binds the approval to the reviewed digest", async () => {
    const seen: Record<string, unknown>[] = [];
    await decideImport(entry, true, callWith(["the courier comes on tuesday"], seen));
    expect(seen[0]).toMatchObject({ method: "memmirror.decide_import", id: "imp1", approve: true });
    expect(seen[0]?.["digest"]).toBe(entry.sha256);
  });

  it("stores a line as a tainted row, never a pinned fact", async () => {
    await decideImport(entry, true, callWith(["I always want every report as a table"]));
    const rows = importedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.taint).toBe(true);
  });

  it("refuses a credential-like line", async () => {
    const key = ["sk", "live", "0123456789abcdefABCDEF"].join("-");
    const stored = await decideImport(entry, true, callWith([`my api key is ${key}`]));
    expect(stored).toBe(0);
    expect(JSON.stringify(memory.getSnapshot().items)).not.toContain(key);
  });

  it("seals a private line in the vault and stores nothing without one", async () => {
    const line = "the doctor said my blood pressure medicine dose changed";
    expect(await decideImport(entry, true, callWith([line]))).toBe(0);
    expect(JSON.stringify(memory.getSnapshot().items)).not.toContain("blood pressure");
    const vault = new Map<string, { title: string; text: string }>();
    useMemoryVaultForTests({
      status: async () => ({ available: true }),
      get: async () => ({}),
      set: async (id, value) => {
        vault.set(id, value);
        return { ok: true };
      },
      remove: async () => ({ removed: 0 }),
    });
    await primeMemoryVault();
    expect(await decideImport(entry, true, callWith([line]))).toBe(1);
    expect(importedRows().every((row) => row.sensitivity === "sensitive")).toBe(true);
    expect(JSON.stringify(memory.getSnapshot().items)).not.toContain("blood pressure");
  });

  it("stores nothing when the kernel says the file changed since review", async () => {
    const call = (async () => ({ ok: false, error: "changed since review" })) as never;
    expect(await decideImport(entry, true, call)).toBe(0);
    expect(importedRows()).toHaveLength(0);
  });

  it("caps how many lines one approval can store", async () => {
    const words = ["copper", "violet", "anchor", "meadow", "harbor", "lantern", "falcon", "quartz"];
    const word = (n: number, shift: number) => words[Math.floor(n / shift) % words.length];
    const lines = Array.from(
      { length: 1000 },
      (_, n) =>
        `the ${word(n, 1)} box in room ${word(n, 8)} holds ${word(n, 64)} spare cables number ${n}`,
    );
    const stored = await decideImport(entry, true, callWith(lines));
    expect(stored).toBeGreaterThan(0);
    expect(stored).toBeLessThanOrEqual(IMPORT_MAX_LINES);
    expect(importedRows().length).toBeLessThanOrEqual(IMPORT_MAX_LINES);
  });
});

function flushAndGet(): string {
  flushPendingState();
  return local.get(RESET_SNAPSHOT_KEY) ?? "{}";
}
