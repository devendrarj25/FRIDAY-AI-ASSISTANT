/**
 * The single-file voice helpers (Silero VAD, Smart Turn, the wake embedding) are never fetched from a moving branch on
 * trust. The table names only WHICH file (repository and file, a size hint); a source on a branch address carries
 * `resolveId`, so the resolver turns `main` into a commit and the official digest before a byte moves, and a second
 * road to the same file carries `sha256From` (it inherits that digest, or is left out). Setup failed on a real PC with
 * `silero-vad source failed (official release): checksum mismatch` because the pin pointed at a GitHub `master` file that
 * upstream had since replaced: the loopback tests below keep the checksum-mismatch behaviour. Offline: a loopback
 * server stands in for the sources; no real weights are read.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const req = createRequire(import.meta.url);
type Source = {
  kind: string;
  url: string;
  sha256?: string;
  bytes?: number;
  label: string;
  resolveId?: string;
  sha256From?: string;
  fileName?: string;
};
type Job = {
  id: string;
  file: string;
  url: string;
  sha256?: string;
  sizeHint: number;
  bytes: number;
  spec: { id: string; compare: string; sources: Array<Record<string, string>> };
  dir: string[];
  optional?: boolean;
  fallback?: string;
  sources?: Source[];
  failureLine: (result: {
    error?: string;
    attempts?: Array<{ source: string; error: string }>;
  }) => string;
};
const weights = req("../../electron/voice-weights.cjs") as {
  pinnedJobs: () => Job[];
  isOptionalHelper: (id: string) => boolean;
  modelRegistry: () => Array<{ catalogId: string; optional?: boolean }>;
  manifestOf: (catalogId: string) => Record<string, unknown> | null;
  modelPath: (root: string, catalogId: string) => string;
  voiceModelsOnDisk: (
    root: string,
    present: (file: string) => boolean,
  ) => Array<Record<string, unknown>>;
  voiceInstallPlan: (
    root: string,
    probe: Record<string, unknown>,
    deps?: Record<string, unknown>,
  ) => { items: Array<{ id: string; optional?: boolean; fallback?: string }> };
};
const download = req("../../electron/model-download.cjs") as {
  downloadModel: (
    job: unknown,
    onEvent?: (event: Record<string, unknown>) => void,
  ) => Promise<{
    ok: boolean;
    error?: string;
    path?: string;
    source?: string;
    attempts?: Array<{ source: string; error: string }>;
  }>;
};

const SILERO_BYTES = 2327524;
const TURN_BYTES = 8679182;
const WAKE_BYTES = 1326578;
const BRANCH = /\/(master|main|latest|HEAD|develop)(\/|$|\?)|[?&]ref=(master|main)/i;
const COMMIT = /^[0-9a-f]{40}$/;

const jobs = weights.pinnedJobs();
const job = (id: string) => jobs.find((row) => row.id === id) as Job;

describe("no helper byte is fetched from a moving branch on trust", () => {
  it("lists every helper; a source on a branch address is settled by the resolver, and none carries a typed digest", () => {
    expect(jobs.map((row) => row.id).sort()).toEqual(["silero-vad", "smart-turn", "wake-embed"]);
    for (const row of jobs) {
      const sources = row.sources || [];
      expect(sources.length, row.id).toBeGreaterThanOrEqual(1);
      expect(row.sha256, `${row.id} holds no typed digest`).toBeUndefined();
      for (const source of sources) {
        expect(source.url, `${row.id}: ${source.url}`).toMatch(/^https:\/\//);
        expect(source.sha256, `${row.id}: ${source.url} holds no typed digest`).toBeUndefined();
        if (BRANCH.test(source.url)) {
          // the address only names the file: the commit and the digest come from the resolver (or the other road's)
          expect(
            source.resolveId || source.sha256From,
            `${row.id}: ${source.url} is on a branch, so it must be settled`,
          ).toBeTruthy();
        }
      }
    }
  });

  it("the plain source text of voice-pins.cjs holds no branch URL, and voice-weights.cjs only the settled helper sources", () => {
    const settled = new Set(
      jobs.flatMap((row) =>
        (row.sources || [])
          .filter((source) => source.resolveId || source.sha256From)
          .map((source) => source.url),
      ),
    );
    for (const file of ["voice-weights.cjs", "voice-pins.cjs"]) {
      const text = fs.readFileSync(path.join(__dirname, "../../electron", file), "utf8");
      const urls =
        text.match(
          /https:\/\/(?:huggingface\.co|github\.com|raw\.githubusercontent\.com|modelscope\.cn)[^\s"'`)]*/g,
        ) || [];
      for (const url of urls) {
        if (file === "voice-weights.cjs" && settled.has(url)) continue;
        expect(url, `${file}: ${url}`).not.toMatch(BRANCH);
      }
    }
  });

  it("voice-pins.cjs and voice-weights.cjs hold no 40-hex commit and no typed 64-hex digest", () => {
    for (const file of ["voice-weights.cjs", "voice-pins.cjs"]) {
      const text = fs.readFileSync(path.join(__dirname, "../../electron", file), "utf8");
      expect(text.match(/\b[0-9a-f]{40}\b/g) || [], `${file} commits`).toEqual([]);
    }
    const pinText = fs.readFileSync(path.join(__dirname, "../../electron/voice-pins.cjs"), "utf8");
    expect(pinText.match(/\b[0-9a-f]{64}\b/g) || []).toEqual([]);
  });
});

