/**
 * The console probe reads what a console can draw (cursor movement, Unicode, colour depth, width, a person watching)
 * from the environment and the stream. Every case here uses fake environments and streams; no real console is read.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const { probe, defaultVtCheck } = require_("../../scripts/console-probe.cjs") as {
  probe: (
    env: Record<string, string>,
    stdout: Record<string, unknown>,
    hooks?: Record<string, unknown>,
  ) => { vt: boolean; unicode: boolean; colorDepth: number; columns: number; interactive: boolean };
  defaultVtCheck: (platform: string, release: string) => boolean;
};
const tty = (columns = 120) => ({ isTTY: true, columns });
const win = { platform: "win32" };

describe("console probe", () => {
  it("reads a real terminal as fully capable and takes the width from the stream", () => {
    const r = probe({ LANG: "en_US.UTF-8" }, tty(132), { platform: "linux" });
    expect(r).toMatchObject({ vt: true, unicode: true, interactive: true, columns: 132 });
    expect(r.colorDepth).toBeGreaterThanOrEqual(4);
  });

  it("NO_COLOR turns colour off, FORCE_COLOR turns it on even for a pipe", () => {
    expect(probe({ NO_COLOR: "1" }, tty(), { platform: "linux" }).colorDepth).toBe(0);
    const forced = probe({ FORCE_COLOR: "3" }, { isTTY: false }, { platform: "linux" });
    expect(forced.colorDepth).toBe(24);
    expect(forced.vt).toBe(true);
    expect(probe({ FORCE_COLOR: "0" }, { isTTY: false }, { platform: "linux" }).colorDepth).toBe(0);
  });

  it("CI means plain lines, a pipe is not interactive, a dumb terminal draws nothing", () => {
    expect(probe({ CI: "true" }, tty(), { platform: "linux" }).interactive).toBe(false);
    expect(probe({}, { isTTY: false }, { platform: "linux" }).interactive).toBe(false);
    const dumb = probe({ TERM: "dumb" }, tty(), { platform: "linux" });
    expect(dumb).toMatchObject({ vt: false, unicode: false, colorDepth: 0, interactive: false });
  });

  it("Windows Terminal, a terminal program and ConEmu are full terminals", () => {
    for (const env of [{ WT_SESSION: "x" }, { TERM_PROGRAM: "vscode" }, { ConEmuANSI: "ON" }]) {
      const r = probe(env, tty(), { ...win, vtCheck: () => false, codePage: () => 437 });
      expect(r).toMatchObject({ vt: true, unicode: true, interactive: true });
    }
  });

  it("an old Windows console falls back to ASCII, and the code page decides Unicode", () => {
    const old = probe({}, tty(), { ...win, vtCheck: () => false, codePage: () => 437 });
    expect(old).toMatchObject({ vt: false, unicode: false, colorDepth: 0, interactive: false });
    const modern = probe({}, tty(), { ...win, vtCheck: () => true, codePage: () => 437 });
    expect(modern).toMatchObject({ vt: true, unicode: false });
    const utf8 = probe({}, tty(), { ...win, vtCheck: () => true, codePage: () => 65_001 });
    expect(utf8.unicode).toBe(true);
  });

  it("FRIDAY_ASCII forces the plain bar and spinner, and a failing check never throws", () => {
    expect(probe({ FRIDAY_ASCII: "1", WT_SESSION: "x" }, tty(), win).unicode).toBe(false);
    const broken = probe({}, tty(), {
      ...win,
      vtCheck: () => {
        throw new Error("no console");
      },
      codePage: () => {
        throw new Error("no console");
      },
    });
    expect(broken).toMatchObject({ vt: false, unicode: false });
  });

  it("knows which Windows builds have virtual terminal processing", () => {
    expect(defaultVtCheck("win32", "10.0.19045")).toBe(true);
    expect(defaultVtCheck("win32", "6.1.7601")).toBe(false);
    expect(defaultVtCheck("linux", "6.1.0")).toBe(true);
  });
});
