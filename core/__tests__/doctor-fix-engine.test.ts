/**
 * The doctor fix engine (scripts/doctor-fix.cjs): one catalogue of repairs in setup's order, one ledger per run, each fix
 * at most once per run, a re-probe after every fix, and FIXED / STILL BROKEN / SKIPPED / NEEDS YOU for every broken row.
 * Every dependency (probe, spawn, clock, notices, stamps) is injected, so no test starts a process, reads the network or
 * touches the real PC.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);

type Row = {
  id: string;
  name: string;
  group: string | null;
  phase: string | null;
  required: boolean;
  blocker: boolean;
  ok: boolean;
  intentional: boolean;
  skipped: string | null;
  found: string | null;
  want: string | null;
  fix: string | null;
  owner: boolean;
  setupStep: number | null;
};
type Action = {
  attempted: boolean;
  at: string;
  ms: number;
  result: string;
  why: string;
  next: string;
  rows: string[];
  attempts?: Array<{ label: string; result: string; why: string }>;
};
type LedgerRow = {
  id: string;
  name: string;
  state: string;
  blocker: boolean;
  why: string;
  next: string;
};
type Ledger = {
  schema: number;
  runId: string;
  mode: string;
  startedAt: string;
  endedAt: string | null;
  actions: Record<string, Action>;
  rows: LedgerRow[];
};
type Entry = {
  id: string;
  order: number;
  title: string;
  phase: string;
  blocker: boolean;
  timeoutMs: number;
  needsNetwork: boolean;
  needsAdmin: boolean;
  platforms?: string[];
  matches: (row: Row) => boolean;
  skipWhen: (ctx: Ctx, rows: Row[]) => string | null;
  unfixable: (ctx: Ctx, rows: Row[]) => { why: string; next: string } | null;
  command: (
    ctx: Ctx,
    rows: Row[],
  ) =>
    | { cmd: string; args: string[]; env?: Record<string, string> }
    | Array<{
        cmd: string;
        args: string[];
        env?: Record<string, string>;
      }>
    | null;
  next: (ctx: Ctx, rows: Row[]) => string;
};
type Ctx = Record<string, unknown>;
type SpawnResult = {
  status: number | null;
  signal?: string | null;
  stderrTail?: string;
  timedOut?: boolean;
};
type Deps = Record<string, unknown>;

const engine = require_("../../scripts/doctor-fix.cjs") as {
  CATALOGUE: Entry[];
  UNFIXABLE: Array<{ id: string }>;
  planFixes: (rows: Row[], ctx: Ctx) => Array<{ entry: Entry | null; rows: Row[] }>;
  runFixes: (rows: Row[], ctx: Ctx, deps: Deps) => Promise<Ledger>;
  readLedger: (o: { root: string }) => Ledger | null;
  writeLedger: (ledger: Ledger, o: { root: string }) => boolean;
  alreadyRan: (id: string, ledger: Ledger | null, runId: string) => boolean;
  closingTable: (ledger: Ledger, o: { width: number }) => string;
  blockersLeft: (ledger: Ledger) => number;
  isCircular: (line: string) => boolean;
  defaultSpawn: (...a: unknown[]) => Promise<unknown>;
  RUNNER_RUNG_MS: number;
  runnerRungMs: (limit: { timeoutMs: number; leftMs?: number }) => number;
};

const mkRow = (id: string, phase: string | null, extra: Partial<Row> = {}): Row => ({
  id,
  name: extra.name ?? id,
  group: null,
  phase,
  required: true,
  blocker: false,
  ok: false,
  intentional: false,
  skipped: null,
  found: null,
  want: null,
  fix: null,
  owner: false,
  setupStep: null,
  ...extra,
});

let root = "";
let repo = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-doctor-fix-"));
  repo = path.resolve(__dirname, "..", "..");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const baseCtx = (extra: Ctx = {}): Ctx => ({
  runId: "doctor-test-1",
  mode: "full",
  platform: "win32",
  env: {},
  root,
  offline: false,
  strict: false,
  maxMinutes: 120,
  pipStopOpen: false,
  hfDown: false,
  ...extra,
});

/** Deps whose re-probe answers `after` (by default every asked row is fixed) and whose spawn records its calls. */
function harness(
  opts: {
    spawn?: (
      cmd: string,
      args: string[],
      o: Record<string, unknown>,
    ) => SpawnResult | Promise<SpawnResult>;
    after?: (id: string) => Partial<Row>;
    tick?: number;
  } = {},
) {
  const clock = { t: Date.UTC(2026, 11, 4, 10, 0, 0) };
  const calls: Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }> = [];
  const probeAsked: string[][] = [];
  const clearStamp = vi.fn();
  const recordNotice = vi.fn();
  const logs: string[] = [];
  const spawn = vi.fn(async (cmd: string, args: string[], o: Record<string, unknown>) => {
    calls.push({ cmd, args, opts: o });
    clock.t += opts.tick ?? 1000;
    return opts.spawn
      ? await opts.spawn(cmd, args, o)
      : { status: 0, signal: null, stderrTail: "" };
  });
  const probe = vi.fn(async (ids?: string[]) => {
    probeAsked.push(ids ?? []);
    return (ids ?? []).map((id) => mkRow(id, null, { ok: true, ...(opts.after?.(id) ?? {}) }));
  });
  const deps = {
    probe,
    spawn,
    now: () => clock.t,
    log: (line: string) => logs.push(line),
    clearStamp,
    recordNotice,
    poll: vi.fn(async () => true),
  };
  return { deps, calls, probeAsked, clearStamp, recordNotice, logs, clock, spawn, probe };
}

const rowIds = (ledger: Ledger, state: string) =>
  ledger.rows.filter((r) => r.state === state).map((r) => r["id"]);

