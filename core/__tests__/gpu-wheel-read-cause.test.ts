/**
 * The GPU wheel read (electron/engine-install.cjs resolveBundleWheels) names its true cause, asks a dropped part again with
 * fewer parallel requests, reads PyPI's PEP 691 index as a different second road, and the Doctor ladder for the GPU libraries
 * uses a different road at each rung. Every reader is injected: no network, no GPU, nothing starts on this PC.
 * Unverified on Windows.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const engines = req("../../electron/engine-install.cjs");
const vendor = req("../../electron/vendor-sources.cjs");
const doctorFix = req("../../scripts/doctor-fix.cjs");

const sha = (n: number) => String(n).padStart(64, "a");
const CUDA_PARTS = ["nvidia-cublas-cu12", "nvidia-cudnn-cu12"];
let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-gpu-read-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Stores an answer the way pin-resolver does (cache/resolved.json). */
function store(id: string, opts: { root?: string }, name: string) {
  const file = path.join(opts.root!, "cache", "resolved.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const doc = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { schema: 1, entries: {} };
  doc.entries[id] = {
    result: { ok: true, version: "9.0", sha256: sha(7), size: 10, assetName: name },
  };
  fs.writeFileSync(file, JSON.stringify(doc));
}
const wheelName = (key: string) => `${key.replace(/-/g, "_")}-9.0-py3-none-win_amd64.whl`;

describe("resolveBundleWheels says why", () => {
  it("puts the resolver's own reason on an unresolved status (the generic sentence stays as its prefix)", async () => {
    const resolve = async () => ({
      ok: false,
      down: true,
      reason: "pypi-wheel: fetch failed (ECONNRESET)",
    });
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    const status = out.bundles["cuda-libs"];
    expect(status.state).toBe("unresolved");
    expect(status.reason).toMatch(
      /^the index could not be read, so no hashed wheel could be resolved \(/,
    );
    expect(status.reason).toContain("ECONNRESET");
    expect(status.cause).toMatch(/^nvidia-cu(blas|dnn)-cu12: pypi-wheel: fetch failed/);
  });

  it("names a failed cache write when the index answered ok but nothing could be read back", async () => {
    const resolve = async () => ({
      ok: true,
      sha256: sha(1),
      assetName: "x.whl",
      notice: "the resolver cache could not be saved",
    });
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    expect(out.bundles["cuda-libs"].state).toBe("unresolved");
    expect(out.bundles["cuda-libs"].reason).toMatch(/could not be saved in the resolver cache/);
  });

  it("names a missing SHA-256 when the index answered ok without a digest", async () => {
    const resolve = async () => ({ ok: true, sha256: "", assetName: "x.whl" });
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    expect(out.bundles["cuda-libs"].reason).toMatch(/no SHA-256 was published/);
  });

  it("asks a dropped part again, at most three at a time, and resolves when the second ask works", async () => {
    const calls: Array<{ id: string; refresh: boolean }> = [];
    let first = true;
    const resolve = async (id: string, opts: { root?: string; refresh?: boolean }) => {
      calls.push({ id, refresh: opts.refresh === true });
      if (id === "wheel:nvidia-cublas-cu12" && first) {
        first = false;
        return { ok: false, down: true, reason: "pypi-wheel: fetch failed (ECONNRESET)" };
      }
      store(id, opts, wheelName(id.slice(6)));
      return { ok: true };
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], { root, resolve });
    expect(out.bundles["cuda-libs"].state).toBe("resolved");
    expect(calls.filter((c) => c.refresh).map((c) => c.id)).toEqual(["wheel:nvidia-cublas-cu12"]);
  });

  it("serial mode asks one part at a time, hands the road and the timeout to the resolver, and does not repeat a dropped part", async () => {
    let live = 0;
    let peak = 0;
    const seen: Array<Record<string, unknown>> = [];
    const resolve = async (id: string, opts: Record<string, unknown>) => {
      seen.push(opts);
      live += 1;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live -= 1;
      store(id, opts as { root?: string }, wheelName(id.slice(6)));
      return { ok: true };
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      resolve,
      serial: true,
      reader: "simple",
      timeout: 40000,
    });
    expect(out.bundles["cuda-libs"].state).toBe("resolved");
    expect(peak).toBe(1);
    expect(seen.every((o) => o["reader"] === "simple" && o["timeout"] === 40000)).toBe(true);
  });

  it("reads the road and the pace from the environment the Doctor ladder sets", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const resolve = async (id: string, opts: Record<string, unknown>) => {
      seen.push(opts);
      return { ok: false, down: true, reason: "no answer" };
    };
    await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      resolve,
      env: {
        FRIDAY_RESOLVE_READER: "json",
        FRIDAY_RESOLVE_SERIAL: "1",
        FRIDAY_RESOLVE_TIMEOUT_MS: "60000",
      },
    });
    expect(seen).toHaveLength(CUDA_PARTS.length);
    expect(seen.every((o) => o["reader"] === "json" && o["timeout"] === 60000)).toBe(true);
  });
});

