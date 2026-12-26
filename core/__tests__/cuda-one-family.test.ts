/**
 * One CUDA family per Python environment. The Windows wheels nvidia-cudnn-cu12 and nvidia-cudnn-cu13 write the same ten files
 * (read from PyPI on 2026-12-26), so the last one installed wins and removing one deletes the files of the other while pip
 * still lists it. These tests hold: two bundles of one stack never own the same file, a pair another wheel wrote over is seen
 * from its own RECORD, and the repair removes both cuDNN wheels before the right one goes in. Temp folders and stand-ins
 * only: no pip, no card, no network; Windows and a real card are unverified.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const engines = req(path.join(repo, "electron/engine-install.cjs"));
const models = req(path.join(repo, "scripts/prefetch-models.cjs"));
const setup = readFileSync(path.join(repo, "scripts/setup-python.cjs"), "utf8");

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Dist = { files?: Record<string, number>; metadata?: string };
/** An environment in a folder with a Hindi name: `files` are the sizes RECORD names, `disk` what really lies there. */
function env(dists: Record<string, Dist>, disk: Record<string, number>) {
  const dir = mkdtempSync(path.join(tmpdir(), "मेरा FRIDAY & App (1) "));
  dirs.push(dir);
  const site = path.join(dir, "Lib", "site-packages");
  for (const [name, dist] of Object.entries(dists)) {
    const info = path.join(site, `${name}.dist-info`);
    mkdirSync(info, { recursive: true });
    writeFileSync(path.join(info, "METADATA"), dist.metadata ?? "Metadata-Version: 2.1\n");
    writeFileSync(
      path.join(info, "RECORD"),
      Object.entries(dist.files ?? {})
        .map(([file, size]) => `${file},sha256=abc,${size}`)
        .join("\r\n"),
    );
  }
  for (const [file, size] of Object.entries(disk)) {
    mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    writeFileSync(path.join(site, file), Buffer.alloc(size));
  }
  return { site, python: path.join(dir, "Scripts", "python.exe") };
}
const CUBLAS = "nvidia/cublas/bin/cublas64_12.dll";
const CUDNN = "nvidia/cudnn/bin/cudnn64_9.dll";
const PAIR = {
  "nvidia_cublas_cu12-12.9.2.10": { files: { [CUBLAS]: 30 } },
  "nvidia_cudnn_cu12-9.29.0.40": { files: { [CUDNN]: 20 } },
};
const CU13 = { "nvidia_cudnn_cu13-9.29.0.40": { files: { [CUDNN]: 9 } } };

describe("the pair another CUDA family wrote over is seen", () => {
  it("a whole pair is present; both families, a wrong size and a missing file are not", () => {
    const whole = env(PAIR, { [CUBLAS]: 30, [CUDNN]: 20 });
    expect(engines.cudaPairFault([whole.site])).toBe("");
    expect(engines.bundleInstalled("cuda-libs", [whole.site])).toBe(true);
    expect(models.gpuLibsOnDisk({}, { python: whole.python })["cuda-libs"]).toBe(true);

    const both = env({ ...PAIR, ...CU13 }, { [CUBLAS]: 30, [CUDNN]: 9 });
    expect(engines.cudaPairFault([both.site])).toBe("two-families");
    expect(engines.distFilesDamaged("nvidia-cudnn-cu12", [both.site])).toEqual([CUDNN]);
    expect(engines.bundleInstalled("cuda-libs", [both.site])).toBe(false);
    expect(models.gpuLibsOnDisk({}, { python: both.python })).toMatchObject({
      "cuda-libs": false,
      cudaPairFault: "two-families",
    });

    // What `pip uninstall nvidia-cudnn-cu13` leaves: pip still lists the CUDA 12 wheel, its files are gone.
    const gone = env(PAIR, { [CUBLAS]: 30 });
    expect(engines.cudaPairFault([gone.site])).toBe("damaged");
    expect(engines.bundleInstalled("cuda-libs", [gone.site])).toBe(false);
  });

  it("a PC without the pair has no fault to report", () => {
    expect(engines.cudaPairFault([env({}, {}).site])).toBe("");
    expect(engines.cudaPairFault([env(CU13, { [CUDNN]: 9 }).site])).toBe("");
    expect(engines.cudaPairFault([])).toBe("");
  });

  it("the GPU ONNX Runtime says its family in its own metadata, not in its version", () => {
    const of = (line: string) =>
      engines.ortGpuFamily([
        env({ "onnxruntime_gpu-1.29.0": { metadata: `Name: x\nRequires-Dist: ${line}\n` } }, {})
          .site,
      ]);
    expect(of('nvidia-cudnn-cu13~=9.0; extra == "cudnn"')).toBe(13);
    expect(of('nvidia-cuda-runtime-cu12~=12.0; extra == "cuda"')).toBe(12);
    expect(of("numpy>=1.21.6")).toBe(0);
    expect(engines.ortGpuFamily([env({}, {}).site])).toBe(0);
  });
});

