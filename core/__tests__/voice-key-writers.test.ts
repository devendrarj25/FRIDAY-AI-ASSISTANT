/**
 * Every voice preference key has a visible writer on the Settings pages, or is documented as internal. The table lives
 * in `voice-settings-model.ts`; this checks it against the real defaults and the real files, so a new key cannot ship
 * without a place to change it, and a label cannot be renamed away from the key it controls.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { VOICE_KEY_WRITERS } from "../../src/components/friday/settings/voice-settings-model";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";

const root = resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");

describe("voice preference keys", () => {
  const keys = Object.keys(DEFAULT_PREFERENCES.voice);

  it("every stored key is in the table and every table row is a stored key", () => {
    expect(Object.keys(VOICE_KEY_WRITERS).sort()).toEqual([...keys].sort());
  });

  it("internal keys say why", () => {
    for (const [key, writer] of Object.entries(VOICE_KEY_WRITERS)) {
      if ("internal" in writer) expect(writer.internal.length, key).toBeGreaterThan(10);
    }
  });

  it("a visible writer's files hold the key and the label the owner sees", () => {
    const problems: string[] = [];
    for (const [key, writer] of Object.entries(VOICE_KEY_WRITERS)) {
      if ("internal" in writer) continue;
      const text = writer.files.map(read).join("\n");
      if (!new RegExp(`\\b${key}\\b`).test(text)) problems.push(`${key}: no file writes the key`);
      if (!text.includes(writer.label)) problems.push(`${key}: label "${writer.label}" not found`);
    }
    expect(problems).toEqual([]);
  });
});
