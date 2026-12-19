/**
 * pip and uv report no byte count, so the run's network counter (electron/run-bytes.cjs) reads their download caches: the new
 * files of pip's http cache and the new wheel folders of uv's archive cache, never the venv they install into. A wheel a
 * local folder already held (the parallel pool fetched and counted it) is left out. The kernel's uv install and pip steps
 * (scripts/setup-python.cjs) and the training kits' uv steps (scripts/setup-training.cjs) feed it. Temp folders only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const runBytes = require_(path.join(root, "electron/run-bytes.cjs"));
const training = require_(path.join(root, "scripts/setup-training.cjs"));
const setup = fs.readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");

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
  const dir = fs.mkdtempSync(path.join(tmpdir(), "friday-run-bytes-cache-"));
  temps.push(dir);
  return dir;
};
const put = (file: string, size: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size));
};
/** An unpacked wheel in uv's archive cache: one folder holding the package and its dist-info. */
const unpacked = (archive: string, id: string, dist: string, size: number) => {
  put(path.join(archive, id, "pkg", "lib.bin"), size);
  fs.mkdirSync(path.join(archive, id, `${dist}.dist-info`), { recursive: true });
};
const engines = (at: string, runId: string) => runBytes.read({ root: at, runId }).engines;

describe("run-bytes: the growth of a download cache over one step", () => {
  it("counts new pip cache files and new uv archive folders, never what was there before", () => {
    const at = temp();
    const http = path.join(at, "pip", "http-v2");
    const archive = path.join(at, "uv", "archive-v0");
    put(path.join(http, "a", "old.body"), 4_000);
    unpacked(archive, "old", "jiwer-1.0", 7_000);
    // the files were there long before the step began
    const past = new Date(Date.now() - 3_600_000);
    fs.utimesSync(path.join(http, "a", "old.body"), past, past);
    const watch = runBytes.cacheWatch(
      "pip",
      { files: [http], entries: [archive] },
      { root: at, env: { FRIDAY_RUN_ID: "r1" } },
    );
    put(path.join(http, "b", "new.body"), 1_500);
    unpacked(archive, "new", "gguf-0.19", 2_500);
    expect(watch.measure()).toBe(4_000);
    expect(watch.finish()).toBe(4_000);
    // a second finish adds nothing
    expect(watch.finish()).toBe(0);
    expect(engines(at, "r1")).toEqual({ pip: 4_000 });
  });

  it("a cache folder the step creates counts whole when the folders are read at the end", () => {
    const at = temp();
    const cache = path.join(at, "uv");
    const watch = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root: at,
      env: { FRIDAY_RUN_ID: "r2" },
    });
    unpacked(path.join(cache, "archive-v0"), "w1", "torch-2.9.1+cu126", 6_000);
    put(path.join(cache, "wheels-v5", "pypi", "torch", "x.http"), 100);
    expect(watch.finish()).toBe(6_100);
    expect(engines(at, "r2")).toEqual({ uv: 6_100 });
  });

  it("leaves out the wheels a local folder already held (the parallel pool counted them)", () => {
    const at = temp();
    const cache = path.join(at, "uv");
    const local = path.join(at, "cache", "wheels", "_shared");
    put(path.join(local, "torch-2.9.1+cu126-cp312-cp312-win_amd64.whl"), 10);
    const watch = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root: at,
      env: { FRIDAY_RUN_ID: "r3" },
      localDists: () => runBytes.wheelDistsIn([local]),
    });
    unpacked(path.join(cache, "archive-v0"), "w1", "torch-2.9.1+cu126", 9_000);
    unpacked(path.join(cache, "archive-v0"), "w2", "Jiwer-1.1", 1_000);
    expect(watch.finish()).toBe(1_000);
  });

  it("one time budget bounds the whole measure: past it, no more cache folders are walked", () => {
    const at = temp();
    const cache = path.join(at, "uv");
    const spent = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root: at,
      env: { FRIDAY_RUN_ID: "r5" },
      budgetMs: -1,
    });
    unpacked(path.join(cache, "archive-v0"), "w1", "torch-2.9.1", 9_000);
    expect(spent.measure()).toBe(0);
    const open = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root: at,
      env: { FRIDAY_RUN_ID: "r6" },
    });
    unpacked(path.join(cache, "archive-v0"), "w2", "gguf-0.19", 2_000);
    expect(open.measure()).toBe(2_000);
  });

  it("counts nothing without a run id or a root, and never throws", () => {
    const at = temp();
    const cache = path.join(at, "uv");
    const idle = runBytes.cacheWatch("uv", () => runBytes.uvCacheDirs(cache), {
      root: at,
      env: {},
    });
    unpacked(path.join(cache, "archive-v0"), "w1", "a-1", 500);
    expect(idle.finish()).toBe(0);
    expect(runBytes.addForRun("uv", 10, "", {})).toBe(0);
    const broken = runBytes.cacheWatch(
      "uv",
      () => {
        throw new Error("unreadable");
      },
      { root: at, env: { FRIDAY_RUN_ID: "r4" } },
    );
    expect(broken.finish()).toBe(0);
  });

  it("names the cache folders by their pattern and reads wheel and dist-info names", () => {
    const at = temp();
    for (const name of ["http", "http-v2", "wheels", "selfcheck"])
      fs.mkdirSync(path.join(at, "pip", name), { recursive: true });
    expect(
      runBytes
        .pipHttpCacheDirs(path.join(at, "pip"))
        .map((d: string) => path.basename(d))
        .sort(),
    ).toEqual(["http", "http-v2"]);
    for (const name of ["archive-v0", "wheels-v5", "sdists-v9", "interpreter-v4"])
      fs.mkdirSync(path.join(at, "uv", name), { recursive: true });
    const uv = runBytes.uvCacheDirs(path.join(at, "uv"));
    expect(uv.entries.map((d: string) => path.basename(d))).toEqual(["archive-v0"]);
    expect(uv.files.map((d: string) => path.basename(d))).toEqual(["wheels-v5"]);
    expect(runBytes.pipHttpCacheDirs("")).toEqual([]);
    expect(runBytes.uvCacheDirs("")).toEqual({ files: [], entries: [] });
    expect(runBytes.wheelFileDist("nvidia_cuda_runtime-13.0.96-py3-none-win_amd64.whl")).toBe(
      "nvidia-cuda-runtime==13.0.96",
    );
    expect(runBytes.wheelFileDist("pkg-1.0-1-py3-none-any.whl")).toBe("pkg==1.0");
    expect(runBytes.wheelFileDist("pkg-1.0.tar.gz")).toBe("");
    unpacked(path.join(at, "a"), "e", "Torch_Audio-2.9.1", 1);
    expect(runBytes.archiveEntryDist(path.join(at, "a", "e"))).toBe("torch-audio==2.9.1");
  });
});

