/**
 * The source of the Settings > Updates section as one string: the entry file and every file of the updates/ folder.
 * Tests that pin a handler, a label or a wiring read this, so splitting the page into focused files never weakens them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const base = () => resolve(process.cwd(), "src/components/friday/settings");

export const updatesFiles = (): string[] =>
  readdirSync(resolve(base(), "updates"))
    .filter((name) => /\.(tsx?|ts)$/.test(name))
    .sort()
    .map((name) => `updates/${name}`);

export const updatesSource = (): string =>
  ["GithubUpdates.tsx", ...updatesFiles()]
    .map((name) => readFileSync(resolve(base(), name), "utf8"))
    .join("\n");
