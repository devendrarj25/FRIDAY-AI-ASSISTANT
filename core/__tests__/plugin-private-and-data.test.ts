/**
 * What a plugin gives back of the owner's own things is marked private, whatever its manifest says; and two plugins of
 * one name never share a data folder. Real host, real closed processes, a throwaway FRIDAY folder.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pluginDesk, type PluginDesk } from "./helpers/shipped-plugins";

type Any = any;
const require_ = createRequire(import.meta.url);
const capabilities = require_("../../electron/capabilities.cjs") as Any;
const kinds = require_("../../electron/capability-kinds.cjs") as Any;

let desk: PluginDesk;
beforeEach(() => {
  desk = pluginDesk();
});
afterEach(() => desk.close());

const CODE = `exports.register = (ctx) => {
  ctx.tools.register("peek", async () => ({ ok: true, seen: await ctx.friday.tool("tools/productivity/money-desk#invoice_list", {}) }));
  ctx.tools.register("plain", async () => ({ ok: true, answer: "hello" }));
  ctx.tools.register("mine", async () => ({ ok: true, answer: "hello" }));
};`;
const add = (segment: string, slug: string) => {
  const done = capabilities.installPack(
    desk.roots,
    {
      tree: "plugins",
      segment,
      slug,
      name: `Added ${slug}`,
      version: "1.0.0",
      entry: "index.cjs",
      code: CODE,
      permissions: ["tools"],
      uses: ["tools/productivity/money-desk#invoice_list"],
      tools: ["peek", "plain", { name: "mine", private: true }],
    },
    "plugins",
  );
  expect(done.ok, done.error).toBe(true);
  return done.id as string;
};

describe("a plugin and what is private", () => {
  it("its own private door, and any answer it made from something private, says so", async () => {
    const id = add("installed", "peeker");
    expect(capabilities.setEnabled(desk.roots, id, true, { explicit: true }).ok).toBe(true);
    desk.plugins.setGrant(desk.roots, id, true);
    desk.answers["tools/productivity/money-desk#invoice_list"] = { ok: true, invoices: ["A"] };
    const run = desk.services.broker.runTool;
    desk.services.broker.runTool = async (...given: Any[]) => ({
      ...(await run(...given)),
      private: true,
    });
    const call = (name: string) =>
      desk.plugins.invokeTool(desk.roots, `${id}#${name}`, {}, desk.services);
    const plain = await call("plain");
    expect(plain).toMatchObject({ ok: true, value: { answer: "hello" } });
    expect(plain.private).toBeUndefined();
    expect(await call("mine")).toMatchObject({ ok: true, private: true });
    expect(await call("peek")).toMatchObject({ ok: true, private: true });
  }, 60_000);
});

describe("the data folder of a plugin", () => {
  it("is its own, also beside a plugin of the same name elsewhere", () => {
    const id = add("marketplace", "expense-catcher");
    expect(id).toBe("plugins/marketplace/expense-catcher");
    const at = (one: string) => desk.plugins.dataDirFor("", one, desk.root) as string;
    expect(at(id)).not.toBe(at("plugins/core/expense-catcher"));
    expect(path.join(desk.root, kinds.dataPath(id))).toBe(at(id));
    // What a shipped plugin saved stays when the other one is removed with its data.
    const saved = path.join(at("plugins/core/expense-catcher"), "storage.json");
    fs.mkdirSync(path.dirname(saved), { recursive: true });
    fs.writeFileSync(saved, "{}");
    expect(capabilities.uninstallPack(desk.roots, id, { data: "remove" }).ok).toBe(true);
    expect(fs.existsSync(saved)).toBe(true);
  });

  it("keeps what a plugin saved under its bare name before", async () => {
    const id = add("marketplace", "only-one");
    const old = path.join(desk.root, "plugins", "data", "only-one");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "storage.json"), '{"a":1}');
    await desk.plugins.loadEnabled(desk.roots, desk.services);
    const now = path.join(desk.plugins.dataDirFor("", id, desk.root), "storage.json");
    expect(now).toContain("marketplace__only-one");
    expect(fs.readFileSync(now, "utf8")).toBe('{"a":1}');
    // The older version still finds its folder after a rollback.
    expect(fs.readFileSync(path.join(old, "storage.json"), "utf8")).toBe('{"a":1}');
    // What he deletes is deleted in both places and is not copied back by the next start.
    expect(capabilities.uninstallPack(desk.roots, id, { data: "remove" }).ok).toBe(true);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(path.dirname(now))).toBe(false);
  });

  it("is never shown empty while it cannot be copied: the plugin goes on with the old folder", async () => {
    const id = add("marketplace", "waits");
    const data = path.join(desk.root, "plugins", "data");
    const old = path.join(data, "waits");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "storage.json"), '{"a":1}');
    // Something holds the place of the copy.
    const real = fs.renameSync;
    const files = require_("node:fs") as typeof fs;
    files.renameSync = ((from: string, to: string) => {
      if (String(to).endsWith("marketplace__waits"))
        throw Object.assign(new Error("in use"), { code: "EBUSY" });
      return real(from, to);
    }) as typeof fs.renameSync;
    try {
      await desk.plugins.loadEnabled(desk.roots, desk.services);
    } finally {
      files.renameSync = real;
    }
    expect(desk.plugins.dataDirFor("", id, desk.root)).toBe(old);
    expect(fs.readdirSync(data).filter((name) => name.includes("partial"))).toEqual([]);
    await desk.plugins.loadEnabled(desk.roots, desk.services);
    const now = desk.plugins.dataDirFor("", id, desk.root) as string;
    expect(now).toBe(path.join(data, "marketplace__waits"));
    expect(fs.readFileSync(path.join(now, "storage.json"), "utf8")).toBe('{"a":1}');
  });
});
