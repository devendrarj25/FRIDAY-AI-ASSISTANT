/**
 * A plugin that took older ones over: the switch the owner had set for an old id counts for the new one until he says
 * something about it, and a shipped plugin that only reads through FRIDAY's own tools needs no question, while an added
 * one with the same words does.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeReleased } from "./helpers/released";
import { pluginId, writePlugin } from "./helpers/workspace-plugins";

type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const plugins = require_(path.join(ROOT, "electron/plugins.cjs")) as Any;
const capabilities = require_(path.join(ROOT, "electron/capabilities.cjs")) as Any;

const temps: string[] = [];
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  for (const dir of temps.splice(0)) await removeReleased(dir);
});
function workspace(record: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-takeover-"));
  temps.push(root);
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "capabilities.json"), JSON.stringify(record));
  capabilities.invalidate();
  return { appRoot: ROOT, workspaceRoot: root };
}
const isOn = (roots: Any, slug: string) =>
  capabilities.list(roots).items.find((item: Any) => item.id === `plugins/core/${slug}`).enabled;
const off = (slugs: string[]) =>
  Object.fromEntries(slugs.map((slug) => [slug.includes("/") ? slug : pluginId(slug), false]));

describe("the owner's switches of the plugins of before", () => {
  const replaces = JSON.parse(
    fs.readFileSync(path.join(ROOT, "plugins/core/friday-insight/plugin.json"), "utf8"),
  ).replaces as string[];

  it("one that was on switches the new one on, also when the switch was parked", () => {
    expect(isOn(workspace(), "commit-secret-guard")).toBe(false);
    expect(isOn(workspace({ [pluginId("secret-leak-radar")]: true }), "commit-secret-guard")).toBe(
      true,
    );
    const parked = { schema: 2, prunedToggles: { [pluginId("git-head-stamp")]: true } };
    expect(isOn(workspace(parked), "project-resume")).toBe(true);
  });

  it("it is off only when he had switched off everything that was on, and his new word wins", () => {
    expect(replaces.length).toBe(15);
    expect(isOn(workspace(off(["weekly-review"])), "friday-insight")).toBe(true);
    expect(isOn(workspace(off(replaces)), "friday-insight")).toBe(false);
    const roots = workspace({ schema: 2, prunedToggles: off(replaces) });
    expect(isOn(roots, "friday-insight")).toBe(false);
    expect(plugins.setEnabled(roots, "weekly-review", true).ok).toBe(true);
    expect(isOn(roots, "friday-insight")).toBe(true);
  });
});

describe("the question before a plugin works", () => {
  const rows = (roots: Any) =>
    new Map<string, Any>(plugins.list(roots).map((row: Any) => [row.id.split("/").pop(), row]));

  it("is not asked for a shipped one that only reads, so what is on in a new FRIDAY works", () => {
    const listed = rows(workspace());
    for (const slug of ["day-brief", "battery-heat-guard", "bill-radar", "friday-insight"])
      expect(listed.get(slug), slug).toMatchObject({
        enabled: true,
        granted: true,
        needsGrant: false,
      });
    // What sees private things or changes something still waits for his yes.
    for (const slug of ["clipboard-brain", "focus-guard", "smart-paste", "download-sorter"])
      expect(listed.get(slug), slug).toMatchObject({ needsGrant: true });
    expect(plugins.grantRequest(workspace(), pluginId("smart-paste")).uses).toHaveLength(4);
    // A card made of the owner's own lists is marked, so its words never go into a prompt.
    const roots = workspace();
    const data = path.join(roots.workspaceRoot, "plugins", "data", "day-brief");
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(
      path.join(data, "insight.json"),
      '{"level":"warn","title":"Your day","text":"x"}',
    );
    expect(plugins.insights(roots)[0]).toMatchObject({ private: true });
  });

  it("does not keep FRIDAY's own silent that also may change something: it hears its times, and the change waits", async () => {
    const roots = workspace();
    const slug = "pc-health-guardian";
    expect(rows(roots).get(slug)).toMatchObject({ enabled: true, needsGrant: true });
    const used: { id: string; granted: unknown }[] = [];
    const services = {
      log: () => {},
      emit: () => {},
      on: () => () => {},
      isHalted: () => false,
      workspaceRoot: () => roots.workspaceRoot,
      broker: {
        runTool: async (id: string, _args: unknown, how: Any) => {
          used.push({ id, granted: how.granted });
          return { ok: false, offline: true, error: "not here" };
        },
        quiet: () => null,
        notify: () => true,
      },
    };
    const hear = (id: string, hook: string, payload: object) =>
      plugins.dispatch(roots, hook, payload, { pluginId: pluginId(id), services });
    const own = await hear(slug, "on-schedule", { id: "daily", at: Date.now() });
    expect(own.fired[0], JSON.stringify(own)).toMatchObject({ ok: true });
    expect(used.length).toBeGreaterThan(0);
    expect(used.every((call) => call.granted === false)).toBe(true);
    // One that sees private things stays silent until his yes.
    expect(plugins.setEnabled(roots, "privacy-guard", true).ok).toBe(true);
    const guard = await hear("privacy-guard", "on-clipboard", { text: "x", at: Date.now() });
    expect(guard.fired[0]).toMatchObject({ denied: true, needsGrant: true });
  }, 60_000);

  it("is asked for an added one with the same words", () => {
    const roots = workspace();
    writePlugin(roots.workspaceRoot, {
      slug: "battery-look",
      manifest: {
        permissions: ["notify", "tools"],
        uses: ["tools/system/windows-settings#battery"],
        tools: ["ping"],
      },
    });
    expect(rows(roots).get("battery-look")).toMatchObject({ granted: false, needsGrant: true });
  });
});
