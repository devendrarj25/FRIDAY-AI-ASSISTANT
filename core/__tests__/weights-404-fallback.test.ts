/**
 * Every pinned voice model resolves to an upstream or ModelScope road, and no road is a FRIDAY release. This file walks
 * every model of the registry (`voice-weights.cjs` `modelRegistry`) through the real source chain and the real
 * downloader with a fetch that answers 404 on every host, so what is observable is the ROAD ORDER and the pins each
 * road is held to: Hugging Face at the pinned revision, then ModelScope (where it holds the repository), then
 * hf-mirror, and nothing on GitHub. No network, no real clock: `fetch` is a stub, nothing is written but a temp folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const weights = require_("../../electron/voice-weights.cjs");
const pins = require_("../../electron/voice-pins.cjs");
const download = require_("../../electron/model-download.cjs");
const safety = require_("../../electron/download-safety.cjs");

type Row = { relPath: string; url: string; sha256: string; bytes: number };
type Registry = {
  catalogId: string;
  repo: string | null;
  derivedFrom?: string;
  dir: string[];
};

const registry = (weights.modelRegistry() as Registry[]).filter(
  (row) => row.repo || row.derivedFrom,
);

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
      : (weights.derivedEarSources(row.catalogId, { localBundles: [] }) as {
          kind: string;
          repo?: string;
        }[]),
  };
}

let seeded: ReturnType<typeof seedResolved>;
const savedRunId = process.env["FRIDAY_RUN_ID"];
let root = "";
let requests: string[] = [];
beforeEach(() => {
  seeded = seedResolved();
  // One run id for the record and for the run: the resolver answers from its record in the same run, no network.
  process.env["FRIDAY_RUN_ID"] = "fixture";
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-404-"));
  requests = [];
  // Every host answers 404: no byte can arrive, so what is observable is the ROAD ORDER.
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
  seeded.restore();
  if (savedRunId === undefined) delete process.env["FRIDAY_RUN_ID"];
  else process.env["FRIDAY_RUN_ID"] = savedRunId;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("with every host at 404, every voice model resolves to an upstream or ModelScope road", () => {
  it("lists the registry the walk below covers", () => {
    expect(registry.length).toBeGreaterThanOrEqual(23);
    expect(registry.some((row) => row.derivedFrom)).toBe(true);
  });

  it.each(registry.map((row) => row.catalogId))("%s", async (catalogId) => {
    const row = registry.find((item) => item.catalogId === catalogId)!;
    const job = jobOf(row, root);
    const mirrorDests: string[] = [];
    const result = await download.downloadModel(
      { modelId: job.modelId, dir: job.dir, persist: false, sources: job.sources },
      undefined,
      undefined,
      {
        localBundles: [],
        env: {},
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
    // No road of any model is a FRIDAY release: nothing is asked of GitHub's release downloads.
    expect(requests.filter((url) => /\/releases\/download\//.test(url))).toEqual([]);
    expect(
      (result.attempts as { source: string }[]).some((a) => /FRIDAY release/i.test(a.source)),
    ).toBe(false);

    if (row.derivedFrom) {
      // A derived ear has one road: its pinned community conversion, held to ITS pin at a commit, in the ear's folder.
      const plan = weights.communityEarPlan(row.catalogId, { localBundles: [] });
      const ear = (weights.DERIVED_EARS as { catalogId: string; needs: string[] }[]).find(
        (e) => e.catalogId === row.catalogId,
      )!;
      const communityPin = pins.communityPinForRepo(plan.communityRepo);
      expect((result.attempts as { source: string }[]).map((a) => a.source)).toEqual([
        weights.COMMUNITY_LABEL,
      ]);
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
      expect(requests[0]).toBe(plan.files[0].parts[0].url);
      expect(path.join(job.dir, job.modelId)).toBe(path.join(root, ...row.dir));
      return;
    }

    const others = result.attempts as { source: string }[];
    const pin = pins.pinForRepo(row.repo);
    expect(others[0]!.source).toMatch(/^Hugging Face/);
    // The upstream request names the PINNED revision, never a branch.
    const listing = requests.find((url) => url.startsWith("https://huggingface.co/api/models/"));
    expect(listing).toContain(`/revision/${pin.revision}`);

    // ModelScope, where it holds the repository, comes before hf-mirror and carries the same hashes and sizes.
    const heldRepo = job.sources
      .filter((source) => source.kind === "hf-repo" && source.repo)
      .map((source) => source.repo as string)
      .find((repo) => weights.modelscopeSource(repo));
    const held = heldRepo ? weights.modelscopeSource(heldRepo) : null;
    expect(
      others.some((a) => /^ModelScope/.test(a.source)),
      `${catalogId}: ModelScope road present exactly when held`,
    ).toBe(Boolean(held));
    // hf-mirror.com is the last road for a pinned repository (the pinned SHA-256 decides).
    const names = others.map((a) => a.source);
    expect(names.at(-1), `${catalogId}: hf-mirror is the last road`).toMatch(/^hf-mirror/);
    if (held) {
      const ms = names.findIndex((n) => /^ModelScope/.test(n));
      expect(ms).toBeGreaterThan(0);
      expect(names.slice(ms + 1).every((n) => /^hf-mirror/.test(n))).toBe(true);
      const heldPin = pins.pinForRepo(heldRepo);
      expect(held.files.map((f: Row) => f.relPath).sort()).toEqual(
        Object.keys(heldPin.files).sort(),
      );
      for (const file of held.files as Row[]) {
        expect(file.sha256).toBe(heldPin.files[file.relPath].sha256);
        expect(file.bytes).toBe(heldPin.files[file.relPath].bytes);
        expect(() => safety.assertAllowedUrl(file.url)).not.toThrow();
      }
      // It lands in the folder the product reads: <dir>/<modelId>/<file>.
      expect(mirrorDests.length).toBeGreaterThan(0);
      for (const dest of mirrorDests) {
        expect(dest.startsWith(path.join(job.dir, job.modelId) + path.sep)).toBe(true);
      }
    }
    expect(path.join(job.dir, job.modelId)).toBe(path.join(root, ...row.dir));
  });
});

describe("the single-file helpers do not depend on a release at all", () => {
  const helpers = ["silero-vad", "wake-embed", "smart-turn"];
  it.each(helpers)(
    "%s has a resolved source with the official hash and size (asked at download time)",
    async (id) => {
      const helper = weights.pinnedJobs().find((j: { id: string }) => j.id === id);
      expect(helper, `${id} is not a pinned job`).toBeTruthy();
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
    },
  );
});

describe("a derived ear never invents a road", () => {
  it("has no source without a pinned community conversion, and the plain chain is left as it was", () => {
    expect(
      weights.derivedEarSources("hinglish-ear-pro", { communityPinForRepo: () => null }),
    ).toEqual([]);
    const hf = [{ kind: "hf-repo", repo: "Systran/faster-whisper-tiny", label: "Hugging Face" }];
    expect(weights.withLocalBundle(hf, { localBundles: [] })).toEqual(hf);
  });
});
