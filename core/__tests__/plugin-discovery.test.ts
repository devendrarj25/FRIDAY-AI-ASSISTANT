import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const plugins = require(path.resolve("electron/plugins.cjs"));

const root = mkdtempSync(path.join(tmpdir(), "friday-plugins-"));
const dir = path.join(root, "plugins");

const folder = (...parts: string[]) => {
  const target = path.join(dir, ...parts);
  mkdirSync(target, { recursive: true });
  return target;
};

// Organisational folders that ship with the workspace layout — no manifests.
for (const name of ["disabled", "installed", "manifests", "marketplace", "sandbox", "updates"]) {
  folder(name);
}
// One real top-level plugin and one installed inside a container folder.
writeFileSync(
  path.join(folder("hello-world"), "manifest.json"),
  JSON.stringify({ id: "hello-world", name: "Hello World", version: "1.0.0" }),
);
writeFileSync(
  path.join(folder("installed", "notes-sync"), "plugin.json"),
  JSON.stringify({ id: "notes-sync", name: "Notes Sync", version: "0.2.0" }),
);
writeFileSync(
  path.join(folder("installed", "notes-sync"), "index.cjs"),
  "module.exports = { register(ctx) { ctx.tools.register('ping', () => 1); } };",
);

afterAll(() => rmSync(root, { recursive: true, force: true }));

const services = {
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => ({}),
  workspaceRoot: () => root,
};

describe("workspace plugin discovery", () => {
  it("never treats organisational folders as plugins", () => {
    const ids = plugins.list(root).map((p: { id: string }) => p.id);
    expect(ids).not.toContain("disabled");
    expect(ids).not.toContain("installed");
    expect(ids).not.toContain("manifests");
    expect(ids).not.toContain("marketplace");
  });

  it("moves a plugin an old FRIDAY kept at the top level to where the list and the checks are", async () => {
    const results = await plugins.loadEnabled(root, services);
    expect(existsSync(path.join(dir, "hello-world"))).toBe(false);
    expect(existsSync(path.join(dir, "installed", "hello-world", "manifest.json"))).toBe(true);
    const rows = plugins.list(root) as { id: string; enabled: boolean; path: string }[];
    expect(rows.map((row) => row.id)).toEqual([
      "plugins/installed/hello-world",
      "plugins/installed/notes-sync",
    ]);
    // Nobody tested either of them, so neither runs, whatever its own file says.
    expect(rows.map((row) => row.enabled)).toEqual([false, false]);
    expect(results).toEqual([]);
    expect(rows[1]!.path).toContain(path.join("installed", "notes-sync"));
  });

  it("says why a folder nobody tested does not run", async () => {
    const answer = await plugins.invoke(root, "notes-sync", "ping", {}, services);
    expect(answer.ok).toBe(false);
    expect(answer.error).toMatch(/test/i);
  });
});
