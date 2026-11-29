/**
 * Doctor rows built by scripts/doctor-probes.cjs: FRIDAY Core and recall against their pins, size against the pin for
 * speech/voice weights, the llama.cpp engine row, the exact `ollama list` match, the proxy-aware reachability probe and
 * the wheelhouse lock version rows. Everything is injected: no network, no disk of this PC, no real weights.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probes = require_("../../scripts/doctor-probes.cjs");
const core = require_("../../electron/friday-core.cjs");
const manifest = core.read();
const GB = 1e9;

const fileBytes = (variantId: string, kind: string) =>
  manifest.variants
    .find((v: { id: string }) => v.id === variantId)
    .files.find((f: { kind: string }) => f.kind === kind).bytes;

/** A stat that knows only the listed files (by basename) and their sizes. */
const statOf = (sizes: Record<string, number>) => (file: string) => {
  const size = sizes[path.basename(file)];
  return size === undefined ? undefined : { size, isFile: () => true };
};

describe("FRIDAY Core and recall rows", () => {
  const base = { root: path.join(path.sep, "friday"), ramGb: 32, freeDiskBytes: 400 * GB };

  it("a PC with nothing on disk gets NOTICE-shaped rows with the --core repair named", () => {
    const rows = probes.coreRows({ ...base, required: true, deps: { stat: statOf({}) } });
    const names = rows.map((r: { name: string }) => r.name);
    expect(names).toContain("FRIDAY Recall embedder");
    expect(names.some((n: string) => n.startsWith("FRIDAY Core weights"))).toBe(true);
    for (const row of rows) {
      expect(row.ok).toBe(false);
      expect(row.required).toBe(true);
      expect(row.fix).toBe("node scripts/prefetch-models.cjs --core");
      expect(row.found).toMatch(/missing/);
    }
  });

  it("a PC under 16 GB checks the tier that setup fetches (recall-lite), and a lite embedder is never a stand-in for a Core brain", () => {
    const lite = manifest.variants.find((v: { id: string }) => v.id === "recall-lite").files[0];
    const small = probes.coreRows({
      ...base,
      ramGb: 8,
      deps: { stat: statOf({ [lite.disk]: lite.bytes }) },
    });
    const row = small.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(row).toMatchObject({ ok: true });
    expect(row.found).toMatch(/size matches the pin/);
    const big = probes.coreRows({
      ...base,
      deps: { stat: statOf({ [lite.disk]: lite.bytes }) },
    });
    const brain = big.find((r: { name: string }) => r.name.startsWith("FRIDAY Core weights"));
    expect(JSON.stringify(brain)).not.toMatch(/recall/i);
  });

  it("a file of the pinned size passes without hashing; a different size is named as wrong", () => {
    const recall = manifest.variants.find((v: { id: string }) => v.id === "recall").files[0];
    const ok = probes.coreRows({
      ...base,
      deps: { stat: statOf({ [recall.disk]: recall.bytes }) },
    });
    const good = ok.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(good).toMatchObject({ ok: true });
    expect(good.found).toMatch(/size matches the pin/);
    const bad = probes.coreRows({
      ...base,
      deps: { stat: statOf({ [recall.disk]: recall.bytes - 1 }) },
    });
    const wrong = bad.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(wrong.ok).toBe(false);
    expect(wrong.found).toMatch(/wrong size/);
  });

  it("the hash is read only in verify mode, and a different digest fails the row", () => {
    const recall = manifest.variants.find((v: { id: string }) => v.id === "recall").files[0];
    const stat = statOf({ [recall.disk]: recall.bytes });
    const calls: string[] = [];
    const hashFile = (file: string) => {
      calls.push(file);
      return "0".repeat(64);
    };
    probes.coreRows({ ...base, deps: { stat, hashFile } });
    expect(calls).toEqual([]);
    const rows = probes.coreRows({ ...base, verify: true, deps: { stat, hashFile } });
    const row = rows.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(calls.length).toBe(1);
    expect(row.ok).toBe(false);
    expect(row.found).toMatch(/sha256/i);
    const same = probes.coreRows({
      ...base,
      verify: true,
      deps: { stat, hashFile: () => recall.sha256 },
    });
    expect(same.find((r: { name: string }) => r.name === "FRIDAY Recall embedder").ok).toBe(true);
  });

  it("names a full disk instead of pretending a download can run", () => {
    const rows = probes.coreRows({
      ...base,
      freeDiskBytes: 5 * GB,
      deps: { stat: statOf({}) },
    });
    const recall = rows.find((r: { name: string }) => r.name === "FRIDAY Recall embedder");
    expect(recall.ok).toBe(false);
    expect(recall.found).toMatch(/not enough free disk/);
  });

  it("a PC too small for any Core model says so and keeps only the recall row required", () => {
    const rows = probes.coreRows({ ...base, ramGb: 4, required: true, deps: { stat: statOf({}) } });
    const skipped = rows.find((r: { name: string }) => r.name.startsWith("FRIDAY Core"));
    expect(skipped).toMatchObject({ ok: true, required: false });
    expect(skipped.found).toMatch(/skipped on this PC/);
    expect(rows.some((r: { name: string }) => r.name === "FRIDAY Recall embedder")).toBe(true);
  });

  it("another complete variant on disk satisfies the Core row", () => {
    const lite = manifest.variants.find((v: { id: string }) => v.id === "e2b");
    const sizes = Object.fromEntries(
      lite.files.map((f: { disk: string; bytes: number }) => [f.disk, f.bytes]),
    );
    const rows = probes.coreRows({ ...base, deps: { stat: statOf(sizes) } });
    const weights = rows.find((r: { name: string }) => r.name.startsWith("FRIDAY Core weights"));
    expect(weights.ok).toBe(true);
    expect(weights.found).toMatch(/Lite/);
    expect(fileBytes("e2b", "model")).toBe(lite.files[0].bytes);
  });
});