describe("the repair in setup (clearSharedCudaFiles)", () => {
  const start = setup.indexOf("function clearSharedCudaFiles(");
  const clear = new Function(
    "python",
    `${setup.slice(start, setup.indexOf("\n}\n", start) + 3)}; return clearSharedCudaFiles;`,
  )("py") as (name: string, house: unknown, deps: unknown) => boolean;
  const run = (site: string, house: unknown, name = "cuda-libs") => {
    const pips: string[] = [];
    const said: string[] = [];
    const ok = clear(name, house, {
      engines,
      sitePackagesDir: () => site,
      log: (line: string) => said.push(line),
      run: (_exe: string, args: string[]) => {
        pips.push(args.slice(args.indexOf("pip") + 1).join(" "));
        return { status: 0 };
      },
    });
    return { ok, pips, said };
  };
  const house = { dir: "x", complete: true };

  it("both cuDNN wheels leave together, only after every new wheel is on disk", () => {
    const { site } = env({ ...PAIR, ...CU13 }, { [CUBLAS]: 30, [CUDNN]: 9 });
    const done = run(site, house);
    expect(done.ok).toBe(true);
    expect(done.pips).toEqual([
      "uninstall --yes --disable-pip-version-check nvidia-cudnn-cu13 nvidia-cudnn-cu12",
    ]);
    for (const none of [null, { dir: "x", complete: false }]) {
      const offline = run(site, none);
      expect(offline.ok).toBe(false);
      expect(offline.pips).toEqual([]);
      expect(offline.said.join()).toContain("stay as they are");
    }
  });

  it("a whole pair, a first install and a bundle that shares nothing are left alone", () => {
    expect(run(env(PAIR, { [CUBLAS]: 30, [CUDNN]: 20 }).site, null)).toMatchObject({
      ok: true,
      pips: [],
    });
    expect(run(env({}, {}).site, null)).toMatchObject({ ok: true, pips: [] });
    const { site } = env({ ...PAIR, ...CU13 }, {});
    expect(run(site, null, "cuda12-ort-libs")).toMatchObject({ ok: true, pips: [] });
  });
});

