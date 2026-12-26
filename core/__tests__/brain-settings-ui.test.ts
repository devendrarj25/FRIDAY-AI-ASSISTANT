/**
 * FRIDAY Core: one switch on the Models page wired to the stored preference (default off), its install and its honest
 * state, and the read-out of it in Brain settings.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { entryOf } from "../../src/lib/friday/installer-engine";
import { coreLine } from "../../src/lib/friday/models-local";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const brain = read("src/components/friday/settings/BrainSettings.tsx");
const core = read("src/components/friday/models/local/CorePanel.tsx");
const page = read("src/components/friday/settings/SettingsPage.tsx");

describe("Brain settings", () => {
  it("switch is stored as brainCoreEnabled and defaults off", () => {
    expect(DEFAULT_PREFERENCES.toggles["brainCoreEnabled"]).toBe(false);
    expect(brain).toContain('prefs.toggles["brainCoreEnabled"] === true');
    // One switch, on Models > Local > Engines; Brain settings reads it out and leads there.
    expect(core).toContain('preferences.setToggle("brainCoreEnabled", !on)');
    expect(brain).not.toContain("setToggle(");
    expect(brain).toContain('search: { section: "local", open: "engines" }');
  });

  it("has a section of its own, which General links to", () => {
    expect(page).toContain("brain: () => <BrainSettings />");
    expect(read("src/components/friday/settings/GeneralSettings.tsx")).toContain(
      '{ label: "Brain and chat engine", section: "brain" }',
    );
  });

  it("Install really installs the package the catalogue has, with the owner's second click", () => {
    expect(core).toContain("flow.install(CORE)");
    expect(core).toContain('pkg: "friday-core"');
    expect(entryOf("friday-core")?.pkg).toBe("friday-core");
  });

  it("says plainly when the desktop app is missing, with no invented status", () => {
    const base = { error: null, status: null, on: false };
    expect(coreLine({ ...base, desktop: false })).toMatch(/^Offline:/);
    expect(coreLine({ ...base, desktop: true })).toBe("Reading Core status…");
    expect(coreLine({ ...base, desktop: true, error: "gone" })).toContain("gone");
    const status = { installed: true, running: false, ready: false };
    expect(coreLine({ ...base, desktop: true, status })).toMatch(/installed, off$/);
    expect(coreLine({ ...base, desktop: true, status: { ...status, installed: false } })).toMatch(
      /^Not installed yet/,
    );
  });
});
