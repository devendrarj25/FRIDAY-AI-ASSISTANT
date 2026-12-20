import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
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
const engines = require_(path.join(root, "electron/engine-install.cjs"));
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));
const runners = require_(path.join(root, "config/local-runners.json"));

const python = process.env["FRIDAY_PYTHON"] || "python3";
const server = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const TAG = "b1";
const BASE = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}`;

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-llama-setup-"));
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

/** A small pinned release: every zip a real build could ask for, as a stand-in with the real names. */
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
/** A downloader that keeps the real contract: a url source lands at `<dir>/<modelId>/<file name>`. */
function fetcher(bodies: Map<string, Buffer>) {
  const asked: string[] = [];
  const fetchModel = async (job: Job) => {
    const name = path.basename(job.sources[0]!.url);
    asked.push(name);
    const target = path.join(job.dir, job.modelId, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bodies.get(name) ?? Buffer.from("missing"));
    return { ok: true, path: target, bytes: bodies.get(name)?.length ?? 0 };
  };
  return { fetchModel, asked };
}

type Facts = Record<string, unknown>;
const pc = (over: Facts = {}): Facts => ({
  gpus: [],
  vulkan: false,
  cudaReady: false,
  cpu: { avx2: true },
  cuda: { driverCuda: null },
  ...over,
});
const nvidia = (cc: number, driverCuda = "13.0", vram = 6): Facts =>
  pc({
    gpus: [{ vendor: "nvidia", name: "card", vramGb: vram, computeCap: cc, integrated: false }],
    gpuVendor: "nvidia",
    vramFreeGb: 1,
    cudaReady: true,
    cuda: { driverCuda },
  });

async function install(dir: string, facts: Facts | undefined, over: Record<string, unknown> = {}) {
  const rel = release();
  const f = fetcher(rel.bodies);
  const lines: string[] = [];
  const out = await prefetch.installLlamaEngine(dir, {
    facts,
    fetchModel: f.fetchModel,
    log: (l: string) => lines.push(l),
    env: { FRIDAY_PYTHON: python },
    board: false,
    llama: { pin: rel.pin, health: async () => ({ ok: true }), ...over },
  });
  return { out, asked: f.asked, text: lines.join("\n"), rel };
}

describe("the zip setup downloads is where setup looks for it", () => {
  it("every url job's ready path is exactly what the downloader writes: <dir>/<modelId>/<file name>", () => {
    // The resolver's stored answer for the newest release; config holds no tag, address or digest of it.
    const cpuZip = release().pin.assets[0]!;
    const record = {
      ok: true,
      tag: TAG,
      url: cpuZip.url,
      sha256: cpuZip.sha256,
      size: cpuZip.bytes,
      assetName: cpuZip.name,
    };
    const jobs = prefetch.prefetchPlan(
      "C:/friday",
      { CI: "", FRIDAY_AUTO_INSTALL: "1", FRIDAY_PREFETCH_LLAMACPP: "1" },
      "win32",
      { ollama: false, pins: { llamacpp: record } },
    );
    // Pinned file names (the wake word's model) are renamed on purpose; the two installers are not.
    const urlJobs = jobs.filter((j: { id: string }) =>
      ["llamacpp-runtime", "ollama-setup"].includes(j.id),
    );
    expect(urlJobs.map((j: { id: string }) => j.id)).toContain("llamacpp-runtime");
    for (const j of urlJobs) {
      const url = new URL(j.job.sources[0].url).pathname;
      expect(path.normalize(j.ready), j.id).toBe(
        path.normalize(path.join(j.job.dir, j.job.modelId, path.basename(url))),
      );
    }
    const zip = jobs.find((j: { id: string }) => j.id === "llamacpp-runtime");
    expect(path.basename(zip.ready)).toBe(`llama-${TAG}-bin-win-cpu-x64.zip`);
    expect(zip.job.sources[0]).toMatchObject({ url: record.url, sha256: record.sha256 });
  });

  it("a download that follows the real contract ends installed, with no 'zip is not on disk'", async () => {
    const dir = temp();
    const { out, text } = await install(dir, pc());
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    expect(llama.installed(dir)).toBe(true);
    expect(text).not.toMatch(/not on disk/);
  });
});

describe("setup installs the build of this PC, not only the plan for it", () => {
  it("a CPU-only PC gets the one CPU zip and downloads nothing else", async () => {
    const dir = temp();
    const { out, asked, text } = await install(dir, pc());
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    expect(asked).toEqual([`llama-${TAG}-bin-win-cpu-x64.zip`]);
    expect(text).toMatch(/ok +llama\.cpp b1 installed: cpu build/);
  });

  it("no facts (the probe failed) is the CPU build, never a guess at a GPU", async () => {
    const dir = temp();
    const { out, asked } = await install(dir, undefined);
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    expect(asked.some((n) => /cuda|vulkan/.test(n))).toBe(false);
  });

  it("an NVIDIA card with CUDA 13 gets the 13.5 build with its cudart zip, sizes named first, SHA-256 verified", async () => {
    const dir = temp();
    const { out, asked, text, rel } = await install(dir, nvidia(7.5));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
    expect(asked.sort()).toEqual(
      [`llama-${TAG}-bin-win-cuda-13.5-x64.zip`, "cudart-llama-bin-win-cuda-13.5-x64.zip"].sort(),
    );
    const folder = path.join(llama.engineDir(dir), `${TAG}-cuda-13.5`);
    expect(existsSync(path.join(folder, server))).toBe(true);
    expect(existsSync(path.join(folder, "cudart64_13.dll"))).toBe(true);
    const marker = JSON.parse(readFileSync(path.join(folder, ".friday-engine.json"), "utf8"));
    expect(marker).toMatchObject({ backend: "cuda", variant: "cuda-13.5", pinnedRelease: true });
    expect(marker.files.map((f: { sha256: string }) => f.sha256).sort()).toEqual(
      rel.pin.assets
        .filter((a: { name: string }) => /13\.5/.test(a.name))
        .map((a: { sha256: string }) => a.sha256)
        .sort(),
    );
    // the sizes of both zips come before the first download, and each download says it was verified
    const sizes = text.search(
      /cuda build cuda-13\.5: llama-b1-bin-win-cuda-13\.5-x64\.zip .* \+ cudart/,
    );
    expect(sizes).toBeGreaterThanOrEqual(0);
    expect(sizes).toBeLessThan(text.indexOf("downloaded "));
    expect(text).not.toMatch(/downloading |unpacking |checking that/);
    expect(text).toMatch(
      /downloaded cudart-llama-bin-win-cuda-13\.5-x64\.zip .* SHA-256 [0-9a-f]{12} verified/,
    );
    // both zips are dropped once the build started: the marker records every file the cudart zip unpacked with its
    // SHA-256, so the next update copies them from this folder by the cudart asset name (no 426 MB zip kept to go stale)
    const kept = existsSync(path.join(dir, "runtime", "installers", "llama.cpp"))
      ? readdirSync(path.join(dir, "runtime", "installers", "llama.cpp"))
      : [];
    expect(kept.filter((n) => n.endsWith(".zip"))).toEqual([]);
    const cudart = rel.pin.assets.find(
      (a: { name: string }) => a.name === "cudart-llama-bin-win-cuda-13.5-x64.zip",
    );
    expect(cudart?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(marker.runtime).toEqual([
      {
        name: "cudart-llama-bin-win-cuda-13.5-x64.zip",
        sha256: cudart?.sha256,
        files: [
          {
            name: "cudart64_13.dll",
            sha256: createHash("sha256")
              .update(readFileSync(path.join(folder, "cudart64_13.dll")))
              .digest("hex"),
            bytes: 1,
          },
        ],
      },
    ]);
  });

  it("compute capability 6.1 (Pascal) with a CUDA 13 driver gets the CUDA 12.4 build only", async () => {
    const dir = temp();
    const { out, asked } = await install(dir, nvidia(6.1, "13.0"));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
    expect(asked.some((n) => /13\.5/.test(n))).toBe(false);
    expect(asked.sort()).toEqual(
      [`llama-${TAG}-bin-win-cuda-12.4-x64.zip`, "cudart-llama-bin-win-cuda-12.4-x64.zip"].sort(),
    );
    expect(existsSync(path.join(llama.engineDir(dir), `${TAG}-cuda-12.4`))).toBe(true);
  });

  it("the free video memory never decides: 1 GB free of a 6 GB card still installs CUDA", async () => {
    const dir = temp();
    const { out } = await install(dir, nvidia(7.5, "12.9", 6));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
  });

  it("a CUDA build that does not start is removed and the next step down is installed, one calm line", async () => {
    const dir = temp();
    const facts = { ...nvidia(7.5), vulkan: true };
    const { out, text } = await install(dir, facts, {
      health: async (bin: string) =>
        /cuda/.test(bin)
          ? { ok: false, reason: "it could not start (exit status 0xc0000135)" }
          : { ok: true },
    });
    expect(out).toMatchObject({ ok: true, backend: "vulkan" });
    expect(text).toMatch(/llama\.cpp: the cuda build was not used \(it could not start/);
    expect(readdirSync(llama.engineDir(dir)).some((n) => /cuda|staging/.test(n))).toBe(false);
    expect(text).toMatch(/ok +llama\.cpp b1 installed: vulkan build/);
  });

  it("an update restricted to one backend (`only`) never steps down and never touches another build", async () => {
    const dir = temp();
    const rel = release();
    const f = fetcher(rel.bodies);
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts: { ...nvidia(7.5), vulkan: true },
      backend: "cuda",
      only: "cuda",
      fetchModel: f.fetchModel,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: {
        pin: rel.pin,
        health: async (bin: string) =>
          /cuda/.test(bin) ? { ok: false, reason: "no" } : { ok: true },
      },
    });
    expect(out.ok).toBe(false);
    // Only the CUDA zips were asked for: no Vulkan or CPU download, no other build installed.
    expect(f.asked.every((name: string) => /cuda/.test(name))).toBe(true);
    expect(llama.installed(dir)).toBe(false);
  });

  it("an update of the CPU build in use (`keepCurrent` with `only: cpu`) installs the newer CPU build", async () => {
    const dir = temp();
    const rel = release();
    const f = fetcher(rel.bodies);
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts: pc(),
      backend: "cpu",
      only: "cpu",
      keepCurrent: "cpu",
      fetchModel: f.fetchModel,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: rel.pin, health: async () => ({ ok: true }) },
    });
    // keepCurrent drops the CPU step only when the chain is not already held to one backend: the CPU zip is installed
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    expect(f.asked).toEqual([`llama-${TAG}-bin-win-cpu-x64.zip`]);
    expect(lines.join("\n")).not.toMatch(/stays in use/);
  });

  it("every step failing ends on the CPU zip, and a PC where even that fails says so once", async () => {
    const dir = temp();
    const stepped = await install(dir, nvidia(7.5), {
      health: async (bin: string) =>
        /cuda/.test(bin) ? { ok: false, reason: "no" } : { ok: true },
    });
    expect(stepped.out).toMatchObject({ ok: true, backend: "cpu" });
    const none = temp();
    const bad = await install(none, nvidia(7.5), {
      health: async () => ({ ok: false, reason: "no" }),
    });
    expect(bad.out.ok).toBe(false);
    expect(bad.text.match(/was not installed/g)).toHaveLength(1);
    expect(llama.installed(none)).toBe(false);
  });

  it("the plan's first step is the first step setup runs: a plan that chose CPU never downloads CUDA", async () => {
    const dir = temp();
    const rel = release();
    const f = fetcher(rel.bodies);
    const out = await prefetch.installLlamaEngine(dir, {
      facts: nvidia(7.5),
      backend: "cpu",
      fetchModel: f.fetchModel,
      log: () => undefined,
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: rel.pin, health: async () => ({ ok: true }) },
    });
    expect(out).toMatchObject({ ok: true, backend: "cpu" });
    expect(f.asked).toEqual([`llama-${TAG}-bin-win-cpu-x64.zip`]);
  });

  it("the CPU zip the pool already fetched is reused, not downloaded twice", async () => {
    const dir = temp();
    const rel = release();
    const name = `llama-${TAG}-bin-win-cpu-x64.zip`;
    const pooled = path.join(dir, "runtime", "installers", "llamacpp", name);
    mkdirSync(path.dirname(pooled), { recursive: true });
    writeFileSync(pooled, rel.bodies.get(name)!);
    const f = fetcher(rel.bodies);
    const out = await prefetch.installLlamaEngine(dir, {
      facts: pc(),
      fetchModel: f.fetchModel,
      log: () => undefined,
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: rel.pin, health: async () => ({ ok: true }) },
    });
    expect(out.ok).toBe(true);
    expect(f.asked).toEqual([]);
  });

  it("a release zip with no SHA-256 is refused before anything is downloaded", async () => {
    const dir = temp();
    const rel = release();
    const bare = {
      ...rel.pin,
      assets: rel.pin.assets.map((a) => ({ ...a, sha256: "" })),
    };
    const f = fetcher(rel.bodies);
    const out = await engines.installPinnedLlama(
      dir,
      { facts: pc(), pin: bare },
      {
        download: async () => f.asked.push("x"),
        extract: async () => ({ ok: true }),
        health: async () => ({ ok: true }),
      },
    );
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/SHA-256/);
    expect(f.asked).toEqual([]);
  });
});

/**
 * The newest official release as GitHub lists it: one bNNNN release with every Windows zip of the tag, each with the
 * digest the release publishes. Nothing is pinned in the config: setup reads this at run time.
 */
const LIVE_TAG = "b13040";
const LIVE_ZIPS = [
  `llama-${LIVE_TAG}-bin-win-cpu-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-cpu-arm64.zip`,
  `llama-${LIVE_TAG}-bin-win-vulkan-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-vulkan-arm64.zip`,
  `llama-${LIVE_TAG}-bin-win-cuda-12.4-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-cuda-13.5-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-cuda-13.5-arm64.zip`,
  `llama-${LIVE_TAG}-bin-win-rocm-10.0-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-sycl-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-openvino-2026.4.1-x64.zip`,
  `llama-${LIVE_TAG}-bin-win-opencl-adreno-arm64.zip`,
  "cudart-llama-bin-win-cuda-12.4-x64.zip",
  "cudart-llama-bin-win-cuda-13.5-x64.zip",
  "cudart-llama-bin-win-cuda-13.5-arm64.zip",
];
const liveSha = (name: string) => createHash("sha256").update(name).digest("hex");
const liveFetch = async (url: string) => {
  const ok = url.includes("/ggml-org/llama.cpp/releases?per_page=30");
  const body = [
    {
      tag_name: LIVE_TAG,
      draft: false,
      prerelease: true,
      assets: LIVE_ZIPS.map((name) => ({
        name,
        browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${LIVE_TAG}/${name}`,
        size: 5_000_000,
        state: "uploaded",
        digest: `sha256:${liveSha(name)}`,
      })),
    },
  ];
  return {
    ok,
    status: ok ? 200 : 503,
    url: "",
    headers: { get: () => null },
    text: async () => (ok ? JSON.stringify(body) : ""),
  };
};

