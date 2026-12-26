/**
 * The CUDA 13 libraries bundle and the GPU health check (electron/engine-install.cjs). The ONNX Runtime GPU
 * wheel of PyPI is built for CUDA 13, so it needs the CUDA 13 libraries, not the CUDA 12 ones that ctranslate2 keeps
 * using. Drivers 576-579 get a CUDA 12 ONNX Runtime set, older drivers DirectML. The health check builds a real
 * session on a tiny Identity graph and must see CUDAExecutionProvider first; the wheel pins are the PyPI digests.
 * Linux evidence only: the real CUDA DLL names and a real GPU session are unverified on Windows.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const engines = require_(path.join(root, "electron/engine-install.cjs"));

type Asset = { name: string; bytes: number; sha256: string };
const pins = engines.PINNED_WHEELS as Record<
  string,
  { version: string | null; dist?: string; pinnedOnly?: boolean; assets: Asset[] }
>;
const bundles = engines.PIP_BUNDLES as Record<
  string,
  {
    parts: Array<{ dist: string; pin?: string; pythonSpecific: boolean }>;
    conflicts: string[];
    requires?: string[];
    verifyImport: string;
  }
>;

// A PyPI answer as a fixture (win_amd64 wheels): the versions and digests are the ones the source returned when this was
// written, but nothing in the code holds them: the bundle plan takes whatever the source answers at run time.
const CU13 = {
  "nvidia-cuda-runtime": [
    "13.5.37",
    "f225d3fa5ea6bfbb58fc4979ef72375cbe661d9107f0d8a4ff22cc151525e4a9",
  ],
  "nvidia-cuda-nvrtc": [
    "13.5.37",
    "e8e6c10b251385707ae3abd7b4ee118de6736fd7678d0f0f4eab4d759f679c21",
  ],
  "nvidia-nvjitlink": [
    "13.5.37",
    "4465d4e8f2212118220b580c82523c5654f93a62906bd51d29d79bdfc12376c1",
  ],
  "nvidia-cufft": ["12.5.0.14", "78e7585159ecf37d73af1ce43a5dea7fd3360e1af71cde08f070c07966a336bc"],
  "nvidia-curand": [
    "10.4.5.25",
    "f6a02a70f5b9715235df31a164a4bf3237a45be1600a5f435f5e4a0d8682eb22",
  ],
  "nvidia-cublas": [
    "13.10.0.20",
    "c310b749eea855b88fafb906de08d6819b87216c6711640771764fea5dcd8546",
  ],
  "nvidia-cudnn-cu13": [
    "9.28.1.4",
    "73d874c6bd8a1c75ca040228f77c4e163efe9bab3b65bd85914e2b7334ac68ee",
  ],
} as const;

describe("the cuda13-libs bundle", () => {
  it("holds the seven CUDA 13 libraries, none pinned: PyPI is asked for each", () => {
    const bundle = bundles["cuda13-libs"]!;
    expect(bundle.parts.map((p) => p.dist).sort()).toEqual(Object.keys(CU13).sort());
    for (const part of bundle.parts) {
      expect(part.pythonSpecific).toBe(false);
      expect(pins[part.dist]!.version).toBeNull();
      expect(pins[part.dist]!.assets).toEqual([]);
      expect(engines.wheelSources(part.dist)[0]).toMatchObject({
        kind: "pypi-wheel",
        name: part.dist,
        platform: "win_amd64",
      });
    }
    expect(bundle.conflicts).toEqual([]);
  });

  it("plans one hashed requirement line per library", () => {
    const bundle = bundles["cuda13-libs"]!;
    const resolved = Object.fromEntries(
      bundle.parts.map((p) => {
        const [version, sha] = CU13[p.dist as keyof typeof CU13];
        const name = `${p.dist.replace(/-/g, "_")}-${version}-py3-none-win_amd64.whl`;
        return [p.dist, { ok: true, version, assets: [{ name, bytes: 5_000_000, sha256: sha }] }];
      }),
    );
    const plan = engines.planWheels(bundle, resolved);
    expect(plan.ok).toBe(true);
    expect(plan.lines).toHaveLength(7);
    expect(plan.lines).toContain(
      `nvidia-cublas==13.10.0.20 --hash=sha256:${CU13["nvidia-cublas"][1]}`,
    );
  });

  it("leaves cuda-libs (CUDA 12, for ctranslate2) exactly as it was", () => {
    const bundle = bundles["cuda-libs"]!;
    expect(bundle.parts.map((p) => p.dist)).toEqual(["nvidia-cublas-cu12", "nvidia-cudnn-cu12"]);
    expect(pins["nvidia-cublas-cu12"]!.version).toBeNull();
    expect(pins["nvidia-cudnn-cu12"]!.version).toBeNull();
    expect(bundle.verifyImport).toBe("import nvidia.cublas, nvidia.cudnn");
  });
});

describe("the ONNX Runtime GPU sets", () => {
  it("ort-gpu (the PyPI build, for CUDA 13) requires cuda13-libs", () => {
    expect(bundles["ort-gpu"]!.requires).toEqual(["cuda13-libs"]);
    expect(pins["onnxruntime-gpu"]!.version).toBeNull();
  });

  // The CUDA 12 feed answer as a fixture (a PEP 691 index of the feed): nothing in the code holds the version or digest.
  const FEED_CP312 = "5f49c44689894650990e4c8a857d2edafc276fbd79bba57ceb224bd18d25d491";
  const feedAnswer = {
    ok: true,
    version: "1.29.0",
    assets: [
      {
        name: "onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl",
        bytes: 349_000_000,
        sha256: FEED_CP312,
        url: "https://aiinfra.pkgs.visualstudio.com/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f/pypi/download/onnxruntime-gpu/1.29/onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl",
      },
    ],
  };

  it("ort-gpu-cu12 reads the CUDA 12 feed (no typed version) and requires cuda-libs plus the extra CUDA 12 libraries", () => {
    const bundle = bundles["ort-gpu-cu12"]!;
    expect(bundle.parts).toEqual([
      { dist: "onnxruntime-gpu", pin: "onnxruntime-gpu-cu12", pythonSpecific: true },
    ]);
    expect(bundle.requires).toEqual(["cuda-libs", "cuda12-ort-libs"]);
    expect(bundle.conflicts.sort()).toEqual(["onnxruntime", "onnxruntime-directml"]);
    const pin = pins["onnxruntime-gpu-cu12"]!;
    expect(pin.version).toBeNull();
    expect(pin.assets).toEqual([]);
    expect(pin.dist).toBe("onnxruntime-gpu");
    expect(pin.pinnedOnly).toBeUndefined();
  });

  it("the cu12 plan installs the name onnxruntime-gpu at the feed's version with the feed's cp312 hash", () => {
    const bundle = bundles["ort-gpu-cu12"]!;
    const plan = engines.planWheels(
      bundle,
      { "onnxruntime-gpu-cu12": feedAnswer },
      { pyTag: "cp312" },
    );
    expect(plan.ok).toBe(true);
    expect(plan.lines).toEqual([`onnxruntime-gpu==1.29.0 --hash=sha256:${FEED_CP312}`]);
    expect(plan.wheels[0].dist).toBe("onnxruntime-gpu");
    expect(plan.wheels[0].url).toMatch(/^https:\/\/aiinfra\.pkgs\.visualstudio\.com\//);
    // No answer under the pin key means no plan (the bundle never falls back to the PyPI build of the same name).
    const wrongKey = engines.planWheels(
      bundle,
      { "onnxruntime-gpu": feedAnswer },
      { pyTag: "cp312" },
    );
    expect(wrongKey.ok).toBe(false);
  });

  it("cuda12-ort-libs adds cuFFT, cuRAND, the runtime, NVRTC and nvJitLink of CUDA 12.9", () => {
    const bundle = bundles["cuda12-ort-libs"]!;
    expect(bundle.parts.map((p) => p.dist).sort()).toEqual([
      "nvidia-cuda-nvrtc-cu12",
      "nvidia-cuda-runtime-cu12",
      "nvidia-cufft-cu12",
      "nvidia-curand-cu12",
      "nvidia-nvjitlink-cu12",
    ]);
    for (const part of bundle.parts) expect(pins[part.dist]!.assets, part.dist).toEqual([]);
    expect(bundle.requires).toEqual(["cuda-libs"]);
  });

  it("no wheel is written down any more: every version, size and digest comes from a source at run time", () => {
    const written = Object.entries(pins).filter(([, pin]) => pin.assets.length > 0);
    expect(written.map(([name]) => name)).toEqual([]);
    expect(Object.keys(pins)).toContain("onnxruntime-gpu-cu12");
  });

  it("wheelSources reads the official CUDA 12 feed (two hosts) for the feed wheel, and PyPI for the rest", () => {
    const sources = engines.wheelSources("onnxruntime-gpu-cu12") as Array<{
      kind: string;
      url: string;
      name: string;
      platform: string;
    }>;
    expect(sources.map((s) => s.kind)).toEqual(["pypi-index-json", "pypi-index-json"]);
    expect(sources.map((s) => new URL(s.url).host)).toEqual([
      "aiinfra.pkgs.visualstudio.com",
      "pkgs.dev.azure.com",
    ]);
    for (const s of sources) {
      expect(s).toMatchObject({ name: "onnxruntime-gpu", platform: "win_amd64" });
      expect(s.url).toMatch(/\/_packaging\/onnxruntime-cuda-12\/pypi\/simple\/onnxruntime-gpu\/$/);
    }
    expect(engines.wheelSources("onnxruntime-gpu-cu12", { python: "cp313" })[0]).toMatchObject({
      python: "cp313",
    });
    expect(engines.wheelSources("nvidia-cublas").map((s: { kind: string }) => s.kind)).toEqual([
      "pypi-wheel",
      "pypi-simple",
    ]);
    // The CUDA 13 build of the same project name still comes from PyPI.
    expect(engines.wheelSources("onnxruntime-gpu")[0]).toMatchObject({ kind: "pypi-wheel" });
  });
});

describe("gpuStackFor: the driver picks the stack", () => {
  const pick = (driver: unknown) => engines.gpuStackFor(driver);
  it("one CUDA family per environment, the ear's: no two sets of a stack write the same files", () => {
    expect(engines.SPEECH_CUDA_FAMILY).toBe(12);
    for (const driver of ["576.02", "580.00", "596.36", "621.47"]) {
      const names = new Set(
        ["cuda-libs", ...pick(driver).bundles].flatMap((id: string) =>
          engines.PIP_BUNDLES[id].parts.map((p: { dist: string }) => p.dist),
        ),
      );
      expect([...names].filter((n) => /cudnn/.test(String(n)))).toEqual(["nvidia-cudnn-cu12"]);
    }
  });
  it("the day the ear runs on CUDA 13, 580 and above: CUDA 13 libraries then the PyPI ORT", () => {
    for (const driver of ["580.00", "581.15", "596.36", 590, "580"]) {
      expect(engines.gpuStackFor(driver, null, { family: 13 })).toMatchObject({
        tier: "cuda13",
        bundles: ["cuda13-libs", "ort-gpu"],
      });
    }
  });
  it("576 and above: the CUDA 12 set with the CUDA 12 ORT feed build", () => {
    for (const driver of ["576.02", "579.99", 578, "580.00", "621.47"]) {
      expect(pick(driver)).toMatchObject({
        tier: "cuda12",
        bundles: ["cuda-libs", "cuda12-ort-libs", "ort-gpu-cu12"],
      });
    }
  });
  it("below 576, unknown or unreadable: DirectML, no CUDA libraries", () => {
    for (const driver of ["575.99", "552.22", "", null, undefined, "garbage", NaN]) {
      expect(pick(driver)).toMatchObject({ tier: "directml", bundles: ["ort-directml"] });
    }
  });
  it("a card below compute capability 7.5 (Maxwell, Pascal, Volta) never gets CUDA 13, whatever the driver", () => {
    for (const cap of [5.2, 6.1, 7.0, "6.1"])
      expect(engines.gpuStackFor("581.57", cap, { family: 13 })).toMatchObject({
        tier: "cuda12",
        bundles: ["cuda-libs", "cuda12-ort-libs", "ort-gpu-cu12"],
      });
    expect(engines.gpuStackFor("575.00", 6.1).tier).toBe("directml");
    for (const cap of [7.5, 8.6, 12.0, null, undefined])
      expect(engines.gpuStackFor("581.57", cap, { family: 13 }).tier).toBe("cuda13");
  });
  it("names the floors and every bundle it returns exists", () => {
    expect(engines.CUDA13_DRIVER_FLOOR).toBe(580);
    expect(engines.CUDA12_DRIVER_FLOOR).toBe(576);
    for (const driver of ["600", "578", "500"]) {
      for (const id of pick(driver).bundles) expect(bundles[id], id).toBeTruthy();
    }
  });
});

describe("the GPU health check", () => {
  it("is the verification of both GPU ORT sets", () => {
    expect(bundles["ort-gpu"]!.verifyImport).toBe(engines.GPU_HEALTH_PROBE);
    expect(bundles["ort-gpu-cu12"]!.verifyImport).toBe(engines.GPU_HEALTH_PROBE);
  });

  it("preloads the DLLs, builds a real session and requires CUDAExecutionProvider first", () => {
    const code = String(engines.GPU_HEALTH_PROBE);
    expect(code).toMatch(/preload_dlls/);
    expect(code).toMatch(/InferenceSession\(/);
    expect(code).toMatch(
      /providers=\[['"]CUDAExecutionProvider['"],\s*['"]CPUExecutionProvider['"]\]/,
    );
    expect(code).toMatch(/get_providers\(\)\[0\]\s*==\s*['"]CUDAExecutionProvider['"]/);
    expect(code).toMatch(/else 3\)/);
  });

  // A fake onnxruntime module drives the probe's real Python code on any machine that has python3.
  const python = ["python3", "python"].find(
    (exe) => spawnSync(exe, ["-c", "pass"], { encoding: "utf8" }).status === 0,
  );
  const run = (module: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ortfake-"));
    try {
      mkdirSync(path.join(dir, "onnxruntime"));
      writeFileSync(path.join(dir, "onnxruntime", "__init__.py"), module);
      return spawnSync(python!, ["-c", engines.GPU_HEALTH_PROBE], {
        encoding: "utf8",
        cwd: dir,
        env: { PATH: process.env["PATH"] ?? "", PYTHONPATH: dir },
      }).status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const fake = (providers: string, extra = "") => `
class InferenceSession:
    def __init__(self, model, providers=None):
        assert isinstance(model, (bytes, bytearray)) and model[:2] == b"\\x08\\x08"
        assert providers == ["CUDAExecutionProvider", "CPUExecutionProvider"]
    def get_providers(self):
        return ${providers}
${extra}
`;

  it.runIf(Boolean(python))("passes (exit 0) when CUDAExecutionProvider comes first", () => {
    expect(run(fake('["CUDAExecutionProvider", "CPUExecutionProvider"]'))).toBe(0);
  });
  it.runIf(Boolean(python))("exits 3 when ORT quietly fell back to the CPU", () => {
    expect(run(fake('["CPUExecutionProvider"]'))).toBe(3);
  });
  it.runIf(Boolean(python))("exits 3 when CUDA is listed behind the CPU", () => {
    expect(run(fake('["CPUExecutionProvider", "CUDAExecutionProvider"]'))).toBe(3);
  });
  it.runIf(Boolean(python))(
    "calls preload_dlls when the build has it, and still passes without it",
    () => {
      const marker = `
def preload_dlls():
    raise SystemExit(7)
`;
      expect(run(fake('["CUDAExecutionProvider"]', marker))).toBe(7);
    },
  );
  it.runIf(Boolean(python))("fails (not 0) when the session cannot be built", () => {
    const broken = `
class InferenceSession:
    def __init__(self, model, providers=None):
        raise RuntimeError("cublas64_13.dll missing")
`;
    expect(run(broken)).not.toBe(0);
  });

  // The Identity graph is a real ONNX model: real ONNX Runtime must accept it on the CPU where it is installed.
  const hasOrt =
    Boolean(python) &&
    spawnSync(python!, ["-c", "import onnxruntime"], { encoding: "utf8" }).status === 0;
  it.runIf(hasOrt)("the embedded Identity graph loads in a real ONNX Runtime session", () => {
    const code = String(engines.GPU_HEALTH_PROBE).replace(
      /providers=\[['"]CUDAExecutionProvider['"],\s*['"]CPUExecutionProvider['"]\]/,
      "providers=['CPUExecutionProvider']",
    );
    const out = spawnSync(
      python!,
      ["-c", code.replace("== 'CUDAExecutionProvider'", "== 'CPUExecutionProvider'")],
      {
        encoding: "utf8",
      },
    );
    expect(out.status).toBe(0);
  });
});

describe("stable-diffusion.cpp asset names follow the current release", () => {
  const asset = (name: string) => ({
    name,
    url: `https://example.invalid/${name}`,
    sha256: "a".repeat(64),
  });
  it("takes the single cpu-x64 zip of a current release (no avx2 or noavx zips any more)", () => {
    const list = [asset("sd-master-d68f288-bin-win-cpu-x64.zip")];
    for (const variant of ["avx512", "avx2", "plain", "cpu"]) {
      const plan = engines.sdPlan({ backend: "cpu", variant }, list);
      expect(plan.ok, variant).toBe(true);
      expect(plan.zips[0].name).toBe("sd-master-d68f288-bin-win-cpu-x64.zip");
    }
  });
  it("still prefers the avx build of an older release, and keeps the cuda12 pair", () => {
    const old = [
      asset("sd-master-abc1234-bin-win-avx2-x64.zip"),
      asset("sd-master-abc1234-bin-win-cpu-x64.zip"),
    ];
    expect(engines.sdPlan({ backend: "cpu", variant: "avx2" }, old).zips[0].name).toMatch(/avx2/);
    const cuda = engines.sdPlan({ backend: "cuda", variant: "cuda12" }, [
      asset("sd-master-d68f288-bin-win-cuda12-x64.zip"),
      asset("cudart-sd-bin-win-cu12-x64.zip"),
    ]);
    expect(cuda.ok).toBe(true);
    expect(cuda.zips.map((z: { name: string }) => z.name)).toEqual([
      "sd-master-d68f288-bin-win-cuda12-x64.zip",
      "cudart-sd-bin-win-cu12-x64.zip",
    ]);
  });
  it("refuses a chain entry that is not cuda, vulkan or cpu, and any arm64 entry", () => {
    const list = [
      asset("sd-master-d68f288-bin-win-cpu-x64.zip"),
      asset("sd-master-d68f288-bin-win-cuda12-x64.zip"),
      asset("sd-master-d68f288-bin-win-vulkan-x64.zip"),
    ];
    for (const entry of [
      { backend: "rocm", variant: "rocm" },
      { backend: "sycl", variant: "sycl" },
      { backend: "openvino", variant: "openvino" },
      { backend: "cpu", variant: "cpu", arch: "arm64" },
      { backend: "vulkan", variant: "vulkan", arch: "arm64" },
      { backend: "cuda", variant: "cuda-13.5", arch: "arm64" },
    ]) {
      const plan = engines.sdPlan(entry, list);
      expect(plan.ok, JSON.stringify(entry)).toBe(false);
      expect(plan.reason).toMatch(/stable-diffusion\.cpp/);
    }
    for (const entry of [
      { backend: "cpu", variant: "cpu", arch: "x64" },
      { backend: "vulkan", variant: "vulkan" },
      { backend: "cuda", variant: "cuda-13.5" },
    ]) {
      expect(engines.sdPlan(entry, list).ok, JSON.stringify(entry)).toBe(true);
    }
  });
  it("the llama.cpp live-source pattern already matches the current cpu-x64 name", () => {
    const [live] = engines.ENGINES["llama.cpp"].sources;
    const pattern = new RegExp(String(live.asset).replace("{tag}", "b12619"), "i");
    expect(pattern.test("llama-b12619-bin-win-cpu-x64.zip")).toBe(true);
    expect(pattern.test("llama-b12619-bin-win-cuda-13.5-x64.zip")).toBe(false);
    expect(pattern.test("llama-b12620-bin-win-cpu-x64.zip")).toBe(false);
  });
});
