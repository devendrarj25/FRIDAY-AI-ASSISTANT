/**
 * The llama.cpp b12774 pin and the build chain of every GPU vendor, with the real asset names of the release:
 * NVIDIA cuda-13.5 or cuda-12.4 (each with its cudart zip), vulkan, cpu; AMD vulkan first with ROCm as an optional step
 * on the listed cards only; Intel Arc vulkan first with SYCL and OpenVINO optional; Windows on ARM cpu-arm64 with the
 * Adreno OpenCL and Vulkan builds optional; a PC with no GPU gets the CPU build and `no GPU available` on every GPU step.
 * The optional steps install after the base build started, each health-checked; a failed one leaves the base build.
 * No network, no GPU: fake downloads and a throwaway folder.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));
const engines = require_(path.join(root, "electron/engine-install.cjs"));
const runners = JSON.parse(readFileSync(path.join(root, "config/local-runners.json"), "utf8")) as {
  checked: string;
  runners: Array<{ id: string; release: Record<string, unknown> | null; source?: unknown }>;
};

/**
 * A release as the live source lists it, built from the asset names of `assetFor`: nothing in the config is read, so
 * the tag below is only a fixture. Each digest is the hash of the zip name, which is what the fake download writes.
 */
type Asset = { id: string; name: string; bytes: number; sha256: string; url?: string };
const FIXTURE_TAG = "b12774";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const builds: Array<[string, string]> = [
  ["cpu", "x64"],
  ["cpu", "arm64"],
  ["cuda-12.4", "x64"],
  ["cuda-13.5", "x64"],
  ["cuda-13.5", "arm64"],
  ["vulkan", "x64"],
  ["vulkan", "arm64"],
  ["rocm-10.0", "x64"],
  ["sycl", "x64"],
  ["openvino-2026.4.1", "x64"],
  ["opencl-adreno", "arm64"],
];
const fixtureAssets: Asset[] = builds.flatMap(([backend, arch]) => {
  const one = llama.assetFor({ backend, arch, tag: FIXTURE_TAG }) as {
    name: string;
    cudart: string | null;
  };
  const row = (id: string, name: string): Asset => ({
    id,
    name,
    bytes: 50_000_000,
    sha256: hash(name),
  });
  return [
    row(`${backend}-${arch}`, one.name),
    ...(one.cudart ? [row(`cudart-${backend.slice(5)}-${arch}`, one.cudart)] : []),
  ];
});
const pin = {
  tag: FIXTURE_TAG,
  urlPattern: `https://github.com/ggml-org/llama.cpp/releases/download/${FIXTURE_TAG}/<name>`,
  assets: fixtureAssets,
};

const withDigest = (a: Asset) => ({
  name: a.name,
  url: pin.urlPattern.replace("<name>", a.name),
  bytes: a.bytes,
  sha256: a.sha256,
});
const REAL = pin.assets.map(withDigest);
const names = (r: { zips: { name: string }[] }) => r.zips.map((z) => z.name);

type Facts = Record<string, unknown>;
const pc = (over: Facts = {}): Facts => ({
  gpus: [],
  vulkan: false,
  cudaReady: false,
  cpu: { avx2: true },
  cuda: { driverCuda: null },
  ...over,
});
const nvidiaPc = (driver: string, cap: number, vram = 6): Facts =>
  pc({
    gpus: [
      { vendor: "nvidia", name: "card", vramGb: vram, computeCap: cap, integrated: false, driver },
    ],
    cudaReady: true,
    vulkan: true,
  });
const gpuPc = (gpu: Facts, over: Facts = {}): Facts => pc({ gpus: [gpu], vulkan: true, ...over });
const backends = (list: Array<{ backend: string }>) => list.map((e) => e.backend);
const reasons = (list: Array<{ backend: string; reason: string }>) =>
  Object.fromEntries(list.map((s) => [s.backend, s.reason]));

