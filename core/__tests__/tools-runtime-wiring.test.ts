/**
 * Tools page discovery and the tool runtime must see the same packs,
 * and chat-shaped `{ prompt }` must reach the keys shipped run() actually reads.
 *
 * A tool pack is a toolkit of actions (tool.json schema 2). Every action has its own
 * default (safe on, write ask, exec off), parameter schema and switch
 * (`<toolkit>#<action>` in capabilities.json); legacy single-tool ids run through their
 * alias. Kernel-backed actions run only through the kernel call main injects (its token and
 * argument policy apply); there is no direct path into the kernel's Python.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { observeBrain, noteObserve } from "../../src/lib/friday/brain/observe";

const require = createRequire(import.meta.url);
type Run = {
  ok: boolean;
  value?: unknown;
  error?: string;
  id?: string;
  toolkitId?: string;
  action?: string;
  risk?: string;
  sensitive?: boolean;
  needsKernel?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  via?: string;
};
type Ctx = {
  allowDisabled?: boolean;
  kernel?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  onRun?: (entry: Record<string, unknown>) => void;
  decision?: string;
};
const tools = require("../../electron/tools.cjs") as {
  list: (root: unknown) => {
    ok: boolean;
    tools: {
      id: string;
      enabled: boolean;
      name: string;
      runnable?: boolean;
      inputs?: string[];
      risk?: string;
      origin?: string;
      actions?: { name: string; enabled: boolean; default: string }[];
    }[];
  };
  invoke: (root: unknown, id: string, input?: unknown, ctx?: Ctx) => Promise<Run>;
  resolveAction: (
    root: unknown,
    id: string,
    input?: unknown,
  ) => {
    ok: boolean;
    toolkitId?: string;
    actionName?: string;
    args?: Record<string, unknown>;
    effectiveRisk?: string;
    policyKeys?: string[];
    kernelTool?: string | null;
    error?: string;
  };
  validateArgs: (
    schema: unknown,
    input: unknown,
  ) => { ok: boolean; value: Record<string, unknown>; errors: string[] };
  recordRun: (workspaceRoot: string, entry: Record<string, unknown>) => boolean;
  runs: (workspaceRoot: string, id: string, limit?: number) => Record<string, unknown>[];
  kernelToolStates: (root: unknown) => Record<string, boolean | null>;
  enrichInput: (
    item: { inputs?: string[] } | null,
    raw: unknown,
    workspaceRoot?: string | null,
  ) => Record<string, unknown>;
};
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: { id: string; tree: string; enabled: boolean }[];
  };
  setEnabled: (roots: { workspaceRoot: string }, id: string, enabled: boolean) => { ok: boolean };
  setEnabledMany: (
    roots: { appRoot?: string | null; workspaceRoot: string },
    changes: { id: string; enabled: boolean | null; explicit?: boolean }[],
  ) => { ok: boolean };
  setKernelRisk: (entries: Record<string, string>) => number;
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tool-wire-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
});

const APP = process.cwd();

function writeWorkspaceTool(workspaceRoot: string, slug: string) {
  const dir = path.join(workspaceRoot, "tools", "custom", slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "tool.json"),
    JSON.stringify({
      id: slug,
      name: "Wire Probe",
      summary: "Deterministic CJS probe used to prove chat-shaped tool input wiring.",
      category: "custom",
      permissions: [],
      risk: "safe",
      inputs: ["text"],
      version: "1.0.0",
      author: "friday-core",
      enabled: false,
      entry: "index.cjs",
      description: "Returns the input text so invoke can be checked without a model.",
      approvalPrompt: "FRIDAY wants to run Wire Probe. Allow this?",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "index.cjs"),
    "async function run(input = {}) { return { ok: true, text: String(input.text || '') }; }\nmodule.exports = { run };\n",
    "utf8",
  );
  return dir;
}

describe("chat-shaped input mapping", () => {
  it("maps prompt onto declared text and injects the workspace root", () => {
    const mapped = tools.enrichInput(
      { inputs: ["text", "path", "root"] },
      { prompt: "hello desk" },
      "/tmp/friday-folder",
    );
    expect(mapped["text"]).toBe("hello desk");
    expect(mapped["prompt"]).toBe("hello desk");
    expect(mapped["root"]).toBe("/tmp/friday-folder");
  });

  it("prefers the previous successful output over the original prompt", () => {
    const mapped = tools.enrichInput(
      { inputs: ["text"] },
      {
        prompt: "please encode then decode",
        previous: [
          { id: "tools/text/base64-encode", ok: true, value: { ok: true, text: "aGVsbG8=" } },
        ],
      },
      null,
    );
    expect(mapped["text"]).toBe("aGVsbG8=");
  });

  it("maps a URL-shaped prompt onto url and a host-shaped prompt onto host", () => {
    expect(
      tools.enrichInput({ inputs: ["url"] }, { prompt: "parse https://example.com/path" }, null)[
        "url"
      ],
    ).toBe("https://example.com/path");
    expect(
      tools.enrichInput({ inputs: ["host"] }, { prompt: "lookup example.com" }, null)["host"],
    ).toBe("example.com");
  });
});

const str = { type: "string" };
const strict = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

/** A shipped (app-folder) toolkit with safe, write, exec, sensitive and kernel-backed actions. */
function writeAppToolkit(appRoot: string) {
  const dir = path.join(appRoot, "tools", "text", "wire-kit");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "tool.json"),
    JSON.stringify({
      schema: 2,
      name: "Wire Kit",
      version: "2.0.0",
      category: "text",
      entry: "index.cjs",
      enabled: true,
      approvalPrompt: "FRIDAY wants to use the Wire Kit. Allow this?",
      actions: {
        encode: {
          summary: "Encode text",
          risk: "safe",
          default: "on",
          params: strict({ text: { ...str, maxLength: 50 }, codec: { enum: ["base64", "hex"] } }, [
            "text",
            "codec",
          ]),
        },
        read: { summary: "Read a note", risk: "safe", params: strict({ path: str }, ["path"]) },
        save: { summary: "Save", risk: "write", default: "ask", params: strict({ path: str }) },
        click: {
          summary: "Click",
          risk: "exec",
          params: strict({ button: { enum: ["left", "right"] }, x: { type: "integer" } }),
        },
        steer: {
          summary: "Declares a key FRIDAY sets itself",
          risk: "safe",
          params: strict({ action: { enum: ["click"] } }),
        },
        peek: { summary: "Peek", risk: "safe", sensitive: true, params: strict({}) },
        list: {
          summary: "List a folder",
          risk: "safe",
          kernelTool: "fs.list",
          mirrors: ["fs.find"],
          params: strict({ folder: str, depth: { type: "integer", minimum: 1, maximum: 6 } }),
        },
        vault: {
          summary: "Vault",
          risk: "write",
          params: strict({ id: str }),
        },
        vault_list: { summary: "Vault ids", risk: "safe", params: strict({}) },
      },
      aliases: {
        "tools/text/base64-encode": { action: "encode", preset: { codec: "base64" } },
        "tools/text/hex-encode": { action: "encode", preset: { codec: "hex" } },
        "tools/filesystem/file-list": { action: "list" },
        "tools/system/credential-vault": {
          presetByInput: { input: "action", map: { set: "vault", list: "vault_list" } },
        },
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "index.cjs"),
    `const fs = require("fs");
const path = require("path");
module.exports = {
  run: async (input, ctx) => {
    if (ctx.action === "encode") return { ok: true, text: Buffer.from(input.text).toString(input.codec), seen: input.action };
    if (ctx.action === "read") return { ok: true, text: fs.readFileSync(path.join(input.root, input.path), "utf8") };
    if (ctx.action === "click") return { ok: true, button: input.button, x: input.x, dispatched: input.action };
    if (ctx.action === "peek") return { ok: true, secret: "s3cret" };
    if (ctx.action === "vault_list") return { ok: true, ids: [] };
    return { ok: true, action: ctx.action, input };
  },
  kernelArgs: { list: (input) => ({ path: input.folder || ".", depth: input.depth || 1 }) },
};
`,
    "utf8",
  );
}

