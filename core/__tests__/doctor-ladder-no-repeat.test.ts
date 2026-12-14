/**
 * The repair ladder never runs a whole phase again for nothing (owner log 2026-12-13, second run): the next way starts only
 * for a row that is still not ok on a fresh re-check AND whose failure another way can change. A way that ended clean and left
 * the row as it was is not repeated with other switches; a failure marked permanent in this run ends the ladder for that row;
 * a way that only helps pip rows is not run for a runner; an item fixed on the way leaves no notice behind; and a row that
 * only became broken because of the repair (the GPU libraries once the venv exists) is repaired in the same step.
 * Every process is injected: nothing starts on this machine.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Row = Record<string, unknown>;
type Notice = Record<string, unknown>;
type Ledger = {
  actions: Record<string, { attempts: Array<{ label: string; result: string }> }>;
  rows: Array<{ id: string; state: string; why: string }>;
};
const probes = require_("../../scripts/doctor-probes.cjs") as {
  envRow: (check: Row) => Row;
};
const engine = require_("../../scripts/doctor-fix.cjs") as {
  runFixes: (rows: Row[], ctx: Row, deps: Row) => Promise<Ledger>;
  CATALOGUE: Array<{ id: string; rungs: (ctx: Row, rows: Row[]) => Array<Row> }>;
};
const doctor = require_("../../scripts/doctor.cjs") as {
  runDoctor: (steps: Row[], log: (l: string) => void, env: Row, deps: Row) => Promise<Row>;
};

const mkRow = (id: string, phase: string, extra: Row = {}): Row => ({
  id,
  name: id,
  group: null,
  phase,
  required: true,
  blocker: false,
  ok: false,
  intentional: false,
  skipped: null,
  found: "missing",
  want: "installed",
  fix: null,
  owner: false,
  setupStep: null,
  ...extra,
});

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-no-repeat-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function harness(options: {
  rowNow: (id: string, calls: number) => Row;
  status?: number;
  notices?: Notice[];
}) {
  let calls = 0;
  const logs: string[] = [];
  const cleared: string[] = [];
  const spawn = vi.fn(async () => {
    calls += 1;
    return { status: options.status ?? 0, stderrTail: options.status ? "it broke" : "" };
  });
  const deps = {
    spawn,
    probe: vi.fn(async (ids: string[]) => ids.map((id) => options.rowNow(id, calls))),
    log: (line: string) => logs.push(line),
    recordNotice: () => {},
    clearNotice: (id: string) => cleared.push(id),
    clearStamp: () => {},
    readNotices: () => options.notices ?? [],
    runStartedAt: () => 0,
    refreshPath: () => false,
  };
  const ctx = (runId: string) => ({ runId, platform: "win32", env: {}, root, repo: root });
  return { deps, spawn, logs, cleared, ctx };
}
const recorded = (kind: string, id: string, extra: Notice = {}): Notice => ({
  id,
  kind,
  reason: "it did not finish",
  at: new Date(Date.now() + 60_000).toISOString(),
  ...extra,
});
const results = (ledger: Ledger, entry: string) =>
  ledger.actions[entry]?.attempts.map((a) => a.result);

describe("a way that ended clean and changed nothing is not run again", () => {
  const rows = () => [
    mkRow("python:a", "runtimes"),
    mkRow("python:b", "runtimes", { found: "cpu" }),
  ];
  const after = (id: string) =>
    id === "python:a"
      ? mkRow(id, "runtimes", { ok: true })
      : mkRow(id, "runtimes", { found: "cpu" });

  it("one open row that the way cannot change: the phase runs once, the other two ways are on record as skipped", async () => {
    const h = harness({ rowNow: after });
    const ledger = await engine.runFixes(rows(), h.ctx("nr-1"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(results(ledger, "runtimes")).toEqual(["failed", "skipped", "skipped"]);
    expect(h.logs.filter((l) => /trying another way/.test(l))).toHaveLength(0);
    expect(ledger.rows.find((r) => r.id === "python:a")?.state).toBe("FIXED");
    expect(ledger.rows.find((r) => r.id === "python:b")?.state).toBe("STILL BROKEN");
    // a second caller of the same run has nothing left to start
    const again = harness({ rowNow: after });
    await engine.runFixes(rows(), again.ctx("nr-1"), again.deps);
    expect(again.spawn).not.toHaveBeenCalled();
  });

  it("a row that says something else now (installed but not importable) still gets the next way", async () => {
    const h = harness({
      rowNow: (id, calls) =>
        id === "python:a"
          ? mkRow(id, "runtimes", { ok: true })
          : mkRow(id, "runtimes", {
              found:
                calls < 2
                  ? "1.0 installed but not importable"
                  : "1.0 installed but not importable!",
            }),
    });
    await engine.runFixes(rows(), h.ctx("nr-2"), h.deps);
    expect(h.spawn.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("a failure a child recorded while the way ran (a package notice) gives the next way its reason", async () => {
    const h = harness({ rowNow: after, notices: [recorded("package", "package:b")] });
    await engine.runFixes(rows(), h.ctx("nr-3"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(3);
  });

  it("a way that exits with an error goes on as before: three ways, every attempt failed", async () => {
    const h = harness({ rowNow: (id) => mkRow(id, "runtimes"), status: 1 });
    const ledger = await engine.runFixes(rows(), h.ctx("nr-4"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(3);
    expect(results(ledger, "runtimes")).toEqual(["failed", "failed", "failed"]);
  });
});

describe("a failure marked permanent in this run ends the ladder for that row", () => {
  it("recorded while the first way ran: no second way, the row keeps the notice's own reason", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "voice-models"),
      notices: [
        recorded("voice", "voice:hindi-ear", {
          permanent: true,
          reason: "the source moved to another project",
        }),
      ],
    });
    const ledger = await engine.runFixes(
      [mkRow("voice:hindi-ear", "voice-models")],
      h.ctx("nr-5"),
      h.deps,
    );
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(ledger.rows[0]).toMatchObject({
      id: "voice:hindi-ear",
      state: "STILL BROKEN",
      why: "the source moved to another project",
    });
    expect(h.logs.join("\n")).toMatch(/no other way can change this/);
  });

  it("a permanent row does not hold back a row the next way can still fix", async () => {
    const h = harness({
      rowNow: (id, calls) =>
        id === "voice:hindi-ear"
          ? mkRow(id, "voice-models")
          : mkRow(id, "voice-models", { ok: calls >= 2 }),
      notices: [
        recorded("voice", "voice:hindi-ear", { permanent: true, reason: "moved" }),
        recorded("voice", "voice:stt-base", { reason: "the line dropped" }),
      ],
    });
    const ledger = await engine.runFixes(
      [mkRow("voice:hindi-ear", "voice-models"), mkRow("voice:stt-base", "voice-models")],
      h.ctx("nr-6"),
      h.deps,
    );
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(ledger.rows.find((r) => r.id === "voice:stt-base")?.state).toBe("FIXED");
    expect(ledger.rows.find((r) => r.id === "voice:hindi-ear")?.state).toBe("STILL BROKEN");
  });
});

describe("what counts as a reason to run a phase again", () => {
  it("a reason that says no digest or signature is published ends the ladder even when the writer set no flag", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "toolchain"),
      notices: [
        recorded("tool", "tool:tesseract", {
          reason:
            "the installer has no published SHA-256 and no valid signature; it was deleted and not run",
        }),
      ],
    });
    const ledger = await engine.runFixes([mkRow("tesseract", "toolchain")], h.ctx("nr-11"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(ledger.rows[0]?.state).toBe("STILL BROKEN");
  });

  it("another item's failure is no reason to run this phase again", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "runtimes", { found: "cpu" }),
      notices: [recorded("package", "package:something-else")],
    });
    await engine.runFixes(
      [mkRow("python:a", "runtimes", { found: "cpu" })],
      h.ctx("nr-12"),
      h.deps,
    );
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });
});

describe("a way that only helps pip rows is not run for a runner", () => {
  // An installed runner that is behind (a missing one is the installer's, and gets no updater way at all).
  const behind = { found: "b8821, planned b9000" };
  const llama = () => [mkRow("llamacpp-runtime", "engines", behind)];
  it("a runner that GitHub could not answer: the pip-only way is skipped, the runner's own update way runs", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "engines", behind),
      notices: [recorded("runtime", "runtime:llamacpp-runtime", { reason: "fetch failed" })],
    });
    const ledger = await engine.runFixes(llama(), h.ctx("nr-7"), h.deps);
    const labels =
      ledger.actions["engines"]?.attempts.map((a) => `${a.result}:${a.label.slice(0, 18)}`) ?? [];
    expect(labels.some((l) => l.startsWith("skipped:pip only"))).toBe(true);
    expect(labels.some((l) => l.startsWith("failed:runners-status"))).toBe(true);
    expect(h.spawn).toHaveBeenCalledTimes(3);
  });

  it("with nothing recorded the runner goes from the first way straight to its own update way", async () => {
    const h = harness({ rowNow: (id) => mkRow(id, "engines", behind) });
    await engine.runFixes(llama(), h.ctx("nr-8"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });
});

describe("an item fixed on the way leaves no notice behind", () => {
  it("the notices of this run about a FIXED row are cleared", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "runtimes", { ok: true }),
      notices: [recorded("package", "package:PyAutoGUI"), recorded("package", "package:other")],
    });
    await engine.runFixes([mkRow("python:pyautogui", "runtimes")], h.ctx("nr-9"), h.deps);
    expect(h.cleared).toEqual(["package:PyAutoGUI"]);
  });
});

describe("a row that became broken only because of the repair is repaired in the same step", () => {
  it("Doctor looks again after a repair and repairs the new rows once (the GPU build of ONNX Runtime)", async () => {
    const first = [mkRow("python", "runtimes")];
    const ort = mkRow("onnx-runtime", "gpu-libs", {
      required: false,
      warn: true,
      found: "planned gpu, installed cpu",
    });
    let phase = 0;
    const runFixes = vi.fn(async (rows: Row[]) => {
      phase += 1;
      return {
        runId: "x",
        actions: {},
        rows: rows.map((r) => ({ id: r["id"], state: "FIXED", why: "", next: "", blocker: false })),
      };
    });
    const probe = vi.fn(async () =>
      phase === 0 ? first : [mkRow("python", "runtimes", { ok: true }), ort],
    );
    const logs: string[] = [];
    await doctor.runDoctor(
      [
        {
          name: "environment check and repair",
          needsProbe: true,
          tier: "blocker",
          phases: ["runtimes", "gpu-libs"],
          next: "x",
        },
      ],
      (l) => logs.push(l),
      { FRIDAY_RUN_ID: "nr-10" },
      { probe, engine: { runFixes }, root, once: true, runId: "nr-10", platform: "win32" },
    );
    expect(runFixes).toHaveBeenCalledTimes(2);
    expect((runFixes.mock.calls[1]?.[0] as Row[]).map((r) => r["id"])).toEqual(["onnx-runtime"]);
  });
});

describe("the ways are marked, never guessed", () => {
  it("only a repeat of the same phase carries `repeat`, and a pip-only way is a repeat", () => {
    for (const id of [
      "runtimes",
      "gpu-libs",
      "engines",
      "places",
      "toolchain",
      "models",
      "voice",
    ]) {
      const def = engine.CATALOGUE.find((entry) => entry.id === id);
      const rungs = def ? def.rungs({ repo: root, root, env: {} }, []) : [];
      expect(rungs[0]?.["repeat"], id).toBeUndefined();
      for (const rung of rungs) if (rung["pipOnly"]) expect(rung["repeat"], id).toBe(true);
    }
  });
});

describe("W5 A1: a pin the marker leaves out is a planned skip, not a failure to repair", () => {
  it("the repair that creates the venv runs once; the aec row then answers intentional and is SKIPPED, not a blocker", async () => {
    const aec = "python:aec-audio-processing";
    const h = harness({
      rowNow: (id) =>
        mkRow(id, "runtimes", {
          ok: true,
          intentional: true,
          skipped: "not needed on Python 3.14: no build of aec-audio-processing for it",
          found: "not needed on Python 3.14: no build of aec-audio-processing for it",
        }),
    });
    const ledger = await engine.runFixes([mkRow(aec, "runtimes")], h.ctx("w5-a1"), h.deps);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    const row = ledger.rows.find((r) => r.id === aec) as Record<string, unknown>;
    expect(row["state"]).toBe("SKIPPED");
    expect(row["blocker"]).toBe(false);
  });
});

describe("W5 A3: the GPU libraries that only became checkable once the venv exists are repaired in the same step", () => {
  it("first probe: python broken, cuda-libs 'cannot be checked'; second: cuda-libs required and not installed", async () => {
    const cudaBefore = probes.envRow({
      name: "CUDA 12 libraries (cuBLAS, cuDNN)",
      phase: "gpu-libs",
      required: false,
      group: "local-models",
      ok: false,
      found: "cannot be checked (no Python runtime yet)",
      want: "installed by npm run setup:python on an NVIDIA PC whose driver reports CUDA 12",
      fix: "npm run doctor",
    });
    const cudaAfter = probes.envRow({
      name: "CUDA 12 libraries (cuBLAS, cuDNN)",
      phase: "gpu-libs",
      required: true,
      group: "local-models",
      ok: false,
      found: "not installed",
      want: "installed by npm run setup:python on an NVIDIA PC whose driver reports CUDA 12",
      fix: "npm run doctor",
    });
    expect(cudaBefore["id"]).toBe("cuda-libs");
    expect(cudaBefore["skipped"]).toBe("not asked of this run");
    let phase = 0;
    const runFixes = vi.fn(async (rows: Row[]) => {
      phase += 1;
      return {
        runId: "x",
        actions: {},
        rows: rows.map((r) => ({ id: r["id"], state: "FIXED", why: "", next: "", blocker: false })),
      };
    });
    const probe = vi.fn(async () =>
      phase === 0
        ? [mkRow("python", "runtimes"), cudaBefore]
        : [mkRow("python", "runtimes", { ok: true }), cudaAfter],
    );
    await doctor.runDoctor(
      [
        {
          name: "environment check and repair",
          needsProbe: true,
          tier: "blocker",
          phases: ["runtimes", "gpu-libs"],
          next: "x",
        },
      ],
      () => {},
      { FRIDAY_RUN_ID: "w5-a3" },
      { probe, engine: { runFixes }, root, once: true, runId: "w5-a3", platform: "win32" },
    );
    expect(runFixes).toHaveBeenCalledTimes(2);
    expect((runFixes.mock.calls[1]?.[0] as Row[]).map((r) => r["id"])).toEqual(["cuda-libs"]);
  });
});

describe("W5 A2: the Hugging Face mirror is not tried for Ollama models", () => {
  const MIRROR = /the same through the opt-in Hugging Face mirror/;
  const ollamaRows = () => [
    mkRow("model:ollama:qwen3-5-4b", "ollama-models", { found: "missing" }),
  ];

  it("an Ollama-only open row: first way fails, the mirror is skipped with its reason, the --force way runs", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "ollama-models", { found: "missing" }),
      status: 1,
    });
    const ledger = await engine.runFixes(ollamaRows(), h.ctx("w5-a2-1"), h.deps);
    const attempts = ledger.actions["models"]?.attempts ?? [];
    const mirror = attempts.find((a) => MIRROR.test(a.label)) as
      { result: string; why?: string } | undefined;
    expect(mirror?.result).toBe("skipped");
    expect(mirror?.why).toBe("nothing it could change");
    expect(
      h.logs.some((l) =>
        /not trying: the same through the opt-in Hugging Face mirror \(FRIDAY_HF_MIRROR=1\) \(Ollama models do not come from Hugging Face\)/.test(
          l,
        ),
      ),
    ).toBe(true);
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });

  it("a local-models row with a failure notice still gets the mirror", async () => {
    const h = harness({
      rowNow: (id) => mkRow(id, "local-models", { found: "missing" }),
      notices: [recorded("model", "model:embed", { reason: "fetch failed" })],
    });
    const ledger = await engine.runFixes(
      [mkRow("model:embed", "local-models", { found: "missing", noticeId: "embed" })],
      h.ctx("w5-a2-2"),
      h.deps,
    );
    const attempts = ledger.actions["models"]?.attempts ?? [];
    expect(attempts.find((a) => MIRROR.test(a.label))?.result).not.toBe("skipped");
  });

  it("the mirror way is marked hfOnly and repeat, the first way is neither", () => {
    const def = engine.CATALOGUE.find((entry) => entry.id === "models");
    const rungs = (def ? def.rungs({ repo: root, root, env: {} }, ollamaRows()) : []) as Row[];
    expect(rungs[0]?.["repeat"]).toBeUndefined();
    expect(rungs[0]?.["hfOnly"]).toBeUndefined();
    expect(rungs[1]).toMatchObject({ hfOnly: true, repeat: true });
  });
});

describe("W5 A4c: the runner updater is offered only for a runner that is installed", () => {
  const rungsFor = (found: string) => {
    const def = engine.CATALOGUE.find((entry) => entry.id === "engines");
    return (
      def
        ? def.rungs({ repo: root, root, env: {} }, [
            mkRow("llamacpp-runtime", "engines", { found }),
          ])
        : []
    ).map((r) => String(r["label"]));
  };
  it("'planned cuda, not installed yet' has no updater way; an installed runner that is behind still has it", () => {
    expect(rungsFor("planned cuda, not installed yet").some((l) => /runners-status/.test(l))).toBe(
      false,
    );
    expect(rungsFor("b8821, planned b9000").some((l) => /runners-status/.test(l))).toBe(true);
    expect(rungsFor("missing").some((l) => /runners-status/.test(l))).toBe(false);
  });

  it("with a failure notice the engines ladder is two spawns: the first way, then --force", async () => {
    const found = "planned cuda, not installed yet";
    const h = harness({
      rowNow: (id) => mkRow(id, "engines", { found }),
      notices: [recorded("runtime", "runtime:llamacpp-runtime", { reason: "fetch failed" })],
    });
    await engine.runFixes(
      [mkRow("llamacpp-runtime", "engines", { found })],
      h.ctx("w5-a4c"),
      h.deps,
    );
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });
});

describe("W5 B: the fast-transfer-off ways set the variable huggingface_hub 1.x reads", () => {
  it("the models way carries HF_XET_HIGH_PERFORMANCE 0 and no HF_HUB_ENABLE_HF_TRANSFER", () => {
    const def = engine.CATALOGUE.find((entry) => entry.id === "models");
    const rungs = (def ? def.rungs({ repo: root, root, env: {} }, ollamaOnly()) : []) as Row[];
    const way = rungs.find((r) => /fast-transfer off/.test(String(r["label"])));
    expect(way?.["env"]).toMatchObject({ HF_XET_HIGH_PERFORMANCE: "0" });
    expect(way?.["env"]).not.toHaveProperty("HF_HUB_ENABLE_HF_TRANSFER");
  });

  it("the voice way passes the same to its child", async () => {
    const def = engine.CATALOGUE.find((entry) => entry.id === "voice");
    const rungs = (def ? def.rungs({ repo: root, root, env: {} }, []) : []) as Array<
      Row & { run?: (...a: unknown[]) => Promise<unknown> }
    >;
    const way = rungs.find((r) => /fast-transfer off/.test(String(r["label"])));
    expect(way?.run).toBeTypeOf("function");
    const spawn = vi.fn(async () => ({ status: 0, stderrTail: "" }));
    await way?.run?.(
      { repo: root, root, env: {}, runId: "w5-b", hfDown: false },
      [mkRow("voice:x", "voice-models")],
      { spawn, now: () => 0, log: () => {} },
      { timeoutMs: 600_000 },
    );
    const env = (spawn.mock.calls[0] as unknown as [string, string[], { env: Row }])[2].env;
    expect(env).toMatchObject({ HF_XET_HIGH_PERFORMANCE: "0" });
    expect(env).not.toHaveProperty("HF_HUB_ENABLE_HF_TRANSFER");
  });
});
const ollamaOnly = () => [mkRow("model:ollama:qwen3-5-4b", "ollama-models")];
