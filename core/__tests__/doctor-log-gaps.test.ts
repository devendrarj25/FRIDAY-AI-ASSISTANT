/**
 * The gaps of the owner's `npm run doctor` log (Linux unit tests only; the Windows console is UNVERIFIED): every stage head
 * bar has the same width, the plan nets what setup already installed, a verified helper file is not fetched again, the plan
 * line and the board name one unit and only what is fetched, the speaking voice is told in words, the noted rows say where
 * they are listed, the final table says what a step did, the registry later rows carry their own command, free disk is one
 * decimal GB everywhere, a file that is already here draws no progress frame, and the environment step is not silent.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const ui: any = require_("../../scripts/live-console.cjs");
const doctor: any = require_("../../scripts/doctor.cjs");
const board: any = require_("../../scripts/download-board.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const prefetch: any = require_("../../scripts/prefetch-models.cjs");
const probes: any = require_("../../scripts/doctor-probes.cjs");
const registry: any = require_("../../scripts/env-registry.cjs");
const weights: any = require_("../../electron/voice-weights.cjs");
const plan: any = require_("../../electron/setup-plan.cjs");
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

describe("D1 every stage head bar of Doctor has the same width", () => {
  it("is 24 cells for all ten steps, whatever the length of the title", () => {
    const cells = doctor.STEPS.map(
      (step: { name: string }, at: number) =>
        (plain(ui.colorize(`[FRIDAY] doctor ${at + 1}/10: ${step.name}`)).match(/▬/g) || []).length,
    );
    expect(cells).toHaveLength(10);
    expect(new Set(cells)).toEqual(new Set([24]));
  });

  it("the setup head keeps its bar at 24 cells for a long step name too", () => {
    const ps1 = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    const head = ps1.slice(
      ps1.indexOf("function Write-Stage"),
      ps1.indexOf("function Write-MethodFailure"),
    );
    expect(head).toMatch(/\$words = if \(\$live\)/);
    expect(head).toMatch(
      /\$cells = \[math\]::Min\(24, \(Get-LineWidth\) - \$head\.Length - \$words\.Length/,
    );
    expect(head).not.toMatch(/\$tail\.Length/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- D2

const PIN = {
  kind: "pinned",
  version: "12230",
  tag: "b12230",
  assets: [
    {
      name: "llama-b12230-bin-win-cpu-x64.zip",
      url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
      bytes: 24898046,
      sha256: "a".repeat(64),
    },
  ],
};
const GPU_OK = {
  vendor: "nvidia",
  name: "card",
  vramGb: 12,
  computeCap: 8.6,
  driver: "551.23",
  integrated: false,
};
const facts = () => ({
  vramGb: 12,
  vramFreeGb: 11,
  ramGb: 32,
  ramFreeGb: 24,
  diskFreeGb: 500,
  gpuVendor: "nvidia",
  gpus: [GPU_OK],
  cudaReady: true,
  driverVersion: "551.23",
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: true,
  cuda: { driverCuda: 12, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
});
const deps = (installed: Record<string, unknown> = {}) => ({
  llamaPin: PIN,
  root: "/fake/FRIDAY",
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
  trainingEnvs: {
    envs: [
      {
        name: "friday-train-brain",
        sizeBytes: 9e9,
        torch: "2.9.1+cu128",
        requires: { gpu: "nvidia", minComputeCap: 7.5, minDriver: "527.41" },
      },
      {
        name: "friday-train-voice",
        sizeBytes: 3e9,
        torch: "2.9.1+cpu",
        requires: { minRamGb: 16, minFreeDiskGb: 25 },
      },
    ],
    liteKit: { name: "friday-train-lite", sizeBytes: 150_000_000 },
    kitPolicy: { minVramMb: 6000, minFreeDiskGb: 60, switch: "FRIDAY_SETUP_TRAINING" },
  },
  env: {},
  installed,
});
const GPU_OWNER = {
  ...GPU_OK,
  name: "NVIDIA GeForce RTX 2060",
  vramGb: 6,
  computeCap: 7.5,
  driver: "621.47",
};
const stageOf = (p: any, name: string) => p.download.byStage.find((s: any) => s.stage === name);

describe("D2 the plan nets the tuning kits setup already installed", () => {
  it("counts the kit once while it is missing and no more once the ledger holds it", () => {
    const missing = plan.buildSetupPlan(facts(), deps());
    const held = plan.buildSetupPlan(
      facts(),
      deps({ training: { lite: true, brain: true, voice: true } }),
    );
    expect(stageOf(missing, "training").bytes).toBe(150_000_000 + 12e9);
    expect(stageOf(held, "training").bytes).toBe(0);
    // The kit is still on this PC: its size is what the picks take on disk, and it is not a download.
    const row = held.chosen.find((c: any) => c.role === "training-kit");
    expect(row.sizeBytes).toBe(150_000_000 + 12e9);
    expect(row.fetchBytes).toBe(0);
    expect(held.download.totalBytes).toBe(missing.download.totalBytes - (150_000_000 + 12e9));
    // A kit already installed is never skipped by the disk floor of a PC that has filled up since.
    const tight = { ...facts(), diskFreeGb: 3 };
    const keptTight = plan.buildSetupPlan(tight, deps({ training: { lite: true } }));
    expect(keptTight.training.find((r: any) => r.name === "lite").state).toBe("planned");
  });

  it("the plan table says nothing is downloaded when all of it is already here", () => {
    const held = plan.buildSetupPlan(
      facts(),
      deps({ training: { lite: true, brain: true, voice: true } }),
    );
    const lines = prefetch.getsLines(
      { ...held, download: { totalBytes: 0, byStage: [] }, downloadBytes: 0 },
      { width: 100 },
    );
    const total = lines.find((line: string) => /Plan total/.test(line)) || "";
    expect(total).toMatch(/nothing to download; all \d+\.\d GB is already on this PC/);
    expect(total).not.toMatch(/download 14\.6 GB of 26\.3 GB/);
  });

  it("setup's own plan reads the ledger for every kit of the manifest", () => {
    const src = fs.readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(src).toMatch(/ledgerHas\(`training:friday-train-\$\{name\}`\)/);
  });

  it("setup's real plan counts nothing for the kits the ledger holds, and plans a kit again when its folder is gone", async () => {
    const ledgerApi: any = require_("../../scripts/setup-ledger.cjs");
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-d2-kits-"));
    try {
      const kitDir = (name: string) => path.join(temp, "training", "envs", name);
      for (const name of ["lite", "brain", "voice", "memory"]) {
        const id = `training:friday-train-${name}`;
        fs.mkdirSync(kitDir(name), { recursive: true });
        ledgerApi.setItem(
          id,
          { state: "verified", stage: "training", kind: "training-env" },
          { root: temp, pc: "" },
        );
        ledgerApi.recordInventory(
          id,
          { kind: "training-env", path: kitDir(name), home: "friday-training" },
          { root: temp, pc: "" },
        );
      }
      // The owner's PC of log 3: i7, 15.8 GB, RTX 2060 6 GB, driver 621.47.
      const owner = {
        ...facts(),
        vramGb: 6,
        vramFreeGb: 5.5,
        ramGb: 15.8,
        ramFreeGb: 9,
        diskFreeGb: 300,
        gpus: [{ ...GPU_OWNER }],
        driverVersion: "621.47",
      };
      const run = () =>
        prefetch.thisPcPlan(temp, {
          env: { FRIDAY_PREFETCH_TOOLKIT: "0" },
          facts: owner,
          installedModels: [],
          toolkitBytes: 0,
          ollamaUpdateBytes: 0,
          runtimes: {},
        });
      const held = await run();
      const kitRows = held.plan.training.filter((r: any) => r.group === "training");
      expect(kitRows.length).toBeGreaterThan(0);
      expect(stageOf(held.plan, "training")?.bytes ?? 0).toBe(0);
      // A kit whose folder was deleted since is planned again (the inventory says missing).
      fs.rmSync(kitDir("brain"), { recursive: true, force: true });
      const gone = await run();
      expect(stageOf(gone.plan, "training")?.bytes ?? 0).toBeGreaterThan(0);
      // A root with no ledger at all plans the whole kit: 12.15 GB on this PC (the number the owner's closing line showed).
      const bare = fs.mkdtempSync(path.join(os.tmpdir(), "friday-d2-bare-"));
      try {
        const none = await prefetch.thisPcPlan(bare, {
          env: { FRIDAY_PREFETCH_TOOLKIT: "0" },
          facts: owner,
          installedModels: [],
          toolkitBytes: 0,
          ollamaUpdateBytes: 0,
          runtimes: {},
        });
        const bytes = stageOf(none.plan, "training")?.bytes ?? 0;
        expect(bytes / 1e9).toBeCloseTo(12.15, 1);
      } finally {
        fs.rmSync(bare, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("the plan total does not count the GPU libraries already in the venv (log of 2026-12-14)", () => {
  it("cuda-libs and the ONNX Runtime bundle are present, fetch nothing, and the total says so", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gpulibs-plan-"));
    try {
      const owner = {
        ...facts(),
        vramGb: 6,
        vramFreeGb: 5.5,
        ramGb: 15.8,
        ramFreeGb: 9,
        diskFreeGb: 300,
        gpus: [{ ...GPU_OWNER }],
        driverVersion: "621.47",
        cuda: { driverCuda: 13, cublas12: null, cudnn9: null, runtimeFilesFound: null },
      };
      const run = (gpuLibs: Record<string, boolean>) =>
        prefetch.thisPcPlan(temp, {
          env: { FRIDAY_PREFETCH_TOOLKIT: "0" },
          facts: owner,
          installedModels: [],
          toolkitBytes: 0,
          ollamaUpdateBytes: 0,
          runtimes: {},
          gpuLibs,
        });
      const missing = await run({});
      const held = await run({ "cuda-libs": true, "cuda13-libs": true, "cuda12-ort-libs": true });
      const bytesOf = (made: any, stage: string) => stageOf(made.plan, stage)?.bytes ?? 0;
      // Without the files the libraries are a download (the old, honest answer); with them they are not.
      expect(bytesOf(missing, "cuda-libs") + bytesOf(missing, "onnxruntime")).toBeGreaterThan(0);
      expect(bytesOf(held, "cuda-libs")).toBe(0);
      expect(bytesOf(held, "onnxruntime")).toBe(0);
      expect(held.plan.packages.cudaLibs.action).toBe("present");
      expect(held.plan.packages.ortLibs.action).toBe("present");
      // The rows of the "What this PC gets" table keep their size but fetch nothing.
      const row = prefetch
        .chosenOf(held.plan)
        .find((one: any) => one.role === "GPU libraries" && /CUDA 12/.test(one.pick));
      expect(row).toMatchObject({ fetchBytes: 0 });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});

// ------------------------------------------------------------------------------------------------------- D3 and D4

describe("D3 a verified helper file is not fetched again", () => {
  it("silero-vad on disk at the size of the resolved record is already there", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "friday-d3-"));
    try {
      const size = 2_200_000;
      const dir = path.join(home, "models", "silero-vad");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "silero_vad.onnx"), Buffer.alloc(size));
      fs.mkdirSync(path.join(home, "cache"), { recursive: true });
      fs.writeFileSync(
        path.join(home, "cache", "resolved.json"),
        JSON.stringify({
          schema: 1,
          entries: { "voice:silero-vad": { result: { ok: true, size, sha256: "b".repeat(64) } } },
        }),
      );
      const job = prefetch
        .prefetchPlan(home, { FRIDAY_PREFETCH: "1" }, "win32", {})
        .find((row: { id: string }) => row.id === "silero-vad");
      // The job still carries the planning hint (2 327 524 bytes), which is never integrity.
      expect(job.job.sources[0].bytes).toBe(2_327_524);
      expect(prefetch.alreadyThere(job)).toBe(true);
      // A file of another length than the resolved record is a cut-off copy: fetched again.
      fs.writeFileSync(path.join(dir, "silero_vad.onnx"), Buffer.alloc(size - 5));
      expect(prefetch.alreadyThere(job)).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("D4 one unit and only what is fetched", () => {
  it("the plan estimates of the voice files are the decimal sizes of the manifest", () => {
    for (const id of ["silero-vad", "smart-turn", "hindi-punct", "hindi-ear", "supertonic-3"]) {
      const exact = weights.manifestOf(id).diskBytes;
      expect(prefetch.APPROX_BYTES[id], id).toBe(exact);
      expect(table.formatBytes(prefetch.APPROX_BYTES[id])).toBe(table.formatBytes(exact));
    }
    expect(table.formatBytes(prefetch.APPROX_BYTES["smart-turn"])).toBe("8.7 MB");
    expect(table.formatBytes(prefetch.APPROX_BYTES["hindi-punct"])).toBe("234.2 MB");
  });

  const logBoard = () => {
    const lines: string[] = [];
    const t = 1_000_000;
    const b = new board.DownloadBoard({
      stream: { isTTY: false, columns: 100, write: (s: string) => lines.push(s) },
      tty: false,
      now: () => t,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_COLUMNS: "100" },
    });
    return { b, lines };
  };

  it("the plan line names only the files that really need a fetch and says how many were only checked", () => {
    const { b, lines } = logBoard();
    b.start([
      { id: "smart-turn", approxBytes: 8_679_182, present: true },
      { id: "silero-vad", approxBytes: 2_327_524, present: true },
      { id: "hindi-punct", approxBytes: 234_173_340 },
    ]);
    expect(plain(lines[0] ?? "")).toContain(
      "download plan (1): hindi-punct 234.2 MB; 2 more already on disk",
    );
    expect(lines[0]).not.toMatch(/smart-turn|silero/);
    b.stop?.();
    // On disk but still asked about a newer version (hindi-punct on the owner's PC): checked, never planned as a download.
    const checked = logBoard();
    checked.b.start([
      { id: "hindi-punct", approxBytes: 234_173_340, onDisk: true },
      { id: "denoise-dpdfnet", approxBytes: 10_000_000, onDisk: true },
      { id: "lekhani-hi", approxBytes: 899_789 },
    ]);
    expect(plain(checked.lines[0] ?? "")).toContain(
      "download plan (1): lekhani-hi 899.8 KB; 2 more already on disk",
    );
    expect(checked.lines[0]).not.toMatch(/hindi-punct|denoise/);
    const all = logBoard();
    all.b.start([{ id: "a", approxBytes: 9e6, present: true }]);
    expect(plain(all.lines[0] ?? "")).toContain(
      "download plan (0): nothing to download, 1 file already on disk",
    );
  });

  it("a row the plan left out is not named, not counted as a download and still finishes so the counter reaches the end", () => {
    const { b, lines } = logBoard();
    b.start([
      { id: "stt-small", approxBytes: 400_000_000, present: false, onDisk: false, skipped: true },
      { id: "stt-medium", approxBytes: 1_500_000_000, skipped: true },
      { id: "hindi-ear", approxBytes: 137_677_313 },
    ]);
    const line = plain(lines[0] ?? "");
    // a left-out size is not "on disk": it is counted apart, in its own words
    expect(line).toContain("download plan (1): hindi-ear 137.7 MB; 2 left out by the plan");
    expect(line).not.toMatch(/already on disk/);
    expect(line).not.toMatch(/stt-small|stt-medium/);
    // only the real download is expected and counted: the left-out rows are not drawn, so they add nothing to the
    // count (the ALL line counts what it draws) and nothing to the bytes
    expect(b.total()).toMatchObject({ count: 1, bytesTotal: 137_677_313, done: 0 });
    b.finish("stt-small", { ok: true, skipped: true, note: "left out by the plan" });
    b.finish("stt-medium", { ok: true, skipped: true, note: "left out by the plan" });
    b.finish("hindi-ear", { ok: true, bytes: 137_677_313 });
    const end = b.total();
    expect(end).toMatchObject({ count: 1, bytesTotal: 137_677_313 });
    expect(end.done).toBe(end.count);
    b.stop?.();
  });

  it("rows really on disk and rows left out by the plan are two counts; with nothing left out the old words stay", () => {
    const mixed = logBoard();
    mixed.b.start([
      { id: "smart-turn", approxBytes: 8_679_182, present: true },
      { id: "moonshine-en", approxBytes: 81_900_000, onDisk: true },
      { id: "stt-base", approxBytes: 150_000_000, skipped: true },
      { id: "stt-medium", approxBytes: 1_500_000_000, skipped: true },
      { id: "stt-large-v3", approxBytes: 3_300_000_000, skipped: true },
      { id: "hindi-ear", approxBytes: 137_677_313 },
    ]);
    const line = plain(mixed.lines[0] ?? "").replace(/\s+/g, " ");
    expect(line).toContain(
      "download plan (1): hindi-ear 137.7 MB; 2 more already on disk; 3 left out by the plan",
    );
    expect(line).not.toMatch(/stt-base|stt-medium|stt-large|smart-turn|moonshine/);
    mixed.b.stop?.();
    const none = logBoard();
    none.b.start([
      { id: "a", approxBytes: 9e6, present: true },
      { id: "b", approxBytes: 9e8, skipped: true },
    ]);
    expect(plain(none.lines[0] ?? "").replace(/\s+/g, " ")).toContain(
      "download plan (0): nothing to download, 1 file already on disk; 1 left out by the plan",
    );
    none.b.stop?.();
    const only = logBoard();
    only.b.start([{ id: "b", approxBytes: 9e8, skipped: true }]);
    expect(plain(only.lines[0] ?? "").replace(/\s+/g, " ")).toContain(
      "download plan (0): nothing to download, 1 left out by the plan",
    );
    only.b.stop?.();
  });
});

// ---------------------------------------------------------------------------------------------------------------- D5

describe("D5 the speaking voice is told in words, not as a tier code", () => {
  const tiers = ["G6", "T32", "T16", "T8"];
  it.each(tiers)("tier %s", (tier) => {
    const line = weights.speakingVoiceLine({
      tier,
      tts: {
        chain: [
          { id: "supertonic-3", role: "first" },
          { id: "windows-sapi", role: "last resort" },
        ],
      },
    });
    expect(line).toMatch(
      /^speaking voice: supertonic-3 \(FRIDAY Voice\); windows-sapi \(the Windows voice\) takes over only if it cannot speak\./,
    );
    expect(line).toMatch(/This PC has .+, which sets the listening models, not the voice$/);
    expect(line).not.toMatch(/\bG6\b|\bT8\b|\bT16\b|\bT32\b|->/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- D6

describe("D6 the noted rows say where they are listed", () => {
  it("the compact voice-stack summary names the command that lists each noted row", () => {
    const stack: any = require_("../../scripts/voice-stack.cjs");
    const lines: string[] = stack.stackLines(
      [
        { layer: "disk", name: "a", state: "PASS", detail: "ok" },
        { layer: "disk", name: "b", state: "INFO", detail: "a fact" },
        { layer: "disk", name: "c", state: "INFO", detail: "a fact" },
      ],
      { summary: true, width: 100 },
    );
    expect(lines).toContain("3 rows: 1 kept, 0 failed, 0 notice, 2 noted");
    expect(lines.join(" ")).toMatch(
      /the 2 noted rows are facts about this PC, not faults: FRIDAY_VERBOSE=1 npm run doctor, or node scripts\/voice-stack\.cjs, lists each one/,
    );
    // A run with nothing noted adds no line.
    expect(
      stack.stackLines([{ layer: "disk", name: "a", state: "PASS", detail: "ok" }], {
        summary: true,
      }),
    ).toEqual(["1 rows: 1 kept, 0 failed, 0 notice"]);
  });
});

// ------------------------------------------------------------------------------------------------- D7 and step 2

type Tally = Record<string, { at: string; counts: { installed: number; bytes: number } }>;
const none = { fresh: () => null, record: () => true, clear: () => true };

async function runStep(
  step: Record<string, unknown>,
  tallies: [Tally, Tally],
  probeRows: unknown[] = [],
) {
  const lines: string[] = [];
  let reads = 0;
  const stamps = {
    ...none,
    runStartedAt: () => 0,
    readTally: () => tallies[Math.min(1, reads++ > 0 ? 1 : 0)],
  };
  const result = await doctor.runDoctor(
    [step],
    (line: string) => lines.push(line),
    {},
    {
      readNotices: () => [],
      recordNotice: () => {},
      clearNotice: () => {},
      probe: async () => probeRows,
      stamps,
    },
  );
  return { result, lines };
}

describe("D7 the final table says what a step really did", () => {
  const now = new Date().toISOString();
  const step = {
    name: "speech, voice and chat models",
    run: () => ({ status: 0 }),
    tallies: ["voice-packs"],
    tallyNoun: "model",
    tier: "notice",
  };

  it("a step that fetched a file is DONE with the count and the size, never KEPT 'nothing to repair'", async () => {
    const { result, lines } = await runStep(step, [
      {},
      { "voice-packs": { at: now, counts: { installed: 1, bytes: 2_200_000 } } },
    ]);
    expect(result.rows[0].state).toBe("DONE");
    expect(result.rows[0].what).toBe("1 model fetched, 2.2 MB");
    expect(lines.join("\n")).toMatch(
      /DONE\s+speech, voice and chat models\s+1 model fetched, 2\.2 MB/,
    );
    expect(lines.join("\n")).not.toMatch(/KEPT\s+speech, voice and chat models/);
  });

  it("the EXE packs step counts what it fetched as files with their size, never all of it as packs", async () => {
    const packs = doctor.STEPS.find(
      (s: { name: string }) => s.name === "packs that ship inside the EXE",
    );
    expect(packs).toMatchObject({ tallies: ["exe-packs"], tallyNoun: "file" });
    // All 5 packs kept, 3 wheels fetched (0.9 MB): stage-toolchain.cjs records installed 3 with those bytes.
    const { result, lines } = await runStep(
      { ...step, name: packs.name, tallies: packs.tallies, tallyNoun: packs.tallyNoun },
      [{}, { "exe-packs": { at: now, counts: { installed: 3, bytes: 900_000 } } }],
    );
    expect(result.rows[0].state).toBe("DONE");
    expect(result.rows[0].what).toBe("3 files fetched, 900.0 KB");
    expect(lines.join("\n")).not.toMatch(/3 packs fetched/);
  });

  it("a step whose tally did not move stays KEPT", async () => {
    const same = {
      "voice-packs": { at: "2000-01-01T00:00:00.000Z", counts: { installed: 3, bytes: 9 } },
    };
    const { result } = await runStep(step, [same, same]);
    expect(result.rows[0].state).toBe("KEPT");
    expect(result.rows[0].what).toBe("checked, nothing to repair");
  });

  it("a tally the same run already counted is taken off the new total", () => {
    const before = { m: { at: "2026-12-11T10:00:00.000Z", counts: { installed: 2, bytes: 100 } } };
    const after = { m: { at: "2026-12-11T10:05:00.000Z", counts: { installed: 3, bytes: 150 } } };
    const run = Date.parse("2026-12-11T09:00:00.000Z");
    expect(doctor.tallyDelta(["m"], before, after, run)).toEqual({ installed: 1, bytes: 50 });
    // A tally of an earlier run is replaced, not added to.
    expect(doctor.tallyDelta(["m"], before, after, Date.parse("2026-12-11T11:00:00.000Z"))).toEqual(
      {
        installed: 3,
        bytes: 150,
      },
    );
  });

  it("the registry step is checking until it repairs something, and says repaired when it did", async () => {
    const steps = doctor.STEPS.filter((s: { name: string }) => s.name === "environment registry");
    expect(steps).toHaveLength(1);
    const src = fs.readFileSync(path.join(root, "scripts/doctor.cjs"), "utf8");
    expect(src).toContain('"checking the environment registry"');
    expect(src).not.toContain("repairing the environment registry");
    const { result } = await runStep(
      { ...steps[0], run: () => ({ status: 0 }), phases: undefined, rest: undefined },
      [{}, { registry: { at: now, counts: { installed: 2, bytes: 0 } } }],
    );
    expect(result.rows[0].state).toBe("DONE");
    expect(result.rows[0].what).toBe("2 components repaired");
  });
});

describe("the environment check prints one summary line when all is fine", () => {
  it("environment check: N ready, nothing to repair", async () => {
    const { lines } = await runStep(
      {
        name: "environment check and repair",
        run: undefined,
        needsProbe: true,
        phases: ["owner", "toolchain"],
        tier: "blocker",
      },
      [{}, {}],
      [
        { id: "a", phase: "owner", ok: true },
        { id: "b", phase: "toolchain", ok: true },
        { id: "c", phase: "toolchain", ok: true },
      ],
    );
    expect(lines).toContain(
      "environment check (owner, toolchain): 3 of 3 ready, nothing to repair",
    );
  });

  it("names its slice and the whole-PC count setup prints, so the two numbers never look like a loss", async () => {
    const { lines } = await runStep(
      {
        name: "environment check and repair",
        run: undefined,
        needsProbe: true,
        phases: ["owner", "toolchain"],
        tier: "blocker",
      },
      [{}, {}],
      [
        { id: "a", phase: "owner", ok: true },
        { id: "b", phase: "toolchain", ok: true },
        // checked by later steps (models, voice): counted by setup's step 11, not by this step's slice
        { id: "m1", phase: "ollama-models", ok: true },
        { id: "v1", phase: "voice-models", ok: true },
        { id: "v2", phase: "voice-models", ok: true, info: true },
      ],
    );
    // the console wraps a long line; the words are read across the wrap
    const text = lines.join(" ").replace(/\s+/g, " ");
    expect(text).toContain(
      "environment check (owner, toolchain): 2 of 2 ready, nothing to repair; 4 ready on the whole PC, as setup counts (models, voice and packs come in later steps)",
    );
  });

  it("counts ready by setup's rule: informational, skipped and intentional rows are not ready", async () => {
    const { lines } = await runStep(
      {
        name: "environment check and repair",
        run: undefined,
        needsProbe: true,
        phases: ["owner", "toolchain"],
        tier: "blocker",
      },
      [{}, {}],
      [
        { id: "a", phase: "owner", ok: true },
        { id: "b", phase: "toolchain", ok: true },
        { id: "i", phase: "toolchain", ok: true, info: true },
        { id: "s", phase: "toolchain", ok: true, skipped: true },
        { id: "p", phase: "toolchain", ok: false, intentional: true },
      ],
    );
    const text = lines.join("\n");
    expect(text).toContain("environment check (owner, toolchain): 2 of 2 ready, nothing to repair");
    expect(text).not.toMatch(/environment check[^:]*: [345] (of \d+ )?ready/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- D8

describe("D8 each later item names its own command", () => {
  const components = [
    { label: "Node.js", health: "ready" },
    {
      label: "FRIDAY interface bundle",
      health: "missing",
      optional: true,
      detail: "run npm run build:desktop or npm run build:win",
    },
    {
      label: "Installed FRIDAY (Windows)",
      health: "missing",
      optional: true,
      detail: "run npm run build:win, then install the FRIDAY-Setup.exe it makes",
    },
    { label: "Tesseract OCR", health: "missing", optional: true, detail: "not installed" },
  ];
  it("the build items say the build, only an item with no command says the Install Manager, and the count points at the rows", () => {
    const lines: string[] = registry.registryLines({ components }, { compact: true });
    expect(lines[0]).toContain("run npm run build:desktop");
    expect(lines[1]).toContain("run npm run build:win");
    expect(`${lines[0]}${lines[1]}`).not.toMatch(/Install Manager/);
    expect(lines[2]).toMatch(
      /Tesseract OCR — not installed; install it in FRIDAY > Install Manager$/,
    );
    expect(lines.at(-1)).toBe(
      "[FRIDAY] 1 components ready, 3 for later (the command for each is on its row above)",
    );
    expect(lines.join("\n")).not.toMatch(/installed on request/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- D9

describe("D9 free disk is one decimal GB (1e9 bytes) everywhere", () => {
  const BYTES = 237_476_007_936;
  it("Doctor's disk row says 237.5 GB for the disk the voice check measured", () => {
    expect(probes.diskRow(BYTES, "D:\\FRIDAY").found).toMatch(/^237\.5 GB free on the drive of/);
    expect(table.formatBytes(BYTES)).toBe("237.5 GB");
  });

  it("the PC facts and the printed PC rows read the disk in the same unit", () => {
    const hw: any = require_("../../electron/hardware.cjs");
    const drives = hw.parseLogicalDisks(
      JSON.stringify([{ DeviceID: "C:", Size: 500e9, FreeSpace: BYTES, VolumeName: "" }]),
    );
    expect(drives[0].freeGb).toBe(237.5);
    const text = prefetch.thisPcRows({ pc: { diskFreeGb: 237.5, online: true } });
    expect(text.find((row: { label: string }) => row.label === "Disk").text).toBe(
      "237.5 GB free on the FRIDAY drive",
    );
  });

  it("setup-windows.ps1 reads the free space in 1e9 bytes, stays 7-bit ASCII with CRLF line ends", () => {
    const bytes = fs.readFileSync(path.join(root, "scripts/setup-windows.ps1"));
    const text = bytes.toString("latin1");
    expect(text).toMatch(/AvailableFreeSpace \/ 1e9, 1\)/);
    expect(text).not.toMatch(/AvailableFreeSpace \/ 1GB/);
    expect([...bytes].every((b) => b < 128)).toBe(true);
    expect(
      text.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
    ).toBe(true);
  });

  it("the build, the toolkit and the training kit print the same unit", () => {
    const pipeline = fs.readFileSync(path.join(root, "scripts/build-pipeline.cjs"), "utf8");
    expect(pipeline).toContain("const freeGb = free / 1e9;");
    const toolkit: any = require_("../../scripts/prefetch-toolkit.cjs");
    const result = toolkit.diskPlan([{ id: "a", action: "install", bytes: 400e6 }], 1.2e9);
    expect(result.reason).toBe("not enough disk space: needs 0.5 GB, 1.2 GB free");
  });
});

// --------------------------------------------------------------------------------------------------------------- D10

describe("D10 a kept item prints no progress frame first", () => {
  const make = () => {
    const lines: string[] = [];
    const t = 1_000_000;
    const b = new board.DownloadBoard({
      stream: { isTTY: false, columns: 100, write: (s: string) => lines.push(s) },
      tty: false,
      now: () => t,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_COLUMNS: "100" },
    });
    return { b, lines };
  };
  it("the downloader's 'already on disk' event at 100% draws no 99% row", () => {
    const { b, lines } = make();
    b.start([{ id: "denoise-dpdfnet", approxBytes: 12e6, present: true }]);
    b.update("denoise-dpdfnet", { status: "already on disk", progress: 100 });
    b.finish("denoise-dpdfnet", {
      ok: true,
      present: true,
      bytes: 12e6,
      note: "verified on disk, not downloaded again",
    });
    const text = plain(lines.join("\n"));
    expect(text).not.toMatch(/\b9\d%/);
    expect(text).toMatch(/denoise-dpdfnet.*KEPT/);
  });

  it("a check that reports itself complete at once (verifying, no bytes moved) draws no frame either", () => {
    const { b, lines } = make();
    b.start([{ id: "hindi-punct", approxBytes: 234e6, present: true }]);
    b.update("hindi-punct", {
      done: 234_173_340,
      total: 234_173_340,
      speedBps: 0,
      phase: "verifying",
    });
    b.finish("hindi-punct", { ok: true, present: true, bytes: 234_173_340 });
    const rowLines = plain(lines.join("\n"))
      .split("\n")
      .filter((line) => /^hindi-punct/.test(line));
    expect(rowLines).toHaveLength(1);
    expect(rowLines[0]).toMatch(/KEPT/);
    expect(rowLines[0]).not.toMatch(/\d%/);
    // A real download still reports its progress.
    const real = make();
    real.b.start([{ id: "x", approxBytes: 100e6 }]);
    real.b.update("x", { done: 50e6, total: 100e6, speedBps: 20e6, phase: "downloading" });
    expect(plain(real.lines.join("\n"))).toMatch(/50%/);
  });
});
