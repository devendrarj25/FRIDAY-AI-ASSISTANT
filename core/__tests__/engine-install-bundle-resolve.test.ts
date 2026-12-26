/**
 * The wheels of a GPU bundle are read from the official source at run time (resolveBundleWheels: exact wheel file and
 * the SHA-256 the index publishes), stored, and only then planned and installed with --require-hashes. The plan's sizes
 * are the real wheel sizes, a wheel that does not exist for this PC is reported as unavailable (never promised), and the
 * "GPU build present" check asks the venv for CUDAExecutionProvider. No network and no GPU: every reader is injected.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const engines = req("../../electron/engine-install.cjs");
const plan = req("../../electron/setup-plan.cjs");

const sha = (n: number) => String(n).padStart(64, "a");
let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-bundle-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A resolver that stores what pin-resolver stores (cache/resolved.json), like the real one. */
function fakeResolver(
  table: Record<string, { name: string; size: number } | string>,
  calls: string[],
) {
  return async (id: string, opts: { root?: string }) => {
    calls.push(id);
    const hit = table[id.slice(6)];
    if (!hit) return { ok: false, reason: "no wheel", offline: false };
    if (typeof hit === "string") return { ok: false, reason: hit, offline: true };
    const file = path.join(opts.root!, "cache", "resolved.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const doc = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, "utf8"))
      : { schema: 1, entries: {} };
    doc.entries[id] = {
      result: {
        ok: true,
        version: "9.0",
        sha256: sha(calls.length),
        size: hit.size,
        assetName: hit.name,
      },
    };
    fs.writeFileSync(file, JSON.stringify(doc));
    return { ok: true };
  };
}

describe("resolveBundleWheels", () => {
  it("stores every part once, reports real sizes, and asks the resolver again each time (its run-id dedupe keeps one read per run)", async () => {
    const calls: string[] = [];
    const table = {
      "nvidia-cublas-cu12": {
        name: "nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
        size: 553162896,
      },
      "nvidia-cudnn-cu12": {
        name: "nvidia_cudnn_cu12-9.29.0.40-py3-none-win_amd64.whl",
        size: 698319054,
      },
    };
    const resolve = fakeResolver(table, calls);
    expect(engines.bundleWheelStatus("cuda-libs", { root }).state).toBe("unresolved");
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    expect(out.bundles["cuda-libs"]).toEqual({ state: "resolved", bytes: 553162896 + 698319054 });
    expect(calls.sort()).toEqual(["wheel:nvidia-cublas-cu12", "wheel:nvidia-cudnn-cu12"]);
    await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    // A stored answer is never trusted as the newest: every part is asked again (the resolver dedupes by run id).
    expect(calls).toHaveLength(4);
    // The stored answer stays the fallback when the index cannot be read.
    const offline = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      resolve: async () => ({ ok: false, offline: true }),
    });
    expect(offline.bundles["cuda-libs"].state).toBe("resolved");
    // The stored answers become the hashed requirement lines.
    const lines = engines.planWheels(
      engines.PIP_BUNDLES["cuda-libs"],
      Object.fromEntries(
        engines.PIP_BUNDLES["cuda-libs"].parts.map((p: { dist: string }) => {
          const rec = engines.wheelRecord(p.dist, { root });
          return [p.dist, { ok: true, version: rec.version, assets: rec.assets }];
        }),
      ),
    );
    expect(lines.ok).toBe(true);
    expect(lines.lines.every((l: string) => /--hash=sha256:[a-f0-9]{64}$/.test(l))).toBe(true);
  });

  it("a Python-specific wheel must match the venv tag; a missing one is recorded as unavailable with its reason", async () => {
    const calls: string[] = [];
    const resolve = fakeResolver({}, calls);
    const out = await engines.resolveBundleWheels(["ort-gpu"], { root, python: "cp314", resolve });
    expect(out.bundles["ort-gpu"].state).toBe("unavailable");
    expect(out.bundles["ort-gpu"].reason).toMatch(/no wheel/);
    expect(engines.bundleWheelStatus("ort-gpu", { root, python: "cp314" }).state).toBe(
      "unavailable",
    );
  });

  it("an unreachable PyPI records nothing: the bundle stays unresolved, not 'unavailable'", async () => {
    const resolve = fakeResolver(
      { "nvidia-cublas-cu12": "offline", "nvidia-cudnn-cu12": "offline" },
      [],
    );
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    expect(out.bundles["cuda-libs"].state).toBe("unresolved");
  });
});

