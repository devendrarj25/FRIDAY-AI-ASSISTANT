/**
 * The chat speed gate moves the pick: a best model that measures under the floor of its placement after the pull moves
 * one step down (the plan is made again with the measurement, the fallback is pulled, the slower model stays on disk and
 * the measurement is recorded), and the plan estimates the speed before the pull so the common bad choices are never
 * pulled. No network, no GPU, no real Ollama: facts and the speed are injected.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { nvidia } from "./helpers/synthetic-pcs";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const plans = require_(path.join(root, "electron/setup-plan.cjs"));

type Facts = Record<string, any>;
const facts = (ramGb: number, extra: Facts = {}): Facts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb,
  ramFreeGb: ramGb - 3,
  diskFreeGb: 200,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quiet = {
  FRIDAY_PREFETCH: "1",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_CHAT: "0",
  FRIDAY_PREFETCH_LLAMACPP: "0",
  FRIDAY_AUTO_INSTALL: "1",
  FRIDAY_MODEL_FRESHNESS: "0",
  FRIDAY_SETUP_UPDATE: "0",
  CI: "",
  GITHUB_ACTIONS: "",
};

/** One prefetch run on Windows with a fake Ollama that already holds `held` and answers `speeds` (tokens a second by tag). */
async function run(f: Facts, speeds: Record<string, number>, held: string[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-speed-gate-"));
  dirs.push(dir);
  const pulled: string[] = [];
  const lines: string[] = [];
  const measuredTags: string[] = [];
  const rows = await prefetch.prefetch(dir, {
    env: { ...quiet },
    platform: "win32",
    log: (line: string) => lines.push(line),
    facts: f,
    probe: {
      totalRamGb: f["ramGb"],
      freeRamGb: f["ramFreeGb"],
      cpuThreads: 8,
      gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
    },
    totalGb: f["ramGb"],
    board: null,
    latest: async () => null,
    resolveRunner: async () => ({ ok: false }),
    download: async () => ({ ok: true, bytes: 1, source: "test" }),
    ollama: {
      find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
      fetch: async () => ({
        ok: true,
        json: async () => ({ models: held.map((name) => ({ name })) }),
      }),
      pull: async (tag: string) => {
        pulled.push(tag);
        held.push(tag);
        return { ok: true };
      },
      answers: async () => ({ ok: true }),
      speed: async (tag: string) => {
        measuredTags.push(tag);
        return speeds[tag] ?? null;
      },
    },
  });
  return { rows, pulled, lines, text: lines.join("\n"), dir, measuredTags };
}

describe("the plan estimates the speed before the pull", () => {
  it("every pick reaches the floor of its placement: a card or a split 8 tokens a second, RAM 5", () => {
    for (const ram of [16, 24, 32, 48, 64, 128]) {
      const p = plans.chatModelFor(facts(ram));
      expect(p.placement.kind, `${ram} GB`).toBe("cpu");
      expect(p.placement.tokPerS, `${ram} GB`).toBeGreaterThanOrEqual(5);
      expect(p.speedGate, `${ram} GB`).toMatchObject({ minTokPerS: 5 });
    }
  });

  it("a slow processor never gets a model its estimate cannot run (the 9b is a stand-in on a quick processor, E4B writes twice as fast)", () => {
    const quick = plans.chatModelFor(facts(16, { cpuClass: "high" }));
    expect(quick.tag).toBe("gemma4:e4b-it-qat");
    expect(quick.hardOrder).toContain("qwen3.5:9b");
    const slow = plans.chatModelFor(facts(16, { cpuClass: "low" }));
    expect(slow.tag).toBe("gemma4:e4b-it-qat");
    expect(slow.decisions.map((d: { id: string }) => d.id)).toContain("qwen3.5:9b");
    expect(slow.decisions.find((d: { id: string }) => d.id === "qwen3.5:9b").reason).toMatch(
      /under the 5 floor/,
    );
  });
});

describe("a measured speed under the floor moves the pick one step down", () => {
  it("the plan made with the measurement names the next model, and an installed slow model is not kept", () => {
    // a 6 GB card: the 9b is split between the card and RAM
    const f = nvidia(6, 5.4, { ramGb: 16 });
    expect(plans.chatModelFor(f).tag).toBe("qwen3.5:9b");
    const after = plans.chatModelFor(f, { measured: { "qwen3.5:9b": 2.1 } });
    // the next model down reads half as much for a word
    expect(after.tag).toBe("gemma4:e4b-it-qat");
    expect(after.bestModel.tag).toBe("gemma4:e4b-it-qat");
    expect(plans.chatModelFor(f).speedGate.fallbackBest).toBe("gemma4:e4b-it-qat");
    // a measurement at the floor or above leaves the pick
    expect(plans.chatModelFor(f, { measured: { "qwen3.5:9b": 8.5 } }).tag).toBe("qwen3.5:9b");
    // the slow model is installed: it is not kept as "at least as good", the step down is pulled
    const built = plans.buildSetupPlan(f, {
      installedModels: ["qwen3.5:9b"],
      measured: { "qwen3.5:9b": 2.1 },
    });
    expect(built.chat.tag).toBe("gemma4:e4b-it-qat");
    expect(built.chat.action).toBe("pull");
    expect(built.chat.installed).not.toBe("qwen3.5:9b");
    // nothing that reads more for a word than the slow model is tried after it
    const cpu = facts(16, { cpuClass: "high" });
    const next = plans.chatModelFor(cpu, { measured: { "gemma4:e4b-it-qat": 2.1 } });
    expect(next.tag).not.toBe("qwen3.5:9b");
    expect(next.placement.tokPerS).toBeGreaterThan(plans.chatModelFor(cpu).placement.tokPerS);
  });

  it("setup pulls the pair, measures the best, and under the floor pulls the step down, records the speed and keeps the slow model", async () => {
    const r = await run(facts(16), { "gemma4:e4b-it-qat": 2.2, "qwen3.5:4b": 6 });
    expect(r.pulled).toEqual(["gemma4:e2b-it-qat", "gemma4:e4b-it-qat", "qwen3.5:4b"]);
    expect(r.text).toMatch(/gemma4:e4b-it-qat runs at 2\.2 tokens\/s, below the plan floor of 5/);
    expect(r.text).toMatch(
      /moves one step down to qwen3\.5:4b \(gemma4:e4b-it-qat stays on disk, never deleted\)/,
    );
    const file = path.join(r.dir, "runtime", "chat-speed.json");
    expect(existsSync(file)).toBe(true);
    const record = JSON.parse(readFileSync(file, "utf8"));
    expect(record.measured["gemma4:e4b-it-qat"]).toMatchObject({ tokPerS: 2.2, floor: 5 });
    expect(record.measured["qwen3.5:4b"]).toMatchObject({ tokPerS: 6 });
    expect(
      r.rows.some((row: { id: string; ok: boolean }) => row.id === "gemma4:e4b-it-qat" && row.ok),
    ).toBe(true);
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("a model at or above the floor is not moved, and the speed is recorded", async () => {
    const r = await run(facts(16), { "gemma4:e4b-it-qat": 5.6 });
    expect(r.pulled).toEqual(["gemma4:e2b-it-qat", "gemma4:e4b-it-qat"]);
    expect(r.text).toMatch(/gemma4:e4b-it-qat runs at 5\.6 tokens\/s \(plan floor 5\)/);
    expect(r.text).not.toMatch(/one step down/);
  });

  it("no smaller model fits better: it says so and keeps the pick", async () => {
    const r = await run(facts(16), { "gemma4:e4b-it-qat": 1.5, "qwen3.5:4b": 1.0 });
    expect(r.text).toMatch(/below the plan floor of 5/);
    expect(r.text).toMatch(/stays|moves one step down/);
    expect(r.pulled).toContain("gemma4:e4b-it-qat");
  });

  it("the measurement file is read only on the PC it was taken on", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-speed-file-"));
    dirs.push(dir);
    prefetch.recordChatSpeed(dir, { fingerprint: "pc-a" }, "qwen3.5:9b", 2.2, 4);
    expect(prefetch.readChatSpeed(dir, "pc-a")).toEqual({ "qwen3.5:9b": 2.2 });
    expect(prefetch.readChatSpeed(dir, "pc-b")).toEqual({});
    expect(prefetch.readChatSpeed(path.join(dir, "none"), "pc-a")).toEqual({});
  });
});
