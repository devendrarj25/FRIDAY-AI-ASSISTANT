/**
 * FRIDAY knows every item she ever shipped by its fingerprint (electron/legacy-items.json, scripts/item-prints.cjs): an old
 * copy in the owner's folder is hers, in any version, and what he made or changed never is.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const legacy = require_("../../electron/legacy-items.cjs") as {
  printOf: (tree: string, dir: string) => string;
  wasShipped: (id: string, dir: string) => boolean;
  isLeftBehind: (id: string, dir: string, shippedDir?: string) => boolean;
  inFormerHome: (id: string) => boolean;
};
const prints = require_("../../scripts/item-prints.cjs") as {
  FILE: string;
  withItemsOfToday: (text: string, input: { root: string; files: string[] }) => string;
  withHistory: (text: string, refs: string[], input: { root: string }) => string;
};
const { trackedFiles } = require_("../../scripts/arrange-project.cjs") as {
  trackedFiles: () => string[] | null;
};
const { TREES } = require_("../../electron/friday-contract.cjs") as {
  TREES: Record<string, { names: string[] }>;
};
const EMPTY = JSON.stringify({
  skills: {},
  plugins: {},
  workflows: {},
  modules: {},
  shipped: {},
  off: [],
  onDemand: [],
});
const RELEASED = "v1.3.5.7";
const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, { cwd, maxBuffer: 512 * 1024 * 1024 });
const hasTag =
  fs.existsSync(path.join(ROOT, ".git")) &&
  git(ROOT, "cat-file", "-e", `${RELEASED}^{commit}`).status === 0;

let root = "";
beforeEach(() => {
  root = makeTemp("friday prints मेरा (1)");
});
afterEach(() => removeTemp(root));
const put = (rel: string, body: string) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};

/** The item folders below `dir`: the first folder with a manifest on each way down. */
function itemsIn(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const [tree = "", , name] = rel.split("/");
    const entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    if (name && entries.some((entry) => TREES[tree]?.names.includes(entry.name))) out.push(rel);
    else for (const entry of entries) if (entry.isDirectory()) walk(`${rel}/${entry.name}`);
  };
  for (const tree of Object.keys(TREES)) if (fs.existsSync(path.join(dir, tree))) walk(tree);
  return out;
}

describe("the record of every item FRIDAY shipped", () => {
  it.skipIf(!trackedFiles())("holds every item of today, so the next version knows them", () => {
    const now = fs.readFileSync(path.join(ROOT, prints.FILE), "utf8").replace(/\r\n/g, "\n");
    expect(prints.withItemsOfToday(now, { root: ROOT, files: trackedFiles() ?? [] })).toBe(now);
  });

  it.skipIf(!hasTag)("knows every item of the last release, wherever it lay", () => {
    const tar = git(
      ROOT,
      "archive",
      RELEASED,
      "agents",
      "skills",
      "tools",
      "modules",
      "plugins",
      "workflows",
    );
    expect(tar.status).toBe(0);
    expect(spawnSync("tar", ["-x"], { cwd: root, input: tar.stdout }).status).toBe(0);
    const items = itemsIn(root);
    expect(items.length).toBeGreaterThan(700);
    const strange = items.filter((id) => !legacy.wasShipped(id, path.join(root, id)));
    expect(strange).toEqual([]);
    // In the folders that are his today nothing of it counts as an item of his.
    const his = items.filter((id) => legacy.inFormerHome(id));
    expect(his.length).toBeGreaterThan(400);
    expect(his.filter((id) => !legacy.isLeftBehind(id, path.join(root, id)))).toEqual([]);
  });

  it("an item he changed or made is never hers, a plain copy with Windows line ends is", () => {
    const id = "skills/core/doc-writing-tools";
    const from = fs.existsSync(path.join(ROOT, id))
      ? id
      : itemsIn(ROOT).find((one) => one.startsWith("skills/core/"))!;
    fs.cpSync(path.join(ROOT, from), path.join(root, from), { recursive: true });
    for (const name of fs.readdirSync(path.join(root, from), { recursive: true }) as string[]) {
      const file = path.join(root, from, name);
      if (/\.(?:json|mjs|cjs|js|md|py)$/.test(name))
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"));
    }
    expect(legacy.wasShipped(from, path.join(root, from))).toBe(true);
    put(`${from}/mine.txt`, "his");
    expect(legacy.wasShipped(from, path.join(root, from))).toBe(false);
    put("skills/core/nobody-shipped-this/skill.json", JSON.stringify({ name: "x" }));
    expect(
      legacy.wasShipped(
        "skills/core/nobody-shipped-this",
        path.join(root, "skills/core/nobody-shipped-this"),
      ),
    ).toBe(false);
  });

  it("adds each version once and takes nothing out; an item no file list names is not written down", () => {
    put("tools/developer/hers/tool.json", JSON.stringify({ name: "hers" }));
    put("tools/developer/his/tool.json", JSON.stringify({ name: "his" }));
    const files = ["tools/developer/hers/tool.json"];
    const first = JSON.parse(prints.withItemsOfToday(EMPTY, { root, files }));
    expect(Object.keys(first.shipped["tools/developer"])).toEqual(["hers"]);
    expect(first.shipped["tools/developer"].hers).toMatch(/^~[0-9a-f]{16}$/);
    put("tools/developer/hers/tool.json", JSON.stringify({ name: "hers", version: "2" }));
    fs.utimesSync(path.join(root, files[0]!), new Date(), new Date(Date.now() + 5000));
    const text = prints.withItemsOfToday(JSON.stringify(first), { root, files });
    const second = JSON.parse(text);
    expect(second.shipped["tools/developer"].hers.split(" ")).toHaveLength(2);
    expect(second.shipped["tools/developer"].hers).toContain(first.shipped["tools/developer"].hers);
    expect(prints.withItemsOfToday(text, { root, files })).toBe(text);
  });

  it("reads every version out of a history", () => {
    git(root, "init", "-q");
    const commit = (n: string) => {
      put("plugins/installed/old/plugin.json", JSON.stringify({ name: "old", version: n }));
      put("plugins/installed/old/index.cjs", `module.exports = ${n};\n`);
      git(root, "add", "-A");
      const made = git(root, "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-qm", n);
      expect(made.status).toBe(0);
    };
    commit("1");
    commit("2");
    const out = JSON.parse(prints.withHistory(EMPTY, ["HEAD"], { root }));
    expect(out.plugins.old.split(" ")).toHaveLength(2);
    expect(out.plugins.old).toContain(
      `~${legacy.printOf("plugins", path.join(root, "plugins/installed/old"))}`,
    );
  });
});
