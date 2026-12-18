/**
 * The Models page is a route plus the blocks under src/components/friday/models.
 * Tests that pin literal source text read the whole set through these helpers,
 * so a control can move between those files without a test losing its pin.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ROUTE = "src/routes/models.tsx";
const BLOCKS = "src/components/friday/models";

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(path.join(ROOT, dir)).sort()) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
}

/** Repo-relative paths of the route and every Models block file. */
export function modelsFiles(): string[] {
  const out: string[] = [ROUTE];
  walk(BLOCKS, out);
  return out;
}

/** The route and every block file as one string. */
export function modelsSource(): string {
  return modelsFiles()
    .map((file) => readFileSync(path.join(ROOT, file), "utf8"))
    .join("\n");
}
