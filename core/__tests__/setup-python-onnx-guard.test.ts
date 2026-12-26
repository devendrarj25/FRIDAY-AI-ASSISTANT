/**
 * A GPU or DirectML ONNX Runtime stays the only ONNX Runtime in the venv on every pip road, its library bundle is checked
 * when the build is kept, and a removed CPU wheel is followed by the GPU build from its own pinned, hash-checked wheel.
 * Script text runs with stand-ins for pip, nvidia-smi and the file system: Linux evidence only, no Windows PC, no GPU.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setup = fs.readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const runtime = require_(path.join(root, "scripts/python-runtime.cjs"));
const engine = require_(path.join(root, "electron/engine-install.cjs"));

/** The text of one top-level function, from its signature to its closing brace at column 0. */
const fn = (signature: string) => {
  const start = setup.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return setup.slice(start, setup.indexOf("\n}\n", start) + 3);
};

const temps: string[] = [];
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});
const temp = () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "friday-ort-guard-"));
  temps.push(dir);
  return dir;
};

const GPU = { gpu: [{ name: "onnxruntime-gpu", version: "1.32.0" }], plain: false };
const NONE = { gpu: [], plain: false };
const BASE = [
  "-m",
  "pip",
  "install",
  "--disable-pip-version-check",
  "--upgrade-strategy",
  "only-if-needed",
];
const item = (name: string, version: string, extra: Record<string, unknown> = {}) => ({
  metadata: { name, version },
  ...extra,
});

describe("python-runtime: one presence rule for a library bundle, and the gpu-libs counts", () => {
  const parts = [{ dist: "nvidia-cuda-runtime" }, { dist: "nvidia-cublas" }];
  it("a bundle is present only when every distribution of it is installed, whatever the spelling", () => {
    expect(
      runtime.bundleDistsPresent(parts, {
        nvidia_cuda_runtime: "13.0.96",
        "Nvidia.Cublas": "13.1",
      }),
    ).toBe(true);
    expect(runtime.bundleDistsPresent(parts, { "nvidia-cuda-runtime": "13.0.96" })).toBe(false);
    expect(
      runtime.bundleDistsPresent(parts, { "nvidia-cuda-runtime": "13", "nvidia-cublas": "" }),
    ).toBe(false);
    expect(runtime.bundleDistsPresent([], { a: "1" })).toBe(false);
    expect(runtime.bundleDistsPresent(undefined, {})).toBe(false);
  });

  it("reads distributions from the dist-info folder names with no process, and {} for an unreadable folder", () => {
    const site = temp();
    fs.mkdirSync(path.join(site, "nvidia_cuda_runtime-13.0.96.dist-info"));
    fs.mkdirSync(path.join(site, "nvidia_cublas-13.1.0.3.dist-info"));
    fs.mkdirSync(path.join(site, "nvidia"));
    const got = runtime.distInfoVersions([site, path.join(site, "missing")]);
    expect(got).toEqual({ nvidia_cuda_runtime: "13.0.96", nvidia_cublas: "13.1.0.3" });
    expect(runtime.bundleDistsPresent(parts, got)).toBe(true);
    expect(runtime.distInfoVersions(null)).toEqual({});
  });

  it("counts every item of the stage, the library bundle included when the stack has one", () => {
    expect(
      runtime.gpuLibsCounts(
        { cuda: true, ort: true, libs: false },
        { cuda: true, ort: true, libs: true },
      ),
    ).toEqual({ installed: 1, kept: 2, skipped: 0 });
    expect(runtime.gpuLibsCounts({ cuda: false, ort: true }, { cuda: false, ort: true })).toEqual({
      installed: 0,
      kept: 1,
      skipped: 1,
    });
    expect(
      runtime.gpuLibsCounts(
        { cuda: true, ort: true, libs: false },
        { cuda: true, ort: true, libs: false },
      ).skipped,
    ).toBe(1);
  });
});