describe("the llama.cpp release is read at run time", () => {
  it("the fixture has the 14 Windows zips of a release, each with a 64-hex digest and a name that fits the tag", () => {
    expect(pin.assets).toHaveLength(14);
    expect(new Set(pin.assets.map((a) => a.id)).size).toBe(14);
    for (const a of pin.assets) {
      expect(a.sha256, a.id).toMatch(/^[a-f0-9]{64}$/);
      expect(a.name, a.id).toMatch(
        a.id.startsWith("cudart-")
          ? /^cudart-llama-bin-win-cuda-\d+\.\d+-(x64|arm64)\.zip$/
          : new RegExp(`^llama-${pin.tag}-bin-win-`),
      );
    }
    expect(pin.assets.map((a) => a.id).sort()).toEqual(
      [
        "cpu-x64",
        "cpu-arm64",
        "cuda-12.4-x64",
        "cudart-12.4-x64",
        "cuda-13.5-x64",
        "cudart-13.5-x64",
        "cuda-13.5-arm64",
        "cudart-13.5-arm64",
        "vulkan-x64",
        "vulkan-arm64",
        "rocm-10.0-x64",
        "sycl-x64",
        "openvino-2026.4.1-x64",
        "opencl-adreno-arm64",
      ].sort(),
    );
  });

  it("the config writes no tag, no address, no size and no digest of any runner", () => {
    for (const row of runners.runners) {
      const rel = (row.release || {}) as Record<string, unknown>;
      for (const key of ["tag", "url", "bytes", "sha256", "urlPattern", "assets"])
        expect(rel[key] ?? null, `${row.id}.${key}`).toBeNull();
    }
    expect(runners.runners.find((r) => r.id === "llamacpp")!.source).toBeTruthy();
  });

  it("with no stored resolve there is no pin: the install path asks the live source, never a written-down release", () => {
    const stored = engines.llamaFullPin();
    if (stored) expect(stored.assets[0].name).toMatch(/^llama-b\d+-bin-win-cpu-x64\.zip$/);
    else expect(stored).toBeNull();
  });
});

