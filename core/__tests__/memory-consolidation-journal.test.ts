/**
 * "Undo that" on a nightly memory tidy-up: the undo journal row names the run, and the voice undo restores that run's
 * saved rows, not only a sentence. Rows and files are injected; nothing reads a clock, a disk or a microphone.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  EMPTY_CONDUCT,
  journalConsolidation,
  loadConduct,
  reduceVoice,
  reopenConsolidation,
  saveConduct,
} from "../../src/lib/friday/assistant-conduct";
import type { MemoryItem } from "../../src/lib/friday/self/memory-engine";
import {
  applyConsolidation,
  consolidationRuns,
  onConsolidationRun,
  planConsolidation,
  resetConsolidationState,
  undoConsolidation,
  type ConsolidationFiles,
  type ConsolidationTarget,
} from "../../src/lib/friday/self/memory-consolidator";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 3, 0, 0);

const item = (id: string, n: number, over: Partial<MemoryItem> = {}): MemoryItem => ({
  id,
  tier: "episodic",
  title: `title ${id}`,
  text: `alpha${n} beta${n} gamma${n} delta${n} fact`.replace(
    /\d/g,
    (d) => "abcdefghij"[Number(d)] ?? "z",
  ),
  tags: ["note"],
  source: "chat",
  confidence: 0.4,
  createdAt: NOW - 90 * DAY,
  updatedAt: NOW - 90 * DAY,
  lastUsedAt: 0,
  uses: 0,
  pinned: false,
  kind: "episodic",
  ...over,
});

function setup() {
  const store: MemoryItem[] = [
    item("old", 1),
    ...Array.from({ length: 30 }, (_, n) =>
      item(`ok-${n}`, 10 + n, {
        updatedAt: NOW - DAY,
        lastUsedAt: NOW - DAY,
        createdAt: NOW - DAY,
      }),
    ),
  ];
  const target: ConsolidationTarget = {
    rows: () => store,
    apply: (changes, now) => {
      for (const { id, patch } of changes) {
        const hit = store.find((row) => row.id === id);
        if (hit) Object.assign(hit, patch, { updatedAt: now });
      }
      return changes.length;
    },
    restore: (rows) => {
      for (const saved of rows) {
        const at = store.findIndex((row) => row.id === saved.id);
        if (at >= 0) store[at] = JSON.parse(JSON.stringify(saved));
      }
      return rows.length;
    },
    isForgotten: () => false,
  };
  const bodies = new Map<string, unknown>();
  const files: ConsolidationFiles = {
    write: async (kind, name, body) => {
      bodies.set(`${kind}/${name}`, JSON.parse(JSON.stringify(body)));
      return true;
    },
    read: async (kind, name) => {
      const found = bodies.get(`${kind}/${name}`);
      return found === undefined ? null : JSON.parse(JSON.stringify(found));
    },
    list: async () => [],
  };
  return { store, target, files };
}

beforeEach(() => resetConsolidationState());

describe("memory tidy-up in the undo journal", () => {
  it("adds one row per run, names the run, and survives a save and a load", () => {
    const run = {
      runId: "cons-a-b",
      at: NOW,
      title: "Tidied memory: 1 moved to History",
      undo: "Put 1 memories back as they were.",
    };
    const once = journalConsolidation(EMPTY_CONDUCT, run);
    expect(once.journal).toHaveLength(1);
    expect(once.journal[0]).toMatchObject({
      runId: "cons-a-b",
      outcome: "ran",
      tier: "reversible",
    });
    expect(journalConsolidation(once, run)).toBe(once);
    const loaded = loadConduct(JSON.parse(JSON.stringify(saveConduct(once))));
    expect(loaded.journal[0]?.runId).toBe("cons-a-b");
    expect(journalConsolidation(EMPTY_CONDUCT, { ...run, undoneAt: NOW }).journal[0]?.outcome).toBe(
      "undone",
    );
  });

  it("'undo that' reaches the run and restores the rows, not just the words", async () => {
    const { store, target, files } = setup();
    const before = JSON.stringify(store);
    const seen: string[] = [];
    const stop = onConsolidationRun((entry) => seen.push(entry.runId));
    const report = await applyConsolidation(planConsolidation(target.rows(), NOW), {
      dial: "full",
      now: NOW,
      target,
      files,
      isHalted: () => false,
      rebuildMirror: async () => undefined,
      notify: false,
    });
    stop();
    expect(report.status).toBe("applied");
    expect(store.find((row) => row.id === "old")?.tier).toBe("archived");
    expect(seen).toEqual([report.runId]);

    let conduct = EMPTY_CONDUCT;
    for (const run of consolidationRuns()) conduct = journalConsolidation(conduct, run);
    const heard = reduceVoice(conduct, "undo that", NOW + 1000);
    expect(heard.decision).toBe("cancel");
    expect(heard.action).toBe("undone");
    expect(heard.undoRun).toBe(report.runId);

    const undone = await undoConsolidation(heard.undoRun as string, {
      target,
      files,
      rebuildMirror: async () => undefined,
    });
    expect(undone).toEqual({ ok: true, restored: 1, keptNewer: 0 });
    expect(JSON.stringify(store)).toBe(before);
  });

  it("an ordinary step has no run to restore, and a failed restore reopens the row", () => {
    const plain = reduceVoice(
      {
        ...EMPTY_CONDUCT,
        journal: [
          {
            at: NOW,
            tier: "reversible",
            title: "Renamed a note",
            outcome: "ran",
            undo: "Reverted.",
          },
        ],
      },
      "undo that",
      NOW,
    );
    expect(plain.undoRun).toBeUndefined();
    const conduct = journalConsolidation(EMPTY_CONDUCT, {
      runId: "cons-x-y",
      at: NOW,
      title: "Tidied memory",
      undo: "Put 2 memories back.",
    });
    const heard = reduceVoice(conduct, "undo that", NOW);
    expect(heard.state.journal[0]?.outcome).toBe("undone");
    expect(reopenConsolidation(heard.state, "cons-x-y").journal[0]?.outcome).toBe("ran");
  });

  it("says plainly when the saved copy is gone, and does not claim an undo", async () => {
    const { target, files } = setup();
    const result = await undoConsolidation("cons-missing-1", { target, files });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("saved copy");
  });
});
