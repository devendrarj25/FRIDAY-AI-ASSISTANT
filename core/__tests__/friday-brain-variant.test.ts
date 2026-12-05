/**
 * FRIDAY Brain as a variant of FRIDAY Core (config/friday-core.json, role `own`): its tiers come from config/brain/brain.json
 * and the own pack row of config/friday-models.json, it is picked by INSTALLED RAM only, served first by the FRIDAY release
 * and otherwise assembled on this PC, and only the Install Manager job may fetch it. Injected stat, fs, models and fetch
 * answers; no network, no real PC, no weights.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const core = req(path.join(root, "electron/friday-core.cjs"));
const toolchain = req(path.join(root, "electron/toolchain.cjs"));
const releaseManifest = req(path.join(root, "scripts/release-manifest.cjs"));
const verifyPublished = req(path.join(root, "scripts/verify-published-release.cjs"));
const raw = JSON.parse(readFileSync(path.join(root, "config/friday-core.json"), "utf8"));
const brainJson = JSON.parse(readFileSync(path.join(root, "config/brain/brain.json"), "utf8"));
const models = JSON.parse(readFileSync(path.join(root, "config/friday-models.json"), "utf8"));

const HEX = (c: string) => c.repeat(64);
const pinnedModels = () => {
  const copy = JSON.parse(JSON.stringify(models));
  const rows = copy.ownPacks[0].derived[0].files;
  rows.forEach((f: { sha256: string; bytes: number }, i: number) => {
    f.sha256 = HEX("abcdef"[i % 6]!);
    f.bytes = i === 0 ? 1_280_000_000 : 1000 + i;
  });
  return copy;
};

const temps: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-brain-"));
  temps.push(dir);
  return dir;
};

describe("the variant rows", () => {
  const rows = raw.variants.filter((v: { brain?: unknown }) => v.brain);

  it("are three role-own tiers with no typed file list and an Apache-2.0 licence the manifest knows", () => {
    expect(rows.map((v: { id: string }) => v.id)).toEqual([
      "friday-brain",
      "friday-brain-4b",
      "friday-brain-lite",
    ]);
    for (const v of rows) {
      expect(v.role).toBe("own");
      expect(v).not.toHaveProperty("files");
      expect(Object.keys(raw.licences)).toContain(v.licence.id);
    }
  });

  it("read the base tier, its names and sizes from brain.json and the own pack, never from typed copies", () => {
    const base = rows[0];
    expect(base.brain).toEqual({
      tier: brainJson.base.tier,
      slot: "base",
      derived: "friday-brain",
    });
    expect(base).not.toHaveProperty("disk");
    expect(base).not.toHaveProperty("sizeHint");
    const files = core.read().variants.find((v: { id: string }) => v.id === "friday-brain").files;
    const derived = models.ownPacks[0].derived[0].files[0];
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      kind: "model",
      disk: derived.path,
      sizeHint: derived.sizeHint,
    });
  });

  it("are never a default or a lite brain, so the existing picks and the A/B order do not move", () => {
    for (const ram of [3, 6, 8, 16, 32])
      expect(core.pickVariant(ram, null).variant ?? "").not.toMatch(/brain/);
    expect(core.pickPair(16)).toMatchObject({ fast: "e4b", best: "q9b" });
    expect(core.pickVariant(16, null, { prefer: "q9b" }).variant).toBe("q9b");
  });
});

describe("the tier by installed RAM (brain.json minRamGb, bigger tier, emergency tier)", () => {
  const on = { brain: true };
  const pick = (ram: number, opts: Record<string, unknown> = {}) =>
    core.pickVariant(ram, null, { ...on, ...opts }).variant ?? null;

  it("a 6 GB PC gets FRIDAY Brain 2B, an 8 GB PC the 4B tier, a 4 GB PC the 0.8B emergency tier", () => {
    expect(pick(5.9)).toBe("friday-brain");
    expect(pick(6)).toBe("friday-brain");
    expect(pick(7.6)).toBe("friday-brain-4b");
    expect(pick(8)).toBe("friday-brain-4b");
    expect(pick(3.7)).toBe("friday-brain-lite");
    expect(pick(2)).toBeNull();
  });

  it("a PC that carries a FRIDAY Core model keeps it: 12 GB is Core Lite, 16 GB is Core", () => {
    expect(pick(12)).toBe("e2b");
    expect(pick(16)).toBe("e4b");
  });

  it("without the brain switch the answer is today's: a 6 GB PC gets the small chat tier", () => {
    const answer = core.pickVariant(6, null);
    expect(answer.variant).toBeNull();
    expect(answer.fallback).toBeTruthy();
  });

  it("never reads free memory: the same RAM gives the same tier at 0.1 GB or 8 GB free, with only a warning", () => {
    const low = core.pickVariant(5.9, 0.1, on);
    const high = core.pickVariant(5.9, 8, on);
    expect(low.variant).toBe(high.variant);
  });

  it("takes every threshold from brain.json: a 7 GB minimum moves the 6 GB PC down to the emergency tier", () => {
    const source = { ...brainJson, minRamGb: 7 };
    expect(pick(5.9, { brainSource: source })).toBe("friday-brain-lite");
    const noBigger = { ...brainJson };
    delete (noBigger as { biggerTier?: unknown }).biggerTier;
    expect(pick(8, { brainSource: noBigger })).toBe("friday-brain");
    expect(String(pick(8, { brainSource: null }))).not.toMatch(/brain/);
  });

  it("an owner's A/B choice of a tier is honoured only where the RAM carries it", () => {
    expect(core.pickVariant(8, null, { ...on, prefer: "friday-brain" }).variant).toBe(
      "friday-brain",
    );
    expect(core.pickVariant(5.9, null, { ...on, prefer: "friday-brain-4b" }).variant).toBe(
      "friday-brain",
    );
  });

  it("the CPU context follows the table of kernel/router.py (2048 under 6 GB, 4096 under 9 GB, 6144 under 12 GB)", () => {
    const text = readFileSync(path.join(root, "kernel/router.py"), "utf8");
    const table = /_NUM_CTX_BY_RAM_GB = \(((?:\([\d.]+, \d+\),? ?)+)\)/.exec(text)![1]!;
    const parsed = [...table.matchAll(/\(([\d.]+), (\d+)\)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ]);
    expect(raw.brain.ctxByRamGb).toEqual(parsed);
    expect(core.pickBrain(5.9).ctx).toBe(2048);
    expect(core.pickBrain(7.8).ctx).toBe(4096);
    expect(core.pickBrain(10).ctx).toBe(6144);
    expect(core.pickBrain(5.9).cpuOnly).toBe(true);
  });

  it("says the weights honestly: base-quantized, assembled on this PC", () => {
    expect(core.pickBrain(5.9).weights).toBe("base-quantized, assembled on this PC");
    expect(core.pickVariant(5.9, null, on).brain.weights).toBe(
      "base-quantized, assembled on this PC",
    );
  });

  it("withBrain is a view: the manifest it wraps keeps answering without a brain", () => {
    const manifest = core.read();
    const view = core.withBrain(manifest);
    expect(core.pickVariant(6, null, { manifest: view }).variant).toBe("friday-brain");
    expect(core.pickVariant(6, null, { manifest }).variant).toBeNull();
    expect(core.pickVariant(6, null).variant).toBeNull();
  });
});

describe("the two roads of the model file", () => {
  const dest = "/r";

  it("assemble (the pack is not pinned): the upstream GGUF of the same base, resolved at run time, no release road", () => {
    const plan = core.planAssets(dest, "friday-brain", { pack: null });
    expect(plan.ok).toBe(true);
    expect(plan.brain).toMatchObject({ road: "assemble", cpuOnly: true });
    const [asset] = plan.assets;
    expect(asset).toMatchObject({ kind: "model", road: "assemble", resolved: true });
    expect(asset.dest).toBe(path.join(dest, "models", "friday-core", asset.disk));
    const ids = asset.sources.map((s: { id: string }) => s.id);
    expect(ids).toContain("upstream");
    expect(ids).not.toContain("friday-models");
    expect(asset.sources.find((s: { id: string }) => s.id === "upstream").urls[0]).toMatch(
      /^https:\/\/huggingface\.co\/unsloth\/Qwen3\.5-2B-GGUF\/resolve\/[0-9a-f]{40}\/Qwen3\.5-2B-Q4_K_M\.gguf$/,
    );
  });

  it("release (every pack file pinned): <tag>/<file> first, package files under friday-brain/, no upstream road", () => {
    const plan = core.planAssets(dest, "friday-brain", { pack: null, models: pinnedModels() });
    expect(plan.brain.road).toBe("release");
    expect(plan.assets.map((a: { kind: string }) => a.kind)).toEqual([
      "model",
      "package",
      "package",
      "package",
      "package",
    ]);
    const [model, ...rest] = plan.assets;
    expect(model.sources).toEqual([
      {
        id: "friday-models",
        parts: 1,
        urls: [
          "https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT/releases/download/friday-brain-weights-2026.12.1/friday-brain-q4_k_m.gguf",
        ],
      },
    ]);
    for (const a of rest)
      expect(a.dest).toBe(path.join(dest, "models", "friday-core", "friday-brain", a.disk));
    expect(model.resolved).toBe(true);
    expect(core.pinProblem({ ...model, road: "release" })).toBe("");
  });

  it("a release file over the part size is cut into .partNNN urls", () => {
    const big = pinnedModels();
    big.ownPacks[0].derived[0].files[0].bytes = 3_900_000_000;
    const [model] = core.planAssets(dest, "friday-brain", { pack: null, models: big }).assets;
    expect(model.sources[0].parts).toBe(3);
    expect(model.sources[0].urls.map((u: string) => u.split("/").pop())).toEqual([
      "friday-brain-q4_k_m.gguf.part001",
      "friday-brain-q4_k_m.gguf.part002",
      "friday-brain-q4_k_m.gguf.part003",
    ]);
  });

  it("one unpinned file keeps the whole pack on the assemble road (the pack is all or nothing)", () => {
    const part = pinnedModels();
    part.ownPacks[0].derived[0].files[2].sha256 = null;
    expect(core.planAssets(dest, "friday-brain", { pack: null, models: part }).brain.road).toBe(
      "assemble",
    );
  });

  it("the 4B and 0.8B tiers have no release pack and are always assembled", () => {
    for (const id of ["friday-brain-4b", "friday-brain-lite"]) {
      const plan = core.planAssets(dest, id, { pack: null, models: pinnedModels() });
      expect(plan.brain.road).toBe("assemble");
      expect(plan.assets).toHaveLength(1);
    }
  });
});

describe("assembleBrainPackage writes the package next to the GGUF with the honest label", () => {
  const texts: Record<string, string> = {
    "NOTICE.base.txt": "notice text",
    "chat-template.jinja": "{{ template }}",
    "tool-schema.json": '{"tools":[]}',
  };
  const readText = (name: string) => texts[name]!;
  const present = (size: number) => () => ({ size, isFile: () => true });

  it("records base-quantized, assembled on this PC, with the upstream file, no adapter and the template hashes", () => {
    const rootDir = tmp();
    const bytes = core.read().variants.find((v: { id: string }) => v.id === "friday-brain")
      .files[0].bytes;
    const done = core.assembleBrainPackage(rootDir, "friday-brain", {
      readText,
      stat: present(bytes),
      now: () => new Date("2026-12-05T00:00:00Z"),
    });
    expect(done).toMatchObject({ ok: true, weights: "base-quantized, assembled on this PC" });
    const dir = path.join(rootDir, "models", "friday-core", "friday-brain");
    expect(done.files.sort()).toEqual([
      "NOTICE.md",
      "brain.json",
      "chat-template.jinja",
      "tool-schema.json",
    ]);
    const record = JSON.parse(readFileSync(path.join(dir, "brain.json"), "utf8"));
    expect(record).toMatchObject({
      name: "FRIDAY Brain",
      tier: "2b",
      weights: "base-quantized",
      weightsLabel: "base-quantized, assembled on this PC",
      adapters: [],
      assembledOnThisPc: true,
      cpuOnly: true,
      minRamGb: brainJson.minRamGb,
      base: { repo: "Qwen/Qwen3.5-2B", licence: { id: "Apache-2.0" } },
      assembledFrom: { repo: "unsloth/Qwen3.5-2B-GGUF", file: "Qwen3.5-2B-Q4_K_M.gguf", bytes },
    });
    expect(record.assembledFrom.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(record.weightsNote).toMatch(/community conversion/);
    expect(readFileSync(path.join(dir, "NOTICE.md"), "utf8")).toBe("notice text");
    expect(existsSync(path.join(dir, "brain.json.part"))).toBe(false);
  });

  it("refuses while the model is not on this PC, and never describes a release pack", () => {
    const rootDir = tmp();
    expect(
      core.assembleBrainPackage(rootDir, "friday-brain", { readText, stat: () => undefined }),
    ).toMatchObject({
      ok: false,
      missing: true,
    });
    expect(
      core.assembleBrainPackage(rootDir, "friday-brain", { readText, models: pinnedModels() })
        .reason,
    ).toMatch(/release pack/);
    expect(core.assembleBrainPackage(rootDir, "e4b", { readText }).ok).toBe(false);
  });
});

describe("brainStartOptions: launch settings and re-selection at every start", () => {
  const rootDir = "/r";
  const bytes = core.read().variants.find((v: { id: string }) => v.id === "friday-brain")
    .files[0].bytes;
  const only =
    (...disks: string[]) =>
    (file: string) =>
      disks.some((d) => file.endsWith(d)) ? { size: bytes, isFile: () => true } : undefined;
  const llama = { launchTuning: () => ({ threads: 3 }) };

  it("a 6 GB CPU-only PC starts FRIDAY Brain with ctx 2048, the planned threads and no GPU flag", () => {
    const out = core.brainStartOptions({
      root: rootDir,
      ramGb: 5.9,
      cpus: 4,
      llama,
      stat: only("friday-brain-q4_k_m.gguf"),
    });
    expect(out.variant).toBe("friday-brain");
    expect(out.engine.manifest.serve.ctx).toBe(2048);
    expect(out.engine.tuning).toMatchObject({ threads: 3, kvCache: null, flashAttn: "auto" });
    expect(core.read().serve.ctx).toBe(8192);
  });

  it("starts nothing of its own on a PC that carries a Core model, or when no brain file is installed", () => {
    expect(
      core.brainStartOptions({
        root: rootDir,
        ramGb: 16,
        llama,
        stat: only("friday-brain-q4_k_m.gguf"),
      }),
    ).toEqual({});
    expect(
      core.brainStartOptions({ root: rootDir, ramGb: 5.9, llama, stat: () => undefined }),
    ).toEqual({});
    expect(core.brainStartOptions({ ramGb: 5.9, llama })).toEqual({});
  });

  it("re-selects when the RAM changed: an 8 GB PC moves to the 4B tier, and falls back to the installed 2B one", () => {
    const four = core.read().variants.find((v: { id: string }) => v.id === "friday-brain-4b")
      .files[0];
    const both = (file: string) =>
      file.endsWith(four.disk)
        ? { size: four.bytes, isFile: () => true }
        : only("friday-brain-q4_k_m.gguf")(file);
    expect(core.brainStartOptions({ root: rootDir, ramGb: 8, llama, stat: both }).variant).toBe(
      "friday-brain-4b",
    );
    expect(
      core.brainStartOptions({
        root: rootDir,
        ramGb: 8,
        llama,
        stat: only("friday-brain-q4_k_m.gguf"),
      }).variant,
    ).toBe("friday-brain");
    expect(core.brainStartOptions({ root: rootDir, ramGb: 5.9, llama, stat: both }).variant).toBe(
      "friday-brain",
    );
  });
});

describe("the Install Manager job is the only road that fetches the brain", () => {
  const spec = { tool: { id: "friday-core" }, action: "install", root: "/r" };
  const run = async (hooks: Record<string, unknown>) => {
    const events: Array<Record<string, unknown>> = [];
    const result = await toolchain.runCoreJob(
      spec,
      (e: Record<string, unknown>) => events.push(e),
      hooks,
    );
    return { result, events };
  };
  const sees = () => {
    const calls: Array<Record<string, unknown>> = [];
    const prefetch = {
      prefetchCore: async (_root: string, opts: Record<string, unknown>) => {
        calls.push(opts);
        return [{ id: "friday-core", ok: true, downloaded: true }];
      },
    };
    return { calls, prefetch };
  };

  it("hands the brain-enabled manifest to the fetch job on a 6 GB PC, and none on a 16 GB PC", async () => {
    const small = sees();
    const assemble = vi.fn(() => ({ ok: true, weights: "base-quantized, assembled on this PC" }));
    const first = await run({
      prefetch: small.prefetch,
      ramGb: 5.9,
      core: { ...core, assembleBrainPackage: assemble },
    });
    expect(first.result.ok).toBe(true);
    expect(core.pickVariant(5.9, null, { manifest: small.calls[0]!["manifest"] }).variant).toBe(
      "friday-brain",
    );
    expect(assemble).toHaveBeenCalledWith(
      "/r",
      "friday-brain",
      expect.objectContaining({ brainRoad: "assemble" }),
    );
    expect(first.events.some((e) => /assembled on this PC/.test(String(e["line"])))).toBe(true);

    const big = sees();
    await run({ prefetch: big.prefetch, ramGb: 16 });
    expect(big.calls[0]).not.toHaveProperty("manifest");
  });

  it("a release pack that does not deliver is retried on the assemble road", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const prefetch = {
      prefetchCore: async (_root: string, opts: Record<string, unknown>) => {
        calls.push(opts);
        return calls.length === 1
          ? [{ id: "friday-core", ok: false, error: "not in the FRIDAY release (404)" }]
          : [{ id: "friday-core", ok: true, downloaded: true }];
      },
    };
    const assemble = vi.fn(() => ({ ok: true, weights: "x" }));
    const manifest = { ...core.read(), models: undefined };
    const { result } = await run({
      prefetch,
      ramGb: 5.9,
      manifest,
      core: {
        ...core,
        brainRoadOf: () => "release",
        assembleBrainPackage: assemble,
      },
    });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect((calls[1]!["manifest"] as { brainRoad: string }).brainRoad).toBe("assemble");
    expect(assemble).toHaveBeenCalledTimes(1);
  });

  it("the Doctor row never lists the brain: its state asks the default manifest, which has no brain tier", () => {
    const catalog = req(path.join(root, "electron/installer-catalog.cjs"));
    const state = catalog.coreStateOf("/r", { ramGb: 5.9 }, { stat: () => undefined });
    expect(state.parts.map((p: { id: string }) => p.id)).not.toContain("friday-brain");
    expect(state.chat).toBe("none-fits");
  });
});

describe("the release record and the published read-back know the own pack", () => {
  it("lists own-<id> only once every file of the pack is pinned", () => {
    const dir = tmp();
    const write = (name: string, value: unknown) =>
      writeFileSync(path.join(dir, name), JSON.stringify(value));
    mkdirSync(path.join(dir, "config"));
    const put = (m: unknown) =>
      writeFileSync(path.join(dir, "config", "friday-models.json"), JSON.stringify(m));
    write("unused.json", {});
    put(models);
    expect(releaseManifest.packsOf(dir).map((p: { id: string }) => p.id)).not.toContain(
      "own-brain-weights",
    );
    put(pinnedModels());
    const listed = releaseManifest
      .packsOf(dir)
      .find((p: { id: string }) => p.id === "own-brain-weights");
    expect(listed).toEqual({
      id: "own-brain-weights",
      tag: "friday-brain-weights-2026.12.1",
      revision: "2026.12.1",
      location: "release",
      dir: null,
    });
    // The ordinary pack of the same name is a different row, so the record never repeats an id.
    const ids = releaseManifest.packsOf(dir).map((p: { id: string }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the Brain variants do not make the old catch-all pack appear", () => {
    const ids = releaseManifest.packsOf(root).map((p: { id: string }) => p.id);
    expect(ids).not.toContain("friday-models");
  });

  it("read-back: a listed own pack must be the configured one; a downloaded folder must match its pins; a missing one is not required", () => {
    const pinned = pinnedModels();
    const outcome = (record: unknown, at: (n: string) => string) => {
      const problems: string[] = [];
      const notes: string[] = [];
      verifyPublished.checkOwnPacks({
        record,
        at,
        fail: (t: string) => problems.push(t),
        notes,
        models: pinned,
      });
      return { problems, notes };
    };
    const listed = {
      packs: [
        {
          id: "own-brain-weights",
          tag: "friday-brain-weights-2026.12.1",
          revision: "2026.12.1",
          location: "release",
          dir: null,
        },
      ],
    };
    const dir = tmp();
    const missing = outcome(listed, (n) => path.join(dir, n));
    expect(missing.problems).toEqual([]);
    expect(missing.notes[0]).toMatch(/not required/);
    expect(outcome({ packs: [] }, (n) => path.join(dir, n))).toEqual({ problems: [], notes: [] });
    const wrongTag = outcome(
      { packs: [{ ...listed.packs[0], tag: "friday-brain-weights-1.0" }] },
      (n) => path.join(dir, n),
    );
    expect(wrongTag.problems[0]).toMatch(/names friday-brain-weights-2026.12.1/);
    const unknown = outcome({ packs: [{ ...listed.packs[0], id: "own-other" }] }, (n) =>
      path.join(dir, n),
    );
    expect(unknown.problems[0]).toMatch(/does not name/);
    // A downloaded folder whose files are not the pinned ones fails, file by file.
    mkdirSync(path.join(dir, "friday-brain-weights-2026.12.1"));
    const wrong = outcome(listed, (n) => path.join(dir, n));
    expect(wrong.problems).toHaveLength(pinned.ownPacks[0].derived[0].files.length);
  });
});
