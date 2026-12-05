/**
 * The end state of `npm run setup` on the owner's PC (Windows 11, 15.8 GB RAM, RTX 2060 with 6 GB and compute capability
 * 7.5, driver 610.88, no Vulkan, AVX2, 256 GB free), pinned with the real modules and injected facts, exec and clock: the
 * llama.cpp build the plan names and the chain installs (G1), the venv judged by the requirement ranges (G2), the
 * weights that the plan left out (G3, G8), the closing table and its counts (G4), the one download total (G5), the one
 * repair table (G6), the runners row (G7), the engine link (G9), the Node upgrade note (G10), the speech budget (G11), the
 * local-first voice (G12), and the order of the closing lines. No network, no hardware, no real disk beyond temp folders,
 * no dependence on today's date.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { budgetFor as tsBudgetFor } from "../../src/lib/friday/voice-engine/hardware-profile";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const load = (rel: string) => require_(path.join(root, rel));
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");

const plan = load("electron/setup-plan.cjs");
const llama = load("electron/llama-runtime.cjs");
const weights = load("electron/voice-weights.cjs");
const assemble = load("scripts/assemble-weights.cjs");
const probes = load("scripts/doctor-probes.cjs");
const notices = load("scripts/setup-notices.cjs");
const stamp = load("scripts/verified-stamp.cjs");
const table = load("scripts/console-table.cjs");
const runners = load("scripts/runners-status.cjs");
const stack = load("scripts/voice-stack.cjs");
const prefetch = load("scripts/prefetch-models.cjs");
const doctorMod = load("scripts/doctor.cjs");
const coreManifest = JSON.parse(read("config/friday-core.json"));

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-final-"));
  dirs.push(dir);
  return dir;
};
// The pins keep the choice and a size hint; the commit, digest and exact size of every file are the resolver's record.
let seeded: ReturnType<typeof seedResolved>;
beforeAll(() => {
  seeded = seedResolved();
});
afterAll(() => seeded.restore());
beforeEach(() => notices.resetListed());
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------------------------------------ the owner PC */

type Facts = Record<string, any>;
const owner = (): Facts => ({
  vramGb: 6,
  vramFreeGb: 5.2,
  ramGb: 15.8,
  ramFreeGb: 5.8,
  diskFreeGb: 256,
  gpuVendor: "nvidia",
  gpuName: "RTX 2060",
  arch: "x64",
  gpus: [
    {
      vendor: "nvidia",
      name: "RTX 2060",
      vramGb: 6,
      vramCapped: false,
      driver: "610.88",
      integrated: false,
      computeCap: 7.5,
    },
  ],
  cudaReady: true,
  driverVersion: "610.88",
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 12, physicalCores: 6 },
  vulkan: false,
  cuda: { driverCuda: "13.5", cublas12: false, cudnn9: false, runtimeFilesFound: false },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
});

