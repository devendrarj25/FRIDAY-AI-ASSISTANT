import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));

const python = process.env["FRIDAY_PYTHON"] || "python3";
const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const TAG = "b1";
const BASE = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}`;

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-llama-mismatch-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function zipOf(entries: Record<string, string>): Buffer {
  const dir = temp();
  const file = path.join(dir, "z.zip");
  execFileSync(python, [
    "-I",
    "-c",
    "import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n,b in json.loads(sys.argv[2]).items(): z.writestr(n,b)\nz.close()",
    file,
    JSON.stringify(entries),
  ]);
  return readFileSync(file);
}
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

function release() {
  const names: Record<string, Record<string, string>> = {
    [`llama-${TAG}-bin-win-cpu-x64.zip`]: { [server]: "cpu", "ggml-cpu.dll": "x" },
    [`llama-${TAG}-bin-win-vulkan-x64.zip`]: { [server]: "vk", "ggml-vulkan.dll": "x" },
    [`llama-${TAG}-bin-win-cuda-12.4-x64.zip`]: { [server]: "cuda12", "ggml-cuda.dll": "x" },
    "cudart-llama-bin-win-cuda-12.4-x64.zip": { "cudart64_12.dll": "x" },
    [`llama-${TAG}-bin-win-cuda-13.5-x64.zip`]: { [server]: "cuda13", "ggml-cuda.dll": "x" },
    "cudart-llama-bin-win-cuda-13.5-x64.zip": { "cudart64_13.dll": "x" },
  };
  const bodies = new Map<string, Buffer>();
  const assets = Object.entries(names).map(([name, entries]) => {
    const body = zipOf(entries);
    bodies.set(name, body);
    return { name, url: `${BASE}/${name}`, bytes: body.length, sha256: sha(body) };
  });
  return { bodies, pin: { kind: "pinned", version: "1", tag: TAG, assets } };
}

type Job = { modelId: string; dir: string; sources: { url: string }[] };

/** The real downloader contract: a url source lands at `<dir>/<modelId>/<file name>`. */
function fetcher(bodies: Map<string, Buffer>, opts: { failPool?: boolean } = {}) {
  const asked: string[] = [];
  const download = async (job: Job) => {
    const name = path.basename(job.sources[0]!.url);
    asked.push(`${job.modelId}:${name}`);
    if (opts.failPool && job.modelId === "llamacpp") return { ok: false, error: "no route" };
    if (job.modelId !== "llama.cpp") return { ok: true, bytes: 1 };
    const target = path.join(job.dir, job.modelId, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bodies.get(name) ?? Buffer.from("missing"));
    return { ok: true, path: target, bytes: bodies.get(name)?.length ?? 0 };
  };
  return { download, asked };
}

/** A build an earlier setup or the Install Manager left: a folder, a server and the engine marker. */
function installedBuild(dir: string, backend: string, over: Record<string, unknown> = {}) {
  const folder = path.join(llama.engineDir(dir), `${TAG}-${backend}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, server), `old-${backend}`);
  writeFileSync(
    path.join(folder, ".friday-engine.json"),
    JSON.stringify({
      id: "llama.cpp",
      tag: TAG,
      version: "1",
      backend,
      variant: backend,
      installedAt: 1000,
      ...over,
    }),
  );
  return folder;
}

const cpuPc = {
  vramGb: null,
  vramFreeGb: null,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
};
const nvidiaPc = {
  vramGb: 6,
  vramFreeGb: 4,
  gpuVendor: "nvidia",
  gpuName: "card",
  gpus: [{ vendor: "nvidia", name: "card", vramGb: 6, computeCap: 7.5, integrated: false }],
  cudaReady: true,
  vulkan: false,
  cuda: { driverCuda: "13.0", cublas12: null, cudnn9: null, runtimeFilesFound: null },
};

