/**
 * A FRIDAY release asset that answers 404 is remembered for the rest of the day in `<FRIDAY_ROOT>/runtime`, so a missing
 * release file costs one request per asset per day, not one per model per run. A later day, an asset that answers again, or
 * `FRIDAY_RELEASE_RECHECK=1` looks again. No network and no real clock: `fetch` is a stub and the clock is injected.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import { settleManifest } from "./helpers/settled-pack";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs");
const weights = require_("../../electron/voice-weights.cjs");
const voicePins = require_("../../electron/voice-pins.cjs");
const builder = require_("../../scripts/build-friday-models.cjs");
const pack = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "../../config/friday-models.json"), "utf8"),
);

const TAG_URL = "https://github.com/example-owner/example-repo/releases/download/friday-x-1/a.bin";
const OTHER_FILE =
  "https://github.com/example-owner/example-repo/releases/download/friday-x-1/b.bin";
const OTHER_TAG =
  "https://github.com/example-owner/example-repo/releases/download/friday-x-2/a.bin";
const day = (iso: string) => ({ now: () => new Date(`${iso}T10:00:00Z`) });

let runtime = "";
beforeEach(() => {
  runtime = fs.mkdtempSync(path.join(os.tmpdir(), "friday-r404-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(runtime, { recursive: true, force: true });
});

describe("the release 404 note", () => {
  const cache = () => download.releaseGoneCache;

  it("names a release asset by its whole URL, and nothing else by a URL", () => {
    expect(cache().assetOf(TAG_URL)).toBe(TAG_URL.toLowerCase());
    expect(cache().assetOf(OTHER_FILE)).not.toBe(cache().assetOf(TAG_URL));
    expect(cache().assetOf(OTHER_TAG)).not.toBe(cache().assetOf(TAG_URL));
    expect(cache().assetOf("https://huggingface.co/a/b/resolve/main/c.bin")).toBeNull();
  });

  it("remembers a 404 for that asset today, not for the other files of its tag, and writes it under runtime", () => {
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-28"))).toBe(false);
    cache().noteGone(runtime, TAG_URL, day("2026-11-28"));
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-28"))).toBe(true);
    expect(cache().isGone(runtime, OTHER_FILE, day("2026-11-28"))).toBe(false);
    expect(cache().isGone(runtime, OTHER_TAG, day("2026-11-28"))).toBe(false);
    const files = fs.readdirSync(runtime).filter((f) => !f.endsWith(".bak"));
    expect(files).toHaveLength(1);
    const body = JSON.parse(fs.readFileSync(path.join(runtime, files[0]!), "utf8"));
    expect(body.gone[TAG_URL.toLowerCase()]).toBe("2026-11-28");
  });

  it("looks again on a later day, on FRIDAY_RELEASE_RECHECK=1, and after the tag answers", () => {
    cache().noteGone(runtime, TAG_URL, day("2026-11-28"));
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-29"))).toBe(false);
    expect(
      cache().isGone(runtime, TAG_URL, {
        ...day("2026-11-28"),
        env: { FRIDAY_RELEASE_RECHECK: "1" },
      }),
    ).toBe(false);
    cache().clear(runtime, TAG_URL);
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-28"))).toBe(false);
  });

  it("never throws and never says gone for a missing, unreadable or foreign runtime folder", () => {
    expect(cache().isGone(null, TAG_URL, day("2026-11-28"))).toBe(false);
    expect(() => cache().noteGone(null, TAG_URL, day("2026-11-28"))).not.toThrow();
    const file = path.join(runtime, "release-404.json");
    fs.writeFileSync(file, "{ not json");
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-28"))).toBe(false);
    expect(() => cache().noteGone(runtime, TAG_URL, day("2026-11-28"))).not.toThrow();
    expect(cache().isGone(runtime, TAG_URL, day("2026-11-28"))).toBe(true);
  });
});

describe("the voice chain asks a missing release asset once per day", () => {
  const modelId = pack.packs.find((p: { id: string }) => p.id === "voice-weights")
    .models[0] as string;
  const asset = pack.assets.find((a: { fridayId: string }) => a.fridayId === modelId);
  const row = (weights.modelRegistry() as { catalogId: string; repo: string | null }[]).find(
    (r) => r.repo === asset.from.pin,
  );
  let requests: string[] = [];
  // The release road plans from the manifest and the resolved pin: seed the resolver and settle the manifest the way
  // a build does, so the plan exists and only the day-note decides whether the release is asked.
  let seeded: ReturnType<typeof seedResolved>;
  let settled: unknown;
  beforeAll(async () => {
    seeded = seedResolved();
    settled = (await settleManifest(builder, pack, voicePins.PINS)).manifest;
  });
  afterAll(() => seeded.restore());
  beforeEach(() => {
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        requests.push(String((input as { url?: string })?.url ?? input));
        return new Response(null, { status: 404 });
      }),
    );
  });
  const run = (extra: Record<string, unknown>) =>
    download.downloadModel(
      {
        modelId: row!.catalogId,
        dir: path.join(runtime, "models"),
        persist: false,
        sources: [{ kind: "hf-repo", repo: row!.repo, label: "Hugging Face" }],
      },
      undefined,
      undefined,
      {
        localBundles: [],
        env: {},
        runtimeDir: path.join(runtime, "runtime"),
        hub: { engineMode: () => "own", isBroken: () => false },
        fridayModels: settled,
        downloadUrl: async () => {
          throw new Error("HTTP 404");
        },
        ...extra,
      },
    );
  const releaseHits = () => requests.filter((u) => u.includes("/releases/download/"));

  it("asks once, then not again today, then again tomorrow or on a recheck", async () => {
    await run(day("2026-11-28"));
    expect(releaseHits()).toHaveLength(1);
    await run(day("2026-11-28"));
    expect(releaseHits(), "the second run today reuses the note").toHaveLength(1);
    await run({ ...day("2026-11-29") });
    expect(releaseHits(), "a later day asks again").toHaveLength(2);
    await run({ ...day("2026-11-29"), env: { FRIDAY_RELEASE_RECHECK: "1" } });
    expect(releaseHits(), "a recheck asks again").toHaveLength(3);
  });

  it("keeps the release the LAST road: the official source is asked first, and a noted 404 is not asked again", async () => {
    const first = await run(day("2026-11-28"));
    expect(releaseHits(), "the first download looks at the release once").toHaveLength(1);
    const second = await run(day("2026-11-28"));
    expect(
      releaseHits(),
      "the second download reuses the note: still one release request",
    ).toHaveLength(1);
    for (const result of [first, second]) {
      const sources = (result.attempts as { source: string }[]).map((a) => a.source);
      expect(sources[0], "the official source is the first road").toBe("Hugging Face");
      expect(sources.at(-1), "the release copy is the last road").toBe("FRIDAY release");
      expect(sources.length, "every road in between was tried").toBeGreaterThan(2);
      expect(result.ok).toBe(false);
    }
    // The second run still ends at the release road, answered by the note and not by the network.
    expect(second.attempts.at(-1)).toMatchObject({
      source: "FRIDAY release",
      error: expect.stringContaining("release noted missing today"),
    });
    // And the official source is asked again by the second run (only the release is remembered).
    expect(
      requests.filter((u) => u.startsWith("https://huggingface.co/api/models/")).length,
    ).toBeGreaterThanOrEqual(2);
  });
});
