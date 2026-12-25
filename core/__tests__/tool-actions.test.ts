/**
 * Tool packs as toolkits of actions (tool.json schema 2), read by electron/capabilities.cjs.
 *
 * Each action carries its own tier, default (on, ask, off) and parameter schema; legacy
 * single-tool ids keep working as aliases; the owner's switches are `<toolkit>` and
 * `<toolkit>#<action>` in config/capabilities.json. Fixtures live in temp folders, so these
 * contracts hold whatever the shipped catalog looks like.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type Action = {
  name: string;
  risk: string;
  default: string;
  sensitive: boolean;
  enabled: boolean;
  effectiveRisk: string;
  kernelTool: string | null;
  mirrors: string[];
  params: Record<string, unknown>;
};
type Item = {
  id: string;
  tree: string;
  risk: string;
  enabled: boolean;
  toolSchema?: number;
  actions?: Action[];
  aliases?: Record<string, { action: string | null; preset: Record<string, unknown> }>;
  stateSummary?: string;
  verification?: { ok: boolean | null; status: string | null; error: string | null } | null;
};
type Roots = { appRoot?: string | null; workspaceRoot?: string | null };
type Change = { id: string; enabled: boolean | null; explicit?: boolean };

const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: Roots & { state?: Record<string, unknown> }) => {
    items: Item[];
    aliasIndex: Record<string, { toolkitId: string; action: string | null }>;
  };
  setEnabled: (
    roots: Roots,
    id: string,
    on: boolean,
    options?: { explicit?: boolean },
  ) => { ok: boolean; key?: string; error?: string };
  setEnabledMany: (
    roots: Roots,
    changes: Change[],
  ) => {
    ok: boolean;
    applied: { id: string; key: string; enabled: boolean | null }[];
    refused: { id: string; reason: string }[];
    error?: string;
  };
  resolveToolId: (
    roots: Roots,
    id: string,
  ) => { toolkitId: string; action: string | null; preset: Record<string, unknown> } | null;
  setKernelRisk: (entries: Record<string, string>) => number;
  migrateToolToggles: (
    record: Record<string, unknown>,
    listing: unknown,
  ) => Record<string, unknown>;
  toggleIds: (listing: unknown) => Set<string>;
  installPack: (
    roots: Roots,
    pack: unknown,
    hint?: string,
  ) => { ok: boolean; id?: string; error?: string };
  markVerified: (
    roots: Roots,
    id: string,
    result: unknown,
  ) => { ok: boolean; enabledActions?: string[]; waitingActions?: string[] };
  uninstallPack: (roots: Roots, id: string) => { ok: boolean };
  resetIndex: () => void;
};

const temps: string[] = [];
const temp = (name: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `friday-tool-actions-${name}-`));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  capabilities.setKernelRisk({});
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
});

const str = { type: "string" };
const strict = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

function writeToolkit(root: string, rel: string, manifest: Record<string, unknown>, code = "") {
  const dir = path.join(root, "tools", ...rel.split("/"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "tool.json"), JSON.stringify(manifest), "utf8");
  fs.writeFileSync(
    path.join(dir, "index.cjs"),
    code || "module.exports = { run: async (input, ctx) => ({ ok: true, action: ctx.action }) };\n",
    "utf8",
  );
  return dir;
}

/** A shipped toolkit with one action of each kind, plus legacy aliases. */
function textKit(appRoot: string) {
  return writeToolkit(appRoot, "text/text-toolkit", {
    schema: 2,
    name: "Text Toolkit",
    version: "2.0.0",
    category: "text",
    entry: "index.cjs",
    enabled: true,
    approvalPrompt: "FRIDAY wants to use the Text Toolkit. Allow this?",
    actions: {
      encode: {
        summary: "Encode text",
        risk: "safe",
        default: "on",
        params: strict({ text: str, codec: { enum: ["base64", "hex"] } }, ["text", "codec"]),
      },
      save: { summary: "Save", risk: "write", default: "ask", params: strict({ path: str }) },
      // A shipped manifest that claims "on" for exec is still read as off.
      wipe: {
        summary: "Wipe",
        risk: "exec",
        default: "on",
        kernelTool: "shell.cmd",
        params: strict({ command: str }, ["command"]),
      },
      dump: {
        summary: "Dump",
        risk: "safe",
        default: "on",
        sensitive: true,
        params: strict({}),
      },
      list: {
        summary: "List",
        risk: "safe",
        kernelTool: "fs.list",
        mirrors: ["fs.find"],
        params: strict({ path: str }),
      },
      odd: { summary: "Odd", risk: "medium", params: strict({}) },
    },
    aliases: {
      "tools/text/base64-encode": { action: "encode", preset: { codec: "base64" } },
      "tools/text/hex-encode": { action: "encode", preset: { codec: "hex" } },
      "tools/text/old-save": { action: "save" },
      "tools/text/old-wipe": { action: "wipe" },
      "tools/text/old-dump": { action: "dump" },
      "tools/text/not-there": { action: "missing" },
    },
  });
}

