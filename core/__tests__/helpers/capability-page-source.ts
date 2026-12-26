/**
 * One capability page as one text: its route, the files only its kind has (src/components/friday/<kind>) and, when the
 * route is built on it, the shared page kit (src/components/friday/capability). A pin on what a page contains then holds
 * wherever that part lives.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const CAPABILITY_PAGES = [
  "skills",
  "agents",
  "modules",
  "plugins",
  "tools",
  "workflows",
] as const;
export type CapabilityPageKind = (typeof CAPABILITY_PAGES)[number];

const text = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

export function capabilityPage(kind: CapabilityPageKind, root = process.cwd()) {
  const route = text(join(root, "src", "routes", `${kind}.tsx`));
  const partsOf = (folder: string) => {
    const dir = join(root, "src", "components", "friday", folder);
    return existsSync(dir)
      ? readdirSync(dir)
          .filter((name) => /\.tsx?$/.test(name))
          .sort()
          .map((name) => text(join(dir, name)))
      : [];
  };
  const own = [route, ...partsOf(kind)].join("\n");
  /** The route only configures the shared page, which reads the list of exactly this kind. */
  const onKit =
    /from "@\/components\/friday\/capability\/CapabilityPage"/.test(route) &&
    route.includes("<CapabilityPage") &&
    own.includes(`kind: "${kind}"`);
  return { route, onKit, source: [own, ...(onKit ? partsOf("capability") : [])].join("\n") };
}