async function setup(
  dir: string,
  pc: Record<string, unknown>,
  over: {
    failPool?: boolean;
    optIn?: boolean;
    health?: (bin: string) => Promise<Record<string, unknown>>;
  } = {},
) {
  const rel = release();
  const f = fetcher(rel.bodies, over.failPool ? { failPool: true } : {});
  const lines: string[] = [];
  const rows = await prefetch.prefetch(dir, {
    env: {
      CI: "",
      GITHUB_ACTIONS: "",
      FRIDAY_PREFETCH: "1",
      FRIDAY_PREFETCH_MOONSHINE: "0",
      FRIDAY_PREFETCH_TTS: "0",
      FRIDAY_PREFETCH_OLLAMA: "0",
      FRIDAY_AUTO_INSTALL: "1",
      FRIDAY_MODEL_FRESHNESS: "0",
      FRIDAY_SETUP_UPDATE: "0",
      FRIDAY_GPU_FINGERPRINT: "test-gpu",
      FRIDAY_PYTHON: python,
      // the owner's opt-in keeps the engines job in the list even when the plan says the build is present
      ...(over.optIn ? { FRIDAY_PREFETCH_LLAMACPP: "1" } : {}),
    },
    platform: "win32",
    totalGb: 16,
    policyRoot: dir,
    log: (line: string) => lines.push(line),
    phases: ["engines"],
    quietPlan: true,
    latest: async () => null,
    probe: {
      totalRamGb: 16,
      freeRamGb: 8,
      cpuThreads: 8,
      gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
    },
    facts: {
      ramGb: 16,
      ramFreeGb: 8,
      diskFreeGb: 200,
      cpuClass: "mid",
      cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
      network: { online: true, metered: false },
      power: { batteryPresent: false, onAc: true },
      health: { level: "ok", reasons: [] },
      ...pc,
    },
    installedModels: [],
    core: false,
    download: f.download,
    // The release the resolver answered: setup plans its CPU zip from it and installs the chosen build from the same pin.
    llamaPin: rel.pin,
    llama: { pin: rel.pin, health: over.health || (async () => ({ ok: true })) },
  });
  return { rows, text: lines.join("\n"), asked: f.asked, lines };
}

const folders = (dir: string) =>
  existsSync(llama.engineDir(dir)) ? readdirSync(llama.engineDir(dir)).sort() : [];

describe("installedBackend reads the engine marker of the build in use", () => {
  it("is the marker's backend, null with no marker, with nothing installed or with an unhealthy build", () => {
    const dir = temp();
    expect(llama.installedBackend(dir)).toBeNull();
    installedBuild(dir, "cpu");
    expect(llama.installedBackend(dir)).toBe("cpu");
    const bare = temp();
    const plain = path.join(llama.engineDir(bare), "mine");
    mkdirSync(plain, { recursive: true });
    writeFileSync(path.join(plain, server), "x");
    expect(llama.installedBackend(bare)).toBeNull();
    const broken = temp();
    installedBuild(broken, "cuda", { healthy: false });
    expect(llama.installedBackend(broken)).toBeNull();
  });
});

