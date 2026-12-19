/**
 * Local runners and engine wheels resolve to the newest official release at run time: no tag, address, size or SHA-256
 * is written in config/local-runners.json, llama.cpp follows the b-tags (its releases are marked pre-release) with the
 * new asset names, a current runner is reused without a download, and an update that fails its health check is rolled
 * back. A fetch stand-in answers every source; nothing here reaches the network, the clock or the real data folder.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
type Resolved = {
  id: string;
  ok: boolean;
  version: string | null;
  tag: string | null;
  url: string | null;
  sha256: string | null;
  digestSource: string;
  action: string;
  notice: string | null;
  reason: string | null;
};
type Row = {
  id: string;
  installed: string | null;
  latest: string | null;
  action: string;
  state: string;
};
type Update = { id: string; state: string; reason: string | null };
const engine = require_("../../electron/engine-install.cjs") as {
  resolveRunner: (id: string, opts?: Json) => Promise<Resolved>;
  PINNED_WHEELS: Record<string, { version: string | null; assets: Array<Json>; dist?: string }>;
  ENGINES: Record<string, { sources: Array<Json> }>;
  wheelSources: (dist: string) => Array<Json>;
  wheelRecord: (dist: string, o?: Json) => { version: string | null; assets: Array<Json> };
};
const llama = require_("../../electron/llama-runtime.cjs") as {
  assetFor: (o: { backend: string; arch?: string; tag: string }) => {
    name: string;
    cudart: string | null;
  };
  runnerSpec: (id: string) => {
    id: string;
    sources: Array<Json>;
    verify?: { authenticode?: { publisher: string } };
    digest?: string;
  } | null;
};
const status = require_("../../scripts/runners-status.cjs") as {
  report: (config: unknown, o: Json) => Promise<Row[]>;
  runUpdate: (config: unknown, o: Json) => Promise<Update[]>;
  main: (argv: string[], deps: Json) => Promise<number>;
};
const config = JSON.parse(readFileSync("config/local-runners.json", "utf8")) as {
  runners: Array<{ id: string; source?: unknown; release?: Json | null }>;
};

const H = (c: string) => c.repeat(64);
const roots: string[] = [];
const freshRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-resolve-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

/** A fetch that answers from a table of address -> body or { status, body }; every address asked is recorded. */
function net(routes: Record<string, unknown>, seen: string[] = []) {
  return async (url: string) => {
    seen.push(url);
    const route = routes[url] as { status?: number; body?: unknown } | undefined;
    const status = route && "status" in route ? Number(route.status) : route ? 200 : 404;
    const body = route && "body" in route ? route.body : route;
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: () => null },
      text: async () => text,
    };
  };
}

const asset = (repo: string, tag: string, name: string, sha: string | null) => ({
  name,
  state: "uploaded",
  size: 1_000_000,
  digest: sha ? `sha256:${sha}` : null,
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
});
const release = (tag: string, assets: unknown[], extra: Json = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: "2026-12-01T00:00:00Z",
  assets,
  ...extra,
});
const LLAMA = "ggml-org/llama.cpp";
const llamaList = `https://api.github.com/repos/${LLAMA}/releases?per_page=30`;
const llamaAsset = (tag: string, kind: string, sha = H("a")) =>
  asset(LLAMA, tag, `llama-${tag}-bin-win-${kind}.zip`, sha);
const llamaRelease = (tag: string, kinds: string[]) =>
  release(
    tag,
    kinds.map((k) => llamaAsset(tag, k, H("c"))),
    { prerelease: true },
  );

