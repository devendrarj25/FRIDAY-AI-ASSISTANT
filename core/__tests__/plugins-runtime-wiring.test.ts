/**
 * Plugins page Enable / Test selected / boot must use the same roots as
 * capability discovery. Enable is capabilities.json (shipped packs stay in
 * appRoot). Hook data from those packs writes into the workspace, not the
 * install folder. Test selected dispatches one pluginId, not every pack.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { removeReleased } from "./helpers/released";
import { writePlugin } from "./helpers/workspace-plugins";

const require = createRequire(import.meta.url);
const plugins = require("../../electron/plugins.cjs") as {
  /** Ends every worker and waits for it. */
  stopAll: (why: string) => Promise<unknown>;
  list: (root: unknown) => {
    id: string;
    enabled: boolean;
    path: string;
    origin?: string;
    github?: string | null;
    latest?: string | null;
    version?: string | null;
    updateAvailable?: boolean;
  }[];
  dispatch: (
    roots: { appRoot?: string | null; workspaceRoot?: string | null },
    hook: string,
    payload?: Record<string, unknown>,
    options?: { allowDisabled?: boolean; pluginId?: string },
  ) => Promise<{
    ok: boolean;
    fired?: { ok: boolean; id: string; error?: string }[];
    error?: string;
  }>;
  setEnabled: (
    roots: { appRoot?: string | null; workspaceRoot?: string | null } | string,
    id: string,
    enabled: boolean,
  ) => { ok: boolean; error?: string };
  dataDirFor: (pluginDir: string, pluginId: string, workspaceRoot?: string | null) => string;
  checkUpdates: (
    root: unknown,
    options?: { lookup?: (repo: string) => Promise<string | null> },
  ) => Promise<{
    ok: boolean;
    plugins: {
      id: string;
      github?: string | null;
      latest?: string | null;
      version?: string | null;
      updateAvailable?: boolean;
    }[];
    updates: { id: string }[];
  }>;
};
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: { id: string; tree: string; enabled: boolean }[];
  };
  setEnabled: (roots: { workspaceRoot: string }, id: string, enabled: boolean) => { ok: boolean };
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plugin-wire-"));
  temps.push(dir);
  return dir;
};
afterEach(async () => {
  await plugins.stopAll("test");
  for (const dir of temps.splice(0)) await removeReleased(dir);
});

const APP = process.cwd();
const INSIGHT = "plugins/core/friday-insight";
/** The requests FRIDAY Insight has counted in this file. */
const counted = (file: string) =>
  Object.values(
    (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, { turns: number }> }).days,
  ).reduce((sum, day) => sum + day.turns, 0);

