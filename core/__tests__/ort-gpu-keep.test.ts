/**
 * The GPU build of ONNX Runtime stays: the CPU "ONNX Runtime" row reads Ready with only onnxruntime-gpu (or the DirectML
 * build) installed and never installs its wheel over it; the pip guard falls back to the venv's `*.dist-info` folders when
 * `pip list` does not answer and refuses an install when neither can be read; the restore fetches the GPU wheel before it
 * removes anything, never takes the CUDA 12 feed build from PyPI by name, and keeps `import onnxruntime` working when it
 * fails; the boot self-heal runs only when setup proved the GPU build on this PC. No real pip: every runner is injected.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const deps = require_(path.join(repo, "electron/kernel-deps.cjs"));
const toolchain = require_(path.join(repo, "electron/toolchain.cjs"));
const engineInstall = require_(path.join(repo, "electron/engine-install.cjs"));
const capVerify = require_(path.join(repo, "electron/capability-verify.cjs"));
const boot = require_(path.join(repo, "electron/python-bootstrap.cjs"));

type Result = { code: number; out: string; stdout?: string };

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ort-keep-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const python = { exe: "py", prefix: ["-3"], executable: "C:/FRIDAY/python.exe" };
const SHA = "c".repeat(64);
const engines = {
  PINNED_WHEELS: {
    "onnxruntime-gpu": {
      version: "1.32.0",
      assets: [{ name: "onnxruntime_gpu-1.32.0-cp313-cp313-win_amd64.whl", sha256: SHA, bytes: 1 }],
    },
  },
  WHEEL_FEEDS: {},
};
const provenLedger = (state = "verified") => ({
  readLedger: () => ({
    stale: false,
    items: { "package:onnxruntime-gpu": { state, version: "1.32.0" } },
  }),
});

/** A venv whose `pip list` answers from `venv`; `listFails` makes pip list error out. Records every call. */
function fakeVenv(
  venv: Record<string, string>,
  { listFails = false, downloadFails = false, installFails = false } = {},
) {
  const calls: string[][] = [];
  const pip = async (_exe: string, args: string[]): Promise<Result> => {
    calls.push(args);
    if (args.includes("list")) {
      if (listFails) return { code: 1, out: "pip list timed out" };
      const rows = Object.entries(venv).map(([name, version]) => ({ name, version }));
      return { code: 0, out: "", stdout: JSON.stringify(rows) };
    }
    if (args.includes("download")) return { code: downloadFails ? 1 : 0, out: "" };
    if (args.includes("uninstall")) {
      delete venv[String(args.at(-2))];
      return { code: 0, out: "" };
    }
    if (args.includes("install")) {
      if (args.includes("--no-index")) {
        if (installFails) return { code: 1, out: "ERROR" };
        venv["onnxruntime-gpu"] = "1.32.0";
      } else if (args.some((a) => /^onnxruntime(==|$)/.test(a))) venv["onnxruntime"] = "1.32.0";
      return { code: 0, out: "" };
    }
    return { code: 0, out: "" };
  };
  return { calls, pip, venv };
}

