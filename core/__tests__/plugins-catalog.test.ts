/**
 * The plugins that ship with FRIDAY: which are on in a new FRIDAY and why, that every declared event and tool has its
 * code, that the ids of the small plugins of before still reach the one that does their work now, and that a private
 * copy of one works like the shipped one.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const plugins = require_(path.join(ROOT, "electron/plugins.cjs")) as Any;
const capabilities = require_(path.join(ROOT, "electron/capabilities.cjs")) as Any;
const permissions = require_(path.join(ROOT, "electron/plugin-permissions.cjs")) as Any;

const INSTALLED = path.join(ROOT, "plugins", "installed");
const manifests = fs
  .readdirSync(INSTALLED)
  .map((slug) => path.join(INSTALLED, slug, "plugin.json"))
  .filter((file) => fs.existsSync(file))
  .map((file) => ({
    dir: path.dirname(file),
    m: JSON.parse(fs.readFileSync(file, "utf8")) as Any,
  }));

/** What a new FRIDAY has on: nothing here sees the owner's own things or changes anything. */
const ON = [
  "backup-watcher",
  "battery-heat-guard",
  "bill-radar",
  "break-coach",
  "day-brief",
  "folder-watch",
  "friday-insight",
  "pc-health-guardian",
];

const temps: string[] = [];
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const workspace = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plugin-lib-"));
  temps.push(dir);
  return dir;
};

describe("shipped plugin catalog", () => {
  it("ships whole helpers, not stamps: each has a tool, a way out for its data, and code behind every word", () => {
    expect(manifests.length).toBeGreaterThanOrEqual(29);
    for (const { dir, m } of manifests) {
      expect(m.id, dir).toBe(path.basename(dir));
      expect(m.api, m.id).toBe(2);
      expect(m.tools.length, m.id).toBeGreaterThan(0);
      const names = [...m.tools, ...(m.commands ?? [])].map((door: Any) => door.name);
      expect(new Set(names).size, m.id).toBe(names.length);
      expect(
        names.some((name: string) => /export/.test(name)),
        m.id,
      ).toBe(true);
      expect(
        names.some((name: string) => /clear/.test(name)),
        m.id,
      ).toBe(true);
      const mod = require_(path.join(dir, m.entry)) as Record<string, unknown>;
      expect(typeof mod["register"], m.id).toBe("function");
      expect(typeof mod["selfTest"], m.id).toBe("function");
      for (const hook of m.hooks ?? []) {
        const name = typeof hook === "string" ? hook : hook.hook;
        expect(plugins.HOOKS, `${m.id} ${name}`).toContain(name);
        expect(typeof mod[name], `${m.id} ${name}`).toBe("function");
      }
    }
  });

  it("is on by itself only where nothing private is seen and nothing is changed", () => {
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const packs = items.filter((item: Any) => item.tree === "plugins");
    expect(packs.length).toBe(manifests.length);
    expect(
      packs
        .filter((item: Any) => item.enabled)
        .map((item: Any) => path.basename(item.id))
        .sort(),
    ).toEqual(ON);
    for (const { m } of manifests.filter((one) => one.m.enabled))
      expect(permissions.wantsYes(m.permissions), m.id).toBe(false);
  });

  it("answers to every id of before, in the list, for a switch and for a run", async () => {
    const roots = { appRoot: ROOT, workspaceRoot: workspace() };
    const old = manifests.flatMap(({ m }) =>
      (m.aliases ?? []).map((id: string) => [id, `plugins/installed/${m.id}`]),
    );
    expect(old).toHaveLength(107);
    expect(new Set(old.map(([id]) => id)).size).toBe(107);
    for (const [id, now] of old) {
      expect(fs.existsSync(path.join(ROOT, id!)), id).toBe(false);
      expect(
        plugins.resolveTool(roots, id!).toolkitId ?? plugins.setEnabled(roots, id, true).id,
        id,
      ).toBe(now);
    }
    // What was on before and is told so in the manifest is one of the old ids.
    for (const { m } of manifests)
      for (const id of m.replaces ?? []) expect(m.aliases, id).toContain(id);
    expect(plugins.setEnabled(roots, "plugins/installed/weekly-review", false)).toMatchObject({
      ok: true,
      id: "plugins/installed/friday-insight",
      enabled: false,
    });
    const row = plugins.list(roots).find((one: Any) => one.id.endsWith("/friday-insight"));
    expect(row).toMatchObject({ enabled: false, origin: "app" });
  });

  it("a private copy, switched on by the owner, counts like the shipped one", async () => {
    const root = workspace();
    const dest = path.join(root, "plugins", "installed", "friday-insight");
    fs.cpSync(path.join(INSTALLED, "friday-insight"), dest, { recursive: true });
    capabilities.invalidate();
    const dispatch = (payload: Any) =>
      plugins.dispatch({ workspaceRoot: root }, "on-turn-complete", payload);
    // Its own "enabled" word would not do.
    expect((await dispatch({ runId: "a", ms: 12, ok: true })).fired).toEqual([]);
    expect(plugins.setEnabled(root, "friday-insight", true).ok).toBe(true);
    expect((await dispatch({ runId: "a", ms: 12, ok: true })).fired).toMatchObject([{ ok: true }]);
    const state = JSON.parse(
      fs.readFileSync(path.join(root, "plugins", "data", "friday-insight", "state.json"), "utf8"),
    );
    expect((Object.values(state.days) as Any[])[0]).toMatchObject({ turns: 1, failed: 0 });
    expect(JSON.stringify(state)).not.toContain('"runId"');
  }, 60000);
});