describe("withoutCpuOnnxRuntimeArgs keeps the CPU wheel out of what pip resolves itself", () => {
  const make = (answer: { status: number; install?: unknown[] } | null) => {
    const dir = temp();
    const calls: string[][] = [];
    const said: string[] = [];
    const call = new Function(
      "base",
      "quietPip",
      "runtime",
      "path",
      "countText",
      `${fn("function withoutCpuOnnxRuntimeArgs(")}; return withoutCpuOnnxRuntimeArgs;`,
    )(BASE, {}, runtime, path, (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`) as (
      extra: string[],
      options: Record<string, unknown>,
      deps: Record<string, unknown>,
    ) => { extra?: string[]; nothing?: boolean };
    const capture = (_exe: string, args: string[]) => {
      calls.push(args);
      const file = args[args.indexOf("--report") + 1]!;
      if (answer && answer.status === 0)
        fs.writeFileSync(file, JSON.stringify({ install: answer.install }));
      return { status: answer ? answer.status : 1 };
    };
    const go = (extra: string[], before: unknown = GPU, options: Record<string, unknown> = {}) =>
      call(extra, options, {
        onnxBefore: before,
        fs,
        dir,
        capture,
        python: "py",
        upgradeDue: false,
        log: (line: string) => said.push(line),
      });
    return { go, calls, said };
  };

  it("does nothing without a GPU build, or when pip already resolves nothing itself", () => {
    const t = make({ status: 0, install: [item("onnxruntime", "1.24.0")] });
    expect(t.go(["-r", "caps.txt"], NONE)).toEqual({});
    expect(t.go(["--no-deps", "x==1"])).toEqual({});
    expect(t.go(["--require-hashes", "--no-deps", "-r", "f"])).toEqual({});
    expect(t.calls).toEqual([]);
  });

  it("resolves once with source archives allowed, drops the CPU wheel and installs the rest by exact version with --no-deps", () => {
    const t = make({
      status: 0,
      install: [
        item("rapidocr", "3.4.0", { requested: true }),
        item("onnxruntime", "1.24.0"),
        item("numpy", "2.3.0"),
        item("PyScreeze", "1.0.1", {
          is_direct: true,
          download_info: { url: "https://h/x.tar.gz" },
        }),
      ],
    });
    const out = t.go(["rapidocr>=3", "PyScreeze"], GPU, { what: "voice runtime rapidocr" });
    expect(out).toEqual({
      extra: ["--no-deps", "rapidocr==3.4.0", "numpy==2.3.0", "https://h/x.tar.gz"],
    });
    expect(t.calls).toHaveLength(1);
    const dry = t.calls[0]!;
    expect(dry).toEqual(expect.arrayContaining(["--dry-run", "--report", "--prefer-binary"]));
    expect(dry).not.toContain("--only-binary=:all:");
    expect(dry.slice(-2)).toEqual(["rapidocr>=3", "PyScreeze"]);
    expect(out.extra!.some((spec) => /^onnxruntime(==|$)/.test(spec))).toBe(false);
    expect(t.said.join("\n")).toContain("the CPU onnxruntime wheel is left out");
  });

  it("keeps the arguments when the closure holds no CPU wheel, and installs nothing when it was the only change", () => {
    expect(make({ status: 0, install: [item("numpy", "2.3.0")] }).go(["numpy"])).toEqual({});
    expect(make({ status: 0, install: [item("onnxruntime", "1.24.0")] }).go(["x"])).toEqual({
      nothing: true,
    });
  });

  it("says so and keeps the arguments when pip cannot resolve ahead (the closing restore still runs)", () => {
    const t = make(null);
    expect(t.go(["-r", "caps.txt"])).toEqual({});
    expect(t.said.join("\n")).toContain("could not be resolved ahead");
  });
});

describe("installWithMethods: with a GPU build, no pip road puts the CPU wheel on a command line without --no-deps", () => {
  const declarations = setup.slice(
    setup.indexOf("const PIP_HARD_STOP_TEXT"),
    setup.indexOf("let pipHardStopped = false;") + "let pipHardStopped = false;".length,
  );
  const text = `${declarations}\n${setup.slice(
    setup.indexOf("// The step host (scripts/live-console.cjs)"),
    setup.indexOf("// A requirement line may end"),
  )}`;
  const harness = (before: unknown, install: unknown[]) => {
    const dir = temp();
    const calls: string[][] = [];
    const capture = (_exe: string, args: string[]) => {
      const file = args[args.indexOf("--report") + 1]!;
      fs.writeFileSync(file, JSON.stringify({ install }));
      return { status: 0 };
    };
    const made = new Function(
      "run",
      "notice",
      "log",
      "console",
      "require",
      "python",
      "pipMethods",
      "upgradeDue",
      "installedSizeMb",
      "onnxBefore",
      "capture",
      "base",
      "quietPip",
      "runtime",
      "path",
      "root",
      "fs",
      "countText",
      `${text}\nreturn { installWithMethods };`,
    )(
      (_exe: string, args: string[]) => {
        calls.push(args);
        return { status: 0 };
      },
      () => {},
      () => {},
      { error: () => {}, log: () => {} },
      () => {
        throw new Error("unexpected require");
      },
      "python",
      (extra: string[]) => [{ label: "pip", args: [...BASE, "--prefer-binary", ...extra] }],
      false,
      () => 0,
      before,
      capture,
      BASE,
      {},
      runtime,
      path,
      dir,
      fs,
      (n: number, w: string) => `${n} ${w}s`,
    ) as { installWithMethods: (extra: string[], options?: object) => boolean };
    return { ...made, calls };
  };
  const closure = [
    item("rapidocr", "3.4.0"),
    item("onnxruntime", "1.24.0"),
    item("pillow", "12.0"),
  ];

  it("the unhashed leftover road (and a repair or a voice runtime that reaches pip's own resolution) installs by exact version", () => {
    const h = harness(GPU, closure);
    expect(h.installWithMethods(["rapidocr>=3"], { unhashed: true })).toBe(true);
    expect(h.calls).toHaveLength(1);
    const line = h.calls[0]!;
    expect(line).toContain("--no-deps");
    expect(line.some((arg) => /^onnxruntime\b/.test(arg))).toBe(false);
    expect(line).toEqual(expect.arrayContaining(["rapidocr==3.4.0", "pillow==12.0"]));
  });

  it("without a GPU build, pip resolves as before", () => {
    const h = harness(NONE, closure);
    expect(h.installWithMethods(["rapidocr>=3"], { unhashed: true })).toBe(true);
    expect(h.calls[0]!.slice(-1)).toEqual(["rapidocr>=3"]);
    expect(h.calls[0]).not.toContain("--no-deps");
  });

  it("the guard sits after the hashed road and before pip's own methods; the voice runtimes never run a bare pip", () => {
    const body = fn("function installWithMethods(");
    const guard = body.indexOf("withoutCpuOnnxRuntimeArgs(extra, options)");
    expect(guard).toBeGreaterThan(body.indexOf("hashedKernelInstall(extra, options)"));
    expect(guard).toBeLessThan(body.indexOf("let methods ="));
    const voice = fn("function voiceRuntimesPhase()");
    expect(voice).toContain("installWithMethods([pin.spec], {");
    expect(voice).not.toContain('"pip", "install", "--prefer-binary", pin.spec');
    expect(voice).toContain("notePlainOnnx(");
    // The source-only list is declared before the phase switch, so a run of the voice-runtimes phase alone can use the hashed road.
    expect(setup.indexOf("const SOURCE_ONLY_PACKAGES")).toBeLessThan(
      setup.indexOf('process.argv.includes("--pip-check")'),
    );
  });

  it("the phase that added the CPU wheel is named once, and the restore line tells an earlier run's wheel apart", () => {
    for (const phase of [
      'notePlainOnnx("the kernel packages")',
      'notePlainOnnx("the capability packages")',
      'notePlainOnnx("the pip check repair")',
    ])
      expect(setup).toContain(phase);
    const restore = fn("function restoreGpuOnnxRuntime()");
    expect(restore).toContain("onnxBefore.plain");
    expect(restore).toContain("left by an earlier run");
  });
});

describe("putBackGpuOnnxRuntime restores the build of this PC's tier, pinned and health-checked", () => {
  const make = (
    driver: string,
    opts: {
      pin?: { line: string; version: string; wheel: { name: string }; indexes?: string[] } | null;
      localWheel?: boolean;
      fail?: (args: string[]) => boolean;
      probe?: number;
    } = {},
  ) => {
    const dir = temp();
    if (opts.localWheel && opts.pin) {
      fs.mkdirSync(path.join(dir, "wheels"), { recursive: true });
      fs.writeFileSync(path.join(dir, "wheels", opts.pin.wheel.name), "x");
    }
    const pips: string[][] = [];
    const methods: string[][] = [];
    const probes: string[] = [];
    const tiers: string[] = [];
    const said: string[] = [];
    const call = new Function(
      "runtime",
      "path",
      `${fn("function restoreTier(")}\n${fn("function putBackGpuOnnxRuntime(")}; return putBackGpuOnnxRuntime;`,
    )(runtime, path) as (gpu: unknown, deps: unknown) => { ok: boolean; reason?: string };
    const out = (gpu: { name: string; version: string }, family = 0) =>
      call(gpu, {
        ortGpuFamily: () => family,
        log: (line: string) => said.push(line),
        run: (_exe: string, args: string[]) => {
          pips.push(args);
          return { status: opts.fail?.(args) ? 1 : 0 };
        },
        capture: (_exe: string, args: string[]) => {
          probes.push(args[1]!);
          return { status: opts.probe ?? 0 };
        },
        fs,
        python: "py",
        dir,
        gpuStackFor: engine.gpuStackFor,
        driver: () => driver,
        pyTag: () => "cp314",
        pinnedGpuOrtLines: (_tag: string, tier: string) => {
          tiers.push(tier);
          return opts.pin ?? null;
        },
        engines: engine,
        installWithMethods: (extra: string[]) => {
          methods.push(extra);
          return true;
        },
        probe: engine.GPU_HEALTH_PROBE,
      });
    return { out, pips, methods, probes, tiers, said, dir };
  };
  const cu12 = {
    line: "onnxruntime-gpu==1.26.0 --hash=sha256:" + "a".repeat(64),
    version: "1.26.0",
    wheel: { name: "onnxruntime_gpu-1.26.0-cp314-cp314-win_amd64.whl" },
    indexes: ["https://feed.example/simple"],
  };
  const gpu12 = { name: "onnxruntime-gpu", version: "1.26.0" };

  it("CUDA 12: the verified wheel on disk first, hash-checked, never PyPI; then the real GPU session", () => {
    const t = make("577.1", { pin: cu12, localWheel: true });
    expect(t.out(gpu12)).toEqual({ ok: true });
    expect(t.tiers).toEqual(["cuda12"]);
    expect(t.pips).toHaveLength(1);
    expect(t.pips[0]).toEqual(
      expect.arrayContaining([
        "--force-reinstall",
        "--no-deps",
        "--require-hashes",
        "--no-index",
        "--find-links",
      ]),
    );
    expect(t.probes).toEqual([engine.GPU_HEALTH_PROBE]);
    expect(t.methods).toEqual([]);
    // The pinned line goes into the install's own requirements.txt, so the hashed step's closing line is named after the
    // ort-gpu folder ("onnxruntime-gpu wheel"), never after a file name.
    const file = path.join(t.dir, "requirements.txt");
    expect(t.pips[0]).toEqual(expect.arrayContaining(["-r", file]));
    expect(fs.readFileSync(file, "utf8")).toBe(`${cu12.line}\n`);
  });

  it("CUDA 12 with no wheel on disk: the feed's index with --require-hashes", () => {
    const t = make("577.1", { pin: cu12 });
    expect(t.out(gpu12).ok).toBe(true);
    expect(t.pips[0]).toEqual(
      expect.arrayContaining(["--require-hashes", "--index-url", "https://feed.example/simple"]),
    );
    expect(t.pips[0]).not.toContain("--no-index");
  });

  it("CUDA 12 with no pin for that version: the feed by name, never PyPI; a failure is an honest no", () => {
    const t = make("577.1", { pin: { ...cu12, version: "1.27.0" } });
    expect(t.out(gpu12).ok).toBe(true);
    const feeds = engine.WHEEL_FEEDS["onnxruntime-gpu-cu12"].indexes as string[];
    expect(t.pips[0]).toEqual(
      expect.arrayContaining(["--index-url", feeds[0], "onnxruntime-gpu==1.26.0"]),
    );
    expect(t.pips[0]).not.toContain("--require-hashes");
    expect(t.methods).toEqual([]);
    const failing = make("577.1", { pin: null, fail: () => true });
    expect(failing.out(gpu12)).toEqual({
      ok: false,
      reason: "the CUDA 12 build could not be restored from its feed",
    });
    expect(failing.methods).toEqual([]);
  });

  it("CUDA 13: the pinned wheel from PyPI; with no pin the unhashed PyPI install says so", () => {
    const pin13 = {
      line: "onnxruntime-gpu==1.32.0 --hash=sha256:" + "b".repeat(64),
      version: "1.32.0",
      wheel: { name: "w.whl" },
    };
    const t = make("581.15", { pin: pin13 });
    // The installed build says its family itself; the driver's own stack is the CUDA 12 one.
    expect(t.out({ name: "onnxruntime-gpu", version: "1.32.0" }, 13).ok).toBe(true);
    expect(t.tiers).toEqual(["cuda13"]);
    expect(t.pips[0]).toEqual(expect.arrayContaining(["--require-hashes", "-r"]));
    expect(t.pips[0]).not.toContain("--index-url");
    const none = make("581.15", { pin: null });
    expect(none.out({ name: "onnxruntime-gpu", version: "1.32.0" }, 13).ok).toBe(true);
    expect(none.methods).toEqual([["--force-reinstall", "--no-deps", "onnxruntime-gpu==1.32.0"]]);
    expect(none.said.join("\n")).toContain("without a hash check");
  });

  it("a build that comes back but fails its GPU session is reported, not called healthy", () => {
    const t = make("577.1", { pin: cu12, localWheel: true, probe: 3 });
    expect(t.out(gpu12)).toEqual({
      ok: false,
      reason: "it was restored, but its health check did not pass",
    });
    expect(t.said.join("\n")).toContain("fell back to the CPU");
  });

  it("DirectML is restored with an import check", () => {
    const pinDml = {
      line: "onnxruntime-directml==1.24.4 --hash=sha256:" + "c".repeat(64),
      version: "1.24.4",
      wheel: { name: "d.whl" },
    };
    const t = make("", { pin: pinDml });
    expect(t.out({ name: "onnxruntime-directml", version: "1.24.4" }).ok).toBe(true);
    expect(t.tiers).toEqual(["directml"]);
    expect(t.probes).toEqual(["import onnxruntime"]);
  });
});

describe("a kept GPU ONNX Runtime still gets the library bundle of its stack", () => {
  const bundles = engine.PIP_BUNDLES;
  const parts13 = (bundles["cuda13-libs"].parts as Array<{ dist: string }>).map((p) => p.dist);
  const now = new Function(
    "runtime",
    `${fn("function ortLibraryBundle(")}\n${fn("function ortLibrariesNow(")}; return ortLibrariesNow;`,
  )(runtime) as (deps: unknown) => { name: string; present?: boolean; versions?: string };
  const keep = new Function(
    `${fn("function ortLibrariesForKeptBuild(")}; return ortLibrariesForKeptBuild;`,
  )() as (plan: unknown, opts: unknown, deps: unknown) => { name: string; state: string };

  it("reads the stack's bundle from the driver and its presence from the installed distributions", () => {
    const all = Object.fromEntries(parts13.map((d) => [d, "13.0"]));
    const read = (driver: string, installed: Record<string, string>, family = 13) =>
      now({
        gpuStackFor: (d: string) => engine.gpuStackFor(d, null, { family }),
        driver: () => driver,
        PIP_BUNDLES: bundles,
        installedVersions: () => installed,
      });
    expect(read("581.15", all)).toMatchObject({ name: "cuda13-libs", present: true });
    expect(read("581.15", all).versions).toContain("nvidia-cuda-runtime==13.0");
    expect(read("581.15", { "nvidia-cuda-runtime": "13.0" })).toMatchObject({ present: false });
    expect(read("581.15", all, 12)).toMatchObject({ name: "cuda12-ort-libs", present: false });
    expect(read("577.1", {})).toMatchObject({ name: "cuda12-ort-libs", present: false });
    expect(read("550.0", all)).toEqual({ name: "" });
  });

  const run = (
    state: { name: string; present: boolean },
    plan: unknown,
    opts: { quiet?: boolean; ok?: boolean } = {},
  ) => {
    const said: string[] = [];
    const installs: unknown[] = [];
    const notices: string[] = [];
    const records: string[] = [];
    const folders: string[] = [];
    const out = keep(
      plan,
      { quiet: opts.quiet },
      {
        log: (line: string) => said.push(line),
        ortLibrariesNow: () => ({ ...state, versions: "nvidia-cuda-runtime==13.0" }),
        PIP_BUNDLES: bundles,
        installedSizeMb: () => 812,
        noticeCleared: () => {},
        recordItem: (id: string, fields: { action: string }, folder: string) => {
          records.push(`${id}:${fields.action}`);
          folders.push(folder);
        },
        bundleRecordFolder: (name: string) =>
          name === "cuda13-libs" ? "nvidia_cuda_runtime-13.0.96.dist-info" : "",
        installTierLibraries: (stack: unknown) => {
          installs.push(stack);
          return opts.ok === false
            ? { ok: false, reason: "the CUDA 13 runtime libraries did not install" }
            : { ok: true };
        },
        notice: (entry: { id: string }) => notices.push(entry.id),
      },
    );
    return { out, said, installs, notices, records, folders };
  };
  const planWith = (action: string) => ({ required: [{ id: "cuda13-libs", action }] });

  it("present: one ok line with the size on disk, a reuse record, and no pip call", () => {
    const t = run({ name: "cuda13-libs", present: true }, planWith("install"));
    expect(t.out).toEqual({ name: "cuda13-libs", state: "present" });
    expect(t.said).toEqual(["CUDA 13 runtime libraries ok (already installed, 812 MB on disk)"]);
    expect(t.installs).toEqual([]);
    expect(t.records).toEqual(["package:cuda13-libs:reuse"]);
    // the record points at a folder only this bundle owns, never the shared nvidia/ folder
    expect(t.folders).toEqual(["nvidia_cuda_runtime-13.0.96.dist-info"]);
    expect(
      run({ name: "cuda13-libs", present: true }, planWith("install"), { quiet: true }).said,
    ).toEqual([]);
  });

  it("missing and planned: installed by pin, and the line says so", () => {
    for (const action of ["install", "present"]) {
      const t = run({ name: "cuda13-libs", present: false }, planWith(action));
      expect(t.out.state).toBe("installed");
      expect(t.installs).toEqual([{ bundles: ["cuda13-libs"] }]);
      expect(t.said.join("\n")).toContain("CUDA 13 runtime libraries installed");
      expect(t.records).toEqual(["package:cuda13-libs:install"]);
      expect(t.folders).toEqual(["nvidia_cuda_runtime-13.0.96.dist-info"]);
    }
  });

  it("missing and deferred or skipped by the plan: one NOTE, nothing installed", () => {
    const deferred = run({ name: "cuda13-libs", present: false }, planWith("defer"));
    expect(deferred.out.state).toBe("missing");
    expect(deferred.installs).toEqual([]);
    expect(deferred.said.join("\n")).toContain("wait for a better moment");
    const skipped = run(
      { name: "cuda13-libs", present: false },
      { required: [], skipped: [{ id: "cuda13-libs", reason: "the disk is tight" }] },
    );
    expect(skipped.installs).toEqual([]);
    expect(skipped.said.join("\n")).toContain("the disk is tight");
  });

  it("an install that fails is a NOTE and a notice, never a stop", () => {
    const t = run({ name: "cuda13-libs", present: false }, planWith("install"), { ok: false });
    expect(t.out.state).toBe("missing");
    expect(t.notices).toEqual(["package:cuda13-libs"]);
    expect(t.said.join("\n")).toContain("NOTE CUDA 13 runtime libraries did not install");
  });

  it("DirectML has no bundle: nothing is said or done", () => {
    const t = run({ name: "", present: false }, planWith("install"));
    expect(t.out).toEqual({ name: "", state: "none" });
    expect(t.said).toEqual([]);
  });
});

describe("an ONNX Runtime library bundle is recorded on a folder only it owns", () => {
  const bundles = engine.PIP_BUNDLES;
  const folderOf = new Function(
    "runtime",
    "fs",
    `${fn("function bundleRecordFolder(")}; return bundleRecordFolder;`,
  )(runtime, fs) as (name: string, deps: unknown) => string;
  const first13 = (bundles["cuda13-libs"].parts as Array<{ dist: string }>)[0]!.dist;
  const first12 = (bundles["cuda12-ort-libs"].parts as Array<{ dist: string }>)[0]!.dist;

  it("reads the .dist-info folder of the bundle's first distribution from site-packages", () => {
    const site = temp();
    const info13 = `${first13.replace(/-/g, "_")}-13.0.96.dist-info`;
    const info12 = `${first12.replace(/-/g, "_")}-11.3.3.83.dist-info`;
    for (const name of ["nvidia", "torch", "onnxruntime_gpu-1.32.0.dist-info", info13, info12])
      fs.mkdirSync(path.join(site, name));
    const deps = { sitePackagesDir: () => site, PIP_BUNDLES: bundles };
    expect(folderOf("cuda13-libs", deps)).toBe(info13);
    expect(folderOf("cuda12-ort-libs", deps)).toBe(info12);
    for (const name of ["cuda13-libs", "cuda12-ort-libs"]) {
      expect(folderOf(name, deps)).not.toBe("nvidia");
      expect(folderOf(name, deps)).not.toMatch(/^nvidia([\\/]|$)/);
    }
  });

  it("is empty (only the ledger item is recorded) when the folder cannot be found, never nvidia/", () => {
    const site = temp();
    fs.mkdirSync(path.join(site, "nvidia"));
    expect(folderOf("cuda13-libs", { sitePackagesDir: () => site, PIP_BUNDLES: bundles })).toBe("");
    expect(folderOf("cuda13-libs", { sitePackagesDir: () => "", PIP_BUNDLES: bundles })).toBe("");
    expect(folderOf("no-such-bundle", { sitePackagesDir: () => site, PIP_BUNDLES: bundles })).toBe(
      "",
    );
    expect(
      folderOf("cuda13-libs", {
        sitePackagesDir: () => path.join(site, "missing"),
        PIP_BUNDLES: bundles,
      }),
    ).toBe("");
  });

  it("ortLibrariesForKeptBuild no longer names the shared nvidia/ folder", () => {
    const body = fn("function ortLibrariesForKeptBuild(");
    expect(body).not.toContain('"nvidia"');
    expect(body).toContain("bundleRecordFolder");
  });
});

describe("installGpuOnnxRuntime proves a kept build and checks its libraries", () => {
  const text = fn("function installGpuOnnxRuntime()");
  const repairFailedReason = new Function(
    `${fn("function keptRepairFailedReason(")}; return keptRepairFailedReason;`,
  )() as (driver: string) => string;
  const kept = (
    opts: {
      reuse?: boolean;
      probe?: number;
      openBefore?: boolean | { reason: string };
      argv?: string[];
      force?: string;
      probeAfter?: number;
      libsFail?: boolean;
    } = {},
  ) => {
    const said: string[] = [];
    const notices: string[] = [];
    const libs: Array<{ quiet?: boolean }> = [];
    const probes: string[] = [];
    const records: string[] = [];
    const cleared: string[] = [];
    const reasons: string[] = [];
    const tierCalls: Array<{ tier: string; opts: unknown }> = [];
    const pips: string[] = [];
    let installed = false;
    const capture = (_exe: string, args: string[]) => {
      if (args[0] === "-c" && /import sys; print/.test(args[1]!))
        return { status: 0, stdout: "cp312" };
      if (args[1] === "cuda12probe") return { status: 0 };
      probes.push(args[1]!);
      // the first session is the kept build's; a session after a reinstall reads probeAfter
      return { status: installed ? (opts.probeAfter ?? 0) : (opts.probe ?? 0) };
    };
    const run = (_exe: string, args: string[]) => {
      const line = args.slice(args.indexOf("pip") + 1).join(" ");
      pips.push(line);
      if (/^install --no-index --find-links \S*wheels /.test(line)) installed = true;
      return { status: 0 };
    };
    new Function(
      "win",
      "thisPcPlan",
      "installedOrtGpu",
      "checkedAction",
      "ortIsCurrent",
      "ortLibrariesForKeptBuild",
      "ortGpuNoticeOpen",
      "GPU_HEALTH_PROBE",
      "capture",
      "run",
      "python",
      "log",
      "notice",
      "noticeCleared",
      "recordItem",
      "installedSizeMb",
      "process",
      "installedPlainOrtVersion",
      "nvidiaDriverVersion",
      "gpuStackFor",
      "CUDA12_DRIVER_FLOOR",
      "installTierLibraries",
      "CUDA_LIBS_PROBE",
      "pinnedGpuOrtLines",
      "root",
      "path",
      "fs",
      "formatBytes",
      "ortReportsCuda",
      "keptRepairFailedReason",
      `${text}\nreturn installGpuOnnxRuntime();`,
    )(
      true,
      () => ({ required: [{ id: "onnxruntime", variant: "gpu", action: "present" }] }),
      () => ({ usable: true, dist: "onnxruntime-gpu", version: "1.32.0", tier: "cuda" }),
      () => (opts.reuse ? "reuse" : ""),
      () => true,
      (_plan: unknown, o: { quiet?: boolean } = {}) => {
        libs.push(o);
        return { name: "cuda13-libs", state: "present" };
      },
      () =>
        opts.openBefore === true
          ? { id: "package:onnxruntime-gpu", reason: "a session on the GPU did not open" }
          : opts.openBefore || null,
      engine.GPU_HEALTH_PROBE,
      capture,
      run,
      "py",
      (line: string) => said.push(line),
      (entry: { id: string; reason: string }) => {
        notices.push(entry.id);
        reasons.push(entry.reason);
      },
      (id: string) => cleared.push(id),
      (id: string) => records.push(id),
      () => 231,
      {
        arch: "x64",
        env: opts.force ? { FRIDAY_FORCE: opts.force } : {},
        argv: ["node", "setup-python.cjs", "--phase", "gpu-libs", ...(opts.argv || [])],
      },
      () => "",
      () => "581.15",
      engine.gpuStackFor,
      engine.CUDA12_DRIVER_FLOOR,
      (stack: { tier: string }, o?: unknown) => {
        tierCalls.push({ tier: stack.tier, opts: o });
        return opts.libsFail
          ? { ok: false, reason: "the CUDA libraries did not install" }
          : { ok: true };
      },
      ["-c", "cuda12probe"],
      () => ({
        line: "onnxruntime-gpu==1.32.0 --hash=sha256:x",
        version: "1.32.0",
        wheel: { name: "w.whl", bytes: 1024 ** 2 },
      }),
      path.join(tmpdir(), "friday-ort-kept-repair"),
      path,
      { rmSync() {}, mkdirSync() {}, writeFileSync() {} },
      (bytes: number) => `${bytes} B`,
      () => true,
      repairFailedReason,
    );
    return { said, notices, reasons, libs, probes, records, cleared, tierCalls, pips };
  };

  it("current and healthy: the libraries are checked, a real GPU session runs, then the ok line", () => {
    const t = kept({});
    expect(t.libs).toEqual([{}]);
    expect(t.probes).toEqual([engine.GPU_HEALTH_PROBE]);
    expect(t.said.join("\n")).toContain("ok (already installed and the newest, 231 MB on disk)");
    expect(t.records).toEqual(["package:onnxruntime-gpu"]);
    expect(t.notices).toEqual([]);
  });

  it("current but the session falls back to the CPU: a NOTE and a notice, never 'ok'", () => {
    const t = kept({ probe: 3 });
    expect(t.said.join("\n")).not.toContain("ok (already installed");
    expect(t.said.join("\n")).toContain("fell back to the CPU");
    expect(t.notices).toEqual(["package:onnxruntime-gpu"]);
    expect(t.records).toEqual([]);
  });

  it("a failing session with no notice open from an earlier run: only the notice, nothing is reinstalled", () => {
    const t = kept({ probe: 1, openBefore: false });
    expect(t.notices).toEqual(["package:onnxruntime-gpu"]);
    expect(t.tierCalls).toEqual([]);
    expect(t.pips).toEqual([]);
    expect(t.said.join("\n")).toContain("did not open");
  });

  it("the same failure again (the notice was open): libraries forced, the pinned wheel reinstalled, notice cleared when healthy", () => {
    const t = kept({ probe: 3, openBefore: true, probeAfter: 0 });
    expect(t.tierCalls).toEqual([{ tier: "cuda12", opts: { force: true } }]);
    const put = t.pips.filter((line) => /^install --no-index --find-links \S*wheels /.test(line));
    expect(put).toHaveLength(1);
    expect(put[0]).toContain("--force-reinstall");
    expect(put[0]).toContain("--require-hashes");
    expect(t.pips.some((line) => /^download --no-deps --require-hashes/.test(line))).toBe(true);
    expect(t.said.join("\n")).toContain("installed again");
    expect(t.said.join("\n")).toContain("ONNX Runtime GPU build installed and healthy");
    expect(t.cleared).toContain("package:onnxruntime-gpu");
    expect(t.records).toEqual(["package:onnxruntime-gpu"]);
    // the kept build's session ran first, then the session of the reinstalled build
    expect(t.probes.filter((p) => p === engine.GPU_HEALTH_PROBE)).toHaveLength(2);
  });

  it("a forced reinstall that fails its session again keeps the notice, puts the same build back, and stops there", () => {
    const t = kept({ probe: 3, openBefore: true, probeAfter: 3 });
    expect(t.notices).toEqual(["package:onnxruntime-gpu", "package:onnxruntime-gpu"]);
    expect(t.cleared).not.toContain("package:onnxruntime-gpu");
    expect(t.records).toEqual([]);
    expect(t.pips.some((line) => /^install --no-deps onnxruntime-gpu==1\.32\.0/.test(line))).toBe(
      true,
    );
    expect(t.said.join("\n")).toContain("the installed onnxruntime-gpu 1.32.0 stays in use");
    // one reinstall per run: the session of the kept build, then one of the reinstalled build
    expect(t.probes.filter((p) => p === engine.GPU_HEALTH_PROBE)).toHaveLength(2);
    expect(t.tierCalls).toHaveLength(1);
    // the notice names the driver the reinstall failed on, so the next run on that driver does not reinstall again
    expect(t.reasons.at(-1)).toBe(repairFailedReason("581.15"));
  });

  it("a reinstall that already failed on this driver is not tried again: the notice stays as it is", () => {
    const t = kept({ probe: 3, openBefore: { reason: repairFailedReason("581.15") } });
    expect(t.tierCalls).toEqual([]);
    expect(t.pips).toEqual([]);
    expect(t.notices).toEqual([]);
    expect(t.cleared).not.toContain("package:onnxruntime-gpu");
    expect(t.records).toEqual([]);
    expect(t.said.join("\n")).toContain("tried again after a driver update (or with --force)");
    expect(t.probes.filter((p) => p === engine.GPU_HEALTH_PROBE)).toHaveLength(1);
  });

  it("a new driver, --force or FRIDAY_FORCE=1 tries the reinstall once more", () => {
    for (const t of [
      kept({ probe: 3, openBefore: { reason: repairFailedReason("576.02") }, probeAfter: 0 }),
      kept({
        probe: 3,
        openBefore: { reason: repairFailedReason("581.15") },
        argv: ["--force"],
        probeAfter: 0,
      }),
      kept({
        probe: 3,
        openBefore: { reason: repairFailedReason("581.15") },
        force: "1 ",
        probeAfter: 0,
      }),
    ]) {
      expect(t.tierCalls).toEqual([{ tier: "cuda12", opts: { force: true } }]);
      expect(t.said.join("\n")).toContain("ONNX Runtime GPU build installed and healthy");
      expect(t.cleared).toContain("package:onnxruntime-gpu");
    }
  });

  it("a healthy kept build never reinstalls, open notice or not", () => {
    const t = kept({ probe: 0, openBefore: true });
    expect(t.tierCalls).toEqual([]);
    expect(t.pips).toEqual([]);
    expect(t.cleared).toContain("package:onnxruntime-gpu");
  });

  it("already found current in this run: the libraries are still made sure of, quietly", () => {
    const t = kept({ reuse: true });
    expect(t.libs).toEqual([{ quiet: true }]);
    expect(t.probes).toEqual([]);
    expect(t.said).toEqual([]);
  });

  it("the gpu-libs stage counts the library bundle beside the speech libraries and the ONNX Runtime", () => {
    const phase = fn("function gpuLibsPhase()");
    expect(phase).toContain("const libsBefore = ortLibrariesNow();");
    expect(phase).toContain("runtime.gpuLibsCounts(had, now)");
    expect(fn("function gpuNoticeOpen()")).toContain("cuda12-ort-libs");
  });
});

describe("a pip download runs under the live line and the pip step limits", () => {
  const block = setup.slice(
    setup.indexOf("const isPipInstall"),
    setup.indexOf("/** The name a pinned pip step goes by"),
  );
  const make = () => {
    const seen: Array<{
      label: string;
      watch: string[];
      args: string[];
      timing: Record<string, unknown>;
    }> = [];
    const raw: string[][] = [];
    const run = new Function(
      "require",
      "quietPip",
      "root",
      "rawRun",
      "runHashed",
      `${block}\n${fn("function pipStepWatch(")}; return run;`,
    )(
      (id: string) => {
        if (id !== "./with-activity.cjs") throw new Error(id);
        return {
          pipWatchDirs: () => ["/cache", "/venv/Lib/site-packages"],
          withActivityCommand: (
            label: string,
            watch: string[],
            _exe: string,
            args: string[],
            _o: unknown,
            timing: Record<string, unknown>,
          ) => {
            seen.push({ label, watch, args, timing });
            return { status: 0 };
          },
        };
      },
      {},
      "/r",
      (_exe: string, args: string[]) => {
        raw.push(args);
        return { status: 0 };
      },
      () => ({ status: 0 }),
    ) as (exe: string, args: string[], opts?: Record<string, unknown>) => { status: number };
    return { run, seen, raw };
  };

  it("watches the -d folder too, with the pip limit, and never spawns it silently", () => {
    const t = make();
    t.run("py", ["-m", "pip", "download", "--no-deps", "onnxruntime==1.24.0", "-d", "/t/previous"]);
    expect(t.raw).toEqual([]);
    expect(t.seen).toHaveLength(1);
    expect(t.seen[0]!.label).toBe("pip");
    expect(t.seen[0]!.watch).toEqual(["/cache", "/venv/Lib/site-packages", "/t/previous"]);
    expect(t.seen[0]!.timing).toMatchObject({ combine: "max", limit: "pip" });
  });

  it("an install keeps its watch list; a non-pip command still runs plain", () => {
    const t = make();
    t.run("py", ["-m", "pip", "install", "x", "-d", "/ignored"]);
    expect(t.seen[0]!.watch).toEqual(["/cache", "/venv/Lib/site-packages"]);
    t.run("py", ["-c", "print(1)"]);
    expect(t.raw).toEqual([["-c", "print(1)"]]);
  });
});
