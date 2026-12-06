/**
 * The opt-in candidate weights (decision D7), the one download total of the plan (D6) and the run tally of every phase
 * (D3), all in scripts/prefetch-models.cjs. A fake downloader, a temp folder and injected catalogs only: nothing here
 * touches the network, a GPU or a real PC.
 */
import { afterEach, describe, expect, it, vi, afterAll } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(repo, "scripts/prefetch-models.cjs"));
const stamp = require_(path.join(repo, "scripts/verified-stamp.cjs"));
const pins = require_(path.join(repo, "electron/voice-pins.cjs"));
const friday = require_(path.join(repo, "electron/friday-core.cjs"));
const setupPlan = require_(path.join(repo, "electron/setup-plan.cjs"));

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-candidates-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const REV = "a".repeat(40);
const fileOf = (text: string) => ({ bytes: Buffer.byteLength(text), sha256: sha(text) });

const ON = { FRIDAY_SETUP_CANDIDATES: "1" };

/** Contents by file name: a stand-in for the downloader, which writes what the url names. */
const CONTENT: Record<string, string> = {
  "model.safetensors": "weights-one",
  "config.json": '{"a":1}',
  "voices/inaya.safetensors": "voice-bytes",
  "tokenizer.json": "tokens",
  "q4b.gguf": "gguf-brain",
};

function fakeNet(opts: { wrong?: string; fail?: string } = {}) {
  const calls: { url: string; dest: string }[] = [];
  return {
    calls,
    downloadUrl: async (url: string, dest: string) => {
      calls.push({ url, dest });
      const name = decodeURIComponent(url.split(`/resolve/${REV}/`)[1] || "");
      if (opts.fail && name === opts.fail) throw new Error("connection reset");
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, name === opts.wrong ? "tampered!!!" : (CONTENT[name] ?? "other"));
      return 1;
    },
    headInfo: async () => ({ ok: false, error: "none" }),
  };
}

const pinRow = (kind: string, files: string[], extra: Record<string, unknown> = {}) => ({
  candidate: true,
  kind,
  runner: "torch",
  repo: "Org/Model",
  revision: REV,
  license: "Apache-2.0",
  dir: `models/candidates/${kind}/m-${kind}`,
  files: Object.fromEntries(files.map((name) => [name, fileOf(CONTENT[name] ?? "other")])),
  ...extra,
});

const manifestOf = (rows: unknown[] = [], variants: unknown[] = []) => ({
  schemaVersion: 1,
  diskDir: "models/friday-core",
  mirrors: [{ id: "upstream", kind: "upstream" }],
  variants,
  candidates: { rows },
});

const coreVariant = {
  id: "q4b",
  fridayId: "friday-core-q",
  fridayName: "FRIDAY Core Q",
  role: "challenger",
  candidate: true,
  kind: "brain",
  runner: "llama.cpp",
  licence: { id: "Apache-2.0", source: "https://huggingface.co/Org/Brain" },
  files: [
    {
      kind: "model",
      disk: "friday-core-q4b.gguf",
      upstream: { repo: "Org/Brain", revision: REV, file: "q4b.gguf" },
      ...fileOf(CONTENT["q4b.gguf"]!),
    },
  ],
};

const run = (root: string, over: Record<string, unknown> = {}) => {
  const lines: string[] = [];
  const net = (over["net"] as ReturnType<typeof fakeNet>) || fakeNet();
  return prefetch
    .prefetchCandidates(root, {
      env: ON,
      log: (line: string) => lines.push(line),
      now: Date.UTC(2026, 10, 29, 12, 0, 0),
      net,
      pack: null,
      manifest: manifestOf(),
      pins: {},
      ...over,
    })
    .then((rows: Record<string, unknown>[]) => ({ rows, lines, net }));
};

describe("the candidates phase is not part of the canonical phase list", () => {
  it("PHASES stays the six shared model phases; `candidates` is a named extra that --phase accepts", () => {
    expect(prefetch.PHASES).toEqual([
      "engines",
      "ollama-models",
      "local-models",
      "voice-runtimes",
      "voice-packs",
      "voice-models",
    ]);
    expect(prefetch.OPTIONAL_PHASES).toEqual(["candidates"]);
    const parsed = prefetch.parsePhases(["--phase", "candidates,voice-models"]);
    expect([...parsed.phases].sort()).toEqual(["candidates", "voice-models"]);
    expect(parsed.unknown).toEqual([]);
    expect(prefetch.parsePhases(["--phase", "candidate"]).unknown).toEqual(["candidate"]);
  });
});