describe("the plan rows tell the truth about the wheels", () => {
  const facts = () => ({
    cpu: { logicalCores: 8 },
    ramGb: 16,
    diskFreeGb: 500,
    network: { online: true },
    cudaReady: true,
    driverVersion: "610.88",
    gpus: [{ vendor: "nvidia", name: "RTX 2060", vramGb: 6, computeCap: 7.5, driver: "610.88" }],
  });
  const build = (wheelStatus: (id: string) => unknown, extra: Record<string, unknown> = {}) =>
    plan.buildSetupPlan(facts(), { root: "x", wheelStatus, installed: {}, ...extra }).packages;

  it("sizes come from the resolved wheels", () => {
    const pk = build((id) => ({
      state: "resolved",
      bytes: id === "cuda-libs" ? 1_251_482_000 : 300_000_000,
    }));
    {
      expect(pk.cudaLibs.action).toBe("install");
      expect(pk.cudaLibs.bytes).toBe(1_251_482_000);
      expect(pk.cudaLibs.reason).toMatch(/1\.3 GB\) are installed with pinned hashes/);
    }
  });

  it("an unavailable wheel is 'not available for this PC', never 'install', and the ONNX GPU build is not promised", () => {
    const pk = build((id) =>
      id === "ort-gpu-cu12" || id === "cuda12-ort-libs"
        ? { state: "unavailable", reason: "no wheel for cp314", bytes: 0 }
        : { state: "resolved", bytes: 1_000_000 },
    );
    expect(pk.ortLibs.action).toBe("skip");
    expect(pk.ortLibs.reason).toMatch(/not available for this PC/);
    expect(pk.ort.installNow).toBe("cpu");
    expect(pk.ort.reason).toMatch(/not available for this PC/);
    expect(pk.ort.reason).not.toMatch(/\(0 MB\)|\(0 GB\)/);
  });

  it("an unread PyPI is not shown as (0 GB) and says what happens", () => {
    const pk = build(() => ({ state: "unresolved", bytes: 0 }));
    expect(JSON.stringify(pk)).not.toMatch(/\(0 GB\)|\(0 MB\)/);
    expect(pk.ortLibs.action).toBe("install");
    expect(pk.ortLibs.reason).toMatch(/read from PyPI at install time/);
  });

  it("a CPU build is not 'ONNX Runtime present' when the plan wants the GPU build", () => {
    const resolved = () => ({ state: "resolved", bytes: 100_000_000 });
    const cpuOnly = build(resolved, { installed: { onnxruntime: true, onnxruntimeGpu: false } });
    expect(cpuOnly.ort.installNow).toBe("gpu");
    expect(cpuOnly.ort.action).toBe("install");
    const gpuHere = build(resolved, { installed: { onnxruntime: true, onnxruntimeGpu: true } });
    expect(gpuHere.ort.action).toBe("present");
  });
});

describe("onnxRuntimeBuild asks the venv for CUDAExecutionProvider", () => {
  const spawn = (out: unknown) => () => ({ status: 0, stdout: JSON.stringify(out) });
  it("GPU only with the onnxruntime-gpu distribution and the provider", () => {
    expect(
      engines.onnxRuntimeBuild("py", {
        spawnSync: spawn({
          dists: ["onnxruntime-gpu"],
          providers: ["CUDAExecutionProvider", "CPUExecutionProvider"],
        }),
      }),
    ).toMatchObject({ present: true, gpu: true });
    expect(
      engines.onnxRuntimeBuild("py", {
        spawnSync: spawn({ dists: ["onnxruntime"], providers: ["CPUExecutionProvider"] }),
      }),
    ).toMatchObject({ present: true, gpu: false });
    expect(engines.onnxRuntimeBuild("py", { spawnSync: () => ({ status: 1 }) }).present).toBe(
      false,
    );
  });

  it("a timeout is unreadable, not absent, and the probe waits as long as the other long Python probes", () => {
    let seen: { timeout?: number } = {};
    const slow = (_py: string, _args: string[], options: { timeout?: number }) => {
      seen = options;
      return { error: Object.assign(new Error("spawnSync py ETIMEDOUT"), { code: "ETIMEDOUT" }) };
    };
    const build = engines.onnxRuntimeBuild("py", { spawnSync: slow });
    expect(build).toMatchObject({ unreadable: true, present: false, gpu: false });
    expect(seen.timeout).toBeGreaterThanOrEqual(120000);
    // any other failure is still the plain "nothing" with no unreadable flag
    expect(engines.onnxRuntimeBuild("py", { spawnSync: () => ({ status: 1 }) }).unreadable).toBe(
      undefined,
    );
    // the callers keep what is there: the plan reads it as unknown (null), setup does not reinstall over it
    const read = (file: string) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
    expect(read("scripts/prefetch-models.cjs")).toMatch(/if \(build\.unreadable\) return null;/);
    expect(read("scripts/setup-python.cjs")).toMatch(/if \(have\.unreadable\) \{[^}]*return;/);
  });

  it("a dist-info without a Name is skipped, not a crash that reports the build absent", () => {
    const site = path.join(root, "site");
    fs.mkdirSync(path.join(site, "broken-1.0.dist-info"), { recursive: true });
    fs.writeFileSync(path.join(site, "broken-1.0.dist-info", "METADATA"), "Version: 1.0\n");
    fs.mkdirSync(path.join(site, "onnxruntime_gpu-1.0.dist-info"), { recursive: true });
    fs.writeFileSync(
      path.join(site, "onnxruntime_gpu-1.0.dist-info", "METADATA"),
      "Metadata-Version: 2.1\nName: onnxruntime-gpu\nVersion: 1.0\n",
    );
    // The real script, run by the real interpreter with the throwaway site folder on its path (-I is dropped for that).
    const run = (py: string, args: string[], opts: object) =>
      spawnSync(
        py,
        args.filter((a) => a !== "-I"),
        {
          ...opts,
          env: { ...process.env, PYTHONPATH: site },
        },
      );
    const probe = spawnSync("python3", ["-c", "pass"]);
    if (probe.status !== 0) return;
    expect(engines.onnxRuntimeBuild("python3", { spawnSync: run })).toMatchObject({
      present: true,
      gpu: false,
    });
  });
});
