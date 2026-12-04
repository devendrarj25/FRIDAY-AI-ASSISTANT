/**
 * Weights assembly: one FRIDAY record per role (brain, memory, voice) at <ROOT>/models/friday-weights.json, derived from
 * the existing pins (config/friday-core.json, config/friday-models.json, electron/voice-pins.cjs). No network, no tensor
 * merge, no copies or moves: voice folders keep their catalog names. The disk is an in-memory fake, so no weight is needed.
 */
import { describe, expect, it, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fakeCommit, fakeSha, seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const assemble = req(path.join(root, "scripts/assemble-weights.cjs"));
const core = req(path.join(root, "electron/friday-core.cjs"));
const voice = req(path.join(root, "electron/voice-weights.cjs"));
const pins = req(path.join(root, "electron/voice-pins.cjs"));
// The manifest as the app reads it: the choice from config, the commit, size and SHA-256 from the resolver's stored answers.
const coreManifest = core.read();
const modelsManifest = JSON.parse(
  readFileSync(path.join(root, "config/friday-models.json"), "utf8"),
);

const FRIDAY = "/friday";
const RECORD = `${FRIDAY}/models/friday-weights.json`;
type Row = {
  id: string;
  role: string;
  ok: boolean;
  state: string;
  line: string;
  text: string;
  notice: Notice | null;
};
type Notice = { id: string; label: string; reason: string; intentional: boolean };
type File = {
  file: string;
  path: string;
  bytes: number;
  sha256: string;
  verified: string;
  source: string;
  url: string;
  revision: string;
};
type Item = {
  fridayId: string;
  fridayName: string;
  use: string;
  languages: string[];
  dir: string;
  files: File[];
  licence: string;
  licenceClass: string;
  state: string;
  optional?: boolean;
};
type Role = { fridayName: string; pack: string; state: string; items: Item[] };
type WeightsRecord = {
  schema: number;
  assembledAt: string;
  ramGb: number;
  vramGb: number;
  tier: string;
  roles: { brain: Role; memory: Role; voice: Role };
};
type Result = { rows: Row[]; record: WeightsRecord | null; notices: Notice[]; blocked: boolean };

/** An in-memory disk with the few fs calls the assembler makes. */
function memfs(seed: Record<string, { size: number; mtimeMs?: number }> = {}) {
  const files = new Map<string, { size: number; mtimeMs: number; text?: string }>();
  for (const [p, f] of Object.entries(seed))
    files.set(p, { size: f.size, mtimeMs: f.mtimeMs ?? 1 });
  const log = { writes: [] as string[], renames: [] as string[] };
  const missing = (p: string) => Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
  const k = (p: string) => p.replace(/\\/g, "/");
  const fake = {
    files,
    log,
    failWrite: false,
    statSync(p: string, opts?: { throwIfNoEntry?: boolean }) {
      const f = files.get(k(p));
      if (!f) {
        if (opts?.throwIfNoEntry === false) return undefined;
        throw missing(p);
      }
      return { size: f.size, mtimeMs: f.mtimeMs, isFile: () => true, isDirectory: () => false };
    },
    existsSync: (p: string) => files.has(k(p)),
    readFileSync(p: string) {
      const f = files.get(k(p));
      if (!f || f.text === undefined) throw missing(p);
      return f.text;
    },
    mkdirSync() {},
    writeFileSync(p: string, text: string) {
      if (fake.failWrite) throw new Error("EACCES: the folder is read-only");
      log.writes.push(k(p));
      files.set(k(p), { size: Buffer.byteLength(text), mtimeMs: 1, text });
    },
    renameSync(from: string, to: string) {
      log.renames.push(`${k(from)} -> ${k(to)}`);
      const f = files.get(k(from));
      if (!f) throw missing(from);
      files.delete(k(from));
      files.set(k(to), f);
    },
    rmSync(p: string) {
      files.delete(k(p));
    },
  };
  return fake;
}
type Fs = ReturnType<typeof memfs>;

const put = (fs: Fs, file: string, size: number, mtimeMs = 1) => {
  fs.files.set(file, { size, mtimeMs });
};

/** Put every pinned file of one voice catalog id on the fake disk, at its pinned size. */
function placeVoice(fs: Fs, catalogId: string, mtimeMs = 1) {
  const row = voice.modelRegistry().find((r: { catalogId: string }) => r.catalogId === catalogId);
  const dir = [FRIDAY, ...row.dir].join("/");
  if (row.file) return put(fs, `${dir}/${row.file}`, row.bytes, mtimeMs);
  const pin = row.derivedFrom ? voice.derivedEarPin(catalogId) : pins.pinForRepo(row.repo);
  if (!pin) return;
  for (const [name, f] of Object.entries(pin.files as Record<string, { bytes: number }>))
    put(fs, `${dir}/${name}`, f.bytes, mtimeMs);
}

function placeCore(fs: Fs, variantId: string, mtimeMs = 1) {
  const variant = coreManifest.variants.find((v: { id: string }) => v.id === variantId);
  for (const f of variant.files)
    put(fs, `${FRIDAY}/models/friday-core/${f.disk}`, f.bytes, mtimeMs);
}

const SIXTEEN_VOICE = [
  "silero-vad",
  "smart-turn",
  "faster-whisper-small",
  "supertonic-3",
  "hindi-ear",
  "hindi-punct",
  "hinglish-ear",
  "moonshine-ear",
  "parakeet-ear",
];

function fullDisk() {
  const fs = memfs();
  for (const id of ["e4b", "q9b", "recall"]) placeCore(fs, id);
  for (const id of SIXTEEN_VOICE) placeVoice(fs, id);
  return fs;
}

const run = (
  fs: Fs,
  over: Record<string, unknown> = {},
  deps: Record<string, unknown> = {},
): Result =>
  assemble.assembleWeights({
    root: FRIDAY,
    ramGb: 15.8,
    vramGb: 0,
    env: {},
    deps: {
      fs,
      now: () => 1_700_000_000_000,
      readMarker: () => null,
      servedSource: () => "",
      ...deps,
    },
    ...over,
  });
const written = (fs: Fs) => JSON.parse(fs.files.get(RECORD)!.text!) as WeightsRecord;

describe("the record of a 16 GB CPU PC (D1 shape)", () => {
  it("writes <ROOT>/models/friday-weights.json: schema 1, the tier, three roles with their FRIDAY names and packs", () => {
    const fs = fullDisk();
    const result = run(fs);
    const record = written(fs);
    expect(result.record).toEqual(record);
    expect(Object.keys(record)).toEqual([
      "schema",
      "assembledAt",
      "ramGb",
      "vramGb",
      "tier",
      "roles",
    ]);
    expect(record).toMatchObject({ schema: 1, ramGb: 15.8, vramGb: 0, tier: "cpu-16" });
    expect(record.assembledAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(Object.keys(record.roles)).toEqual(["brain", "memory", "voice"]);
    expect(record.roles.brain).toMatchObject({ fridayName: "FRIDAY Brain", pack: "brain-weights" });
    expect(record.roles.memory).toMatchObject({
      fridayName: "FRIDAY Memory",
      pack: "recall-weights",
    });
    expect(record.roles.voice).toMatchObject({ fridayName: "FRIDAY Voice", pack: "voice-weights" });
    expect(record.roles.brain.state).toBe("ready");
    expect(record.roles.memory.state).toBe("ready");
    // Hinglish Pro is an optional release-only ear that is not on this fake disk
    expect(record.roles.voice.state).toBe("partial");
  });

  it("lists the brain pair, the recall embedder and the voice items with FRIDAY names, uses and languages", () => {
    const fs = fullDisk();
    const { roles } = run(fs).record!;
    expect(roles.brain.items.map((i) => [i.fridayId, i.use])).toEqual([
      ["friday-core", "fast"],
      ["friday-core-pro", "best"],
    ]);
    expect(roles.brain.items[1]).toMatchObject({
      fridayName: "FRIDAY Core Pro",
      dir: "models/friday-core",
      licence: "Apache-2.0",
      licenceClass: "permissive",
    });
    expect(roles.memory.items.map((i) => i.fridayId)).toEqual(["friday-recall"]);
    const voiceUse = Object.fromEntries(roles.voice.items.map((i) => [i.fridayId, i.use]));
    expect(voiceUse).toMatchObject({
      "friday-listen-gate": "vad",
      "friday-turn": "turn",
      "friday-ear-small": "fast",
      "friday-ear-quick": "fast",
      "friday-ear-english": "best",
      "friday-ear-hindi": "fast",
      "friday-punctuate-hindi": "punct",
      "friday-ear-hinglish": "fast",
      "friday-voice": "tts",
    });
    const hindi = roles.voice.items.find((i) => i.fridayId === "friday-ear-hindi")!;
    expect(hindi.languages).toEqual(["hi"]);
    const tts = roles.voice.items.find((i) => i.fridayId === "friday-voice")!;
    expect(tts.languages).toEqual(["en", "hi", "hinglish"]);
    expect(tts.licenceClass).toBe("use-restricted");
    const parakeet = roles.voice.items.find((i) => i.fridayId === "friday-ear-english")!;
    expect(parakeet.licenceClass).toBe("attribution");
  });

  it("records every file really on disk with FRIDAY file name, pinned size and sha, url and revision", () => {
    const fs = fullDisk();
    const { roles } = run(fs).record!;
    const pro = roles.brain.items[1]!;
    expect(pro.files).toEqual([
      {
        file: "friday-core-pro--Qwen3.5-9B-Q4_K_M.gguf",
        path: "friday-core-q9b.gguf",
        bytes: 5680522464,
        sha256: fakeSha("hf:unsloth/Qwen3.5-9B-GGUF:Qwen3.5-9B-Q4_K_M.gguf"),
        verified: "size",
        source: "unknown",
        url: `https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${fakeCommit("unsloth/Qwen3.5-9B-GGUF")}/Qwen3.5-9B-Q4_K_M.gguf`,
        revision: fakeCommit("unsloth/Qwen3.5-9B-GGUF"),
        mtimeMs: 1,
      },
    ]);
    const upstream = new Map<string, string>(
      coreManifest.variants.flatMap(
        (v: { files: { disk: string; upstream: { file: string } }[] }) =>
          v.files.map((f) => [f.disk, f.upstream.file] as const),
      ),
    );
    const helperIds = new Set<string>(
      voice
        .modelRegistry()
        .filter((r: { file?: string }) => r.file)
        .map((r: { fridayId: string }) => r.fridayId),
    );
    for (const item of Object.values(roles).flatMap((r) => r.items))
      for (const f of item.files) {
        // the release name is <fridayId>--<the pinned file name>: the upstream name for Core, the folder path for a voice model
        expect(f.file, f.path).toBe(`${item.fridayId}--${upstream.get(f.path) ?? f.path}`);
        // a single-file voice helper is settled by the resolver at download time: its record is size-verified only
        if (helperIds.has(item.fridayId)) expect(f.sha256 ?? undefined).toBeUndefined();
        else expect(f.sha256, `${item.fridayId} ${f.path}`).toMatch(/^[a-f0-9]{64}$/);
        expect(f.bytes).toBeGreaterThan(0);
      }
  });

  it("keeps the voice folders under their catalog names: nothing is copied, moved or renamed", () => {
    const fs = fullDisk();
    const before = new Set(fs.files.keys());
    const { roles } = run(fs).record!;
    for (const item of roles.voice.items) {
      const row = voice
        .modelRegistry()
        .find((r: { fridayId: string }) => r.fridayId === item.fridayId);
      expect(item.dir).toBe(row.dir.join("/"));
    }
    // the only things the assembler touched: the record and its .part
    expect(fs.log.renames).toEqual([`${RECORD}.part -> ${RECORD}`]);
    for (const p of before) expect(fs.files.has(p)).toBe(true);
    expect([...fs.files.keys()].filter((p) => !before.has(p))).toEqual([RECORD]);
  });

  it("prints one summary row per role with the sizes, the check and the time", () => {
    const fs = fullDisk();
    const { rows } = run(fs);
    expect(rows.map((r) => r.id)).toEqual(["brain", "memory", "voice"]);
    expect(rows[0]!.line).toBe(
      "√ FRIDAY Brain  fast friday-core 5.2 GB · best friday-core-pro 5.7 GB · size verified · 0.0s",
    );
    expect(rows[1]!.line).toMatch(
      /^√ FRIDAY Memory {2}friday-recall 635 MB \(bge-m3 Q8_0\) · size verified · 0\.0s$/,
    );
    expect(rows[2]!.line).toMatch(/^√ FRIDAY Voice {2}\d+ (of \d+ )?models /);
    for (const row of rows) {
      expect(row.ok).toBe(true);
      expect(row.notice).toBeNull();
      expect(row.text).toBe(row.line);
    }
  });
});

describe("determinism and the write", () => {
  it("same inputs give a byte-identical record even when the clock moved, and no second write", () => {
    const fs = fullDisk();
    run(fs);
    const first = fs.files.get(RECORD)!.text!;
    fs.log.writes.length = 0;
    run(fs, {}, { now: () => 1_800_000_000_000 });
    expect(fs.files.get(RECORD)!.text).toBe(first);
    expect(fs.log.writes).toEqual([]);
    // two fresh disks with the same files give the same bytes too
    const other = fullDisk();
    run(other);
    expect(other.files.get(RECORD)!.text).toBe(first);
  });

  it("writes through a .part file and renames it; a changed disk rewrites the record", () => {
    const fs = fullDisk();
    run(fs);
    expect(fs.log.writes).toEqual([`${RECORD}.part`]);
    fs.files.delete(`${FRIDAY}/models/friday-core/friday-core-q9b.gguf`);
    run(fs, {}, { now: () => 1_800_000_000_000 });
    expect(fs.log.writes).toHaveLength(2);
    const record = written(fs);
    expect(record.assembledAt).toBe(new Date(1_800_000_000_000).toISOString());
    expect(record.roles.brain.items[1]!.files).toEqual([]);
    expect(record.roles.brain.items[1]!.state).toBe("missing");
  });
});

describe("the tiers decide by TOTAL RAM and VRAM", () => {
  it("8, 16 and 32 GB CPU PCs get their own brain pair and recall tier", () => {
    const at = (ramGb: number) => {
      const fs = fullDisk();
      placeCore(fs, "recall-lite");
      placeCore(fs, "e2b");
      return run(fs, { ramGb }).record!;
    };
    const eight = at(8);
    expect(eight.tier).toBe("cpu-8");
    expect(eight.roles.brain.items).toEqual([]);
    expect(eight.roles.memory.items.map((i) => i.fridayId)).toEqual(["friday-recall-lite"]);
    const sixteen = at(16);
    expect(sixteen.tier).toBe("cpu-16");
    expect(sixteen.roles.brain.items.map((i) => i.fridayId)).toEqual([
      "friday-core",
      "friday-core-pro",
    ]);
    expect(sixteen.roles.memory.items.map((i) => i.fridayId)).toEqual(["friday-recall"]);
    const big = at(32);
    expect(big.tier).toBe("cpu-32");
    expect(big.roles.brain.items.map((i) => i.use)).toEqual(["fast", "best"]);
    expect(at(12).roles.brain.items.map((i) => i.fridayId)).toEqual(["friday-core-lite"]);
  });

  it("the memory item is the embedder that is really whole on disk when the tier's own is not", () => {
    const eight = fullDisk();
    const record = run(eight, { ramGb: 8 }).record!;
    // an 8 GB PC names recall-lite, but only the Q8_0 recall file is on this disk
    expect(record.roles.memory.items.map((i) => [i.fridayId, i.state])).toEqual([
      ["friday-recall", "ready"],
    ]);
    const lite = fullDisk();
    placeCore(lite, "recall-lite");
    expect(run(lite, { ramGb: 8 }).record!.roles.memory.items.map((i) => i.fridayId)).toEqual([
      "friday-recall-lite",
    ]);
    // nothing on disk: the tier's own embedder is the missing one
    expect(run(memfs(), { ramGb: 8 }).record!.roles.memory.items[0]).toMatchObject({
      fridayId: "friday-recall-lite",
      state: "missing",
    });
  });

  it("a GPU PC is tiered by its total VRAM and the pick never reads free memory", () => {
    const fs = fullDisk();
    const gpu = run(fs, { ramGb: 15.8, vramGb: 6 }).record!;
    expect(gpu.tier).toBe("gpu-6");
    expect(gpu.vramGb).toBe(6);
    expect(gpu.roles.brain.items).toHaveLength(2);
    expect(run(fs, { ramGb: 15.8, vramGb: 0.5 }).record!.tier).toBe("cpu-16");
  });

  it("chooses the voice by the existing selector: the ear of the speech budget, and the 8 GB voice differs", () => {
    const fs = fullDisk();
    const sixteen = run(fs, { ramGb: 16 }).record!.roles.voice.items.map((i) => i.fridayId);
    expect(sixteen).toEqual(expect.arrayContaining(["friday-ear-quick", "friday-ear-english"]));
    const eight = run(fullDisk(), { ramGb: 8 }).record!.roles.voice.items.map((i) => i.fridayId);
    expect(eight).not.toContain("friday-ear-english");
    expect(eight).toEqual(
      expect.arrayContaining(["friday-listen-gate", "friday-turn", "friday-voice"]),
    );
  });
});

describe("verification without rehashing", () => {
  it("never hashes by default and says size verified", () => {
    const fs = fullDisk();
    let hashed = 0;
    const result = run(fs, {}, { hashFile: () => ((hashed += 1), "x") });
    expect(hashed).toBe(0);
    expect(result.rows[0]!.line).toContain("size verified");
  });

  it("hashes each file once with FRIDAY_ASSEMBLE_HASH=1 and not again while size and mtime are unchanged", () => {
    const fs = memfs();
    placeCore(fs, "e2b");
    placeCore(fs, "recall");
    for (const id of ["silero-vad", "smart-turn"]) placeVoice(fs, id);
    const sha = (p: string) => {
      const name = path.basename(p);
      const file = coreManifest.variants
        .flatMap((v: { files: { disk: string; sha256: string }[] }) => v.files)
        .find((f: { disk: string }) => f.disk === name);
      if (file) return file.sha256;
      return voice.pinnedJobs().find((j: { file: string }) => j.file === name).sha256;
    };
    const hashes: string[] = [];
    const deps = { hashFile: (p: string) => (hashes.push(p.replace(/\\/g, "/")), sha(p)) };
    const env = { FRIDAY_ASSEMBLE_HASH: "1" };
    const first = run(fs, { ramGb: 12, env }, deps);
    const count = hashes.length;
    // the two single-file voice helpers carry no stored digest (the resolver settles it at download time): only the digested files are hashed
    expect(count).toBeGreaterThanOrEqual(3);
    expect(first.rows[0]!.line).toContain("sha256 verified");
    run(fs, { ramGb: 12, env }, deps);
    expect(hashes.length).toBe(count);
    // one file changed on disk (same size, newer mtime): only that file is hashed again
    const target = `${FRIDAY}/models/friday-core/friday-core-e2b.gguf`;
    fs.files.get(target)!.mtimeMs = 99;
    run(fs, { ramGb: 12, env }, deps);
    expect(hashes.slice(count)).toEqual([target]);
  });

  it("a hash that differs from the pin is not recorded and is a notice, never a throw", () => {
    const fs = fullDisk();
    const result = run(
      fs,
      { env: { FRIDAY_ASSEMBLE_HASH: "1" } },
      { hashFile: () => "0".repeat(64) },
    );
    expect(result.record!.roles.brain.state).not.toBe("ready");
    expect(result.rows[0]!.notice!.reason).toMatch(/sha256/);
    expect(result.rows[0]!.ok).toBe(false);
  });

  it("trusts the verification marker a download wrote, but only for a file not changed since", () => {
    const fs = fullDisk();
    const marker = (dir: string) => {
      if (!dir.replace(/\\/g, "/").endsWith("/models/hindi-ear")) return null;
      const pin = pins.pinForRepo(voice.HINDI_EAR_REPO);
      return {
        revision: pin.revision,
        verifiedAt: new Date(10_000).toISOString(),
        files: pin.files,
      };
    };
    const hindi = (r: Result) =>
      r.record!.roles.voice.items.find((i) => i.fridayId === "friday-ear-hindi")!;
    const fresh = run(fs, {}, { readMarker: marker });
    expect(hindi(fresh).files.every((f) => f.verified === "sha256@download")).toBe(true);
    // a file written after the marker: back to the size check
    const changed = fullDisk();
    placeVoice(changed, "hindi-ear", 5_000_000);
    const stale = run(changed, {}, { readMarker: marker });
    expect(hindi(stale).files.every((f) => f.verified === "size")).toBe(true);
  });

  it("carries sha256@download of an earlier record only while size and mtime are unchanged", () => {
    const fs = fullDisk();
    run(fs);
    const prior = JSON.parse(fs.files.get(RECORD)!.text!) as WeightsRecord;
    const target = prior.roles.brain.items[0]!.files[0]!;
    target.verified = "sha256@download";
    fs.files.get(RECORD)!.text = JSON.stringify(prior);
    const same = run(fs);
    expect(same.record!.roles.brain.items[0]!.files[0]!.verified).toBe("sha256@download");
    fs.files.get(`${FRIDAY}/models/friday-core/${target.path}`)!.mtimeMs = 7;
    const touched = run(fs);
    expect(touched.record!.roles.brain.items[0]!.files[0]!.verified).toBe("size");
  });
});

describe("a failure is a notice, never a throw", () => {
  it("a file with the wrong size is not recorded and the role is partial", () => {
    const fs = fullDisk();
    put(fs, `${FRIDAY}/models/friday-core/friday-core-q9b.gguf`, 123);
    const result = run(fs);
    const pro = result.record!.roles.brain.items[1]!;
    expect(pro.files).toEqual([]);
    expect(pro.state).toBe("missing");
    expect(result.record!.roles.brain.state).toBe("partial");
    expect(result.rows[0]!.line).toMatch(/^\[FRIDAY\] note {5}FRIDAY Brain/);
  });

  it("nothing downloaded yet: the optional brain and memory are an intentional notice, the voice is a real one", () => {
    const result = run(memfs());
    expect(result.record!.roles.brain.state).toBe("missing");
    expect(result.record!.roles.memory.state).toBe("missing");
    expect(result.record!.roles.voice.state).toBe("missing");
    const byRole: { [role: string]: Notice | null } = Object.fromEntries(
      result.rows.map((r) => [r.role, r.notice]),
    );
    expect(byRole["brain"]).toMatchObject({ id: "weights-brain", intentional: true });
    expect(byRole["memory"]).toMatchObject({ id: "weights-memory", intentional: true });
    expect(byRole["voice"]).toMatchObject({ id: "weights-voice", intentional: false });
    expect(result.notices).toHaveLength(3);
    expect(result.blocked).toBe(false);
  });

  it("FRIDAY_SETUP_STRICT=1 blocks only on a notice that is not intentional", () => {
    expect(run(memfs(), { env: { FRIDAY_SETUP_STRICT: "1" } }).blocked).toBe(true);
    const fs = fullDisk();
    expect(run(fs, { env: { FRIDAY_SETUP_STRICT: "1" } }).blocked).toBe(false);
  });

  it("a selector that throws, a read-only folder and an unknown root give rows with notices", () => {
    const fs = fullDisk();
    const broken = run(
      fs,
      {},
      {
        voice: {
          budgetFor: () => {
            throw new Error("boom");
          },
        },
      },
    );
    expect(broken.rows.find((r) => r.role === "voice")!.notice!.reason).toContain("boom");
    expect(broken.rows.find((r) => r.role === "brain")!.ok).toBe(true);
    const locked = fullDisk();
    locked.failWrite = true;
    const result = run(locked);
    expect(result.record).not.toBeNull();
    expect(result.notices.some((n) => /friday-weights\.json/.test(n.reason))).toBe(true);
    expect(locked.files.has(RECORD)).toBe(false);
    expect(locked.files.has(`${RECORD}.part`)).toBe(false);
    expect(() =>
      assemble.assembleWeights({ root: "", ramGb: 16, env: {}, deps: { fs: memfs() } }),
    ).not.toThrow();
  });

  it("FRIDAY_ASSEMBLE_WEIGHTS=0 skips: no read, no write, one calm row", () => {
    const fs = fullDisk();
    const result = run(fs, { env: { FRIDAY_ASSEMBLE_WEIGHTS: "0" } });
    expect(result.record).toBeNull();
    expect(fs.log.writes).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.line).toContain("FRIDAY_ASSEMBLE_WEIGHTS=0");
    expect(result.notices).toEqual([]);
  });

  it("an optional voice model that is not published or not downloaded is listed as optional, not a notice", () => {
    const fs = fullDisk();
    placeVoice(fs, "faster-whisper-large-v3-turbo"); // the final decoder of a 16 GB PC is planned too
    const result = run(fs, { ramGb: 16 }, {});
    const pro = result.record!.roles.voice.items.find(
      (i) => i.fridayId === "friday-ear-hinglish-pro",
    );
    // the setup voice plan never plans this ear: absent, it is left out by the plan (with a reason), never missing
    expect(pro).toMatchObject({ state: "skipped-by-plan", optional: true, files: [] });
    expect((pro as unknown as { reason: string }).reason).toMatch(
      /not part of this PC's voice plan/,
    );
    // so the role is whole (its planned set is ready) and the row raises no notice
    expect(result.record!.roles.voice.state).toBe("ready");
    expect(result.rows.find((r) => r.role === "voice")).toMatchObject({ ok: true, notice: null });
  });
});

describe("one source of truth: the record is a view of the pins", () => {
  it("every file the record names carries the sha256 and size of friday-core.json or voice-pins", () => {
    const fs = fullDisk();
    const { roles } = run(fs).record!;
    const corePins = new Map<string, { sha256: string; bytes: number }>(
      coreManifest.variants.flatMap(
        (v: { files: { disk: string; sha256: string; bytes: number }[] }) =>
          v.files.map((f) => [f.disk, f] as const),
      ),
    );
    for (const item of [...roles.brain.items, ...roles.memory.items])
      for (const f of item.files)
        expect(corePins.get(f.path)).toMatchObject({ sha256: f.sha256, bytes: f.bytes });
    for (const item of roles.voice.items) {
      const row = voice
        .modelRegistry()
        .find((r: { fridayId: string }) => r.fridayId === item.fridayId);
      for (const f of item.files) {
        const pin = row.file
          ? voice.pinnedJobs().find((j: { id: string }) => j.id === row.catalogId)
          : (pins.pinForRepo(row.repo) || voice.derivedEarPin(row.catalogId)).files[f.path];
        // a single-file helper has no stored digest (its job carries none): the record keeps the size only
        expect(pin.sha256 ?? null).toBe(f.sha256 ?? null);
        expect(pin.bytes).toBe(f.bytes);
      }
    }
  });

  it("every Core variant of friday-core.json is in exactly one weight pack of friday-models.json", () => {
    const packed = (modelsManifest.packs as { id: string; core?: string[] }[]).flatMap(
      (p) => p.core ?? [],
    );
    const ids = coreManifest.variants.map((v: { id: string }) => v.id);
    expect([...packed].sort()).toEqual([...ids].sort());
    const packOf = (id: string) =>
      modelsManifest.packs.find((p: { core?: string[] }) => p.core?.includes(id)).id;
    expect(packOf("q9b")).toBe("brain-weights");
    expect(packOf("recall-lite")).toBe("recall-weights");
    expect(core.read().variants.length).toBe(ids.length);
  });

  it("the release file names of the record are the ones the builder gives: <fridayId>--<upstream file>", () => {
    for (const v of coreManifest.variants as {
      fridayId: string;
      files: { upstream: { file: string } }[];
    }[])
      for (const f of v.files)
        expect(`${v.fridayId}--${f.upstream.file}`).toMatch(/^friday-[a-z-]+--[A-Za-z0-9._-]+$/);
  });
});

describe("items the setup plan left out are skipped-by-plan, never missing", () => {
  const PRO = "friday-core-pro";
  const WHY = "the same 9B is in Ollama as qwen3.5:9b; the Models page fetches the GGUF on demand";
  const withoutPro = () => {
    const fs = fullDisk();
    fs.files.delete(`${FRIDAY}/models/friday-core/friday-core-q9b.gguf`);
    return fs;
  };
  const voiceIds = () => run(memfs()).record!.roles.voice.items.map((item) => item.fridayId);

  it("records the item with state and reason, keeps the role ready, and raises no notice", () => {
    const result = run(withoutPro(), {}, { skipped: [{ id: PRO, reason: WHY }] });
    const pro = result.record!.roles.brain.items.find((i) => i.fridayId === PRO)!;
    expect(pro).toMatchObject({ state: "skipped-by-plan", reason: WHY, files: [] });
    expect(result.record!.roles.brain.state).toBe("ready");
    const brain = result.rows[0]!;
    expect(brain.ok).toBe(true);
    expect(brain.notice).toBeNull();
    expect(brain.line).toContain(`best ${PRO} skipped by the plan`);
    expect(brain.line).not.toContain("not downloaded");
  });

  it("without a plan skip the same absent item stays missing (nothing is hidden)", () => {
    const result = run(withoutPro());
    const pro = result.record!.roles.brain.items.find((i) => i.fridayId === PRO)!;
    expect(pro.state).toBe("missing");
    expect(pro).not.toHaveProperty("reason");
    expect(result.rows[0]!.line).toContain(`best ${PRO} not downloaded`);
  });

  it("reads the Skipped rows of runtime/setup-plan.json when no list is injected", () => {
    const fs = withoutPro();
    const table = [
      { item: "Offered", choice: "something-else", why: "not installed" },
      { item: "Skipped", choice: PRO, why: WHY },
    ];
    const text = JSON.stringify({ schema: 1, table });
    fs.files.set(`${FRIDAY}/runtime/setup-plan.json`, {
      size: text.length,
      mtimeMs: 1,
      text,
    });
    const pro = run(fs).record!.roles.brain.items.find((i) => i.fridayId === PRO)!;
    expect(pro).toMatchObject({ state: "skipped-by-plan", reason: WHY });
    const other = run(fs).record!.roles.brain.items.find((i) => i.fridayId !== PRO)!;
    expect(other.state).toBe("ready");
  });

  it("a skipped item that is whole on disk is simply ready", () => {
    const result = run(fullDisk(), {}, { skipped: [{ id: PRO, reason: WHY }] });
    const pro = result.record!.roles.brain.items.find((i) => i.fridayId === PRO)!;
    expect(pro.state).toBe("ready");
    expect(pro).not.toHaveProperty("reason");
  });

  it("voice: skipped items leave the 'N of M' count, and a fully skipped voice is no notice", () => {
    const ids = voiceIds();
    expect(ids.length).toBeGreaterThan(3);
    const reason = "this PC does not carry it";
    const fs = memfs();
    placeVoice(fs, "silero-vad");
    const [first] = run(fs).record!.roles.voice.items.filter((i) => i.state === "ready");
    expect(first).toBeDefined();
    const keep = ids.filter((id) => id !== first!.fridayId).slice(0, 1);
    const skipped = ids
      .filter((id) => id !== first!.fridayId && !keep.includes(id))
      .map((id) => ({ id, reason }));
    const part = run(fs, {}, { skipped });
    const voiceRow = part.rows.find((r) => r.role === "voice")!;
    // M counts the planned set only: the ready one and the one kept in the plan
    expect(
      part.record!.roles.voice.items.filter((i) => i.state === "skipped-by-plan"),
    ).toHaveLength(skipped.length);
    expect(voiceRow.notice?.reason ?? "").toContain(keep[0]!);
    expect(part.record!.roles.voice.state).toBe("partial");

    const all = run(memfs(), {}, { skipped: ids.map((id) => ({ id, reason })) });
    const voiceAll = all.rows.find((r) => r.role === "voice")!;
    expect(all.record!.roles.voice.state).toBe("skipped-by-plan");
    expect(voiceAll.ok).toBe(true);
    expect(voiceAll.notice).toBeNull();
    expect(voiceAll.line).toContain(`${ids.length} skipped by the plan`);
    expect(all.notices.some((n) => n.id === "weights-voice")).toBe(false);
    expect(
      run(
        memfs(),
        { env: { FRIDAY_SETUP_STRICT: "1" } },
        {
          skipped: ids.map((id) => ({ id, reason })),
        },
      ).notices.some((n) => !n.intentional && n.id === "weights-voice"),
    ).toBe(false);
  });

  it("the count reads 'N of M' with M the planned set: a skipped optional model leaves M", () => {
    // Hinglish is planned for this PC but optional: a fake disk without it holds one missing optional model
    const fs = memfs();
    for (const id of ["e4b", "q9b", "recall"]) placeCore(fs, id);
    for (const id of [...SIXTEEN_VOICE, "faster-whisper-large-v3-turbo"])
      if (id !== "hinglish-ear") placeVoice(fs, id);
    const before = run(fs).record!.roles.voice;
    const absent = before.items.filter((i) => i.state === "missing" && i.optional);
    expect(absent.map((i) => i.fridayId)).toEqual(["friday-ear-hinglish"]);
    // M is the planned set: the ears the plan never plans are outside it already
    const total = before.items.filter((i) => i.state !== "skipped-by-plan").length;
    const ready = before.items.filter((i) => i.state === "ready").length;
    const line = (over: { id: string; reason: string }[]) =>
      run(fs, {}, { skipped: over }).rows.find((r) => r.role === "voice")!.line;
    expect(line([])).toContain(`${ready} of ${total} models`);
    const all = absent.map((i) => ({ id: i.fridayId, reason: "left out by the plan" }));
    const after = line(all);
    expect(after).toContain(
      `${ready} of ${total - absent.length} models`.replace(/^(\d+) of \1 /, "$1 "),
    );
    expect(after).toContain(`${before.items.length - total + absent.length} skipped by the plan`);
    expect(after).not.toContain(`of ${total} models`);
  });
});

describe("the module itself", () => {
  const source = readFileSync(path.join(root, "scripts/assemble-weights.cjs"), "utf8");

  it("exports assembleWeights and starts no network, process or download", () => {
    expect(typeof assemble.assembleWeights).toBe("function");
    expect(source).not.toMatch(/https?\.(get|request)|fetch\(|child_process|spawn|execFile/);
  });

  it("reads the clock only through deps.now and chooses only through the existing selectors", () => {
    expect(source).not.toMatch(/Date\.now\(|new Date\(\)/);
    expect(source).toMatch(/pickPair/);
    expect(source).toMatch(/pickRecall/);
    expect(source).toMatch(/budgetFor/);
    expect(source).toMatch(/summaryLine|live-console/);
  });

  it("a real call on a temp-less fake disk still returns the documented shape", () => {
    const result = assemble.assembleWeights({
      root: FRIDAY,
      ramGb: 15.8,
      vramGb: 0,
      env: { NO_COLOR: "1" },
      deps: { fs: memfs() },
    });
    expect(Object.keys(result).sort()).toEqual(["blocked", "notices", "record", "rows"]);
  });
});

describe("candidates on disk are recorded under their role key and never active", () => {
  const candidateRow = coreManifest.candidates.rows.find(
    (r: { id: string }) => r.id === "qwen3-embedding-0.6b",
  );
  const pinCandidate = pins.CANDIDATES["qwen3-asr-0.6b"];
  const placeCandidates = (fs: Fs) => {
    for (const f of candidateRow.files) put(fs, `${FRIDAY}/${candidateRow.dir}/${f.name}`, f.bytes);
    for (const [name, f] of Object.entries(pinCandidate.files as Record<string, { bytes: number }>))
      put(fs, `${FRIDAY}/${pinCandidate.dir}/${name}`, f.bytes);
    for (const f of coreManifest.variants.find((v: { id: string }) => v.id === "q4b").files)
      put(fs, `${FRIDAY}/models/friday-core/${f.disk}`, f.bytes);
  };

  it("lists a fetched candidate with state candidate under brain, memory or voice", () => {
    const fs = fullDisk();
    placeCandidates(fs);
    const record = run(fs).record as unknown as {
      roles: Record<string, { candidates?: { fridayId: string; state: string; kind: string }[] }>;
    };
    const ids = (role: string) =>
      (record.roles[role]?.candidates || []).map((c) => `${c.fridayId}:${c.kind}:${c.state}`);
    expect(ids("brain")).toEqual(["friday-core-q:brain:candidate"]);
    expect(ids("memory")).toEqual(["qwen3-embedding-0.6b:memory:candidate"]);
    expect(ids("voice")).toEqual(["qwen3-asr-0.6b:stt:candidate"]);
  });

  it("never changes the active items or the role states, and writes nothing without a fetched candidate", () => {
    const plain = run(fullDisk()).record as unknown as {
      roles: Record<string, { state: string; items: unknown[]; candidates?: unknown }>;
    };
    const fs = fullDisk();
    placeCandidates(fs);
    const withC = run(fs).record as unknown as typeof plain;
    for (const role of ["brain", "memory", "voice"]) {
      expect(plain.roles[role]?.candidates).toBeUndefined();
      expect(withC.roles[role]?.items).toEqual(plain.roles[role]?.items);
      expect(withC.roles[role]?.state).toBe(plain.roles[role]?.state);
    }
  });
});

describe("the owner PC log: the plan's own names reach the assembled items (15.8 GB, 6 GB card)", () => {
  // The voice jobs setup fetched on that PC, by catalog id (wake-embed, denoise and the live ear have no assembled item)
  const FETCHED = [
    "smart-turn",
    "silero-vad",
    "wake-embed",
    "hindi-punct",
    "denoise-gtcrn",
    "denoise-dpdfnet",
    "faster-whisper-small",
    "faster-whisper-tiny",
    "supertonic-3",
    "hindi-ear",
    "stream-ear-nemotron",
    "hinglish-ear",
    "hindi-fallback-ear",
    "hindi-light-tts",
    "faster-whisper-large-v3-turbo",
  ];
  const ownerDisk = (without: string[] = []) => {
    const fs = memfs();
    for (const id of ["e4b", "q9b", "recall"]) placeCore(fs, id);
    for (const id of FETCHED.filter((f) => !without.includes(f))) placeVoice(fs, id);
    return fs;
  };
  const owner = (fs: Fs, skipped: { id: string; reason: string }[] = []) =>
    run(fs, { ramGb: 15.8, vramGb: 6 }, { skipped });
  const PLAN_SKIPS = ["stt-base", "stt-medium", "stt-large-v3", "medium", "large-v3", "base"].map(
    (id) => ({ id, reason: "this PC's voice plan leaves it out" }),
  );

  it("the planned set is 8 of 8 ready: the ears the plan never plans are left out, with 0 voice notices", () => {
    const result = owner(ownerDisk(), PLAN_SKIPS);
    const items = result.record!.roles.voice.items;
    expect(items).toHaveLength(11);
    expect(items.filter((i) => i.state === "ready")).toHaveLength(8);
    expect(items.filter((i) => i.state === "missing" || i.state === "partial")).toEqual([]);
    expect(items.filter((i) => i.state === "skipped-by-plan").map((i) => i.fridayId)).toEqual([
      "friday-ear-quick",
      "friday-ear-english",
      "friday-ear-hinglish-pro",
    ]);
    expect(result.record!.roles.voice.state).toBe("ready");
    const row = result.rows.find((r) => r.role === "voice")!;
    expect(row).toMatchObject({ ok: true, notice: null });
    expect(row.line).toContain("8 models");
    expect(row.line).not.toMatch(/of 11|of 8/);
    expect(result.notices.filter((n) => n.id === "weights-voice")).toEqual([]);
  });

  // the plan names a speech size four ways; each reaches the same assembled item
  it.each([
    ["the FRIDAY id", "friday-ear-large-v3-turbo"],
    ["the catalog id", "faster-whisper-large-v3-turbo"],
    ["the size name of plan.blocked", "large-v3-turbo"],
    ["the job id", "stt-large-v3-turbo"],
  ])("a plan skip by %s marks the speech size skipped-by-plan, and only it", (_name, id) => {
    const fs = ownerDisk(["faster-whisper-large-v3-turbo"]);
    const items = owner(fs, [{ id, reason: "no room for it here" }]).record!.roles.voice.items;
    expect(items.find((i) => i.fridayId === "friday-ear-large-v3-turbo")).toMatchObject({
      state: "skipped-by-plan",
      reason: "no room for it here",
    });
    expect(items.filter((i) => i.state === "missing")).toEqual([]);
    // without the skip the same absent size is missing: the plan's word is what changes it
    expect(
      owner(fs).record!.roles.voice.items.find((i) => i.fridayId === "friday-ear-large-v3-turbo")!
        .state,
    ).toBe("missing");
  });

  it("a size that is on disk stays ready even when the plan names it", () => {
    const items = owner(ownerDisk(), [{ id: "stt-large-v3-turbo", reason: "x" }]).record!.roles
      .voice.items;
    expect(items.find((i) => i.fridayId === "friday-ear-large-v3-turbo")!.state).toBe("ready");
  });
});