describe("llama.cpp: the newest b-tag with the Windows asset, though its releases are pre-releases", () => {
  const list = [
    { tag_name: "v1.1.0", draft: false, prerelease: false, assets: [] },
    llamaRelease("b13000", ["cpu-x64", "cuda-12.4-x64"]),
    llamaRelease("b13040", ["cpu-x64", "vulkan-x64", "cuda-12.4-x64", "cuda-13.5-x64"]),
    llamaRelease("b12990", ["cpu-x64", "cuda-13.5-x64"]),
  ];

  it("picks the highest b-tag and its CPU zip, with the digest GitHub published", async () => {
    const out = await engine.resolveRunner("llamacpp", {
      root: freshRoot(),
      fetchImpl: net({ [llamaList]: list }),
    });
    expect(out).toMatchObject({ ok: true, tag: "b13040", version: "13040", action: "install" });
    expect(out.url).toBe(
      `https://github.com/${LLAMA}/releases/download/b13040/llama-b13040-bin-win-cpu-x64.zip`,
    );
    expect(out.sha256).toBe(H("c"));
    expect(out.digestSource).toBe("official");
  });

  it("picks the previous tag when the newest has not got the wanted asset yet", async () => {
    const newest = [
      llamaRelease("b13100", ["cpu-x64", "vulkan-x64"]),
      llamaRelease("b13040", ["cpu-x64", "vulkan-x64", "cuda-13.5-x64"]),
    ];
    const out = await engine.resolveRunner("llamacpp", {
      root: freshRoot(),
      backend: "cuda-13.5",
      fetchImpl: net({ [llamaList]: newest }),
    });
    expect(out).toMatchObject({ ok: true, tag: "b13040" });
    expect(out.url).toContain("llama-b13040-bin-win-cuda-13.5-x64.zip");
  });

  it("reuses an installed build that is already the newest and downloads nothing", async () => {
    const seen: string[] = [];
    const out = await engine.resolveRunner("llamacpp", {
      root: freshRoot(),
      installed: { version: "13040" },
      fetchImpl: net({ [llamaList]: list }, seen),
    });
    expect(out.action).toBe("reuse");
    expect(seen.filter((u) => u.includes("/releases/download/"))).toEqual([]);
  });

  it("the engine row follows the same rule: github-releases with pre-releases allowed, no cadence", () => {
    const [first] = engine.ENGINES["llama.cpp"]!.sources;
    expect(first).toMatchObject({
      kind: "github-releases",
      repo: LLAMA,
      tagPattern: "^b[0-9]+$",
      allowPrerelease: true,
    });
    expect(JSON.stringify(engine.ENGINES["llama.cpp"]!.sources)).not.toContain("cadence");
  });
});

describe("assetFor: the asset names of the new llama.cpp releases", () => {
  it("builds every backend name, for x64 and arm64, and the cudart zip without the tag", () => {
    for (const arch of ["x64", "arm64"]) {
      for (const backend of ["cpu", "vulkan", "opencl-adreno", "openvino", "sycl", "rocm"]) {
        expect(llama.assetFor({ backend, arch, tag: "b13040" })).toEqual({
          name: `llama-b13040-bin-win-${backend}-${arch}.zip`,
          cudart: null,
        });
      }
    }
    expect(llama.assetFor({ backend: "cuda-12.4", tag: "b13040" })).toEqual({
      name: "llama-b13040-bin-win-cuda-12.4-x64.zip",
      cudart: "cudart-llama-bin-win-cuda-12.4-x64.zip",
    });
    expect(llama.assetFor({ backend: "cuda-13.5", arch: "arm64", tag: "b1" })).toEqual({
      name: "llama-b1-bin-win-cuda-13.5-arm64.zip",
      cudart: "cudart-llama-bin-win-cuda-13.5-arm64.zip",
    });
  });

  it("refuses a tag, backend or architecture that is not plain", () => {
    expect(() => llama.assetFor({ backend: "cpu", tag: "../b1" })).toThrow();
    expect(() => llama.assetFor({ backend: "cpu", tag: "latest" })).toThrow();
    expect(() => llama.assetFor({ backend: "c/pu", tag: "b1" })).toThrow();
    expect(() => llama.assetFor({ backend: "cpu", arch: "ia32", tag: "b1" })).toThrow();
  });
});

