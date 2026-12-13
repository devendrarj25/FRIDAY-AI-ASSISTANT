/**
 * The nightly memory consolidator: a deterministic plan, a 25 percent guard, a "before" copy that really restores,
 * the dial, and Stop everything. Rows, clock, files and the knowledge base are injected, so no date, disk or network
 * is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brainKnowledge } from "../../src/lib/friday/brain/knowledge-base";
import { resetMemoryFabric } from "../../src/lib/friday/brain/memory-fabric";
import { memory, type MemoryItem } from "../../src/lib/friday/self/memory-engine";
import {
  CONSOLIDATION_CONFIG,
  applyConsolidation,
  consolidationDue,
  consolidationRuns,
  describePlan,
  destructiveShare,
  dialFromLevel,
  parseConsolidationConfig,
  planConsolidation,
  refineWithJudge,
  reportLine,
  resetConsolidationState,
  rowSignals,
  runConsolidation,
  scoreRow,
  splitByDial,
  undoConsolidation,
  type ApplyContext,
  type ConsolidationFileKind,
  type ConsolidationFiles,
  type ConsolidationTarget,
  type PlanOp,
  type Proposal,
} from "../../src/lib/friday/self/memory-consolidator";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 3, 0, 0);

/** A pseudo-word that is unique per (slot, n), so two generated rows never look alike to the similarity check. */
const word = (slot: string, n: number) => {
  let out = "";
  let rest = n + 1;
  while (rest > 0) {
    out = String.fromCharCode(97 + ((rest - 1) % 26)) + out;
    rest = Math.floor((rest - 1) / 26);
  }
  return `${slot}${out}`;
};

const fact = (n: number) =>
  `${word("zq", n)} ${word("xv", n)} ${word("kj", n)} ${word("wy", n)} fact`;

function row(id: string, text: string, over: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id,
    tier: "episodic",
    title: `title ${id}`,
    text,
    tags: ["note"],
    source: "chat",
    confidence: 0.5,
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
    lastUsedAt: NOW - 2 * DAY,
    uses: 0,
    pinned: false,
    kind: "episodic",
    ...over,
  };
}

const stale = (id: string, n: number, over: Partial<MemoryItem> = {}) =>
  row(id, fact(n), {
    confidence: 0.3,
    createdAt: NOW - 90 * DAY,
    updatedAt: NOW - 90 * DAY,
    lastUsedAt: 0,
    ...over,
  });

const healthy = (id: string, n: number, over: Partial<MemoryItem> = {}) => row(id, fact(n), over);

/** Healthy filler so a few changes stay far below the guard. */
const pad = (count = 40) => Array.from({ length: count }, (_, n) => healthy(`pad-${n}`, 900 + n));

const recurring = (id: string, n: number, over: Partial<MemoryItem> = {}) =>
  row(id, fact(n), { verified: true, confidence: 0.8, uses: 3, ...over });

/** An in-memory stand-in for the memory engine: same contract, rows kept in a plain array. */
function fakeTarget(initial: MemoryItem[], forgotten: ReadonlySet<string> = new Set()) {
  const store = initial.map((item) => JSON.parse(JSON.stringify(item)) as MemoryItem);
  const calls = { apply: 0, restore: 0 };
  const target: ConsolidationTarget & { store: MemoryItem[]; calls: typeof calls } = {
    store,
    calls,
    rows: () => store,
    apply: (changes, now) => {
      calls.apply += 1;
      let n = 0;
      for (const { id, patch } of changes) {
        const hit = store.find((item) => item.id === id);
        if (!hit) continue;
        Object.assign(hit, patch, { updatedAt: now });
        n += 1;
      }
      return n;
    },
    restore: (rows) => {
      calls.restore += 1;
      let n = 0;
      for (const saved of rows) {
        const at = store.findIndex((item) => item.id === saved.id);
        const copy = JSON.parse(JSON.stringify(saved)) as MemoryItem;
        if (at < 0) store.push(copy);
        else store[at] = copy;
        n += 1;
      }
      return n;
    },
    isForgotten: (item) => forgotten.has(item.id),
  };
  return target;
}

