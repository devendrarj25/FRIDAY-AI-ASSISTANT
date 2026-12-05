/**
 * Doctor rows built by scripts/doctor-probes.cjs: FRIDAY Core and recall against their pins, size against the pin for
 * speech/voice weights, the llama.cpp engine row, the exact `ollama list` match, the proxy-aware reachability probe and
 * the wheelhouse lock version rows. Everything is injected: no network, no disk of this PC, no real weights.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";

// The resolver's stored answers for the Core and recall files: the manifest keeps the choice, not a size or a digest.
const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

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

  it("a file with no pinned size is only checked for existing, a real pinned size still fails", () => {
    const stat = statOf({ "config.json": 2370 });
    expect(probes.fileSizeProblem("/x/config.json", null, { stat })).toBe("");
    expect(probes.fileSizeProblem("/x/config.json", undefined, { stat })).toBe("");
    expect(probes.fileSizeProblem("/x/missing.json", null, { stat })).toBe("missing");
    expect(probes.fileSizeProblem("/x/config.json", 2371, { stat })).toMatch(/wrong size/);
    const pin = { files: { "config.json": { bytes: null }, "m.bin": { bytes: 3 } } };
    expect(
      probes.pinSizeProblem("/m", pin, { stat: statOf({ "config.json": 2370, "m.bin": 3 }) }),
    ).toBe("");
    expect(
      probes.pinSizeProblem("/m", pin, { stat: statOf({ "config.json": 2370, "m.bin": 2 }) }),
    ).toMatch(/m\.bin: wrong size/);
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

  it("llamaServerProblem judges llama-server by `--version` alone: a 10240-byte launcher is healthy", () => {
    const server = path.join("/r", "runtime", "engines", "b12619", "llama-server.exe");
    const stat = (size: number) => () => ({ size });
    const calls: string[][] = [];
    const answers = (r: Record<string, unknown>) => (_file: string, args: string[]) => {
      calls.push(args);
      return r;
    };
    // the real b12619 file is 10240 bytes (the code lives in llama.dll); the size is never the verdict
    const ok = answers({ status: 0, output: "version: 12619 (abc1234)", killed: false });
    expect(probes.llamaServerProblem(server, { stat: stat(10_240), exec: ok })).toBe("");
    expect(probes.llamaServerProblem(server, { stat: stat(1), exec: ok })).toBe("");
    expect(calls.every((args) => args.length === 1 && args[0] === "--version")).toBe(true);
    // not on disk: missing, and nothing is started
    const never = () => {
      throw new Error("must not run");
    };
    expect(probes.llamaServerProblem(server, { stat: () => undefined, exec: never })).toMatch(
      /missing/,
    );
    // a loader status, a plain failure, a hang and an empty answer are each named
    const bad = (r: Record<string, unknown>) =>
      probes.llamaServerProblem(server, { stat: stat(10_240), exec: answers(r) }) as string;
    expect(bad({ status: 0xc0000135, output: "" })).toMatch(
      /does not start \(exit status 0xc0000135\)/,
    );
    expect(bad({ status: 1, output: "" })).toMatch(/does not start \(exit status 1\)/);
    expect(bad({ status: null, killed: true })).toMatch(/did not answer within 15 s/);
    expect(bad({ status: 0, output: "" })).toMatch(/no version line/);
    expect(
      probes.llamaServerProblem(server, {
        stat: stat(10_240),
        exec: () => {
          throw new Error("EACCES");
        },
      }),
    ).toMatch(/does not start \(EACCES\)/);
  });

  it("llamaServerProblem retries once after a timeout before reporting it", () => {
    const server = path.join("/r", "llama-server.exe");
    const seq = [
      { status: null, killed: true },
      { status: 0, output: "version: 1", killed: false },
    ];
    let n = 0;
    const exec = (_f: string, _a: string[], o: { timeout: number }) => {
      expect(o.timeout).toBe(15000);
      return seq[Math.min(n++, 1)];
    };
    expect(probes.llamaServerProblem(server, { stat: () => ({ size: 1 }), exec })).toBe("");
    expect(n).toBe(2);
    n = 0;
    const hang = () => {
      n += 1;
      return { status: null, killed: true };
    };
    expect(probes.llamaServerProblem(server, { stat: () => ({ size: 1 }), exec: hang })).toMatch(
      /did not answer within 15 s \(the first start loads the GPU libraries\)/,
    );
    expect(n).toBe(2);
  });

  it("no byte floor or `looks truncated` text is left in the Doctor probes", () => {
    const text = readFileSync(
      path.join(import.meta.dirname, "../../scripts/doctor-probes.cjs"),
      "utf8",
    );
    expect(text).not.toMatch(/LLAMA_SERVER_MIN_BYTES|looks truncated/);
  });

  it("the engine's source link is llama.cpp's own page, every weight keeps Hugging Face", () => {
    expect(probes.jobSourceUrl("llamacpp-runtime")).toBe("https://github.com/ggml-org/llama.cpp");
    expect(probes.jobSourceUrl("stt-small")).toBe("https://huggingface.co");
    const env = readFileSync(
      path.join(import.meta.dirname, "../../scripts/check-environment.cjs"),
      "utf8",
    );
    expect(env).not.toMatch(/probes\.llamaServerProblem\([^)]*,\s*backend\)/);
    expect(env.match(/url: probes\.jobSourceUrl\(/g)?.length).toBe(5);
  });
});

describe("the weights rows count the planned set only", () => {
  const item = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
    fridayId: id,
    dir: `models/${id}`,
    state,
    files: state === "missing" || state === "skipped-by-plan" ? [] : [{ path: "w.bin", bytes: 5 }],
    ...extra,
  });
  const rowsFor = (brain: unknown[], state = "partial") =>
    probes.weightsRows({
      root: path.join(path.sep, "friday"),
      deps: {
        read: () => JSON.stringify({ roles: { brain: { state, items: brain } } }),
        stat: () => ({ size: 5 }),
      },
    })[0] as Record<string, unknown>;

  it("an item the plan left out is never missing: the other items decide, and N of M counts planned items", () => {
    const row = rowsFor([
      item("a", "ready"),
      item("b", "skipped-by-plan", { reason: "the plan took another size" }),
    ]);
    expect(row).toMatchObject({ ok: true, required: false });
    expect(String(row["found"])).toMatch(/1 file/);
    const partial = rowsFor([
      item("a", "ready"),
      item("b", "partial", { files: [{ path: "gone.bin", bytes: 6 }] }),
      item("c", "skipped-by-plan", { reason: "x" }),
    ]);
    // Setup does not download the weights: a damaged or missing file is INFO with the detail, never a notice.
    expect(partial).toMatchObject({ ok: true, info: true, required: false });
    expect(String(partial["found"])).toMatch(/wrong size/);
    expect(probes.classifyChecks([partial]).notices).toEqual([]);
  });

  it("a role whose items are all left out is INFO on purpose with the plan's reason, never a notice", () => {
    const row = rowsFor(
      [item("a", "skipped-by-plan", { reason: "the same base as the Ollama chat model" })],
      "missing",
    );
    expect(row).toMatchObject({ ok: true, info: true, required: false, intentional: true });
    expect(String(row["found"])).toMatch(/skipped on this PC: the same base as the Ollama/);
    expect(probes.classifyChecks([row]).notices).toEqual([]);
  });

  it("a record without the field counts every item, as before", () => {
    const row = rowsFor(
      [{ fridayId: "a", dir: "models/a", files: [{ path: "w.bin", bytes: 5 }] }],
      "ready",
    );
    expect(row).toMatchObject({ ok: true });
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

  it("compares the lock only with the staged wheel files, never with the venv", () => {
    const wheels = {
      wheels: [
        { name: "FastAPI", version: "0.140.0", filename: "fastapi-0.140.0-py3-none-any.whl" },
        {
          name: "pydantic_core",
          version: "2.50.0",
          filename: "pydantic_core-2.50.0-cp312-win_amd64.whl",
        },
      ],
    };
    const staged = new Set(["fastapi-0.140.0-py3-none-any.whl", "requirements-cp312.txt"]);
    expect(probes.wheelhouseMissingWheels(wheels, staged)).toEqual([
      { name: "pydantic-core", filename: "pydantic_core-2.50.0-cp312-win_amd64.whl" },
    ]);
    expect(
      probes.wheelhouseMissingWheels(wheels, new Set(wheels.wheels.map((w) => w.filename))),
    ).toEqual([]);
    // an unreadable pack is not "every wheel missing"
    expect(probes.wheelhouseMissingWheels(wheels, null)).toBeNull();
    expect(probes.wheelhouseDrift).toBeUndefined();
  });

  it("reads the file names of the staged pack through an injected index, null when unreadable", () => {
    const names = probes.stagedWheelNames("/r", {
      readIndex: (file: string) => {
        expect(file).toBe(path.join("/r", "resources", "toolchain", "wheelhouse", "pack.bin"));
        return [{ name: "a.whl" }, { name: "b.whl" }];
      },
    });
    expect([...names]).toEqual(["a.whl", "b.whl"]);
    expect(
      probes.stagedWheelNames("/r", {
        readIndex: () => {
          throw new Error("not a zip");
        },
      }),
    ).toBeNull();
  });
});

describe("environment counts (what the run tally and the pass line say)", () => {
  const row = (o: object) => ({ name: "r", required: true, found: "x", want: "y", ...o });
  it("counts ready, skipped by plan and open rows apart", () => {
    const checks = [
      row({ ok: true }),
      row({ ok: true }),
      row({ ok: true, info: true }),
      row({ ok: false, intentional: true }),
      row({ ok: false }),
      row({ ok: false, required: false }),
    ];
    const c = probes.environmentCounts(checks);
    expect([c.ready, c.skipped, c.open]).toEqual([2, 2, 1]);
  });
  it("reads 'N ready, M skipped by plan' once a row was left out, never a ratio", () => {
    expect(probes.environmentPassLine({ ready: 11, skipped: 2 }, 13)).toBe(
      "11 ready, 2 skipped by plan",
    );
    expect(probes.environmentPassLine({ ready: 13, skipped: 0 }, 13)).toBe(
      "all 13 components pass",
    );
  });
});