describe("setup-python: the kernel's uv install and pip steps feed the counter", () => {
  it("runUv counts uv's new cache wheels as `uv` once uv succeeded, never the venv", () => {
    const at = temp();
    const cache = path.join(at, "cache", "uv");
    const venv = path.join(at, "venv");
    const runUv = new Function(
      "noticeRoot",
      "quietPip",
      "process",
      "root",
      "require",
      `${fn("function runUv(")}; return runUv;`,
    )(
      () => at,
      {},
      { env: { FRIDAY_RUN_ID: "k1" } },
      at,
      () => {
        throw new Error("not loaded in this test");
      },
    ) as (plan: unknown, deps: unknown) => { status: number };
    const plan = { exe: "uv", args: ["pip", "install"], env: { UV_CACHE_DIR: cache } };
    const go = (status: number, runId: string) =>
      runUv(plan, {
        runBytes: {
          ...runBytes,
          cacheWatch: (engine: string, dirs: unknown, o: Record<string, unknown>) =>
            runBytes.cacheWatch(engine, dirs, { ...o, env: { FRIDAY_RUN_ID: runId } }),
        },
        withActivityCommand: () => {
          unpacked(path.join(cache, "archive-v0"), `w-${runId}`, `kernelpkg-${runId}`, 12_000);
          put(path.join(venv, "site-packages", `copy-${runId}.bin`), 50_000);
          return { status };
        },
      });
    expect(go(0, "k1").status).toBe(0);
    expect(engines(at, "k1")).toEqual({ uv: 12_000 });
    // a uv that failed (pip takes over) adds nothing
    expect(go(2, "k2").status).toBe(2);
    expect(engines(at, "k2")).toEqual({});
  });

  it("pipCounted counts the new files of pip's http cache as `pip`, and skips a --no-index install", () => {
    const at = temp();
    const pipCache = path.join(at, "pip-cache");
    fs.mkdirSync(path.join(pipCache, "http-v2"), { recursive: true });
    const make = (runId: string) =>
      new Function(
        "noticeRoot",
        "quietPip",
        "process",
        "require",
        `${fn("function pipNetDirs(")}\n${fn("function pipCounted(")}; return pipCounted;`,
      )(
        () => at,
        { PIP_CACHE_DIR: pipCache },
        { env: { FRIDAY_RUN_ID: runId } },
        () => {
          throw new Error("not loaded in this test");
        },
      ) as (
        exe: string,
        args: string[],
        opts: Record<string, unknown>,
        step: () => { status: number },
        deps: unknown,
      ) => { status: number };
    const deps = (runId: string) => ({
      runBytes: {
        ...runBytes,
        cacheWatch: (engine: string, dirs: unknown, o: Record<string, unknown>) =>
          runBytes.cacheWatch(engine, dirs, { ...o, env: { FRIDAY_RUN_ID: runId } }),
      },
      pipWatchDirs: () => [pipCache],
    });
    const step = (name: string) => () => {
      put(path.join(pipCache, "http-v2", "a", `${name}.body`), 30_000);
      return { status: 0 };
    };
    expect(
      make("p1")("py", ["-m", "pip", "install", "x"], {}, step("one"), deps("p1")).status,
    ).toBe(0);
    expect(engines(at, "p1")).toEqual({ pip: 30_000 });
    make("p2")(
      "py",
      ["-m", "pip", "install", "--no-index", "--find-links", "/w", "x"],
      {},
      step("two"),
      deps("p2"),
    );
    expect(engines(at, "p2")).toEqual({});
    // pip's cache turned off: nothing is written there and nothing is measured
    make("p3")(
      "py",
      ["-m", "pip", "install", "x"],
      { env: { PIP_NO_CACHE_DIR: "1" } },
      step("three"),
      deps("p3"),
    );
    expect(engines(at, "p3")).toEqual({});
  });

  it("every pip install or download of `run` goes through the counter", () => {
    const block = setup.slice(
      setup.indexOf("const run = (exe"),
      setup.indexOf("function pipNetDirs("),
    );
    expect(block).toContain("pipCounted(exe, args, opts, () =>");
  });
});

describe("setup-training: a kit's uv step adds uv's cache growth, never the environment's size", () => {
  it("uvCacheBytes watches UV_CACHE_DIR and leaves out the wheels of <root>/cache/wheels", () => {
    const at = temp();
    const cache = path.join(at, "cache", "uv");
    put(path.join(at, "cache", "wheels", "friday-train-lite", "big-1.0-py3-none-any.whl"), 10);
    const watch = training.uvCacheBytes(
      at,
      { uv_cache_dir: cache },
      { env: { FRIDAY_RUN_ID: "t1" } },
    );
    expect(watch).not.toBeNull();
    unpacked(path.join(cache, "archive-v0"), "w1", "big-1.0", 40_000);
    unpacked(path.join(cache, "archive-v0"), "w2", "small-2.0", 3_000);
    put(path.join(at, "training", "envs", "friday-train-lite", "lib", "copy.bin"), 90_000);
    expect(watch.finish()).toBe(3_000);
    expect(engines(at, "t1")).toEqual({ uv: 3_000 });
    expect(training.uvCacheBytes(at, {}, {})).toBeNull();
  });
});