describe("candidates off (the default)", () => {
  it("is ONE skipped row with the size and the switch, fetches nothing and is never a notice", async () => {
    const root = temp();
    const net = fakeNet();
    const out = await run(root, {
      env: {},
      net,
      pins: { "m-stt": pinRow("stt", ["model.safetensors", "config.json"]) },
    });
    expect(out.rows).toHaveLength(1);
    const row = out.rows[0] as Record<string, unknown>;
    const bytes =
      Buffer.byteLength(CONTENT["model.safetensors"]!) + Buffer.byteLength(CONTENT["config.json"]!);
    expect(bytes).toBeGreaterThan(0);
    expect(row).toMatchObject({ ok: true, skipped: true, downloaded: false });
    expect(String(row["item"])).toMatch(/^Candidates \(about \d+ B; FRIDAY_SETUP_CANDIDATES=1\)$/);
    expect(net.calls).toEqual([]);
    expect(existsSync(path.join(root, "models"))).toBe(false);
    // a skipped optional row records no notice
    const logs: string[] = [];
    prefetch.recordRowNotices(out.rows, { root, log: (l: string) => logs.push(l) });
    expect(logs).toEqual([]);
    expect(existsSync(path.join(root, "runtime", "setup-notices.json"))).toBe(false);
  });

  it("names the size of the real catalog in GB (every row of both catalogs counts)", async () => {
    const root = temp();
    const out = await prefetch.prefetchCandidates(root, { env: {}, log: () => {}, net: fakeNet() });
    const catalog = prefetch.candidateCatalog(root);
    const total = catalog.reduce(
      (n: number, row: { files: { bytes: number }[] }) =>
        n + row.files.reduce((m, f) => m + f.bytes, 0),
      0,
    );
    expect(total).toBeGreaterThan(5 * 1024 ** 3);
    expect(out[0].item).toBe(
      `Candidates (about ${(total / 1e9).toFixed(1)} GB; FRIDAY_SETUP_CANDIDATES=1)`,
    );
    // the plan's own optional group is the same set of rows
    expect(
      catalog.filter((row: { via: string }) => row.via === "core").map((r: { id: string }) => r.id),
    ).toEqual(["q4b", "recall-lite"]);
  });
});

