/**
 * Candidate model rows (config/friday-core.json `candidates`, the `candidate: true` flags on q4b and recall-lite, and
 * electron/voice-pins.cjs `CANDIDATES`): every file is listed by name with its size and SHA-256 at a pinned revision,
 * no script and no pickle is ever listed, new rows live under models/candidates/<kind>/<id>, and the rejected
 * repositories have no row. Offline: only the catalogs are read, no weight is fetched.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const req = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const corePath = path.join(root, "config", "friday-core.json");
const pinsPath = path.join(root, "electron", "voice-pins.cjs");

type CoreFile = {
  name?: string;
  disk?: string;
  sizeHint: number;
  bytes?: number;
  sha256?: string;
  upstream?: unknown;
};
type CoreVariant = {
  id: string;
  candidate?: boolean;
  kind?: string;
  runner?: string;
  licence: { id: string };
  files: Array<{
    disk: string;
    sizeHint: number;
    bytes?: number;
    sha256?: string;
    upstream: { repo: string; revision?: string; file: string };
  }>;
};
type CoreCandidate = {
  id: string;
  candidate: boolean;
  kind: string;
  runner: string;
  repo: string;
  revision?: string;
  licence: { id: string; source: string };
  dir: string;
  files: CoreFile[];
};
const core = JSON.parse(fs.readFileSync(corePath, "utf8")) as {
  variants: CoreVariant[];
  candidates: { dirRoot: string; optIn: string; rows: CoreCandidate[] };
};
type PinRow = {
  candidate: boolean;
  existing?: boolean;
  kind: string;
  runner: string;
  repo: string;
  revision: string;
  license: string;
  dir: string;
  files: Record<string, { sha256: string | null; bytes: number | null; sizeHint: number }>;
};
const pins = req("../../electron/voice-pins.cjs") as {
  CANDIDATES: Record<string, PinRow>;
  PINS: Record<string, { revision: string; files: Record<string, unknown> }>;
};

const fridayCore = req("../../electron/friday-core.cjs") as {
  read: () => { variants: CoreVariant[]; candidates: { rows: CoreCandidate[] } };
};

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const CODE_OR_PICKLE =
  /\.(py|pyc|sh|bat|cmd|ps1|js|cjs|pt|pth|ckpt|bin|pkl|pickle|joblib|npy|npz)$/i;
const GLOB = /[*?[\]{}]/;
const REJECTED = ["ai4bharat/IndicF5", "Turtlemint-India/Hindi_Text_To_Speech"];
const KINDS = ["brain", "stt", "tts", "memory"];
const RUNNERS = ["llama.cpp", "ort", "ct2", "torch"];

/** A CTranslate2 `model.bin` is its own binary format, not a pickle; every other `.bin` stays refused. */
function goodName(name: string, runner = ""): void {
  expect(name, "a file has an explicit name").toMatch(/^[\w.-]+(\/[\w.-]+)*$/);
  expect(name, `${name} is no glob`).not.toMatch(GLOB);
  const ct2Weights = runner === "ct2" && /(^|\/)model\.bin$/.test(name);
  if (!ct2Weights) expect(name, `${name} is no script or pickle`).not.toMatch(CODE_OR_PICKLE);
}

/** The catalog lists a file by name with its size hint; it holds no digest and no revision of its own. */
function goodFile(name: string, sizeHint: number, runner = ""): void {
  goodName(name, runner);
  expect(Number.isInteger(sizeHint) && sizeHint > 0, `${name} has a size hint`).toBe(true);
}

/** What the resolver's record gives that file: the exact size and the full SHA-256. */
function resolvedFile(
  name: string,
  bytes: number | null | undefined,
  sha256: string | null | undefined,
): void {
  expect(Number.isInteger(bytes) && (bytes as number) > 0, `${name} has a resolved size`).toBe(
    true,
  );
  expect(sha256, `${name} has a resolved SHA-256`).toMatch(HEX64);
}

// The catalogs keep the choice; the commit, SHA-256 and exact size of every file are the resolver's stored answer.
let seeded: ReturnType<typeof seedResolved>;
beforeAll(() => {
  seeded = seedResolved();
});
afterAll(() => seeded.restore());