function fakeFiles() {
  const bodies = new Map<string, unknown>();
  const log: string[] = [];
  const files: ConsolidationFiles & { bodies: Map<string, unknown>; log: string[] } = {
    bodies,
    log,
    write: async (kind: ConsolidationFileKind, name: string, body: unknown) => {
      log.push(`write:${kind}/${name}`);
      bodies.set(`${kind}/${name}`, JSON.parse(JSON.stringify(body)));
      return true;
    },
    read: async (kind: ConsolidationFileKind, name: string) => {
      const found = bodies.get(`${kind}/${name}`);
      return found === undefined ? null : JSON.parse(JSON.stringify(found));
    },
    list: async (kind: ConsolidationFileKind) =>
      [...bodies.keys()]
        .filter((key) => key.startsWith(`${kind}/`))
        .map((key) => key.slice(kind.length + 1)),
  };
  return files;
}

/** A tiny knowledge base: promote and belief steps add ids here, an undo removes them. */
function fakeKnowledge() {
  const ids: string[] = [];
  return {
    ids,
    knowledgeIds: () => [...ids],
    deriveBelief: (item: MemoryItem) => void ids.push(`kn-${item.id}`),
    forgetBelief: (id: string) => {
      const at = ids.indexOf(id);
      if (at >= 0) ids.splice(at, 1);
      return at >= 0;
    },
  };
}

function fakePromote(target: ConsolidationTarget, knowledge: ReturnType<typeof fakeKnowledge>) {
  return (item: MemoryItem) => {
    target.apply([{ id: item.id, patch: { tier: "semantic" } }], NOW);
    knowledge.ids.push(`kn-${item.id}`);
    return true;
  };
}

const sorted = (rows: readonly MemoryItem[]) =>
  JSON.stringify([...rows].sort((a, b) => (a.id < b.id ? -1 : 1)));

const ctx = (
  target: ConsolidationTarget,
  files: ConsolidationFiles,
  over: Partial<ApplyContext> = {},
): ApplyContext => {
  const knowledge = fakeKnowledge();
  return {
    dial: "full",
    now: NOW,
    target,
    files,
    isHalted: () => false,
    promote: fakePromote(target, knowledge),
    deriveBelief: knowledge.deriveBelief,
    knowledgeIds: knowledge.knowledgeIds,
    rebuildMirror: async () => undefined,
    notify: false,
    ...over,
  };
};

beforeEach(() => {
  resetConsolidationState();
});

describe("config", () => {
  it("ships weights that add up to one and a guard of a quarter", () => {
    const w = CONSOLIDATION_CONFIG.weights;
    expect(
      w.relevance + w.frequency + w.diversity + w.recency + w.consolidation + w.richness,
    ).toBeCloseTo(1, 5);
    expect(CONSOLIDATION_CONFIG.maxDestructiveShare).toBe(0.25);
  });

  it("clamps a damaged table and never loosens the guard", () => {
    const parsed = parseConsolidationConfig({
      weights: { relevance: 9, frequency: "x" },
      guard: { maxDestructiveShare: 0.9 },
      window: { startHour: 99 },
    });
    expect(parsed.weights.relevance).toBe(1);
    expect(parsed.weights.frequency).toBe(0.24);
    expect(parsed.maxDestructiveShare).toBe(0.25);
    expect(parsed.window.startHour).toBe(23);
    expect(parseConsolidationConfig(null).thresholds.promote).toBe(0.3);
  });
});