describe("catalogue", () => {
  it("has nineteen entries in setup's order", () => {
    expect(engine.CATALOGUE).toHaveLength(19);
    expect(engine.CATALOGUE.map((e) => e.order)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    expect(engine.CATALOGUE.map((e) => e.id)).toEqual([
      "precheck",
      "cleanup",
      "deps",
      "toolchain",
      "electron",
      "runtimes",
      "places",
      "gpu-driver",
      "gpu-libs",
      "engines",
      "service",
      "models",
      "voice",
      "exe-packs",
      "toolkit",
      "runners",
      "init-runtime",
      "registry",
      "training",
    ]);
  });

  it("names the exact command of each entry", () => {
    const ctx = baseCtx({ repo });
    const one = (id: string, rows: Row[] = []) => {
      const entry = engine.CATALOGUE.find((e) => e.id === id) as Entry;
      const cmd = entry.command(ctx, rows);
      return (Array.isArray(cmd) ? cmd : cmd ? [cmd] : []).map((c) => [c.cmd, ...c.args].join(" "));
    };
    expect(one("precheck")).toEqual([]);
    expect(one("deps")[0]).toMatch(/build-pipeline\.cjs/);
    expect(one("deps")[0]).toMatch(/npmCi/);
    expect(one("toolchain")[0]).toMatch(
      /^powershell -NoProfile -ExecutionPolicy Bypass -File .*setup-windows\.ps1 -ToolchainOnly$/,
    );
    expect(one("electron")[0]).toMatch(/ensure-electron\.cjs$/);
    expect(one("runtimes")[0]).toMatch(/setup-python\.cjs --phase runtimes$/);
    expect(one("gpu-libs")[0]).toMatch(/setup-python\.cjs --phase gpu-libs$/);
    expect(one("engines")[0]).toMatch(/setup-python\.cjs --phase engines$/);
    expect(one("models", [mkRow("m", "ollama-models"), mkRow("l", "local-models")])[0]).toMatch(
      /setup-python\.cjs --phase ollama-models,local-models$/,
    );
    // FRIDAY weight packs are no Doctor repair: the models entry takes neither row and never runs --core or weights.
    const models = engine.CATALOGUE.find((e) => e.id === "models") as Entry;
    for (const gone of ["core", "weights"]) expect(models.matches(mkRow("g", gone))).toBe(false);
    expect(one("models", [mkRow("c", "core"), mkRow("w", "weights")]).join(" ")).not.toMatch(
      /--core|weights/,
    );
    expect(
      one("voice", [
        mkRow("a", "voice-models"),
        mkRow("b", "voice-runtimes"),
        mkRow("c", "voice-packs"),
      ])[0],
    ).toMatch(/setup-python\.cjs --phase voice-runtimes,voice-packs,voice-models$/);
    expect(one("exe-packs")[0]).toMatch(/stage-toolchain\.cjs$/);
    expect(one("toolkit")[0]).toMatch(/prefetch-toolkit\.cjs$/);
    // the training kit repairs through its own script, with the FRIDAY folder named (the bare npm script has no folder)
    expect(one("training")[0]).toMatch(/setup-training\.cjs --root /);
    expect(one("runners")[0]).toMatch(/runners-status\.cjs --update$/);
    expect(one("init-runtime")[0]).toMatch(/init-runtime\.cjs$/);
    expect(one("registry")[0]).toMatch(/env-registry\.cjs repair$/);
  });

  it("gives npm ci 20 minutes, the toolchain 30, the model phases 60, the runner update 120 and the rest 10", () => {
    const by = Object.fromEntries(engine.CATALOGUE.map((e) => [e.id, e.timeoutMs / 60_000]));
    expect(by["deps"]).toBe(20);
    expect(by["toolchain"]).toBe(30);
    expect(by["models"]).toBe(60);
    expect(by["voice"]).toBe(60);
    // the runner update has its own inner limits (15 min update, 10 min installer and restore, 15 min repair per runner)
    expect(by["runners"]).toBe(120);
    for (const id of [
      "electron",
      "runtimes",
      "gpu-libs",
      "engines",
      "service",
      "exe-packs",
      "toolkit",
      "init-runtime",
      "registry",
    ]) {
      expect(by[id]).toBe(10);
    }
  });

  it("marks the blockers and the entries that need the network", () => {
    const blockers = engine.CATALOGUE.filter((e) => e.blocker).map((e) => e.id);
    expect(blockers).toEqual(["deps", "electron", "runtimes"]);
    expect(engine.CATALOGUE.find((e) => e.id === "precheck")?.needsNetwork).toBe(false);
    expect(engine.CATALOGUE.find((e) => e.id === "init-runtime")?.needsNetwork).toBe(false);
    expect(engine.CATALOGUE.find((e) => e.id === "models")?.needsNetwork).toBe(true);
  });

  it("never offers a bare run-the-doctor line as the next action", () => {
    const bare = ["npm run", "doctor"].join(" ");
    const ctx = baseCtx({ repo });
    for (const entry of engine.CATALOGUE) {
      const text = entry.next(ctx, [mkRow("x", entry.phase)]);
      expect(text.trim()).not.toBe(bare);
      expect(text.trim().length).toBeGreaterThan(0);
    }
    for (const rule of engine.UNFIXABLE) expect(rule.id.length).toBeGreaterThan(0);
  });
});

describe("planFixes", () => {
  it("groups broken rows under the first matching entry, in catalogue order", () => {
    const rows = [
      mkRow("voice:vad", "voice-packs"),
      mkRow("model:ollama:q", "ollama-models"),
      mkRow("electron-binary", "electron"),
      mkRow("node-deps", "deps"),
      mkRow("ok-row", "deps", { ok: true }),
      mkRow("planned", "voice-models", { intentional: true }),
    ];
    const plan = engine.planFixes(rows, baseCtx({ repo }));
    expect(plan.map((p) => p.entry?.id)).toEqual(["deps", "electron", "models", "voice"]);
    expect(plan.find((p) => p.entry?.id === "voice")?.rows.map((r) => r["id"])).toEqual([
      "voice:vad",
    ]);
  });

  it("repairs a GPU library row with the gpu-libs phase, after runtimes and before engines", () => {
    const rows = [
      mkRow("cuda-libs", "gpu-libs"),
      mkRow("onnx-runtime", "gpu-libs"),
      mkRow("python", "runtimes"),
      mkRow("ollama", "engines"),
    ];
    const plan = engine.planFixes(rows, baseCtx({ repo }));
    expect(plan.map((p) => p.entry?.id)).toEqual(["runtimes", "gpu-libs", "engines"]);
    expect(plan[1]?.rows.map((r) => r.id)).toEqual(["cuda-libs", "onnx-runtime"]);
  });

  it("sends owner rows and the unfixable ids to the precheck, never to a command entry", () => {
    const rows = [
      mkRow("winget", "toolchain"),
      mkRow("disk", "owner"),
      mkRow("gpu-driver", "runtimes"),
      mkRow("odd", "toolchain", { owner: true }),
    ];
    const plan = engine.planFixes(rows, baseCtx({ repo }));
    expect(plan).toHaveLength(1);
    expect(plan[0]?.entry?.id).toBe("precheck");
    expect(plan[0]?.rows).toHaveLength(4);
  });

  it("keeps a row no entry matches in a last group without an entry", () => {
    const plan = engine.planFixes([mkRow("mystery", null)], baseCtx({ repo }));
    expect(plan).toHaveLength(1);
    expect(plan[0]?.entry).toBeNull();
  });
});

describe("runFixes: one attempt per entry per run", () => {
  it("runs the entries in catalogue order whatever the order of the rows", async () => {
    const h = harness();
    const rows = [
      mkRow("voice:vad", "voice-packs"),
      mkRow("python", "runtimes", { blocker: true }),
      mkRow("node-deps", "deps", { blocker: true }),
      mkRow("ollama", "engines"),
    ];
    await engine.runFixes(rows, baseCtx({ repo }), h.deps);
    const order = h.calls.map((c) => c.args.join(" "));
    expect(order).toHaveLength(4);
    expect(order[0]).toMatch(/npmCi/);
    expect(order[1]).toMatch(/--phase runtimes/);
    expect(order[2]).toMatch(/--phase engines/);
    expect(order[3]).toMatch(/--phase voice-packs/);
  });

  it("a second runFixes in the same run id runs nothing and keeps the first outcome", async () => {
    const h = harness();
    const rows = [mkRow("node-deps", "deps", { blocker: true, found: "missing", fix: "npm ci" })];
    const first = await engine.runFixes(rows, baseCtx({ repo }), h.deps);
    expect(h.calls).toHaveLength(1);
    // The second pass probes fresh: the repaired row is no longer broken. Nothing runs, the first outcome stays.
    const second = await engine.runFixes(
      rows.map((r) => ({ ...r, ok: true })),
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.calls).toHaveLength(1);
    expect(second.runId).toBe(first.runId);
    expect(rowIds(second, "FIXED")).toEqual(["node-deps"]);
  });

  it("a second pass that finds the row still broken reports STILL BROKEN without a second attempt", async () => {
    const h = harness({ after: () => ({ ok: false, found: "missing" }) });
    const rows = [mkRow("node-deps", "deps", { blocker: true, found: "missing", fix: "npm ci" })];
    await engine.runFixes(rows, baseCtx({ repo }), h.deps);
    // every way of npm ci (three) was used by the first pass; the second pass starts nothing
    const used = h.calls.length;
    expect(used).toBeGreaterThanOrEqual(3);
    const again = await engine.runFixes(rows, baseCtx({ repo }), h.deps);
    expect(h.calls).toHaveLength(used);
    expect(rowIds(again, "STILL BROKEN")).toEqual(["node-deps"]);
  });

  it("a new run id runs the entry again", async () => {
    const h = harness();
    const rows = [mkRow("node-deps", "deps", { blocker: true })];
    await engine.runFixes(rows, baseCtx({ repo, runId: "doctor-a" }), h.deps);
    await engine.runFixes(rows, baseCtx({ repo, runId: "doctor-b", mode: "full" }), h.deps);
    expect(h.calls).toHaveLength(2);
    expect(engine.readLedger({ root })?.runId).toBe("doctor-b");
  });

  it("writes the entry as attempted before it spawns", async () => {
    let seen: Ledger | null = null;
    const h = harness({
      spawn: () => {
        seen = engine.readLedger({ root });
        return { status: 0 };
      },
    });
    await engine.runFixes(
      [mkRow("electron-binary", "electron", { blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(seen).not.toBeNull();
    const ledger = seen as unknown as Ledger;
    expect(ledger.runId).toBe("doctor-test-1");
    expect(ledger.actions["electron"]?.attempted).toBe(true);
    expect(engine.alreadyRan("electron", ledger, "doctor-test-1")).toBe(true);
  });

  it("clears the stamp of the entry's stage before the run", async () => {
    const order: string[] = [];
    const h = harness({ spawn: () => (order.push("spawn"), { status: 0 }) });
    h.clearStamp.mockImplementation((name: string) => order.push(`clear:${name}`));
    await engine.runFixes(
      [mkRow("python", "runtimes", { blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(order.indexOf("clear:runtimes")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("clear:runtimes")).toBeLessThan(order.indexOf("spawn"));
  });

  it("re-probes only the rows of the entry it ran", async () => {
    const h = harness();
    await engine.runFixes(
      [mkRow("a", "engines"), mkRow("b", "engines"), mkRow("c", "voice-packs")],
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.probeAsked).toEqual([["a", "b"], ["c"]]);
  });
});

describe("runFixes: outcomes", () => {
  it("says FIXED with the version change after a good re-probe", async () => {
    const h = harness({ after: () => ({ ok: true, found: "v2" }) });
    const ledger = await engine.runFixes(
      [mkRow("python", "runtimes", { name: "Python", found: "v1", blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    const row = ledger.rows[0] as LedgerRow;
    expect(row.state).toBe("FIXED");
    expect(row.why).toBe("v1 -> v2");
    expect(ledger.actions["runtimes"]?.result).toBe("fixed");
  });

  it("says installed when nothing was there before", async () => {
    const h = harness({ after: () => ({ ok: true, found: "1.4" }) });
    const ledger = await engine.runFixes(
      [mkRow("e", "electron", { found: null })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(ledger.rows[0]?.why).toBe("installed 1.4");
  });

  it("says STILL BROKEN with the last stderr line and the row's exact fix", async () => {
    const h = harness({
      spawn: () => ({
        status: 1,
        stderrTail: "npm warn old\nnpm ERR! network timeout at registry\n\n",
      }),
      after: () => ({ ok: false }),
    });
    const ledger = await engine.runFixes(
      [
        mkRow("node-deps", "deps", {
          blocker: true,
          fix: "node scripts/build-pipeline.cjs --force",
        }),
      ],
      baseCtx({ repo }),
      h.deps,
    );
    const row = ledger.rows[0] as LedgerRow;
    expect(row.state).toBe("STILL BROKEN");
    expect(row.why).toBe("npm ERR! network timeout at registry");
    expect(row.next).toBe("node scripts/build-pipeline.cjs --force");
    expect(ledger.actions["deps"]?.result).toBe("still-broken");
  });

  it("falls back to found and want, and to the entry's command, when there is no stderr", async () => {
    const h = harness({ after: () => ({ ok: false }) });
    const ledger = await engine.runFixes(
      [mkRow("python", "runtimes", { blocker: true, found: "3.9", want: ">= 3.12" })],
      baseCtx({ repo }),
      h.deps,
    );
    const row = ledger.rows[0] as LedgerRow;
    expect(row.why).toBe("found 3.9, want >= 3.12");
    // Doctor attempted it: the next action is never the command it just ran, nor setup or Doctor again.
    expect(row.next).toMatch(/by hand from its official page/);
    expect(row.next).not.toMatch(/setup-python|npm run (setup|doctor)/);
  });

  it("replaces a bare run-the-doctor fix by the entry's own command", async () => {
    const bare = ["npm run", "doctor"].join(" ");
    const h = harness({ after: () => ({ ok: false }) });
    const ledger = await engine.runFixes(
      [mkRow("e", "electron", { blocker: true, fix: bare })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(ledger.rows[0]?.next).toMatch(/by hand from its official page/);
    expect(ledger.rows[0]?.next).not.toBe("node scripts/ensure-electron.cjs");
    expect(engine.isCircular(String(ledger.rows[0]?.next))).toBe(false);
  });

  it("reports STILL BROKEN when the re-probe returns nothing", async () => {
    const h = harness();
    h.probe.mockResolvedValue([]);
    const ledger = await engine.runFixes([mkRow("e", "electron")], baseCtx({ repo }), h.deps);
    expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
    expect(ledger.rows[0]?.why).toMatch(/re-check/);
  });

  describe("exe-packs re-check", () => {
    const wheel = () =>
      mkRow("wheelhouse", "exe-packs", { name: "Offline wheelhouse in the Setup EXE" });

    it("settles a row the clean re-check no longer lists (rows only exist while broken)", async () => {
      const h = harness();
      h.probe.mockResolvedValue([]);
      const ledger = await engine.runFixes([wheel()], baseCtx({ repo }), h.deps);
      expect(ledger.rows[0]?.state).toBe("FIXED");
      expect(h.calls.length).toBe(1);
    });

    it("reports FIXED when the row is present and ok after the repair", async () => {
      const h = harness({
        after: () => ({ ok: true, found: "every locked wheel is in pack.bin" }),
      });
      const ledger = await engine.runFixes([wheel()], baseCtx({ repo }), h.deps);
      expect(ledger.rows[0]?.state).toBe("FIXED");
    });

    it("runs the ladder once when the first way fixes it", async () => {
      const h = harness();
      h.probe.mockResolvedValue([]);
      await engine.runFixes([wheel()], baseCtx({ repo }), h.deps);
      expect(h.calls.filter((c) => c.args.some((a) => /stage-toolchain/.test(a)))).toHaveLength(1);
    });

    it("still says the re-check crashed when the probe throws", async () => {
      const h = harness();
      h.probe.mockRejectedValue(new Error("boom in probe"));
      const ledger = await engine.runFixes([wheel()], baseCtx({ repo }), h.deps);
      expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
      expect(ledger.rows[0]?.why).toMatch(/the re-check crashed: boom in probe/);
    });

    it("keeps an absent row of another entry STILL BROKEN", async () => {
      const h = harness();
      h.probe.mockResolvedValue([mkRow("other", "deps", { ok: true })]);
      const ledger = await engine.runFixes([mkRow("e", "electron")], baseCtx({ repo }), h.deps);
      expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
    });
  });

  it("stops an entry that outlives its limit and says how long it ran", async () => {
    const h = harness({
      spawn: () => ({ status: null, signal: "SIGTERM", timedOut: true, stderrTail: "" }),
      after: () => ({ ok: false }),
    });
    const ledger = await engine.runFixes(
      [mkRow("node-deps", "deps", { blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    const row = ledger.rows[0] as LedgerRow;
    expect(row.state).toBe("STILL BROKEN");
    expect(row.why).toBe("stopped after 20 min");
    expect(h.spawn.mock.calls[0]?.[2]).toMatchObject({ timeoutMs: 20 * 60_000 });
  });

  it("stops when the whole doctor limit is used up and skips what is left", async () => {
    const h = harness({ tick: 61 * 60_000, after: () => ({ ok: true, found: "v2" }) });
    const ledger = await engine.runFixes(
      [mkRow("python", "runtimes"), mkRow("ollama", "engines"), mkRow("voice:vad", "voice-packs")],
      baseCtx({ repo, maxMinutes: 100 }),
      h.deps,
    );
    expect(h.calls.length).toBe(2);
    // The limit is no planned skip: the item it left is still broken (a Later item), with the limit as its reason.
    expect(rowIds(ledger, "SKIPPED")).toEqual([]);
    expect(rowIds(ledger, "STILL BROKEN")).toContain("voice:vad");
    expect(ledger.rows.find((r) => r.id === "voice:vad")?.why).toMatch(/100 min/);
  });

  it("propagates Ctrl+C as 130 and keeps the ledger with the attempt", async () => {
    const h = harness({ spawn: () => ({ status: 130, signal: "SIGINT" }) });
    const rows = [mkRow("python", "runtimes", { blocker: true }), mkRow("ollama", "engines")];
    await expect(engine.runFixes(rows, baseCtx({ repo }), h.deps)).rejects.toMatchObject({
      exitCode: 130,
    });
    expect(h.calls).toHaveLength(1);
    const kept = engine.readLedger({ root });
    expect(kept?.actions["runtimes"]?.attempted).toBe(true);
    expect(kept?.actions["engines"]).toBeUndefined();
  });

  it("turns a declined Windows prompt into NEEDS YOU and a locked file into STILL BROKEN with the exclusion", async () => {
    const uac = harness({
      spawn: () => ({ status: 1, stderrTail: "The operation was canceled by the user" }),
      after: () => ({ ok: false }),
    });
    const a = await engine.runFixes([mkRow("git", "toolchain")], baseCtx({ repo }), uac.deps);
    expect(a.rows[0]?.state).toBe("NEEDS YOU");
    expect(a.rows[0]?.next).toMatch(/Windows prompt/);

    const av = harness({
      spawn: () => ({ status: 1, stderrTail: "EBUSY: resource busy or locked, rename" }),
      after: () => ({ ok: false }),
    });
    const b = await engine.runFixes(
      [mkRow("e", "electron", { blocker: true })],
      baseCtx({ repo, runId: "doctor-av" }),
      av.deps,
    );
    expect(b.rows[0]?.state).toBe("STILL BROKEN");
    expect(b.rows[0]?.next).toMatch(/exclude .* in Windows Security/);
  });
});

describe("runFixes: pre-checks", () => {
  it("offline: skips every entry that needs the network, runs the local ones", async () => {
    const h = harness();
    const rows = [
      mkRow("python", "runtimes"),
      mkRow("voice:vad", "voice-packs"),
      mkRow("runtime-folders", "init-runtime"),
    ];
    const ledger = await engine.runFixes(rows, baseCtx({ repo, offline: true }), h.deps);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.args.join(" ")).toMatch(/init-runtime\.cjs/);
    expect(rowIds(ledger, "SKIPPED").sort()).toEqual(["python", "voice:vad"]);
    expect(ledger.rows.find((r) => r.id === "python")?.why).toMatch(/offline/);
    expect(ledger.actions["runtimes"]?.result).toBe("skipped");
    expect(ledger.actions["runtimes"]?.attempted).toBe(false);
  });

  it("offline: a missing item the build needs stays STILL BROKEN, a blocker, with the connect-to-the-internet next step", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("cuda-libs", "gpu-libs", { found: "missing" }), mkRow("python", "runtimes")],
      baseCtx({ repo, offline: true }),
      h.deps,
    );
    const cuda = ledger.rows.find((r) => r.id === "cuda-libs") as LedgerRow;
    expect(cuda.state).toBe("STILL BROKEN");
    expect(cuda.why).toMatch(/offline/);
    expect(cuda.next).toMatch(/connect to the internet/);
    expect(rowIds(ledger, "SKIPPED")).not.toContain("cuda-libs");
  });

  it("offline: the reason names what made the run offline, and keeps the words the tests match", async () => {
    const down = Object.fromEntries(
      ["github.com", "pypi.org", "registry.npmjs.org", "huggingface.co"].map((host) => [
        host,
        { state: "down" },
      ]),
    );
    const byReach = harness();
    const reached = await engine.runFixes(
      [mkRow("cuda-libs", "gpu-libs", { found: "missing" })],
      baseCtx({ repo, runId: "offline-reach" }),
      { ...byReach.deps, reach: () => down },
    );
    const reachWhy = reached.rows.find((r) => r.id === "cuda-libs")?.why ?? "";
    expect(reachWhy).toContain(
      "offline (no answer from github.com, pypi.org, registry.npmjs.org or huggingface.co): nothing was downloaded; this item is still missing",
    );
    const bySwitch = harness();
    const switched = await engine.runFixes(
      [mkRow("cuda-libs", "gpu-libs", { found: "missing" })],
      baseCtx({
        repo,
        runId: "offline-switch",
        offline: undefined,
        env: { FRIDAY_OFFLINE: "1" },
      } as Ctx),
      bySwitch.deps,
    );
    expect(switched.rows.find((r) => r.id === "cuda-libs")?.why).toBe(
      "offline (FRIDAY_OFFLINE=1): nothing was downloaded; this item is still missing",
    );
    const kept = await engine.runFixes(
      [mkRow("chat-model", "local-models", { blocker: false, found: "outdated" })],
      baseCtx({
        repo,
        runId: "offline-kept",
        offline: undefined,
        env: { FRIDAY_OFFLINE: "1" },
      } as Ctx),
      harness().deps,
    );
    expect(kept.rows.find((r) => r.id === "chat-model")?.why).toContain("installed copy stays");
  });

  it("disk low: a NEEDS YOU row with the sizes, and the downloads wait", async () => {
    const h = harness();
    const rows = [
      mkRow("disk", "owner", { found: "12.3 GB", want: "25 GB" }),
      mkRow("python", "runtimes"),
    ];
    const ledger = await engine.runFixes(rows, baseCtx({ repo }), h.deps);
    expect(h.calls).toHaveLength(0);
    const disk = ledger.rows.find((r) => r.id === "disk") as LedgerRow;
    expect(disk.state).toBe("NEEDS YOU");
    expect(disk.why).toBe("12.3 GB free, need 25 GB");
    expect(disk.next).toMatch(/free space or move FRIDAY/);
    expect(ledger.rows.find((r) => r.id === "python")?.state).toBe("STILL BROKEN");
    expect(ledger.rows.find((r) => r.id === "python")?.why).toMatch(/12\.3 GB free, need 25 GB/);
    expect(ledger.rows.find((r) => r.id === "python")?.next).toMatch(/free space or move FRIDAY/);
  });

  it("pip stopped at its limit: the Python entries are skipped with the continue-later words", async () => {
    const h = harness();
    const rows = [mkRow("python", "runtimes"), mkRow("runtime-folders", "init-runtime")];
    const ledger = await engine.runFixes(rows, baseCtx({ repo, pipStopOpen: true }), h.deps);
    const py = ledger.rows.find((r) => r.id === "python") as LedgerRow;
    expect(py.state).toBe("STILL BROKEN");
    expect(py.why).toMatch(/pip stopped after 30 min/);
    expect(py.next).toMatch(/npm run setup/);
    expect(h.calls).toHaveLength(1);
  });

  it("winget missing: NEEDS YOU with the App Installer link, nothing is spawned for it", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("winget", null, { name: "winget (App Installer)" })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.calls).toHaveLength(0);
    const row = ledger.rows[0] as LedgerRow;
    expect(row.state).toBe("NEEDS YOU");
    expect(row.next).toMatch(/aka\.ms\/getwinget/);
    expect(row.next).toMatch(/^Install App Installer/);
  });

  it("an unfixable row that blocks the build is STILL BROKEN, not NEEDS YOU", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("winget", null, { blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
    expect(engine.blockersLeft(ledger)).toBe(1);
  });

  it("names the program that holds a busy port", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("port-kernel", "owner", { found: "python.exe", want: "8765" })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(ledger.rows[0]?.why).toBe("port 8765 is used by python.exe");
    expect(ledger.rows[0]?.state).toBe("NEEDS YOU");
  });

  it("skips Windows-only entries on another platform", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("git", "toolchain")],
      baseCtx({ repo, platform: "linux" }),
      h.deps,
    );
    expect(h.calls).toHaveLength(0);
    expect(ledger.rows[0]?.state).toBe("SKIPPED");
    expect(ledger.rows[0]?.why).toMatch(/Windows/);
  });

  it("leaves an intentional or skipped row alone", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [
        mkRow("a", "engines", { intentional: true }),
        mkRow("b", "engines", { skipped: "off by default" }),
      ],
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.calls).toHaveLength(0);
    expect(ledger.rows).toHaveLength(0);
  });
});

describe("the Ollama service", () => {
  it("starts ollama serve detached and waits for 127.0.0.1:11434", async () => {
    const h = harness();
    const ledger = await engine.runFixes(
      [mkRow("ollama-running", "service", { found: "installed, not running" })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.cmd).toMatch(/ollama/);
    expect(h.calls[0]?.args).toEqual(["serve"]);
    expect(h.calls[0]?.opts).toMatchObject({ detached: true });
    expect(h.deps.poll).toHaveBeenCalledWith(
      expect.objectContaining({ host: "127.0.0.1", port: 11434, timeoutMs: 30_000 }),
    );
    expect(ledger.rows[0]?.state).toBe("FIXED");
  });

  it("is STILL BROKEN when the port never answers", async () => {
    const h = harness({ after: () => ({ ok: false }) });
    (h.deps.poll as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    const ledger = await engine.runFixes(
      [mkRow("ollama-running", "service")],
      baseCtx({ repo }),
      h.deps,
    );
    expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
    expect(ledger.rows[0]?.why).toMatch(/127\.0\.0\.1:11434/);
    expect(ledger.rows[0]?.next).toBe("ollama serve");
  });
});

describe("the voice entry", () => {
  it("retries once with the opt-in mirror when Hugging Face is down", async () => {
    let n = 0;
    const h = harness({
      spawn: () => ({
        status: ++n === 1 ? 1 : 0,
        stderrTail: n === 1 ? "huggingface.co unreachable" : "",
      }),
    });
    const ledger = await engine.runFixes(
      [mkRow("voice:vad", "voice-packs")],
      baseCtx({ repo, hfDown: true }),
      h.deps,
    );
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.opts["env"]).toMatchObject({ FRIDAY_HF_MIRROR: "1" });
    expect(ledger.rows[0]?.state).toBe("FIXED");
  });

  it("does not use the mirror while Hugging Face answers", async () => {
    const h = harness({
      spawn: () => ({ status: 1, stderrTail: "boom" }),
      after: () => ({ ok: false }),
    });
    await engine.runFixes(
      [mkRow("voice:vad", "voice-packs")],
      baseCtx({ repo, hfDown: false }),
      h.deps,
    );
    // two ways (the second re-verifies with --force); neither uses the mirror while Hugging Face answers
    expect(h.calls).toHaveLength(2);
    for (const call of h.calls) expect(call.opts["env"]).not.toHaveProperty("FRIDAY_HF_MIRROR");
  });
});

describe("notices", () => {
  it("records every open row with the exact next action and the owner flag", async () => {
    const h = harness({ after: () => ({ ok: false }) });
    await engine.runFixes(
      [mkRow("e", "electron"), mkRow("winget", null)],
      baseCtx({ repo }),
      h.deps,
    );
    const recorded = h.recordNotice.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(recorded.map((r) => r["id"]).sort()).toEqual(["e", "winget"]);
    expect(recorded.find((r) => r["id"] === "winget")).toMatchObject({
      owner: true,
      state: "needs-you",
    });
    expect(recorded.find((r) => r["id"] === "e")).toMatchObject({
      state: "failed",
    });
    expect(String(recorded.find((r) => r["id"] === "e")?.["repair"])).toMatch(
      /by hand from its official page/,
    );
  });
});

describe("the ledger file", () => {
  it("round-trips atomically and leaves no temporary file", () => {
    const ledger: Ledger = {
      schema: 1,
      runId: "doctor-x-1",
      mode: "once",
      startedAt: "2026-12-04T10:00:00.000Z",
      endedAt: null,
      actions: {},
      rows: [],
    };
    expect(engine.writeLedger(ledger, { root })).toBe(true);
    expect(engine.readLedger({ root })).toEqual(ledger);
    expect(readdirSync(path.join(root, "runtime"))).toEqual(["doctor-run.json"]);
  });

  it("reads a missing or damaged file as null", () => {
    expect(engine.readLedger({ root })).toBeNull();
    mkdirSync(path.join(root, "runtime"), { recursive: true });
    writeFileSync(path.join(root, "runtime", "doctor-run.json"), "{ nope");
    expect(engine.readLedger({ root })).toBeNull();
    writeFileSync(path.join(root, "runtime", "doctor-run.json"), JSON.stringify({ schema: 1 }));
    expect(engine.readLedger({ root })).toBeNull();
  });

  it("the final ledger on disk equals the one returned and has an end time", async () => {
    const h = harness();
    const ledger = await engine.runFixes([mkRow("e", "electron")], baseCtx({ repo }), h.deps);
    expect(ledger.endedAt).not.toBeNull();
    expect(JSON.parse(readFileSync(path.join(root, "runtime", "doctor-run.json"), "utf8"))).toEqual(
      ledger,
    );
    expect(ledger.schema).toBe(1);
    expect(ledger.mode).toBe("full");
  });

  it("alreadyRan is true only for an attempted entry of the same run", () => {
    const ledger: Ledger = {
      schema: 1,
      runId: "r1",
      mode: "full",
      startedAt: "",
      endedAt: null,
      actions: {
        deps: { attempted: true, at: "", ms: 1, result: "fixed", why: "", next: "", rows: [] },
        models: {
          attempted: false,
          at: "",
          ms: 0,
          result: "skipped",
          why: "offline",
          next: "",
          rows: [],
        },
      },
      rows: [],
    };
    expect(engine.alreadyRan("deps", ledger, "r1")).toBe(true);
    expect(engine.alreadyRan("deps", ledger, "r2")).toBe(false);
    expect(engine.alreadyRan("models", ledger, "r1")).toBe(false);
    expect(engine.alreadyRan("deps", null, "r1")).toBe(false);
  });
});

describe("blockersLeft and the closing table", () => {
  const sample = (): Ledger => ({
    schema: 1,
    runId: "r",
    mode: "full",
    startedAt: "",
    endedAt: "",
    actions: {},
    rows: [
      {
        id: "a",
        name: "Node dependencies",
        state: "STILL BROKEN",
        blocker: true,
        why: "npm ERR! network timeout at registry.npmjs.org",
        next: "npm ci",
      },
      {
        id: "b",
        name: "Voice pack Silero VAD",
        state: "STILL BROKEN",
        blocker: false,
        why: "stopped after 60 min",
        next: "node scripts/setup-python.cjs --phase voice-packs",
      },
      {
        id: "c",
        name: "winget (App Installer)",
        state: "NEEDS YOU",
        blocker: false,
        why: "winget is missing",
        next: "Install App Installer: https://aka.ms/getwinget",
      },
      {
        id: "d",
        name: "Chat model",
        state: "SKIPPED",
        blocker: false,
        why: "offline: nothing was downloaded",
        next: "connect to the internet, then run the doctor again",
      },
      {
        id: "e",
        name: "Electron binary",
        state: "FIXED",
        blocker: true,
        why: "v33 -> v35",
        next: "",
      },
    ],
  });

  it("counts only the STILL BROKEN rows that block", () => {
    expect(engine.blockersLeft(sample())).toBe(1);
    expect(engine.blockersLeft({ ...sample(), rows: [] })).toBe(0);
    expect(engine.blockersLeft(null as unknown as Ledger)).toBe(0);
  });

  it.each([61, 81])("fits %i columns and ends with the count line", (width) => {
    const text = engine.closingTable(sample(), { width });
    const lines = text.split("\n");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(width - 1);
    expect(lines[0]).toMatch(/^STATE\s+ITEM\s+WHY\s+NEXT$|^STATE\s+ITEM\s+WHY/);
    expect(lines.at(-1)).toBe("FIXED 1  STILL BROKEN 2  NOTICE 0  NEEDS YOU 1");
    for (const word of ["FIXED", "STILL BROKEN", "NOTICE", "NEEDS YOU"])
      expect(text).toContain(word);
    // a SKIPPED ledger row is data of the ledger: no printed row and no count word
    expect(text).not.toContain("SKIPPED");
    expect(lines.filter((line) => /^SKIPPED\s/.test(line))).toHaveLength(0);
  });

  it("puts the open rows first and still shows the count line for an empty ledger", () => {
    const text = engine.closingTable(sample(), { width: 81 });
    expect(text.indexOf("STILL BROKEN")).toBeLessThan(text.indexOf("FIXED"));
    const empty = engine.closingTable({ ...sample(), rows: [] }, { width: 61 });
    expect(empty.trim()).toBe("FIXED 0  STILL BROKEN 0  NOTICE 0  NEEDS YOU 0");
  });
});

describe("the toolkit, the deadline, the result line, the network break and the engines ways (owner log 2)", () => {
  const MIN = 60_000;
  const failing = { spawn: () => ({ status: 1, signal: null, stderrTail: "it broke" }) };
  const open = () => ({ ok: false, found: "not installed" });
  const down = (hosts: string[]) =>
    Object.fromEntries(hosts.map((host) => [host, { state: "down", ms: 1 }]));
  const up = (hosts: string[]) =>
    Object.fromEntries(hosts.map((host) => [host, { state: "up", ms: 1 }]));

  it("hands each child the open row names and the moment its step must be over (a minute before the limit)", async () => {
    const h = harness({ ...failing, after: open });
    const t0 = h.clock.t;
    await engine.runFixes(
      [
        mkRow("tool:fzf", "toolkit", { name: "fzf" }),
        mkRow("tool:jq", "toolkit", { name: "jq (JSON)" }),
      ],
      baseCtx({ repo }),
      h.deps,
    );
    const env0 = h.calls[0]?.opts["env"] as Record<string, string>;
    const env1 = h.calls[1]?.opts["env"] as Record<string, string>;
    expect(env0["FRIDAY_PREFETCH_TOOLKIT_ONLY"]).toBe("fzf,jq (JSON)");
    expect(env0["FRIDAY_STEP_DEADLINE_MS"]).toBe(String(t0 + 10 * MIN - MIN));
    // the second way starts one clock tick later and is read as winget and the official installer only
    expect(env1["FRIDAY_PREFETCH_TOOLKIT_ONLY"]).toBe("fzf,jq (JSON)");
    expect(env1["FRIDAY_PREFETCH_TOOLKIT_UPDATE"]).toBe("0");
    expect(env1["FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE"]).toBe("1");
    expect(env1["FRIDAY_STEP_DEADLINE_MS"]).toBe(String(t0 + 1000 + 10 * MIN - MIN));
    expect(h.calls[0]?.args.at(-1)).toMatch(/prefetch-toolkit\.cjs$/);
  });

  it("a way that runs out of time gives exactly one 'trying another way' line, a result line and the reason", async () => {
    const h = harness({
      spawn: () => ({ status: null, signal: "SIGTERM", timedOut: true, stderrTail: "" }),
      after: open,
    });
    const ledger = await engine.runFixes(
      [mkRow("tool:fzf", "toolkit", { name: "fzf", blocker: true })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(h.logs.filter((line) => /trying another way/.test(line))).toHaveLength(1);
    expect(ledger.rows[0]?.why).toBe("stopped after 10 min");
    expect(h.logs.filter((line) => /^\[FRIDAY\] Agent toolkit: /.test(line))).toEqual([
      "[FRIDAY] Agent toolkit: still broken - stopped after 10 min (2 ways tried)",
    ]);
  });

  it("every entry ends with one result line: ok when it is repaired, notice when only some of it is", async () => {
    const good = harness();
    await engine.runFixes(
      [mkRow("tool:fzf", "toolkit", { name: "fzf" })],
      baseCtx({ repo }),
      good.deps,
    );
    expect(good.logs.filter((line) => /^\[FRIDAY\] Agent toolkit: /.test(line))).toEqual([
      "[FRIDAY] Agent toolkit: ok - 1 repaired (1 way tried)",
    ]);
    const some = harness({
      ...failing,
      after: (id) => (id === "tool:fzf" ? { ok: true } : open()),
    });
    await engine.runFixes(
      [
        mkRow("tool:fzf", "toolkit", { name: "fzf" }),
        mkRow("tool:jq", "toolkit", { name: "jq (JSON)" }),
      ],
      baseCtx({ repo }),
      some.deps,
    );
    const line = some.logs.filter((entry) => /^\[FRIDAY\] Agent toolkit: /.test(entry));
    expect(line).toHaveLength(1);
    expect(line[0]).toMatch(
      /^\[FRIDAY\] Agent toolkit: notice - 1 of 2 repaired; 1 waits: .* \(2 ways tried\)$/,
    );
  });

  describe("GitHub does not answer", () => {
    const asking = (stderr: string) => {
      const asked: string[][] = [];
      const h = harness({
        spawn: () => ({ status: 1, signal: null, stderrTail: stderr }),
        after: open,
      });
      const deps = {
        ...h.deps,
        probeHosts: async (hosts: string[]) => {
          asked.push(hosts);
          return down(hosts);
        },
      };
      return { h, deps, asked };
    };
    const gitRow = () => [mkRow("git", "toolchain", { blocker: true })];
    const NET = "no answer from github.com; run npm run doctor again online";

    it("breaks the ladder before a way that needs GitHub, and the skipped ways stay on record", async () => {
      const { h, deps, asked } = asking("connect ETIMEDOUT 140.82.112.3:443");
      const ledger = await engine.runFixes(gitRow(), baseCtx({ repo, admin: true }), deps);
      expect(h.spawn).toHaveBeenCalledTimes(1);
      expect(asked).toEqual([["github.com", "api.github.com"]]);
      expect(ledger.actions["toolchain"]?.attempts?.[0]?.result).toBe("failed");
      expect(
        ledger.actions["toolchain"]?.attempts?.slice(1).every((a) => a.result === "skipped"),
      ).toBe(true);
      expect(h.logs.filter((line) => /trying another way/.test(line))).toHaveLength(0);
    });

    it("a failure that is itself a network failure keeps its own words and gets the hint appended", async () => {
      const { deps } = asking("connect ETIMEDOUT 140.82.112.3:443");
      const ledger = await engine.runFixes(gitRow(), baseCtx({ repo, admin: true }), deps);
      expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
      expect(ledger.rows[0]?.why).toBe(`connect ETIMEDOUT 140.82.112.3:443; ${NET}`);
    });

    it("an installer's own failure is never rewritten as a network failure", async () => {
      const { deps } = asking("the Git installer exited with code 1603");
      const ledger = await engine.runFixes(gitRow(), baseCtx({ repo, admin: true }), deps);
      expect(ledger.rows[0]?.why).toBe("the Git installer exited with code 1603");
      expect(ledger.rows[0]?.why).not.toContain("github.com");
    });

    it("a permanent reason recorded by the way survives a silent GitHub", async () => {
      const { h, deps } = asking("connect ETIMEDOUT 140.82.112.3:443");
      const notice = {
        id: "git",
        reason: "the installer has no published SHA-256, so it was not run",
        permanent: true,
        at: new Date(h.clock.t + 500).toISOString(),
      };
      const ledger = await engine.runFixes(gitRow(), baseCtx({ repo, admin: true }), {
        ...deps,
        runStartedAt: () => 0,
        // nothing is recorded before the way runs; the way itself records it
        readNotices: () => (h.spawn.mock.calls.length ? [notice] : []),
      });
      expect(h.spawn).toHaveBeenCalledTimes(1);
      expect(ledger.rows[0]?.why).toBe("the installer has no published SHA-256, so it was not run");
    });

    it("the toolkit's second way asks GitHub nothing, so a silent GitHub does not skip it", async () => {
      const { h, deps } = asking("connect ETIMEDOUT 140.82.112.3:443");
      const ledger = await engine.runFixes(
        [mkRow("tool:fzf", "toolkit", { name: "fzf" })],
        baseCtx({ repo }),
        deps,
      );
      expect(h.spawn).toHaveBeenCalledTimes(2);
      const second = h.calls[1]?.opts["env"] as Record<string, string>;
      expect(second["FRIDAY_PREFETCH_TOOLKIT_UPDATE"]).toBe("0");
      expect(second["FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE"]).toBe("1");
      expect(ledger.actions["toolkit"]?.attempts?.map((a) => a.result)).toEqual([
        "failed",
        "failed",
      ]);
      expect(ledger.rows[0]?.why).toBe(`connect ETIMEDOUT 140.82.112.3:443; ${NET}`);
    });

    it("only the toolkit's second way is marked as needing no GitHub", () => {
      const rungs = (id: string) =>
        (
          engine.CATALOGUE.find((entry) => entry.id === id) as unknown as {
            rungs: (ctx: Ctx, rows: Row[]) => Array<{ needsGitHub?: boolean }>;
          }
        ).rungs(baseCtx({ repo }), [mkRow("x", id)]);
      expect(rungs("toolkit").map((rung) => rung.needsGitHub)).toEqual([undefined, false]);
      expect(rungs("toolchain").every((rung) => rung.needsGitHub !== false)).toBe(true);
    });

    it("an answering GitHub leaves the ladder as it was", async () => {
      const h = harness({ ...failing, after: open });
      const deps = { ...h.deps, probeHosts: async (hosts: string[]) => up(hosts) };
      await engine.runFixes(
        [mkRow("tool:fzf", "toolkit", { name: "fzf" })],
        baseCtx({ repo }),
        deps,
      );
      expect(h.spawn).toHaveBeenCalledTimes(2);
    });

    it("a pip phase is never stopped for GitHub: it does not ask GitHub at all", async () => {
      const probeHosts = vi.fn(async (hosts: string[]) => down(hosts));
      const h = harness({ ...failing, after: open });
      await engine.runFixes([mkRow("python:a", "runtimes")], baseCtx({ repo }), {
        ...h.deps,
        probeHosts,
      });
      expect(probeHosts).not.toHaveBeenCalled();
      expect(h.spawn).toHaveBeenCalledTimes(3);
    });
  });

  describe("the engines ways", () => {
    const rungsOf = (rows: Row[]) =>
      (
        engine.CATALOGUE.find((entry) => entry.id === "engines") as unknown as {
          rungs: (ctx: Ctx, rows: Row[]) => Array<{ label: string }>;
        }
      )
        .rungs(baseCtx({ repo }), rows)
        .map((rung) => rung.label);

    it("a runner that is not installed gets no updater way: the updater only updates an installed runner", () => {
      expect(
        rungsOf([mkRow("llamacpp-runtime", "engines", { found: "missing" })]).some((label) =>
          /runners-status/.test(label),
        ),
      ).toBe(false);
      expect(
        rungsOf([mkRow("ollama", "engines", { found: "not installed" })]).some((label) =>
          /runners-status/.test(label),
        ),
      ).toBe(false);
    });

    it("the updater way runs above the entry's 10 min, within Doctor's time left, and hands it the step deadline", async () => {
      const def = engine.CATALOGUE.find((entry) => entry.id === "engines") as unknown as {
        timeoutMs: number;
        rungs: (
          ctx: Ctx,
          rows: Row[],
        ) => Array<{
          label: string;
          run?: (
            c: Ctx,
            r: Row[],
            deps: unknown,
            limit: { timeoutMs: number; leftMs?: number },
          ) => Promise<{ ok: boolean }>;
        }>;
      };
      const rung = def
        .rungs(baseCtx({ repo }), [mkRow("llamacpp-runtime", "engines", { found: "b8821" })])
        .find((r) => /runners-status/.test(r.label));
      expect(typeof rung?.run).toBe("function");
      const h = harness();
      const MIN = 60_000;
      const started = h.clock.t;
      await rung!.run!(baseCtx({ repo }), [], h.deps, {
        timeoutMs: def.timeoutMs,
        leftMs: 100 * MIN,
      });
      const call = h.calls[0]!;
      expect(call.args.some((a) => a.endsWith("runners-status.cjs"))).toBe(true);
      expect(call.args).toContain("--update");
      const limitMs = engine.RUNNER_RUNG_MS;
      expect(limitMs).toBeGreaterThan(def.timeoutMs);
      expect(call.opts["timeoutMs"]).toBe(limitMs);
      const env = call.opts["env"] as Record<string, string>;
      // A minute before the rung's limit: the updater starts no swap the kill could cut.
      expect(Number(env["FRIDAY_STEP_DEADLINE_MS"])).toBe(started + limitMs - MIN);
      // Never more than Doctor has left in all, never less than the entry's own limit.
      expect(engine.runnerRungMs({ timeoutMs: def.timeoutMs, leftMs: 20 * MIN })).toBe(20 * MIN);
      expect(engine.runnerRungMs({ timeoutMs: def.timeoutMs, leftMs: 2 * MIN })).toBe(
        def.timeoutMs,
      );
      expect(engine.runnerRungMs({ timeoutMs: def.timeoutMs })).toBe(limitMs);
    });

    it("a runner that is installed and behind still gets it", () => {
      expect(
        rungsOf([mkRow("llamacpp-runtime", "engines", { found: "b8821, planned b9000" })]).some(
          (label) => /runners-status/.test(label),
        ),
      ).toBe(true);
    });
  });
});

describe("W5 C2: the Ollama app way says why it is used", () => {
  it("keeps the order serve, app, port holder, and prints the INFO line before the app starts", async () => {
    const serviceDef = engine.CATALOGUE.find((entry) => entry.id === "service") as unknown as {
      rungs: (ctx: Ctx, rows: Row[]) => Array<{ label: string }>;
    };
    expect(serviceDef.rungs(baseCtx({ repo }), []).map((r) => r.label)).toEqual([
      expect.stringMatching(/^ollama serve/),
      expect.stringMatching(/ollama app\.exe/),
      expect.stringMatching(/port 11434/),
    ]);
    const seen: { logs: string[] | null } = { logs: null };
    const h = harness({
      spawn: (cmd) => {
        if (/ollama app\.exe$/.test(cmd)) {
          seen.logs = [...h.logs];
          return { status: 0, signal: null, stderrTail: "" };
        }
        return { status: 1, signal: null, stderrTail: "it did not start" };
      },
      after: () => ({ ok: false }),
    });
    await engine.runFixes(
      [mkRow("ollama-running", "service", { found: "installed, not running" })],
      baseCtx({ repo, env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" } }),
      h.deps,
    );
    const info =
      "INFO     the Ollama desktop app can open a window by itself (Ollama issue 18415); using it only because ollama serve did not start";
    expect(seen.logs).not.toBeNull();
    expect((seen.logs ?? []).some((line) => line.includes(info))).toBe(true);
    // the plain serve way never says it
    expect(h.logs.filter((line) => line.includes("Ollama issue 18415"))).toHaveLength(1);
  });
});

describe("W5 C1: a server that outlives Doctor starts in a hidden console on Windows", () => {
  type SpawnFn = (...a: unknown[]) => unknown;
  const childProcess = require_("node:child_process") as { spawn: SpawnFn };
  const spawnOf = (engine as unknown as { defaultSpawn: SpawnFn }).defaultSpawn;
  const OLLAMA = "C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
  const LOG = "C:\\Users\\me\\FRIDAY\\runtime\\logs\\ollama-serve.log";
  // A Windows path is a plain file name on this machine: if a way ever opened the log it would leave that file in the cwd.
  afterEach(() => rmSync(path.join(process.cwd(), LOG), { force: true }));
  const asWin32 = async (run: () => Promise<void>) => {
    const original = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      await run();
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  };
  const fakeChild = (code: number | null) => {
    const child = new EventEmitter() as EventEmitter & { unref: () => void };
    child.unref = vi.fn();
    if (code !== null) setImmediate(() => child.emit("exit", code));
    return child;
  };

  it("hands the start to cmd.exe (start /B, no console, windowsHide, no numeric stdio) and says it was hidden", async () => {
    const spy = vi.spyOn(childProcess, "spawn").mockImplementation(() => fakeChild(0));
    try {
      await asWin32(async () => {
        const out = (await spawnOf(OLLAMA, ["serve"], {
          detached: true,
          cwd: repo,
          env: { OLLAMA_HOST: "127.0.0.1:11434" },
          logFile: LOG,
        })) as Record<string, unknown>;
        expect(out).toMatchObject({ status: 0, hidden: true });
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const [command, args, options] = spy.mock.calls[0] as unknown as [
        string,
        string[],
        Record<string, unknown>,
      ];
      expect(command).toMatch(/cmd\.exe$/i);
      expect(args.join(" ")).toContain('start "" /B');
      expect(args.join(" ")).toContain(`"${OLLAMA}" serve`);
      expect(args.join(" ")).toContain(`>>"${LOG}" 2>&1`);
      expect(options).toMatchObject({ windowsHide: true, detached: false, stdio: "ignore" });
      expect(Array.isArray(options["stdio"])).toBe(false);
      expect((options["env"] as Record<string, string>)["OLLAMA_HOST"]).toBe("127.0.0.1:11434");
    } finally {
      spy.mockRestore();
    }
  });

  it("a bare name that is not on PATH keeps the plain detached start", async () => {
    const spy = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = vi.fn();
      setImmediate(() => child.emit("spawn"));
      return child;
    });
    try {
      await asWin32(async () => {
        const out = (await spawnOf("ollama", ["serve"], {
          detached: true,
          env: { PATH: "" },
        })) as Record<string, unknown>;
        expect(out["status"]).toBe(0);
        expect(out["hidden"]).toBeUndefined();
      });
      const [command, args, options] = spy.mock.calls[0] as unknown as [
        string,
        string[],
        Record<string, unknown>,
      ];
      expect([command, args]).toEqual(["ollama", ["serve"]]);
      expect(options).toMatchObject({ detached: true, windowsHide: true });
    } finally {
      spy.mockRestore();
    }
  });

  it("a hidden start that fails falls back to the plain detached start once", async () => {
    let n = 0;
    const spy = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
      n += 1;
      if (n === 1) return fakeChild(1);
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = vi.fn();
      setImmediate(() => child.emit("spawn"));
      return child;
    });
    try {
      await asWin32(async () => {
        const out = (await spawnOf(OLLAMA, ["serve"], { detached: true })) as Record<
          string,
          unknown
        >;
        expect(out["status"]).toBe(0);
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[1]?.[0]).toBe(OLLAMA);
    } finally {
      spy.mockRestore();
    }
  });

  it("startOllama prints the hidden-console line when the start came back hidden", async () => {
    const h = harness({ spawn: () => ({ status: 0, hidden: true }) as never });
    await engine.runFixes(
      [mkRow("ollama-running", "service", { found: "installed, not running" })],
      baseCtx({ repo }),
      h.deps,
    );
    expect(
      h.logs.some((l) =>
        l.includes("INFO     ollama serve started in a hidden console (no windows will open)"),
      ),
    ).toBe(true);
  });
});

describe("W5: Tesseract winget packages, the official id first and the Mannheim one second", () => {
  it("winget tries tesseract-ocr.tesseract as one way and UB-Mannheim.TesseractOCR as the next", () => {
    const e = engine as unknown as {
      WINGET_IDS: Record<string, string>;
      WINGET_SECOND_IDS: Record<string, string>;
      CATALOGUE: Array<{
        id: string;
        rungs: (
          ctx: Ctx,
          rows: Row[],
        ) => Array<{ label: string; steps?: Array<{ args: string[] }> }>;
      }>;
    };
    expect(e.WINGET_IDS["tesseract"]).toBe("tesseract-ocr.tesseract");
    expect(e.WINGET_SECOND_IDS["tesseract"]).toBe("UB-Mannheim.TesseractOCR");
    const rungs = (e.CATALOGUE.find((entry) => entry.id === "toolchain")?.rungs(baseCtx({ repo }), [
      mkRow("tesseract", "toolchain"),
    ]) ?? []) as Array<{ label: string; steps?: Array<{ args: string[] }> }>;
    const ids = rungs
      .filter((rung) => /^winget install/.test(rung.label))
      .map((rung) => rung.steps?.[0]?.args[2]);
    expect(ids).toEqual(["tesseract-ocr.tesseract", "UB-Mannheim.TesseractOCR"]);
    // a tool with no second package gets only the first winget way
    const lone = (e.CATALOGUE.find((entry) => entry.id === "toolchain")?.rungs(baseCtx({ repo }), [
      mkRow("git", "toolchain"),
    ]) ?? []) as Array<{ label: string }>;
    expect(lone.filter((rung) => /^winget install/.test(rung.label))).toHaveLength(1);
  });
});