/** The real b12619 Windows asset names (the release this repo pins). */
const TAG = "b12619";
const ASSET_NAMES = [
  `llama-${TAG}-bin-win-cpu-x64.zip`,
  `llama-${TAG}-bin-win-cuda-12.4-x64.zip`,
  "cudart-llama-bin-win-cuda-12.4-x64.zip",
  `llama-${TAG}-bin-win-cuda-13.5-x64.zip`,
  "cudart-llama-bin-win-cuda-13.5-x64.zip",
  `llama-${TAG}-bin-win-vulkan-x64.zip`,
];
const BASE = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}`;
const bodyOf = (name: string) => Buffer.from(`zip of ${name}`);
const ASSETS = ASSET_NAMES.map((name) => ({
  name,
  url: `${BASE}/${name}`,
  bytes: bodyOf(name).length,
  sha256: createHash("sha256").update(bodyOf(name)).digest("hex"),
}));
const PIN = { kind: "pinned", version: "12619", tag: TAG, assets: ASSETS };
const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const SERVER_BYTES = 10240; // llama-server.exe of b12619 is a launcher this small; its code lives in the DLLs

const FRIDAY_ROOT = "/fake/FRIDAY";
const planDeps = (extra: Facts = {}): Facts => ({
  llamaPin: PIN,
  root: FRIDAY_ROOT,
  exists: () => false,
  statfs: () => ({ bavail: 256 * 1024 ** 2, bsize: 1024 }),
  ...extra,
});
const PACKS = {
  packs: [
    { id: "a", tier: "bundled", sha256: "a".repeat(64), bytes: 400_000_000 },
    { id: "b", tier: "on-demand", sha256: "b".repeat(64), bytes: 999_999_999 },
  ],
};
const TOOLCHAIN_BYTES = 1_500_000_000;
/** The whole owner-PC plan: the pinned release, FRIDAY Core with the recall embedder, the EXE packs and the toolchain. */
const ownerPlan = (extra: Facts = {}) =>
  plan.buildSetupPlan(
    owner(),
    planDeps({
      core: {},
      exePacks: { manifest: PACKS, wheels: [], stat: () => null },
      extraStages: [{ stage: "toolchain", bytes: TOOLCHAIN_BYTES }],
      ...extra,
    }),
  );
type Stage = { stage: string; bytes: number };
const stageBytes = (p: Facts, name: string): number =>
  (p["download"].byStage as Stage[]).find((s) => s.stage === name)?.bytes ?? -1;
const forward = (p: string) => p.replace(/\\/g, "/");

/* ----------------------------------------------------------------------------------------------------------- G1 */

describe("G1: the owner PC gets the GPU build of llama.cpp, named and installed the same way", () => {
  const firstStep = (f: Facts) => llama.backendChain(f).chain[0];
  const zipsOf = (f: Facts) =>
    llama.planAssets(firstStep(f), ASSETS).zips.map((z: { name: string }) => z.name);
  const withDriver = (driver: string, over: Facts = {}): Facts => {
    const f = owner();
    f["driverVersion"] = driver;
    f["gpus"][0].driver = driver;
    f["cuda"] = { driverCuda: null }; // nvidia-smi printed no CUDA line: the driver number decides
    return { ...f, ...over };
  };

  it("driver 610.88: the plan, the chain and the zips all say cuda-13.5 with cudart-13.5", () => {
    const f = owner();
    const p = ownerPlan();
    expect(p.llama.chain).toEqual(["cuda", "cpu"]);
    expect(p.llama.install).toMatchObject({
      backend: "cuda",
      assetId: "cuda-13.5-x64",
      runtimeAssetId: "cudart-13.5-x64",
    });
    expect(zipsOf(f)).toEqual([
      `llama-${TAG}-bin-win-cuda-13.5-x64.zip`,
      "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]);
    // The manifest keeps a size hint per zip (the exact size is the release's, read at run time): the plan counts hints.
    const assets = coreManifest.runtime.assets as { id: string; sizeHint: number }[];
    const hint = (id: string) => assets.find((a) => a.id === id)!.sizeHint;
    expect(hint("cuda-13.5-x64")).toBeGreaterThan(0);
    expect(hint("cudart-13.5-x64")).toBeGreaterThan(0);
    expect(stageBytes(p, "llama")).toBe(hint("cuda-13.5-x64") + hint("cudart-13.5-x64"));
  });

  it.each([
    ["610.88", "cuda-13.5-x64", "cudart-13.5-x64", /cuda-13\.5/],
    ["560.94", "cuda-12.4-x64", "cudart-12.4-x64", /cuda-12\.4/],
  ])("driver %s: %s with %s (plan and chain agree)", (driver, id, rt, zip) => {
    const f = withDriver(driver);
    const named = plan.nameLlamaChain(llama.backendChain(f).chain, f, { nvidia: f["gpus"][0] })[0];
    expect(named).toMatchObject({ assetId: id, runtimeAssetId: rt });
    const zips = zipsOf(f);
    expect(zips[0]).toMatch(zip);
    expect(zips[1]).toMatch(zip);
  });

  it("driver 520 has no CUDA step: the plan and the chain end on the CPU zip", () => {
    const f = withDriver("520.56", { cudaReady: false });
    const named = plan.nameLlamaChain(llama.backendChain(f).chain, f, { nvidia: f["gpus"][0] });
    expect(named[0]).toMatchObject({ backend: "cpu", assetId: "cpu-x64" });
    expect(zipsOf(f)).toEqual([`llama-${TAG}-bin-win-cpu-x64.zip`]);
  });

  /** installLlamaEngine on the owner PC with injected downloads, unpacking and health check (no network, no zip tool). */
  async function install(health: (bin: string) => Promise<Facts>, over: Facts = {}) {
    const dir = temp();
    const asked: string[] = [];
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts: owner(),
      backend: "cuda",
      fetchModel: async () => ({ ok: true }),
      log: (line: string) => lines.push(line),
      env: {},
      board: false,
      ...over,
      llama: {
        pin: PIN,
        download: async (_url: string, dest: string) => {
          const name = path.basename(dest);
          asked.push(name);
          mkdirSync(path.dirname(dest), { recursive: true });
          writeFileSync(dest, bodyOf(name));
          return { ok: true, path: dest, bytes: bodyOf(name).length };
        },
        extract: async (zip: string, dest: string) => {
          mkdirSync(dest, { recursive: true });
          if (!/cudart/.test(path.basename(zip)))
            writeFileSync(path.join(dest, server), Buffer.alloc(SERVER_BYTES));
          return { ok: true };
        },
        health,
        ...((over["llama"] as Facts) || {}),
      },
    });
    return { out, asked, text: lines.join("\n") };
  }

  it("the install chain downloads exactly the two CUDA 13.5 zips and a 10240-byte llama-server is healthy", async () => {
    const { out, asked, text } = await install(async () => ({ ok: true }));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
    expect(asked).toEqual([
      `llama-${TAG}-bin-win-cuda-13.5-x64.zip`,
      "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]);
    expect(text).toMatch(/ok +llama\.cpp b12619 installed: cuda build/);
    // the CUDA step is the one that was used: no line says it was skipped or not installed
    expect(text).not.toMatch(/the cuda build was not (used|installed)|was not installed/);
    // CUDA was the first and only step: nothing stepped down, and the Vulkan skip below it is not printed at all
    expect(text).not.toMatch(/stepped down/);
    expect(text).not.toMatch(/vulkan/i);
  });

  it("a CUDA step that fails its health check steps down with its OWN reason, never the Vulkan one", async () => {
    const { out, text } = await install(async (bin: string) =>
      /cuda/.test(path.basename(path.dirname(bin)))
        ? { ok: false, reason: "it did not answer" }
        : { ok: true },
    );
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    const cudaLine = text.split(/\r?\n/).find((l) => /the cuda build was not used/.test(l)) ?? "";
    expect(cudaLine).toContain("(it did not answer)");
    expect(cudaLine).toMatch(/stepped down/);
    expect(cudaLine).not.toMatch(/vulkan/i);
    // Vulkan was never tried (no driver): it is "not applicable here", never "stepped down", with its own reason
    const vulkanLine = text.split(/\r?\n/).find((l) => /vulkan build/.test(l)) ?? "";
    expect(vulkanLine).toContain("no Vulkan driver was found");
    expect(vulkanLine).toMatch(/not applicable here/);
    expect(vulkanLine).not.toMatch(/stepped down|was not used/);
    expect(text.match(/stepped down/g)).toHaveLength(1);
  });

  it("keeping the CPU build after a failed CUDA step prints the CUDA step's reason on one NOTE line", async () => {
    const { out, text } = await install(
      async (bin: string) =>
        /cuda/.test(path.basename(path.dirname(bin)))
          ? { ok: false, reason: "it did not answer" }
          : { ok: true },
      { keepCurrent: "cpu" },
    );
    expect(out).toMatchObject({ ok: false, kept: true });
    const note = text.split(/\r?\n/).filter((l) => /was not installed/.test(l));
    expect(note).toHaveLength(1);
    expect(note[0]).toContain("the cuda build was not installed (it did not answer)");
    expect(note[0]).not.toMatch(/vulkan/i);
    // the unit under it: the reason of the named step wins over a skip of another one
    expect(
      prefetch.stepReason(
        [
          { backend: "vulkan", ok: false, stage: "skipped", reason: "no Vulkan driver was found" },
          { backend: "cuda", ok: false, stage: "health", reason: "it did not answer" },
        ],
        "cuda",
      ),
    ).toBe("it did not answer");
  });

  it("health is `llama-server --version`: a 10240-byte exe that prints a version passes, a bad exit or a hang fails", () => {
    const stat = () => ({ size: SERVER_BYTES });
    const calls: string[][] = [];
    const ok = probes.llamaServerProblem("llama-server.exe", {
      stat,
      exec: (_file: string, args: string[]) => {
        calls.push(args);
        return { status: 0, output: "version: 12619 (abc1234)", killed: false, error: "" };
      },
    });
    expect(ok).toBe("");
    expect(calls).toEqual([["--version"]]);

    const crashed = probes.llamaServerProblem("llama-server.exe", {
      stat,
      exec: () => ({ status: 1, output: "", killed: false, error: "" }),
    });
    expect(crashed).toBe("llama-server does not start (exit status 1)");

    let tries = 0;
    const hung = probes.llamaServerProblem("llama-server.exe", {
      stat,
      exec: () => {
        tries += 1;
        return { status: null, output: "", killed: true, error: "ETIMEDOUT" };
      },
    });
    expect(tries).toBe(2); // one retry: the second start finds the GPU libraries loaded
    expect(hung).toMatch(/did not answer within 15 s/);

    expect(probes.llamaServerProblem("llama-server.exe", { stat: () => null })).toBe(
      "llama-server is missing",
    );
    expect(
      probes.llamaServerProblem("llama-server.exe", {
        stat,
        exec: () => ({ status: 0, output: "", killed: false, error: "" }),
      }),
    ).toBe("llama-server printed no version line");
  });
});

/* ----------------------------------------------------------------------------------------------------------- G2 */

describe("G2: the venv is judged by the requirement ranges, never by the wheelhouse lock", () => {
  const lock = JSON.parse(read("config/wheelhouse.lock.json")) as {
    wheels: { name: string; version: string }[];
  };
  const locked = probes.wheelhouseVersions(lock) as Record<string, string>;
  const lines = [
    ...read("kernel/requirements.txt").split(/\r?\n/),
    ...read("kernel/requirements-capabilities.txt").split(/\r?\n/),
  ];
  const parsed = lines
    .map((l) => probes.parseRequirement(l))
    .filter((p: { name: string } | null): p is { name: string } => Boolean(p));
  const bump = (v: string) => v.replace(/(\d+)$/, (n) => String(Number(n) + 1));

  it("a venv installed from PyPI with the newest releases (ctranslate2 4.9.1, the lock says 4.9.0) has no open pin", () => {
    // every package the lock knows, one patch release ahead of the lock: what `npm run setup:python` installs
    const installed: Record<string, string> = Object.fromEntries(
      Object.entries(locked).map(([name, version]) => [name, bump(version)]),
    );
    // ctranslate2 is the case in point: the venv holds a newer patch release than the lock records (read from the lock,
    // never a literal: the lock follows the newest release at the time it is written).
    expect(locked["ctranslate2"]).toMatch(/^\d+\.\d+\.\d+$/);
    installed["ctranslate2"] = bump(locked["ctranslate2"]!);
    expect(installed["ctranslate2"]).not.toBe(locked["ctranslate2"]);
    const known = lines.filter((l) => {
      const p = probes.parseRequirement(l);
      return p && installed[p.name.toLowerCase().replace(/_/g, "-")];
    });
    expect(known.length).toBeGreaterThanOrEqual(3);
    const out = probes.checkRequirements(known, installed, {
      platform: "win32",
      pythonVersion: "3.12.15",
    });
    expect(out.missing).toEqual([]);
    expect(out.satisfied.length).toBeGreaterThanOrEqual(3);
    // not vacuous: a release below the floor of the requirement IS reported
    const old = probes.checkRequirements(["httpx>=0.28.1"], { httpx: "0.20.0" }, {});
    expect(old.missing).toEqual(["httpx"]);
    expect(parsed.length).toBeGreaterThan(10);
  });

  it("check-environment compares config/wheelhouse.lock.json only with staged wheel files, never with the venv", () => {
    const env = read("scripts/check-environment.cjs");
    // the lock is read once, inside the staged-pack branch, and no other code turns it into versions
    const gate = env.indexOf("if (win && probes.wheelhouseStaged(root)) {");
    expect(gate).toBeGreaterThan(0);
    expect(
      env.match(/readFileSync\(\s*path\.join\(root, "config", "wheelhouse\.lock\.json"\)/g),
    ).toHaveLength(1);
    expect(env.indexOf('"wheelhouse.lock.json"')).toBeGreaterThan(gate);
    expect(env.match(/wheelhouseVersions\(/g)).toHaveLength(1);
    expect(env).toMatch(
      /if \(win && probes\.wheelhouseStaged\(root\)\) \{\n\s+try \{\n\s+const lock/,
    );
    // nothing staged in a fresh folder: that comparison never runs
    expect(probes.wheelhouseStaged(temp())).toBe(false);
  });
});

/* ----------------------------------------------------------------------------------------------------------- G3 */

/** An in-memory disk with the few fs calls the weights assembler makes. */
function memfs() {
  const files = new Map<string, { size: number; mtimeMs: number; text?: string }>();
  const k = forward;
  const missing = (p: string) => Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
  return {
    files,
    statSync(p: string, opts?: { throwIfNoEntry?: boolean }) {
      const f = files.get(k(p));
      if (!f) {
        if (opts?.throwIfNoEntry === false) return undefined;
        throw missing(p);
      }
      return { size: f.size, mtimeMs: f.mtimeMs, isFile: () => true, isDirectory: () => false };
    },
    existsSync: (p: string) => files.has(k(p)),
    readFileSync(p: string) {
      const f = files.get(k(p));
      if (!f || f.text === undefined) throw missing(p);
      return f.text;
    },
    mkdirSync() {},
    writeFileSync(p: string, text: string) {
      files.set(k(p), { size: Buffer.byteLength(text), mtimeMs: 1, text });
    },
    renameSync(from: string, to: string) {
      const f = files.get(k(from));
      if (!f) throw missing(from);
      files.delete(k(from));
      files.set(k(to), f);
    },
    rmSync(p: string) {
      files.delete(k(p));
    },
  };
}

describe("G3 and G8: what the plan left out is skipped-by-plan, never a partial notice", () => {
  const voicePins = load("electron/voice-pins.cjs");
  const FRIDAY = "/friday";
  type Disk = ReturnType<typeof memfs>;
  const put = (fs: Disk, file: string, size: number) =>
    void fs.files.set(file, { size, mtimeMs: 1 });
  const placeVoice = (fs: Disk, catalogId: string) => {
    const row = weights
      .modelRegistry()
      .find((r: { catalogId: string }) => r.catalogId === catalogId);
    const dir = [FRIDAY, ...row.dir].join("/");
    if (row.file) return put(fs, `${dir}/${row.file}`, row.bytes);
    const pin = row.derivedFrom ? weights.derivedEarPin(catalogId) : voicePins.pinForRepo(row.repo);
    if (!pin) return;
    for (const [name, f] of Object.entries(pin.files as Record<string, { bytes: number }>))
      put(fs, `${dir}/${name}`, f.bytes);
  };
  const variant = (id: string) => coreManifest.variants.find((v: { id: string }) => v.id === id);
  /** The owner's disk after setup: Core E4B, the recall embedder and the voice models the plan chose. */
  function ownerDisk() {
    const fs = memfs();
    for (const id of ["e4b", "recall"])
      for (const f of variant(id).files as { disk: string; sizeHint: number }[])
        put(fs, `${FRIDAY}/models/friday-core/${f.disk}`, f.sizeHint);
    for (const id of [
      "silero-vad",
      "smart-turn",
      "faster-whisper-small",
      "supertonic-3",
      "hindi-ear",
      "hindi-punct",
      "hinglish-ear",
    ])
      placeVoice(fs, id);
    return fs;
  }
  const run = (fs: Disk, skipped: { id: string; reason: string }[]) =>
    assemble.assembleWeights({
      root: FRIDAY,
      ramGb: 15.8,
      vramGb: 6,
      env: {},
      deps: {
        fs,
        now: () => 1_700_000_000_000,
        readMarker: () => null,
        servedSource: () => "",
        skipped,
      },
    });
  const WHY = "the same 9B is in Ollama as qwen3.5:9b; the Models page fetches the GGUF on demand";
  // A PC whose best chat model is the 9B (a 10 GB card holds it whole with its projector): the same 9B GGUF of FRIDAY Core is not fetched twice.
  const ninePlan = () => {
    const f = owner();
    f["vramGb"] = 10;
    f["vramFreeGb"] = 9.2;
    f["gpus"][0].vramGb = 10;
    return plan.buildSetupPlan(
      f,
      planDeps({
        core: {},
        exePacks: { manifest: PACKS, wheels: [], stat: () => null },
        extraStages: [{ stage: "toolchain", bytes: TOOLCHAIN_BYTES }],
      }),
    );
  };

  it("the owner PC's best chat model is the 4B: FRIDAY Core Pro (the 9B) is offered on demand, never fetched by setup", () => {
    const p = ownerPlan();
    expect(p.chat.bestModel.tag).toBe("qwen3.5:4b");
    const pro = p.core.items.find((i: { id: string }) => i.id === "friday-core-pro");
    expect(pro).toMatchObject({ state: "offered" });
    expect(pro.bytes).toBe(0);
    expect(p.skipped.some((x: { id: string }) => x.id === "friday-core-pro")).toBe(false);
  });

  it("G8: the same 9B in Ollama makes friday-core-pro skipped-by-plan with the exact reason, and no second copy is counted", () => {
    const p = ninePlan();
    expect(p.chat.bestModel.tag).toBe("qwen3.5:9b");
    const pro = p.core.items.find((i: { id: string }) => i.id === "friday-core-pro");
    expect(pro).toMatchObject({ state: "skipped-by-plan", reason: WHY });
    expect(p.skipped).toContainEqual({ id: "friday-core-pro", reason: WHY });
    const gib = 1024 ** 3;
    const sized = (id: string) =>
      (variant(id).files as { sizeHint: number }[]).reduce((n, f) => n + f.sizeHint, 0);
    expect(stageBytes(p, "core")).toBe(sized("e4b") + sized("e2b"));
    expect(stageBytes(p, "chat")).toBeGreaterThanOrEqual(Math.round(p.chat.bestModel.sizeGb * gib));
  });

  it("G3: brain 'best' and the speech sizes the plan skipped give no 'partial N of M' notice, and the rows are clean", () => {
    const p = ninePlan();
    const skipped = [
      ...(p.skipped as { id: string; reason: string }[]),
      // the optional ears the plan did not fetch on this PC (stt-base, the Hinglish pro ear, large-v3-turbo)
      {
        id: "friday-ear-quick",
        reason: "faster-whisper base: small is the planned ear on this PC",
      },
      { id: "friday-ear-english", reason: "left out by the plan" },
      { id: "friday-ear-hinglish-pro", reason: "left out by the plan" },
      { id: "friday-ear-large-v3-turbo", reason: "not loaded automatically: 2 GB left for speech" },
    ];
    const fs = ownerDisk();
    const planned = run(fs, skipped);
    const brain = planned.record.roles.brain.items.find(
      (i: { fridayId: string }) => i.fridayId === "friday-core-pro",
    );
    expect(brain).toMatchObject({ state: "skipped-by-plan", reason: WHY, files: [] });
    for (const id of ["friday-ear-quick", "friday-ear-large-v3-turbo"]) {
      const item = planned.record.roles.voice.items.find(
        (i: { fridayId: string }) => i.fridayId === id,
      );
      expect(item.state, id).toBe("skipped-by-plan");
    }
    expect(planned.rows.every((r: { notice: unknown }) => r.notice === null)).toBe(true);
    expect(planned.notices).toEqual([]);

    // Doctor's weights rows read the same record: nothing partial, nothing missing, no NOTICE
    const record = fs.files.get(`${FRIDAY}/models/friday-weights.json`)!.text!;
    const rows = probes.weightsRows({
      root: FRIDAY,
      deps: {
        read: () => record,
        stat: (f: string) => fs.statSync(forward(f), { throwIfNoEntry: false }),
      },
    }) as { ok: boolean; found: string; required: boolean }[];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.ok, row.found).toBe(true);
      expect(row.found).not.toMatch(/partial|missing/);
    }
  });

  it("the plan's skip is what removes the notice: the same disk without it still names the missing best brain", () => {
    const fs = ownerDisk();
    const bare = run(fs, []);
    const pro = bare.record.roles.brain.items.find(
      (i: { fridayId: string }) => i.fridayId === "friday-core-pro",
    );
    expect(pro.state).toBe("missing");
  });
});

/* ----------------------------------------------------------------------------------------------------------- G4 */

const STAGE_NAMES = (notices.STAGES as { n: number; name: string; stamps: string[] }[]).map(
  (s) => s.name,
);
/** The row of a stage (a long name wraps: its first 30 characters find it). */
const rowOf = (lines: string[], name: string) =>
  lines.find((l) => l.startsWith(name.slice(0, 30).trimEnd())) as string;
/** `[done, kept, skipped, failed, needsYou]` of a table row: the five numbers at its end. */
const cellsOf = (line: string) => line.trim().split(/\s+/).slice(-5);

const RUN_STARTED = "2026-11-29T09:00:00.000Z";
const NOW = Date.parse("2026-11-29T10:00:00.000Z");
const RUN_ENV = { FRIDAY_RUN_STARTED: RUN_STARTED };

/** One tally per stage, named as setup-windows.ps1 writes them; `agent-tools` is the owner's log: installed 4, kept 28. */
const OWNER_TALLIES: Record<string, { installed: number; kept: number; skipped: number }> = {
  toolchain: { installed: 6, kept: 11, skipped: 0 },
  "node-deps": { installed: 1, kept: 0, skipped: 0 },
  "agent-tools": { installed: 4, kept: 28, skipped: 0 },
  runtimes: { installed: 3, kept: 2, skipped: 0 },
  engines: { installed: 2, kept: 0, skipped: 0 },
  "ollama-models": { installed: 3, kept: 1, skipped: 0 },
  "local-models": { installed: 4, kept: 0, skipped: 1 },
  "voice-runtimes": { installed: 1, kept: 6, skipped: 2 },
  "voice-packs": { installed: 2, kept: 3, skipped: 0 },
  "voice-models": { installed: 9, kept: 0, skipped: 3 },
  weights: { installed: 3, kept: 0, skipped: 1 },
  "exe-packs": { installed: 1, kept: 0, skipped: 0 },
  environment: { installed: 0, kept: 14, skipped: 0 },
};

function writeTallies(
  dir: string,
  names: string[],
  bytesOf: (name: string) => number = () => 0,
  skippedRows: Record<string, { item: string; reason: string }[]> = {},
) {
  for (const name of names) {
    const counts = OWNER_TALLIES[name] ?? { installed: 0, kept: 0, skipped: 0 };
    expect(
      stamp.tally(
        name,
        { ...counts, bytes: bytesOf(name) },
        { root: dir, now: NOW - 60_000, skippedRows: skippedRows[name] ?? [] },
      ),
    ).toBe(true);
  }
}
const result = (dir: string, env: Record<string, string> = RUN_ENV) =>
  notices.resultLines({ root: dir, env, now: NOW }) as string[];

describe("G4: the closing table has eleven rows with the real counts of the run", () => {
  it("every stage that ran shows its counts: agent tools installed 4, kept 28, and no dash or 'not run'", () => {
    const dir = temp();
    writeTallies(dir, Object.keys(OWNER_TALLIES));
    const lines = result(dir);
    expect(lines[0]).toMatch(/^STAGE\s+DONE\s+KEPT\s+SKIPPED\s+FAILED\s+NEEDS YOU$/);
    const rows = STAGE_NAMES.map((name) => rowOf(lines, name));
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(row).toBeDefined();
      expect(row).not.toContain("not run");
      // the three count cells are numbers: a stage that ran never prints a dash there
      expect(
        cellsOf(row)
          .slice(0, 3)
          .every((c) => /^\d+$/.test(c)),
        row,
      ).toBe(true);
    }
    expect(cellsOf(rowOf(lines, "Agent tools"))).toEqual(["4", "28", "0", "0", "0"]);
    // a stage that installed nothing says 0, not a dash
    expect(cellsOf(rowOf(lines, "Final check (no downloads)"))).toEqual(["0", "14", "0", "0", "0"]);
    // two tallies of one stage add up (ollama-models + local-models are the chat models step)
    expect(cellsOf(rowOf(lines, "Chat models (fast + best)"))).toEqual(["7", "1", "1", "0", "0"]);
    // the voice steps are their own rows: the runners, the packs and tuning kit, the models
    expect(cellsOf(rowOf(lines, "Voice runners and runtimes"))).toEqual(["1", "6", "2", "0", "0"]);
    expect(cellsOf(rowOf(lines, "Voice packs, tools, libraries and tuning kit"))).toEqual([
      "2",
      "3",
      "0",
      "0",
      "0",
    ]);
    expect(cellsOf(rowOf(lines, "Voice models"))).toEqual(["9", "0", "3", "0", "0"]);
  });

  it("a stage with no tally and no stamp is SKIPPED with its reason, and it is the only one", () => {
    const dir = temp();
    writeTallies(
      dir,
      Object.keys(OWNER_TALLIES).filter((n) => n !== "agent-tools"),
    );
    const lines = result(dir);
    expect(cellsOf(rowOf(lines, "Agent tools"))).toEqual(["0", "0", "1", "0", "0"]);
    const reasons = lines.filter((l) => /^SKIPPED\s+Agent tools/.test(l));
    expect(reasons).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("not run");
    expect(
      lines.filter((l) => /^(SKIPPED|FAILED)\s+\S/.test(l)).filter((l) => /^FAILED/.test(l)),
    ).toEqual([]);
  });
});

/* ----------------------------------------------------------------------------------------------------------- G5 */

describe("G5: one download total for the whole run", () => {
  it("plan.download.totalBytes covers llama, the CUDA libraries, ONNX Runtime, both chat models, Core, recall, voice, EXE packs and the toolchain", () => {
    const p = ownerPlan();
    const names = (p.download.byStage as Stage[]).map((s) => s.stage);
    for (const stage of [
      "llama",
      "cuda-libs",
      "onnxruntime",
      "chat",
      "core",
      "recall",
      "voice",
      "exe-packs",
      "toolchain",
    ])
      expect(names, stage).toContain(stage);
    expect(p.download.totalBytes).toBe(
      (p.download.byStage as Stage[]).reduce((n, s) => n + s.bytes, 0),
    );
    expect(p.downloadBytes).toBe(p.download.totalBytes);
    expect(stageBytes(p, "exe-packs")).toBe(400_000_000); // the bundled pack only, never the on-demand one
    expect(stageBytes(p, "toolchain")).toBe(TOOLCHAIN_BYTES);
    // the fast 2B and the best 4B of Ollama, nothing else: there is no voice twin any more
    expect(stageBytes(p, "chat")).toBe(
      Math.round((p.chat.fastModel.sizeGb + p.chat.bestModel.sizeGb) * 1024 ** 3),
    );
    expect(stageBytes(p, "chat")).toBeGreaterThan(5e9);
    expect(stageBytes(p, "core")).toBeGreaterThan(5e9); // E4B and E2B with their projectors
    expect(p.download.totalBytes).toBeGreaterThan(20e9);
  });

  it("the closing line reads the plan record: 'Downloaded this run X GB (plan Y GB)'", () => {
    const p = ownerPlan();
    const dir = temp();
    mkdirSync(path.join(dir, "runtime"), { recursive: true });
    writeFileSync(
      path.join(dir, "runtime", "setup-plan.json"),
      JSON.stringify({ download: { totalBytes: p.download.totalBytes } }),
    );
    // each stage's tally carries the bytes its plan stage promised
    const home: Record<string, number> = {
      engines: stageBytes(p, "llama"),
      runtimes: stageBytes(p, "cuda-libs") + stageBytes(p, "onnxruntime"),
      "ollama-models": stageBytes(p, "chat"),
      "local-models": stageBytes(p, "core") + stageBytes(p, "recall"),
      "voice-models": stageBytes(p, "voice"),
      "exe-packs": stageBytes(p, "exe-packs"),
      toolchain: stageBytes(p, "toolchain"),
    };
    writeTallies(dir, Object.keys(OWNER_TALLIES), (name) => home[name] ?? 0);
    // the training kit is a default row of the plan; its own tally carries the bytes it promised
    const trained = (root: string) =>
      stamp.tally(
        "training-envs",
        { installed: 1, kept: 0, skipped: 0, bytes: stageBytes(p, "training") },
        { root, now: NOW - 60_000, skippedRows: [] },
      );
    expect(stageBytes(p, "training")).toBeGreaterThan(0);
    expect(trained(dir)).toBe(true);
    const lines = result(dir);
    const planGb = table.formatBytes(p.download.totalBytes);
    expect(planGb).toMatch(/^\d+\.\d GB$/);
    const done = lines.find((l) => l.startsWith("Downloaded this run")) as string;
    expect(done).toBe(`Downloaded this run ${planGb} (plan ${planGb})`);
    // with nothing in the record there is no plan figure to invent
    const bare = temp();
    writeTallies(bare, Object.keys(OWNER_TALLIES), (name) => home[name] ?? 0);
    expect(trained(bare)).toBe(true);
    expect(result(bare).find((l) => l.startsWith("Downloaded this run"))).toBe(
      `Downloaded this run ${planGb}`,
    );
  });

  it("the stages that download hand their measured bytes to the tally", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1).toMatch(/Write-StageTally 'exe-packs' 1 0 0 \$packsBytes/);
    expect(ps1).toMatch(/Write-StageTally 'toolchain' [^\n]*\$script:DownloadedBytes/);
  });
});

/* ----------------------------------------------------------------------------------------------------------- G6 */

describe("G6: one repair table and one compact Doctor line inside setup", () => {
  it("setup runs the environment repair once with --in-setup, which prints the count line instead of a list", () => {
    const env = read("scripts/check-environment.cjs");
    expect(env).toContain('const inSetup = process.argv.includes("--in-setup");');
    expect(env).toContain("if (noticed.length && inSetup) {");
    expect(env).toContain(
      "for (const line of setupNotices.childSummaryLines(noticed.length)) say(line);",
    );
    expect(notices.childSummaryLine(9)).toBe("[FRIDAY] 9 item(s) open, listed at the end");
    const ps1 = read("scripts/setup-windows.ps1");
    // Step 11 only reports (contract C1): the environment check runs once and never with --fix, so it downloads nothing.
    expect(ps1.match(/check-environment\.cjs /g)).toHaveLength(1);
    expect(ps1).not.toMatch(/check-environment\.cjs[^\r\n]*--fix/);
    expect(ps1).toContain("check-environment.cjs --summary --in-setup");
  });

  it("Doctor and setup are two commands: a leftover in-setup flag changes nothing, Doctor prints its own table once and the open count once", async () => {
    const lines: string[] = [];
    const ran: string[] = [];
    const steps = [
      {
        name: "dependencies",
        run: () => (ran.push("dependencies"), { status: 0 }),
        tier: "blocker",
      },
      {
        name: "environment check and repair",
        run: () => (ran.push("environment"), { status: 0 }),
        tier: "blocker",
      },
    ];
    const open = [
      { id: "model:a", kind: "model", label: "A", reason: "missing", owner: true },
      { id: "model:b", kind: "model", label: "B", reason: "missing" },
    ];
    await doctorMod.runDoctor(
      steps,
      (l: string) => lines.push(l),
      { FRIDAY_DOCTOR_IN_SETUP: "1" },
      {
        readNotices: () => open,
        platform: "linux",
        stamps: { fresh: () => null, record: () => true, clear: () => true },
      },
    );
    // Both steps ran: Doctor has no environment shortcut for a run started by setup.
    expect(ran).toEqual(["dependencies", "environment"]);
    const text = lines.join("\n");
    expect(lines).toContain("FRIDAY Doctor");
    expect(text.match(/FRIDAY Doctor/g)).toHaveLength(1);
    expect(text.replace(/\s+/g, " ")).toContain(
      "DOCTOR PASS - FRIDAY is ready to build and run. 2 items can be finished later in FRIDAY > Install Manager / Models.",
    );
    expect(lines.filter((l) => /^DOCTOR PASS/.test(l))).toHaveLength(1);
    // setup starts no Doctor: its own closing table says what failed
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1).not.toContain("doctor.cjs");
  });
});

/* ----------------------------------------------------------------------------------------------------------- G7 */

describe("G7: the runners row is information, not a fault", () => {
  const config = JSON.parse(read("config/local-runners.json")) as {
    runners: { id: string; release: Record<string, unknown> | null; source?: unknown }[];
  };
  const row = (id: string) => config.runners.find((r) => r.id === id)!;
  // The newest release is read from its source at run time (no tag is kept in the config, and no age rule holds a new
  // release back): the resolver is a stub that answers what the source would.
  const newest: Record<string, string> = {
    ollama: "v0.40.19",
    koboldcpp: "v1.125.1",
    llamacpp: TAG,
  };
  const resolve = async (id: string) => ({
    ok: true,
    tag: newest[id],
    version: newest[id],
    action: "reuse",
  });

  it("the runner table keeps the choice and a source, never a pinned tag, url or digest", () => {
    for (const id of ["ollama", "koboldcpp", "llamacpp"]) {
      expect(row(id).source, id).toBeTruthy();
      expect(
        [row(id).release?.["tag"], row(id).release?.["url"], row(id).release?.["sha256"]],
        id,
      ).toEqual([null, null, null]);
    }
  });

  it("Ollama v0.40.19 installed with v0.40.19 the newest: current; v0.40.17 installed: newer is offered at once, only as information", async () => {
    const current = await runners.report(config, { resolve, installed: { ollama: "v0.40.19" } });
    const line = runners.oneLine(current) as string;
    expect(line).toContain("Ollama v0.40.19 installed (current)");
    expect(line).not.toContain("newer");
    const behind = await runners.report(config, { resolve, installed: { ollama: "v0.40.17" } });
    expect(runners.oneLine(behind)).toContain("Ollama v0.40.17 installed (newer v0.40.19)");
    expect(runners.oneLine(behind)).toContain("informational, never a fault");
    // a release only a few days old is not held back: no age rule, the newest official release is what is offered
    expect(behind.find((r: { id: string }) => r.id === "ollama")).toMatchObject({
      state: "behind",
      latest: "v0.40.19",
    });
  });

  it("KoboldCpp comes from the resolver in the Install Manager config and in the toolchain (no tag in either)", async () => {
    expect(row("koboldcpp").release?.["tag"]).toBeNull();
    const toolchain = read("electron/toolchain.cjs");
    expect(toolchain).toContain('pinRunner: "koboldcpp"');
    expect(toolchain).not.toMatch(/koboldcpp\/releases\/download\/v\d/);
    const rows = await runners.report(config, { resolve, installed: {} });
    expect(rows.find((r: { id: string }) => r.id === "koboldcpp")).toMatchObject({
      state: "absent",
      latest: "v1.125.1",
    });
  });
});

/* ----------------------------------------------------------------------------------------------------------- G9 */

describe("G9: the llama.cpp rows link its own project, not Hugging Face", () => {
  it("the engine job's source is github.com, every weight's source is huggingface.co", () => {
    const host = (job: string) => new URL(probes.jobSourceUrl(job)).host;
    expect(host("llamacpp-runtime")).toBe("github.com");
    expect(probes.jobSourceUrl("llamacpp-runtime")).toBe("https://github.com/ggml-org/llama.cpp");
    expect(host("hindi-ear")).toBe("huggingface.co");
    // the missing-backend row of the environment check points at the releases page of the same project
    expect(read("scripts/check-environment.cjs")).toContain(
      'url: "https://github.com/ggml-org/llama.cpp/releases"',
    );
  });
});

/* ---------------------------------------------------------------------------------------------------------- G10 */

describe("G10: the Node upgrade says from which version to which, after SETUP PASS", () => {
  const ps1 = read("scripts/setup-windows.ps1");
  const stage9 = ps1.slice(ps1.indexOf("Write-Stage 11 "));

  it("the note is 'Node.js A -> B' built from the installed and the latest version", () => {
    expect(ps1).toContain("$($_.Label) $($_.Installed) -> $($_.Latest)");
    expect(ps1).toMatch(/\$names = \(\$script:RunningUpgrades \| ForEach-Object \{/);
  });

  it("step 11 ends: the environment report once, no Doctor, the table, SETUP PASS, and only then the follow-up notes", () => {
    expect(stage9).not.toContain("doctor.cjs");
    const order = [
      "check-environment.cjs --summary --in-setup",
      "scripts\\setup-notices.cjs --result setup",
      "[FRIDAY] SETUP PASS",
      "Start-RunningToolUpgrades\n",
      "Write-FollowUps\n",
    ].map((part) => stage9.indexOf(part));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // SETUP PASS is the last status line: after it only the run-ended mark and the two follow-up calls, then the failure branch
    const after = stage9.slice(order[2]).split(/\r?\n/).slice(1);
    const upto = after.findIndex((l) => l.startsWith("} catch"));
    expect(after.slice(0, upto).map((l) => l.trim())).toEqual([
      "}",
      "Set-RunState 'done' 0",
      "$script:RunEnded = $true",
      "Start-RunningToolUpgrades",
      "Write-FollowUps",
    ]);
  });
});

/* ---------------------------------------------------------------------------------------------------------- G11 */

describe("G11: the owner PC listens on the GPU with the turbo model, whatever the chat models hold", () => {
  type Row = {
    label: string;
    ramGb: number;
    vramGb: number;
    size: string;
    device: string;
    compute: string;
  };
  const table: { rows: Row[] } = JSON.parse(read("kernel/tests/fixtures/stt_vram_parity.json"));
  const probeOf = (ramGb: number, vramGb: number) => ({
    totalRamGb: ramGb,
    freeRamGb: ramGb / 2,
    cpuThreads: 8,
    platform: "win32",
    gpu: {
      name: "RTX 2060",
      vramGb,
      source: "facts",
      cudaRuntimeReady: true,
      cudaDriverReady: true,
    },
  });

  it("the plan, the JS budget and the Models page budget agree: turbo int8_float16 on the GPU", () => {
    const p = ownerPlan();
    expect(p.voice).toMatchObject({
      planned: true,
      sttSize: "large-v3-turbo",
      sttDevice: "cuda",
      sttCompute: "int8_float16",
    });
    // two chat models, both whole on the card: fast 2b and best 4b (the 9b is a quality offer)
    const chat = plan.chatModelFor(owner());
    expect(chat.fastModel).toMatchObject({ tag: "qwen3.5:2b", device: "gpu" });
    expect(chat.bestModel).toMatchObject({ tag: "qwen3.5:4b", device: "gpu" });
    // the plan keeps no chat-share figure any more: the speech size follows the card's TOTAL video memory only
    expect(plan).not.toHaveProperty("chatVramGb");
    expect(plan).not.toHaveProperty("chatVramGbFor");
    const held = Math.max(chat.fastModel?.needGb ?? 0, chat.bestModel?.needGb ?? 0);
    expect(held).toBeGreaterThan(0);
    const probe = probeOf(15.8, 6);
    const js = weights.budgetForProbe(probe, { llmResidentVramGb: held });
    expect(js).toMatchObject({
      sttSize: "large-v3-turbo",
      sttDevice: "cuda",
      sttCompute: "int8_float16",
    });
    // the chat models never take video memory off speech
    expect(js).toEqual(weights.budgetForProbe(probe));
    const ts = tsBudgetFor(probe.totalRamGb, probe.freeRamGb, probe.gpu.vramGb, probe.gpu, {
      cpuThreads: probe.cpuThreads,
      llmResidentVramGb: held,
    });
    expect(ts).toEqual(js);
  });

  it("the shared kernel fixture has the 6 GB card row, and a chat share never moves it to the CPU", () => {
    const row = table.rows.find((r) => r.vramGb === 6 && r.ramGb === 16)!;
    expect(row).toMatchObject({
      size: "large-v3-turbo",
      device: "cuda",
      compute: "int8_float16",
    });
    const budget = weights.budgetForProbe(probeOf(row.ramGb, row.vramGb));
    expect(budget).toMatchObject({
      sttSize: row.size,
      sttDevice: row.device,
      sttCompute: row.compute,
    });
    expect(weights.budgetForProbe(probeOf(15.8, 6), { llmResidentVramGb: 5 })).toEqual(
      weights.budgetForProbe(probeOf(15.8, 6)),
    );
  });
});

/* ---------------------------------------------------------------------------------------------------------- G12 */

describe("G12: speech is local first, the online voice is opt-in", () => {
  const chains = stack.engineChains(
    read("src/lib/friday/voice-engine/voice-engine-table.ts"),
  ) as Record<string, Record<string, string[]>>;
  const detail = (lang: string, installed: string[], env: Record<string, string> = {}) =>
    stack
      .engineRows(chains, new Set(installed), {}, env)
      .find((r: { name: string }) => r.name === `tts ${lang}`).detail as string;

  it("tts hi, en and hinglish: edge-tts is 'cloud, off (opt-in)' and the first local engine is 'active'", () => {
    for (const lang of ["hi", "en", "hinglish"]) {
      const text = detail(lang, ["supertonic-3"]);
      expect(text, lang).toContain("edge-tts cloud, off (opt-in)");
      expect(text, lang).not.toMatch(/^active edge-tts/);
      expect(text, lang).toMatch(/^active [a-z0-9-]+/);
    }
    expect(detail("en", ["supertonic-3"])).toMatch(/^active supertonic-3/);
  });

  it("the online voice leads only when the owner turned it on", () => {
    expect(detail("en", ["supertonic-3"], { FRIDAY_CLOUD_SPEECH: "1" })).toMatch(
      /^active edge-tts/,
    );
    expect(detail("en", ["supertonic-3"], { FRIDAY_CLOUD_SPEECH: "0" })).not.toMatch(
      /^active edge-tts/,
    );
  });
});

/* ------------------------------------------------------------------------------------------------- the end state */

describe("the end state: table, skipped rows, needs-you rows and the verdict", () => {
  const OPEN = {
    id: "driver:nvidia",
    kind: "other",
    label: "NVIDIA driver",
    reason: "update the display driver, then run setup again",
    owner: true,
    stage: 4,
  };

  it("on a finished run: eleven rows, READY TO BUILD, and the result never prints SETUP PASS (the script does)", () => {
    const dir = temp();
    writeTallies(dir, Object.keys(OWNER_TALLIES));
    const lines = result(dir);
    // the eleven stages in order (a long name wraps onto a second line, which is not a row)
    const at = STAGE_NAMES.map((name) => lines.indexOf(rowOf(lines, name)));
    expect(at.every((i) => i > 1)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    // nothing failed, was skipped or needs the owner: one rule under the header and no reasons table
    expect(lines.filter((l) => /^-{20,}$/.test(l))).toHaveLength(1);
    expect(lines.some((l) => /^STATE\s+ITEM/.test(l))).toBe(false);
    expect(lines).not.toContain("NEEDS YOU");
    expect(lines.slice(-1)).toEqual(["READY TO BUILD  npm run build:win"]);
    expect(lines.join("\n")).not.toContain("SETUP PASS");
    expect(lines.join("\n")).not.toContain("NOTICE");
  });

  it("with an open item for the owner: NEEDS YOU lists it and the verdict counts it", () => {
    const dir = temp();
    writeTallies(dir, Object.keys(OWNER_TALLIES));
    expect(notices.recordNotice(OPEN, { root: dir, print: false })).not.toBe("");
    const lines = result(dir);
    const at = lines.findIndex((l) => /^NEEDS YOU\s+NVIDIA driver/.test(l));
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(-1)).toEqual(["NOT READY  1 item needs you (listed above)"]);
    expect(cellsOf(rowOf(lines, "Python + GPU libraries"))[4]).toBe("1");
    expect(lines.join("\n")).not.toContain("SETUP PASS");
  });

  it("candidates (off) and the Full training kit with no GPU are SKIPPED rows with their reasons, never NEEDS YOU", async () => {
    const dir = temp();
    const logs: string[] = [];
    // the real candidates phase with its switch off: one skipped row, no network, never a notice
    const rows = await prefetch.prefetchCandidates(dir, {
      env: {},
      log: (l: string) => logs.push(l),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "candidates", ok: true, skipped: true });
    expect(rows[0].item).toMatch(
      /^Candidates \(about \d+(\.\d+)? GB; FRIDAY_SETUP_CANDIDATES=1\)$/,
    );
    // the training kit rows, as scripts/setup-training.cjs tallies them on a PC with no GPU (decision D-5): the Lite kit is
    // built, every Full env is a skipped row with its reason; setup-windows.ps1 starts the script on every PC
    const body = read("scripts/setup-windows.ps1");
    expect(body.slice(body.indexOf("function Invoke-TrainingKit"))).toContain("& node.exe $cli");
    const kit = "Training kit friday-train-brain";
    const kitReason = "no GPU available";
    writeTallies(dir, [...Object.keys(OWNER_TALLIES), "training-envs"], () => 0, {
      "local-models": [{ item: rows[0].item, reason: rows[0].reason }],
      "training-envs": [{ item: kit, reason: kitReason }],
    });
    // the reasons table at 200 columns, so no item or reason wraps
    const lines = notices.resultTable({
      tallies: stamp.readTally({ root: dir }),
      notices: notices.readNotices(dir),
      now: NOW,
      width: 200,
    }) as string[];
    const skippedAt = lines.findIndex((l) => l.startsWith("SKIPPED"));
    expect(skippedAt).toBeGreaterThan(0);
    const tail = lines.slice(skippedAt).join("\n");
    expect(tail).toContain(rows[0].item);
    expect(tail).toContain(kit);
    expect(tail).toContain(kitReason);
    expect(lines.some((l) => l.startsWith("NEEDS YOU"))).toBe(false);
    expect(result(dir).slice(-1)).toEqual(["READY TO BUILD  npm run build:win"]);
  });

  it("zero NOTICE on the owner PC: healthy engine, clean weights, venv in range, nothing open", async () => {
    const dir = temp();
    // engine: the 10240-byte CUDA server answers --version
    const healthy = probes.llamaServerProblem("llama-server.exe", {
      stat: () => ({ size: SERVER_BYTES }),
      exec: () => ({ status: 0, output: "version: 12619", killed: false, error: "" }),
    });
    expect(healthy).toBe("");
    // the engine row of the plan and the install agree, so no "planned cuda, installed cpu" warning
    expect(probes.llamaBackendRow({ backend: "cuda" }, { backend: "cuda" })).toMatchObject({
      ok: true,
    });
    // the notice record is empty and Doctor counts nothing open
    expect(notices.readNotices(dir)).toEqual([]);
    const lines: string[] = [];
    await doctorMod.runDoctor(
      [],
      (l: string) => lines.push(l),
      {},
      {
        readNotices: () => notices.readNotices(dir),
        platform: "linux",
        stamps: { fresh: () => null, record: () => true, clear: () => true },
      },
    );
    expect(lines).toContain("DOCTOR PASS - FRIDAY is ready to test, build and run.");
    expect(lines.join("\n")).not.toContain("NOTICE");
    expect(lines.join("\n")).not.toContain("could not be finished");
    // the plan Doctor reads back still names the build the install chain put in place
    expect(ownerPlan().llama.install.assetId).toBe("cuda-13.5-x64");
  });
});
