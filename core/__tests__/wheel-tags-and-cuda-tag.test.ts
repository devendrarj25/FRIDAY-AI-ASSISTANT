/**
 * Wheel tags of the fetch-ahead (a wheel the environment cannot install is never downloaded), the one CUDA tag of a PC,
 * and the module-state order of scripts/setup-python.cjs (no name is used before its declaration in a phase-only run).
 * Local: fake index pages, fake uv, no network, no date, no Windows.
 */
import { mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const H = (c: string) => c.repeat(64);
const ff = require_("../../scripts/fetch-file.cjs") as {
  wheelFitRank: (name: string, tags: Record<string, unknown>) => number;
  wheelLinks: (
    html: string,
    page: string,
    hashes: string[],
    tags?: Record<string, unknown>,
  ) => Array<{ url: string; sha256: string }>;
  lockWheels: (argv: string[]) => Promise<number>;
};

const WIN314 = { python: "cp314", platform: "win_amd64", freeThreaded: false };

describe("PY-2: a fetched-ahead wheel fits the interpreter that will install it", () => {
  const page = [
    ["torch-2.14.1+cu126-cp310-cp310-win_amd64.whl", "1"],
    ["torch-2.14.1+cu126-cp313-cp313-win_amd64.whl", "2"],
    ["torch-2.14.1+cu126-cp314-cp314-manylinux_2_28_x86_64.whl", "3"],
    ["torch-2.14.1+cu126-cp314-cp314t-win_amd64.whl", "4"],
    ["torch-2.14.1+cu126-cp314t-cp314t-win_amd64.whl", "5"],
    ["torch-2.14.1+cu126-cp314-cp314-win_amd64.whl", "6"],
    ["torch-2.14.1+cu126-cp315-cp315-win_amd64.whl", "7"],
  ];
  const html = page
    .map(
      ([n, c]) =>
        `<a href="/whl/cu126/${String(n).replace("+", "%2B")}#sha256=${H(String(c))}">${n}</a>`,
    )
    .join("\n");
  const all = page.map(([, c]) => H(String(c)));
  const at = "https://download.pytorch.org/whl/cu126/torch/";

  it("takes the cp314 win_amd64 wheel although cp310 is listed first and every hash is in the lock", () => {
    const hit = ff.wheelLinks(html, at, all, WIN314);
    expect(hit).toHaveLength(1);
    expect(hit[0]?.url).toContain("cp314-cp314-win_amd64");
    expect(ff.wheelLinks(html, at, all)[0]?.url).toContain("cp310");
  });

  it("follows the interpreter: cp313 gets the cp313 wheel, the free-threaded build only its own t wheel", () => {
    expect(ff.wheelLinks(html, at, all, { ...WIN314, python: "cp313" })[0]?.url).toContain(
      "cp313-cp313-win_amd64",
    );
    const t = ff.wheelLinks(html, at, all, { ...WIN314, freeThreaded: true });
    expect(t.map((x) => x.url).every((u) => /cp314t-cp314t-win_amd64/.test(u))).toBe(true);
    expect(t).toHaveLength(1);
  });

  it("fits nothing when only other Pythons or platforms exist", () => {
    const only310 = ff.wheelLinks(html, at, [H("1"), H("3")], WIN314);
    expect(only310).toEqual([]);
  });

  it("ranks the exact ABI over the stable ABI over a pure wheel, and refuses a newer abi3 or another platform", () => {
    const rank = (n: string, t = WIN314) => ff.wheelFitRank(n, t);
    expect(rank("a-1-cp314-cp314-win_amd64.whl")).toBe(3);
    expect(rank("a-1-cp39-abi3-win_amd64.whl")).toBe(2);
    expect(rank("a-1-cp315-abi3-win_amd64.whl")).toBe(0);
    expect(rank("a-1-py3-none-any.whl")).toBe(1);
    expect(rank("a-1-py3-none-win_amd64.whl")).toBe(1);
    expect(rank("a-1-cp314-cp314-win_arm64.whl")).toBe(0);
    expect(rank("a-1-cp39-abi3-win_amd64.whl", { ...WIN314, freeThreaded: true })).toBe(0);
    expect(rank("a-1-1-cp314-cp314-win_amd64.whl")).toBe(3);
    expect(
      rank("a-1-cp314-cp314-win_amd64.whl", {
        python: "",
        platform: "win_amd64",
        freeThreaded: false,
      }),
    ).toBe(0);
    expect(
      rank("a-1-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", {
        python: "cp312",
        platform: "linux_x86_64",
        freeThreaded: false,
      }),
    ).toBe(3);
  });

  it("lockWheels without the interpreter's tag fetches nothing ahead and writes an empty list", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-lockw-"));
    dirs.push(dir);
    const lock = path.join(dir, "lock.txt");
    writeFileSync(lock, `torch==2.14.1 \\\n    --hash=sha256:${H("6")}\n`);
    const out = path.join(dir, "wheels");
    const code = await ff.lockWheels([
      "--lock-wheels",
      lock,
      "--out-dir",
      out,
      "--index",
      "https://127.0.0.1:9/whl/cu126",
    ]);
    expect(code).toBe(0);
    expect(readdirSync(out)).toEqual(["prefetched.txt"]);
    expect(readFileSync(path.join(out, "prefetched.txt"), "utf8")).toBe("");
  });

  it("the training kit drops stale wheels of another ABI from an earlier run", () => {
    const kit = require_("../../scripts/setup-training.cjs") as {
      preloadLargeWheels: (c: Record<string, unknown>) => number;
    };
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stale-"));
    dirs.push(dir);
    const wheelDir = path.join(dir, "cache", "wheels", "kit");
    require_("node:fs").mkdirSync(wheelDir, { recursive: true });
    writeFileSync(path.join(wheelDir, "torch-2.14.1+cu126-cp310-cp310-win_amd64.whl"), "x");
    writeFileSync(path.join(wheelDir, "torch-2.14.1+cu126-cp314-cp314-win_amd64.whl"), "x");
    kit.preloadLargeWheels({
      uv: "uv",
      env: { name: "kit", python: "3.14", indexUrl: ["https://download.pytorch.org/whl/cu126"] },
      dir: "/env",
      lockFile: "/lock.txt",
      python: "/env/python",
      root: dir,
      uvEnv: {},
      platform: "win32",
      probeTags: () => ({ stdout: "cp314 win_amd64 0" }),
      log: () => undefined,
      exists: () => false,
      readFile: () => "",
      exec: () => ({ status: 1 }),
    });
    expect(readdirSync(wheelDir)).toEqual(["torch-2.14.1+cu126-cp314-cp314-win_amd64.whl"]);
  });
});

