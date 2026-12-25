/**
 * No pip road of the app puts the plain CPU `onnxruntime` wheel over a GPU or DirectML build of ONNX Runtime: the
 * after-update kernel sync, the first-start install, the speech engine repair, the Install Manager's pip rows and
 * rollbacks, and the Doctor's kernel repair all go through one guard (electron/kernel-deps.cjs). A CPU wheel found
 * beside the GPU build is replaced by the GPU build again, from its verified wheel on disk when it is there, and the
 * setup plan counts no download for that reinstall. No real pip: every runner is injected.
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
const plan = require_(path.join(repo, "electron/setup-plan.cjs"));
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");

type Call = string[];
type Result = { code: number; out: string; stdout?: string };

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-ort-guard-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const python = { exe: "py", prefix: ["-3"], executable: "C:/FRIDAY/python.exe" };
const SHA = "b".repeat(64);
const WHEEL = "onnxruntime_gpu-1.32.0-cp313-cp313-win_amd64.whl";
const engines = {
  PINNED_WHEELS: {
    "onnxruntime-gpu": { version: "1.32.0", assets: [{ name: WHEEL, sha256: SHA, bytes: 1 }] },
  },
  WHEEL_FEEDS: {},
};

/**
 * A fake venv: `pip list` answers from `venv` (name -> version), a dry run writes `report` to the --report path, and an
 * install or uninstall changes the venv the way pip would (the CPU wheel lands when `landsCpu` is set).
 */
function fakeVenv(
  venv: Record<string, string>,
  { report = null as unknown, landsCpu = false } = {},
) {
  const calls: Call[] = [];
  const pip = async (_exe: string, args: string[]): Promise<Result> => {
    calls.push(args);
    if (args.includes("list")) {
      const rows = Object.entries(venv).map(([name, version]) => ({ name, version }));
      return { code: 0, out: "", stdout: JSON.stringify(rows) };
    }
    if (args.includes("--dry-run")) {
      const at = args.indexOf("--report");
      if (report === null) return { code: 1, out: "ERROR: resolution failed" };
      fs.writeFileSync(args[at + 1]!, JSON.stringify(report));
      return { code: 0, out: "" };
    }
    if (args.includes("uninstall")) {
      delete venv[args.at(-2) === "onnxruntime" ? "onnxruntime" : String(args.at(-2))];
      return { code: 0, out: "" };
    }
    if (args.includes("install")) {
      if (landsCpu && !args.includes("--no-deps")) venv["onnxruntime"] = "1.32.0";
      if (args.includes("--require-hashes")) venv["onnxruntime-gpu"] = "1.32.0";
      return { code: 0, out: "Successfully installed x-1.0" };
    }
    return { code: 0, out: "" };
  };
  return { calls, pip, venv };
}

const reportOf = (...items: [string, string][]) => ({
  install: items.map(([name, version]) => ({ metadata: { name, version } })),
});

describe("the pure parts", () => {
  it("reads which ONNX Runtime builds a pip list holds, with pip's name rule", () => {
    expect(
      deps.onnxRuntimesIn([
        { name: "ONNXRuntime_GPU", version: "1.32.0" },
        { name: "numpy", version: "2" },
      ]),
    ).toEqual({ gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false });
    expect(deps.onnxRuntimesIn("not a list")).toEqual({ gpu: [], plain: false });
  });

  it("takes the plain wheel out of a resolution only when a GPU build is installed", () => {
    const report = reportOf(["onnxruntime", "1.32.0"], ["faster-whisper", "1.2.1"]);
    const gpu = { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false };
    expect(deps.withoutPlainOnnxRuntime(report, gpu).install).toHaveLength(1);
    expect(deps.withoutPlainOnnxRuntime(report, { gpu: [], plain: false })).toBe(report);
    expect(deps.exactSpecs(deps.withoutPlainOnnxRuntime(report, gpu))).toEqual({
      specs: ["faster-whisper==1.2.1"],
    });
    expect(deps.exactSpecs({ install: [{ metadata: { name: "odd" } }] })).toEqual({
      unknown: "odd",
    });
  });

  it("keeps where-from options on the exact install and drops the requirements file and --upgrade", () => {
    expect(
      deps.keptPipOptions([
        "--disable-pip-version-check",
        "--upgrade",
        "--prefer-binary",
        "--index-url",
        "https://example.invalid/simple",
        "-r",
        "req.txt",
        "--user",
        "pkg>=1",
      ]),
    ).toEqual([
      "--disable-pip-version-check",
      "--prefer-binary",
      "--index-url",
      "https://example.invalid/simple",
      "--user",
    ]);
  });
});