describe("scoring", () => {
  it("is a weighted sum of six signals in 0..1", () => {
    const item = recurring("a", 1, { relatedIds: ["b"], context: "chat", consolidations: 2 });
    const s = rowSignals(item, NOW);
    for (const value of Object.values(s)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    const w = CONSOLIDATION_CONFIG.weights;
    const expected =
      w.relevance * s.relevance +
      w.frequency * s.frequency +
      w.diversity * s.diversity +
      w.recency * s.recency +
      w.consolidation * s.consolidation +
      w.richness * s.richness;
    expect(scoreRow(item, NOW)).toBeCloseTo(expected, 6);
  });

  it("ranks a used, recent row above an old unused one", () => {
    expect(scoreRow(recurring("a", 1), NOW)).toBeGreaterThan(scoreRow(stale("b", 2), NOW));
    expect(scoreRow(stale("b", 2), NOW)).toBeLessThan(CONSOLIDATION_CONFIG.thresholds.demote);
  });
});

describe("plan", () => {
  it("is deterministic: any row order gives the same plan", () => {
    const rows = [
      healthy("h1", 1),
      stale("s1", 2),
      recurring("r1", 3),
      healthy("d1", 4),
      healthy("d2", 4, { updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
    ];
    const a = planConsolidation(rows, NOW);
    const b = planConsolidation([...rows].reverse(), NOW);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.ops.map((op) => op.op).sort()).toEqual(["demote", "merge", "promote"]);
  });

  it("does not fold two rows that only differ by a value, and does not fold across tiers or taint", () => {
    const rows = [
      row("p6", "my phone is a Pixel 6 Pro", { kind: "semantic", tier: "semantic" }),
      row("p9", "my phone is a Pixel 9", { kind: "semantic", tier: "semantic" }),
      row("t1", fact(5), { taint: true }),
      row("t2", fact(5)),
      row("e1", fact(6), { tier: "episodic" }),
      row("e2", fact(6), { tier: "semantic" }),
    ];
    const plan = planConsolidation(rows, NOW);
    expect(plan.ops.filter((op) => op.op === "merge")).toHaveLength(0);
  });

  it("plans a 300-row seeded store as expected and stays under the guard", () => {
    const rows: MemoryItem[] = [];
    for (let n = 0; n < 40; n += 1) {
      rows.push(healthy(`orig-${n}`, n, { uses: 1 }));
      rows.push(healthy(`copy-${n}`, n, { lastUsedAt: 0, updatedAt: NOW - 5 * DAY }));
    }
    for (let n = 0; n < 30; n += 1) rows.push(stale(`stale-${n}`, 100 + n));
    for (let n = 0; n < 20; n += 1) rows.push(recurring(`rec-${n}`, 200 + n));
    for (let n = 0; n < 170; n += 1) rows.push(healthy(`ok-${n}`, 300 + n));
    expect(rows).toHaveLength(300);
    const plan = planConsolidation(rows, NOW);
    const merges = plan.ops.filter((op) => op.op === "merge");
    expect(merges).toHaveLength(40);
    expect(
      merges.every((op) => op.op === "merge" && op.keeperId.startsWith("orig-") && op.exact),
    ).toBe(true);
    expect(plan.ops.filter((op) => op.op === "demote")).toHaveLength(30);
    expect(plan.ops.filter((op) => op.op === "promote")).toHaveLength(20);
    expect(plan.ops.filter((op) => op.op === "expire")).toHaveLength(0);
    expect(plan.active).toBe(300);
    expect(plan.destructive).toBe(70);
    expect(plan.share).toBeCloseTo(70 / 300, 6);
    expect(plan.guardTripped).toBe(false);
  });

  it("never plans a pinned, first-run, identity or forgotten row", () => {
    const rows = [
      stale("pin", 1, { pinned: true }),
      stale("first", 2, { source: "first-run" }),
      stale("ident", 3, { tags: ["identity"] }),
      stale("gone", 4),
      stale("dup-of-pin", 1),
    ];
    const plan = planConsolidation(rows, NOW, { isForgotten: (r) => r.id === "gone" });
    const touched = new Set(
      plan.ops.flatMap((op) => (op.op === "merge" ? [op.keeperId, ...op.loserIds] : [op.id])),
    );
    for (const id of ["pin", "first", "ident", "gone"]) expect(touched.has(id)).toBe(false);
    expect(plan.protectedRows).toBe(4);
  });

  it("promotes only verified, recurring, trusted episodes and derives a belief once", () => {
    const rows = [
      recurring("ok", 1),
      recurring("tainted", 2, { taint: true }),
      recurring("private", 3, { sensitivity: "sensitive", text: "stub" }),
      recurring("unverified", 4, { verified: false }),
      recurring("once", 5, { uses: 1 }),
      recurring("sem", 6, { tier: "semantic", kind: "semantic", relatedIds: ["x"] }),
      recurring("sem-done", 7, { tier: "semantic", kind: "semantic", relatedIds: ["x"] }),
    ];
    const plan = planConsolidation(rows, NOW, { beliefSources: new Set(["sem-done"]) });
    expect(
      plan.ops.filter((op) => op.op === "promote").map((op) => (op as { id: string }).id),
    ).toEqual(["ok"]);
    expect(
      plan.ops.filter((op) => op.op === "belief").map((op) => (op as { id: string }).id),
    ).toEqual(["sem"]);
    expect(
      planConsolidation(rows, NOW, { learn: false }).ops.filter(
        (op) => op.op === "promote" || op.op === "belief",
      ),
    ).toHaveLength(0);
  });

  it("expires a row past its date, and a recurring preference counts as evidence", () => {
    const rows = [
      healthy("late", 1, { expiresAt: NOW - 1000 }),
      row("pref", "i prefer short answers always", {
        tier: "permanent",
        kind: "preference",
        verified: true,
        confidence: 0.9,
        uses: 3,
      }),
    ];
    const plan = planConsolidation(rows, NOW, { recurring: new Set(["pref"]) });
    expect(plan.ops.some((op) => op.op === "expire" && op.id === "late")).toBe(true);
    expect(plan.ops.some((op) => op.op === "belief" && op.id === "pref")).toBe(true);
  });

  it("splits by the dial", () => {
    const rows = [
      recurring("r", 1),
      stale("s", 2),
      healthy("a", 3, { verified: true }),
      healthy("b", 3, { verified: true, updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
      healthy("c", 4),
      healthy("d", 4, { updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
    ];
    const plan = planConsolidation(rows, NOW);
    const kinds = (ops: PlanOp[]) => ops.map((op) => `${op.op}`).sort();
    expect(kinds(splitByDial(plan, "ask").auto)).toEqual([]);
    expect(kinds(splitByDial(plan, "full").ask)).toEqual([]);
    const balanced = splitByDial(plan, "balanced");
    expect(kinds(balanced.auto)).toEqual(["merge", "promote"]);
    expect(kinds(balanced.ask)).toEqual(["demote", "merge"]);
    expect(dialFromLevel("strict")).toBe("ask");
    expect(dialFromLevel("balanced")).toBe("balanced");
    expect(dialFromLevel("trusted")).toBe("balanced");
    expect(dialFromLevel("full")).toBe("full");
    expect(describePlan(plan.ops)).toContain("duplicates folded");
  });
});

describe("apply", () => {
  function seeded() {
    const rows: MemoryItem[] = [];
    for (let n = 0; n < 40; n += 1) {
      rows.push(healthy(`orig-${n}`, n, { uses: 1 }));
      rows.push(healthy(`copy-${n}`, n, { lastUsedAt: 0, updatedAt: NOW - 5 * DAY }));
    }
    for (let n = 0; n < 30; n += 1) rows.push(stale(`stale-${n}`, 100 + n));
    for (let n = 0; n < 20; n += 1) rows.push(recurring(`rec-${n}`, 200 + n));
    for (let n = 0; n < 170; n += 1) rows.push(healthy(`ok-${n}`, 300 + n));
    return rows;
  }

  it("applies the seeded plan, reports exactly the diff, is a no-op the second time and undoes byte for byte", async () => {
    const target = fakeTarget(seeded());
    const files = fakeFiles();
    const knowledge = fakeKnowledge();
    const base = ctx(target, files, {
      promote: fakePromote(target, knowledge),
      deriveBelief: knowledge.deriveBelief,
      knowledgeIds: knowledge.knowledgeIds,
    });
    const before = sorted(target.store);

    const plan = planConsolidation(target.rows(), NOW);
    const report = await applyConsolidation(plan, base);

    expect(report.status).toBe("applied");
    expect(report.learned.promoted).toBe(20);
    expect(report.learned.beliefs).toBe(20);
    expect(report.changed.merged).toBe(40);
    expect(report.changed.kept).toBe(40);
    expect(report.dropped.demoted).toBe(30);
    expect(report.dropped.expired).toBe(0);
    expect(report.guardTripped).toBe(false);

    const archivedNow = target.store.filter((item) => item.tier === "archived");
    expect(archivedNow).toHaveLength(70);
    expect(archivedNow.filter((item) => item.invalidReason === "history")).toHaveLength(
      report.dropped.demoted,
    );
    expect(
      archivedNow.filter((item) => item.invalidReason?.startsWith("merged into ")),
    ).toHaveLength(report.changed.merged);
    expect(target.store.filter((item) => item.tier === "semantic")).toHaveLength(
      report.learned.promoted,
    );
    expect(target.store).toHaveLength(300);

    // The same pass over the result plans nothing and writes nothing.
    const writesBefore = files.log.length;
    const again = planConsolidation(target.rows(), NOW, {
      beliefSources: new Set(knowledge.ids.map((id) => id.slice(3))),
    });
    expect(again.ops).toEqual([]);
    const second = await applyConsolidation(again, base);
    expect(second.status).toBe("empty");
    expect(files.log.length).toBe(writesBefore);

    // Undo returns every row to the saved copy and removes the beliefs the run created.
    const undone = await undoConsolidation(report.runId as string, {
      target,
      files,
      forgetBelief: knowledge.forgetBelief,
      rebuildMirror: async () => undefined,
      now: NOW,
    });
    expect(undone.ok).toBe(true);
    expect(sorted(target.store)).toBe(before);
    expect(knowledge.ids).toEqual([]);
    expect((await undoConsolidation(report.runId as string, { target, files })).ok).toBe(false);
  });

  it("an undo keeps the newer words of a row the owner edited after the run", async () => {
    const target = fakeTarget([stale("s", 1), stale("s2", 2), ...pad()]);
    const files = fakeFiles();
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files),
    );
    expect(report.dropped.demoted).toBe(2);
    const edited = target.store.find((item) => item.id === "s2")!;
    edited.text = "the owner rewrote this after the tidy-up";
    edited.updatedAt = NOW + 5 * 60_000;
    const undone = await undoConsolidation(report.runId as string, {
      target,
      files,
      rebuildMirror: async () => undefined,
    });
    expect(undone).toEqual({ ok: true, restored: 1, keptNewer: 1 });
    expect(target.store.find((item) => item.id === "s")?.tier).toBe("episodic");
    expect(target.store.find((item) => item.id === "s2")?.text).toBe(
      "the owner rewrote this after the tidy-up",
    );
  });

  it("writes the saved copy before the first change", async () => {
    const target = fakeTarget([recurring("r", 1), stale("s", 2), ...pad()]);
    const files = fakeFiles();
    const order: string[] = [];
    const realApply = target.apply;
    target.apply = (changes, now) => {
      order.push("apply");
      return realApply(changes, now);
    };
    const realWrite = files.write;
    files.write = async (kind, name, body) => {
      order.push(`write:${kind}`);
      return realWrite(kind, name, body);
    };
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files),
    );
    expect(order[0]).toBe("write:consolidations");
    expect(order.indexOf("apply")).toBeGreaterThan(0);
    const saved = files.bodies.get(`consolidations/${report.runId}`) as {
      rows: MemoryItem[];
      status: string;
    };
    expect(saved.status).toBe("done");
    expect(saved.rows.map((item) => item.id).sort()).toEqual(["r", "s"]);
  });

  it("changes nothing when the saved copy cannot be written", async () => {
    const target = fakeTarget([stale("s", 2), ...pad()]);
    const files = fakeFiles();
    files.write = async () => false;
    const before = sorted(target.store);
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files),
    );
    expect(report.status).toBe("failed");
    expect(target.calls.apply).toBe(0);
    expect(sorted(target.store)).toBe(before);
  });

  it("refuses a plan that would change 26 percent and writes nothing", async () => {
    const rows = [
      ...Array.from({ length: 26 }, (_, n) => stale(`s${n}`, n)),
      ...Array.from({ length: 74 }, (_, n) => healthy(`h${n}`, 100 + n)),
    ];
    const target = fakeTarget(rows);
    const files = fakeFiles();
    const plan = planConsolidation(target.rows(), NOW);
    expect(plan.share).toBeCloseTo(0.26, 6);
    expect(plan.guardTripped).toBe(true);
    const report = await applyConsolidation(plan, ctx(target, files));
    expect(report.status).toBe("guard");
    expect(report.guardTripped).toBe(true);
    expect(report.guardShare).toBeCloseTo(0.26, 6);
    expect(target.calls.apply).toBe(0);
    expect(files.log).toEqual([]);
    expect(reportLine(report)).toContain("held back");
  });

  it("applies a plan that changes exactly 25 percent", async () => {
    const rows = [
      ...Array.from({ length: 25 }, (_, n) => stale(`s${n}`, n)),
      ...Array.from({ length: 75 }, (_, n) => healthy(`h${n}`, 100 + n)),
    ];
    const target = fakeTarget(rows);
    const plan = planConsolidation(target.rows(), NOW);
    expect(plan.guardTripped).toBe(false);
    const report = await applyConsolidation(plan, ctx(target, fakeFiles()));
    expect(report.status).toBe("applied");
    expect(report.dropped.demoted).toBe(25);
  });

  it("leaves a row alone that changed after the plan was made", async () => {
    const target = fakeTarget([stale("s", 1), healthy("h", 2), ...pad()]);
    const plan = planConsolidation(target.rows(), NOW);
    target.store.find((item) => item.id === "s")!.updatedAt = NOW - DAY;
    const report = await applyConsolidation(plan, ctx(target, fakeFiles()));
    expect(report.dropped.demoted).toBe(0);
    expect(report.skipped.changedSinceScan).toBe(1);
    expect(target.store.find((item) => item.id === "s")?.tier).toBe("episodic");
  });

  it("keeps a row the owner forgot since the plan out of the run", async () => {
    const gone = new Set<string>();
    const target = fakeTarget([stale("s", 1), healthy("h", 2), ...pad()], gone);
    const plan = planConsolidation(target.rows(), NOW);
    gone.add("s");
    const report = await applyConsolidation(plan, ctx(target, fakeFiles()));
    expect(report.dropped.demoted).toBe(0);
    expect(target.store.find((item) => item.id === "s")?.tier).toBe("episodic");
  });

  it("writes the day summary and one journal entry per run", async () => {
    const target = fakeTarget([stale("s", 1), healthy("h", 2), ...pad()]);
    const files = fakeFiles();
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files),
    );
    const summary = files.bodies.get("summaries/2026-12-13") as { runs: Array<{ runId: string }> };
    expect(summary.runs.map((run) => run.runId)).toEqual([report.runId]);
    const runs = consolidationRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.runId).toBe(report.runId);
    expect(runs[0]?.undo).toContain("back as they were");
  });

  it("never shows a private row's title in the report", async () => {
    const target = fakeTarget([
      stale("s", 1, { sensitivity: "sensitive", title: "my diagnosis" }),
      healthy("h", 2),
      ...pad(),
    ]);
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, fakeFiles()),
    );
    expect(report.dropped.titles).toEqual(["a private memory"]);
  });
});

