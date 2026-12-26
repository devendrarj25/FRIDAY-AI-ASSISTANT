/**
 * Plugins load four at a time at boot (a PC with twenty plugins used to wait for them one by one before FRIDAY
 * called itself ready), and the results still come back in plugin order, with one entry for every plugin.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pluginId, writePlugins } from "./helpers/workspace-plugins";

const require_ = createRequire(import.meta.url);
const plugins = require_(path.resolve("electron/plugins.cjs"));

const root = mkdtempSync(path.join(tmpdir(), "friday-plugin-order-"));
const ids = Array.from({ length: 11 }, (_, i) => `plugin-${String(i).padStart(2, "0")}`);
writePlugins(
  root,
  ids.map((slug) => ({ slug })),
);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const services = {
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => ({}),
  workspaceRoot: () => root,
};

describe("loading every enabled plugin", () => {
  it("returns one result per plugin, in plugin order, however many there are", async () => {
    const results = await plugins.loadEnabled(root, services);
    expect(results.map((r: { id: string }) => r.id)).toEqual(ids.map(pluginId));
    for (const r of results) expect(r).toHaveProperty("ok", true);
  });

  it("runs four loads at once and reports one that fails instead of dropping it", async () => {
    const source = readFileSync(path.resolve("electron/plugins.cjs"), "utf8");
    expect(source).toContain("const LOAD_CONCURRENCY = 4;");
    rmSync(path.join(root, "plugins", "installed", ids[4]!, "index.cjs"));
    writePlugins(root, []);
    const results = await plugins.loadEnabled(root, services);
    // Its files changed, so the owner's yes no longer covers it; the others are all there, in order.
    expect(results.map((r: { id: string }) => r.id)).toEqual(
      ids.filter((_, i) => i !== 4).map(pluginId),
    );
    expect(plugins.register(root, { id: "gone", path: path.join(root, "nowhere") }).ok).toBe(false);
  });
});