describe("the real resolver, with an injected network", () => {
  const response = (body: string, status = 200) => ({
    ok: status === 200,
    status,
    url: "",
    headers: { get: () => null },
    text: async () => body,
  });
  const fileUrl = (name: string) =>
    `https://files.pythonhosted.org/packages/ab/cd/${"e".repeat(60)}/${name}`;
  const simple = (dist: string) =>
    JSON.stringify({
      meta: { "api-version": "1.1" },
      name: dist,
      files: [
        {
          filename: wheelName(dist),
          url: fileUrl(wheelName(dist)),
          hashes: { sha256: sha(5) },
          size: 123,
          yanked: false,
        },
      ],
    });

  it("a reset on every request is reported with its cause, never as a bare 'could not be read'", async () => {
    const fetchImpl = async () => {
      throw new Error("fetch failed");
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      fetchImpl,
      env: { FRIDAY_RETRY_PAUSE_MS: "0" },
    });
    const status = out.bundles["cuda-libs"];
    expect(status.state).toBe("unresolved");
    expect(String(status.reason)).toMatch(/fetch failed/);
  });

  it("PyPI's JSON page failing is not the end: the PEP 691 index answers with the SHA-256 it publishes", async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      const m = /\/simple\/([^/]+)\/$/.exec(url);
      if (m) return response(simple(m[1]!));
      throw new Error("fetch failed");
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      fetchImpl,
      env: { FRIDAY_RETRY_PAUSE_MS: "0" },
    });
    expect(out.bundles["cuda-libs"].state).toBe("resolved");
    const rec = engines.wheelRecord("nvidia-cudnn-cu12", { root });
    expect(rec.assets[0].sha256).toBe(sha(5));
    expect(urls.some((u) => u.includes("/simple/"))).toBe(true);
  });

  it("a 5 MiB JSON page is refused by name ('too large'), and the smaller index road still resolves", async () => {
    const fetchImpl = async (url: string) => {
      const m = /\/simple\/([^/]+)\/$/.exec(url);
      if (m) return response(simple(m[1]!));
      return response(" ".repeat(5 * 1024 * 1024));
    };
    const out = await engines.resolveBundleWheels(["cuda-libs"], {
      root,
      fetchImpl,
      env: { FRIDAY_RETRY_PAUSE_MS: "0" },
    });
    expect(out.bundles["cuda-libs"].state).toBe("resolved");
    const only = await engines.resolveBundleWheels(["cuda13-libs"], {
      root,
      fetchImpl: async () => response(" ".repeat(5 * 1024 * 1024)),
      reader: "json",
      env: { FRIDAY_RETRY_PAUSE_MS: "0" },
    });
    expect(String(only.bundles["cuda13-libs"].reason)).toMatch(/too large/);
  });

  it("the index reader accepts the wheel files pypi.org lists on files.pythonhosted.org", async () => {
    const got = await vendor.SOURCE_READERS["pypi-index-json"](
      {
        kind: "pypi-index-json",
        url: "https://pypi.org/simple/nvidia-cudnn-cu12/",
        name: "nvidia-cudnn-cu12",
        platform: "win_amd64",
      },
      { fetchImpl: async () => response(simple("nvidia-cudnn-cu12")), timeout: 1000 },
    );
    expect(got.value.assets[0].url).toMatch(/^https:\/\/files\.pythonhosted\.org\/packages\//);
    await expect(
      vendor.SOURCE_READERS["pypi-index-json"](
        {
          kind: "pypi-index-json",
          url: "https://pypi.org/simple/nvidia-cudnn-cu12/",
          name: "nvidia-cudnn-cu12",
          platform: "win_amd64",
        },
        {
          fetchImpl: async () =>
            response(
              simple("nvidia-cudnn-cu12").replace("files.pythonhosted.org", "evil.example.com"),
            ),
          timeout: 1000,
        },
      ),
    ).rejects.toThrow();
  });
});

