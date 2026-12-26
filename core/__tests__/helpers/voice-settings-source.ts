/**
 * The source of Settings > Voice as one string: the entry file and every file of the voice/ folder. Tests that pin a
 * handler, a label or a wiring read this, so splitting the page into tabs never weakens them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const base = resolve(import.meta.dirname, "../../../src/components/friday/settings");

export const voiceSettingsFiles = (): string[] => [
  "VoiceSettings.tsx",
  ...readdirSync(resolve(base, "voice"))
    .filter((name) => /\.tsx?$/.test(name))
    .sort()
    .map((name) => `voice/${name}`),
];

export const voiceSettingsSource = (): string =>
  voiceSettingsFiles()
    .map((name) => readFileSync(resolve(base, name), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