describe("plugins runtime wiring", () => {
  it("lists shipped packs from appRoot and Enable is capabilities.json", () => {
    const workspaceRoot = temp();
    const listed = plugins.list({ appRoot: APP, workspaceRoot });
    expect(listed.length).toBeGreaterThanOrEqual(29);
    const pack = listed.find((item) => item.id === "plugins/core/friday-insight");
    expect(pack).toBeDefined();
    expect(pack?.enabled).toBe(true);
    expect(plugins.setEnabled({ appRoot: APP, workspaceRoot }, INSIGHT, false).ok).toBe(true);
    expect(
      plugins.list({ appRoot: APP, workspaceRoot }).find((item) => item.id === INSIGHT)?.enabled,
    ).toBe(false);
    expect(
      plugins.setEnabled({ appRoot: APP, workspaceRoot }, "plugins/core/friday-insight", true).ok,
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(workspaceRoot, "plugins", "installed", "friday-insight", "index.cjs"),
      ),
    ).toBe(false);
    const after = plugins.list({ appRoot: APP, workspaceRoot });
    const switched = after.find((item) => item.id === "plugins/core/friday-insight");
    expect(switched?.enabled).toBe(true);
    // It stays the shipped one: still from the app, so the next version of FRIDAY reaches it.
    expect(switched?.origin).toBe("app");
    expect(fs.existsSync(path.join(APP, "plugins", "core", "friday-insight", "plugin.json"))).toBe(
      true,
    );
    const manifest = JSON.parse(
      fs.readFileSync(path.join(APP, "plugins", "core", "friday-insight", "plugin.json"), "utf8"),
    ) as { enabled?: boolean };
    // His switch is in config/capabilities.json, never in the shipped file.
    expect(manifest.enabled).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(workspaceRoot, "config", "capabilities.json"), "utf8")),
    ).toMatchObject({ [INSIGHT]: true });
  });

  it("an enabled shipped pack runs from the app folder and writes only into the workspace", async () => {
    const workspaceRoot = temp();
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, "plugins/core/friday-insight", true);
    const copyData = path.join(workspaceRoot, "plugins", "data", "friday-insight", "state.json");
    const appData = path.join(APP, "plugins", "core", "friday-insight", "data");
    const before = fs.existsSync(path.join(appData, "state.json"))
      ? fs.readFileSync(path.join(appData, "state.json"), "utf8")
      : "";
    const result = await plugins.dispatch({ appRoot: APP, workspaceRoot }, "on-turn-complete", {
      runId: "wire-enable",
      ms: 12,
      ok: true,
    });
    expect(
      result.fired?.some((row) => row.ok && row.id.includes("friday-insight")),
      String(result.error),
    ).toBe(true);
    expect(fs.existsSync(copyData)).toBe(true);
    expect(counted(copyData)).toBe(1);
    expect(
      fs.existsSync(
        path.join(workspaceRoot, "plugins", "installed", "friday-insight", "data", "state.json"),
      ),
    ).toBe(false);
    const after = fs.existsSync(path.join(appData, "state.json"))
      ? fs.readFileSync(path.join(appData, "state.json"), "utf8")
      : "";
    expect(after).toBe(before);
  }, 60000);

  it("Test selected pluginId fires only that pack even with allowDisabled", async () => {
    const workspaceRoot = temp();
    for (const slug of ["alpha-hook", "beta-hook"])
      writePlugin(workspaceRoot, {
        slug,
        manifest: { hooks: ["on-turn-complete"] },
        code: `module.exports = {
          "on-turn-complete": async function (payload, ctx) {
            ctx.fs.writeFile("hit.txt", String(payload.runId || ""));
            return { ok: true };
          },
        };`,
      });
    for (const slug of ["alpha-hook", "beta-hook"])
      expect(plugins.setEnabled(workspaceRoot, slug, false).ok).toBe(true);
    const all = await plugins.dispatch(
      { workspaceRoot },
      "on-turn-complete",
      { runId: "everyone" },
      { allowDisabled: true },
    );
    expect(all.fired?.length).toBeGreaterThanOrEqual(2);
    expect(
      fs.readFileSync(path.join(workspaceRoot, "plugins", "data", "alpha-hook", "hit.txt"), "utf8"),
    ).toBe("everyone");
    expect(
      fs.readFileSync(path.join(workspaceRoot, "plugins", "data", "beta-hook", "hit.txt"), "utf8"),
    ).toBe("everyone");
    fs.rmSync(path.join(workspaceRoot, "plugins", "data", "alpha-hook"), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(workspaceRoot, "plugins", "data", "beta-hook"), {
      recursive: true,
      force: true,
    });
    const one = await plugins.dispatch(
      { workspaceRoot },
      "on-turn-complete",
      { runId: "just-alpha" },
      { allowDisabled: true, pluginId: "plugins/installed/alpha-hook" },
    );
    expect(one.ok).toBe(true);
    expect(one.fired?.map((row) => row.id).some((id) => id.includes("alpha-hook"))).toBe(true);
    expect(one.fired?.some((row) => String(row.id).includes("beta-hook"))).toBe(false);
    expect(
      fs.readFileSync(path.join(workspaceRoot, "plugins", "data", "alpha-hook", "hit.txt"), "utf8"),
    ).toBe("just-alpha");
    expect(fs.existsSync(path.join(workspaceRoot, "plugins", "data", "beta-hook", "hit.txt"))).toBe(
      false,
    );
    const missing = await plugins.dispatch(
      { workspaceRoot },
      "on-turn-complete",
      { runId: "none" },
      { allowDisabled: true, pluginId: "plugins/installed/does-not-exist" },
    );
    expect(missing.ok).toBe(false);
    expect(String(missing.error || "")).toMatch(/not installed/);
  }, 60000);

  it("jails app-catalog plugin data under the workspace", () => {
    const workspaceRoot = temp();
    const appPack = path.join(APP, "plugins", "core", "friday-insight");
    const dir = plugins.dataDirFor(appPack, "plugins/core/friday-insight", workspaceRoot);
    expect(dir.startsWith(workspaceRoot)).toBe(true);
    expect(dir).toContain(path.join("plugins", "data", "friday-insight"));
  });

  it("Test selected can fire a still-disabled shipped pack without enabling it", async () => {
    const workspaceRoot = temp();
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, INSIGHT, false);
    const result = await plugins.dispatch(
      { appRoot: APP, workspaceRoot },
      "on-turn-complete",
      { runId: "test-selected", ms: 5, ok: true },
      { allowDisabled: true, pluginId: "plugins/core/friday-insight" },
    );
    expect(result.ok, String(result.error || result.fired?.[0]?.error)).toBe(true);
    expect(result.fired?.length).toBe(1);
    const jailed = path.join(workspaceRoot, "plugins", "data", "friday-insight", "state.json");
    expect(fs.existsSync(jailed)).toBe(true);
    expect(counted(jailed)).toBe(1);
    expect(
      plugins.list({ appRoot: APP, workspaceRoot }).find((item) => item.id === INSIGHT)?.enabled,
    ).toBe(false);
    expect(fs.existsSync(path.join(workspaceRoot, "plugins", "installed", "friday-insight"))).toBe(
      false,
    );
  }, 60000);

  it("Test selected and Enable share the same workspace data file", async () => {
    const workspaceRoot = temp();
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, INSIGHT, false);
    await plugins.dispatch(
      { appRoot: APP, workspaceRoot },
      "on-turn-complete",
      { runId: "before-enable", ms: 3, ok: true },
      { allowDisabled: true, pluginId: "plugins/core/friday-insight" },
    );
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, "plugins/core/friday-insight", true);
    const result = await plugins.dispatch({ appRoot: APP, workspaceRoot }, "on-turn-complete", {
      runId: "after-enable",
      ms: 4,
      ok: true,
    });
    expect(result.fired?.filter((row) => String(row.id).includes("friday-insight")).length).toBe(1);
    const file = path.join(workspaceRoot, "plugins", "data", "friday-insight", "state.json");
    expect(counted(file)).toBe(2);
  }, 60000);

  it("capabilities disable stops the workspace copy from firing", async () => {
    const workspaceRoot = temp();
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, "plugins/core/friday-insight", true);
    plugins.setEnabled({ appRoot: APP, workspaceRoot }, "plugins/core/friday-insight", false);
    const result = await plugins.dispatch({ appRoot: APP, workspaceRoot }, "on-turn-complete", {
      runId: "after-disable",
      ms: 4,
      ok: true,
    });
    expect(result.fired?.some((row) => String(row.id).includes("friday-insight"))).toBe(false);
    expect(
      fs.existsSync(path.join(workspaceRoot, "plugins", "data", "friday-insight", "state.json")),
    ).toBe(false);
  }, 60000);

  it("looks up GitHub latest for a declared source and stays blank otherwise", async () => {
    const workspaceRoot = temp();
    const dir = path.join(workspaceRoot, "plugins", "installed", "sample-src");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "plugin.json"),
      JSON.stringify({
        id: "sample-src",
        name: "Sample src",
        version: "1.0.0",
        entry: "index.cjs",
        enabled: false,
        github: "acme/sample-src",
        hooks: ["on-idle"],
      }),
    );
    fs.writeFileSync(path.join(dir, "index.cjs"), "module.exports = { register() {} };\n");
    const listed = plugins.list({ workspaceRoot });
    const pack = listed.find(
      (row) => row.id === "sample-src" || String(row.id).endsWith("/sample-src"),
    );
    expect(pack?.github).toBe("acme/sample-src");
    expect(pack?.latest).toBeNull();
    expect(pack?.updateAvailable).toBe(false);
    const checked = await plugins.checkUpdates(
      { workspaceRoot },
      { lookup: async (repo) => (repo === "acme/sample-src" ? "1.2.0" : null) },
    );
    const after = checked.plugins.find((row) => row.github === "acme/sample-src");
    expect(after?.latest).toBe("1.2.0");
    expect(after?.updateAvailable).toBe(true);
    const shipped = plugins
      .list({ appRoot: APP, workspaceRoot })
      .find((row) => row.id === "plugins/core/friday-insight");
    expect(shipped?.github).toBeNull();
    expect(shipped?.latest).toBeNull();
  });
});

