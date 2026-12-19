/**
 * Every network byte of a setup run is counted in ONE record, `<FRIDAY_ROOT>/runtime/run-bytes.json`, whatever folder the
 * file lands in: a Hugging Face model written under `<root>/models` or a speech size under `<root>/cache/stt` counts there
 * too, through the official client and through FRIDAY's own downloader, so the closing "models: downloaded X" line and
 * the line tier see them. An Ollama pull is one speed sample of the line, and each voice step names its own plan.
 * A fake network and a fake client in a temp folder: no real host, no clock, no Python.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs");
const runBytes = require_("../../electron/run-bytes.cjs") as {
  read: (o: Record<string, unknown>) => {
    total: number;
    engines: Record<string, number>;
    samples: { engine: string; id: string; bytes: number; seconds: number }[];
  };
  forRun: (
    engine: string,
    resumedFrom: number,
    root: string,
    env?: Record<string, string>,
  ) => { update: (done: number) => number; finish: (o: Record<string, unknown>) => number };
  fileOf: (root: string) => string;
};
const prefetch = require_("../../scripts/prefetch-models.cjs");
const setupPlan = require_("../../electron/setup-plan.cjs");
const weights = require_("../../electron/voice-weights.cjs");

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const REPO = "test/run-root";
const FILES: Record<string, string> = { "config.json": "{}", "model.bin": "0123456789abcdef" };
const FILE_BYTES = Object.values(FILES).reduce((n, text) => n + Buffer.byteLength(text), 0);
const PIN = {
  revision: "e".repeat(40),
  files: Object.fromEntries(
    Object.entries(FILES).map(([name, text]) => [name, { sha256: sha(text), bytes: text.length }]),
  ),
};
const pinForRepo = (name: string) => (name === REPO ? PIN : null);
const hf = { kind: "hf-repo", repo: REPO, label: "Hugging Face" };

let root = "";
let runSeq = 0;
let runId = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-run-root-"));
  runSeq += 1;
  runId = `run-root-${runSeq}`;
  vi.stubEnv("FRIDAY_ROOT", root);
  vi.stubEnv("FRIDAY_RUN_ID", runId);
  vi.stubEnv("FRIDAY_LINE_TIER", "");
  vi.stubEnv("FRIDAY_LINE_MBPS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Every host serves the pinned files (HEAD answers the size only). */
const fakeNetwork = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: { method?: string } = {}) => {
      const url = String(input);
      const tail = url.split("/resolve/")[1];
      if (!tail) return new Response(null, { status: 404 });
      const name = decodeURIComponent(tail.split("/").slice(1).join("/").split("?")[0]!);
      const text = FILES[name];
      return text === undefined
        ? new Response(null, { status: 404 })
        : new Response(init.method === "HEAD" ? null : text, {
            status: 200,
            headers: { "content-length": String(Buffer.byteLength(text)) },
          });
    }),
  );

/** No run record was written inside the folders the models land in. */
const noStrayRecords = () => {
  for (const place of [
    path.join(root, "models"),
    path.join(root, "cache", "stt"),
    path.join(root, "cache"),
  ])
    expect(fs.existsSync(runBytes.fileOf(place)), place).toBe(false);
};