describe("the CPU ONNX Runtime row with a GPU or DirectML build installed", () => {
  const row = toolchain.toolById("ONNX Runtime");

  it("reads Ready and names the build that provides the module", async () => {
    expect(row.pipBundle).toBe("ort-cpu");
    const gpuOnly = await toolchain.detectOnnxRuntimeModule({
      freeze: new Map([["onnxruntime-gpu", "1.32.0"]]),
    });
    expect(gpuOnly).toMatchObject({
      installed: true,
      status: "Ready",
      providedBy: "onnxruntime-gpu",
      build: "GPU build",
    });
    expect(gpuOnly.note).toContain("Ready (GPU build)");
    const dml = await toolchain.detectOnnxRuntimeModule({
      freeze: new Map([["onnxruntime-directml", "1.24.4"]]),
    });
    expect(dml).toMatchObject({ status: "Ready", build: "DirectML build" });
    const cpu = await toolchain.detectOnnxRuntimeModule({
      freeze: new Map([["onnxruntime", "1.32.0"]]),
    });
    expect(cpu).toMatchObject({ installed: true, status: "Ready" });
    expect(cpu.providedBy).toBeUndefined();
    expect(await toolchain.detectOnnxRuntimeModule({ freeze: new Map() })).toMatchObject({
      installed: false,
      status: "Missing",
    });
    const probed = await toolchain.probeTool(
      row,
      new Map([["onnxruntime-gpu", "1.32.0"]]),
      "",
      root,
    );
    expect(probed).toMatchObject({
      installed: true,
      status: "Ready",
      providedBy: "onnxruntime-gpu",
    });
  });

  it("skips its install, update and repair job while the GPU build is healthy", async () => {
    const lines: string[] = [];
    for (const action of ["install", "update", "repair"]) {
      const out = await toolchain.runEngineJob(
        { tool: row, action, root },
        (event: { line?: string }) => event.line && lines.push(event.line),
        { freeze: async () => new Map([["onnxruntime-gpu", "1.32.0"]]) },
      );
      expect(out).toMatchObject({
        ok: true,
        skipped: "the GPU build provides onnxruntime",
        version: "1.32.0",
      });
    }
    expect(lines.some((line) => line.includes("the CPU build is not installed over it"))).toBe(
      true,
    );
  });

  it("puts the GPU build back when the CPU wheel already sits beside it", async () => {
    const asked: unknown[] = [];
    const kept = await toolchain.keptOnnxVariant(engineInstall.PIP_BUNDLES["ort-cpu"], {
      root,
      python,
      freeze: async () =>
        new Map([
          ["onnxruntime-gpu", "1.32.0"],
          ["onnxruntime", "1.32.0"],
        ]),
      restore: async (args: unknown) => {
        asked.push(args);
        return { restored: false };
      },
    });
    expect(kept?.skipped).toBe("the GPU build provides onnxruntime");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      before: { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }] },
    });
    // no GPU build: the job goes ahead
    expect(
      await toolchain.keptOnnxVariant(engineInstall.PIP_BUNDLES["ort-cpu"], {
        root,
        freeze: async () => new Map([["onnxruntime", "1.32.0"]]),
      }),
    ).toBeNull();
  });

  it("the pinned CPU bundle installs nothing over a GPU build unless the caller asks to switch", async () => {
    const bundle = engineInstall.PIP_BUNDLES["ort-cpu"];
    expect(bundle.keepsVariants).toBe(true);
    const ran: string[][] = [];
    const out = await engineInstall.installPinnedWheels(
      root,
      bundle,
      { wheels: [{ dist: "onnxruntime", version: "1.32.0" }] },
      python,
      {
        freeze: async () => new Map([["onnxruntime-gpu", "1.32.0"]]),
        exec: async (_exe: string, args: string[]) => {
          ran.push(args);
          return { code: 0, output: "" };
        },
      },
    );
    expect(out).toMatchObject({
      ok: true,
      skipped: "the GPU build provides onnxruntime",
      removed: [],
    });
    expect(ran).toEqual([]);
  });

  it("a capability that needs onnxruntime resolves to the installed GPU build's row", () => {
    const gpu = capVerify.resolveDependency("onnxruntime", {
      installed: new Map([["onnxruntime-gpu", "1.32.0"]]),
    });
    expect(gpu.pipDist).toBe("onnxruntime-gpu");
    expect(gpu.pipBundle).toBe("ort-gpu");
    const cu12 = capVerify.resolveDependency("onnxruntime", {
      installed: new Map([
        ["onnxruntime-gpu", "1.32.0"],
        ["nvidia-cuda-runtime-cu12", "12.9.79"],
      ]),
    });
    expect(cu12.pipBundle).toBe("ort-gpu-cu12");
    expect(
      capVerify.resolveDependency("onnxruntime", {
        installed: new Map([["onnxruntime-directml", "1.24.4"]]),
      }).pipBundle,
    ).toBe("ort-directml");
    expect(capVerify.resolveDependency("onnxruntime").pipBundle).toBe("ort-cpu");
    expect(
      capVerify.resolveDependency("ffmpeg", { installed: new Map([["onnxruntime-gpu", "1"]]) })
        ?.pipDist,
    ).not.toBe("onnxruntime-gpu");
  });
});

