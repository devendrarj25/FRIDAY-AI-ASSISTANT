/**
 * The Tools page as one text: the route, the files only tools have (src/components/friday/tools) and the shared page kit
 * it is built on (src/components/friday/capability), so a test that pins what the page contains does not depend on which
 * of its files holds it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const TOOLS_PARTS = join("src", "components", "friday", "tools");
export const KIT_PARTS = join("src", "components", "friday", "capability");

export function toolsPageSource(root = process.cwd()): string {
  const parts = [TOOLS_PARTS, KIT_PARTS].flatMap((folder) =>
    readdirSync(join(root, folder))
      .filter((name) => /\.tsx?$/.test(name))
      .sort()
      .map((name) => join(folder, name)),
  );
  return [join("src", "routes", "tools.tsx"), ...parts]
    .map((file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}