describe("C1: a model downloaded under the models folder or the speech cache counts in the FRIDAY root's record", () => {
  for (const where of [["models"], ["cache", "stt"]]) {
    it(`FRIDAY's own downloader, job folder ${where.join("/")}`, async () => {
      fakeNetwork();
      const dir = path.join(root, ...where);
      const result = await download.downloadModel(
        { modelId: "friday-run-root", dir, persist: false, sources: [hf] },
        undefined,
        undefined,
        {
          localBundles: [],
          pinForRepo,
          env: {},
          hub: { engineMode: () => "own", isBroken: () => false },
        },
      );
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const record = runBytes.read({ root, runId });
      expect(record.total).toBe(FILE_BYTES);
      expect(record.engines["model-download"]).toBe(FILE_BYTES);
      // the set is one speed sample of the line, in the record the line reader opens
      expect(record.samples.map((s) => s.id)).toContain("friday-run-root");
      noStrayRecords();
    });
  }

  it("the official client is handed the FRIDAY root for its counter and its Python, not the models folder", async () => {
    fakeNetwork();
    const seen: { counterRoot?: string | undefined; pythonRoot?: string | undefined } = {};
    const python = `fake-python-${runId}`;
    const hub = {
      engineMode: () => "auto",
      isBroken: () => false,
      markBroken: () => undefined,
      available: async () => true,
      findPython: (o: { root?: string }) => {
        seen.pythonRoot = o.root;
        return python;
      },
      download: async (o: { dest: string; root: string; files: { name: string }[] }) => {
        seen.counterRoot = o.root;
        // what the real client does: write the files and count them through run-bytes forRun with the root it was given
        const count = runBytes.forRun("hf-hub", 0, o.root, process.env as Record<string, string>);
        let done = 0;
        for (const file of o.files) {
          const text = FILES[file.name]!;
          fs.mkdirSync(path.dirname(path.join(o.dest, file.name)), { recursive: true });
          fs.writeFileSync(path.join(o.dest, file.name), text);
          done += Buffer.byteLength(text);
          count.update(done);
        }
        count.finish({ id: "set", seconds: 1 });
        return { ok: true, bytes: done };
      },
    };
    const result = await download.downloadModel(
      { modelId: "friday-run-hub", dir: path.join(root, "models"), persist: false, sources: [hf] },
      undefined,
      undefined,
      { localBundles: [], pinForRepo, env: {}, hub },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(path.resolve(seen.counterRoot || "")).toBe(path.resolve(root));
    expect(path.resolve(seen.pythonRoot || "")).toBe(path.resolve(root));
    expect(runBytes.read({ root, runId }).engines["hf-hub"]).toBe(FILE_BYTES);
    noStrayRecords();
  });

  it("outside a setup run (no run id) nothing is counted anywhere", async () => {
    vi.stubEnv("FRIDAY_RUN_ID", "");
    fakeNetwork();
    const result = await download.downloadModel(
      { modelId: "friday-run-none", dir: path.join(root, "models"), persist: false, sources: [hf] },
      undefined,
      undefined,
      {
        localBundles: [],
        pinForRepo,
        env: {},
        hub: { engineMode: () => "own", isBroken: () => false },
      },
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(fs.existsSync(runBytes.fileOf(root))).toBe(false);
    noStrayRecords();
  });
});

describe("D1: an Ollama pull is one speed sample of the line", () => {
  type Counter = ((row: Record<string, unknown>) => void) & {
    finish: (o?: Record<string, unknown>) => number;
  };
  const make = () => {
    const added: number[] = [];
    const samples: Record<string, unknown>[] = [];
    let clock = 0;
    const count = prefetch.pullByteCounter({
      add: (n: number) => added.push(n),
      sample: (fields: Record<string, unknown>) => samples.push(fields),
      now: () => clock,
    }) as Counter;
    return { count, added, samples, tick: (ms: number) => (clock += ms) };
  };
  const MB = 1_000_000;

  it("the growth of every layer over the pull's own time, recorded once when it finishes", () => {
    const { count, samples, tick } = make();
    // two layers side by side; the first row of each is where it started (a resumed part is not counted)
    count({ digest: "a", completed: 0 });
    count({ digest: "b", completed: 50 * MB });
    tick(10_000);
    count({ digest: "a", completed: 100 * MB });
    count({ digest: "b", completed: 150 * MB });
    tick(10_000);
    count({ digest: "a", completed: 200 * MB });
    tick(30_000); // hashing after the last byte: not network time
    count({ digest: "a", completed: 200 * MB });
    expect(count.finish({ id: "qwen3.5:9b" })).toBe(300 * MB);
    expect(samples).toEqual([{ id: "qwen3.5:9b", bytes: 300 * MB, seconds: 20 }]);
  });

  it("a pull that fetched less than the line reader's smallest sample records none", () => {
    const { count, samples, tick } = make();
    count({ digest: "a", completed: 0 });
    tick(1000);
    count({ digest: "a", completed: 1000 });
    expect(count.finish({ id: "tiny" })).toBe(0);
    expect(samples).toEqual([]);
  });

  it("outside a setup run the counter is idle and its finish records nothing", () => {
    const idle = prefetch.pullByteCounter({ env: {} }) as Counter;
    idle({ digest: "x", completed: 1 });
    expect(idle.finish({ id: "x" })).toBe(0);
  });

  it("ollamaPull records the sample when the daemon says success", () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, "../../scripts/prefetch-models.cjs"),
      "utf8",
    );
    const body = source.slice(source.indexOf("async function ollamaPull("));
    expect(body.slice(0, body.indexOf("\n}\n"))).toMatch(
      /if \(ok\) \{[^}]*countBytes\.finish\(\{ id: tag \}\)/,
    );
  });
});

