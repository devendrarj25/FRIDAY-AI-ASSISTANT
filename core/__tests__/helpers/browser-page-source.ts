/** The source of the FRIDAY Browser page as one text: the route and its parts under components/friday/browser. */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export function browserPageSource(): string {
  const folder = resolve(process.cwd(), "src/components/friday/browser");
  return [
    resolve(process.cwd(), "src/routes/browser.tsx"),
    ...readdirSync(folder)
      .sort()
      .map((file) => join(folder, file)),
  ]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}