describe("the guard reads the venv without pip and fails closed", () => {
  it("falls back to the dist-info folder names when pip list fails", async () => {
    const venvDir = path.join(root, "venv");
    const site = path.join(venvDir, "Lib", "site-packages");
    fs.mkdirSync(path.join(site, "onnxruntime_gpu-1.32.0.dist-info"), { recursive: true });
    fs.mkdirSync(path.join(site, "numpy-2.3.0.dist-info"), { recursive: true });
    fs.mkdirSync(path.join(venvDir, "Scripts"), { recursive: true });
    const exe = path.join(venvDir, "Scripts", "python.exe");
    const venv = fakeVenv({}, { listFails: true });
    const state = await deps.installedOnnxRuntimes({ exe, prefix: [] }, venv.pip);
    expect(state.source).toBe("dist-info");
    expect(state.gpu).toEqual([{ name: "onnxruntime-gpu", version: "1.32.0" }]);
    expect(state.unreadable).toBeUndefined();
  });

  it("refuses the install when neither pip nor the folders answer, and nothing runs", async () => {
    const venv = fakeVenv({}, { listFails: true });
    const guard = await deps.guardPipInstallArgs({
      python,
      args: ["faster-whisper"],
      capture: venv.pip,
      readDistInfo: null,
    });
    expect(guard).toMatchObject({
      refuse: true,
      reason: "could not read the installed onnxruntime build",
    });
    let installed = false;
    const result = await deps.withGpuOnnxRuntimeKept({
      python,
      args: ["faster-whisper"],
      capture: venv.pip,
      run: venv.pip,
      readDistInfo: null,
      install: async () => {
        installed = true;
        return { ok: true };
      },
    });
    expect(installed).toBe(false);
    expect(result).toMatchObject({ ok: false, code: 1, refused: true });
    const cmd = await toolchain.guardPipCommand(
      Object.assign(["py", ["-3", "-m", "pip", "install", "faster-whisper"]], {
        pipPython: python,
      }),
      { root, deps: { capture: venv.pip, readDistInfo: null } },
    );
    expect(cmd.refused).toBe("could not read the installed onnxruntime build");
  });

  it("the managed Python's pip upgrade goes through the guard and runs nothing when it refuses", async () => {
    const refused = await boot.guardedPipArgs({
      exe: "py",
      packages: ["pip"],
      guard: async () => ({
        refuse: true,
        reason: "could not read the installed onnxruntime build",
      }),
    });
    expect(refused).toEqual({
      args: null,
      reason: "could not read the installed onnxruntime build",
    });
    const seen: unknown[] = [];
    const passed = await boot.guardedPipArgs({
      exe: "py",
      packages: ["pip"],
      cacheDir: "/wheels",
      guard: async (input: { args: string[] }) => {
        seen.push(input);
        return { args: input.args, before: { gpu: [], plain: false } };
      },
    });
    expect(passed.args).toEqual(boot.pipArgs(["pip"], "/wheels"));
    expect(seen).toHaveLength(1);
  });

  it("counts a GPU build setup proved and that is gone as the build to put back", async () => {
    const venv = fakeVenv({ onnxruntime: "1.32.0" });
    const guard = await deps.guardPipInstallArgs({
      python,
      args: ["--no-deps", "x==1"],
      capture: venv.pip,
      root,
      ledger: provenLedger(),
    });
    expect(guard.before).toMatchObject({
      proven: true,
      gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }],
    });
    const unproven = await deps.guardPipInstallArgs({
      python,
      args: ["--no-deps", "x==1"],
      capture: venv.pip,
      root,
      ledger: provenLedger("failed"),
    });
    expect(unproven.before.gpu).toEqual([]);
  });
});