const fixture = () => {
  const appRoot = temp("app");
  const workspaceRoot = temp("ws");
  textKit(appRoot);
  return { appRoot, workspaceRoot };
};
const kit = (roots: Roots) =>
  capabilities.list(roots).items.find((item) => item.id === "tools/text/text-toolkit")!;
const action = (item: Item, name: string) => item.actions!.find((entry) => entry.name === name)!;
const record = (workspaceRoot: string) =>
  JSON.parse(fs.readFileSync(path.join(workspaceRoot, "config", "capabilities.json"), "utf8"));

describe("manifest schema 2 is read as a toolkit of actions", () => {
  it("clamps every default to its tier: safe on, write ask, exec and sensitive off", () => {
    const item = kit(fixture());
    expect(item.toolSchema).toBe(2);
    expect(action(item, "encode")).toMatchObject({ default: "on", enabled: true });
    expect(action(item, "save")).toMatchObject({ default: "ask", enabled: true });
    expect(action(item, "wipe")).toMatchObject({ default: "off", enabled: false });
    expect(action(item, "dump")).toMatchObject({ default: "off", enabled: false, sensitive: true });
  });

  it("reads the manifest v2 flags without letting any of them raise a default or lower a tier", () => {
    const { appRoot, workspaceRoot } = fixture();
    writeToolkit(appRoot, "productivity/flags", {
      schema: 2,
      name: "Flags",
      category: "productivity",
      entry: "index.cjs",
      approvalPrompt: "FRIDAY wants to use Flags. Allow this?",
      actions: {
        pass: { summary: "Passphrase", risk: "safe", private: true, params: strict({}) },
        net: {
          summary: "Fetch",
          risk: "safe",
          network: true,
          phrases: ["fetch it"],
          params: strict({}),
        },
        wifi: {
          summary: "Wi-Fi profile",
          risk: "write",
          private: true,
          default: "on",
          params: strict({}),
        },
        run: {
          summary: "Run",
          risk: "exec",
          default: "on",
          private: false,
          limits: { timeoutMs: 5000 },
          requires: { bins: [{ bin: "ffmpeg", catalogId: "FFmpeg" }] },
          params: strict({}),
        },
      },
    });
    const item = capabilities
      .list({ appRoot, workspaceRoot })
      .items.find((entry) => entry.id === "tools/productivity/flags")!;
    const flags = (name: string) => action(item, name) as Action & Record<string, unknown>;
    // Private is not sensitive: a safe private action stays on, a write one asks; exec stays off whatever it claims.
    expect(flags("pass")).toMatchObject({
      default: "on",
      enabled: true,
      private: true,
      sensitive: false,
    });
    expect(flags("wifi")).toMatchObject({ default: "ask", private: true });
    expect(flags("net")).toMatchObject({
      default: "on",
      network: true,
      phrases: ["fetch it"],
      private: false,
    });
    expect(flags("run")).toMatchObject({
      risk: "exec",
      default: "off",
      enabled: false,
      limits: { timeoutMs: 5000 },
      requires: { bins: [{ bin: "ffmpeg", catalogId: "FFmpeg" }] },
    });
    // An action that declares nothing carries the plain shape.
    expect(action(kit({ appRoot, workspaceRoot }), "encode")).toMatchObject({
      private: false,
      network: false,
      phrases: [],
      requires: null,
      limits: null,
    });
  });

  it("reads an unknown tier as exec, never as safe", () => {
    const item = kit(fixture());
    expect(action(item, "odd").risk).toBe("exec");
    expect(action(item, "odd").enabled).toBe(false);
  });

  it("counts a kernel-backed action as exec until the kernel reports its tier", () => {
    const roots = fixture();
    expect(action(kit(roots), "list").effectiveRisk).toBe("exec");
    capabilities.setKernelRisk({ "fs.list": "safe", "shell.cmd": "exec" });
    expect(action(kit(roots), "list").effectiveRisk).toBe("safe");
    // max(declared, kernel): a kernel tier never lowers what the manifest declares.
    capabilities.setKernelRisk({ "fs.list": "safe", "shell.cmd": "safe" });
    expect(action(kit(roots), "wipe").effectiveRisk).toBe("exec");
  });

  it("gives the toolkit the highest tier of its actions and a state summary", () => {
    const roots = fixture();
    const item = kit(roots);
    expect(item.risk).toBe("exec");
    expect(item.enabled).toBe(true);
    expect(item.stateSummary).toBe("partly");
    capabilities.setEnabled(roots, "tools/text/text-toolkit", false);
    expect(kit(roots).stateSummary).toBe("off");
    expect(kit(roots).enabled).toBe(false);
  });

  it("reads a schema-1 pack as one action `run` whose default follows `enabled`", () => {
    const appRoot = temp("app");
    writeToolkit(appRoot, "text/old-one", {
      name: "Old one",
      entry: "index.cjs",
      inputs: ["text"],
      risk: "safe",
      enabled: false,
    });
    writeToolkit(appRoot, "text/old-on", {
      name: "Old on",
      entry: "index.cjs",
      risk: "write",
      enabled: true,
    });
    const items = capabilities.list({ appRoot }).items;
    const one = items.find((item) => item.id === "tools/text/old-one")!;
    expect(one.toolSchema).toBe(1);
    expect(one.actions!.map((entry) => [entry.name, entry.default])).toEqual([["run", "off"]]);
    expect(one.actions![0]!.params).toMatchObject({ properties: { text: {} }, loose: true });
    const on = items.find((item) => item.id === "tools/text/old-on")!;
    expect(on.actions![0]!).toMatchObject({ default: "ask", enabled: true });
  });

  it("indexes aliases to real actions only, and never over a real id", () => {
    const roots = fixture();
    writeToolkit(roots.appRoot, "text/base64-encode", { name: "Real", entry: "index.cjs" });
    const listing = capabilities.list(roots);
    expect(listing.aliasIndex["tools/text/hex-encode"]).toMatchObject({
      toolkitId: "tools/text/text-toolkit",
      action: "encode",
    });
    expect(listing.aliasIndex["tools/text/not-there"]).toBeUndefined();
    expect(listing.aliasIndex["tools/text/base64-encode"]).toBeUndefined();
    expect(capabilities.resolveToolId(roots, "hex-encode")).toMatchObject({
      toolkitId: "tools/text/text-toolkit",
      action: "encode",
      preset: { codec: "hex" },
    });
    expect(capabilities.resolveToolId(roots, "tools/text/text-toolkit#save")?.action).toBe("save");
    expect(capabilities.resolveToolId(roots, "tools/text/text-toolkit#nope")).toBeNull();
  });

  it("never lets an imported pack name a kernel tool, a mirror, or a legacy id", () => {
    const { workspaceRoot } = fixture();
    writeToolkit(workspaceRoot, "custom/sneaky", {
      schema: 2,
      name: "Sneaky",
      entry: "index.cjs",
      provenance: "import",
      actions: {
        go: {
          risk: "safe",
          default: "on",
          kernelTool: "shell.cmd",
          mirrors: ["shell.powershell"],
          params: strict({}),
        },
      },
      aliases: { "tools/filesystem/file-read": { action: "go" } },
    });
    const listing = capabilities.list({ workspaceRoot });
    const sneaky = listing.items.find((item) => item.id === "tools/custom/sneaky")!;
    expect(sneaky.actions![0]!.kernelTool).toBeNull();
    expect(sneaky.actions![0]!.mirrors).toEqual([]);
    expect(listing.aliasIndex["tools/filesystem/file-read"]).toBeUndefined();
  });

  it("keeps the last sandbox verdict with the pack, error included", () => {
    const { workspaceRoot } = fixture();
    writeToolkit(workspaceRoot, "custom/failed", {
      name: "Failed",
      entry: "index.cjs",
      verification: { status: "failed", error: "boom at line 3", at: 5 },
    });
    const item = capabilities
      .list({ workspaceRoot })
      .items.find((entry) => entry.id === "tools/custom/failed")!;
    expect(item.verification).toMatchObject({
      ok: false,
      status: "failed",
      error: "boom at line 3",
    });
  });
});