describe("desktop IPC wiring", () => {
  const main = fs.readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
  const preload = fs.readFileSync(path.join(process.cwd(), "electron/preload.cjs"), "utf8");
  const brain = fs.readFileSync(path.join(process.cwd(), "src/lib/friday/brain-engine.ts"), "utf8");

  it("lists, enables, loads, and dispatches through capabilityRoots()", () => {
    expect(main).toContain("plugins.list(capabilityRoots(), pluginServices)");
    expect(main).toContain("plugins.load(capabilityRoots()");
    expect(main).toContain('key.startsWith("plugins/")');
    expect(main).toContain("plugins.setEnabled(capabilityRoots()");
    // A command of a plugin goes through the one gate of every tool call.
    expect(main).toContain('ipcMain.handle("plugins:invoke"');
    expect(main).toContain('invokeCatalogTool(`${String(id || "")}#${String(command || "")}`');
    expect(main).not.toContain("plugins.invoke(capabilityRoots()");
    expect(main).toContain("loadEnabled(capabilityRoots()");
    expect(main).toMatch(/options && \(options\.pluginId \|\| options\.id\)/);
    expect(main).toContain("plugins.checkUpdates(capabilityRoots())");
    expect(preload).toContain("plugins:check-updates");
    expect(preload).toContain("options || {}");
    expect(brain).toContain(
      'dispatchPluginHook("on-turn-complete", { runId: run.id, ms: run.ms, ok: false })',
    );
  });
});
