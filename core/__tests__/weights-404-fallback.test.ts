/**
 * The FRIDAY Voice Weights release is an optional LAST road (after the official source, ModelScope and hf-mirror), never the only one: when its tag answers 404 every voice
 * model of the pack must still install from the upstream pin (Hugging Face at the pinned revision) or the ModelScope
 * copy, with the SAME per-file SHA-256 and byte counts the manifest holds, into the SAME folder the release road
 * uses (`<dir>/<modelId>`). This file walks every id of `config/friday-models.json` (the `models` list and the `helpers`
 * of the `voice-weights` pack) through the real source chain and the real downloader with a fetch that answers 404.
 *
 * Known release-only ids (no other road exists today) are named in RELEASE_ONLY below. The set may only shrink: an id
 * that gains a road is held to the full rule, an id that still has none must say "needs the release" and fetch nothing
 * else. No network, no real clock: `fetch` is a stub, nothing is written but a temp folder.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const weights = require_("../../electron/voice-weights.cjs");
const pins = require_("../../electron/voice-pins.cjs");

/**
 * The resolver's record, written the way `resolve` stores it (`<root>/cache/resolved.json`), from the release manifest:
 * the files the FRIDAY release copies carry the same digest and size as the source file they were copied from. The
 * digests live in the record (a fixture here), never in the code. Written at load because the plans below are read at load.
 */
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-release-data-"));
const savedDataRoot = process.env["FRIDAY_ROOT"];
const savedRunId = process.env["FRIDAY_RUN_ID"];
process.env["FRIDAY_ROOT"] = dataRoot;
// One run id for the record and for the run: the resolver answers from its record in the same run, no network (D7).
process.env["FRIDAY_RUN_ID"] = "fixture";
(() => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../config/friday-models.json"), "utf8"),
  ) as {
    assets: Array<{
      sha256: string;
      bytes: number;
      from: { pin: string; file: string; recipe: string };
    }>;
  };
  const facts: Record<string, Record<string, { sha256: string; bytes: number }>> = {};
  for (const asset of manifest.assets)
    if (asset.from?.recipe === "copy")
      (facts[asset.from.pin] ??= {})[asset.from.file] = {
        sha256: asset.sha256,
        bytes: asset.bytes,
      };
  const entries: Record<string, unknown> = {};
  const seed = (repo: string, commit: string) => {
    const specs = (
      pins as unknown as {
        pinSpec: (id: string) => Array<{ id: string; sources: Array<{ file: string }> }>;
      }
    ).pinSpec(repo);
    const sizes = (pins.pinForRepo(repo)?.files ?? {}) as Record<string, { sizeHint?: number }>;
    specs.forEach((spec, index) => {
      const name = spec.sources[0]!.file;
      const fact =
        facts[repo]?.[name] ??
        facts[pins.MIRROR_REPOS?.[repo]?.of]?.[name] ??
        facts[pins.ALIASES?.[repo]]?.[name];
      entries[spec.id] = {
        resolvedAt: "2026-12-04T00:00:00.000Z",
        runId: "fixture",
        etag: null,
        lastModified: null,
        result: {
          id: spec.id,
          ok: true,
          version: commit,
          tag: commit,
          url: `https://huggingface.co/${repo}/resolve/${commit}/${name}`,
          sha256: fact?.sha256 ?? String((index % 9) + 1).repeat(64),
          digestSource: "official",
          size: fact?.bytes ?? (sizes[name]?.sizeHint || 1000 + index),
          source: "hf-file",
        },
      };
    });
  };
  for (const repo of Object.keys(facts)) seed(repo, "5".repeat(40));
  for (const repo of ["abhayhadez/anchor-hinglish-apex-ct2"]) seed(repo, "6".repeat(40));
  // The renamed or mirrored repositories of a pin are read from the same files.
  for (const repo of [...Object.keys(pins.MIRROR_REPOS ?? {}), ...Object.keys(pins.ALIASES ?? {})])
    seed(repo, "5".repeat(40));
  fs.mkdirSync(path.join(dataRoot, "cache"), { recursive: true });
  fs.writeFileSync(
    path.join(dataRoot, "cache", "resolved.json"),
    JSON.stringify({ schema: 1, entries }),
  );
  (pins as unknown as { refreshResolved: () => void }).refreshResolved();
})();
afterAll(() => {
  if (savedDataRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedDataRoot;
  if (savedRunId === undefined) delete process.env["FRIDAY_RUN_ID"];
  else process.env["FRIDAY_RUN_ID"] = savedRunId;
  (pins as unknown as { refreshResolved: () => void }).refreshResolved();
  fs.rmSync(dataRoot, { recursive: true, force: true });
});
const download = require_("../../electron/model-download.cjs");
const safety = require_("../../electron/download-safety.cjs");
const pack = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "../../config/friday-models.json"), "utf8"),
);

