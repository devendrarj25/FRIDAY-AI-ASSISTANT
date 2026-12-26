/**
 * Python packages and runtimes follow the newest-release rule: a real PEP 440 / semver compare, a stored answer is only an
 * offline fallback, a build that is already the newest is reused with nothing downloaded, and one run reads each source once.
 * Everything is injected (resolvers, fetchers, pip): no network and no dependence on today's date. Linux evidence only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const engines = require_(path.join(root, "electron/engine-install.cjs"));
const library = require_(path.join(root, "electron/local-library.cjs"));
const cudaTags = require_(path.join(root, "electron/cuda-tags.cjs"));
const policy = require_(path.join(root, "scripts/update-policy.cjs"));
const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const fn = (signature: string) => {
  const start = setup.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return setup.slice(start, setup.indexOf("\n}\n", start) + 3);
};

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-pyrt-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("comparePep440 (the one version compare of the Python items)", () => {
  const cmp = engines.comparePep440 as (a: string, b: string) => number;
  it("orders releases numerically, not as text", () => {
    expect(cmp("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(cmp("2.0", "2.0.0")).toBe(0);
    expect(cmp("1.2.3", "1.2.4")).toBeLessThan(0);
  });
  it("a pre-release is older than its final, post is newer, dev is older than everything of its release", () => {
    expect(cmp("2.0.0rc1", "2.0.0")).toBeLessThan(0);
    expect(cmp("2.0.0", "2.0.0rc1")).toBeGreaterThan(0);
    expect(cmp("1.2.3.post1", "1.2.3")).toBeGreaterThan(0);
    expect(cmp("1.2.3.dev1", "1.2.3")).toBeLessThan(0);
    expect(cmp("1.2.3.dev1", "1.2.3rc1")).toBeLessThan(0);
    expect(cmp("2.0.0a1", "2.0.0b1")).toBeLessThan(0);
    expect(cmp("2.0.0b2", "2.0.0rc1")).toBeLessThan(0);
  });
  it("an epoch wins and a local label is ignored", () => {
    expect(cmp("1!0.1", "9.9")).toBeGreaterThan(0);
    expect(cmp("1.22.0+cu12", "1.22.0")).toBe(0);
  });
  it("names pre-releases so they are never taken as the newest", () => {
    for (const v of ["2.0.0rc1", "1.2.3.dev1", "3.0a2", "1.0b1"])
      expect(engines.isPrereleaseVersion(v), v).toBe(true);
    for (const v of ["2.0.0", "1.2.3.post1", "0.165.1"])
      expect(engines.isPrereleaseVersion(v), v).toBe(false);
  });
  it("setup-python's olderVersion uses it", () => {
    expect(fn("function olderVersion(")).toContain("comparePep440");
    expect(setup).toContain("isPrereleaseVersion(latest)");
  });
});

describe("Ollama / runner tag compare", () => {
  it("a pre-release is never newer than the final, and a final is newer than its pre-release", () => {
    expect(library.newerTag("0.41.0-rc1", "0.41.0")).toBe(false);
    expect(library.newerTag("0.42.0-rc1", "0.41.0")).toBe(false);
    expect(library.newerTag("0.41.0", "0.41.0-rc1")).toBe(true);
    expect(library.newerTag("v0.41.1", "0.41.0")).toBe(true);
    expect(library.newerTag("0.41.0", "0.41.0")).toBe(false);
  });
  it("llama.cpp b-tags still compare as build numbers", () => {
    expect(library.newerTag("b9001", "b8999")).toBe(true);
    expect(library.newerTag("b8999", "b9001")).toBe(false);
  });
});

describe("onnxRuntimeBuild reads the version and counts a healthy DirectML build", () => {
  const spawn = (payload: object) => () => ({ status: 0, stdout: `${JSON.stringify(payload)}\n` });
  it("DirectML with DmlExecutionProvider is present, and its version is read", () => {
    const got = engines.onnxRuntimeBuild("python", {
      spawnSync: spawn({
        dists: ["onnxruntime-directml"],
        providers: ["DmlExecutionProvider", "CPUExecutionProvider"],
        versions: { "onnxruntime-directml": "1.23.2" },
      }),
    });
    expect(got).toMatchObject({ present: true, gpu: false, directml: true });
    expect(got.versions["onnxruntime-directml"]).toBe("1.23.2");
  });
  it("a CUDA build keeps gpu true and carries its version", () => {
    const got = engines.onnxRuntimeBuild("python", {
      spawnSync: spawn({
        dists: ["onnxruntime-gpu"],
        providers: ["CUDAExecutionProvider"],
        versions: { "onnxruntime-gpu": "1.26.0" },
      }),
    });
    expect(got).toMatchObject({ gpu: true, directml: false });
  });
});

describe("ortIsCurrent: reuse when installed >= newest, swap when older", () => {
  const make = (newest: string | null, driverTier = "cuda13") => {
    const text = `${fn("function ortIsCurrent(")}; return ortIsCurrent;`;
    return new Function(
      "engineTables",
      "capture",
      "python",
      "nvidiaDriverVersion",
      "pinnedGpuOrtLines",
      text,
    )(
      () => ({ comparePep440: engines.comparePep440, gpuStackFor: () => ({ tier: driverTier }) }),
      () => ({ stdout: "cp312" }),
      "python",
      () => "581.15",
      () => (newest ? { version: newest, line: `onnxruntime-gpu==${newest}` } : null),
    ) as (have: { tier: string; version: string }) => boolean;
  };
  it("equal or newer installed is current (nothing is downloaded)", () => {
    expect(make("1.26.0")({ tier: "cuda", version: "1.26.0" })).toBe(true);
    expect(make("1.26.0")({ tier: "cuda", version: "1.27.0" })).toBe(true);
  });
  it("an older installed GPU build is not current, a release candidate does not count as newer", () => {
    expect(make("1.26.0")({ tier: "cuda", version: "1.22.0" })).toBe(false);
    expect(make("1.26.0")({ tier: "cuda", version: "1.26.0rc1" })).toBe(false);
  });
  it("the newest unreadable (offline) keeps the build that works", () => {
    expect(make(null)({ tier: "cuda", version: "1.22.0" })).toBe(true);
  });
  it("a DirectML build is current at the newest DirectML wheel, and not when the driver now fits CUDA", () => {
    expect(make("1.23.2", "directml")({ tier: "directml", version: "1.23.2" })).toBe(true);
    expect(make("1.23.2", "cuda13")({ tier: "directml", version: "1.23.2" })).toBe(false);
  });
});

describe("the resolver is asked for the newest wheel, a stored answer is the fallback", () => {
  it("pinnedGpuOrtLines asks even when a stored wheel exists, once per key", () => {
    const body = fn("function pinnedGpuOrtLines(");
    expect(body).toContain("!ortResolved.has(key)");
    expect(body).not.toMatch(/if \(!hit && \/\^cp/);
  });
  it("resolveBundleWheels asks every part, and keeps a fitting stored answer only when the index is unreachable", async () => {
    const dir = tmp();
    const calls: string[] = [];
    const resolve = async (id: string) => {
      calls.push(id);
      return { ok: false, offline: true };
    };
    await engines.resolveBundleWheels(["cuda-libs"], { root: dir, resolve });
    expect(calls.sort()).toEqual(["wheel:nvidia-cublas-cu12", "wheel:nvidia-cudnn-cu12"]);
  });
});

describe("installPinnedWheels reuses what is already the newest", () => {
  const plan = {
    ok: true,
    lines: ["nvidia-cublas-cu12==12.9.2.10 --hash=sha256:" + "a".repeat(64)],
    wheels: [{ dist: "nvidia-cublas-cu12", version: "12.9.2.10", name: "x.whl", bytes: 1 }],
  };
  const run = async (installed: string | null, extra: Record<string, unknown> = {}) => {
    const execs: string[][] = [];
    const out = await engines.installPinnedWheels(
      tmp(),
      engines.PIP_BUNDLES["cuda-libs"],
      plan,
      { exe: "python", prefix: [] },
      {
        exec: async (_exe: string, args: string[]) => {
          execs.push(args);
          return { code: 0, output: "" };
        },
        freeze: async () => new Map(installed ? [["nvidia-cublas-cu12", installed]] : []),
        ...extra,
      },
    );
    return { out, execs };
  };
  it("installed == newest: no pip call at all (one look at its own files)", async () => {
    const { out, execs } = await run("12.9.2.10");
    expect(out).toMatchObject({ ok: true, reused: true });
    expect(execs.filter((args) => args.includes("pip"))).toEqual([]);
    expect(execs).toEqual([["-c", engines.DAMAGED_FILES_PROBE, "nvidia-cublas-cu12"]]);
  });
  it("installed == newest but its files were written over: it is put in again", async () => {
    const { out } = await run("12.9.2.10", {
      exec: async (_exe: string, args: string[]) => ({
        code: args.includes(engines.DAMAGED_FILES_PROBE) ? 0 : 1,
        output: args.includes(engines.DAMAGED_FILES_PROBE) ? "damaged 3" : "",
      }),
    });
    expect(out.reused).not.toBe(true);
  });
  it("installed newer than the plan is kept too", async () => {
    expect((await run("12.10.0.1")).out.reused).toBe(true);
  });
  it("older or missing is downloaded (never reused)", async () => {
    expect((await run("12.4.5.8")).execs.length).toBeGreaterThan(0);
    expect((await run(null)).execs.length).toBeGreaterThan(0);
  });
  it("a repair (force) never reuses", async () => {
    expect((await run("12.9.2.10", { force: true })).execs.length).toBeGreaterThan(0);
  });
});

describe("the llama.cpp release list is read once per run", () => {
  const release = {
    ok: true,
    version: "9001",
    tag: "b9001",
    assets: [
      { name: "llama-b9001-bin-win-cpu-x64.zip", url: "https://x/y.zip", sha256: "b".repeat(64) },
    ],
  };
  it("a second stage of the same run reuses the answer, from memory and from the run file", async () => {
    const dir = tmp();
    let reads = 0;
    const resolveLatest = async () => (reads++, release);
    const memo = new Map();
    const first = await engines.resolvedLlamaPin({
      resolveLatest,
      memo,
      runId: "run-1",
      root: dir,
    });
    const second = await engines.resolvedLlamaPin({
      resolveLatest,
      memo,
      runId: "run-1",
      root: dir,
    });
    // another process of the same run: no memory, the file written by the first stage
    const third = await engines.resolvedLlamaPin({
      resolveLatest,
      memo: new Map(),
      runId: "run-1",
      root: dir,
    });
    expect(reads).toBe(1);
    expect(second).toEqual(first);
    expect(third?.tag).toBe("b9001");
  });
  it("a new run id reads again; a run with no id always reads fresh", async () => {
    const dir = tmp();
    let reads = 0;
    const resolveLatest = async () => (reads++, release);
    const memo = new Map();
    await engines.resolvedLlamaPin({ resolveLatest, memo, runId: "run-1", root: dir });
    await engines.resolvedLlamaPin({ resolveLatest, memo, runId: "run-2", root: dir });
    expect(reads).toBe(2);
    await engines.resolvedLlamaPin({ resolveLatest, memo, runId: "", root: dir });
    await engines.resolvedLlamaPin({ resolveLatest, memo, runId: "", root: dir });
    expect(reads).toBe(4);
  });
});

describe("update policy: every run looks once, not once a day", () => {
  it("dueThisRun is true until this run id recorded the check, and never when updates are off", () => {
    const dir = tmp();
    const env = { FRIDAY_RUN_ID: "r1" } as NodeJS.ProcessEnv;
    expect(policy.dueThisRun("python-packages", { env, root: dir })).toBe(true);
    policy.markChecked("python-packages", { env, root: dir });
    expect(policy.dueThisRun("python-packages", { env, root: dir })).toBe(false);
    expect(policy.dueThisRun("python-packages", { env: { FRIDAY_RUN_ID: "r2" }, root: dir })).toBe(
      true,
    );
    expect(
      policy.dueThisRun("python-packages", { env: { CI: "1", FRIDAY_RUN_ID: "r3" }, root: dir }),
    ).toBe(false);
  });
  it("setup-python decides with it, and Ollama no longer waits for the day stamp", () => {
    expect(setup).toContain('updatePolicy.dueThisRun("python-packages")');
    const prefetch = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    expect(prefetch).not.toContain('updatePolicy.due("ollama"');
  });
});

describe("CUDA tag listings are read once per run and keep the last good one", () => {
  const page = (tags: string[]) => ({
    ok: true,
    text: async () => tags.map((t) => `<a>${t}/</a>`).join(""),
  });
  it("one read per run id; an unreadable page falls back to the last good listing, then to null", async () => {
    const dir = tmp();
    let reads = 0;
    const ok = async () => (reads++, page(["cu126", "cu130", "cu132"]));
    const first = await cudaTags.fetchIndexTags("https://i/whl/", ok, { runId: "r", root: dir });
    await cudaTags.fetchIndexTags("https://i/whl/", ok, { runId: "r", root: dir });
    expect(reads).toBe(1);
    expect(first).toEqual(["cu126", "cu130", "cu132"]);
    const down = async () => {
      throw new Error("offline");
    };
    expect(
      await cudaTags.fetchIndexTags("https://i/whl/", down, { runId: "other", root: dir }),
    ).toEqual(first);
    expect(
      await cudaTags.fetchIndexTags("https://i/whl/", down, { runId: "x", root: tmp() }),
    ).toBeNull();
  });
});

describe("the ledger records the Python items", () => {
  it("setup-python records action/newest/checkedAt/runId and skips an item this run already found current", () => {
    expect(setup).toContain("function recordItem(");
    expect(setup).toContain("checkedThisRun");
    const body = fn("function installGpuOnnxRuntime()");
    expect(body).toContain('checkedAction("package:onnxruntime-gpu") === "reuse"');
    expect(body).toMatch(/recordItem\(\s*"package:onnxruntime-gpu"/);
  });
});

describe("llama.cpp reuse reads what the binary says and the build this PC gets today", () => {
  const SERVER = process.platform === "win32" ? "llama-server.exe" : "llama-server";
  const facts = {
    ramGb: 16,
    gpus: [],
    gpuVendor: null,
    vramFreeGb: null,
    cudaReady: false,
    vulkan: false,
    cpu: { avx2: true, avx512: false },
    cuda: { driverCuda: null },
  };
  const spec = () => engines.ENGINES["llama.cpp"];
  const sha = (t: string) => require_("node:crypto").createHash("sha256").update(t).digest("hex");
  const rel = (tag: string) => {
    const name = `llama-${tag}-bin-win-cpu-x64.zip`;
    return {
      ok: true,
      version: tag.replace(/^b/, ""),
      tag,
      source: "github-list",
      assets: [{ name, url: `https://x/${name}`, bytes: 10, sha256: sha(name) }],
    };
  };
  const deps = (downloads: string[], output: string) => ({
    download: async (url: string, dest: string) => {
      downloads.push(url);
      require_("node:fs").mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, decodeURIComponent(url.split("/").pop()!));
    },
    extract: async (_z: string, to: string) => {
      require_("node:fs").mkdirSync(to, { recursive: true });
      writeFileSync(path.join(to, SERVER), "server");
      return { ok: true };
    },
    health: async () => ({ ok: true, output }),
    diskFree: () => 50 * 1024 ** 3,
    now: () => 1_800_000_000_000,
  });

  it("parses the build number of llama-server --version", () => {
    expect(engines.parseBuildNumber("version: 9001 (a1b2c3d)\nbuilt with clang")).toBe(9001);
    expect(engines.parseBuildNumber("llama-server")).toBe(0);
    expect(engines.parseBuildNumber("")).toBe(0);
  });

  it("the binary that says the marker's build is reused; one that says another build is installed again", async () => {
    const dir = tmp();
    const first: string[] = [];
    await engines.installEngine(
      dir,
      spec(),
      { release: rel("b9001"), facts },
      deps(first, "version: 9001 (x)"),
    );
    expect(first).toHaveLength(1);
    const same: string[] = [];
    const kept = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b9001"), facts },
      deps(same, "version: 9001 (x)"),
    );
    expect(kept).toMatchObject({ ok: true, reused: true });
    expect(same).toEqual([]);
    const swapped: string[] = [];
    const again = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b9001"), facts },
      deps(swapped, "version: 8000 (hand-copied)"),
    );
    expect(again.reused).toBeFalsy();
    expect(swapped).toHaveLength(1);
  });

  it("another variant of the same tag for this PC today is not reused", async () => {
    const dir = tmp();
    const first: string[] = [];
    await engines.installEngine(
      dir,
      spec(),
      { release: rel("b9001"), facts },
      deps(first, "version: 9001 (x)"),
    );
    const marker = path.join(dir, "runtime", "engines", "llama.cpp");
    const folder = require_("node:fs").readdirSync(marker)[0];
    const file = path.join(marker, folder, ".friday-engine.json");
    const written = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...written, variant: "cuda-12.4-older" }));
    const log: string[] = [];
    const out = await engines.installEngine(
      dir,
      spec(),
      { release: rel("b9001"), facts },
      deps(log, "version: 9001 (x)"),
    );
    expect(out.reused).toBeFalsy();
    expect(log).toHaveLength(1);
  });
});

describe("engines are recorded once with what was compared", () => {
  it("recordEngine writes action, version, newest, runId and an inventory path for Ollama and llama.cpp", () => {
    const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
    const ledger = require_(path.join(root, "scripts/setup-ledger.cjs"));
    const dir = tmp();
    const exe = path.join(dir, "ollama.exe");
    writeFileSync(exe, "x");
    expect(
      prefetch.recordEngine(
        dir,
        "ollama",
        { version: "0.9.0", newest: "0.9.5", action: "update", path: exe, home: "machine" },
        { env: { FRIDAY_RUN_ID: "run-3" } },
      ),
    ).toBe(true);
    const item = ledger.readLedger({ root: dir }).items["engine:ollama"];
    expect(item).toMatchObject({
      state: "verified",
      kind: "engine",
      version: "0.9.0",
      newest: "0.9.5",
      action: "update",
      runId: "run-3",
    });
    expect(ledger.checkedThisRun("engine:ollama", "run-3", { root: dir })).toMatchObject({
      action: "update",
      newest: "0.9.5",
    });
    expect(ledger.checkedThisRun("engine:ollama", "run-4", { root: dir })).toBeNull();
    expect(prefetch.recordEngine("", "x", {})).toBe(false);
  });
});