describe("runnerSpec and the config: choice stays, no version is written down", () => {
  it("hands out the spec of each runner and null for an unknown one", () => {
    const spec = llama.runnerSpec("llamacpp")!;
    expect(spec.id).toBe("llamacpp");
    expect(spec.sources[0]).toMatchObject({
      kind: "github-releases",
      repo: LLAMA,
      tagPattern: "^b[0-9]+$",
      allowPrerelease: true,
    });
    expect(llama.runnerSpec("ollama")!.sources.map((s) => s["kind"])).toEqual([
      "ollama-update",
      "github-releases",
    ]);
    expect(llama.runnerSpec("ollama")!.verify?.authenticode?.publisher).toBeTruthy();
    expect(llama.runnerSpec("gpt4all")!.digest).toBe("first-seen");
    expect(llama.runnerSpec("nope")).toBeNull();
    expect(llama.runnerSpec("lmstudio")).toBeNull();
  });

  it("carries no SHA-256, no build tag, no byte size and no tag or address of a release", () => {
    const text = JSON.stringify(config);
    expect(/"sha256"\s*:\s*"[0-9a-f]{64}"/.test(text)).toBe(false);
    expect(/b1[0-9]{4}/.test(text)).toBe(false);
    for (const runner of config.runners) {
      const rel = (runner.release || {}) as Json;
      expect(rel["tag"] ?? null, runner.id).toBeNull();
      expect(rel["url"] ?? null, runner.id).toBeNull();
      expect(rel["sha256"] ?? null, runner.id).toBeNull();
      expect(rel["bytes"] ?? null, runner.id).toBeNull();
    }
    for (const id of ["ollama", "jan", "gpt4all", "koboldcpp", "llamacpp"])
      expect(config.runners.find((r) => r.id === id)?.source, id).toBeTruthy();
  });

  it("keeps the curated model tags (choice, not a pin)", () => {
    const text = readFileSync("config/local-runners.json", "utf8");
    expect(text).toContain("qwen3:4b");
  });
});

describe("Ollama: the update answer decides", () => {
  const OLLAMA = "ollama/ollama";
  const upd = (v: string) => `https://ollama.com/api/update?os=windows&arch=amd64&version=${v}`;
  const list = `https://api.github.com/repos/${OLLAMA}/releases?per_page=30`;
  const setup = (tag: string) => release(tag, [asset(OLLAMA, tag, "OllamaSetup.exe", H("d"))]);

  it("204 means current: reuse, and nothing is downloaded", async () => {
    const seen: string[] = [];
    const out = await engine.resolveRunner("ollama", {
      root: freshRoot(),
      installed: { version: "0.40.17" },
      fetchImpl: net({ [upd("0.40.17")]: { status: 204 }, [list]: [setup("v0.40.17")] }, seen),
    });
    expect(out).toMatchObject({ ok: true, action: "reuse" });
    expect(seen.filter((u) => u.includes("/releases/download/"))).toEqual([]);
  });

  it("200 names a newer release: update, with the digest of that release", async () => {
    const link = `https://github.com/${OLLAMA}/releases/download/v0.41.0/OllamaSetup.exe`;
    const out = await engine.resolveRunner("ollama", {
      root: freshRoot(),
      installed: { version: "0.40.17" },
      fetchImpl: net({
        [upd("0.40.17")]: { url: link },
        [list]: [setup("v0.41.0"), setup("v0.40.17")],
      }),
    });
    expect(out).toMatchObject({ ok: true, action: "update", tag: "v0.41.0", url: link });
    expect(out.sha256).toBe(H("d"));
  });
});

describe("GPT4All: no official digest, so the checks around it are named", () => {
  it("reports a first-seen digest and a notice, never an invented hash", async () => {
    const repo = "nomic-ai/gpt4all";
    const out = await engine.resolveRunner("gpt4all", {
      root: freshRoot(),
      fetchImpl: net({
        [`https://api.github.com/repos/${repo}/releases?per_page=30`]: [
          release("v3.11.0", [asset(repo, "v3.11.0", "gpt4all-installer-win64-v3.11.0.exe", null)]),
        ],
      }),
    });
    expect(out).toMatchObject({
      ok: true,
      tag: "v3.11.0",
      sha256: null,
      digestSource: "first-seen",
    });
    expect(out.notice).toMatch(/no official digest/i);
  });
});

