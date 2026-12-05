/**
 * The pins a local build's `friday-bundle.json` is held to (`voice-weights.bundlePinRows`): the upstream pins of every
 * registered model, with the commit-settled digest and exact size, and nothing for a model whose pin is not resolved.
 * No network: the resolver's answers are a fixture.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const weights = require_("../../electron/voice-weights.cjs");
const pins = require_("../../electron/voice-pins.cjs");
const bundle = require_("../../electron/build-bundle.cjs");

type PinRow = { fridayId: string; path: string; bytes: number; sha256: string };

let seeded: ReturnType<typeof seedResolved> | null = null;
let empty = "";
const saved = process.env["FRIDAY_ROOT"];
afterEach(() => {
  seeded?.restore();
  seeded = null;
  if (empty) fs.rmSync(empty, { recursive: true, force: true });
  empty = "";
  if (saved === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = saved;
  pins.refreshResolved();
});

describe("bundlePinRows", () => {
  it("lists every file of every registered model with its settled digest and size", () => {
    seeded = seedResolved();
    const rows = weights.bundlePinRows() as PinRow[];
    const ids = new Set(rows.map((row) => row.fridayId));
    // A single-file helper (Listen Gate, Turn, Wake) is settled by its own resolver record, not a repository pin.
    for (const entry of weights.modelRegistry() as {
      fridayId: string;
      repo: string | null;
      derivedFrom?: string;
    }[])
      if (entry.repo || entry.derivedFrom)
        expect(ids.has(entry.fridayId), entry.fridayId).toBe(true);
    for (const row of rows) {
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(row.bytes).toBeGreaterThan(0);
    }
  });

  it("holds the derived ear to its community conversion, never to the source checkpoint", () => {
    seeded = seedResolved();
    const rows = (weights.bundlePinRows() as PinRow[]).filter(
      (row) => row.fridayId === "friday-ear-hinglish-pro",
    );
    expect(rows.map((row) => row.path).sort()).toEqual([...weights.DERIVED_EARS[0].needs].sort());
    expect(rows.some((row) => row.path === "model.safetensors")).toBe(false);
    const pin = bundle.pinFromAssets(rows, "friday-ear-hinglish-pro");
    expect(pin.files).toHaveLength(5);
  });

  it("gives no row for a model whose pin is not resolved yet, and never throws", () => {
    empty = fs.mkdtempSync(path.join(os.tmpdir(), "friday-no-record-"));
    process.env["FRIDAY_ROOT"] = empty;
    pins.refreshResolved();
    expect(weights.bundlePinRows()).toEqual([]);
  });
});
