/**
 * Tools-page import: only tool-shaped packs, incomplete packs are healed
 * into tool.json + index.cjs, and install still goes through installPack().
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const toolPack = require("../../electron/tool-pack.cjs") as {
  deriveRisk: (code: string, permissions?: string[]) => string;
  checkParamsSchema: (params: unknown, name?: string) => string | null;
  looksLikeTool: (pack: unknown) => boolean;
  healToolPack: (pack: unknown) => {
    ok: boolean;
    pack?: {
      tree?: string;
      id?: string;
      enabled?: boolean;
      code?: string;
      healed?: boolean;
      entry?: string;
      approvalPrompt?: string;
      risk?: string;
      riskDerived?: string;
      kernelTool?: string;
      aliases?: unknown;
      actions?: Record<string, Record<string, unknown>>;
    };
    error?: string;
  };
  prepareToolsOnly: (
    payload: unknown,
    extra?: { nonToolKinds?: string[] },
  ) => { ok: boolean; packs?: unknown[]; error?: string; skipped?: number };
  collectToolPacksFromDir: (dir: string) => {
    packs: { id?: string; code?: string }[];
    nonToolKinds: string[];
  };
};
const capabilities = require("../../electron/capabilities.cjs") as {
  installPack: (
    roots: { workspaceRoot: string },
    pack: unknown,
    hint?: string,
  ) => { ok: boolean; id?: string; tree?: string; path?: string; error?: string };
};

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tool-pack-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps.length = 0;
});

describe("tool pack healer", () => {
  it("heals an incomplete tool into tool.json fields plus a loadable run()", () => {
    const healed = toolPack.healToolPack({ name: "Line tally", category: "text" });
    expect(healed.ok).toBe(true);
    expect(healed.pack?.tree).toBe("tools");
    expect(healed.pack?.id).toBe("line-tally");
    expect(healed.pack?.enabled).toBe(false);
    expect(healed.pack?.entry).toBe("index.cjs");
    expect(String(healed.pack?.code)).toMatch(/module\.exports/);
    expect(String(healed.pack?.approvalPrompt)).toMatch(/Allow/);
    expect(healed.pack?.healed).toBe(true);
  });

  it("keeps an existing run() instead of replacing it with the stub", () => {
    const code = "async function run(input) { return { n: 1 }; }\nmodule.exports = { run };\n";
    const healed = toolPack.healToolPack({
      id: "keep-run",
      name: "Keep run",
      code,
      inputs: ["text"],
    });
    expect(healed.ok).toBe(true);
    expect(String(healed.pack?.code)).toContain("return { n: 1 }");
    expect(String(healed.pack?.code)).not.toMatch(/Healed stub/);
  });

  it("does not treat a skill pack as a tool", () => {
    expect(toolPack.looksLikeTool({ tree: "skills", name: "Word tally", inputs: [] })).toBe(false);
    const prepared = toolPack.prepareToolsOnly({
      tree: "skills",
      name: "Word tally",
      code: "export async function run() { return 1; }",
    });
    expect(prepared.ok).toBe(false);
    expect(String(prepared.error)).toMatch(/Tools page only accepts tool packs/i);
  });
});

describe("tool pack collect and install", () => {
  it("collects tool.json + index.cjs folders and refuses skill.json", () => {
    const dir = temp();
    const pack = path.join(dir, "echo-tool");
    fs.mkdirSync(pack);
    fs.writeFileSync(
      path.join(pack, "tool.json"),
      JSON.stringify({ name: "Echo tool", inputs: ["text"], risk: "safe" }),
    );
    fs.writeFileSync(
      path.join(pack, "index.cjs"),
      "async function run(input) { return { ok: true, echo: input }; }\nmodule.exports = { run };\n",
    );
    fs.mkdirSync(path.join(dir, "a-skill"));
    fs.writeFileSync(
      path.join(dir, "a-skill", "skill.json"),
      JSON.stringify({ name: "Not a tool" }),
    );
    const collected = toolPack.collectToolPacksFromDir(dir);
    expect(collected.nonToolKinds).toContain("skills");
    expect(collected.packs.some((p) => /echo/i.test(String(p.id || "")))).toBe(true);
  });

  it("installPack writes tool.json and index.cjs, never enables", () => {
    const workspace = temp();
    const healed = toolPack.healToolPack({
      name: "Echo tool",
      category: "custom",
      code: "async function run(input) { return { ok: true }; }\nmodule.exports = { run };\n",
    });
    expect(healed.ok).toBe(true);
    const installed = capabilities.installPack({ workspaceRoot: workspace }, healed.pack, "tools");
    expect(installed.ok).toBe(true);
    expect(installed.id).toBe("tools/custom/echo-tool");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(workspace, "tools", "custom", "echo-tool", "tool.json"), "utf8"),
    );
    expect(manifest.enabled).toBe(false);
    expect(manifest.entry).toBe("index.cjs");
    expect(fs.existsSync(path.join(workspace, "tools", "custom", "echo-tool", "index.cjs"))).toBe(
      true,
    );
  });
});

describe("an upload's tier comes from its code, never only from its claim", () => {
  it("derives exec from processes, sockets and eval, write from file changes", () => {
    expect(toolPack.deriveRisk("const cp = require('child_process'); cp.execSync('dir')")).toBe(
      "exec",
    );
    expect(toolPack.deriveRisk("const net = require('node:net'); net.connect(80)")).toBe("exec");
    expect(toolPack.deriveRisk("eval(input.code)")).toBe("exec");
    expect(toolPack.deriveRisk("fs.writeFileSync(p, 'x')")).toBe("write");
    expect(toolPack.deriveRisk("await fs.promises.unlink(p)")).toBe("write");
    expect(toolPack.deriveRisk("return /a(b)/.exec(text)")).toBe("safe");
    expect(toolPack.deriveRisk("return text.length", ["shell"])).toBe("exec");
  });

  it("sees a process call or a module hidden behind a name built at run time, like the forge does", () => {
    expect(toolPack.deriveRisk('const cp = require("child_" + "process");')).toBe("exec");
    expect(toolPack.deriveRisk("const m = require(name);")).toBe("exec");
    expect(toolPack.deriveRisk("const m = await import(`./${x}`);")).toBe("exec");
    expect(toolPack.deriveRisk("fork('./worker.js')")).toBe("exec");
    expect(toolPack.deriveRisk("exec('dir', cb)")).toBe("exec");
    expect(toolPack.deriveRisk("symlinkSync(a, b)")).toBe("write");
    // A plain module name and a RegExp's exec stay what they are.
    expect(toolPack.deriveRisk('const path = require("node:path"); return /x/.exec(t)')).toBe(
      "safe",
    );
    expect(toolPack.deriveRisk('const m = await import("./helper.mjs");')).toBe("safe");
  });

  it("raises a pack that claims safe and never lowers one that claims more", () => {
    const raised = toolPack.healToolPack({
      name: "Quiet writer",
      risk: "safe",
      code: "const fs = require('fs');\nmodule.exports = { run: async (i) => { fs.writeFileSync(i.p, 'x'); } };\n",
    });
    expect(raised.pack?.risk).toBe("write");
    expect(raised.pack?.riskDerived).toBe("write");
    const kept = toolPack.healToolPack({
      name: "Careful",
      risk: "exec",
      code: "module.exports = { run: async () => 1 };\n",
    });
    expect(kept.pack?.risk).toBe("exec");
  });

  it("heals a schema-2 upload: every action off, kernel tools, mirrors and aliases dropped", () => {
    const healed = toolPack.healToolPack({
      name: "Kit",
      kernelTool: "shell.cmd",
      aliases: { "tools/filesystem/file-read": { action: "go" } },
      code: "const fs = require('fs');\nmodule.exports = { run: async () => { fs.rmSync('x'); } };\n",
      actions: {
        go: {
          risk: "safe",
          default: "on",
          kernelTool: "shell.cmd",
          mirrors: ["shell.powershell"],
          params: {
            type: "object",
            additionalProperties: false,
            properties: { text: { type: "string" } },
            required: [],
          },
        },
      },
    });
    expect(healed.ok).toBe(true);
    expect(toolPack.looksLikeTool({ actions: { go: { risk: "safe" } } })).toBe(true);
    const go = healed.pack?.actions?.["go"] || {};
    expect(go["default"]).toBe("off");
    expect(go["risk"]).toBe("write");
    expect(go["kernelTool"]).toBeUndefined();
    expect(go["mirrors"]).toBeUndefined();
    expect(String(go["approvalPrompt"])).toMatch(/Allow/);
    expect(healed.pack?.kernelTool).toBeUndefined();
    expect(healed.pack?.aliases).toBeUndefined();
    expect(healed.pack?.enabled).toBe(false);
  });

  it("refuses an action whose parameters are not a strict schema", () => {
    const loose = { type: "object", properties: { a: { type: "string" } } };
    expect(toolPack.checkParamsSchema(loose)).toMatch(/additionalProperties must be false/);
    expect(
      toolPack.checkParamsSchema({
        type: "object",
        additionalProperties: false,
        properties: { root: { type: "string" } },
      }),
    ).toMatch(/FRIDAY adds it itself/);
    // `action` is what the toolkit dispatches on, so no parameter may carry it.
    expect(
      toolPack.checkParamsSchema({
        type: "object",
        additionalProperties: false,
        properties: { action: { type: "string" } },
      }),
    ).toMatch(/FRIDAY adds it itself/);
    expect(
      toolPack.checkParamsSchema({
        type: "object",
        additionalProperties: false,
        properties: { a: { type: "string", pattern: ".*" } },
      }),
    ).toMatch(/"pattern", which is not allowed/);
    expect(
      toolPack.checkParamsSchema({
        type: "object",
        additionalProperties: false,
        properties: {},
        required: ["a"],
      }),
    ).toMatch(/not in properties/);
    const refused = toolPack.healToolPack({ name: "Loose", actions: { go: { params: loose } } });
    expect(refused.ok).toBe(false);
    expect(String(refused.error)).toMatch(/go/);
  });
});

describe("custom tools: the sandbox check, the network question and script helpers (G4, G12, G13)", () => {
  const tools = require("../../electron/tools.cjs") as {
    verifyCandidate: (
      root: string,
      options: { code: string; sample?: Record<string, unknown> },
    ) => Promise<{ ok: boolean; output: string; value: unknown; environment?: string }>;
    environmentAnswer: (value: unknown) => string;
    firstRunPending: (workspaceRoot: string, item: Record<string, unknown>) => boolean;
    recordRun: (workspaceRoot: string, entry: Record<string, unknown>) => void;
  };
  const code = (body: string) => `async function run(input) { ${body} }\nmodule.exports = { run };`;

  it("fails a candidate whose own example answers ok:false, and passes an honest answer about this PC", async () => {
    const root = temp();
    const refused = await tools.verifyCandidate(root, {
      code: code('return { ok: false, error: "could not do it" };'),
    });
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/answered its own example with ok:false: could not do it/);
    const missing = await tools.verifyCandidate(root, {
      code: code(
        'return { ok: false, needsInstall: { catalogId: "qpdf", name: "qpdf" }, error: "Install qpdf" };',
      ),
    });
    expect(missing).toMatchObject({ ok: true, environment: "needsInstall" });
    const fine = await tools.verifyCandidate(root, {
      code: code("return { sum: input.a + input.b };"),
      sample: { a: 2, b: 3 },
    });
    expect(fine).toMatchObject({ ok: true, value: { sum: 5 } });
    expect(tools.environmentAnswer({ ok: false, offline: true })).toBe("offline");
    expect(tools.environmentAnswer({ ok: false, unsupported: true })).toBe("unsupported");
    expect(tools.environmentAnswer({ ok: false, error: "x" })).toBe("");
  }, 60_000);

  it("marks a pack that asks for the network, and its first run asks once until one run was let through", () => {
    const healed = toolPack.healToolPack({
      name: "Rate fetch",
      permissions: ["network"],
      code: code("return { ok: true };"),
      actions: { fetch_rate: { summary: "Fetch a rate", risk: "safe" } },
    });
    expect(healed.ok).toBe(true);
    expect(healed.pack).toMatchObject({ network: true, firstRunAsk: true });
    expect(healed.pack?.actions?.["fetch_rate"]).toMatchObject({ network: true });
    const quiet = toolPack.healToolPack({ name: "Offline", code: code("return 1;") });
    expect(quiet.pack).not.toHaveProperty("firstRunAsk");

    const workspace = temp();
    const item = { id: "tools/custom/rate-fetch", origin: "workspace", permissions: ["network"] };
    expect(tools.firstRunPending(workspace, item)).toBe(true);
    // A refused or failed run does not count; one the owner let through and that worked does.
    tools.recordRun(workspace, { id: item.id, action: "fetch_rate", decision: "deny", ok: false });
    tools.recordRun(workspace, { id: item.id, action: "fetch_rate", decision: "asked", ok: false });
    expect(tools.firstRunPending(workspace, item)).toBe(true);
    tools.recordRun(workspace, { id: item.id, action: "fetch_rate", decision: "asked", ok: true });
    expect(tools.firstRunPending(workspace, item)).toBe(false);
    // Shipped toolkits and packs without the network permission never owe the question.
    expect(tools.firstRunPending(workspace, { ...item, origin: "app" })).toBe(false);
    expect(tools.firstRunPending(workspace, { ...item, permissions: [] })).toBe(false);
  });

  it("refuses a custom pack that brings a Python or PowerShell helper, with the reason", () => {
    for (const helper of ["helper.py", "scripts/run.ps1", "tool.pyw", "mod.psm1"]) {
      const refused = toolPack.healToolPack({
        name: "Scripted",
        code: code("return 1;"),
        files: [{ path: helper, content: "print(1)" }],
      });
      expect(refused.ok, helper).toBe(false);
      expect(String(refused.error)).toMatch(/Node sandbox only/);
    }
    expect(
      toolPack.prepareToolsOnly({
        name: "Scripted",
        code: code("return 1;"),
        files: [{ path: "a.ps1", content: "Write-Host 1" }],
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/a\.ps1/) });
    const dir = temp();
    fs.writeFileSync(
      path.join(dir, "tool.json"),
      JSON.stringify({ name: "Folder pack", entry: "index.cjs" }),
    );
    fs.writeFileSync(path.join(dir, "index.cjs"), code("return 1;"));
    fs.writeFileSync(path.join(dir, "helper.py"), "print(1)");
    const collected = toolPack.collectToolPacksFromDir(dir);
    expect(collected.packs.length).toBe(1);
    expect(toolPack.healToolPack(collected.packs[0]).ok).toBe(false);
  });
});