describe("guardPipInstallArgs", () => {
  it("leaves the install as asked when no GPU build is installed (one pip list, no dry run)", async () => {
    const venv = fakeVenv({ onnxruntime: "1.32.0" });
    const out = await deps.guardPipInstallArgs({
      python,
      args: ["--prefer-binary", "-r", "req.txt"],
      capture: venv.pip,
      dir: root,
    });
    expect(out.args).toEqual(["--prefer-binary", "-r", "req.txt"]);
    expect(out.guarded).toBeUndefined();
    expect(venv.calls).toHaveLength(1);
  });

  it("with onnxruntime-gpu installed, installs the resolved set by exact version without the CPU wheel", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      {
        report: reportOf(["faster-whisper", "1.2.1"], ["onnxruntime", "1.32.0"], ["av", "18.1.1"]),
      },
    );
    const lines: string[] = [];
    const out = await deps.guardPipInstallArgs({
      python,
      args: ["--upgrade", "faster-whisper>=1.2.1", "av>=18.1.1"],
      capture: venv.pip,
      dir: root,
      log: (l: string) => lines.push(l),
      what: "the speech engine",
    });
    expect(out.guarded).toBe(true);
    expect(out.args).toEqual(["--no-deps", "faster-whisper==1.2.1", "av==18.1.1"]);
    expect(out.args.join(" ")).not.toMatch(/(^|\s)onnxruntime[=\s]/);
    expect(out.before.gpu[0]).toEqual({ name: "onnxruntime-gpu", version: "1.32.0" });
    expect(lines.join("\n")).toContain("the CPU onnxruntime wheel is left out");
    // The dry run is the caller's own install with --dry-run and a report; the report file is not left behind.
    const dry = venv.calls.find((c) => c.includes("--dry-run"))!;
    expect(dry).toEqual(expect.arrayContaining(["-3", "-m", "pip", "install", "--upgrade"]));
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("the DirectML build is guarded the same way", async () => {
    const venv = fakeVenv(
      { "onnxruntime-directml": "1.24.0" },
      { report: reportOf(["rapidocr", "3.0.0"], ["onnxruntime", "1.32.0"]) },
    );
    const out = await deps.guardPipInstallArgs({
      python,
      args: ["rapidocr"],
      capture: venv.pip,
      dir: root,
    });
    expect(out.args).toEqual(["--no-deps", "rapidocr==3.0.0"]);
  });

  it("nothing to install when the CPU wheel was the only thing missing", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      { report: reportOf(["onnxruntime", "1.32.0"]) },
    );
    const out = await deps.guardPipInstallArgs({
      python,
      args: ["-r", "r.txt"],
      capture: venv.pip,
      dir: root,
    });
    expect(out).toMatchObject({ nothing: true, guarded: true });
  });

  it("an install that already pins (--no-deps, --require-hashes) or a dry run that fails stays as asked", async () => {
    const pinned = fakeVenv({ "onnxruntime-gpu": "1.32.0" }, { report: reportOf(["x", "1"]) });
    const asked = ["--no-deps", "x==1"];
    expect(
      (await deps.guardPipInstallArgs({ python, args: asked, capture: pinned.pip, dir: root }))
        .args,
    ).toEqual(asked);
    expect(pinned.calls.some((c) => c.includes("--dry-run"))).toBe(false);
    const broken = fakeVenv({ "onnxruntime-gpu": "1.32.0" });
    const out = await deps.guardPipInstallArgs({
      python,
      args: ["x"],
      capture: broken.pip,
      dir: root,
    });
    expect(out.args).toEqual(["x"]);
    expect(out.before.gpu).toHaveLength(1);
  });
});

