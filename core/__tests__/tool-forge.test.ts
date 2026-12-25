/**
 * Tool forge: the coder model writes a v2 manifest (named actions, strict params) and one run(input) → every action's
 * example runs in the sandbox → the tier is read from the code and can only go up → owner approval → the pack is
 * written with every action off → after the installed copy passes its own sandbox test only the safe actions are on;
 * write and exec actions wait for the owner. A written tool can never reach the kernel.
 */
import { describe, expect, it } from "vitest";
import { forgeTool, type ToolForgeHost } from "../../src/lib/friday/brain/tool-forge";
import {
  deriveRisk,
  sanitizeForgedManifest,
  strictParams,
} from "../../src/lib/friday/brain/tool-forge-engine";
import type { GovAction, GovItem } from "../../src/lib/friday/self/governance";

const SAFE_CODE = `async function run(input) {
  const m = /(-?\\d+(?:\\.\\d+)?)/.exec(String(input.text || "0"));
  if (input.action === "to_f") return { ok: true, value: Number(m[1]) * 9 / 5 + 32 };
  return { ok: true, value: (Number(m[1]) - 32) * 5 / 9 };
}
module.exports = { run };`;

const WRITE_CODE = `const fs = require("fs");
async function run(input) { fs.writeFileSync(input.path, "x"); return { ok: true }; }
module.exports = { run };`;

const EXEC_CODE = `const cp = require("child_process");
async function run() { return { ok: true, value: cp.execSync("whoami").toString() }; }
module.exports = { run };`;

const manifest = (actions: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    name: "Temperature",
    summary: "Convert temperatures",
    keywords: ["celsius"],
    actions,
    ...extra,
  });

const draft = (json: string, code: string) =>
  `\`\`\`json\n${json}\n\`\`\`\n\n\`\`\`js\n${code}\n\`\`\``;

type Seen = {
  verified: { sample: unknown; allowNetwork: boolean | undefined }[];
  written: Record<string, unknown>[];
  submitted: GovAction[];
  installedChecks: string[];
};

function host(
  text: string,
  options: { approve?: boolean; installedOk?: boolean; sandboxOk?: boolean } = {},
) {
  const seen: Seen = { verified: [], written: [], submitted: [], installedChecks: [] };
  const h: ToolForgeHost = {
    complete: async () => ({ ok: true, text }),
    verify: async (candidate) => {
      seen.verified.push({ sample: candidate.sample, allowNetwork: candidate.allowNetwork });
      return options.sandboxOk === false ? { ok: false, output: "boom" } : { ok: true, ms: 3 };
    },
    write: async (pack) => {
      seen.written.push(pack);
      return { ok: true, id: `tools/${String(pack["category"])}/${String(pack["id"])}` };
    },
    verifyInstalled: async (id) => {
      seen.installedChecks.push(id);
      return options.installedOk === false ? { ok: false, error: "smoke failed" } : { ok: true };
    },
    submit: async (action: GovAction): Promise<GovItem> => {
      seen.submitted.push(action);
      if (options.approve === false)
        return {
          id: "g",
          kind: action.kind,
          title: action.title,
          rationale: "",
          risk: action.risk,
          evidence: [],
          stage: "rejected",
          createdAt: 0,
          updatedAt: 0,
          logs: [],
        } as unknown as GovItem;
      const result = await action.apply();
      return {
        id: "g",
        kind: action.kind,
        title: action.title,
        rationale: "",
        risk: action.risk,
        evidence: [],
        stage: result.ok ? "completed" : "failed",
        createdAt: 0,
        updatedAt: 0,
        logs: [],
      } as unknown as GovItem;
    },
  };
  return { h, seen };
}

describe("the tier read from the code", () => {
  it("processes and sockets are exec, file changes are write, anything else keeps its tier", () => {
    expect(deriveRisk(EXEC_CODE)).toBe("exec");
    expect(deriveRisk("const net = require('net'); net.connect(80)")).toBe("exec");
    expect(deriveRisk("require('worker_threads')")).toBe("exec");
    expect(deriveRisk(WRITE_CODE)).toBe("write");
    expect(deriveRisk("await fs.promises.unlink(p)")).toBe("write");
    expect(deriveRisk(SAFE_CODE)).toBe("safe"); // a RegExp .exec() is not a process
    expect(deriveRisk("return 1", ["exec"])).toBe("exec");
    // Hidden loads and code built at run time are exec too, like the main process's own check.
    expect(deriveRisk('const m = require("child_" + "process")')).toBe("exec");
    expect(deriveRisk("const m = await import(name)")).toBe("exec");
    expect(deriveRisk("eval(src)")).toBe("exec");
    expect(deriveRisk("new Function('return 1')")).toBe("exec");
    expect(deriveRisk("process.binding('fs')")).toBe("exec");
    expect(deriveRisk("fs.symlinkSync(a, b)")).toBe("write");
    expect(deriveRisk('const crypto = require("node:crypto"); return /x/.exec(s)')).toBe("safe");
  });
});