describe("engine wheels: resolved at run time, no cap", () => {
  it("writes no version or hash for any wheel, the CUDA 12 build included: PyPI or its official feed answers", () => {
    for (const [name, pin] of Object.entries(engine.PINNED_WHEELS)) {
      expect(pin.version, name).toBeNull();
      expect(pin.assets, name).toEqual([]);
    }
    expect(engine.PINNED_WHEELS["onnxruntime-gpu-cu12"]!.dist).toBe("onnxruntime-gpu");
    expect(engine.wheelSources("onnxruntime")[0]).toMatchObject({
      kind: "pypi-wheel",
      name: "onnxruntime",
      platform: "win_amd64",
    });
    expect(engine.wheelSources("onnxruntime-gpu-cu12")[0]).toMatchObject({
      kind: "pypi-index-json",
      name: "onnxruntime-gpu",
    });
  });

  it("resolves a wheel through the same entry point and fills the pin-shaped record afterwards", async () => {
    const root = freshRoot();
    const sha = H("e");
    const url =
      "https://files.pythonhosted.org/packages/ab/cd/onnxruntime-1.40.0-cp313-cp313-win_amd64.whl";
    const body = {
      info: { version: "1.40.0" },
      releases: {
        "1.40.0": [
          {
            filename: "onnxruntime-1.40.0-cp313-cp313-win_amd64.whl",
            url,
            size: 12_000_000,
            yanked: false,
            digests: { sha256: sha },
          },
        ],
      },
    };
    const out = await engine.resolveRunner("wheel:onnxruntime", {
      root,
      python: "cp313",
      fetchImpl: net({ "https://pypi.org/pypi/onnxruntime/json": body }),
    });
    expect(out).toMatchObject({ ok: true, version: "1.40.0", sha256: sha });
    expect(engine.wheelRecord("onnxruntime", { root })).toEqual({
      version: "1.40.0",
      assets: [
        {
          name: "onnxruntime-1.40.0-cp313-cp313-win_amd64.whl",
          bytes: 12_000_000,
          sha256: sha,
        },
      ],
    });
    expect(engine.wheelRecord("onnxruntime", { root: freshRoot() })).toEqual({
      version: null,
      assets: [],
    });
  });
});

describe("no weekly cadence and no seven-day hold", () => {
  it("is gone from the engine installer, the library and the status script", () => {
    for (const file of [
      "electron/engine-install.cjs",
      "electron/local-library.cjs",
      "scripts/runners-status.cjs",
    ]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/cadenceDays|7 days|pinAgeDays|MIN_RELEASE_AGE_DAYS/);
    }
  });
});

