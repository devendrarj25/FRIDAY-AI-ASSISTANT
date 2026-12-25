/**
 * The screen recorder toolkit's indicator (electron/screen-vision.cjs setRecording): a recording counts as a capture for
 * the honest "capture active" indicator, is refused while screen vision is off, and is kept in memory only.
 * A temp FRIDAY folder; no Electron.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const vision = require_("../../electron/screen-vision.cjs") as {
  setRoot: (root: string) => string;
  setState: (patch: Record<string, unknown>) => Record<string, unknown>;
  getState: () => Record<string, unknown>;
  setRecording: (on: boolean) => boolean;
};
const temp = mkdtempSync(path.join(tmpdir(), "friday-vision-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe("screen vision's recording indicator", () => {
  it("is refused while screen vision is off, and counts as a capture when on", () => {
    vision.setRoot(temp);
    vision.setState({ enabled: false });
    expect(vision.setRecording(true)).toBe(false);
    expect(vision.getState()["recording"]).toBe(false);
    vision.setState({ enabled: true });
    const before = Number(vision.getState()["captures"]) || 0;
    expect(vision.setRecording(true)).toBe(true);
    const on = vision.getState();
    expect(on["recording"]).toBe(true);
    expect(on["captures"]).toBe(before + 1);
    expect(on["lastCaptureAt"]).toBe(on["recordingSince"]);
    expect(vision.setRecording(false)).toBe(true);
    expect(vision.getState()["recording"]).toBe(false);
  });
});