describe("friday-core candidates", () => {
  it("flags q4b and recall-lite as candidates with a kind and a runner, and no other variant", () => {
    const flagged = core.variants.filter((v) => v.candidate).map((v) => v.id);
    expect(flagged.sort()).toEqual(["q4b", "recall-lite"]);
    const q4b = core.variants.find((v) => v.id === "q4b");
    const lite = core.variants.find((v) => v.id === "recall-lite");
    expect([q4b?.kind, q4b?.runner]).toEqual(["brain", "llama.cpp"]);
    expect([lite?.kind, lite?.runner]).toEqual(["memory", "llama.cpp"]);
    const wired = fridayCore.read();
    for (const v of [q4b, lite]) {
      expect(v?.licence.id).toBeTruthy();
      for (const f of v!.files) {
        goodFile(f.upstream.file, f.sizeHint);
        // The committed config carries no digest, size or commit: those come from the resolver record.
        expect([f.sha256, f.bytes, f.upstream.revision]).toEqual([undefined, undefined, undefined]);
      }
      const resolved = wired.variants.find((w) => w.id === v!.id)!;
      for (const f of resolved.files) {
        goodFile(f.upstream.file, f.sizeHint);
        resolvedFile(f.upstream.file, f.bytes, f.sha256);
        expect(f.upstream.revision).toMatch(HEX40);
      }
    }
  });

  it("lists the Qwen3 embedder and reranker with torch weights, one file after another", () => {
    const rows = core.candidates.rows;
    expect(rows.map((r) => r.id)).toEqual(["qwen3-embedding-0.6b", "qwen3-reranker-0.6b"]);
    expect(core.candidates.dirRoot).toBe("models/candidates");
    expect(core.candidates.optIn).toBe("FRIDAY_SETUP_CANDIDATES=1");
    const wired = fridayCore.read();
    for (const r of rows) {
      expect(r.candidate).toBe(true);
      expect(r.kind).toBe("memory");
      expect(r.runner).toBe("torch");
      expect(KINDS).toContain(r.kind);
      expect(RUNNERS).toContain(r.runner);
      expect(r.revision, "the config holds no commit").toBeUndefined();
      expect(wired.candidates.rows.find((w) => w.id === r.id)!.revision).toMatch(HEX40);
      expect(r.licence.id).toBe("Apache-2.0");
      expect(r.licence.source).toContain(r.repo);
      expect(r.dir).toBe(`models/candidates/${r.kind}/${r.id}`);
      const names = r.files.map((f) => f.name!);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain("model.safetensors");
      for (const f of r.files) {
        goodFile(f.name!, f.sizeHint);
        expect([f.sha256, f.bytes], `${f.name} holds no digest`).toEqual([undefined, undefined]);
      }
      for (const f of wired.candidates.rows.find((w) => w.id === r.id)!.files)
        resolvedFile(f.name!, f.bytes, f.sha256);
    }
  });
});

describe("voice-pins candidates", () => {
  const rows = Object.entries(pins.CANDIDATES);

  it("holds the four new weights-only rows and the three already pinned ears", () => {
    expect(Object.keys(pins.CANDIDATES).sort()).toEqual([
      "hinglish-ear-trelis",
      "indus-pocket-tts",
      "maya-transcribe",
      "parakeet-ear",
      "qwen3-asr-0.6b",
      "qwen3-asr-hinglish",
      "stream-ear-nemotron",
    ]);
    const repos = rows.map(([, r]) => r.repo).sort();
    expect(repos).toEqual(
      [
        "Indus-Labs/indus-pocket-tts",
        "Qwen/Qwen3-ASR-0.6B",
        "istupakov/parakeet-tdt-0.6b-v2-onnx",
        "maya-research/maya-transcribe",
        "moorlee/qwen3-asr-0.6b-hinglish",
        "nikh360pro/capsbro-hinglish-ct2",
        "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8",
      ].sort(),
    );
  });

  it("gives every file a name and a size hint, resolves a SHA-256 and the exact size for it, and gives the row a 40-hex revision and a licence", () => {
    for (const [id, r] of rows) {
      expect(r.candidate, id).toBe(true);
      expect(KINDS, id).toContain(r.kind);
      expect(["stt", "tts"], id).toContain(r.kind);
      expect(RUNNERS, id).toContain(r.runner);
      expect(r.revision, id).toMatch(HEX40);
      expect(r.license, id).toBeTruthy();
      const names = Object.keys(r.files);
      expect(names.length, id).toBeGreaterThan(0);
      for (const n of names) {
        goodFile(n, r.files[n]!.sizeHint, r.runner);
        resolvedFile(n, r.files[n]!.bytes, r.files[n]!.sha256);
        expect(r.files[n]!.bytes, n).toBe(r.files[n]!.sizeHint);
      }
    }
  });

  it("stores a new row under models/candidates/<kind>/<id> and an existing one in its own folder", () => {
    for (const [id, r] of rows) {
      if (r.existing) {
        expect(r.dir, id).toBe(`models/${id}`);
        const pin = pins.PINS[r.repo]!;
        expect(r.revision, id).toBe(pin.revision);
        expect(r.files, id).toBe(pin.files);
      } else {
        expect(r.dir, id).toBe(`models/candidates/${r.kind}/${id}`);
      }
    }
  });

  it("never lists a script or the upstream inference code, and keeps the weights safetensors", () => {
    for (const [id, r] of rows) {
      for (const n of Object.keys(r.files)) {
        expect(n, id).not.toMatch(/\.py$/);
        expect(n, id).not.toMatch(/(^|\/)(transcribe|speak|benchmark|requirements)\b/);
      }
      if (r.runner === "torch") {
        expect(
          Object.keys(r.files).some((n) => n.endsWith(".safetensors")),
          id,
        ).toBe(true);
      }
    }
    const maya = pins.CANDIDATES["maya-transcribe"]!;
    expect(Object.keys(maya.files)).not.toContain("transcribe.py");
    expect(Object.keys(maya.files)).toContain("model.safetensors");
  });

  it("carries the Indus voice weights under their own CC-BY-4.0 licence", () => {
    const indus = pins.CANDIDATES["indus-pocket-tts"]!;
    expect(indus.kind).toBe("tts");
    expect(indus.license).toBe("CC-BY-4.0");
    expect(Object.keys(indus.files)).toEqual(
      expect.arrayContaining(["model.safetensors", "tokenizer.model"]),
    );
  });
});

describe("rejected repositories", () => {
  it("have no row in either catalog", () => {
    const text = fs.readFileSync(corePath, "utf8") + fs.readFileSync(pinsPath, "utf8");
    for (const repo of REJECTED) expect(text).not.toContain(repo);
    for (const [, r] of Object.entries(pins.CANDIDATES)) expect(REJECTED).not.toContain(r.repo);
    for (const r of core.candidates.rows) expect(REJECTED).not.toContain(r.repo);
  });
});