describe("candidates on (FRIDAY_SETUP_CANDIDATES=1)", () => {
  it("fetches every row into models/candidates/<kind>/<id>, checks each SHA-256 and writes a manifest", async () => {
    const root = temp();
    const out = await run(root, {
      pins: { "m-tts": pinRow("tts", ["model.safetensors", "voices/inaya.safetensors"]) },
      manifest: manifestOf([
        {
          id: "m-memory",
          candidate: true,
          kind: "memory",
          runner: "torch",
          repo: "Org/Embed",
          revision: REV,
          licence: { id: "Apache-2.0", source: "https://huggingface.co/Org/Embed" },
          dir: "models/candidates/memory/m-memory",
          files: [{ name: "tokenizer.json", ...fileOf(CONTENT["tokenizer.json"]!) }],
        },
      ]),
    });
    expect(
      out.rows.map((r: Record<string, unknown>) => [r["id"], r["ok"], r["downloaded"]]),
    ).toEqual([
      ["candidate-m-tts", true, true],
      ["candidate-m-memory", true, true],
    ]);
    const tts = path.join(root, "models", "candidates", "tts", "m-tts");
    expect(readFileSync(path.join(tts, "model.safetensors"), "utf8")).toBe("weights-one");
    expect(readFileSync(path.join(tts, "voices", "inaya.safetensors"), "utf8")).toBe("voice-bytes");
    const manifest = JSON.parse(readFileSync(path.join(tts, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({
      repo: "Org/Model",
      revision: REV,
      licence: "Apache-2.0",
      source: "https://huggingface.co/Org/Model",
      fetchedAt: "2026-11-29T12:00:00.000Z",
    });
    expect(manifest.files).toEqual([
      { name: "model.safetensors", ...fileOf("weights-one") },
      { name: "voices/inaya.safetensors", ...fileOf("voice-bytes") },
    ]);
    expect(
      existsSync(path.join(root, "models", "candidates", "memory", "m-memory", "manifest.json")),
    ).toBe(true);
    // the url is the pinned revision, a nested name keeps its slash
    expect(out["net"].calls.map((c: { url: string }) => c.url)).toContain(
      `https://huggingface.co/Org/Model/resolve/${REV}/voices/inaya.safetensors`,
    );
    // a candidate is never made active: no setting, no record of an active model is written
    expect(existsSync(path.join(root, "runtime", "setup-plan.json"))).toBe(false);
    expect(out.lines.join("\n")).toContain("FRIDAY has no runner for them yet");
  });

  it("fetches a flagged core variant through the Core downloader and records it under candidates", async () => {
    const root = temp();
    const out = await run(root, { manifest: manifestOf([], [coreVariant]) });
    expect(out.rows).toMatchObject([{ id: "candidate-q4b", ok: true, downloaded: true }]);
    const disk = path.join(root, "models", "friday-core", "friday-core-q4b.gguf");
    expect(readFileSync(disk, "utf8")).toBe("gguf-brain");
    const manifest = JSON.parse(
      readFileSync(
        path.join(root, "models", "candidates", "brain", "q4b", "manifest.json"),
        "utf8",
      ),
    );
    expect(manifest.repo).toBe("Org/Brain");
    expect(manifest.files).toEqual([{ name: "friday-core-q4b.gguf", ...fileOf("gguf-brain") }]);
  });

  it("a wrong file is removed and is a notice, and the other rows still arrive", async () => {
    const root = temp();
    const net = fakeNet({ wrong: "model.safetensors" });
    const out = await run(root, {
      net,
      pins: {
        "m-bad": pinRow("stt", ["model.safetensors"]),
        "m-good": pinRow("tts", ["config.json"], { dir: "models/candidates/tts/m-good" }),
      },
    });
    const [bad, good] = out.rows as Record<string, unknown>[];
    expect(bad).toMatchObject({ id: "candidate-m-bad", ok: false, optional: true });
    expect(String(bad!["error"])).toMatch(/model\.safetensors/);
    expect(good).toMatchObject({ id: "candidate-m-good", ok: true });
    expect(
      existsSync(path.join(root, "models", "candidates", "stt", "m-bad", "model.safetensors")),
    ).toBe(false);
    expect(
      existsSync(path.join(root, "models", "candidates", "stt", "m-bad", "manifest.json")),
    ).toBe(false);
    // it is one notice with its own id, never a Install Manager id of a voice model
    const logs: string[] = [];
    const notices = prefetch.recordRowNotices(out.rows, { root, log: (l: string) => logs.push(l) });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      id: "model:candidate-m-bad",
      kind: "model",
      installManagerId: "",
    });
  });

  it("a connection that drops is a notice for that row, never a throw", async () => {
    const root = temp();
    const out = await run(root, {
      net: fakeNet({ fail: "model.safetensors" }),
      pins: { "m-stt": pinRow("stt", ["model.safetensors"]) },
    });
    expect(out.rows[0]).toMatchObject({ ok: false, optional: true });
    expect(String(out.rows[0]!.error)).toContain("connection reset");
    expect(out.lines.join("\n")).toMatch(/NOTE +candidate m-stt did not arrive/);
  });

  it("a second run downloads nothing and leaves the manifest (and its fetchedAt) alone", async () => {
    const root = temp();
    const options = { pins: { "m-stt": pinRow("stt", ["model.safetensors", "config.json"]) } };
    await run(root, options);
    const file = path.join(root, "models", "candidates", "stt", "m-stt", "manifest.json");
    const first = readFileSync(file, "utf8");
    const again = await run(root, { ...options, now: Date.UTC(2027, 0, 1) });
    expect(again.net.calls).toEqual([]);
    expect(again.rows[0]).toMatchObject({ ok: true, downloaded: false });
    expect(readFileSync(file, "utf8")).toBe(first);
  });

  it("a file of the right size but the wrong bytes is fetched again", async () => {
    const root = temp();
    const options = { pins: { "m-stt": pinRow("stt", ["config.json"]) } };
    const dir = path.join(root, "models", "candidates", "stt", "m-stt");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "config.json"), '{"a":2}'); // same length, other bytes
    const out = await run(root, options);
    expect(out.net.calls).toHaveLength(1);
    expect(readFileSync(path.join(dir, "config.json"), "utf8")).toBe(CONTENT["config.json"]);
  });

  it("never fetches a script, a pickle, an unpinned file, a path that leaves the folder or an unpinned revision", async () => {
    const root = temp();
    const good = fileOf("x");
    const net = fakeNet();
    const bad = (name: string, extra: Record<string, unknown> = {}) =>
      pinRow("stt", [], { files: { [name]: good }, ...extra });
    const out = await run(root, {
      net,
      pins: {
        a: bad("transcribe.py"),
        b: bad("model.pt"),
        c: bad("../escape.safetensors"),
        d: bad("ok.safetensors", { revision: "main" }),
        e: bad("ok.safetensors", { files: { "ok.safetensors": { bytes: 1, sha256: null } } }),
        f: bad("ok.safetensors", { dir: "../outside" }),
        g: bad("weights.ckpt"),
      },
    });
    expect(out.rows.every((row: Record<string, unknown>) => row["ok"] === false)).toBe(true);
    expect(out.rows).toHaveLength(7);
    expect(net.calls).toEqual([]);
    expect(existsSync(path.join(root, "..", "escape.safetensors"))).toBe(false);
  });

  const problemOf = (root: string, name: string, runner = "torch") =>
    prefetch.candidateProblem(root, {
      id: "m-x",
      kind: "stt",
      runner,
      via: "url",
      repo: "Org/Model",
      revision: REV,
      dir: "models/candidates/stt/m-x",
      files: [{ name, bytes: 10, sha256: "b".repeat(64) }],
    });

  it("refuses a pickle-capable tensor file (.bin .npy .npz .joblib .dill) unless it is the ct2 model.bin", () => {
    const root = temp();
    for (const name of [
      "pytorch_model.bin",
      "weights.npy",
      "arrays.npz",
      "clf.joblib",
      "state.dill",
      "int8/PYTORCH_MODEL.BIN",
    ])
      expect(problemOf(root, name), name).toMatch(/never fetched/);
    // the CTranslate2 weights file of a ct2 row is plain tensors: allowed, and only under that exact name
    expect(problemOf(root, "int8/model.bin", "ct2")).toBe("");
    expect(problemOf(root, "model.bin", "ct2")).toBe("");
    expect(problemOf(root, "other.bin", "ct2")).toMatch(/never fetched/);
    expect(problemOf(root, "model.bin", "torch")).toMatch(/never fetched/);
    expect(problemOf(root, "model.safetensors")).toBe("");
  });

  it("refuses a name Windows cannot keep: reserved device names and a trailing dot or space", () => {
    const root = temp();
    for (const name of [
      "CON",
      "nul.json",
      "Prn.txt",
      "sub/AUX.safetensors",
      "COM1",
      "com9.json",
      "lpt3.bin",
      "weights.safetensors.",
      "weights.safetensors ",
      "dir./model.safetensors",
      "dir /model.safetensors",
    ])
      expect(problemOf(root, name), name).toMatch(/unsafe file name/);
    // look-alikes that are fine: the device name is only the whole name before the first dot
    for (const name of ["console.json", "COM10.json", "auxiliary.safetensors", "a.con.json"])
      expect(problemOf(root, name), name).toBe("");
  });

  it("a present file is rehashed when it was written after the manifest was recorded", async () => {
    const root = temp();
    const options = { pins: { "m-stt": pinRow("stt", ["config.json"]) } };
    await run(root, options);
    const dir = path.join(root, "models", "candidates", "stt", "m-stt");
    const file = path.join(dir, "config.json");
    const recorded = Date.parse(
      JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")).fetchedAt,
    );
    const at = (ms: number) => utimesSync(file, ms / 1000, ms / 1000);
    // older than the manifest: the manifest vouches for it, nothing is hashed or fetched
    writeFileSync(file, '{"a":2}'); // same length, other bytes
    at(recorded - 60_000);
    expect((await run(root, options)).net.calls).toEqual([]);
    // newer than the manifest: it is hashed, found wrong and fetched again
    at(recorded + 60_000);
    const again = await run(root, options);
    expect(again.net.calls).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe(CONTENT["config.json"]);
  });

  it("the real catalogs pass the same rules (every file named, pinned and safe)", () => {
    const root = temp();
    const catalog = prefetch.candidateCatalog(root);
    expect(catalog.length).toBeGreaterThanOrEqual(10);
    for (const row of catalog) expect(prefetch.candidateProblem(root, row), row.id).toBe("");
    expect(new Set(catalog.map((row: { id: string }) => row.id)).size).toBe(catalog.length);
    expect(
      Object.keys(pins.CANDIDATES).every((id) => catalog.some((r: { id: string }) => r.id === id)),
    ).toBe(true);
  });
});

