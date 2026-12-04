/**
 * Install Manager served label of a derived ear (SD3-12, reviewer finding 2): a folder the community road wrote shows
 * COMMUNITY_LABEL, a folder the release wrote shows RELEASE_LABEL, whatever else sits in the marker is "not shown".
 * Fake folder in a temp dir, fake install state; no network, no real PC.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";
import { settleManifest } from "./helpers/settled-pack";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const catalog = require_(path.join(root, "electron/installer-catalog.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const voicePins = require_(path.join(root, "electron/voice-pins.cjs"));
const builder = require_(path.join(root, "scripts/build-friday-models.cjs"));

const ID = "hinglish-ear-pro";
const temps: string[] = [];
// The pins keep the choice; the commit and digests are the resolver's record, and the release plan reads the manifest a
// build settled from it (the same settled copy the catalog row is given as its release deps).
let seeded: ReturnType<typeof seedResolved>;
let releaseDeps: { fridayModels: unknown };
beforeAll(async () => {
  seeded = seedResolved();
  releaseDeps = {
    fridayModels: (await settleManifest(builder, builder.readManifest(), voicePins.PINS)).manifest,
  };
});
afterAll(() => seeded.restore());
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function rowFor(note: Record<string, unknown> | null) {
  const base = mkdtempSync(path.join(tmpdir(), "served-label-"));
  temps.push(base);
  const entry = weights.modelRegistry().find((e: { catalogId: string }) => e.catalogId === ID);
  const dir = path.join(base, ...entry.dir);
  mkdirSync(dir, { recursive: true });
  if (note) writeFileSync(weights.sourceNotePath(dir), JSON.stringify(note));
  const fake = {
    ...weights,
    derivedEarState: () => ({ state: "installed", plan: { files: [] }, text: "" }),
  };
  const rows = catalog.voiceRows(base, { voiceWeights: fake, releaseDeps });
  return rows.find((r: { id: string }) => r.id === `voice:${ID}`);
}

describe("served label of an installed derived ear", () => {
  it("shows the community label for a community folder", () => {
    const pin = weights.communityEarPin(ID);
    const row = rowFor({ schema: 1, source: weights.COMMUNITY_LABEL, pinRevision: pin.revision });
    expect(row.servedFrom).toBe(weights.COMMUNITY_LABEL);
  });

  it("shows the release label for a release folder", () => {
    const pin = weights.derivedEarPin(ID, releaseDeps);
    const row = rowFor({ schema: 1, source: weights.RELEASE_LABEL, pinRevision: pin.revision });
    expect(row.servedFrom).toBe(weights.RELEASE_LABEL);
  });

  it("shows nothing when the marker is missing or names another revision", () => {
    expect(rowFor(null).servedFrom ?? null).toBeNull();
    const stale = rowFor({
      schema: 1,
      source: weights.COMMUNITY_LABEL,
      pinRevision: "0".repeat(40),
    });
    expect(stale.servedFrom ?? null).toBeNull();
  });
});