describe("the dial", () => {
  const rows = () => [
    recurring("r", 1),
    stale("s", 2),
    healthy("a", 3, { verified: true, uses: 1 }),
    healthy("b", 3, { verified: true, updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
    healthy("c", 4),
    healthy("d", 4, { updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
    ...Array.from({ length: 20 }, (_, n) => healthy(`pad${n}`, 50 + n)),
  ];

  it("Ask proposes the whole plan and changes nothing", async () => {
    const target = fakeTarget(rows());
    const files = fakeFiles();
    const proposals: Proposal[] = [];
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files, { dial: "ask", propose: (p) => void proposals.push(p) }),
    );
    expect(report.status).toBe("proposed");
    expect(target.calls.apply).toBe(0);
    expect(files.log).toEqual([]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.plan.ops.map((op) => op.op).sort()).toEqual([
      "demote",
      "merge",
      "merge",
      "promote",
    ]);
    expect(report.skipped.awaitingApproval).toBe(4);
  });

  it("Balanced applies promotions and exact owner-verified folds and proposes the rest", async () => {
    const target = fakeTarget(rows());
    const proposals: Proposal[] = [];
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, fakeFiles(), { dial: "balanced", propose: (p) => void proposals.push(p) }),
    );
    expect(report.status).toBe("applied");
    expect(report.learned.promoted).toBe(1);
    expect(report.changed.merged).toBe(1);
    expect(report.dropped.demoted).toBe(0);
    expect(target.store.find((item) => item.id === "s")?.tier).toBe("episodic");
    expect(target.store.find((item) => item.id === "d")?.tier).toBe("episodic");
    expect(proposals[0]?.plan.ops.map((op) => op.op).sort()).toEqual(["demote", "merge"]);
  });

  it("Full applies everything without asking", async () => {
    const target = fakeTarget(rows());
    const proposals: Proposal[] = [];
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, fakeFiles(), { dial: "full", propose: (p) => void proposals.push(p) }),
    );
    expect(report.dropped.demoted).toBe(1);
    expect(report.changed.merged).toBe(2);
    expect(proposals).toEqual([]);
  });

  it("an approved proposal applies whatever the dial, with the guard read on the rows as they are now", async () => {
    const target = fakeTarget(rows());
    const plan = planConsolidation(target.rows(), NOW);
    const ask = splitByDial(plan, "balanced").ask;
    const approved = await applyConsolidation(
      { ...plan, ops: ask },
      ctx(target, fakeFiles(), { dial: "ask", approved: true }),
    );
    expect(approved.dropped.demoted).toBe(1);
    expect(approved.changed.merged).toBe(1);
    expect(destructiveShare(ask, target.rows())).toBeLessThanOrEqual(0.25);
  });
});