describe("the newest release carries every zip the chain can ask for", () => {
  it("nothing is pinned: with no earlier resolve stored there is no stored answer to read", () => {
    expect(engines.llamaPin()).toBeNull();
    expect(engines.llamaFullPin()).toBeNull();
    const cpu = runners.runners.find((r: { id: string }) => r.id === "llamacpp").release;
    expect(cpu).toMatchObject({ tag: null, url: null, bytes: null, sha256: null });
  });

  it("the resolved release names the CPU zip and the other 13 Windows zips of the tag with their digests", async () => {
    const pin = await engines.resolvedLlamaPin({ fetchImpl: liveFetch });
    expect(pin.tag).toBe(LIVE_TAG);
    const names = pin.assets.map((a: { name: string }) => a.name);
    expect(names).toContain(`llama-${LIVE_TAG}-bin-win-cpu-x64.zip`);
    for (const part of [
      "cpu-arm64",
      "cuda-12.4-x64",
      "cuda-13.5-x64",
      "vulkan-x64",
      "vulkan-arm64",
      "rocm-10.0-x64",
      "sycl-x64",
      "openvino-2026.4.1-x64",
      "opencl-adreno-arm64",
      "cuda-13.5-arm64",
    ])
      expect(
        names.some((n: string) => n.includes(part)),
        part,
      ).toBe(true);
    expect(names).toHaveLength(14);
    // cudart: CUDA 12.4 x64, CUDA 13.5 x64 and CUDA 13.5 arm64, each beside its build
    expect(names.filter((n: string) => n.startsWith("cudart-"))).toHaveLength(3);
    for (const a of pin.assets) {
      expect(a.sha256).toBe(liveSha(a.name));
      expect(a.url).toMatch(
        new RegExp(`^https://github\\.com/ggml-org/llama\\.cpp/releases/download/${pin.tag}/`),
      );
      expect(a.bytes).toBeGreaterThan(1_000_000);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it("a release that publishes no digest for a zip leaves that zip out of the pin", async () => {
    const noDigest = async (url: string) => {
      const got = await liveFetch(url);
      const list = JSON.parse(await got.text());
      delete list[0].assets[0].digest;
      return { ...got, text: async () => JSON.stringify(list) };
    };
    const pin = await engines.resolvedLlamaPin({ fetchImpl: noDigest });
    const names = pin.assets.map((a: { name: string }) => a.name);
    expect(names).not.toContain(LIVE_ZIPS[0]);
    expect(names).toHaveLength(13);
  });

  it("every step of the chain finds its zips in the release, and the CUDA ones come as a pair", async () => {
    const pin = await engines.resolvedLlamaPin({ fetchImpl: liveFetch });
    const step = (e: Record<string, unknown>) => llama.planAssets(e, pin.assets);
    expect(step({ backend: "cpu", variant: "cpu" })).toMatchObject({ ok: true, variant: "cpu" });
    expect(step({ backend: "cpu", variant: "cpu", arch: "arm64" })).toMatchObject({
      ok: true,
      variant: "cpu-arm64",
    });
    expect(step({ backend: "vulkan", variant: "vulkan" }).ok).toBe(true);
    expect(step({ backend: "rocm", variant: "rocm" })).toMatchObject({
      ok: true,
      variant: "rocm-10.0",
    });
    const c13 = step({ backend: "cuda", variant: "cuda", driverCuda: 13 });
    expect(c13).toMatchObject({ ok: true, variant: "cuda-13.5" });
    expect(c13.zips).toHaveLength(2);
    const c12 = step({ backend: "cuda", variant: "cuda", driverCuda: 12.99, maxMajor: 12 });
    expect(c12).toMatchObject({ ok: true, variant: "cuda-12.4" });
    expect(c12.zips).toHaveLength(2);
  });
});

describe("the CUDA step follows the driver, and each fallback line names its own reason", () => {
  /** A card whose nvidia-smi printed no "CUDA Version:" line: only the display-driver number is known. */
  const driverOnly = (driver: string): Facts =>
    pc({
      gpus: [
        { vendor: "nvidia", name: "card", vramGb: 6, computeCap: 7.5, integrated: false, driver },
      ],
      gpuVendor: "nvidia",
      driverVersion: driver,
      cudaReady: true,
      cuda: { driverCuda: null },
    });

  it("driver 610.88 with no CUDA line installs the 13.5 build and its cudart zip, never a blind CUDA 12", async () => {
    const { out, asked } = await install(temp(), driverOnly("610.88"));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
    expect([...asked].sort()).toEqual(
      [`llama-${TAG}-bin-win-cuda-13.5-x64.zip`, "cudart-llama-bin-win-cuda-13.5-x64.zip"].sort(),
    );
  });

  it("driver 560.94 with no CUDA line installs the 12.4 build and its cudart zip", async () => {
    const { out, asked } = await install(temp(), driverOnly("560.94"));
    expect(out).toMatchObject({ ok: true, backend: "cuda" });
    expect([...asked].sort()).toEqual(
      [`llama-${TAG}-bin-win-cuda-12.4-x64.zip`, "cudart-llama-bin-win-cuda-12.4-x64.zip"].sort(),
    );
  });

  it("a kept CPU build with a CUDA plan failure prints the CUDA reason, not the skipped Vulkan step's", async () => {
    const dir = temp();
    const rel = release();
    const noCuda = {
      ...rel.pin,
      assets: rel.pin.assets.filter((a: { name: string }) => !/cuda/i.test(a.name)),
    };
    const f = fetcher(rel.bodies);
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts: driverOnly("610.88"),
      backend: "cuda",
      keepCurrent: "cpu",
      fetchModel: f.fetchModel,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: noCuda, health: async () => ({ ok: true }) },
    });
    expect(out).toMatchObject({ ok: false, kept: true });
    const note = lines.find((l) => /the cuda build was not installed/.test(l)) ?? "";
    expect(note).toMatch(/no CUDA build up to CUDA 13 with its cudart zip/);
    expect(note).not.toMatch(/Vulkan/i);
    expect(note).toMatch(/the cpu build stays in use/);
  });

  it("stepReason picks the failed step's own reason before another step's skip, and the skip when it is all there is", () => {
    const attempts = [
      { backend: "vulkan", ok: false, stage: "skipped", reason: "no Vulkan driver was found" },
      { backend: "cuda", ok: false, stage: "plan", reason: "no CUDA build in this release" },
    ];
    expect(prefetch.stepReason(attempts, "cuda")).toBe("no CUDA build in this release");
    expect(prefetch.stepReason(attempts, "vulkan")).toBe("no Vulkan driver was found");
    expect(prefetch.stepReason(attempts, undefined)).toBe("no CUDA build in this release");
    expect(prefetch.stepReason([], "cuda")).toBeUndefined();
  });

  describe("only a step that was tried and failed is stepped down; a pre-skipped backend is not applicable", () => {
    /** The chain run by the engine installer itself, with a download that writes the pinned body. */
    async function chain(facts: Facts, health: (bin: string) => Promise<Facts>) {
      const rel = release();
      const out = await engines.installPinnedLlama(
        temp(),
        { facts, pin: rel.pin },
        {
          download: async (_url: string, dest: string) => {
            const body = rel.bodies.get(path.basename(dest)) ?? Buffer.from("x");
            mkdirSync(path.dirname(dest), { recursive: true });
            writeFileSync(dest, body);
            return { ok: true, path: dest, bytes: body.length };
          },
          extract: async (zip: string, dest: string) => {
            mkdirSync(dest, { recursive: true });
            if (!/cudart/.test(path.basename(zip))) writeFileSync(path.join(dest, server), "x");
            return { ok: true };
          },
          health,
        },
      );
      return out;
    }
    // CUDA first, Vulkan has no driver here: the same shape as the owner PC
    const owner = (): Facts => ({ ...nvidia(7.5), vulkan: false });

    it("a clean CUDA install steps down from nothing and a Vulkan skip below it is not reported at all", async () => {
      const out = await chain(owner(), async () => ({ ok: true }));
      expect(out).toMatchObject({ ok: true, backend: "cuda", steppedDown: [], notApplicable: [] });
      // the raw record still keeps the skip with its stage
      expect(out.fellBack.map((f: { backend: string }) => f.backend)).toContain("vulkan");
    });

    it("a CUDA build that fails its health check is stepped down with its own reason; the Vulkan skip stays not applicable", async () => {
      const out = await chain(owner(), async (bin: string) =>
        /cuda/.test(bin) ? { ok: false, reason: "it did not answer" } : { ok: true },
      );
      expect(out).toMatchObject({ ok: true, backend: "cpu" });
      expect(out.steppedDown).toEqual([
        { backend: "cuda", stage: "health", reason: "it did not answer" },
      ]);
      expect(out.notApplicable).toEqual([
        expect.objectContaining({ backend: "vulkan", stage: "skipped" }),
      ]);
    });

    it("a CUDA skip above a Vulkan winner is not applicable, never a step-down", async () => {
      const out = await chain(
        { ...pc(), vulkan: true, gpus: [{ vendor: "intel", vramGb: 2 }] },
        async () => ({
          ok: true,
        }),
      );
      expect(out).toMatchObject({ ok: true, backend: "vulkan", steppedDown: [] });
      // CUDA (no NVIDIA card) and the optional SYCL step (an Intel card with 2 GB) are skipped, each with its own reason
      expect(out.notApplicable.map((f: { backend: string }) => f.backend)).toEqual([
        "cuda",
        "sycl",
      ]);
      expect(out.notApplicable[1].reason).toMatch(/2 GB.*6 GB is needed for SYCL/);
    });
  });

  it("a llama.cpp row names github.com as its host, a Hugging Face repo huggingface.co", () => {
    const zip = [{ kind: "url", url: `${BASE}/llama-${TAG}-bin-win-cpu-x64.zip` }];
    expect(prefetch.sourceHostName(zip, "llama.cpp")).toBe("github.com");
    expect(prefetch.sourceHostName([{ kind: "hf-repo", repo: "org/model" }], "base")).toBe(
      "huggingface.co",
    );
    expect(prefetch.sourceHostName([], "llama.cpp")).toBe("github.com");
    expect(prefetch.sourceHostName(undefined, "base")).toBe("huggingface.co");
  });
});

