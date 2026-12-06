/**
 * `FRIDAY_OFFLINE=1` is an offline run: the model download plans nothing and says why, so a PC that reaches the network
 * still downloads no model while the switch is on. CMD stores the value with the space before `&&` ("1 "): it is read trimmed.
 * No network: a throwaway FRIDAY root and a downloader that fails the test when it is called.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-offline-switch-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe("the offline switch stops every model download", () => {
  it("plans nothing when FRIDAY_OFFLINE is 1, also with the space CMD keeps before &&", () => {
    const dir = temp();
    expect(prefetch.prefetchPlan(dir, {}, "win32", {}).length).toBeGreaterThan(0);
    for (const value of ["1", "1 ", " 1"]) {
      expect(prefetch.prefetchPlan(dir, { FRIDAY_OFFLINE: value }, "win32", {}), value).toEqual([]);
    }
  });

  it("any other value keeps the plan (0 and empty are not offline)", () => {
    const dir = temp();
    for (const value of ["0", "", "no"]) {
      expect(
        prefetch.prefetchPlan(dir, { FRIDAY_OFFLINE: value }, "win32", {}).length,
        value,
      ).toBeGreaterThan(0);
    }
  });

  it("the run says the switch is the reason, downloads nothing and returns no row", async () => {
    const dir = temp();
    const lines: string[] = [];
    let downloads = 0;
    const rows = await prefetch.prefetch(dir, {
      env: { FRIDAY_OFFLINE: "1 " },
      log: (line: string) => lines.push(line),
      platform: "win32",
      download: async () => {
        downloads += 1;
        return { ok: true };
      },
    });
    expect(downloads).toBe(0);
    expect(rows).toEqual([]);
    const said = lines.join("\n");
    expect(said).toContain("[FRIDAY] model prefetch is off");
    expect(said).not.toMatch(/skipp/i);
    expect(said).toContain("FRIDAY_OFFLINE");
  });
});