type Asset = {
  fridayId: string;
  path: string;
  file: string;
  sha256: string;
  bytes: number;
  parts: number;
  from: { pin: string; file: string; recipe: string };
};
type Row = { relPath: string; url: string; sha256: string; bytes: number };
type Registry = {
  catalogId: string;
  repo: string | null;
  derivedFrom?: string;
  dir: string[];
};

/**
 * Ids whose ONLY road is the FRIDAY release (a derived ear: FRIDAY's own converted copy of a 1.6 GB checkpoint,
 * `voice-weights.cjs` DERIVED_EARS, with no community road behind it). Hinglish Pro was the one id here until its
 * pinned community conversion landed as a second road; the list can only shrink, and an id on it must say "needs the
 * release" and fetch nothing else.
 */
const RELEASE_ONLY: string[] = [];

const voicePack = pack.packs.find((p: { id: string }) => p.id === "voice-weights");
const assets: Asset[] = pack.assets;
const assetsOf = (id: string) => assets.filter((a) => a.fridayId === id);
const sameModel = (a: string, b: string) => {
  const x = pins.pinForRepo(a);
  const y = pins.pinForRepo(b);
  return Boolean(
    x && y && x.revision === y.revision && JSON.stringify(x.files) === JSON.stringify(y.files),
  );
};

/** The registry row of a pack id: the row whose repository (or derived-from repository) is the id's pinned source. */
function rowOf(fridayId: string): Registry {
  const repo = assetsOf(fridayId)[0]!.from.pin;
  const hits = (weights.modelRegistry() as Registry[]).filter((row) => {
    const own = row.repo || row.derivedFrom;
    return Boolean(own) && sameModel(own as string, repo);
  });
  expect(
    hits.map((h) => h.catalogId),
    `${fridayId} must match exactly one registry row`,
  ).toHaveLength(1);
  return hits[0]!;
}

/** The job a setup run sends for a registry row: a speech size is keyed by its size under cache/stt, the rest by catalog id under models. */
function jobOf(row: Registry, root: string) {
  if (row.dir[0] === "cache") {
    const size = row.dir[2]!;
    return {
      modelId: size,
      dir: path.join(root, "cache", "stt"),
      sources: weights.sttSourcesWithMirror(size) as {
        kind: string;
        repo?: string;
        url?: string;
      }[],
    };
  }
  return {
    modelId: row.catalogId,
    dir: path.join(root, "models"),
    sources: row.repo
      ? [{ kind: "hf-repo", repo: row.repo, label: "Hugging Face" }]
      : (weights.withCommunityRoad(
          weights.derivedEarSources(row.catalogId, { localBundles: [] }),
          row.catalogId,
          { localBundles: [] },
        ) as { kind: string }[]),
  };
}

