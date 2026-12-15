/**
 * The edge-tts privacy gate reads the newest in-memory preferences (injected from the main process), because the
 * saved file lags a moment behind the write queue. No network, no Python, no real preferences file.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const neural = require_("../../electron/neural-voice.cjs");
const paths = require_("../../electron/friday-paths.cjs");

const never = () => {
  throw new Error("must not run");
};

/** Make the preferences file read as `body` (a string), or as missing when null. */
function fileSays(body: string | null) {
  const original = fs.readFileSync;
  const target = paths.preferencesFile();
  return vi.spyOn(fs, "readFileSync").mockImplementation(((file: unknown, ...rest: unknown[]) => {
    if (file === target) {
      if (body === null) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return body;
    }
    return (original as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);
}

afterEach(() => {
  neural.setPreferencesReader(null);
  vi.restoreAllMocks();
});

describe("edge-tts gate reads the newest preferences", () => {
  const stale = JSON.stringify({ voice: { privacyMode: false } });

  it("a stale file with privacy off loses to the in-memory copy with privacy on", async () => {
    fileSays(stale);
    expect(neural.edgeRefusal()).toBeNull();
    neural.setPreferencesReader(() => ({ voice: { privacyMode: true } }));
    expect(neural.edgeRefusal()).toMatchObject({ error: "Keep speech on this PC is on" });
    const out = await neural.speakCloud(
      { text: "Good morning", voice: "en-IN-NeerjaNeural" },
      { runner: never, statusOf: never, python: never },
    );
    expect(out).toMatchObject({ ok: false, refused: true });
  });

  it("the Local speaker mode in memory closes the cloud too", () => {
    fileSays(stale);
    neural.setPreferencesReader(() => ({ voice: { speakerMode: "local" } }));
    expect(neural.edgeRefusal()).toMatchObject({ error: "voice mode is Local" });
  });

  it("falls back to the file only when no in-memory copy has arrived", () => {
    fileSays(JSON.stringify({ voice: { privacyMode: true } }));
    neural.setPreferencesReader(() => null);
    expect(neural.edgeRefusal()).toMatchObject({ error: "Keep speech on this PC is on" });
    fileSays(null);
    expect(neural.readVoicePrefs()).toEqual({});
  });

  it("a copy with no voice section is the defaults, not the stale file", () => {
    fileSays(JSON.stringify({ voice: { privacyMode: true } }));
    neural.setPreferencesReader(() => ({ toggles: {} }));
    expect(neural.edgeRefusal()).toBeNull();
  });

  it("fails closed when the accessor throws or hands back something unreadable", () => {
    fileSays(stale);
    neural.setPreferencesReader(() => {
      throw new Error("not ready");
    });
    expect(neural.edgeRefusal()).toMatchObject({ error: "voice settings could not be read" });
    neural.setPreferencesReader(() => "garbage");
    expect(neural.edgeRefusal()).toMatchObject({ error: "voice settings could not be read" });
    neural.setPreferencesReader(() => ({ voice: [] }));
    expect(neural.edgeRefusal()).toMatchObject({ error: "voice settings could not be read" });
  });

  it("main.cjs wires only the small accessor", () => {
    const main = fs.readFileSync(new URL("../../electron/main.cjs", import.meta.url), "utf8");
    expect(main).toMatch(
      /loadHooks\.afterLoad\("neural-voice", \(engine\) =>\s*engine\.setPreferencesReader\(\(\) => latestPreferences\)/,
    );
  });
});