describe("restoring the GPU build", () => {
  it("fetches the verified wheel before removing the CPU wheel", async () => {
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0", onnxruntime: "1.32.0" });
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before: { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false },
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
      dir: root,
      notice: () => {},
    });
    expect(out).toMatchObject({ restored: true, ok: true, source: "its pinned wheel" });
    const fetched = venv.calls.findIndex((c) => c.includes("download"));
    const removed = venv.calls.findIndex((c) => c.includes("uninstall"));
    expect(fetched).toBeGreaterThan(-1);
    expect(fetched).toBeLessThan(removed);
  });

  it("never takes the CUDA 12 feed build from PyPI by name, and removes nothing", async () => {
    const venv = fakeVenv({
      "onnxruntime-gpu": "1.32.0",
      onnxruntime: "1.32.0",
      "nvidia-cuda-runtime-cu12": "12.9.79",
    });
    const notices: string[] = [];
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before: {
        gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }],
        plain: false,
        cu12Libs: true,
      },
      root,
      run: venv.pip,
      capture: venv.pip,
      engines, // only the CUDA 13 pin: no cu12 pin names this version
      dir: root,
      notice: (_root: string, _gpu: unknown, reason: string) => notices.push(reason),
    });
    expect(out).toMatchObject({ restored: true, ok: false });
    expect(venv.calls.some((c) => c.includes("download") || c.includes("uninstall"))).toBe(false);
    expect(venv.calls.some((c) => c.includes("onnxruntime-gpu==1.32.0"))).toBe(false);
    expect(notices[0]).toContain("CUDA 13");
  });

  it("puts the CPU wheel back when the GPU install fails, so onnxruntime still imports", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0", onnxruntime: "1.31.0" },
      { installFails: true },
    );
    const notices: string[] = [];
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before: { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false },
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
      dir: root,
      notice: (_root: string, _gpu: unknown, reason: string) => notices.push(reason),
    });
    expect(out).toMatchObject({ restored: true, ok: false });
    expect(venv.calls.some((c) => c.includes("onnxruntime==1.31.0"))).toBe(true);
    expect(venv.venv["onnxruntime"]).toBe("1.32.0");
    expect(notices).toHaveLength(1);
  });

  it("a wheel that cannot be fetched leaves the venv as it is", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0", onnxruntime: "1.32.0" },
      { downloadFails: true },
    );
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before: { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false },
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
      dir: root,
      notice: () => {},
    });
    expect(out).toMatchObject({ restored: true, ok: false });
    expect(venv.calls.some((c) => c.includes("uninstall"))).toBe(false);
  });
});

describe("the boot self-heal", () => {
  it("does nothing without a GPU build setup proved on this PC", async () => {
    const venv = fakeVenv({ onnxruntime: "1.32.0" });
    const out = await deps.healOnnxRuntimeIfReplaced({
      root,
      python,
      report: { providers: ["CPUExecutionProvider"] },
      capture: venv.pip,
      run: venv.pip,
      engines,
      ledger: null,
      dir: root,
    });
    expect(out.healed).toBe(false);
    expect(out.reason).toContain("setup did not prove");
    expect(venv.calls).toEqual([]);
  });

  it("leaves a GPU provider that answers, and a GPU build whose CUDA libraries are the Doctor's repair", async () => {
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0" });
    const common = {
      root,
      python,
      capture: venv.pip,
      run: venv.pip,
      engines,
      ledger: provenLedger(),
      dir: root,
    };
    const fine = await deps.healOnnxRuntimeIfReplaced({
      ...common,
      report: { providers: ["CUDAExecutionProvider", "CPUExecutionProvider"] },
    });
    expect(fine).toMatchObject({
      healed: false,
      reason: "onnxruntime already lists its GPU provider",
    });
    const libs = await deps.healOnnxRuntimeIfReplaced({
      ...common,
      report: { providers: ["CPUExecutionProvider"] },
    });
    expect(libs.healed).toBe(false);
    expect(libs.reason).toContain("Doctor");
    expect(venv.calls.some((c) => c.includes("install") || c.includes("uninstall"))).toBe(false);
  });

  it("puts the proven GPU build back when the CPU wheel replaced it", async () => {
    const venv = fakeVenv({ onnxruntime: "1.32.0" });
    const out = await deps.healOnnxRuntimeIfReplaced({
      root,
      python,
      report: { providers: ["CPUExecutionProvider"] },
      capture: venv.pip,
      run: venv.pip,
      engines,
      ledger: provenLedger(),
      dir: root,
      notice: () => {},
    });
    expect(out).toMatchObject({ healed: true, source: "its pinned wheel" });
    expect(venv.venv["onnxruntime-gpu"]).toBe("1.32.0");
    expect(venv.venv["onnxruntime"]).toBeUndefined();
  });
});