describe("restoreGpuOnnxRuntime", () => {
  const wheels = () => {
    const dir = path.join(root, "temporary", "downloads", "ort-gpu", "wheels");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, WHEEL), "wheel");
    return dir;
  };
  const before = { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false };

  it("does nothing when no CPU wheel sits beside the GPU build", async () => {
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0" });
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before,
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
    });
    expect(out).toEqual({ restored: false });
    expect(venv.calls.filter((c) => c.includes("install") || c.includes("uninstall"))).toEqual([]);
  });

  it("removes the CPU wheel and reinstalls the GPU build from its verified wheel on disk, hash-checked, offline", async () => {
    const dir = wheels();
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0", onnxruntime: "1.32.0" });
    const out = await deps.restoreGpuOnnxRuntime({
      python,
      before,
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
    });
    expect(out).toMatchObject({ restored: true, ok: true, source: "the verified wheel on disk" });
    const uninstall = venv.calls.findIndex((c) => c.includes("uninstall"));
    const install = venv.calls.findIndex((c) => c.includes("--require-hashes"));
    expect(uninstall).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(uninstall);
    expect(venv.calls[uninstall]).toContain("onnxruntime");
    expect(venv.calls[install]).toEqual(
      expect.arrayContaining(["--force-reinstall", "--no-deps", "--no-index", "--find-links", dir]),
    );
    expect(venv.venv).toEqual({ "onnxruntime-gpu": "1.32.0" });
  });

  it("with no verified wheel on disk the pinned wheel comes from its index with the hash; with no pin, by name", async () => {
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0", onnxruntime: "1.32.0" });
    const pinned = await deps.restoreGpuOnnxRuntime({
      python,
      before,
      root,
      run: venv.pip,
      capture: venv.pip,
      engines,
    });
    expect(pinned).toMatchObject({ ok: true, source: "its pinned wheel" });
    // The pinned wheel is fetched with its hash before anything is removed, then installed offline from that download
    // (never from the setup folder, which holds no copy).
    const fetched = venv.calls.findIndex((c) => c.includes("download"));
    const removed = venv.calls.findIndex((c) => c.includes("uninstall"));
    const put = venv.calls.findIndex((c) => c.includes("install") && c.includes("--no-index"));
    expect(fetched).toBeGreaterThan(-1);
    expect(venv.calls[fetched]).toEqual(expect.arrayContaining(["--require-hashes", "--no-deps"]));
    expect(fetched).toBeLessThan(removed);
    expect(removed).toBeLessThan(put);
    const from = venv.calls[put]![venv.calls[put]!.indexOf("--find-links") + 1]!;
    expect(from).not.toContain(path.join("ort-gpu", "wheels"));
    expect(venv.calls[put]).toEqual(expect.arrayContaining(["--require-hashes"]));
    const other = fakeVenv({ "onnxruntime-gpu": "1.31.0", onnxruntime: "1.32.0" });
    const byName = await deps.restoreGpuOnnxRuntime({
      python,
      before: { gpu: [{ name: "onnxruntime-gpu", version: "1.31.0" }], plain: false },
      root,
      run: other.pip,
      capture: other.pip,
      engines,
    });
    expect(byName).toMatchObject({ ok: true, source: "the package index (no hash check)" });
    expect(other.calls.at(-1)).toEqual(
      expect.arrayContaining(["onnxruntime-gpu==1.31.0", "--no-deps"]),
    );
  });
});

