/**
 * The GPU library bundles (CUDA 13 for ONNX Runtime, the CUDA 12 extras, the CUDA 12 speech libraries) count as present
 * when every distribution the pip bundle names is installed: one check (engine-install bundleInstalled) that the plan
 * (prefetch-models gpuLibsOnDisk) and the GPU-library executor share, so a bundle pip installed is never planned or
 * installed again because a DLL name inside it is not the one guessed. Temp folders only: no Python, no pip, no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const engines = req(path.join(repo, "electron/engine-install.cjs"));
const models = req(path.join(repo, "scripts/prefetch-models.cjs"));

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

/** A venv whose site-packages holds a `.dist-info` folder for each `name-version`; returns `{ python, site }`. */
function venv(dists: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-gpu-dists-"));
  dirs.push(dir);
  const site = path.join(dir, "Lib", "site-packages");
  mkdirSync(site, { recursive: true });
  for (const dist of dists) {
    const info = path.join(site, `${dist}.dist-info`);
    mkdirSync(info, { recursive: true });
    writeFileSync(path.join(info, "METADATA"), "Metadata-Version: 2.1\n");
  }
  return { python: path.join(dir, "Scripts", "python.exe"), site };
}

const CUDA13 = [
  "nvidia_cuda_runtime-13.0.96",
  "nvidia_cuda_nvrtc-13.0.88",
  "nvidia_nvjitlink-13.0.88",
  "nvidia_cufft-12.0.0.61",
  "nvidia_curand-10.4.0.35",
  "nvidia_cublas-13.1.0.3",
  "nvidia_cudnn_cu13-9.13.0.50",
];

describe("bundleInstalled reads the installed distributions of a pip bundle", () => {
  it("is true only when every distribution the bundle names is installed (names normalised as pip does)", () => {
    const all = venv(CUDA13);
    expect(engines.bundleInstalled("cuda13-libs", [all.site])).toBe(true);
    const half = venv(CUDA13.slice(0, 3));
    expect(engines.bundleInstalled("cuda13-libs", [half.site])).toBe(false);
    // cuda12 distributions never stand in for the CUDA 13 ones
    const cu12 = venv([
      "nvidia_cuda_runtime_cu12-12.9.79",
      "nvidia_cuda_nvrtc_cu12-12.9.86",
      "nvidia_nvjitlink_cu12-12.9.86",
      "nvidia_cufft_cu12-11.4.1.4",
      "nvidia_curand_cu12-10.3.10.19",
    ]);
    expect(engines.bundleInstalled("cuda13-libs", [cu12.site])).toBe(false);
    expect(engines.bundleInstalled("cuda12-ort-libs", [cu12.site])).toBe(true);
  });

  it("an unknown bundle, no folders, or an unreadable folder is never present", () => {
    const all = venv(CUDA13);
    expect(engines.bundleInstalled("no-such-bundle", [all.site])).toBe(false);
    expect(engines.bundleInstalled("cuda13-libs", [])).toBe(false);
    expect(engines.bundleInstalled("cuda13-libs", [path.join(all.site, "missing")])).toBe(false);
    expect(engines.installedDists([all.site]).has("nvidia-cudnn-cu13")).toBe(true);
  });
});

describe("the plan reads the same check (gpuLibsOnDisk)", () => {
  it("a CUDA 13 bundle pip installed is present even when no cudart64_13 DLL name matches", () => {
    const { python } = venv(CUDA13);
    expect(models.gpuLibsOnDisk({}, { python })).toEqual({
      "cuda-libs": false,
      "cuda13-libs": true,
      "cuda12-ort-libs": false,
    });
  });

  it("the CUDA 12 speech libraries count from their two distributions as well", () => {
    const { python } = venv(["nvidia_cublas_cu12-12.9.1.4", "nvidia_cudnn_cu12-9.10.2.21"]);
    expect(models.gpuLibsOnDisk({}, { python })["cuda-libs"]).toBe(true);
    const half = venv(["nvidia_cublas_cu12-12.9.1.4"]);
    expect(models.gpuLibsOnDisk({}, { python: half.python })["cuda-libs"]).toBe(false);
  });
});
