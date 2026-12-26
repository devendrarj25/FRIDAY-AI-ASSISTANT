/** A page as one text: its route and every part of its folder under src/components/friday. */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");

export function pageSource(route: string, folder: string): string {
  const dir = path.join(ROOT, "src/components/friday", folder);
  return [
    path.join(ROOT, `src/routes/${route}.tsx`),
    ...fs
      .readdirSync(dir)
      .filter((name) => /\.tsx?$/.test(name))
      .sort()
      .map((name) => path.join(dir, name)),
  ]
    .map((file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}