describe("Silero VAD: the file is chosen here, the commit and digest are the resolver's", () => {
  const row = job("silero-vad");
  it("names istupakov/silero-vad-onnx and its file at the branch head to be resolved, with a size hint only", () => {
    expect(row.spec).toMatchObject({
      id: "voice:silero-vad",
      compare: "commit",
      sources: [{ kind: "hf-file", repo: "istupakov/silero-vad-onnx", file: "silero_vad.onnx" }],
    });
    expect(row.sources?.[0]?.url).toBe(row.url);
    expect(row.url).toBe(
      "https://huggingface.co/istupakov/silero-vad-onnx/resolve/main/silero_vad.onnx",
    );
    expect(row.sources?.[0]?.resolveId).toBe("silero-vad");
    expect(row.sizeHint).toBe(SILERO_BYTES);
    expect(row.sha256).toBeUndefined();
    expect(row.file).toBe("silero_vad.onnx");
  });

  it("no source holds a typed digest or size: the second road inherits the resolved file's digest", () => {
    for (const source of row.sources || []) {
      expect(source.kind).toBe("url");
      expect(source.sha256).toBeUndefined();
      expect(source.bytes).toBeUndefined();
    }
    expect(row.sources?.[1]?.sha256From).toBe("silero-vad");
  });

  it("the secondary source is labelled and names its release tag at run time: no tag is typed, and it is never a branch", () => {
    const second = row.sources?.[1] as { url?: string; label?: string; tagFrom?: string };
    expect(second?.url).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/snakers4\/silero-vad\/\{tag\}\/src\/silero_vad\/data\/silero_vad\.onnx$/,
    );
    expect(second?.url).not.toMatch(/\/(v\d|master|main)/);
    expect(second?.tagFrom).toBe("snakers4/silero-vad");
    expect(second?.label).toMatch(/secondary/i);
    expect(row.sources?.[0]?.label).toMatch(/Hugging Face/);
  });

  it("the resolver compares by commit, so the bytes are fetched at a full 40-character revision", () => {
    expect(row.spec.compare).toBe("commit");
    expect(row.spec.sources[0]?.["kind"]).toBe("hf-file");
    expect(row.sources?.[0]?.url).not.toMatch(COMMIT); // no commit is typed here
  });
});

