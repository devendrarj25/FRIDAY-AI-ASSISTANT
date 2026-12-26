/**
 * The Install Manager is a route plus the parts under src/components/friday/install. Tests that pin source text read the
 * whole set through this helper, so a control can move between those files without a test losing its pin.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const PARTS = "src/components/friday/install";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");

/** Repo-relative paths of the route and every part of the page. */
export const installPageFiles = (): string[] => [
  "src/routes/install-manager.tsx",
  ...readdirSync(path.join(ROOT, PARTS))
    .filter((name) => /\.tsx?$/.test(name))
    .sort()
    .map((name) => `${PARTS}/${name}`),
];

/** The route and every part as one string. */
export const installPageSource = (): string => installPageFiles().map(read).join("\n");

/** One part of the page ("InstallQueue.tsx"). */
export const installPart = (name: string): string => read(`${PARTS}/${name}`);