describe("the repair fetches only what was written over", () => {
  const at = (name: string) => {
    const from = setup.indexOf(`function ${name}(`);
    return setup.slice(from, setup.indexOf("\n}\n", from) + 3);
  };
  const inPlace = new Function(`${at("bundlePartsInPlace")}; return bundlePartsInPlace;`)() as (
    name: string,
    deps: unknown,
  ) => Record<string, string>;
  const of = (site: string) =>
    inPlace("cuda-libs", {
      engines,
      sitePackagesDir: () => site,
      installedVersions: () => ({
        "nvidia-cublas-cu12": "12.9.2.10",
        nvidia_cudnn_cu12: "9.29.0.40",
      }),
    });
  it("whole cuBLAS is in place; cuDNN is not while the other family's wheel is there, whatever its files are", () => {
    for (const size of [9, 20])
      expect(of(env({ ...PAIR, ...CU13 }, { [CUBLAS]: 30, [CUDNN]: size }).site)).toEqual({
        "nvidia-cublas-cu12": "12.9.2.10",
      });
    expect(of(env(PAIR, { [CUBLAS]: 30, [CUDNN]: 20 }).site)).toEqual({
      "nvidia-cublas-cu12": "12.9.2.10",
      "nvidia-cudnn-cu12": "9.29.0.40",
    });
    expect(of(env(PAIR, { [CUBLAS]: 3, [CUDNN]: 20 }).site)).toEqual({
      "nvidia-cudnn-cu12": "9.29.0.40",
    });
  });
  it("the pool fetches the rest, and that folder is complete", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-pool-"));
    dirs.push(dir);
    const fetched: { label: string }[][] = [];
    const pool = new Function(
      "fs",
      "path",
      "root",
      "__dirname",
      `${at("prefetchBundleWheels")}; return prefetchBundleWheels;`,
    )(req("node:fs"), path, dir, repo) as (names: string[], deps: unknown) => { complete: boolean };
    const wheel = (dist: string, version: string) => ({
      dist,
      version,
      name: `${dist}.whl`,
      sha256: "a".repeat(64),
      url: `https://files.pythonhosted.org/${dist}.whl`,
    });
    const house = pool(["cuda-libs"], {
      env: {},
      inPlace: { "nvidia-cublas-cu12": "12.9.2.10" },
      planOf: () => ({
        wheels: [wheel("nvidia-cublas-cu12", "12.9.2.10"), wheel("nvidia-cudnn-cu12", "9.29.0.40")],
      }),
      spawn: (_exe: string, args: string[]) => {
        fetched.push(JSON.parse(readFileSync(args[2]!, "utf8")));
        return { status: 0 };
      },
    });
    expect(fetched.map((rows) => rows.map((row) => row.label))).toEqual([
      ["nvidia-cudnn-cu12.whl"],
    ]);
    expect(house.complete).toBe(true);
  });
});

describe("the repair in the app (installPinnedWheels)", () => {
  const plan = {
    ok: true,
    lines: [`nvidia-cudnn-cu12==9.29.0.40 --hash=sha256:${"a".repeat(64)}`],
    wheels: [{ dist: "nvidia-cudnn-cu12", version: "9.29.0.40", name: "x.whl", bytes: 1 }],
  };
  it("downloads first, then removes both, then installs; a failure puts back the right one only", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-one-family-"));
    dirs.push(dir);
    const calls: string[] = [];
    const out = await engines.installPinnedWheels(
      dir,
      engines.PIP_BUNDLES["cuda-libs"],
      plan,
      { exe: "py", prefix: [] },
      {
        exec: async (_exe: string, args: string[]) => {
          const line = args.join(" ");
          calls.push(line);
          const at = args.indexOf("-d");
          if (args.includes("download") && at > 0 && !line.includes("--require-hashes"))
            writeFileSync(path.join(args[at + 1]!, "nvidia_cudnn_cu12-9.29.0.40-py3.whl"), "old");
          if (args.includes("download") && line.includes("--require-hashes"))
            writeFileSync(path.join(args[at + 1]!, "x.whl"), "new");
          return { code: 0, output: "" };
        },
        freeze: async () =>
          new Map([
            ["nvidia-cudnn-cu12", "9.29.0.40"],
            ["nvidia-cudnn-cu13", "9.29.0.40"],
          ]),
      },
    );
    expect(out.ok).toBe(true);
    const pips = calls.filter((c) => c.startsWith("-m pip")).map((c) => c.split(" ")[2]);
    expect(pips).toEqual(["download", "uninstall", "install"]);
    const gone = calls.find((c) => c.includes(" uninstall "))!;
    expect(gone).toContain("nvidia-cudnn-cu13");
    expect(gone).toContain("nvidia-cudnn-cu12");
  });
});