describe("NVIDIA: cuda-13.5 with its cudart zip, else cuda-12.4 with its cudart zip, then vulkan, then cpu", () => {
  const first = (facts: Facts) => llama.backendChain(facts).chain[0];
  it("driver 580 or newer and compute capability 7.5 or newer gets cuda-13.5 + cudart-13.5", () => {
    const built = llama.backendChain(nvidiaPc("610.88", 7.5));
    expect(backends(built.chain)).toEqual(["cuda", "vulkan", "cpu"]);
    const plan = llama.planAssets(built.chain[0], REAL);
    expect(plan).toMatchObject({ ok: true, variant: "cuda-13.5" });
    expect(names(plan)).toEqual([
      "llama-b12774-bin-win-cuda-13.5-x64.zip",
      "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]);
    expect(names(llama.planAssets(first(nvidiaPc("580.00", 12)), REAL))[0]).toContain("13.5");
  });
  it("a driver below 580 gets cuda-12.4 + cudart-12.4", () => {
    const plan = llama.planAssets(first(nvidiaPc("551.61", 8.6)), REAL);
    expect(names(plan)).toEqual([
      "llama-b12774-bin-win-cuda-12.4-x64.zip",
      "cudart-llama-bin-win-cuda-12.4-x64.zip",
    ]);
  });
  it("compute capability below 7.5 (Pascal) never gets the CUDA 13 build, whatever the driver", () => {
    const entry = first(nvidiaPc("610.88", 6.1));
    expect(entry).toMatchObject({ backend: "cuda", maxMajor: 12 });
    expect(names(llama.planAssets(entry, REAL))[0]).toContain("cuda-12.4");
  });
  it("a card below 4 GB or an old driver drops CUDA with its own reason; vulkan and cpu stay", () => {
    const small = llama.backendChain(nvidiaPc("610.88", 7.5, 3));
    expect(backends(small.chain)).toEqual(["vulkan", "cpu"]);
    expect(reasons(small.skipped)["cuda"]).toMatch(/3 GB.*in total/);
    const old = llama.backendChain({ ...nvidiaPc("470.14", 7.5), cudaReady: false });
    expect(reasons(old.skipped)["cuda"]).toBe(
      "the NVIDIA driver 470.14 is older than 527.41, which CUDA 12 needs",
    );
  });
  it("a CUDA level that nvidia-smi printed below 12 is reported as too old, never as unreadable", () => {
    const smi: Facts = pc({
      gpus: [{ vendor: "nvidia", name: "card", vramGb: 6, computeCap: 7.5, integrated: false }],
      vulkan: true,
    });
    const built = llama.backendChain({ ...smi, cudaReady: false, cuda: { driverCuda: "11.8" } });
    expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
    const why = reasons(built.skipped)["cuda"];
    expect(why).toMatch(/supports CUDA 11\.8 only, and CUDA 12 needs driver 527\.41 or newer/);
    expect(why).not.toMatch(/could not be read/);
    // nothing measured at all stays "could not be read"
    const none = llama.backendChain({ ...smi, cudaReady: true, cuda: undefined });
    expect(reasons(none.skipped)["cuda"] ?? "").not.toMatch(/supports CUDA/);
  });
});

describe("AMD: vulkan first, ROCm only as an optional step on the listed cards", () => {
  const rx = (name: string, extra: Facts = {}) =>
    gpuPc({ vendor: "amd", name, vramGb: 16, integrated: false, ...extra });
  it.each(["AMD Radeon RX 7800 XT", "AMD Radeon RX 7600", "AMD Radeon PRO W7800"])(
    "%s: chain vulkan, cpu; rocm is the optional step with the real zip",
    (name) => {
      const built = llama.backendChain(rx(name));
      expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
      expect(backends(built.optional)).toEqual(["rocm"]);
      expect(built.optional[0]).toMatchObject({ optional: true, assetId: "rocm-10.0-x64" });
      expect(names(llama.planAssets(built.optional[0], REAL))).toEqual([
        "llama-b12774-bin-win-rocm-10.0-x64.zip",
      ]);
    },
  );
  it.each(["AMD Radeon RX 6800 XT", "AMD Radeon RX 9070 XT", "AMD Radeon RX 580"])(
    "%s is not on the list: no optional rocm step, and the skip says why",
    (name) => {
      const built = llama.backendChain(rx(name));
      expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
      expect(built.optional).toEqual([]);
      expect(reasons(built.skipped)["rocm"]).toMatch(/not on the ROCm list/);
    },
  );
  it("a listed card with no Vulkan driver gets neither vulkan nor rocm, with a reason for each", () => {
    const built = llama.backendChain({ ...rx("AMD Radeon RX 7900 XT"), vulkan: false });
    expect(backends(built.chain)).toEqual(["cpu"]);
    expect(built.optional).toEqual([]);
    expect(reasons(built.skipped)["vulkan"]).toBe("no Vulkan driver was found");
    expect(reasons(built.skipped)["rocm"]).toMatch(/no Vulkan driver/);
  });
  it("an integrated AMD part uses vulkan and never reaches rocm", () => {
    const built = llama.backendChain(rx("AMD Radeon RX 7600 Graphics", { integrated: true }));
    expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
    expect(built.optional).toEqual([]);
    expect(reasons(built.skipped)["rocm"]).toMatch(/integrated AMD/);
  });
});

describe("Intel: vulkan first, SYCL and OpenVINO as optional steps", () => {
  const arc = (vramGb: number | null, extra: Facts = {}) =>
    gpuPc({ vendor: "intel", name: "Intel Arc", vramGb, integrated: false, ...extra });
  it("an Arc card with 6 GB or more: vulkan, cpu in the chain; sycl and openvino optional, each with its real zip", () => {
    const built = llama.backendChain(arc(8));
    expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
    expect(backends(built.optional)).toEqual(["sycl", "openvino"]);
    expect(names(llama.planAssets(built.optional[0], REAL))).toEqual([
      "llama-b12774-bin-win-sycl-x64.zip",
    ]);
    expect(names(llama.planAssets(built.optional[1], REAL))).toEqual([
      "llama-b12774-bin-win-openvino-2026.4.1-x64.zip",
    ]);
  });
  it("an Arc card below 6 GB or with unmeasured memory skips sycl with its own reason", () => {
    expect(reasons(llama.backendChain(arc(4)).skipped)["sycl"]).toMatch(
      /4 GB.*6 GB is needed for SYCL/,
    );
    expect(reasons(llama.backendChain(arc(null)).skipped)["sycl"]).toMatch(/could not be measured/);
    expect(backends(llama.backendChain(arc(4)).optional)).toEqual(["openvino"]);
  });
  it("an integrated Intel part: vulkan, openvino optional, no sycl", () => {
    const built = llama.backendChain(arc(null, { integrated: true }));
    expect(backends(built.chain)).toEqual(["vulkan", "cpu"]);
    expect(backends(built.optional)).toEqual(["openvino"]);
    expect(reasons(built.skipped)["sycl"]).toMatch(/integrated Intel/);
  });
});

describe("Windows on ARM: cpu-arm64 by default, the Adreno builds optional", () => {
  const snapdragon = (gpu: Facts | null, over: Facts = {}) =>
    pc({ arch: "arm64", gpus: gpu ? [gpu] : [], vulkan: Boolean(gpu), ...over });
  it("a Snapdragon X with an Adreno part: cpu-arm64 first; opencl-adreno then vulkan-arm64 optional", () => {
    const built = llama.backendChain(
      snapdragon({ vendor: "qualcomm", name: "Qualcomm(R) Adreno(TM) X1-85 GPU", vramGb: null }),
    );
    expect(built.chain).toEqual([
      { backend: "cpu", variant: "cpu", arch: "arm64", assetId: "cpu-arm64" },
    ]);
    expect(backends(built.optional)).toEqual(["opencl", "vulkan"]);
    expect(names(llama.planAssets(built.chain[0], REAL))).toEqual([
      "llama-b12774-bin-win-cpu-arm64.zip",
    ]);
    const opencl = llama.planAssets(built.optional[0], REAL);
    expect(names(opencl)).toEqual(["llama-b12774-bin-win-opencl-adreno-arm64.zip"]);
    expect(opencl.variant).toBe("opencl-adreno");
    const vulkan = llama.planAssets(built.optional[1], REAL);
    expect(names(vulkan)).toEqual(["llama-b12774-bin-win-vulkan-arm64.zip"]);
  });
  it("the x64 GPU builds are skipped on ARM, each with a reason; a PC with no GPU gets no optional step", () => {
    const built = llama.backendChain(snapdragon(null));
    expect(built.optional).toEqual([]);
    expect(reasons(built.skipped)["cuda"]).toBe("no GPU available");
    const withGpu = llama.backendChain(snapdragon({ vendor: "qualcomm", name: "Adreno" }));
    expect(reasons(withGpu.skipped)["cuda"]).toMatch(/Windows on ARM/);
  });
});

describe("a PC with no usable GPU: cpu-x64 only, every GPU step skipped with `no GPU available`", () => {
  it("the chain is the CPU zip alone and nothing is optional", () => {
    const built = llama.backendChain(pc());
    expect(built.chain).toEqual([{ backend: "cpu", variant: "avx2", assetId: "cpu-x64" }]);
    expect(built.optional).toEqual([]);
    expect(names(llama.planAssets(built.chain[0], REAL))).toEqual([
      "llama-b12774-bin-win-cpu-x64.zip",
    ]);
  });
  it("cuda, rocm, sycl, openvino and vulkan each carry the exact sentence", () => {
    for (const facts of [pc(), pc({ vulkan: true }), null, "garbage"]) {
      const built = llama.backendChain(facts);
      expect(Object.keys(reasons(built.skipped)).sort()).toEqual(
        ["cuda", "openvino", "rocm", "sycl", "vulkan"].sort(),
      );
      for (const s of built.skipped) expect(s.reason, s.backend).toBe(llama.NO_GPU);
    }
    expect(llama.NO_GPU).toBe("no GPU available");
  });
});

describe("the speed settings of a launch (opt-in data the launcher reads)", () => {
  const args = (tuning: unknown, gpu = true) =>
    llama.coreArgs({ model: "m.gguf", port: 9001, threads: undefined, gpu, tuning });
  it("without settings the command line is the one it always was", () => {
    const plain = llama.coreArgs({ model: "m.gguf", port: 9001, threads: 4, gpu: false });
    expect(plain).toContain("auto");
    expect(plain).not.toContain("-ctk");
    expect(plain.slice(plain.indexOf("-fa"), plain.indexOf("-fa") + 2)).toEqual(["-fa", "auto"]);
  });
  it("CUDA: flash attention on, KV q8_0, threads = the model share of the physical cores", () => {
    const t = llama.launchTuning({ cpu: { physicalCores: 6 } }, { backend: "cuda", cpus: 12 });
    expect(t).toEqual({
      flashAttn: "on",
      kvCache: "q8_0",
      threads: 4,
      nCpuMoe: null,
      fitTargetMb: null,
    });
    const a = args(t);
    expect(a.slice(a.indexOf("-t"), a.indexOf("-t") + 2)).toEqual(["-t", "4"]);
    expect(a.slice(a.indexOf("-fa"), a.indexOf("-fa") + 2)).toEqual(["-fa", "on"]);
    expect(a.slice(a.indexOf("-ctk"), a.indexOf("-ctk") + 4)).toEqual([
      "-ctk",
      "q8_0",
      "-ctv",
      "q8_0",
    ]);
  });
  it("Vulkan keeps flash attention on auto and the KV cache f16 (a quantised V cache needs flash attention)", () => {
    const t = llama.launchTuning(null, { backend: "vulkan", cpus: 8 });
    expect(t).toMatchObject({ flashAttn: "auto", kvCache: null });
    expect(args(t)).not.toContain("-ctk");
  });
  it("CPU only: flash attention on, KV q8_0; unmeasured cores fall back to the thread budget", () => {
    const t = llama.launchTuning(null, { backend: "cpu", cpus: 8 });
    expect(t).toMatchObject({ flashAttn: "on", kvCache: "q8_0", threads: llama.threadBudget(8) });
    expect(args(t, false)).not.toContain("-ngl");
  });
  it("the plan's window decides the cache: f16 up to 16k, q8_0 above it (one rule with Ollama), --fit-target is the card's headroom", () => {
    const small = llama.launchTuning(null, { backend: "cuda", cpus: 8, ctx: 8192 });
    expect(small).toMatchObject({ flashAttn: "on", kvCache: null });
    expect(args(small)).not.toContain("-ctk");
    const big = llama.launchTuning(null, { backend: "cuda", cpus: 8, ctx: 32768 });
    expect(big.kvCache).toBe("q8_0");
    // a tight card takes q8_0 whatever the window; a backend without sure flash attention never does
    expect(
      llama.launchTuning(null, { backend: "cuda", cpus: 8, ctx: 4096, tight: true }).kvCache,
    ).toBe("q8_0");
    expect(
      llama.launchTuning(null, { backend: "vulkan", cpus: 8, ctx: 65536, tight: true }).kvCache,
    ).toBeNull();
    const fit = llama.launchTuning(null, {
      backend: "cuda",
      cpus: 8,
      ctx: 8192,
      fitTargetMb: 1024,
    });
    const a = args(fit);
    expect(a.slice(a.indexOf("--fit-target"), a.indexOf("--fit-target") + 2)).toEqual([
      "--fit-target",
      "1024",
    ]);
    // no card, no margin: a CPU build never gets the flag
    expect(
      args(
        llama.launchTuning(null, { backend: "cpu", cpus: 8, ctx: 8192, fitTargetMb: 1024 }),
        false,
      ),
    ).not.toContain("--fit-target");
    // physical cores from the plan stand in for the facts; the ONE thread rule leaves the interface's core and the
    // speech stack's share (6 cores: 1 for the interface, 1 for speech, 4 for the model)
    expect(llama.launchTuning(null, { backend: "cpu", cpus: 16, physicalCores: 6 }).threads).toBe(
      4,
    );
    // a projector the plan keeps in RAM is not offloaded
    expect(
      llama.coreArgs({ model: "m.gguf", mmproj: "p.gguf", port: 9001, mmprojOffload: false }),
    ).toContain("--no-mmproj-offload");
    expect(llama.coreArgs({ model: "m.gguf", mmproj: "p.gguf", port: 9001 })).not.toContain(
      "--no-mmproj-offload",
    );
  });
  it("a MoE model that does not fit the card keeps its experts on the CPU; a CPU build never gets the flags", () => {
    const facts = { cpu: { physicalCores: 8 }, gpus: [{ vramGb: 6 }] };
    const all = llama.launchTuning(facts, { backend: "cuda", moe: true, modelGb: 20 });
    expect(all.nCpuMoe).toBe("all");
    expect(args(all)).toContain("--cpu-moe");
    const some = llama.launchTuning(facts, { backend: "cuda", moe: true, nCpuMoe: 12 });
    const a = args(some);
    expect(a.slice(a.indexOf("--n-cpu-moe"), a.indexOf("--n-cpu-moe") + 2)).toEqual([
      "--n-cpu-moe",
      "12",
    ]);
    expect(
      llama.launchTuning(facts, { backend: "cuda", moe: true, modelGb: 4 }).nCpuMoe,
    ).toBeNull();
    expect(
      llama.launchTuning(facts, { backend: "cpu", moe: true, modelGb: 20 }).nCpuMoe,
    ).toBeNull();
    expect(args(all, false)).not.toContain("--cpu-moe");
  });
});

/* -------------------------------------------- the optional steps of installPinnedLlama */

const SERVER = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "friday-llama-optional-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A fake pinned release whose digests are the hashes of the zip names the fake download writes. */
const fakePin = {
  kind: "pinned",
  version: "12774",
  tag: "b12774",
  assets: REAL.map((a) => ({ ...a, sha256: sha(a.name), bytes: 1000 })),
};
function fakeDeps(unhealthy: string[] = []) {
  const log: string[] = [];
  let clock = 0;
  return {
    log,
    deps: {
      download: async (url: string, dest: string) => {
        const name = decodeURIComponent(url.split("/").pop()!);
        log.push(`download ${name}`);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, name);
      },
      extract: async (zip: string, out: string) => {
        mkdirSync(out, { recursive: true });
        writeFileSync(path.join(out, SERVER), path.basename(zip));
        return { ok: true };
      },
      health: async (bin: string) => {
        const built = readFileSync(bin, "utf8");
        log.push(`health ${built}`);
        return unhealthy.some((u) => built.includes(u))
          ? { ok: false, reason: "it did not start" }
          : { ok: true };
      },
      diskFree: () => 50 * 1024 ** 3,
      now: () => 1_800_000_000_000 + (clock += 1000),
    },
  };
}
const amdFacts = gpuPc({
  vendor: "amd",
  name: "AMD Radeon RX 7800 XT",
  vramGb: 16,
  integrated: false,
});

describe("installPinnedLlama: the optional build comes after the base build started", () => {
  it("by default only the base build (vulkan) is installed", async () => {
    const f = fakeDeps();
    const out = await engines.installPinnedLlama(dir, { facts: amdFacts, pin: fakePin }, f.deps);
    expect(out).toMatchObject({ ok: true, backend: "vulkan" });
    expect(out.optional).toBeUndefined();
    expect(f.log.filter((l) => l.startsWith("download"))).toEqual([
      "download llama-b12774-bin-win-vulkan-x64.zip",
    ]);
  });

  it("optional: true adds ROCm beside Vulkan, SHA-256 checked and health-checked, and ROCm becomes the build in use", async () => {
    const f = fakeDeps();
    const out = await engines.installPinnedLlama(
      dir,
      { facts: amdFacts, pin: fakePin, optional: true },
      f.deps,
    );
    expect(out).toMatchObject({ ok: true, backend: "vulkan" });
    expect(out.optional).toEqual([{ backend: "rocm", ok: true, variant: "rocm-10.0" }]);
    expect(f.log.filter((l) => l.startsWith("health"))).toEqual([
      "health llama-b12774-bin-win-vulkan-x64.zip",
      "health llama-b12774-bin-win-rocm-10.0-x64.zip",
    ]);
    expect(llama.installedBackend(dir)).toBe("rocm");
  });

  it("a ROCm build that fails its health check is removed with its reason; the Vulkan build stays in use", async () => {
    const f = fakeDeps(["rocm"]);
    const out = await engines.installPinnedLlama(
      dir,
      { facts: amdFacts, pin: fakePin, optional: ["rocm"] },
      f.deps,
    );
    expect(out.ok).toBe(true);
    expect(out.optional).toEqual([
      { backend: "rocm", ok: false, reason: expect.stringContaining("it did not start") },
    ]);
    expect(llama.installedBackend(dir)).toBe("vulkan");
  });

  it("a failed base build skips the optional ones", async () => {
    const f = fakeDeps(["vulkan", "cpu"]);
    const out = await engines.installPinnedLlama(
      dir,
      { facts: amdFacts, pin: fakePin, optional: true },
      f.deps,
    );
    expect(out.ok).toBe(false);
    expect(f.log.some((l) => l.includes("rocm"))).toBe(false);
  });
});

describe("installPinnedLlama with no release handed in: the newest one is resolved at run time", () => {
  it("lists the zips of the resolved release and installs the build this PC chose from them", async () => {
    const f = fakeDeps();
    const asked: string[] = [];
    const resolveLatest = async (
      id: string,
      sources: Array<{ kind: string; allowPrerelease?: boolean }>,
    ) => {
      asked.push(`${id}:${sources[0]!.kind}:${sources[0]!.allowPrerelease}`);
      return { ok: true, version: "12774", tag: "b12774", assets: fakePin.assets };
    };
    const out = await engines.installPinnedLlama(
      dir,
      { facts: amdFacts },
      { ...f.deps, resolveLatest },
    );
    expect(out.ok).toBe(true);
    expect(asked).toEqual(["llama.cpp:github-releases:true"]);
    expect(f.log).toContain("download llama-b12774-bin-win-vulkan-x64.zip");
  });

  it("says so plainly when no release could be resolved and none is stored", async () => {
    const f = fakeDeps();
    const resolveLatest = async () => ({ ok: false });
    const out = await engines.installPinnedLlama(
      dir,
      { facts: amdFacts },
      { ...f.deps, resolveLatest },
    );
    if (!engines.llamaFullPin())
      expect(out).toMatchObject({ ok: false, error: expect.stringContaining("resolved") });
  });
});

describe("a bigger AMD or Intel card beside a small NVIDIA card", () => {
  const mixed = (otherGb: number, vendor = "amd") => ({
    gpus: [
      { vendor, name: "big card", vramGb: otherGb, integrated: false },
      {
        vendor: "nvidia",
        name: "RTX 3050",
        vramGb: 4,
        driver: "610.88",
        computeCap: 8.6,
        integrated: false,
      },
    ],
    driverVersion: "610.88",
    cudaReady: true,
    vulkan: true,
    cpu: { avx2: true },
    cuda: { driverCuda: "13.0" },
  });
  it("puts Vulkan first (it drives the bigger card), CUDA stays the next step, the CPU build last", () => {
    for (const vendor of ["amd", "intel"]) {
      const chain = llama.backendChain(mixed(24, vendor)).chain;
      expect(chain.map((s: { backend: string }) => s.backend)).toEqual(["vulkan", "cuda", "cpu"]);
      expect(chain[0].reason).toMatch(
        /has more video memory than the NVIDIA card \(4 GB\); Vulkan is used first/,
      );
      expect(llama.nextStep(chain, "vulkan")?.backend).toBe("cuda");
    }
  });
  it("keeps CUDA first when the NVIDIA card is the bigger one", () => {
    expect(llama.backendChain(mixed(2)).chain.map((s: { backend: string }) => s.backend)).toEqual([
      "cuda",
      "vulkan",
      "cpu",
    ]);
  });
});