describe("runners-status: rows, --json and --update with rollback", () => {
  const OLLAMA = "ollama/ollama";
  const upd = (v: string) => `https://ollama.com/api/update?os=windows&arch=amd64&version=${v}`;
  const olist = `https://api.github.com/repos/${OLLAMA}/releases?per_page=30`;
  const link = `https://github.com/${OLLAMA}/releases/download/v0.41.0/OllamaSetup.exe`;
  const routes = {
    [upd("0.40.17")]: { url: link },
    [olist]: [release("v0.41.0", [asset(OLLAMA, "v0.41.0", "OllamaSetup.exe", H("d"))])],
    [llamaList]: [llamaRelease("b13040", ["cpu-x64"])],
  };

  it("one row per runner: id, installed, latest, action, state", async () => {
    const rows = await status.report(config, {
      root: freshRoot(),
      fetchImpl: net(routes),
      installed: { ollama: "v0.40.17" },
    });
    const ollama = rows.find((r) => r.id === "ollama")!;
    expect(ollama).toMatchObject({
      installed: "v0.40.17",
      latest: "v0.41.0",
      action: "update",
      state: "behind",
    });
    const cpp = rows.find((r) => r.id === "llamacpp")!;
    expect(cpp).toMatchObject({ installed: null, latest: "b13040", action: "install" });
    for (const row of rows)
      expect(Object.keys(row).sort()).toEqual(
        expect.arrayContaining(["action", "id", "installed", "latest", "state"]),
      );
  });

  it("--json prints those rows and exits 0 even when a source is unreachable", async () => {
    const lines: string[] = [];
    const code = await status.main(["--json"], {
      config,
      root: freshRoot(),
      fetchImpl: net({}),
      installed: {},
      out: (s: string) => lines.push(s),
    });
    expect(code).toBe(0);
    const rows = JSON.parse(lines.join("\n")) as Row[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toHaveProperty("state");
  });

  const updateDeps = (calls: string[], healthy: boolean) => ({
    root: freshRoot(),
    fetchImpl: net(routes),
    installed: { ollama: "v0.40.17" },
    apply: async (id: string) => void calls.push(`apply:${id}`),
    health: async (id: string) =>
      healthy ? { ok: true } : { ok: false, reason: `${id} /api/version did not answer` },
    restore: async (id: string) => void calls.push(`restore:${id}`),
  });

  it("--update applies a newer build and reports UPDATED when its health check passes", async () => {
    const calls: string[] = [];
    const rows = await status.runUpdate(config, updateDeps(calls, true));
    expect(rows.find((r) => r.id === "ollama")).toMatchObject({ state: "UPDATED" });
    expect(calls).toEqual(["apply:ollama"]);
  });

  it("--update restores the previous build when the health check fails: KEPT with the reason", async () => {
    const calls: string[] = [];
    const rows = await status.runUpdate(config, updateDeps(calls, false));
    const row = rows.find((r) => r.id === "ollama")!;
    expect(row.state).toBe("KEPT");
    expect(row.reason).toMatch(/health check/);
    expect(row.reason).toMatch(/api\/version did not answer/);
    expect(calls).toEqual(["apply:ollama", "restore:ollama"]);
  });

  it("--update leaves a current runner and a runner that is not installed alone", async () => {
    const calls: string[] = [];
    const deps = { ...updateDeps(calls, true), installed: { ollama: "v0.41.0" } };
    const rows = await status.runUpdate(config, {
      ...deps,
      fetchImpl: net({ ...routes, [upd("0.41.0")]: { status: 204 } }),
    });
    expect(calls).toEqual([]);
    expect(rows.every((r) => r.state === "KEPT")).toBe(true);
  });

  it("--update exits 0 when the update is healthy, and when nothing needed one", async () => {
    const lines: string[] = [];
    const errors: string[] = [];
    const code = await status.main(["--update"], {
      config,
      ...updateDeps([], true),
      env: {},
      out: (s: string) => lines.push(s),
      err: (s: string) => errors.push(s),
    });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("UPDATED");
    expect(errors).toEqual([]);
    const current = await status.main(["--update"], {
      config,
      ...updateDeps([], true),
      installed: { ollama: "v0.41.0" },
      fetchImpl: net({ ...routes, [upd("0.41.0")]: { status: 204 } }),
      env: {},
      out: () => {},
      err: (s: string) => errors.push(s),
    });
    expect(current).toBe(0);
    expect(errors).toEqual([]);
  });

  it("--update exits 1 with the cause first on stderr when it rolled back: Doctor shows a NOTICE, never 'nothing to repair'", async () => {
    const lines: string[] = [];
    const errors: string[] = [];
    const reasonFile = join(freshRoot(), "reason.txt");
    const code = await status.main(["--update"], {
      config,
      ...updateDeps([], false),
      env: { FRIDAY_STEP_REASON_FILE: reasonFile },
      out: (s: string) => lines.push(s),
      err: (s: string) => errors.push(s),
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("KEPT");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^KEPT ollama: ollama v0\.41\.0 failed its health check \(ollama \/api\/version did not answer\); v0\.40\.17 restored$/,
    );
    // The step's reason file Doctor reads holds the same line, so the row says what failed, not only "exit 1".
    expect(readFileSync(reasonFile, "utf8")).toBe(errors[0]);
  });

  it("--update exits 1 on FAILED (the old version could not be restored)", async () => {
    const errors: string[] = [];
    const code = await status.main(["--update"], {
      config,
      ...updateDeps([], false),
      restore: async () => {
        throw new Error("the earlier installer exited with 2");
      },
      env: {},
      out: () => {},
      err: (s: string) => errors.push(s),
    });
    expect(code).toBe(1);
    expect(errors[0]).toMatch(/^FAILED ollama: .*the old version could not be restored/);
  });
});
