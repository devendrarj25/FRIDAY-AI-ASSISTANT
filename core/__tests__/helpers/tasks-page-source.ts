/** Everything the Tasks page is made of, as one text: the route and its parts in src/components/friday/tasks/. */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");

export function tasksPageSource(): string {
  const dir = path.join(ROOT, "src/components/friday/tasks");
  return [
    path.join(ROOT, "src/routes/tasks.tsx"),
    ...fs
      .readdirSync(dir)
      .sort()
      .map((name) => path.join(dir, name)),
  ]
    .map((file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}