describe("Stop everything", () => {
  it("a halted run reads nothing and writes nothing", async () => {
    const target = fakeTarget([stale("s", 1), healthy("h", 2)]);
    const files = fakeFiles();
    const report = await runConsolidation({
      now: NOW,
      dial: "full",
      target,
      files,
      isHalted: () => true,
      notify: false,
    });
    expect(report.status).toBe("halted");
    expect(target.calls.apply).toBe(0);
    expect(files.log).toEqual([]);
    const direct = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files, { isHalted: () => true }),
    );
    expect(direct.status).toBe("halted");
    expect(files.log).toEqual([]);
  });

  it("stopping mid-run leaves the rows as after the last finished step, and the saved copy restores them", async () => {
    const target = fakeTarget([
      healthy("e", 1, { expiresAt: NOW - 1000 }),
      stale("s", 2),
      recurring("r", 3),
      healthy("h", 4),
      ...pad(),
    ]);
    const files = fakeFiles();
    const before = sorted(target.store);
    let applied = 0;
    const realApply = target.apply;
    target.apply = (changes, now) => {
      applied += 1;
      return realApply(changes, now);
    };
    const report = await applyConsolidation(
      planConsolidation(target.rows(), NOW),
      ctx(target, files, { isHalted: () => applied >= 1 }),
    );
    expect(report.status).toBe("partial");
    expect(report.dropped.expired).toBe(1);
    expect(report.dropped.demoted).toBe(0);
    expect(report.learned.promoted).toBe(0);
    expect(report.skipped.halted).toBeGreaterThan(0);
    expect(target.store.find((item) => item.id === "e")?.tier).toBe("archived");
    expect(target.store.find((item) => item.id === "s")?.tier).toBe("episodic");
    expect(target.store.find((item) => item.id === "r")?.tier).toBe("episodic");
    const saved = files.bodies.get(`consolidations/${report.runId}`) as { status: string };
    expect(saved.status).toBe("halted");

    const undone = await undoConsolidation(report.runId as string, {
      target,
      files,
      rebuildMirror: async () => undefined,
    });
    expect(undone.ok).toBe(true);
    expect(sorted(target.store)).toBe(before);
  });
});

