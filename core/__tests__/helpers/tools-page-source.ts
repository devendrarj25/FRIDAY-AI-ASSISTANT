/**
 * The Tools page as one text: the route and every file it is built from (src/components/friday/tools), so a test that
 * pins what the page contains does not depend on which of its files holds it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const TOOLS_PARTS = join("src", "components", "friday", "tools");

export function toolsPageSource(root = process.cwd()): string {
  const parts = readdirSync(join(root, TOOLS_PARTS))
    .filter((name) => /\.tsx?$/.test(name))
    .sort()
    .map((name) => join(TOOLS_PARTS, name));
  return [join("src", "routes", "tools.tsx"), ...parts]
    .map((file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}
