/**
 * Doctor rows built by scripts/doctor-probes.cjs: size against the pin for
 * speech/voice weights, the llama.cpp engine row, the exact `ollama list` match, the proxy-aware reachability probe and
 * the wheelhouse lock version rows. Everything is injected: no network, no disk of this PC, no real weights.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probes = require_("../../scripts/doctor-probes.cjs");
/** A stat that knows only the listed files (by basename) and their sizes. */
const statOf = (sizes: Record<string, number>) => (file: string) => {
  const size = sizes[path.basename(file)];
  return size === undefined ? undefined : { size, isFile: () => true };
};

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

  it("a planned build that was not used says why, and that Doctor tries again; a matching pair and a plain marker keep the old text", () => {
    const row = probes.llamaBackendRow(
      { backend: "cuda" },
      {
        backend: "cpu",
        fellBack: [
          {
            backend: "cuda",
            stage: "plan",
            reason: "no CUDA build up to CUDA 13 with its cudart zip in this release",
          },
        ],
      },
    );
    expect(row.ok).toBe(false);
    expect(row.found).toMatch(
      /^planned cuda, installed cpu \(cuda was not used: no CUDA build up to CUDA 13/,
    );
    expect(row.found).toMatch(/Doctor tries it again when a newer release has it/);
    expect(probes.llamaBackendRow({ backend: "cuda" }, { backend: "cuda" })).toMatchObject({
      ok: true,
      found: "planned cuda, installed cuda",
    });
    expect(
      probes.llamaBackendRow(
        { backend: "cuda" },
        { backend: "cuda", fellBack: [{ backend: "cuda", reason: "x" }] },
      ).found,
    ).toBe("planned cuda, installed cuda");
    expect(probes.llamaBackendRow({ backend: "cuda" }, { backend: "cpu" }).found).toBe(
      "planned cuda, installed cpu",
    );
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

  it("with a proxy set the hosts are still probed (the child inherits the variables) and the value never leaks", () => {
    let ran = 0;
    const out = probes.reachSync(["huggingface.co", "pypi.org"], {
      env: { HTTPS_PROXY: "http://user:secret@p:8080" },
      run: () => {
        ran += 1;
        return {
          status: 0,
          stdout: JSON.stringify({
            "huggingface.co": { state: "up", ms: 40 },
            "pypi.org": { state: "up", ms: 50 },
          }),
        };
      },
      memo: new Map(),
    });
    expect(ran).toBe(1);
    expect(out["huggingface.co"].state).toBe("up");
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(probes.huggingFaceDown(out)).toBe(false);
  });

  it("a host that only stayed silent is shown down but never remembered", () => {
    const memo = new Map();
    const run = () => ({
      status: 0,
      stdout: JSON.stringify({ "huggingface.co": { state: "down", ms: 17000, timedOut: true } }),
    });
    const out = probes.reachSync(["huggingface.co"], { env: {}, run, memo });
    expect(out["huggingface.co"].state).toBe("down");
    expect(out["huggingface.co"].timedOut).toBe(true);
    expect(memo.size).toBe(0);
    expect(probes.sourcesLine(["huggingface.co"], out, { missing: true })).toMatch(
      /answered within 17 s \(offline, blocked or a slow line\)/,
    );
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
  it("reads 'N ready' once a row is not part of this PC (no count of them), never a ratio", () => {
    expect(probes.environmentPassLine({ ready: 11, skipped: 2 }, 13)).toBe("11 ready");
    expect(probes.environmentPassLine({ ready: 13, skipped: 0 }, 13)).toBe(
      "all 13 components pass",
    );
  });
});