describe("Smart Turn: the file is chosen here, the commit and digest are the resolver's", () => {
  it("names pipecat-ai/smart-turn-v3 and its file, with a size hint and the ModelScope road behind it", () => {
    const row = job("smart-turn");
    expect(row.spec).toMatchObject({
      id: "voice:smart-turn",
      compare: "commit",
      sources: [
        { kind: "hf-file", repo: "pipecat-ai/smart-turn-v3", file: "smart-turn-v3.2-cpu.onnx" },
      ],
    });
    expect(row.url).toMatch(
      /pipecat-ai\/smart-turn-v3\/resolve\/(?:main|[0-9a-f]{40})\/smart-turn-v3\.2-cpu\.onnx$/,
    );
    expect(row.sizeHint).toBe(TURN_BYTES);
    expect(row.sha256).toBeUndefined();
    expect(row.sources?.[0]?.url).toBe(row.url);
    expect(row.sources?.[0]?.resolveId).toBe("smart-turn");
    expect(row.sources?.[1]?.sha256From).toBe("smart-turn");
    expect(row.sources?.[1]?.url).toContain("modelscope.cn");
  });
});

describe("the wake embedding model pin", () => {
  it("is one optional file from a fixed release line, its size a hint and its digest the resolver's, installed under FRIDAY's own name", () => {
    const row = job("wake-embed");
    expect(row).toMatchObject({
      file: "wake-embed.onnx",
      sizeHint: WAKE_BYTES,
      dir: ["models", "wake"],
      optional: true,
    });
    expect(row.sha256).toBeUndefined();
    expect(row.spec).toMatchObject({
      id: "voice:wake-embed",
      sources: [
        { kind: "github-releases", repo: "dscripka/openWakeWord", tagPattern: "^v0\\.5\\." },
      ],
    });
    expect(row.fallback).toBeTruthy();
    expect(row.sources).toHaveLength(1);
    expect(row.sources?.[0]).toMatchObject({
      fileName: "wake-embed.onnx",
      resolveId: "wake-embed",
    });
    expect(row.sources?.[0]?.sha256).toBeUndefined();
    expect(row.url).toMatch(
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v\d+\.\d+\.\d+\/embedding_model\.onnx$/,
    );
    expect(weights.isOptionalHelper("wake-embed")).toBe(true);
    expect(weights.modelRegistry().find((r) => r.catalogId === "wake-embed")).toMatchObject({
      file: "wake-embed.onnx",
      dir: ["models", "wake"],
      optional: true,
      label: "Wake word embedding",
    });
    expect(weights.manifestOf("wake-embed")).toMatchObject({
      kind: "voice",
      diskBytes: WAKE_BYTES,
    });
  });

  it("a failed fetch names the pin and is a note, and the file is found where the wake engine opens it", () => {
    expect(job("wake-embed").failureLine({ attempts: [] })).toContain("wake-embed");
    const root = path.join(os.tmpdir(), "friday-wake-embed-root");
    expect(weights.modelPath(root, "wake-embed")).toBe(
      path.join(root, "models", "wake", "wake-embed.onnx"),
    );
    const present = (file: string) => file === path.join(root, "models", "wake", "wake-embed.onnx");
    expect(weights.voiceModelsOnDisk(root, present)).toContainEqual(
      expect.objectContaining({ catalogId: "wake-embed", kind: "voice" }),
    );
  });
});

