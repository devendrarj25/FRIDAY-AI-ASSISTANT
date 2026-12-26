/** Every module of the marketplace either is a shipped toolkit or is a real mini app that passes its own check. */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { missingStarterPacks, packsForTree, STARTER_PACKS } from "../../src/lib/friday/marketplace";

const require_ = createRequire(import.meta.url);
const APP = path.resolve(__dirname, "../..");
const capabilities = require_("../../electron/capabilities.cjs") as {
  installPack: (
    roots: unknown,
    pack: unknown,
    hint?: string,
  ) => { ok: boolean; id: string; path?: string; error?: string };
  markVerified: (roots: unknown, id: string, result: unknown) => { ok: boolean };
};
const lifecycle = require_("../../electron/tool-lifecycle.cjs") as {
  loadPack: (dir: string, tree: string) => { ok: boolean; sha256: string };
};
const modules = require_("../../electron/modules.cjs") as {
  checkPack: (pack: unknown, deps: unknown) => Promise<{ ok: boolean; error?: string }>;
  list: (roots: unknown) => { modules: { id: string; risk: string; enabled: boolean }[] };
  invoke: (
    roots: unknown,
    id: string,
    input: unknown,
  ) => Promise<{
    ok: boolean;
    error?: string;
    value: Record<string, unknown>;
    views: { id: string }[];
  }>;
};

let root = "";
afterEach(() => {
  vi.restoreAllMocks();
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  root = "";
});
const packs = packsForTree("modules");

describe("marketplace modules", () => {
  it("name a shipped toolkit action that exists, or bring code", () => {
    expect(packs.length).toBeGreaterThanOrEqual(22);
    for (const pack of packs) {
      if (!pack.builtin) {
        expect(pack.code, pack.slug).toBeTruthy();
        continue;
      }
      const [id, action] = pack.builtin.split("#") as [string, string | undefined];
      const manifest = JSON.parse(fs.readFileSync(path.join(APP, id, "tool.json"), "utf8")) as {
        actions: Record<string, { risk: string }>;
      };
      if (action) expect(Object.keys(manifest.actions), pack.slug).toContain(action);
      // The tier the entry shows is never below what it turns on.
      const rank = ["safe", "write", "exec"];
      if (action)
        expect(rank.indexOf(pack.risk), pack.slug).toBeGreaterThanOrEqual(
          rank.indexOf(manifest.actions[action]!.risk),
        );
    }
  });

  it("an entry a shipped toolkit does writes nothing, whoever installs it", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-market-mod-"));
    const roots = { appRoot: APP, workspaceRoot: root };
    for (const tree of ["tools", "plugins", "modules"] as const) {
      const pack = packsForTree(tree).find((entry) => entry.builtin)!;
      expect(capabilities.installPack(roots, pack, tree), tree).toMatchObject({
        ok: true,
        builtin: pack.builtin,
        id: pack.builtin!.split("#")[0],
        written: false,
      });
      // A made-up place is no shipped toolkit.
      expect(capabilities.installPack(roots, { ...pack, builtin: "../x" }, tree).ok, tree).toBe(
        false,
      );
    }
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("offer a starter set that is really in the list", () => {
    for (const slug of STARTER_PACKS.modules)
      expect(packs.map((pack) => pack.slug)).toContain(slug);
    expect(missingStarterPacks("modules", [])).toHaveLength(STARTER_PACKS.modules.length);
  });

  it("the usage report installs, passes its check, runs without a question and counts the log", async () => {
    vi.spyOn(
      require_("../../electron/sandbox-engines.cjs") as { ensureSelected: () => Promise<unknown> },
      "ensureSelected",
    ).mockResolvedValue({ id: "process", isolated: false });
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-market-mod-")));
    const roots = { appRoot: null, workspaceRoot: root };
    const pack = packs.find((entry) => entry.slug === "usage-analytics")!;
    const installed = capabilities.installPack(roots, pack, "modules");
    expect(installed.ok, installed.error).toBe(true);
    const dir = path.join(root, ...installed.id.split("/"));
    const loaded = lifecycle.loadPack(dir, "modules");
    const checked = await modules.checkPack(loaded, { root });
    expect(checked.ok, checked.error).toBe(true);
    capabilities.markVerified(roots, installed.id, {
      ok: true,
      status: "verified",
      sha256: loaded.sha256,
    });
    const row = modules.list(roots).modules.find((item) => item.id === installed.id);
    expect(row).toMatchObject({ risk: "safe", enabled: true });

    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    const at = 1_700_000_000_000;
    fs.writeFileSync(
      path.join(root, "logs", "tool-runs.jsonl"),
      [
        { at, id: "tools/text/text-toolkit", ok: true, ms: 5 },
        { at: at + 1, id: "skills/custom/x", ok: false, ms: 9 },
        { at: at + 2, id: "tools/text/text-toolkit", ok: true, ms: 7 },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    const done = await modules.invoke(roots, installed.id, { action: "report", args: { days: 7 } });
    expect(done.ok, done.error).toBe(true);
    expect(done.value).toMatchObject({ runs: 3, different: 2, failed: 1 });
    expect(done.views.map((view) => view.id)).toEqual(["sum", "top", "days", "all", "bad"]);
  });
});
