/**
 * FRIDAY Ear Hinglish Pro: the source pin of the Oriserve checkpoint. FRIDAY never downloads that 1.6 GB BF16 source: it
 * supplies the facts and the licence, and the ear itself runs from the pinned community conversion (see
 * voice-derived-ear-install.test.ts). No network and no Python run here.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);

type Row = { sha256: string; bytes: number; sizeHint?: number };
type Pin = {
  revision: string;
  license: string;
  licenseRecord?: Record<string, unknown>;
  files: Record<string, Row>;
};

const voicePins = require_(path.resolve(__dirname, "../../electron/voice-pins.cjs")) as {
  PINS: Record<string, Pin>;
  bundleAllowed: (pin: unknown) => boolean;
  manifestFor: (
    repo: string,
  ) => { decodeLanguage?: string; diskBytes: number; license: string } | null;
};

const APEX = "Oriserve/Whisper-Hindi2Hinglish-Apex";
const HEX64 = /^[0-9a-f]{64}$/;

// The pin keeps the choice and a size hint; the commit, digests and exact sizes come from the resolver.
let seeded: ReturnType<typeof seedResolved>;
beforeAll(() => {
  seeded = seedResolved();
});
afterAll(() => seeded.restore());

describe("the Apex source pin", () => {
  const pin = voicePins.PINS[APEX]!;

  it("is pinned at a full revision with a full hash and a size for every file", () => {
    // The table keeps the choice and a size hint; the revision, hash and exact size are the resolver's record.
    expect(pin.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(pin.files).sort()).toEqual([
      "README.md",
      "added_tokens.json",
      "config.json",
      "generation_config.json",
      "model.safetensors",
      "preprocessor_config.json",
      "tokenizer.json",
      "vocab.json",
    ]);
    for (const [name, row] of Object.entries(pin.files)) {
      expect(row.sha256, name).toMatch(HEX64);
      expect(Number.isInteger(row.bytes) && row.bytes > 0, name).toBe(true);
    }
    expect(pin.files["model.safetensors"]!.sizeHint).toBe(1617825448);
    expect(pin.files["model.safetensors"]!.bytes).toBe(1617825448);
  });

  it("carries a licence the bundle gate allows, and its card travels with the weights", () => {
    expect(pin.license).toBe("Apache-2.0");
    expect(voicePins.bundleAllowed(pin)).toBe(true);
    expect(pin.files["README.md"]).toBeTruthy();
  });

  it("records the language token en for Hinglish in its facts", () => {
    const facts = voicePins.manifestFor(APEX)!;
    expect(facts.decodeLanguage).toBe("en");
    expect(facts.diskBytes).toBe(Object.values(pin.files).reduce((n, r) => n + r.bytes, 0));
    expect(Object.values(pin.files).reduce((n, r) => n + (r.sizeHint ?? 0), 0)).toBe(1622643843);
    expect(facts.diskBytes).toBe(1622643843);
  });
});