describe("through prefetch(): the phase, the tally and the plan total", () => {
  const base = (dir: string, over: Record<string, unknown> = {}) => {
    const lines: string[] = [];
    return {
      lines,
      call: () =>
        prefetch.prefetch(dir, {
          env: { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_MOONSHINE: "0", ...ON },
          platform: "linux",
          totalGb: 16,
          policyRoot: dir,
          log: (line: string) => lines.push(line),
          download: async () => ({ ok: true }),
          quietPlan: true,
          phases: new Set(["candidates"]),
          ...over,
        }),
    };
  };

  it("runs only when named, fetches through the injected downloader and writes the tally pass or fail", async () => {
    const dir = temp();
    const net = fakeNet();
    const opts = {
      net,
      pack: null,
      manifest: manifestOf(),
      pins: { "m-stt": pinRow("stt", ["model.safetensors"]) },
    };
    const rows = await base(dir, {
      candidates: opts,
      stamps: { now: Date.UTC(2026, 10, 29) },
    }).call();
    expect(rows.map((r: { id: string }) => r.id)).toEqual(["candidate-m-stt"]);
    expect(stamp.readTally({ root: dir }).candidates.counts).toMatchObject({
      installed: 1,
      kept: 0,
      skipped: 0,
      bytes: Buffer.byteLength("weights-one"),
    });
    // nothing named: the phase does not run and no row appears
    const none = await base(dir, { phases: new Set(), candidates: opts }).call();
    expect(none).toEqual([]);
  });

  it("when off, the one SKIPPED row is tallied with its label and is not a failure", async () => {
    const dir = temp();
    const rows = await base(dir, {
      env: { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_MOONSHINE: "0" },
      candidates: { net: fakeNet(), pack: null, manifest: manifestOf(), pins: {} },
      stamps: { now: Date.UTC(2026, 10, 29) },
    }).call();
    expect(rows).toHaveLength(1);
    const tally = stamp.readTally({ root: dir }).candidates;
    expect(tally.counts).toMatchObject({ installed: 0, kept: 0, skipped: 1 });
    expect(tally.skipped[0].item).toMatch(
      /^Candidates \(about .* (B|KB|MB|GB); FRIDAY_SETUP_CANDIDATES=1\)$/,
    );
  });

  it("`--phase candidates` alone needs no plan of this PC: no measurement, no table, the one SKIPPED row", async () => {
    const dir = temp();
    const lines: string[] = [];
    const rows = await prefetch.prefetch(dir, {
      env: { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_MOONSHINE: "0" },
      platform: "linux",
      policyRoot: dir,
      log: (line: string) => lines.push(line),
      phases: new Set(["candidates"]),
      candidates: { net: fakeNet(), pack: null, manifest: manifestOf(), pins: {} },
      stamps: { now: Date.UTC(2026, 10, 29) },
    });
    expect(rows).toHaveLength(1);
    expect(lines.join("\n")).not.toMatch(/This PC|model prefetch skipped/);
    expect(stamp.readTally({ root: dir }).candidates.skipped[0].item).toMatch(
      /^Candidates \(about .* (B|KB|MB|GB); FRIDAY_SETUP_CANDIDATES=1\)$/,
    );
  });

  it("a failed candidate is tallied too (no installed, no kept) and the step goes on", async () => {
    const dir = temp();
    await base(dir, {
      candidates: {
        net: fakeNet({ fail: "model.safetensors" }),
        pack: null,
        manifest: manifestOf(),
        pins: { "m-stt": pinRow("stt", ["model.safetensors"]) },
      },
      stamps: { now: Date.UTC(2026, 10, 29) },
    }).call();
    expect(stamp.readTally({ root: dir }).candidates.counts).toMatchObject({
      installed: 0,
      kept: 0,
      skipped: 0,
    });
  });

  it("a caller with its own downloader and no candidate options stays offline", async () => {
    const dir = temp();
    const rows = await base(dir).call();
    expect(rows).toEqual([]);
  });
});