describe("optional helpers expose their fallback", () => {
  it("both helpers are optional with a named fallback, and the helper is exported", () => {
    expect(weights.isOptionalHelper("silero-vad")).toBe(true);
    expect(weights.isOptionalHelper("smart-turn")).toBe(true);
    expect(weights.isOptionalHelper("supertonic-3")).toBe(false);
    expect(weights.isOptionalHelper("faster-whisper-small")).toBe(false);
    expect(weights.isOptionalHelper("")).toBe(false);
    expect(weights.isOptionalHelper(undefined as unknown as string)).toBe(false);
    expect(job("silero-vad").optional).toBe(true);
    expect(job("silero-vad").fallback).toMatch(/energy/i);
    expect(job("smart-turn").optional).toBe(true);
    expect(job("smart-turn").fallback).toBeTruthy();
  });

  it("the registry rows and the install plan carry the flag", () => {
    const rows = weights.modelRegistry();
    expect(rows.find((row) => row.catalogId === "silero-vad")?.optional).toBe(true);
    expect(rows.find((row) => row.catalogId === "smart-turn")?.optional).toBe(true);
    expect(rows.find((row) => row.catalogId === "supertonic-3")?.optional).not.toBe(true);
    const plan = weights.voiceInstallPlan(
      path.join(os.tmpdir(), "friday-plan-none"),
      {
        totalRamGb: 16,
        freeRamGb: 10,
        cpuThreads: 8,
        gpu: { name: "", vramGb: 0, source: "none", cudaRuntimeReady: false },
      },
      { statfs: () => ({ bavail: 10 ** 12, bsize: 1 }), exists: () => false },
    );
    const silero = plan.items.find((item) => item.id === "silero-vad");
    expect(silero?.optional).toBe(true);
    expect(silero?.fallback).toMatch(/energy/i);
    expect(plan.items.find((item) => item.id === "supertonic-3")?.optional).not.toBe(true);
  });

  it("pinnedJobs returns copies: changing one never changes the table", () => {
    const first = weights.pinnedJobs();
    (first[0] as Job).sources?.push({ kind: "url", url: "x", sha256: "", bytes: 0, label: "" });
    (first[0] as Job).dir.push("x");
    const again = weights.pinnedJobs();
    expect(again[0]?.sources?.length).toBe(jobs[0]?.sources?.length);
    expect(again[0]?.dir).toEqual(jobs[0]?.dir);
  });
});

describe("a checksum mismatch on one source tries the next, then reports both", () => {
  let server: Server | null = null;
  const roots: string[] = [];
  afterEach(async () => {
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = null;
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const serve = async (routes: Record<string, Buffer>) => {
    server = createServer((request, response) => {
      const body = routes[String(request.url)];
      if (!body) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "content-length": body.length });
      response.end(request.method === "HEAD" ? undefined : body);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return (server.address() as { port: number }).port;
  };
  const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");
  const sourcesFor = (port: number, good: Buffer): Source[] =>
    ["first", "second"].map((name) => ({
      kind: "url",
      url: `http://127.0.0.1:${port}/${name}/silero_vad.onnx`,
      sha256: sha(good),
      bytes: good.length,
      label: `source ${name}`,
    }));
  const root = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pinsrc-"));
    roots.push(dir);
    return dir;
  };

  it("moved first source (other bytes), good second source: the pinned file lands", async () => {
    const good = Buffer.from("the-pinned-silero-bytes");
    const port = await serve({
      "/first/silero_vad.onnx": Buffer.from("upstream-replaced-this-file!"),
      "/second/silero_vad.onnx": good,
    });
    const dir = root();
    const result = await download.downloadModel({
      modelId: "silero-vad",
      dir,
      sources: sourcesFor(port, good),
    });
    expect(result.ok).toBe(true);
    expect(result.source).toBe("source second");
    expect(result.attempts?.map((a) => a.source)).toEqual(["source first"]);
    expect(result.attempts?.[0]?.error).toMatch(/checksum mismatch/);
    expect(fs.readFileSync(path.join(dir, "silero-vad", "silero_vad.onnx"))).toEqual(good);
  });

  it("both sources wrong: nothing is kept and both failures are named", async () => {
    const good = Buffer.from("the-pinned-silero-bytes");
    const port = await serve({
      "/first/silero_vad.onnx": Buffer.from("moved-branch-bytes-aaaa"),
      "/second/silero_vad.onnx": Buffer.from("moved-tag-bytes-bbbbbbb"),
    });
    const dir = root();
    const result = await download.downloadModel({
      modelId: "silero-vad",
      dir,
      sources: sourcesFor(port, good),
    });
    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, "silero-vad", "silero_vad.onnx"))).toBe(false);
    const line = job("silero-vad").failureLine(result);
    expect(line).toContain("silero-vad");
    expect(line).toContain("source first");
    expect(line).toContain("source second");
    expect(line).toMatch(/checksum mismatch/);
    expect(line).toMatch(/optional/i);
  });

  it("the failure line stays safe on an empty result", () => {
    expect(job("silero-vad").failureLine({})).toContain("silero-vad");
    expect(job("smart-turn").failureLine({ attempts: [] })).toContain("smart-turn");
  });
});