describe("size against the pin", () => {
  it("fileSizeProblem names missing and wrong-size files, and accepts the pinned size", () => {
    const stat = statOf({ "a.onnx": 10 });
    expect(probes.fileSizeProblem("/x/a.onnx", 10, { stat })).toBe("");
    expect(probes.fileSizeProblem("/x/a.onnx", 11, { stat })).toMatch(
      /wrong size: 10 bytes, pinned 11/,
    );
    expect(probes.fileSizeProblem("/x/b.onnx", 11, { stat })).toBe("missing");
  });

  it("pinSizeProblem checks every file of a voice pin read-only and names the first wrong one", () => {
    const pin = { files: { "onnx/a.onnx": { bytes: 5 }, "b.json": { bytes: 7 } } };
    const good = statOf({ "a.onnx": 5, "b.json": 7 });
    expect(probes.pinSizeProblem("/m", pin, { stat: good })).toBe("");
    const short = statOf({ "a.onnx": 5, "b.json": 6 });
    expect(probes.pinSizeProblem("/m", pin, { stat: short })).toMatch(/b\.json: wrong size/);
    expect(probes.pinSizeProblem("/m", pin, { stat: statOf({ "b.json": 7 }) })).toMatch(
      /onnx\/a\.onnx: missing/,
    );
    expect(probes.pinSizeProblem("/m", null, { stat: good })).toBe("");
  });

  it("jobSizeProblem reads a pinned helper file and a pinned voice folder", () => {
    const helper = {
      kind: "pinned",
      ready: path.join("/r", "models", "silero-vad", "silero_vad.onnx"),
      job: { sources: [{ bytes: 100 }] },
    };
    expect(probes.jobSizeProblem(helper, { stat: statOf({ "silero_vad.onnx": 100 }) })).toBe("");
    expect(probes.jobSizeProblem(helper, { stat: statOf({ "silero_vad.onnx": 99 }) })).toMatch(
      /wrong size/,
    );
    const voice = { kind: "voice-model", id: "x-ear", ready: path.join("/r", "models", "x-ear") };
    const pinFor = () => ({ files: { "m.bin": { bytes: 3 } } });
    expect(probes.jobSizeProblem(voice, { stat: statOf({ "m.bin": 3 }), pinFor })).toBe("");
    expect(probes.jobSizeProblem(voice, { stat: statOf({ "m.bin": 2 }), pinFor })).toMatch(
      /m\.bin: wrong size/,
    );
    expect(probes.jobSizeProblem(voice, { stat: statOf({}), pinFor: () => null })).toBe("");
  });
});