describe("C1: each voice step names its own plan", () => {
  it("the voice stage carries its bytes per step, the packs by the one pack rule and the rest as models", () => {
    const registry = weights.modelRegistry() as { catalogId: string; kind: string }[];
    const pack = registry.find((row) => setupPlan.isVoicePack(row))!;
    const model = registry.find((row) => !setupPlan.isVoicePack(row))!;
    const voice = {
      install: [pack.catalogId, model.catalogId],
      chosen: [
        { pick: pack.catalogId, sizeBytes: 200 * 1e6 },
        { pick: model.catalogId, sizeBytes: 5000 * 1e6 },
        { pick: "held-on-disk", sizeBytes: 7 * 1e6 },
      ],
    };
    expect(setupPlan.voicePhaseBytes(voice, 5200 * 1e6)).toEqual({
      "voice-packs": 200 * 1e6,
      "voice-models": 5000 * 1e6,
    });
    // the split never exceeds the stage and always adds up to it
    expect(setupPlan.voicePhaseBytes(voice, 100 * 1e6)).toEqual({
      "voice-packs": 100 * 1e6,
      "voice-models": 0,
    });
    expect(setupPlan.isVoicePack({ kind: "voice", catalogId: "x" })).toBe(true);
    expect(setupPlan.isVoicePack({ kind: "stt", catalogId: "hindi-punct" })).toBe(true);
    expect(setupPlan.isVoicePack({ kind: "tts", catalogId: "supertonic-3" })).toBe(false);
  });

  it("planTotalBytes counts the share of this call's steps; a record without the split counts the stage", () => {
    const withSplit = {
      download: {
        totalBytes: 6_000_000_000,
        byStage: [
          { stage: "chat", bytes: 600_000_000 },
          {
            stage: "voice",
            bytes: 5_400_000_000,
            phases: { "voice-packs": 264_700_000, "voice-models": 5_135_300_000 },
          },
        ],
      },
    };
    const total = (plan: unknown, phases: string[]) =>
      prefetch.planTotalBytes(plan, { phases: new Set(phases) });
    expect(total(withSplit, ["voice-packs"])).toBe(264_700_000);
    expect(total(withSplit, ["voice-models"])).toBe(5_135_300_000);
    expect(total(withSplit, ["voice-packs", "voice-models"])).toBe(5_400_000_000);
    expect(total(withSplit, ["voice-models", "ollama-models"])).toBe(5_735_300_000);
    const old = {
      download: { totalBytes: 5_400_000_000, byStage: [{ stage: "voice", bytes: 5_400_000_000 }] },
    };
    expect(total(old, ["voice-packs"])).toBe(5_400_000_000);
  });

  it("finishRun prints the packs' own plan on the packs step", async () => {
    fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      runBytes.fileOf(root),
      // less than the plan, so the line prints (a count inside 5% of its plan says nothing)
      JSON.stringify({
        runId,
        startedAt: 1,
        updatedAt: 1,
        total: 200_000_000,
        engines: {},
        samples: [],
      }),
    );
    fs.writeFileSync(
      path.join(root, "runtime", "setup-plan.json"),
      JSON.stringify({
        schema: 2,
        planData: { required: [] },
        download: {
          totalBytes: 5_400_000_000,
          byStage: [
            {
              stage: "voice",
              bytes: 5_400_000_000,
              phases: { "voice-packs": 264_700_000, "voice-models": 5_135_300_000 },
            },
          ],
        },
      }),
    );
    const lines: string[] = [];
    await prefetch.finishRun(root, [], {
      env: { FRIDAY_RUN_ID: runId, FRIDAY_SUMMARY_OWNER: "test" },
      log: (line: string) => lines.push(line),
      fetchedAtStart: 0,
      phases: new Set(["voice-packs"]),
    });
    const said = lines.find((line) => line.includes("models: downloaded"));
    const consoleTable = require_("../../scripts/console-table.cjs");
    expect(said).toContain(`(plan ${consoleTable.formatBytes(264_700_000)}`);
    expect(said).not.toContain(consoleTable.formatBytes(5_400_000_000));
  });

  it("the plan record keeps the per-step split of a stage", () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, "../../scripts/prefetch-models.cjs"),
      "utf8",
    );
    expect(source).toMatch(
      /s\.phases && typeof s\.phases === "object"\s*\?\s*\{ phases: \{ \.\.\.s\.phases \} \}/,
    );
  });
});
