/**
 * A plugin in a throwaway workspace the way the owner has one: in plugins/installed, switched on by him (the record of
 * its exact files in config/security/capability-trust.json) and, when it asks for something, with his yes to it.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const capabilities = require_(path.resolve("electron/capabilities.cjs")) as {
  setEnabledMany: (
    roots: { workspaceRoot: string },
    changes: { id: string; enabled: boolean }[],
  ) => { ok: boolean; refused?: { id: string; reason: string }[] };
  invalidate: () => void;
};
const plugins = require_(path.resolve("electron/plugins.cjs")) as {
  setGrant: (roots: string, id: string, allowed: boolean) => { ok: boolean; error?: string };
};

export const pluginId = (slug: string) => `plugins/installed/${slug}`;

export type PluginFiles = {
  slug: string;
  manifest?: Record<string, unknown>;
  code?: string;
  files?: Record<string, string>;
  /** false leaves the folder as if it was only dropped there. */
  on?: boolean;
  granted?: boolean;
};

export function writePlugins(root: string, list: PluginFiles[]): string[] {
  const dirs = list.map(({ slug, manifest = {}, code, files = {} }) => {
    const dir = path.join(root, "plugins", "installed", slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "plugin.json"),
      JSON.stringify({ id: slug, name: slug, version: "1.0.0", entry: "index.cjs", ...manifest }),
    );
    fs.writeFileSync(
      path.join(dir, "index.cjs"),
      code ?? "module.exports={register(ctx){ctx.tools.register('ping',()=>'pong');}}",
    );
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), body);
    }
    return dir;
  });
  capabilities.invalidate();
  const on = list.filter((one) => one.on !== false);
  if (on.length) {
    const done = capabilities.setEnabledMany(
      { workspaceRoot: root },
      on.map((one) => ({ id: pluginId(one.slug), enabled: true })),
    );
    if (!done.ok) throw new Error(JSON.stringify(done.refused));
  }
  for (const one of list.filter((entry) => entry.granted)) {
    const given = plugins.setGrant(root, pluginId(one.slug), true);
    if (!given.ok) throw new Error(given.error);
  }
  return dirs;
}

export const writePlugin = (root: string, plugin: PluginFiles): string =>
  writePlugins(root, [plugin])[0]!;