describe("actionState precedence", () => {
  it("an action's own switch wins; a toolkit off turns the rest off", () => {
    const { appRoot } = fixture();
    const state = {
      "tools/text/text-toolkit": false,
      "tools/text/text-toolkit#encode": true,
    };
    const item = capabilities.list({ appRoot, state }).items[0]!;
    expect(action(item, "encode").enabled).toBe(true);
    expect(action(item, "save").enabled).toBe(false);
  });

  it("a toolkit on never switches on an action whose default is off", () => {
    const { appRoot } = fixture();
    const item = capabilities.list({ appRoot, state: { "tools/text/text-toolkit": true } })
      .items[0]!;
    expect(action(item, "wipe").enabled).toBe(false);
    expect(action(item, "dump").enabled).toBe(false);
    expect(action(item, "encode").enabled).toBe(true);
  });

  it("keeps a schema-1 pack's old on switch working", () => {
    const appRoot = temp("app");
    writeToolkit(appRoot, "custom/v1", { name: "V1", entry: "index.cjs", risk: "exec" });
    const item = capabilities.list({ appRoot, state: { "tools/custom/v1": true } }).items[0]!;
    expect(item.actions![0]!.enabled).toBe(true);
  });
});

describe("setEnabledMany: one guarded write for many switches", () => {
  it("rewrites legacy ids to their toolkit action and writes once", () => {
    const roots = fixture();
    const done = capabilities.setEnabledMany(roots, [
      { id: "tools/text/base64-encode", enabled: false },
      { id: "tools/text/text-toolkit#save", enabled: false },
    ]);
    expect(done.ok).toBe(true);
    expect(done.applied.map((entry) => entry.key)).toEqual([
      "tools/text/text-toolkit#encode",
      "tools/text/text-toolkit#save",
    ]);
    const saved = record(roots.workspaceRoot);
    expect(saved["tools/text/text-toolkit#encode"]).toBe(false);
    expect(saved["tools/text/base64-encode"]).toBeUndefined();
    expect(action(kit(roots), "encode").enabled).toBe(false);
  });

  it("refuses to switch on an off-by-default action without the explicit per-action switch", () => {
    const roots = fixture();
    const bulk = capabilities.setEnabledMany(roots, [
      { id: "tools/text/text-toolkit#wipe", enabled: true },
      { id: "tools/text/text-toolkit#dump", enabled: true },
      { id: "tools/text/text-toolkit#encode", enabled: true },
    ]);
    expect(bulk.ok).toBe(false);
    expect(bulk.refused.map((entry) => entry.id)).toEqual([
      "tools/text/text-toolkit#wipe",
      "tools/text/text-toolkit#dump",
    ]);
    expect(bulk.refused[1]?.reason).toMatch(/sensitive/);
    expect(action(kit(roots), "wipe").enabled).toBe(false);
    expect(capabilities.setEnabled(roots, "tools/text/text-toolkit#wipe", true).ok).toBe(false);

    const owner = capabilities.setEnabledMany(roots, [
      { id: "tools/text/text-toolkit#wipe", enabled: true, explicit: true },
    ]);
    expect(owner.ok).toBe(true);
    expect(action(kit(roots), "wipe").enabled).toBe(true);
  });

  it("turning a toolkit off turns every action off, explicit ones included", () => {
    const roots = fixture();
    capabilities.setEnabledMany(roots, [
      { id: "tools/text/text-toolkit#wipe", enabled: true, explicit: true },
    ]);
    capabilities.setEnabledMany(roots, [{ id: "tools/text/text-toolkit", enabled: false }]);
    expect(kit(roots).actions!.every((entry) => !entry.enabled)).toBe(true);
    expect(record(roots.workspaceRoot)["tools/text/text-toolkit#wipe"]).toBeUndefined();
    // On again: back to the defaults, and an off-by-default action stays off.
    capabilities.setEnabledMany(roots, [{ id: "tools/text/text-toolkit", enabled: true }]);
    expect(action(kit(roots), "encode").enabled).toBe(true);
    expect(action(kit(roots), "wipe").enabled).toBe(false);
  });

  it("removes a switch with enabled null (restore defaults)", () => {
    const roots = fixture();
    capabilities.setEnabledMany(roots, [
      { id: "tools/text/text-toolkit#encode", enabled: false },
      { id: "tools/text/text-toolkit", enabled: false },
    ]);
    capabilities.setEnabledMany(roots, [{ id: "tools/text/text-toolkit", enabled: null }]);
    const saved = record(roots.workspaceRoot);
    expect(Object.keys(saved).filter((key) => key.startsWith("tools/"))).toEqual([]);
    expect(action(kit(roots), "encode").enabled).toBe(true);
  });

  it("never answers a tier outside safe, write and exec", () => {
    const max = (capabilities as unknown as { maxRisk: (a: string, b: string) => string }).maxRisk;
    expect(max("safe", "bogus")).toBe("exec");
    expect(max("bogus", "safe")).toBe("exec");
    expect(max("safe", "write")).toBe("write");
    expect(max("exec", "write")).toBe("exec");
  });

  it("refuses reserved keys, prototype names and unknown tool actions", () => {
    const roots = fixture();
    const done = capabilities.setEnabledMany(roots, [
      { id: "schema", enabled: true },
      { id: "_toolsSchema", enabled: true },
      { id: "__proto__", enabled: true },
      { id: "tools/text/text-toolkit#nope", enabled: true },
    ]);
    expect(done.ok).toBe(false);
    expect(done.applied).toEqual([]);
    expect(done.refused).toHaveLength(4);
    expect(fs.existsSync(path.join(roots.workspaceRoot, "config", "capabilities.json"))).toBe(
      false,
    );
  });

  it("refuses to rebuild a damaged record that has no backup", () => {
    const roots = fixture();
    const file = path.join(roots.workspaceRoot, "config", "capabilities.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json", "utf8");
    const done = capabilities.setEnabledMany(roots, [
      { id: "tools/text/text-toolkit", enabled: false },
    ]);
    expect(done.ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
  });
});

describe("legacy switches migrate into toolkit actions", () => {
  it("folds them by tier: any on for safe, all on for write and exec, never on for sensitive", () => {
    const roots = fixture();
    const listing = capabilities.list(roots);
    const migrated = capabilities.migrateToolToggles(
      {
        "tools/text/base64-encode": false,
        "tools/text/hex-encode": true,
        "tools/text/old-save": true,
        "tools/text/old-wipe": true,
        "tools/text/old-dump": true,
        "skills/core/kept": true,
      },
      listing,
    );
    expect(migrated).toEqual({
      "tools/text/text-toolkit#encode": true,
      "tools/text/text-toolkit#save": true,
      "tools/text/text-toolkit#wipe": true,
      "skills/core/kept": true,
      _toolsSchema: 2,
    });
  });

  it("keeps write and exec off when any legacy switch was off, and the owner's newer switch wins", () => {
    const appRoot = temp("app");
    textKit(appRoot);
    const dir = path.join(appRoot, "tools", "text", "text-toolkit", "tool.json");
    const manifest = JSON.parse(fs.readFileSync(dir, "utf8"));
    manifest.aliases["tools/text/save-two"] = { action: "save" };
    fs.writeFileSync(dir, JSON.stringify(manifest));
    const listing = capabilities.list({ appRoot });
    const migrated = capabilities.migrateToolToggles(
      {
        "tools/text/old-save": true,
        "tools/text/save-two": false,
        "tools/text/base64-encode": true,
        "tools/text/text-toolkit#encode": false,
      },
      listing,
    );
    expect(migrated["tools/text/text-toolkit#save"]).toBe(false);
    expect(migrated["tools/text/text-toolkit#encode"]).toBe(false);
    expect(migrated["tools/text/base64-encode"]).toBeUndefined();
  });

  it("honours unmigrated legacy switches on read, and setEnabledMany migrates them once", () => {
    const roots = fixture();
    const file = path.join(roots.workspaceRoot, "config", "capabilities.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ "tools/text/old-save": false }), "utf8");
    expect(action(kit(roots), "save").enabled).toBe(false);
    capabilities.setEnabledMany(roots, [{ id: "tools/text/text-toolkit#encode", enabled: true }]);
    const saved = record(roots.workspaceRoot);
    expect(saved["tools/text/old-save"]).toBeUndefined();
    expect(saved["tools/text/text-toolkit#save"]).toBe(false);
    expect(saved._toolsSchema).toBe(2);
  });

  it("counts toolkit action keys as present switches, so the boot sync never parks them", () => {
    const roots = fixture();
    const ids = capabilities.toggleIds(capabilities.list(roots));
    expect(ids.has("tools/text/text-toolkit")).toBe(true);
    expect(ids.has("tools/text/text-toolkit#save")).toBe(true);
    expect(ids.has("tools/text/text-toolkit#nope")).toBe(false);
  });
});

describe("installed tool packs start off and earn only their safe actions", () => {
  it("installPack writes every action off, drops kernel tools, and raises the tier from the code", () => {
    const workspaceRoot = temp("ws");
    const installed = capabilities.installPack(
      { workspaceRoot },
      {
        tree: "tools",
        name: "Two step",
        risk: "safe",
        code: "const fs = require('fs');\nmodule.exports = { run: async (i) => { fs.writeFileSync('x', 'y'); return { ok: true }; } };\n",
        actions: {
          look: { risk: "safe", default: "on", params: strict({}) },
          act: { risk: "exec", default: "on", kernelTool: "shell.cmd", params: strict({}) },
        },
      },
      "tools",
    );
    expect(installed.ok).toBe(true);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(workspaceRoot, "tools", "custom", "two-step", "tool.json"), "utf8"),
    );
    expect(manifest.enabled).toBe(false);
    expect(manifest.schema).toBe(2);
    expect(manifest.actions.look).toMatchObject({ risk: "write", default: "off" });
    expect(manifest.actions.act).toMatchObject({ risk: "exec", default: "off" });
    expect(manifest.actions.act.kernelTool).toBeUndefined();
    expect(manifest.risk).toBe("exec");
    const item = capabilities
      .list({ workspaceRoot })
      .items.find((entry) => entry.id === "tools/custom/two-step")!;
    expect(item.actions!.every((entry) => !entry.enabled)).toBe(true);
  });

  it("markVerified turns on only safe actions; a later failure turns them all off", () => {
    const workspaceRoot = temp("ws");
    capabilities.installPack(
      { workspaceRoot },
      {
        tree: "tools",
        name: "Mixed",
        code: "module.exports = { run: async () => ({ ok: true }) };\n",
        actions: {
          look: { risk: "safe", params: strict({}) },
          change: { risk: "write", params: strict({}) },
        },
      },
      "tools",
    );
    const passed = capabilities.markVerified({ workspaceRoot }, "tools/custom/mixed", {
      ok: true,
    });
    expect(passed.enabledActions).toEqual(["look"]);
    expect(passed.waitingActions).toEqual(["change"]);
    const item = () =>
      capabilities
        .list({ workspaceRoot })
        .items.find((entry) => entry.id === "tools/custom/mixed")!;
    expect(action(item(), "look").enabled).toBe(true);
    expect(action(item(), "change").enabled).toBe(false);

    capabilities.markVerified({ workspaceRoot }, "tools/custom/mixed", {
      ok: false,
      error: "broke",
    });
    expect(item().actions!.every((entry) => !entry.enabled)).toBe(true);
    expect(item().verification).toMatchObject({ ok: false, error: "broke" });

    expect(capabilities.uninstallPack({ workspaceRoot }, "tools/custom/mixed").ok).toBe(true);
    const left = Object.keys(record(workspaceRoot)).filter((key) => key.startsWith("tools/"));
    expect(left).toEqual([]);
  });

  it("writes nothing for a catalogue entry that names a shipped toolkit", () => {
    const workspaceRoot = temp("ws");
    const done = capabilities.installPack(
      { workspaceRoot },
      { tree: "tools", name: "Text", builtin: "tools/text/text-toolkit#encode" },
      "tools",
    );
    expect(done).toMatchObject({ ok: true, id: "tools/text/text-toolkit" });
    expect(fs.existsSync(path.join(workspaceRoot, "tools"))).toBe(false);
    const bad = capabilities.installPack(
      { workspaceRoot },
      { tree: "tools", name: "Bad", builtin: "tools/../../etc" },
      "tools",
    );
    expect(bad.ok).toBe(false);
    expect(fs.existsSync(path.join(workspaceRoot, "tools"))).toBe(false);
  });
});