describe("a newest release without its CUDA pair walks back to the newest one that has it", () => {
  const NEWEST = "b2";
  const cpuName = `llama-${NEWEST}-bin-win-cpu-x64.zip`;
  /** The newest release holds the CPU zip only; `older` holds the releases below it, the full b1 set by default. */
  function walkBack(older?: unknown[]) {
    const rel = release();
    const body = zipOf({ [server]: "cpu2", "ggml-cpu.dll": "x" });
    rel.bodies.set(cpuName, body);
    const newest = {
      kind: "pinned",
      version: "2",
      tag: NEWEST,
      assets: [
        {
          name: cpuName,
          url: `https://github.com/ggml-org/llama.cpp/releases/download/${NEWEST}/${cpuName}`,
          bytes: body.length,
          sha256: sha(body),
        },
      ],
      ...(older === undefined
        ? { older: [{ version: "1", tag: TAG, assets: rel.pin.assets }] }
        : older.length
          ? { older }
          : {}),
    };
    return { rel, pin: newest };
  }
  const run = async (dir: string, facts: Facts, w: ReturnType<typeof walkBack>) => {
    const f = fetcher(w.rel.bodies);
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts,
      fetchModel: f.fetchModel,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: w.pin, health: async () => ({ ok: true }) },
    });
    return { out, asked: f.asked, text: lines.join("\n") };
  };

  it("an NVIDIA PC installs the CUDA pair of the release below, names it, and records the newest tag in the marker", async () => {
    const dir = temp();
    const { out, asked, text } = await run(dir, nvidia(7.5), walkBack());
    expect(out).toMatchObject({ ok: true, backend: "cuda", tag: TAG, newestTag: NEWEST });
    expect([...asked].sort()).toEqual(
      [`llama-${TAG}-bin-win-cuda-13.5-x64.zip`, "cudart-llama-bin-win-cuda-13.5-x64.zip"].sort(),
    );
    expect(text).toMatch(/the newest release b2 has no cuda build for this PC; using b1/);
    expect(text).toMatch(/ok +llama\.cpp b1 installed: cuda build \(cuda-13\.5\)/);
    const marker = JSON.parse(
      readFileSync(
        path.join(llama.engineDir(dir), `${TAG}-cuda-13.5`, ".friday-engine.json"),
        "utf8",
      ),
    );
    expect(marker).toMatchObject({ tag: TAG, version: "1", newestTag: NEWEST, backend: "cuda" });
  });

  it("a second run on the same folder reuses that build and downloads nothing", async () => {
    const dir = temp();
    await run(dir, nvidia(7.5), walkBack());
    const again = await run(dir, nvidia(7.5), walkBack());
    expect(again.out).toMatchObject({ ok: true, backend: "cuda" });
    expect(again.asked).toEqual([]);
  });

  it("no release below has a pair: the CPU zip of the newest release stays, with the reason and the count of releases looked at", async () => {
    const dir = temp();
    const w = walkBack();
    const cpuOnly = w.rel.pin.assets.filter((a: { name: string }) =>
      /win-cpu-x64\.zip$/.test(a.name),
    );
    const { out, asked, text } = await run(
      dir,
      nvidia(7.5),
      walkBack([{ version: "1", tag: TAG, assets: cpuOnly }]),
    );
    expect(out).toMatchObject({ ok: true, backend: "cpu", tag: NEWEST });
    expect(out.newestTag).toBeUndefined();
    expect(asked).toEqual([cpuName]);
    expect(text).toMatch(/no CUDA build up to CUDA 13 with its cudart zip/);
    expect(text).toMatch(/none of the 1 releases before b2/);
  });

  it("the list is bounded: a pair only at the eleventh release below is not used", async () => {
    const dir = temp();
    const w = walkBack();
    const cpuOnly = w.rel.pin.assets.filter((a: { name: string }) =>
      /win-cpu-x64\.zip$/.test(a.name),
    );
    const filler = Array.from({ length: engines.WALK_BACK_LIMIT }, (_, i) => ({
      version: String(100 + i),
      tag: `b${100 + i}`,
      assets: cpuOnly,
    }));
    const beyond = walkBack([...filler, { version: "1", tag: TAG, assets: w.rel.pin.assets }]);
    const { out, text } = await run(dir, nvidia(7.5), beyond);
    expect(out).toMatchObject({ ok: true, backend: "cpu", tag: NEWEST });
    expect(text).toMatch(/none of the 10 releases before b2/);
  });

  it("a pin without older releases behaves as before: the CPU zip, with the plain CUDA reason", async () => {
    const dir = temp();
    const { out, text } = await run(dir, nvidia(7.5), walkBack([]));
    expect(out).toMatchObject({ ok: true, backend: "cpu", tag: NEWEST });
    expect(text).toMatch(/no CUDA build up to CUDA 13/);
    expect(text).not.toMatch(/none of the/);
  });

  it("a Vulkan PC (AMD) whose newest release has no Vulkan zip installs the Vulkan zip of the release below and names it", async () => {
    const dir = temp();
    const amd = pc({
      vulkan: true,
      gpus: [{ vendor: "amd", name: "card", vramGb: 8, integrated: false }],
      gpuVendor: "amd",
    });
    const { out, asked, text } = await run(dir, amd, walkBack());
    expect(out).toMatchObject({ ok: true, backend: "vulkan", tag: TAG, newestTag: NEWEST });
    expect(asked).toEqual([`llama-${TAG}-bin-win-vulkan-x64.zip`]);
    expect(text).toMatch(/the newest release b2 has no vulkan build for this PC; using b1/);
    expect(text).not.toMatch(/this release has no Vulkan build/);
  });

  it("the CPU step never walks back: a CPU-only PC keeps the newest release", async () => {
    const dir = temp();
    const { out, asked, text } = await run(dir, pc(), walkBack());
    expect(out).toMatchObject({ ok: true, backend: "cpu", tag: NEWEST });
    expect(asked).toEqual([cpuName]);
    expect(text).not.toMatch(/has no cpu build/);
  });

  it("a newest release that has a CUDA pair is used as it is, with no walk-back", async () => {
    const dir = temp();
    const rel = release();
    const w = {
      rel,
      pin: { ...rel.pin, older: [{ version: "0", tag: "b0", assets: rel.pin.assets }] },
    };
    const { out, asked, text } = await run(dir, nvidia(7.5), w);
    expect(out).toMatchObject({ ok: true, backend: "cuda", tag: TAG });
    expect(out.newestTag).toBeUndefined();
    expect(asked.some((n) => /b0/.test(n))).toBe(false);
    expect(text).not.toMatch(/has no cuda build for this PC/);
  });
});