describe("the Doctor ladder for the GPU libraries uses a different road at each rung", () => {
  const entry = doctorFix.CATALOGUE.find((e: { id: string }) => e.id === "gpu-libs");
  const rungs = entry.rungs({ repo: root }, []) as Array<{
    label: string;
    env?: Record<string, string>;
  }>;

  it("way 1 is the default read, way 2 the PEP 691 index alone, way 3 the JSON page alone, both one wheel at a time", () => {
    expect(rungs).toHaveLength(3);
    expect(rungs[0]!.env?.["FRIDAY_RESOLVE_READER"]).toBeUndefined();
    expect(rungs[1]!.env).toMatchObject({
      FRIDAY_RESOLVE_READER: "simple",
      FRIDAY_RESOLVE_SERIAL: "1",
      FRIDAY_RESOLVE_TIMEOUT_MS: "40000",
      FRIDAY_PIP_ONLY: "1",
    });
    expect(rungs[2]!.env).toMatchObject({
      FRIDAY_RESOLVE_READER: "json",
      FRIDAY_RESOLVE_SERIAL: "1",
    });
    expect(new Set(rungs.map((r) => r.label)).size).toBe(3);
  });

  it("the other pip phases keep their old ladder", () => {
    const runtimes = doctorFix.CATALOGUE.find((e: { id: string }) => e.id === "runtimes");
    const own = runtimes.rungs({ repo: root }, []) as Array<{ env?: Record<string, string> }>;
    expect(own.some((r) => r.env?.["FRIDAY_RESOLVE_READER"])).toBe(false);
  });
});

describe("setup-python.cjs does not call an unresolved bundle 'the newest wheels'", () => {
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../scripts/setup-python.cjs"),
    "utf8",
  );
  it("says the newest wheel was not re-checked, with the cause, and records the installed version", () => {
    expect(src).toContain('the newest wheel was not re-checked: ${bundleWhy("cuda-libs")}');
    expect(src).toContain("const pins = pinnedCudaLibsLines();");
    expect(src).toMatch(/version: libsNow \|\| "installed", newest: ""/);
  });
  it("keeps the resolver's cause for the log and the notices, and names Windows on ARM", () => {
    expect(src).toContain("bundleCauses.set(id, String(status.cause))");
    expect(src).toContain("Windows on ARM has no hashed GPU wheel");
  });
  it("a one-wheel-at-a-time read gets a longer child budget than the parallel one", () => {
    expect(src).toContain("function resolverChildTimeoutMs(env = process.env)");
    expect(src).toMatch(/FRIDAY_RESOLVE_SERIAL \|\| ""\) === "1" \? 600_000 : 240_000/);
    expect(src).toContain("resolverChildTimeoutMs(),");
  });
});

describe("a step that does not know the FRIDAY folder (the owner's 2026-12-07 log)", () => {
  it("names the missing folder instead of a generic unreadable index", async () => {
    const saved = process.env["FRIDAY_ROOT"];
    delete process.env["FRIDAY_ROOT"];
    try {
      // PyPI answered ok, but with no folder to store it in nothing can be read back.
      const resolve = async () => ({ ok: true, sha256: sha(1), assetName: "x.whl" });
      const out = await engines.resolveBundleWheels(["cuda-libs"], { python: "cp314", resolve });
      const status = out.bundles["cuda-libs"];
      expect(status.state).toBe("unresolved");
      expect(String(status.reason)).toContain("FRIDAY folder is not known");
    } finally {
      if (saved !== undefined) process.env["FRIDAY_ROOT"] = saved;
    }
  });

  it("setup-python exports the folder it found, before the first resolve", () => {
    const text = fs.readFileSync(
      path.join(import.meta.dirname, "../../scripts/setup-python.cjs"),
      "utf8",
    );
    const exported = text.indexOf("process.env.FRIDAY_ROOT = found");
    const firstRun = text.search(/^\s{2}finishRun\(\);$/m);
    expect(exported).toBeGreaterThan(-1);
    expect(firstRun).toBeGreaterThan(exported);
  });
});
