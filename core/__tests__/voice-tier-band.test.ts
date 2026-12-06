/**
 * The speech size of a CPU-only PC by total RAM (no tiny or base band: 16 GB is the floor): the setup budget (electron/voice-weights.cjs budgetFor), the
 * tier ladder (voice-session.ts applySttTier) and the kernel (kernel/stt.py select_model, kernel/tests/
 * test_stt_vram_select.py) read one table, so setup fetches the size the kernel loads.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { applySttTier } from "../../src/lib/friday/voice-session";
import { budgetFor as tsBudgetFor } from "../../src/lib/friday/voice-engine/hardware-profile";

const root = path.resolve(__dirname, "..", "..");
const weights = createRequire(import.meta.url)("../../electron/voice-weights.cjs");
const rows: { ramGb: number; size: string }[] = JSON.parse(
  readFileSync(path.join(root, "kernel/tests/fixtures/stt_ram_band.json"), "utf8"),
).rows;

describe("the CPU speech size by RAM", () => {
  it("the shared table has rows below and at the floor, all small (memory is not a speech band)", () => {
    expect(rows.some((r) => r.ramGb < 8)).toBe(true);
    expect(rows.some((r) => r.ramGb > 15)).toBe(true);
    expect(new Set(rows.map((r) => r.size))).toEqual(new Set(["small"]));
  });

  for (const row of rows) {
    it(`${row.ramGb} GB listens with ${row.size}`, () => {
      const plan = weights.budgetForProbe({
        totalRamGb: row.ramGb,
        freeRamGb: row.ramGb / 2,
        cpuThreads: 8,
        platform: "win32",
        gpu: { name: "", vramGb: 0 },
      });
      expect(plan.sttSize).toBe(row.size);
      expect(
        tsBudgetFor(row.ramGb, row.ramGb / 2, 0, { name: "", vramGb: 0 }, { cpuThreads: 8 })
          .sttSize,
      ).toBe(row.size);
      expect(applySttTier({ auto: true, ramGb: row.ramGb, gpu: false, battery: false })).toBe(
        row.size,
      );
    });
  }
});