const fixture = () => {
  const appRoot = temp();
  const workspaceRoot = temp();
  writeAppToolkit(appRoot);
  return { appRoot, workspaceRoot };
};

describe("app catalog vs workspace runtime", () => {
  it("lists shipped toolkits from appRoot with per-action defaults (safe on, write ask, exec off)", () => {
    const roots = fixture();
    const listed = tools.list(roots).tools.find((item) => item.id === "tools/text/wire-kit");
    expect(listed?.runnable).toBe(true);
    const state = Object.fromEntries(
      (listed?.actions || []).map((entry) => [entry.name, [entry.default, entry.enabled]]),
    );
    expect(state["encode"]).toEqual(["on", true]);
    expect(state["save"]).toEqual(["ask", true]);
    expect(state["click"]).toEqual(["off", false]);
    expect(state["peek"]).toEqual(["off", false]);
    const page = capabilities.list(roots).items.filter((item) => item.tree === "tools");
    expect(page.map((item) => item.id)).toContain("tools/text/wire-kit");
  });

  it("runs a legacy id through its alias, with the preset under the caller's input", async () => {
    const roots = fixture();
    const ran = await tools.invoke(roots, "tools/text/base64-encode", { prompt: "hello desk" });
    expect(ran.ok).toBe(true);
    expect(ran.toolkitId).toBe("tools/text/wire-kit");
    expect(ran.action).toBe("encode");
    expect(ran.via).toBe("tools/text/base64-encode");
    expect((ran.value as { text?: string })?.text).toBe(
      Buffer.from("hello desk", "utf8").toString("base64"),
    );
    // The toolkit's own code is told which action runs.
    expect((ran.value as { seen?: string })?.seen).toBe("encode");
    const hex = await tools.invoke(roots, "hex-encode", { text: "hi", codec: "base64" });
    expect((hex.value as { text?: string })?.text).toBe(Buffer.from("hi").toString("base64"));
  });

  it("picks the action from `#action`, then `input.action`, and asks when it cannot tell", async () => {
    const roots = fixture();
    const byHash = await tools.invoke(roots, "tools/text/wire-kit#encode", {
      text: "a",
      codec: "hex",
    });
    expect((byHash.value as { text?: string })?.text).toBe("61");
    const byInput = await tools.invoke(roots, "tools/text/wire-kit", {
      action: "encode",
      text: "a",
      codec: "hex",
    });
    expect((byInput.value as { text?: string })?.text).toBe("61");
    const unsure = await tools.invoke(roots, "tools/text/wire-kit", { text: "a" });
    expect(unsure.ok).toBe(false);
    expect(String(unsure.error)).toMatch(/Pick one of the actions/);
  });

  it("dispatches only the action the gate weighed: input cannot name another one", async () => {
    const roots = fixture();
    capabilities.setEnabledMany(roots, [
      { id: "tools/text/wire-kit#click", enabled: true, explicit: true },
    ]);
    const ran = await tools.invoke(roots, "tools/text/wire-kit#click", { button: "right", x: "7" });
    expect(ran.ok).toBe(true);
    // input.action is always the resolved action, which the toolkit code dispatches on.
    expect(ran.value).toMatchObject({ button: "right", x: 7, dispatched: "click" });
    // A different action named in the input is refused before any code runs.
    const steered = await tools.invoke(roots, "tools/text/wire-kit#encode", {
      action: "click",
      text: "a",
      codec: "hex",
    });
    expect(steered.ok).toBe(false);
    expect(steered.invalid).toBe(true);
    // An action that declares a key FRIDAY sets itself never runs.
    const reserved = await tools.invoke(
      roots,
      "tools/text/wire-kit#steer",
      { action: "click" },
      { allowDisabled: true },
    );
    expect(reserved.ok).toBe(false);
    expect(String(reserved.error)).toMatch(/FRIDAY sets itself/);
  });

  it("resolves an alias whose action is picked by one input value", async () => {
    const roots = fixture();
    const listIds = tools.resolveAction(roots, "tools/system/credential-vault", { action: "list" });
    expect(listIds).toMatchObject({ ok: true, actionName: "vault_list", args: {} });
    const set = tools.resolveAction(roots, "tools/system/credential-vault", {
      action: "set",
      id: "k",
    });
    expect(set).toMatchObject({ ok: true, actionName: "vault", effectiveRisk: "write" });
    expect(set.policyKeys).toEqual([
      "tools/text/wire-kit#vault",
      "tools/text/wire-kit",
      "tools/system/credential-vault",
    ]);
    const bad = tools.resolveAction(roots, "tools/system/credential-vault", { action: "dump" });
    expect(bad.ok).toBe(false);
  });

  it("refuses input that does not fit the action's schema, before any code runs", async () => {
    const roots = fixture();
    const extra = await tools.invoke(roots, "tools/text/wire-kit#encode", {
      text: "a",
      codec: "hex",
      shell: "rm -rf /",
    });
    expect(extra).toMatchObject({ ok: false, invalid: true });
    expect(String(extra.error)).toMatch(/shell is not a parameter/);
    const wrongEnum = await tools.invoke(roots, "tools/text/wire-kit#encode", {
      text: "a",
      codec: "rot13",
    });
    expect(String(wrongEnum.error)).toMatch(/codec must be one of/);
    const tooLong = await tools.invoke(roots, "tools/text/wire-kit#encode", {
      text: "x".repeat(51),
      codec: "hex",
    });
    expect(String(tooLong.error)).toMatch(/longer than 50/);
  });

  it("lets Test selected run a switched-off action without switching it on", async () => {
    const roots = fixture();
    capabilities.setEnabled(roots, "tools/text/base64-encode", false);
    const blocked = await tools.invoke(roots, "tools/text/base64-encode", { prompt: "nope" });
    expect(blocked.ok).toBe(false);
    expect(String(blocked.error)).toMatch(/disabled/i);
    const tested = await tools.invoke(
      roots,
      "tools/text/base64-encode",
      { prompt: "probe" },
      { allowDisabled: true },
    );
    expect(tested.ok).toBe(true);
    expect((tested.value as { text?: string })?.text).toBe(
      Buffer.from("probe", "utf8").toString("base64"),
    );
    const after = tools
      .list(roots)
      .tools.find((item) => item.id === "tools/text/wire-kit")
      ?.actions?.find((entry) => entry.name === "encode");
    expect(after?.enabled).toBe(false);
  });

  it("injects the workspace root so a file tool can read without the chat sending root", async () => {
    const roots = fixture();
    fs.writeFileSync(path.join(roots.workspaceRoot, "note.txt"), "desk note", "utf8");
    const ran = await tools.invoke(roots, "tools/text/wire-kit#read", { path: "note.txt" });
    expect(ran.ok).toBe(true);
    expect((ran.value as { text?: string })?.text).toBe("desk note");
    // The caller cannot move the root a file action stays inside.
    const elsewhere = temp();
    fs.writeFileSync(path.join(elsewhere, "note.txt"), "outside", "utf8");
    const moved = await tools.invoke(roots, "tools/text/wire-kit#read", {
      path: "note.txt",
      root: elsewhere,
    });
    expect((moved.value as { text?: string })?.text).toBe("desk note");
  });

  it("marks a sensitive action's result so its output is kept from every model", async () => {
    const roots = fixture();
    const ran = await tools.invoke(roots, "tools/text/wire-kit#peek", {}, { allowDisabled: true });
    expect(ran.ok).toBe(true);
    expect(ran.sensitive).toBe(true);
  });

  it("runs a workspace-forged CJS tool from chat-shaped prompt input", async () => {
    const workspaceRoot = temp();
    writeWorkspaceTool(workspaceRoot, "wire-probe");
    capabilities.setEnabled({ workspaceRoot }, "tools/custom/wire-probe", true);
    const listed = tools
      .list({ appRoot: APP, workspaceRoot })
      .tools.find((item) => item.id === "tools/custom/wire-probe");
    expect(listed?.enabled).toBe(true);
    expect(listed?.origin).toBe("workspace");
    const ran = await tools.invoke({ appRoot: APP, workspaceRoot }, "tools/custom/wire-probe", {
      prompt: "from chat",
    });
    expect(ran.ok).toBe(true);
    expect((ran.value as { text?: string })?.text).toBe("from chat");
  });
});