describe("a CPU build already on a GPU PC does not stop the build the plan chose", () => {
  it("installed cpu, planned cuda: the CUDA build is installed and becomes the build in use, the CPU one stays as the fallback", async () => {
    const dir = temp();
    installedBuild(dir, "cpu");
    const { text, asked } = await setup(dir, nvidiaPc);
    expect(asked.some((n) => /llama\.cpp:llama-b1-bin-win-cuda-13\.5/.test(n))).toBe(true);
    expect(llama.installedBackend(dir)).toBe("cuda");
    expect(folders(dir)).toContain(`${TAG}-cpu`);
    expect(text).toMatch(/ok +llama\.cpp b1 installed: cuda build/);
    expect(text).not.toMatch(/already installed/);
  });

  it("installed cuda, planned cuda: nothing is downloaded and one 'already installed' line is printed", async () => {
    const dir = temp();
    installedBuild(dir, "cuda");
    const { text, asked } = await setup(dir, nvidiaPc, { optIn: true });
    expect(asked.filter((n) => n.startsWith("llama.cpp:"))).toEqual([]);
    expect(text.match(/llama\.cpp already installed/g)).toHaveLength(1);
    expect(llama.installedBackend(dir)).toBe("cuda");
  });

  it("the CUDA install fails its health check: the CPU build stays in use and healthy, one calm line, no CPU reinstall", async () => {
    const dir = temp();
    const cpu = installedBuild(dir, "cpu");
    const { text, rows, asked } = await setup(dir, nvidiaPc, {
      health: async (bin: string) =>
        /cuda/.test(bin) ? { ok: false, reason: "it could not start" } : { ok: true },
    });
    expect(llama.installedBackend(dir)).toBe("cpu");
    expect(llama.findServer(dir)?.startsWith(cpu)).toBe(true);
    expect(readFileSync(path.join(cpu, server), "utf8")).toBe("old-cpu");
    expect(folders(dir).some((n) => /staging|cuda/.test(n))).toBe(false);
    expect(text.match(/llama\.cpp: the cuda build was not installed/g)).toHaveLength(1);
    expect(text).toMatch(/the cpu build stays in use/);
    expect(asked.some((n) => /cpu-x64/.test(n))).toBe(false);
    expect(rows.find((r: { id: string }) => r.id === "llamacpp-runtime")).toMatchObject({
      ok: true,
    });
  });

  it("the pooled CPU zip failing does not stop the GPU install", async () => {
    const dir = temp();
    installedBuild(dir, "cpu");
    const { asked } = await setup(dir, nvidiaPc, { failPool: true });
    expect(asked.some((n) => /llama\.cpp:llama-b1-bin-win-cuda-13\.5/.test(n))).toBe(true);
    expect(llama.installedBackend(dir)).toBe("cuda");
  });

  it("nothing installed and the pooled CPU zip failing: the GPU build is still installed", async () => {
    const dir = temp();
    const { asked, rows } = await setup(dir, nvidiaPc, { failPool: true });
    expect(asked.some((n) => /llama\.cpp:llama-b1-bin-win-cuda-13\.5/.test(n))).toBe(true);
    expect(llama.installedBackend(dir)).toBe("cuda");
    expect(rows.find((r: { id: string }) => r.id === "llamacpp-runtime")).toMatchObject({
      ok: true,
    });
  });

  it("a build with no marker (the owner's own) is left alone", async () => {
    const dir = temp();
    const own = path.join(llama.engineDir(dir), "mine");
    mkdirSync(own, { recursive: true });
    writeFileSync(path.join(own, server), "mine");
    const { asked, text } = await setup(dir, nvidiaPc, { optIn: true });
    expect(asked.filter((n) => n.startsWith("llama.cpp:"))).toEqual([]);
    expect(text).toMatch(/llama\.cpp already installed/);
  });

  it("a CPU-only PC never asks for a GPU asset, installed or not", async () => {
    for (const have of [false, true]) {
      const dir = temp();
      if (have) installedBuild(dir, "cpu");
      const { asked } = await setup(dir, cpuPc);
      expect(asked.some((n) => /cuda|vulkan|rocm/.test(n))).toBe(false);
      expect(llama.installedBackend(dir)).toBe("cpu");
    }
  });

  it("the plan says install cuda while only a CPU build is installed", async () => {
    const dir = temp();
    installedBuild(dir, "cpu");
    const made = await prefetch.thisPcPlan(dir, {
      env: { FRIDAY_GPU_FINGERPRINT: "test-gpu" },
      facts: {
        ramGb: 16,
        ramFreeGb: 8,
        diskFreeGb: 200,
        cpuClass: "mid",
        cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
        network: { online: true, metered: false },
        power: { batteryPresent: false, onAc: true },
        health: { level: "ok", reasons: [] },
        ...nvidiaPc,
      },
      installedModels: [],
    });
    expect(made.plan.llama).toMatchObject({ action: "install", install: { backend: "cuda" } });
    const cuda = temp();
    installedBuild(cuda, "cuda");
    const again = await prefetch.thisPcPlan(cuda, {
      env: { FRIDAY_GPU_FINGERPRINT: "test-gpu" },
      facts: { ...made.facts, ...nvidiaPc },
      installedModels: [],
    });
    expect(again.plan.llama.action).toBe("present");
  });
});