describe("the llama.cpp engine row", () => {
  it("not installed is a missing item with a real repair, never a pass", () => {
    const row = probes.llamaBackendRow({ backend: "cpu" }, null);
    expect(row).toMatchObject({
      ok: false,
      missing: true,
      found: "planned cpu, not installed yet",
    });
    expect(row.fix).toBe("node scripts/prefetch-models.cjs");
    expect(row.want).not.toMatch(/starts it with the chat model/);
    expect(row.want).toMatch(/FRIDAY Core/);
  });

  it("an installed build keeps the old wording and is not missing", () => {
    expect(probes.llamaBackendRow({ backend: "cpu" }, { backend: "cpu" })).toMatchObject({
      ok: true,
      found: "planned cpu, installed cpu",
    });
    expect(probes.llamaBackendRow({ backend: "cpu" }, { backend: "cpu" }).missing).toBeFalsy();
  });

  it("llamaServerProblem checks the llama-server size against the marker, else against a floor", () => {
    const server = path.join("/r", "runtime", "engines", "b1", "llama-server.exe");
    const stat = (size: number) => () => ({ size });
    expect(probes.llamaServerProblem(server, null, { stat: stat(9_000_000) })).toBe("");
    expect(probes.llamaServerProblem(server, null, { stat: stat(1000) })).toMatch(/truncated/);
    const marker = { files: [{ name: "llama-server.exe", bytes: 9_000_000 }] };
    expect(probes.llamaServerProblem(server, marker, { stat: stat(9_000_000) })).toBe("");
    expect(probes.llamaServerProblem(server, marker, { stat: stat(8_999_999) })).toMatch(
      /wrong size: 8999999 bytes, recorded 9000000/,
    );
    expect(probes.llamaServerProblem(server, null, { stat: () => undefined })).toMatch(/missing/);
  });
});

describe("ollama list is matched by the exact first column", () => {
  const list = [
    "NAME                  ID              SIZE      MODIFIED",
    "qwen3.5:4b-instruct   abc123          3.4 GB    2 days ago",
    "gemma3:latest         def456          3.3 GB    3 days ago",
    "llama3:8b             123abc          4.7 GB    1 week ago",
  ].join("\n");

  it("does not treat a longer tag or a size column as the model", () => {
    expect(probes.ollamaHolds(list, "qwen3.5:4b-instruct")).toBe(true);
    expect(probes.ollamaHolds(list, "qwen3.5:4b")).toBe(false);
    expect(probes.ollamaHolds(list, "qwen3.5")).toBe(false);
    expect(probes.ollamaHolds(list, "3.4 GB")).toBe(false);
    expect(probes.ollamaHolds(list, "llama3:8")).toBe(false);
  });

  it("a bare name means :latest, and the match ignores case", () => {
    expect(probes.ollamaHolds(list, "gemma3")).toBe(true);
    expect(probes.ollamaHolds(list, "GEMMA3:Latest")).toBe(true);
    expect(probes.ollamaHolds("", "gemma3")).toBe(false);
    expect(probes.ollamaHolds(null, "gemma3")).toBe(false);
  });
});

describe("reachability honours a proxy", () => {
  it("reads which proxy variable is set (names only, never the value)", () => {
    expect(probes.proxyVar({})).toBe("");
    expect(probes.proxyVar({ HTTPS_PROXY: "http://user:secret@p:8080" })).toBe("HTTPS_PROXY");
    expect(probes.proxyVar({ http_proxy: "http://p:8080" })).toBe("http_proxy");
    expect(probes.proxyVar({ HTTPS_PROXY: "  " })).toBe("");
  });

  it("with a proxy set the hosts are reported unchecked and no child process runs", () => {
    let ran = 0;
    const out = probes.reachSync(["huggingface.co", "pypi.org"], {
      env: { HTTPS_PROXY: "http://user:secret@p:8080" },
      run: () => {
        ran += 1;
        return { status: 0, stdout: "" };
      },
      memo: new Map(),
    });
    expect(ran).toBe(0);
    expect(out["huggingface.co"].state).toBe("unchecked");
    expect(out["huggingface.co"].reason).toMatch(/proxy/);
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(probes.huggingFaceDown(out)).toBe(false);
  });
});

describe("wheelhouse lock versions", () => {
  const lock = {
    wheels: [
      { name: "FastAPI", version: "0.140.0" },
      { name: "pydantic_core", version: "2.50.0" },
      { name: "pydantic_core", version: "2.50.0" },
      { name: "uvicorn", version: "0.50.0" },
    ],
  };

  it("lists each locked package once with its exact version, names normalised", () => {
    expect(probes.wheelhouseVersions(lock)).toEqual({
      fastapi: "0.140.0",
      "pydantic-core": "2.50.0",
      uvicorn: "0.50.0",
    });
    expect(probes.wheelhouseVersions(null)).toEqual({});
  });

  it("reports only a package whose installed version is not the locked one", () => {
    const drift = probes.wheelhouseDrift(lock, {
      fastapi: "0.140.0",
      "pydantic-core": "2.51.0",
      uvicorn: null,
    });
    expect(drift).toEqual([
      { name: "pydantic-core", locked: "2.50.0", have: "2.51.0" },
      { name: "uvicorn", locked: "0.50.0", have: null },
    ]);
    expect(probes.wheelhouseDrift(lock, { fastapi: "0.140.0" })).toEqual([
      { name: "pydantic-core", locked: "2.50.0", have: null },
      { name: "uvicorn", locked: "0.50.0", have: null },
    ]);
  });
});