describe("review: owner choices and an unanswered freeze", () => {
  it("a dependency that names a GPU or DirectML build keeps that build's row", () => {
    expect(
      capVerify.resolveDependency("onnxruntime-gpu", {
        installed: new Map([["onnxruntime", "1.32.0"]]),
      }).pipDist,
    ).toBe("onnxruntime-gpu");
    expect(
      capVerify.resolveDependency("onnxruntime-gpu", {
        installed: new Map([["onnxruntime-directml", "1.24.4"]]),
      }).pipDist,
    ).toBe("onnxruntime-gpu");
    // only the CPU build installed: the CPU row stays the CPU row
    expect(
      capVerify.resolveDependency("onnxruntime", {
        installed: new Map([["onnxruntime", "1.32.0"]]),
      }).pipBundle,
    ).toBe("ort-cpu");
  });

  it("an empty freeze is read again through the guard's reader, and an unreadable venv runs nothing", async () => {
    const bundle = engineInstall.PIP_BUNDLES["ort-cpu"];
    const refused = await toolchain.keptOnnxVariant(bundle, {
      root,
      python,
      freeze: async () => new Map(),
      read: async () => ({ gpu: [], plain: false, unreadable: true }),
    });
    expect(refused?.refused).toBe("could not read the installed onnxruntime build");
    const kept = await toolchain.keptOnnxVariant(bundle, {
      root,
      python,
      freeze: async () => new Map(),
      read: async () => ({ gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false }),
    });
    expect(kept?.skipped).toBe("the GPU build provides onnxruntime");
    const lines: string[] = [];
    const job = await toolchain.runEngineJob(
      { tool: toolchain.toolById("ONNX Runtime"), action: "install", root },
      (event: { line?: string; error?: string }) => {
        const text = event.line || event.error;
        if (text) lines.push(text);
      },
      {
        python,
        freeze: async () => new Map(),
        readOnnx: async () => ({ gpu: [], plain: false, unreadable: true }),
      },
    );
    expect(job.ok).toBe(false);
    expect(job.skipped).toBeUndefined();
    expect(job.error).toContain("could not read the installed onnxruntime build");
  });

  it("removing the GPU build from its row drops setup's proof, so nothing puts it back", () => {
    const writes: Array<[string, Record<string, unknown>]> = [];
    const ledger = (state: string) => ({
      readLedger: () => ({ items: { "package:onnxruntime-gpu": { state } } }),
      setItem: (id: string, patch: Record<string, unknown>) => {
        writes.push([id, patch]);
        return true;
      },
    });
    toolchain.forgetProvenOnnxBuild(engineInstall.PIP_BUNDLES["ort-gpu"], root, ledger("verified"));
    expect(writes).toEqual([
      ["package:onnxruntime-gpu", expect.objectContaining({ state: "skipped" })],
    ]);
    writes.length = 0;
    toolchain.forgetProvenOnnxBuild(engineInstall.PIP_BUNDLES["ort-gpu"], root, ledger("failed"));
    toolchain.forgetProvenOnnxBuild(engineInstall.PIP_BUNDLES["ort-cpu"], root, ledger("verified"));
    expect(writes).toEqual([]);
    // a proof set to skipped is no proof
    expect(deps.provenGpuOnnxRuntime(root, { ledger: provenLedger("skipped") })).toBeNull();
    expect(deps.provenGpuOnnxRuntime(root, { ledger: provenLedger() })).toMatchObject({
      name: "onnxruntime-gpu",
      version: "1.32.0",
    });
  });

  it("the restore's hash line carries every verified hash of the pin", () => {
    const SHA2 = "d".repeat(64);
    const pin = deps.pinnedGpuWheel(
      { name: "onnxruntime-gpu", version: "1.32.0" },
      {
        root,
        engines: {
          PINNED_WHEELS: {
            "onnxruntime-gpu": {
              version: "1.32.0",
              assets: [
                { name: "a-cp313-win_amd64.whl", sha256: SHA },
                { name: "b-cp312-win_amd64.whl", sha256: SHA2 },
                { name: "bad.whl", sha256: "nope" },
              ],
            },
          },
          WHEEL_FEEDS: {},
        },
      },
    );
    expect(pin.hashes).toEqual([SHA, SHA2]);
  });
});