describe("PY-3: one CUDA tag for the PC across the training environments", () => {
  const kit = require_("../../scripts/setup-training.cjs") as {
    resolveCommonTorchTag: (
      ctx: Record<string, unknown>,
      wants: Array<{ minor: string; packages: string[] }>,
    ) => { tag?: string; versions?: Record<string, string>; reason?: string; none?: boolean };
    resolveTorchTag: (
      ctx: Record<string, unknown>,
      minor: string,
      packages: string[],
    ) => { tag?: string; version?: string };
    indexTagOf: (u: string) => string;
    gpuTorchPolicy: (m: unknown) => Record<string, unknown>;
  };
  // A fake uv: cu132 has torch for 3.13 only, cu130 and cu126 for both.
  const have: Record<string, string[]> = {
    cu132: ["3.13"],
    cu130: ["3.13", "3.14"],
    cu126: ["3.13", "3.14"],
  };
  const run = (args: string[]) => {
    const tag = /whl\/(cu\d{3})/.exec(args.join(" "))?.[1] || "";
    const minor = args[args.indexOf("--python-version") + 1] || "";
    return have[tag]?.includes(minor)
      ? { status: 0, stdout: `torch==2.15.0+${tag}\n` }
      : { status: 1, stdout: "", stderr: "no matching distribution" };
  };
  const policy = kit.gpuTorchPolicy({});
  const ctx = {
    card: { driver: "610.88", computeCap: 7.5 },
    policy,
    uv: "uv",
    platform: "win32",
    run,
    driverCuda: "13.2",
    available: ["cu132", "cu130", "cu128", "cu126"],
  };
  const wants = [
    { minor: "3.14", packages: ["torch", "torchvision"] },
    { minor: "3.13", packages: ["torch"] },
  ];

  it("takes the newest tag that holds torch for every Python minor, not the newest of one", () => {
    const common = kit.resolveCommonTorchTag(ctx, wants);
    expect(common.tag).toBe("cu130");
    expect(common.versions).toEqual({ "3.14": "2.15.0+cu130", "3.13": "2.15.0+cu130" });
  });

  it("an environment is offered the PC's tag first, and still finds its own when that tag has no wheel", () => {
    expect(kit.resolveTorchTag({ ...ctx, preferred: "cu130" }, "3.13", ["torch"]).tag).toBe(
      "cu130",
    );
    // without a preference the newest tag of that Python wins (the old split between environments)
    expect(kit.resolveTorchTag(ctx, "3.13", ["torch"]).tag).toBe("cu132");
    expect(kit.resolveTorchTag({ ...ctx, preferred: "cu126" }, "3.14", ["torch"]).tag).toBe(
      "cu126",
    );
  });

  it("no card, nothing to plan, or no common tag is reported, never guessed", () => {
    expect(kit.resolveCommonTorchTag({ ...ctx, card: null }, wants).none).toBe(true);
    expect(kit.resolveCommonTorchTag(ctx, []).none).toBe(true);
    const none = kit.resolveCommonTorchTag(
      { ...ctx, run: () => ({ status: 1, stdout: "" }) },
      wants,
    );
    expect(none.tag).toBeUndefined();
    expect(none.reason).toMatch(/holds torch for Python 3\.14 and 3\.13/);
  });

  it("reads the tag of a torch index address", () => {
    expect(kit.indexTagOf("https://download.pytorch.org/whl/cu126")).toBe("cu126");
    expect(kit.indexTagOf("https://pypi.org/simple")).toBe("");
  });

  it("brain compiles and installs from the PC's tag and falls back to its committed lock's own tag", () => {
    const source = read("scripts/setup-training.cjs");
    expect(source).toContain("indexUrl: [`${policy.indexBase}/${wantTag}`]");
    expect(source).toMatch(/the lock's own \$\{own\} is tried/);
    expect(source).toContain("installEnv = env;");
  });
});

describe("PY-1: module state used by a phase-only run is declared before the first finishRun()", () => {
  it("every name finishRun() reaches is declared above the first top-level finishRun() call", () => {
    const text = read("scripts/setup-python.cjs");
    const firstCall = text.search(/^\s{2}finishRun\(\);$/m);
    expect(firstCall).toBeGreaterThan(-1);
    for (const name of [
      "cardMemo",
      "pipBefore",
      "pyVersionMemo",
      "ortResolved",
      "bundleReads",
      "planMemo",
      "ranRuntimes",
      "notedOnce",
    ]) {
      const decl = text.search(new RegExp(`^(?:let|const) ${name}\\b`, "m"));
      expect(decl, `${name} is declared`).toBeGreaterThan(-1);
      expect(decl, `${name} is declared before the first finishRun()`).toBeLessThan(firstCall);
      expect(text.match(new RegExp(`^(?:let|const) ${name}\\b`, "gm"))).toHaveLength(1);
    }
  });

  it("a ReferenceError in the pin lookup is not turned into 'no pin'", () => {
    const text = read("scripts/setup-python.cjs");
    expect(text).toMatch(/if \(error instanceof ReferenceError\) throw error;/);
  });
});

describe("PY-4 and PY-5: one filter for marker-excluded pins, and honest GPU wheel text", () => {
  it("the capability install and the voice runtime check share pinsForThisPc and name a pin once", () => {
    const text = read("scripts/setup-python.cjs");
    expect(text.match(/pinsForThisPc\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(text).toContain("notedOnce");
    const phase = text.slice(text.indexOf("function voiceRuntimesPhase()"));
    expect(phase).toContain("notHereNames.has(check.pip)");
    expect(phase.slice(0, phase.indexOf("for (const check of VOICE_RUNTIME_CHECKS)"))).toContain(
      "pinsForThisPc",
    );
  });

  it("the wording says what cannot be installed and why, without 'are PyPI could not'", () => {
    const text = read("scripts/setup-python.cjs");
    expect(text).not.toContain("are ${bundleWhy(");
    expect(text).toContain("cannot be installed: ${bundleWhy(name)}");
    expect(text).toContain("pypi.nvidia.com");
    const engines = require_("../../electron/engine-install.cjs") as {
      bundleWheelStatus: (
        id: string,
        o: Record<string, unknown>,
      ) => { state: string; reason?: string };
    };
    const dir = mkdtempSync(path.join(tmpdir(), "friday-bundle-"));
    dirs.push(dir);
    const status = engines.bundleWheelStatus("cuda13-libs", { root: dir, python: "cp314" });
    expect(["unresolved", "unavailable"]).toContain(status.state);
    if (status.state === "unresolved")
      expect(status.reason).toMatch(/index could not be read|no wheel for cp314/);
  });
});