describe("the after-update kernel sync and the first-start install", () => {
  it("syncKernelDeps installs the requirements without the CPU wheel and records the hash", async () => {
    const file = path.join(root, "requirements.txt");
    fs.writeFileSync(file, "fastapi>=1\nfaster-whisper>=1.2\n");
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      { report: reportOf(["fastapi", "0.120.0"], ["onnxruntime", "1.32.0"]) },
    );
    const run = async (exe: string, args: string[]) =>
      args.includes("-c") ? { code: 1, out: "" } : venv.pip(exe, args);
    const out = await deps.syncKernelDeps({ root, file, python, run, capture: venv.pip });
    expect(out).toMatchObject({ ok: true });
    const install = venv.calls.find((c) => c.includes("install") && !c.includes("--dry-run"))!;
    expect(install).toEqual([
      "-3",
      "-m",
      "pip",
      "install",
      "--disable-pip-version-check",
      "--prefer-binary",
      "--no-deps",
      "fastapi==0.120.0",
    ]);
    expect(venv.venv["onnxruntime"]).toBeUndefined();
    expect(deps.status({ root, file }).needed).toBe(false);
  });

  it("a CPU wheel that lands anyway (pip could not resolve ahead) is replaced by the GPU build after the install", async () => {
    const file = path.join(root, "requirements.txt");
    fs.writeFileSync(file, "fastapi>=1\n");
    const venv = fakeVenv({ "onnxruntime-gpu": "1.32.0" }, { landsCpu: true });
    const run = async (exe: string, args: string[]) =>
      args.includes("-c") ? { code: 1, out: "" } : venv.pip(exe, args);
    await deps.syncKernelDeps({ root, file, python, run, capture: venv.pip });
    const uninstall = venv.calls.findIndex((c) => c.includes("uninstall"));
    expect(uninstall).toBeGreaterThan(-1);
    expect(venv.calls.at(-1)).toEqual(expect.arrayContaining(["--force-reinstall", "--no-deps"]));
    expect(venv.calls.length - 1).toBeGreaterThan(uninstall);
  });

  it("ensureCoreImportable goes through the same guard", async () => {
    const file = path.join(root, "requirements.txt");
    fs.writeFileSync(file, "fastapi\n");
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      { report: reportOf(["fastapi", "0.120.0"], ["onnxruntime", "1.32.0"]) },
    );
    let installed = false;
    const run = async (exe: string, args: string[]) => {
      if (args.includes("-c")) return { code: installed ? 0 : 1, out: "" };
      if (args.includes("install") && !args.includes("--dry-run")) installed = true;
      return venv.pip(exe, args);
    };
    const out = await deps.ensureCoreImportable({ root, file, python, run, capture: venv.pip });
    expect(out).toMatchObject({ ok: true, ready: true });
    expect(venv.calls.find((c) => c.includes("install") && !c.includes("--dry-run"))).toContain(
      "--no-deps",
    );
  });
});

describe("the Install Manager's pip rows and rollbacks", () => {
  it("a pip command carries its Python without changing how it reads", async () => {
    const cmd = await toolchain.rollbackCommand({ id: "p", category: "x", pip: "pkg" }, "0.9", {
      python: { exe: "python", prefix: [] },
    });
    expect(cmd).toEqual(["python", ["-m", "pip", "install", "--prefer-binary", "pkg==0.9"]]);
    expect(Object.keys(cmd)).toEqual(["0", "1"]);
    expect(cmd.pipPython).toEqual({ exe: "python", prefix: [] });
  });

  it("guards a pip row (supertonic) and puts the GPU build back after; any other command passes as it is", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      { report: reportOf(["supertonic", "1.1.0"], ["onnxruntime", "1.32.0"]) },
    );
    const py = { exe: "py", prefix: ["-3"] };
    const asked = toolchain.pipInstallCommand(py, [
      "-3",
      "-m",
      "pip",
      "install",
      "--prefer-binary",
      "supertonic",
    ]);
    const guarded = await toolchain.guardPipCommand(asked, {
      root,
      deps: { capture: venv.pip, run: venv.pip, engines, dir: root },
    });
    expect(guarded.cmd).toEqual([
      "py",
      ["-3", "-m", "pip", "install", "--prefer-binary", "--no-deps", "supertonic==1.1.0"],
    ]);
    venv.venv["onnxruntime"] = "1.32.0";
    await guarded.restore();
    expect(venv.venv["onnxruntime"]).toBeUndefined();
    const winget = ["winget", ["install", "--id", "x"]];
    expect((await toolchain.guardPipCommand(winget)).cmd).toBe(winget);
  });

  it("the job runs the guard around its pip attempt and the rollback launch", () => {
    const src = read("electron/toolchain.cjs");
    const attempt = src.slice(src.indexOf("const attempt = async (label, asked)"));
    expect(attempt.indexOf("guardPipCommand(asked")).toBeGreaterThan(-1);
    expect(attempt.indexOf("await pipGuard.restore()")).toBeLessThan(
      attempt.indexOf("const declined ="),
    );
    expect(src).toContain("const exit = await launchRollback(`${id}:${action}`, pipGuard.cmd);");
  });
});