let root = "";
let requests: string[] = [];
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-404-"));
  requests = [];
  // Every host answers 404: the release tag is gone and no byte can arrive, so what is observable is the ROAD ORDER.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      requests.push(String((input as { url?: string })?.url ?? input));
      return new Response(null, { status: 404 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the voice-weights manifest names every model it is tested against", () => {
  it("lists 23 models and 3 helpers, every model with release assets, none with a hand-typed pin", () => {
    expect(voicePack.models).toHaveLength(23);
    expect(voicePack.helpers).toEqual(["silero-vad", "wake-embed", "smart-turn"]);
    for (const id of voicePack.models as string[]) {
      expect(assetsOf(id).length, `${id} has no release asset`).toBeGreaterThan(0);
      expect(pins.pinForRepo(assetsOf(id)[0]!.from.pin), `${id} has no pin`).toBeTruthy();
    }
    expect(pack.tag ?? voicePack.tag).toMatch(/^friday-/);
    expect(voicePack.tag).toBe("friday-voice-weights-2026.11.1");
  });
});

describe("with the release tag at 404, every voice-pack model resolves to an upstream or ModelScope road", () => {
  it.each(voicePack.models as string[])("%s", async (fridayId) => {
    const row = rowOf(fridayId);
    const job = jobOf(row, root);
    const mirrorDests: string[] = [];
    const result = await download.downloadModel(
      { modelId: job.modelId, dir: job.dir, persist: false, sources: job.sources },
      undefined,
      undefined,
      {
        localBundles: [],
        // The data root now holds the resolver's record, so the day's "release answered 404" note is live: this test
        // counts the looks themselves (one per repository), so it asks for a fresh look every time.
        env: { FRIDAY_RELEASE_RECHECK: "1" },
        // The disk is not what this test measures: a 6 GB speech model must not be refused on a small machine.
        statfs: () => ({ bavail: 1_000_000_000, bsize: 4096 }),
        hub: { engineMode: () => "own", isBroken: () => false },
        // The ModelScope road writes through this: it records where each file would land and then fails like the host.
        downloadUrl: async (_url: string, dest: string) => {
          mirrorDests.push(dest);
          throw new Error("HTTP 404");
        },
      },
    );
    expect(result.ok, "a 404 on every host cannot install anything").toBe(false);
    const releaseBase = `https://github.com/${pack.repository}/releases/download/${voicePack.tag}/`;
    const releaseHits = requests.filter((url) => url.startsWith(releaseBase));
    // The release costs one cheap look per Hugging Face repository the chain holds (the turbo speech model lists its
    // old and its renamed repository, so it looks twice at the same file), then the chain moves on.
    const looks = job.sources.filter((s) => s.kind === "hf-repo").length || 1;
    expect(releaseHits, `${fridayId} looks at the release once per repository`).toHaveLength(looks);
    expect(new Set(releaseHits).size).toBe(1);
    if (row.derivedFrom) {
      // A derived ear's own conversion IS the release: it stays the first road, the community conversion follows.
      expect(requests[0]).toBe(releaseHits[0]);
      expect(result.attempts[0]).toMatchObject({
        source: "FRIDAY release",
        cause: expect.any(String),
      });
    } else {
      // Every other model: the release is the LAST road (official, ModelScope, hf-mirror, then the release).
      expect(requests[0]).not.toBe(releaseHits[0]);
      expect(result.attempts.at(-1)).toMatchObject({
        source: "FRIDAY release",
        cause: expect.any(String),
      });
      expect(requests.lastIndexOf(releaseHits[0]!)).toBe(requests.length - 1);
    }
    const others = (result.attempts as { source: string }[]).filter(
      (a) => a.source !== "FRIDAY release",
    );

    if (!others.length) {
      // The release is the only road: it must be on the explicit list, and it says so instead of fetching the source.
      expect(RELEASE_ONLY, `${fridayId} has no road but the release`).toContain(fridayId);
      expect(result.needsRelease).toBe(true);
      expect(result.error).toBe(weights.NEEDS_RELEASE);
      expect(requests).toHaveLength(1);
      return;
    }

    if (row.derivedFrom) {
      // A derived ear's own conversion is the release; the road behind it is a separately pinned community conversion
      // whose bytes differ from FRIDAY's by design, so it is held to ITS pin, at a commit, in the same folder.
      const plan = weights.communityEarPlan(row.catalogId, { localBundles: [] });
      const ear = (weights.DERIVED_EARS as { catalogId: string; needs: string[] }[]).find(
        (e) => e.catalogId === row.catalogId,
      )!;
      const communityPin = pins.communityPinForRepo(plan.communityRepo);
      expect(others.map((a) => a.source)).toEqual([weights.COMMUNITY_LABEL]);
      expect(weights.COMMUNITY_LABEL).toBe("community conversion, unmeasured");
      expect(plan.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(plan.files.map((f: { name: string }) => f.name).sort()).toEqual([...ear.needs].sort());
      for (const file of plan.files as {
        name: string;
        sha256: string;
        bytes: number;
        parts: { url: string }[];
      }[]) {
        expect(file.sha256).toBe(communityPin.files[file.name].sha256);
        expect(file.bytes).toBe(communityPin.files[file.name].bytes);
        expect(file.parts[0]!.url).toBe(
          `https://huggingface.co/${plan.communityRepo}/resolve/${plan.revision}/${file.name}`,
        );
        expect(() => safety.assertAllowedUrl(file.parts[0]!.url)).not.toThrow();
      }
      // The release 404 costs one look, then the community road asks for its pinned commit (never a branch).
      expect(requests[1]).toBe(plan.files[0].parts[0].url);
      expect(path.join(job.dir, job.modelId)).toBe(path.join(root, ...row.dir));
      return;
    }

    // An id that has an upstream road is held to the whole rule, whether or not it is still on the list.
    const repo = assetsOf(fridayId)[0]!.from.pin;
    const pin = pins.pinForRepo(repo);
    expect(others[0]!.source).toMatch(/^Hugging Face/);
    // The upstream request names the PINNED revision, never a branch.
    const listing = requests.find((url) => url.startsWith("https://huggingface.co/api/models/"));
    expect(listing).toContain(`/revision/${pin.revision}`);

    // Every file the release road would serve has the same SHA-256 and size as the upstream pin.
    const plan = weights.fridayReleasePlan(repo, { localBundles: [] });
    expect(plan, `${fridayId} must have a complete release plan to compare with`).toBeTruthy();
    expect(plan.files.map((f: { name: string }) => f.name).sort()).toEqual(
      Object.keys(pin.files).sort(),
    );
    for (const file of plan.files as { name: string; sha256: string; bytes: number }[]) {
      expect(file.sha256).toBe(pin.files[file.name].sha256);
      expect(file.bytes).toBe(pin.files[file.name].bytes);
    }
    for (const asset of assetsOf(fridayId)) {
      expect(asset.from.recipe).toBe("copy");
      expect(asset.sha256).toBe(pin.files[asset.path].sha256);
      expect(asset.bytes).toBe(pin.files[asset.path].bytes);
    }

    // ModelScope, where it holds the repository, comes before hf-mirror and the release and carries the same hashes and sizes.
    const held = weights.modelscopeSource(repo);
    const mirrorTried = others.some((a) => /^ModelScope/.test(a.source));
    expect(mirrorTried, `${fridayId}: ModelScope road present exactly when held`).toBe(
      Boolean(held),
    );
    // hf-mirror.com is the road after ModelScope for a pinned repository (the pinned SHA-256 decides).
    const names = others.map((a) => a.source);
    expect(names.at(-1), `${fridayId}: hf-mirror is the last road before the release`).toMatch(
      /^hf-mirror/,
    );
    if (held) {
      const ms = names.findIndex((n) => /^ModelScope/.test(n));
      expect(ms).toBeGreaterThan(0);
      expect(names.slice(ms + 1).every((n) => /^hf-mirror/.test(n))).toBe(true);
      expect(held.files.map((f: Row) => f.relPath).sort()).toEqual(Object.keys(pin.files).sort());
      for (const file of held.files as Row[]) {
        expect(file.sha256).toBe(pin.files[file.relPath].sha256);
        expect(file.bytes).toBe(pin.files[file.relPath].bytes);
        expect(() => safety.assertAllowedUrl(file.url)).not.toThrow();
      }
      // It lands in the folder the release road uses: <dir>/<modelId>/<file>.
      expect(mirrorDests.length).toBeGreaterThan(0);
      for (const dest of mirrorDests) {
        expect(dest.startsWith(path.join(job.dir, job.modelId) + path.sep)).toBe(true);
      }
    }
    // The folder of both roads is the folder the product reads for this id.
    expect(path.join(job.dir, job.modelId)).toBe(path.join(root, ...row.dir));
  });
});

describe("the single-file helpers do not depend on the release at all", () => {
  it.each(voicePack.helpers as string[])(
    "%s has a resolved source with the official hash and size (asked at download time)",
    async (id) => {
      const helper = weights.pinnedJobs().find((j: { id: string }) => j.id === id);
      expect(helper, `${id} is not a pinned job`).toBeTruthy();
      expect(assetsOf(id), "a helper is not a release asset").toHaveLength(0);
      expect(helper.sources.length).toBeGreaterThan(0);
      for (const source of helper.sources as {
        kind: string;
        url: string;
        sha256: string;
        bytes: number;
      }[]) {
        expect(source.kind).toBe("url");
        expect(source.url).not.toContain("/releases/download/friday-");
        // No digest is typed in: the first road is resolved to a commit and its official SHA-256 at download time,
        // every other road inherits that digest (and is left out when the source lists none).
        expect(source.sha256).toBeUndefined();
        expect(
          (source as { resolveId?: string; sha256From?: string }).resolveId ??
            (source as { sha256From?: string }).sha256From,
        ).toBe(helper.id);
        expect(() => safety.assertAllowedUrl(source.url)).not.toThrow();
      }
      // The first road is settled by the resolver (a commit URL, never the branch URL it is named by).
      expect(helper.sources[0].resolveId).toBe(helper.id);

      const dir = path.join(root, ...helper.dir);
      const result = await download.downloadModel(
        {
          modelId: path.basename(dir),
          dir: path.dirname(dir),
          persist: false,
          sources: helper.sources,
        },
        undefined,
        undefined,
        { localBundles: [], env: {}, hub: { engineMode: () => "own", isBroken: () => false } },
      );
      expect(result.ok).toBe(false);
      // The resolved road is tried (the roads that need its official digest are left out when it is unreachable); the release never is.
      expect(result.attempts).toHaveLength(
        helper.sources.filter((source: { resolveId?: string }) => source.resolveId).length,
      );
      expect(
        requests.filter((url) => url.startsWith(`https://github.com/${pack.repository}/`)),
      ).toHaveLength(0);
    },
  );
});

describe("the release-only list is exact", () => {
  it("names only ids that really have no other road, and every one is a derived ear", () => {
    const releaseOnly = (voicePack.models as string[]).filter((id) => {
      const row = rowOf(id);
      return jobOf(row, root).sources.every(
        (s) => s.kind === "friday-release" && !(s as { community?: boolean }).community,
      );
    });
    for (const id of releaseOnly) expect(RELEASE_ONLY).toContain(id);
    for (const id of RELEASE_ONLY) {
      expect(voicePack.models).toContain(id);
      expect(
        (weights.DERIVED_EARS as { fridayId: string }[]).some((ear) => ear.fridayId === id),
        `${id} is listed release-only but is not a derived ear`,
      ).toBe(true);
    }
  });

  it("an empty manifest or a missing tag never invents a road", () => {
    // Old stored shape: no manifest at all leaves the chain exactly what the caller sent.
    const hf = [{ kind: "hf-repo", repo: "Systran/faster-whisper-tiny", label: "Hugging Face" }];
    const chain = weights.withFridayRelease(hf, { localBundles: [], fridayModels: null });
    expect(chain).toEqual(hf);
    // A derived ear with no manifest has no road at all: nothing is fetched.
    expect(weights.derivedEarSources("hinglish-ear-pro", { fridayModels: null })).toEqual([]);
  });
});

describe("a local build of a derived ear is the first road, the FRIDAY release the second", () => {
  const ID = "hinglish-ear-pro";
  const plan = weights.derivedEarPlan(ID) as {
    tag: string;
    files: { name: string; bytes: number; sha256: string }[];
  };
  const files = plan.files.map((f) => ({ path: f.name, bytes: f.bytes, sha256: f.sha256 }));
  const bundleOf = (list: { path: string; bytes: number; sha256: string }[]) => ({
    origin: "installers",
    dir: "/pc/installer/installers/1.0.0",
    bundle: { models: [{ dir: `models/${ID}`, files: list }], packs: [] },
  });
  // every file of the folder is on this fake disk at its pinned size
  const sizes = new Map(files.map((f) => [f.path, f.bytes]));
  const localFs = {
    statSync: (file: string) => {
      const size = sizes.get(path.basename(file));
      if (size === undefined) throw new Error("ENOENT");
      return { isFile: () => true, size };
    },
    realpathSync: (file: string) => file,
  };
  const kinds = (list: { kind: string }[]) => list.map((s) => s.kind);

  it("a build on this PC that holds exactly the converted files is listed before the release", () => {
    const sources = weights.derivedEarSources(ID, {
      localBundles: [bundleOf(files)],
      localFs,
    }) as {
      kind: string;
      derived?: boolean;
      catalogId?: string;
      plan: { files: { name: string; sha256: string }[] };
    }[];
    expect(kinds(sources)).toEqual(["local-bundle", "friday-release"]);
    expect(sources[0]).toMatchObject({ derived: true, catalogId: ID, label: weights.LOCAL_LABEL });
    // the local plan is the release plan's files, byte for byte
    expect(sources[0]!.plan.files.map((f) => [f.name, f.sha256])).toEqual(
      plan.files.map((f) => [f.name, f.sha256]),
    );
  });

  it("no build, an empty list, a differing hash or a missing file leaves the release as the only road", () => {
    expect(kinds(weights.derivedEarSources(ID, { localBundles: [] }))).toEqual(["friday-release"]);
    expect(kinds(weights.derivedEarSources(ID))).toEqual(["friday-release"]);
    const drifted = files.map((f, i) => (i === 0 ? { ...f, sha256: "0".repeat(64) } : f));
    expect(
      kinds(weights.derivedEarSources(ID, { localBundles: [bundleOf(drifted)], localFs })),
    ).toEqual(["friday-release"]);
    const emptyFs = {
      ...localFs,
      statSync: () => {
        throw new Error("ENOENT");
      },
    };
    expect(
      kinds(weights.derivedEarSources(ID, { localBundles: [bundleOf(files)], localFs: emptyFs })),
    ).toEqual(["friday-release"]);
  });

  it("with no release plan there is still no road: a local build alone never invents one", () => {
    expect(
      weights.derivedEarSources(ID, {
        fridayModels: null,
        localBundles: [bundleOf(files)],
        localFs,
      }),
    ).toEqual([]);
  });

  it("the community road still comes after the release, behind the local build", () => {
    const chain = weights.withCommunityRoad(
      weights.derivedEarSources(ID, { localBundles: [bundleOf(files)], localFs }),
      ID,
      { localBundles: [] },
    ) as { kind: string; community?: boolean }[];
    expect(chain.map((s) => s.kind)).toEqual(["local-bundle", "friday-release", "friday-release"]);
    expect(chain[2]!.community).toBe(true);
  });
});