describe("the run tally of every phase (settle)", () => {
  const stamps = (dir: string) =>
    prefetch.phaseStamps(dir, {
      env: { FRIDAY_VERIFIED_MINUTES: "360" },
      stamps: { now: Date.UTC(2026, 10, 29, 10, 0, 0) },
      presence: async () => ({ ok: true, count: 3 }),
    });

  it("settle writes installed, kept, skipped (with reasons) and bytes for a clean phase", () => {
    const dir = temp();
    stamps(dir).settle("voice-models", [
      { id: "a", ok: true, downloaded: true, bytes: 1000 },
      { id: "b", ok: true, downloaded: false },
      { id: "c", ok: true, downloaded: false, skipped: true, reason: "this PC is too small" },
    ]);
    expect(stamp.readTally({ root: dir })["voice-models"]).toMatchObject({
      counts: { installed: 1, kept: 1, skipped: 1, bytes: 1000 },
      skipped: [{ item: "c", reason: "this PC is too small" }],
    });
  });

  it("settle writes the tally when a row failed too, and the stamp stays unrecorded", () => {
    const dir = temp();
    const done = stamps(dir).settle("voice-packs", [
      { id: "a", ok: true, downloaded: true, bytes: 5 },
      { id: "b", ok: false, error: "no route" },
    ]);
    expect(done).toBe(false);
    expect(stamp.readTally({ root: dir })["voice-packs"].counts).toMatchObject({
      installed: 1,
      kept: 0,
      skipped: 0,
      bytes: 5,
    });
    expect(stamp.fresh("voice-packs", 360, { root: dir })).toBeFalsy();
  });

  it("a deferred pull is counted as skipped with its reason", () => {
    const dir = temp();
    stamps(dir).settle("ollama-models", [
      { id: "m", ok: true, deferred: true, reason: "metered line" },
    ]);
    expect(stamp.readTally({ root: dir })["ollama-models"]).toMatchObject({
      counts: { installed: 0, kept: 0, skipped: 1 },
      skipped: [{ item: "m", reason: "metered line" }],
    });
  });

  it("every phase of a real run settles through it (source pin)", () => {
    const source = readFileSync(path.join(repo, "scripts/prefetch-models.cjs"), "utf8");
    expect(source).toMatch(/settle\(name, newRows\) \{[\s\S]{0,400}tallyPhase\(root, name, list/);
    expect(source).toMatch(/stampers\.settle\(name, rows\.slice\(before\)\)/);
  });
});

describe("the one download total of the plan", () => {
  const plan = {
    downloadBytes: 10 * 1024 ** 3,
    download: {
      totalBytes: 10 * 1024 ** 3,
      byStage: [
        { stage: "chat", bytes: 4 * 1024 ** 3 },
        { stage: "core", bytes: 5 * 1024 ** 3 },
        { stage: "recall", bytes: 1 * 1024 ** 3 },
      ],
    },
  };

  it("`Download now` is the plan's total, not the older field", () => {
    const table = prefetch.planItems(
      { ...plan, downloadBytes: 1024 ** 3, pc: {}, llama: {}, chat: {}, packages: {}, skipped: [] },
      { root: temp() },
    );
    expect(table.find((row: { item: string }) => row.item === "Download now")?.choice).toBe(
      "10.7 GB",
    );
  });

  it("the Core disk gate counts the required items only: the total minus Core and recall", () => {
    expect(prefetch.planTotalBytes(plan)).toBe(10 * 1024 ** 3);
    expect(prefetch.requiredBytesOf(plan)).toBe(4 * 1024 ** 3);
    // an older plan with no stage list keeps its one number
    expect(prefetch.requiredBytesOf({ downloadBytes: 7 })).toBe(7);
    expect(prefetch.requiredBytesOf(null)).toBe(0);
  });

  it("sets FRIDAY_PLAN_BYTES for the steps that close the run", async () => {
    const dir = temp();
    const env: Record<string, string> = { FRIDAY_PREFETCH: "1", FRIDAY_PREFETCH_MOONSHINE: "0" };
    await prefetch.prefetch(dir, {
      env,
      platform: "linux",
      totalGb: 16,
      policyRoot: dir,
      log: () => {},
      quietPlan: true,
      phases: new Set(),
      download: async () => ({ ok: true }),
      thisPc: { plan, voicePlan: null, facts: {} },
    });
    expect(env["FRIDAY_PLAN_BYTES"]).toBe(String(10 * 1024 ** 3));
  });

  it("thisPcPlan asks for the EXE packs, the toolchain and the opted-in candidates in the one total, and for no FRIDAY Core", async () => {
    const dir = temp();
    const probe = {
      totalRamGb: 16,
      freeRamGb: 8,
      cpuThreads: 8,
      gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
    };
    const facts = { ramGb: 16, ramFreeGb: 8, diskFreeGb: 500, online: true, probeFailed: false };
    const plan = async (env: Record<string, string>, toolkitBytes = 0, extra = {}) =>
      (
        await prefetch.thisPcPlan(dir, {
          env,
          facts,
          probe,
          installedModels: [],
          toolkitBytes,
          fetchImpl: async () => ({ ok: false }),
          ...extra,
        })
      ).plan;
    const off = await plan({ FRIDAY_GPU_FINGERPRINT: "test-gpu" }, 123_456);
    const stages = (p: { download: { byStage: { stage: string; bytes: number }[] } }) =>
      Object.fromEntries(p.download.byStage.map((row) => [row.stage, row.bytes]));
    // setup downloads no FRIDAY Core, recall or bge-m3: no stage, no plan block, no Core or Core Pro row
    expect(stages(off)).not.toHaveProperty("core");
    expect(stages(off)).not.toHaveProperty("recall");
    expect(off.core).toBeUndefined();
    expect(off.skipped.some((s: { id: string }) => s.id === "friday-core-pro")).toBe(false);
    expect(
      prefetch.planItems(off, { root: dir }).some((row: { item: string }) => /Core/.test(row.item)),
    ).toBe(false);
    expect(stages(off)).toHaveProperty("exe-packs");
    expect(stages(off)["toolchain"]).toBe(123_456);
    // a planned Ollama update is a download of the run: it is in the same one total, so the table, the disk line and the
    // closing line cannot name different figures
    expect(stages(off)["ollama-update"] ?? 0).toBe(0);
    const withUpdate = await plan({ FRIDAY_GPU_FINGERPRINT: "test-gpu" }, 123_456, {
      ollamaUpdateBytes: 2_000_000_000,
    });
    expect(stages(withUpdate)["ollama-update"]).toBe(2_000_000_000);
    expect(withUpdate.download.totalBytes - off.download.totalBytes).toBe(2_000_000_000);
    expect(stages(off)).not.toHaveProperty("candidates");
    expect(off.download.totalBytes).toBe(off.downloadBytes);
    const on = await plan({ FRIDAY_GPU_FINGERPRINT: "test-gpu", ...ON }, 123_456);
    const candidateBytes = stages(on)["candidates"] ?? 0;
    expect(candidateBytes).toBeGreaterThan(5 * 1024 ** 3);
    // the opt-in adds exactly its own bytes, and nothing is counted twice
    expect(on.download.totalBytes - off.download.totalBytes).toBe(candidateBytes);
    // a `core` option or FRIDAY_PREFETCH_CORE no longer decides anything: setup counts no Core bytes either way
    const models = await plan({ FRIDAY_GPU_FINGERPRINT: "test-gpu" }, 123_456, { core: {} });
    expect(stages(models)).not.toHaveProperty("core");
    expect(models.download.totalBytes).toBe(off.download.totalBytes);
    const switched = await plan({ FRIDAY_GPU_FINGERPRINT: "test-gpu", FRIDAY_PREFETCH_CORE: "1" });
    expect(stages(switched)).not.toHaveProperty("core");
    expect(typeof setupPlan.buildSetupPlan).toBe("function");
    expect(typeof friday.read).toBe("function");
  });
});