describe("the speech engine repair and the Doctor's kernel repair share the guard", () => {
  it("stt.cjs installs faster-whisper through withGpuOnnxRuntimeKept", () => {
    const stt = read("electron/stt.cjs");
    const at = stt.indexOf('"faster-whisper>=1.2.1"');
    expect(at).toBeGreaterThan(-1);
    expect(stt.slice(at - 1500, at)).toContain(
      'require("./kernel-deps.cjs").withGpuOnnxRuntimeKept(',
    );
  });

  it("diagnostics.cjs installs the kernel requirements through withGpuOnnxRuntimeKept, also the --user road", () => {
    const diag = read("electron/diagnostics.cjs");
    expect(diag).toContain('require("./kernel-deps.cjs").withGpuOnnxRuntimeKept(');
    expect(diag).toContain('installRequirements(["--user"])');
    expect(diag).not.toMatch(/"pip", "install", "--prefer-binary", "-r", req\]/);
  });

  it("withGpuOnnxRuntimeKept skips the install when nothing is left and restores after it", async () => {
    const venv = fakeVenv(
      { "onnxruntime-gpu": "1.32.0" },
      { report: reportOf(["onnxruntime", "1.32.0"]) },
    );
    let ran = 0;
    const out = await deps.withGpuOnnxRuntimeKept({
      python: ["py", ["-3"]],
      args: ["faster-whisper"],
      install: async () => {
        ran += 1;
        return { ok: true };
      },
      capture: venv.pip,
      run: venv.pip,
      dir: root,
      nothingResult: { ok: true, stdout: "", stderr: "" },
    });
    expect(ran).toBe(0);
    expect(out).toMatchObject({ skipped: true, ok: true });
  });
});

describe("the setup plan counts no download for a reinstall from the verified wheel", () => {
  const facts = () => ({
    cpu: { logicalCores: 8 },
    ramGb: 16,
    diskFreeGb: 500,
    network: { online: true },
    cudaReady: true,
    driverVersion: "610.88",
    gpus: [{ vendor: "nvidia", name: "RTX 2060", vramGb: 6, computeCap: 7.5, driver: "610.88" }],
  });
  const ort = (onDisk: boolean, versions: Record<string, string>) =>
    plan.buildSetupPlan(facts(), {
      root,
      engines,
      wheelStatus: () => ({ state: "resolved", bytes: 166_000_000 }),
      exists: (file: string) => onDisk && file.endsWith(WHEEL),
      installed: { onnxruntime: true, onnxruntimeGpu: false, onnxruntimeVersions: versions },
    }).packages.ort;

  it("0 MB when the CPU wheel sits beside the GPU build and its verified wheel is on disk", () => {
    const row = ort(true, { onnxruntime: "1.32.0", "onnxruntime-gpu": "1.32.0" });
    expect(row.action).toBe("install");
    expect(row.bytes).toBe(0);
    expect(row.reason).toMatch(/verified wheel already on this PC \(nothing to download\)/);
  });

  it("the download still counts with no wheel on disk, another version, or only the CPU build", () => {
    expect(ort(false, { onnxruntime: "1.32.0", "onnxruntime-gpu": "1.32.0" }).bytes).toBe(
      166_000_000,
    );
    expect(ort(true, { onnxruntime: "1.32.0", "onnxruntime-gpu": "1.31.0" }).bytes).toBe(
      166_000_000,
    );
    expect(ort(true, { onnxruntime: "1.32.0" }).bytes).toBe(166_000_000);
  });
});