describe("a zip whose size the source did not list never shows 0 MB", () => {
  /** A CPU zip of about 2 MB on disk (stored, not compressed) listed with no size, as the release pages list it. */
  function unsized() {
    const dir = temp();
    const file = path.join(dir, "z.zip");
    execFileSync(python, [
      "-I",
      "-c",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(sys.argv[2],'cpu')\nz.writestr('ggml-cpu.dll','x')\nz.writestr('pad.bin',b'x'*2000000)\nz.close()",
      file,
      server,
    ]);
    const body = readFileSync(file);
    const name = `llama-${TAG}-bin-win-cpu-x64.zip`;
    const bodies = new Map<string, Buffer>([[name, body]]);
    const pin = {
      kind: "pinned",
      version: "1",
      tag: TAG,
      assets: [{ name, url: `${BASE}/${name}`, bytes: 0, sha256: sha(body) }],
    };
    return { bodies, pin, name, size: body.length };
  }

  it("the plan line leaves the size out and the downloaded line names the size of the file on disk", async () => {
    const dir = temp();
    const rel = unsized();
    const f = fetcher(rel.bodies);
    const lines: string[] = [];
    const out = await prefetch.installLlamaEngine(dir, {
      facts: pc(),
      fetchModel: f.fetchModel,
      log: (l: string) => lines.push(l),
      env: { FRIDAY_PYTHON: python },
      board: false,
      llama: { pin: rel.pin, health: async () => ({ ok: true }) },
    });
    const text = lines.join("\n");
    expect(out).toMatchObject({ ok: true, backend: "cpu", tag: TAG });
    expect(text).not.toMatch(/ 0 MB/);
    expect(text).toMatch(new RegExp(`build [^:]+: ${rel.name.replace(/\./g, "\\.")}$`, "m"));
    expect(text).toMatch(
      new RegExp(
        `downloaded ${rel.name.replace(/\./g, "\\.")} ${Math.round(rel.size / 1e6)} MB in `,
      ),
    );
  });

  it("a listed size is still named, a tiny file in kB, never 0 MB", async () => {
    const dir = temp();
    const { text } = await install(dir, pc());
    expect(text).not.toMatch(/ 0 MB/);
    expect(text).toMatch(/cpu build [^:]+: llama-b1-bin-win-cpu-x64\.zip \d+ kB$/m);
  });
});