describe("the forged manifest", () => {
  it("is made strict and safe: no kernel reach, every action off, unknown tier is exec", () => {
    const clean = sanitizeForgedManifest(
      {
        name: "X",
        actions: {
          go: {
            risk: "bogus",
            kernelTool: "shell.cmd",
            mirrors: ["fs.write"],
            default: "on",
            sensitive: true,
            params: {
              type: "object",
              properties: { text: { type: "string", pattern: ".*" }, prompt: { type: "string" } },
              required: ["text", "nope"],
              additionalProperties: true,
            },
            example: { text: "a", action: "other" },
          },
          "Bad Name!": { risk: "safe" },
        },
      },
      { goal: "x", risk: "safe" },
    );
    expect(Object.keys(clean.actions)).toEqual(["go"]);
    const go = clean.actions["go"]!;
    expect(go).toMatchObject({
      risk: "exec",
      default: "off",
      sensitive: false,
      example: { text: "a" },
    });
    expect(go).not.toHaveProperty("kernelTool");
    expect(go).not.toHaveProperty("mirrors");
    expect(go.params).toEqual({
      type: "object",
      additionalProperties: false,
      properties: { text: { type: "string" } },
      required: ["text"],
    });
  });

  it("with no usable manifest the tool is one action run, typed from the sample", () => {
    const clean = sanitizeForgedManifest(null, {
      goal: "count words",
      risk: "write",
      sample: { text: "a b", limit: 3 },
    });
    expect(Object.keys(clean.actions)).toEqual(["run"]);
    expect(clean.actions["run"]!.risk).toBe("write");
    expect(clean.actions["run"]!.params.properties).toEqual({
      text: { type: "string" },
      limit: { type: "number" },
    });
    expect(strictParams({ type: "object" })).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {},
      required: [],
    });
  });
});

describe("forging a tool", () => {
  it("tests every action, installs all off, then only the safe actions are on", async () => {
    const text = draft(
      manifest({
        to_f: {
          summary: "Celsius to Fahrenheit",
          risk: "safe",
          params: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          example: { text: "100" },
        },
        to_c: {
          summary: "Fahrenheit to Celsius",
          risk: "write",
          params: { type: "object", properties: { text: { type: "string" } } },
          example: { text: "212" },
        },
      }),
      SAFE_CODE,
    );
    const { h, seen } = host(text);
    const run = await forgeTool({ goal: "convert temperatures", category: "math" }, { host: h });
    expect(run.stage).toBe("done");
    expect(seen.verified.map((v) => v.sample)).toEqual([
      { text: "100", action: "to_f" },
      { text: "212", action: "to_c" },
    ]);
    expect(seen.verified.every((v) => v.allowNetwork === false)).toBe(true);
    expect(seen.submitted).toHaveLength(1);
    expect(seen.submitted[0]).toMatchObject({ kind: "install", risk: "review" });
    const pack = seen.written[0]!;
    expect(pack).toMatchObject({
      schema: 2,
      tree: "tools",
      category: "math",
      enabled: false,
      risk: "write",
    });
    const actions = pack["actions"] as Record<
      string,
      { default: string; risk: string; approvalPrompt?: string }
    >;
    expect(Object.values(actions).every((a) => a.default === "off")).toBe(true);
    expect(actions["to_c"]!.approvalPrompt).toMatch(/Allow this\?/);
    expect(seen.installedChecks).toEqual(["tools/math/convert-temperatures"]);
    expect(run.enabledActions).toEqual(["to_f"]);
    expect(run.waitingActions).toEqual(["to_c"]);
    expect(run.summary).toMatch(/On: to_f\. Waiting for your switch on the Tools page: to_c\./);
  });

  it("raises a tool the code shows writes files, and never lowers it", async () => {
    const text = draft(
      manifest({
        save: {
          risk: "safe",
          example: { path: "a.txt" },
          params: { type: "object", properties: { path: { type: "string" } } },
        },
      }),
      WRITE_CODE,
    );
    const { h, seen } = host(text);
    const run = await forgeTool("save a note", { host: h, risk: "safe" });
    expect(run.risk).toBe("write");
    expect((seen.written[0]!["actions"] as Record<string, { risk: string }>)["save"]!.risk).toBe(
      "write",
    );
    expect(run.enabledActions).toEqual([]);
    expect(run.waitingActions).toEqual(["save"]);
  });

  it("a tool that starts processes is exec and asks with the highest scrutiny", async () => {
    const { h, seen } = host(draft(manifest({ who: { risk: "safe" } }), EXEC_CODE));
    const run = await forgeTool("tell me who is logged in", { host: h });
    expect(run.risk).toBe("exec");
    expect(seen.submitted[0]!.risk).toBe("risky");
    expect(run.enabledActions).toEqual([]);
  });

  it("network is allowed in the sandbox only for the exact permission", async () => {
    const text = draft(manifest({ go: { risk: "safe" } }, { permissions: ["web-ish"] }), SAFE_CODE);
    const a = host(text);
    await forgeTool({ goal: "fetch a page", permissions: ["netstat"] }, { host: a.h });
    expect(a.seen.verified[0]!.allowNetwork).toBe(false);
    const b = host(text);
    await forgeTool({ goal: "fetch a page", permissions: ["network"] }, { host: b.h });
    expect(b.seen.verified[0]!.allowNetwork).toBe(true);
  });

  it("nothing is written when the owner says no, or when the sandbox keeps failing", async () => {
    const no = host(draft(manifest({ go: { risk: "safe" } }), SAFE_CODE), { approve: false });
    const rejected = await forgeTool("x tool goal", { host: no.h });
    expect(rejected.stage).toBe("failed");
    expect(rejected.error).toMatch(/did not approve/);
    expect(no.seen.written).toEqual([]);
    const broken = host(draft(manifest({ go: { risk: "safe" } }), SAFE_CODE), { sandboxOk: false });
    const failed = await forgeTool("x tool goal", { host: broken.h, maxAttempts: 2 });
    expect(failed.stage).toBe("failed");
    expect(broken.seen.submitted).toEqual([]);
    expect(broken.seen.written).toEqual([]);
  });

  it("a copy that fails its installed test keeps every action off", async () => {
    const { h } = host(draft(manifest({ go: { risk: "safe" } }), SAFE_CODE), {
      installedOk: false,
    });
    const run = await forgeTool("x tool goal", { host: h });
    expect(run.enabledActions).toEqual([]);
    expect(run.summary).toMatch(/failed its sandbox test, so every action stays off/);
  });
});