describe("the shipped catalog keeps every legacy id working", () => {
  it("runs tools/text/base64-encode through the Text Toolkit", async () => {
    const workspaceRoot = temp();
    const roots = { appRoot: APP, workspaceRoot };
    const ran = await tools.invoke(
      roots,
      "tools/text/base64-encode",
      { text: "hello desk" },
      { allowDisabled: true },
    );
    expect(ran.ok).toBe(true);
    expect(ran.toolkitId).toBe("tools/text/text-toolkit");
    expect(JSON.stringify(ran.value)).toContain(Buffer.from("hello desk").toString("base64"));
  });
});

describe("kernel-backed actions", () => {
  it("dispatch the exact kernel name and the toolkit's kernel arguments to the injected call", async () => {
    const roots = fixture();
    capabilities.setKernelRisk({ "fs.list": "safe" });
    const calls: [string, Record<string, unknown>][] = [];
    const ran = await tools.invoke(
      roots,
      "tools/filesystem/file-list",
      { folder: "docs", depth: "2" },
      {
        kernel: async (name, args) => {
          calls.push([name, args]);
          return { ok: true, entries: ["a.txt"] };
        },
      },
    );
    capabilities.setKernelRisk({});
    expect(ran.ok).toBe(true);
    expect(calls).toEqual([["fs.list", { path: "docs", depth: 2 }]]);
    expect(ran.value).toMatchObject({ entries: ["a.txt"] });
  });

  it("never reach the kernel without main's call, and carry the kernel's refusal back", async () => {
    const roots = fixture();
    const offline = await tools.invoke(roots, "tools/text/wire-kit#list", {});
    expect(offline).toMatchObject({ ok: false, needsKernel: true });
    const refused = await tools.invoke(
      roots,
      "tools/text/wire-kit#list",
      {},
      { kernel: async () => ({ ok: false, error: "needs your OK", denied: true }) },
    );
    expect(refused).toMatchObject({ ok: false, error: "needs your OK" });
  });

  it("count as exec until the kernel reports its tier", () => {
    const roots = fixture();
    expect(tools.resolveAction(roots, "tools/text/wire-kit#list").effectiveRisk).toBe("exec");
    capabilities.setKernelRisk({ "fs.list": "safe" });
    expect(tools.resolveAction(roots, "tools/text/wire-kit#list").effectiveRisk).toBe("safe");
    capabilities.setKernelRisk({});
  });

  it("push the owner's switches to the kernel: off wins, on is on, off by default stays the kernel's", () => {
    const roots = fixture();
    // Until the kernel reports its tiers, nothing is pushed on.
    expect(tools.kernelToolStates(roots)).toEqual({ "fs.list": null, "fs.find": null });
    capabilities.setKernelRisk({ "fs.list": "safe", "fs.find": "safe" });
    expect(tools.kernelToolStates(roots)).toEqual({ "fs.list": true, "fs.find": true });
    // A mirror above the action's own tier keeps the kernel's default, never on.
    capabilities.setKernelRisk({ "fs.list": "safe", "fs.find": "exec" });
    expect(tools.kernelToolStates(roots)).toEqual({ "fs.list": true, "fs.find": null });
    capabilities.setEnabled(roots, "tools/text/wire-kit#list", false);
    // An owner off still turns every mapped name off.
    expect(tools.kernelToolStates(roots)).toEqual({ "fs.list": false, "fs.find": false });
    capabilities.setKernelRisk({});
  });

  it("run a legacy id's toolkit action when an older workspace still holds a code-less copy of that id", () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-oldseed-"));
    try {
      const dir = path.join(workspaceRoot, "tools", "network", "dns-lookup");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "tool.json"),
        JSON.stringify({ name: "DNS lookup", risk: "safe", enabled: true, inputs: ["host"] }),
      );
      const roots = { appRoot: process.cwd(), workspaceRoot };
      const found = tools.resolveAction(roots, "tools/network/dns-lookup");
      expect(found.ok).toBe(true);
      expect(found.toolkitId).toBe("tools/network/network-doctor");
      expect(found.actionName).toBe("dns");
      // A workspace copy that has code is the owner's own tool and still wins.
      fs.writeFileSync(
        path.join(dir, "index.cjs"),
        "module.exports = { run: async () => ({ ok: true }) };\n",
      );
      fs.writeFileSync(
        path.join(dir, "tool.json"),
        JSON.stringify({ name: "DNS lookup", entry: "index.cjs", risk: "safe", enabled: true }),
      );
      expect(tools.resolveAction(roots, "tools/network/dns-lookup").toolkitId).toBe(
        "tools/network/dns-lookup",
      );
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("await a shipped toolkit's async kernel-argument map and hand it the workspace, never a Promise", async () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kargs-"));
    try {
      const calls: [string, unknown][] = [];
      const ran = await tools.invoke(
        { appRoot: process.cwd(), workspaceRoot },
        "tools/developer/dev-runner#pip_show",
        { package: "pip" },
        {
          allowDisabled: true,
          kernel: async (name, args) => {
            calls.push([name, args]);
            return { ok: true };
          },
        },
      );
      expect(ran.ok).toBe(true);
      expect(calls).toHaveLength(1);
      const args = calls[0]?.[1];
      expect(args).not.toBeInstanceOf(Promise);
      expect(args).toMatchObject({ package: "pip" });
      expect(typeof (args as Record<string, unknown>)["python"]).toBe("string");
      // Runtime keys never reach the kernel.
      expect(Object.keys(args as object)).not.toContain("root");
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("have no direct path into the kernel's Python any more", () => {
    expect(fs.existsSync(path.join(process.cwd(), "electron", "kernel-tool-run.cjs"))).toBe(false);
    const runtime = fs.readFileSync(path.join(process.cwd(), "electron", "tools.cjs"), "utf8");
    expect(runtime).not.toMatch(/child_process|kernel-tool-run/);
  });
});

describe("arguments and the run journal", () => {
  it("validates the allowed schema subset and coerces plain strings", () => {
    const schema = strict(
      {
        n: { type: "integer", minimum: 1, maximum: 6, default: 2 },
        on: { type: "boolean" },
        tags: { type: "array", items: { type: "string", maxLength: 3 } },
      },
      [],
    );
    expect(tools.validateArgs(schema, { on: "true" })).toMatchObject({
      ok: true,
      value: { n: 2, on: true },
    });
    const bad = tools.validateArgs(schema, { n: 9, tags: ["long-tag"], zap: 1 });
    expect(bad.ok).toBe(false);
    expect(bad.errors).toEqual([
      "n must be at most 6",
      "tags[0] is longer than 3 characters",
      "zap is not a parameter",
    ]);
    expect(tools.validateArgs(strict({ q: str }, ["q"]), {}).errors).toEqual(["q is required"]);
  });

  it("journals every run without its input, and reads it back newest first", async () => {
    const roots = fixture();
    const seen: Record<string, unknown>[] = [];
    const onRun = (entry: Record<string, unknown>) => {
      seen.push(entry);
      tools.recordRun(roots.workspaceRoot, entry);
    };
    await tools.invoke(
      roots,
      "tools/text/base64-encode",
      { text: "secret words" },
      { onRun, decision: "allow" },
    );
    await tools.invoke(roots, "tools/text/wire-kit#peek", {}, { onRun, allowDisabled: true });
    expect(seen.map((entry) => entry["action"])).toEqual(["encode", "peek"]);
    const log = fs.readFileSync(path.join(roots.workspaceRoot, "logs", "tool-runs.jsonl"), "utf8");
    expect(log).not.toContain("secret words");
    expect(log).not.toContain("s3cret");
    const runs = tools.runs(roots.workspaceRoot, "tools/text/wire-kit");
    expect(runs.map((row) => row["action"])).toEqual(["peek", "encode"]);
    expect(runs[1]).toMatchObject({
      ok: true,
      risk: "safe",
      decision: "allow",
      via: "tools/text/base64-encode",
    });
    expect(tools.runs(roots.workspaceRoot, "tools/text/wire-kit#encode")).toHaveLength(1);
  });

  it("rotates the journal at 1 MB and keeps two files", () => {
    const workspaceRoot = temp();
    const file = path.join(workspaceRoot, "logs", "tool-runs.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ id: "old", ok: true })}\n`.repeat(50000));
    expect(fs.statSync(file).size).toBeGreaterThan(1024 * 1024);
    tools.recordRun(workspaceRoot, { id: "tools/x/y", action: "a", ok: false, error: "e" });
    expect(fs.existsSync(path.join(workspaceRoot, "logs", "tool-runs.1.jsonl"))).toBe(true);
    expect(fs.readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1);
    expect(tools.runs(workspaceRoot, "tools/x/y")).toEqual([
      expect.objectContaining({ id: "tools/x/y", ok: false, error: "e" }),
    ]);
  });
});

describe("observability", () => {
  it("records the last catalog tool id the same way baseline skills do", () => {
    noteObserve({ tool: "tools/text/base64-encode" });
    expect(observeBrain().tool).toBe("tools/text/base64-encode");
  });
});

describe("desktop IPC wiring", () => {
  const main = fs.readFileSync(path.join(process.cwd(), "electron/main.cjs"), "utf8");
  const preload = fs.readFileSync(path.join(process.cwd(), "electron/preload.cjs"), "utf8");
  const core = fs.readFileSync(
    path.join(process.cwd(), "src/lib/friday/brain/core-brain.ts"),
    "utf8",
  );

  it("lists and invokes through capabilityRoots() so app packs are visible", () => {
    expect(main).toContain("fridayTools.list(capabilityRoots())");
    expect(main).toMatch(/const roots = capabilityRoots\(\);[\s\S]*?fridayTools\.invoke\(roots,/);
    // Running a switched-off tool (Test selected) is honoured only for FRIDAY's own window.
    expect(main).toContain(
      "allowDisabled: Boolean(options && options.allowDisabled) && fromMainWindow(e)",
    );
    expect(preload).toContain("toolpacks:invoke");
    expect(preload).toContain("options || {}");
    expect(core).toContain('stage?.("agents.tools"');
    expect(core).toContain("noteObserve({ tool:");
  });
});
