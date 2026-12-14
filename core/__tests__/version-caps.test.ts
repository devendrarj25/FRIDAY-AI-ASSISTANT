/**
 * config/version-caps.json: the Electron cap names the real reason. Electron 46 is published as alpha AND beta builds
 * only; the npm `latest` tag stays on the stable 45.x line. The lift condition (a stable major above 45 on `latest`)
 * is what scripts/cap-watch.cjs checks, so the wording must not claim "alpha only" while a beta exists. Offline: the
 * file is read, no registry is called.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
type Cap = {
  id: string;
  heldBack: string;
  reason: string;
  source: string[];
  change: string;
  lift: Record<string, unknown>;
};
const caps = (JSON.parse(read("config/version-caps.json")) as { caps: Cap[] }).caps;
const electron = caps.find((cap) => cap.id === "electron-below-46");

describe("the electron-below-46 cap", () => {
  it("exists, with the machine-checked lift on the npm latest tag", () => {
    expect(electron).toBeDefined();
    expect(electron?.lift).toEqual({
      kind: "npm-latest-major-above",
      package: "electron",
      major: 45,
    });
    expect(electron?.source).toContain("https://registry.npmjs.org/electron");
  });

  it("says Electron 46 is published only as alpha and beta, and that latest is the stable 45.x line", () => {
    const reason = electron?.reason ?? "";
    expect(reason).toMatch(/46/);
    expect(reason).toMatch(/alpha/i);
    expect(reason).toMatch(/beta/i);
    expect(reason).toMatch(/latest/);
    expect(reason).toMatch(/stable/);
    expect(reason).not.toMatch(/only as alpha\b(?! and beta)/i);
  });

  it("holds the line the toolchain floor sits on", () => {
    const floor = JSON.parse(read("config/toolchain-versions.json")) as { electronMinimum: string };
    expect(floor.electronMinimum.split(".")[0]).toBe("45");
    expect(electron?.heldBack).toContain(`electronMinimum ${floor.electronMinimum}`);
  });
});