describe("the catalogue as the renderer reads it", () => {
  it("reads actions from an array or a map, and a missing state reads safely", async () => {
    const { normalizeToolActions, toolStateSummary, normalizeToolAliases } =
      await import("../../src/lib/friday/capability-trees");
    const fromMap = normalizeToolActions({
      list: { risk: "safe", default: "on", enabled: true },
      wipe: { risk: "write" },
      dump: { risk: "exec", sensitive: true, enabled: true, default: "on" },
      odd: { risk: "nonsense" },
      kernel: { risk: "safe", effectiveRisk: "exec", kernelTool: "app.launch", enabled: true },
    });
    expect(fromMap.map((a) => [a.name, a.risk, a.effectiveRisk, a.default, a.enabled])).toEqual([
      ["list", "safe", "safe", "on", true],
      ["wipe", "write", "write", "ask", true],
      ["dump", "exec", "exec", "off", true], // the main process's own switch is reported as it is
      ["odd", "exec", "exec", "off", false],
      ["kernel", "safe", "exec", "on", true],
    ]);
    expect(fromMap[2]!.sensitive).toBe(true);
    expect(toolStateSummary(fromMap.slice(0, 1))).toBe("on");
    expect(toolStateSummary(fromMap.slice(1, 2))).toBe("asks");
    expect(toolStateSummary(fromMap.slice(0, 4))).toBe("partly");
    expect(toolStateSummary(fromMap.slice(3, 4))).toBe("off");
    expect(
      normalizeToolAliases({ "tools/a/b": { action: "x", preset: { k: 1 } }, bad: {} }),
    ).toEqual({
      "tools/a/b": { action: "x", preset: { k: 1 } },
    });
  });

  it("the batch switch needs the desktop app and sends nothing without it", async () => {
    const { setCapabilitiesEnabled } = await import("../../src/lib/friday/capability-trees");
    expect(await setCapabilitiesEnabled([])).toEqual({ ok: true, applied: [], refused: [] });
    const out = await setCapabilitiesEnabled([
      { id: "tools/text/text-toolkit#encode", enabled: true },
    ]);
    expect(out.ok).toBe(false);
  });

  it("listToolPacks keeps actions and aliases, and an unknown tier reads as exec", async () => {
    const g = globalThis as unknown as { window?: unknown };
    const before = g.window;
    g.window = {
      friday: {
        listToolPacks: async () => ({
          ok: true,
          tools: [
            {
              id: "tools/text/text-toolkit",
              name: "Text Toolkit",
              risk: "safe",
              enabled: true,
              origin: "app",
              actions: [{ name: "encode", risk: "safe", default: "on", enabled: true }],
              aliases: {
                "tools/text/base64-encode": { action: "encode", preset: { codec: "base64" } },
              },
            },
            { id: "tools/custom/odd", name: "Odd", risk: "weird", enabled: true },
          ],
        }),
      },
    };
    try {
      const { listToolPacks } = await import("../../src/lib/friday/brain/tool-forge");
      const tools = await listToolPacks();
      expect(tools[0]).toMatchObject({
        stateSummary: "on",
        actions: [expect.objectContaining({ name: "encode", enabled: true })],
        aliases: { "tools/text/base64-encode": { action: "encode", preset: { codec: "base64" } } },
      });
      expect(tools[1]!.risk).toBe("exec");
      expect(tools[1]!.actions).toBeUndefined();
    } finally {
      g.window = before;
    }
  });
});