describe("privacy", () => {
  it("scores a private row locally and never hands it, or an outside-origin row, to the judge", async () => {
    const rows = [
      healthy("a", 1),
      healthy("b", 1, { updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
      healthy("t1", 2, { taint: true }),
      healthy("t2", 2, { taint: true, updatedAt: NOW - 3 * DAY, lastUsedAt: 0 }),
      row("p1", "stub", { sensitivity: "sensitive", fingerprint: "fp1:x" }),
      row("p2", "stub", {
        sensitivity: "sensitive",
        fingerprint: "fp1:x",
        updatedAt: NOW - 3 * DAY,
      }),
    ];
    const plan = planConsolidation(rows, NOW);
    expect(plan.scores["p1"]).toBeGreaterThan(0);
    const seen: string[] = [];
    const refined = await refineWithJudge(plan, rows, async ({ keeper, loser }) => {
      seen.push(keeper.id, loser.id);
      return "keep";
    });
    expect(seen.sort()).toEqual(["a", "b"]);
    const mergesLeft = refined.ops.filter((op) => op.op === "merge");
    expect(mergesLeft.some((op) => op.op === "merge" && op.keeperId.startsWith("t"))).toBe(true);
    expect(mergesLeft.some((op) => op.op === "merge" && op.keeperId === "a")).toBe(false);
    expect(
      plan.ops.some(
        (op) => "id" in op && op.id.startsWith("p") && op.op !== "demote" && op.op !== "expire",
      ),
    ).toBe(false);
  });

  it("lets the judge only remove a fold, and keeps the plan when it fails", async () => {
    const rows = [healthy("a", 1), healthy("b", 1, { updatedAt: NOW - 3 * DAY, lastUsedAt: 0 })];
    const plan = planConsolidation(rows, NOW);
    expect(plan.ops).toHaveLength(1);
    const vetoed = await refineWithJudge(plan, rows, async () => "keep");
    expect(vetoed.ops).toHaveLength(0);
    const crashed = await refineWithJudge(plan, rows, async () => {
      throw new Error("model not running");
    });
    expect(crashed.ops).toHaveLength(1);
    const agreed = await refineWithJudge(plan, rows, async () => "merge");
    expect(agreed.ops).toHaveLength(1);
  });
});

describe("schedule", () => {
  const base = { now: NOW, localHour: 3 };
  it("runs inside the night window, not twice in a day, and catches up after a long gap", () => {
    expect(consolidationDue({ ...base, lastRunAt: 0 })).toBe(true);
    expect(consolidationDue({ ...base, lastRunAt: NOW - 3 * 3_600_000 })).toBe(false);
    expect(consolidationDue({ ...base, lastRunAt: NOW - 24 * 3_600_000 })).toBe(true);
    expect(consolidationDue({ now: NOW, localHour: 15, lastRunAt: NOW - 24 * 3_600_000 })).toBe(
      false,
    );
    expect(consolidationDue({ now: NOW, localHour: 15, lastRunAt: NOW - 31 * 3_600_000 })).toBe(
      true,
    );
  });
});

describe("with the real memory engine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetMemoryFabric();
    memory.resetForTests();
    brainKnowledge.resetForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("consolidates the engine's rows and an undo brings them back exactly", async () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, n) => stale(`es-${n}`, n)),
      ...Array.from({ length: 4 }, (_, n) => recurring(`er-${n}`, 50 + n)),
      ...Array.from({ length: 40 }, (_, n) => healthy(`eh-${n}`, 100 + n)),
      healthy("dup-a", 77, { uses: 1 }),
      healthy("dup-b", 77, { updatedAt: NOW - 4 * DAY, lastUsedAt: 0 }),
    ];
    expect(memory.adoptStoreRows(rows)).toBe(rows.length);
    const before = sorted(memory.getSnapshot().items);
    const files = fakeFiles();

    const report = await runConsolidation({
      now: NOW,
      dial: "full",
      files,
      rebuildMirror: async () => undefined,
      notify: false,
      isHalted: () => false,
    });
    expect(report.status).toBe("applied");
    expect(report.dropped.demoted).toBe(12);
    expect(report.changed.merged).toBe(1);
    expect(report.learned.promoted).toBe(4);
    const tiers = memory.getSnapshot().items;
    expect(
      tiers.filter((item) => item.id.startsWith("es-")).every((item) => item.tier === "archived"),
    ).toBe(true);
    expect(
      tiers.filter((item) => item.id.startsWith("er-")).every((item) => item.tier === "semantic"),
    ).toBe(true);
    expect(sorted(tiers)).not.toBe(before);

    const created = brainKnowledge.getSnapshot().entries.length;
    expect(created).toBeGreaterThan(0);

    const undone = await undoConsolidation(report.runId as string, {
      files,
      rebuildMirror: async () => undefined,
      now: NOW,
    });
    expect(undone.ok).toBe(true);
    expect(sorted(memory.getSnapshot().items)).toBe(before);
    expect(
      brainKnowledge.getSnapshot().entries.filter((entry) => entry.derivedFromMemoryId),
    ).toHaveLength(0);
  });
});
