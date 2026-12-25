// The Live conversation is offered the same safe catalogue the kernel's model sees, and every function call it sends
// goes to main's one tool gate (desktopToolCall): only a safe, on action runs; anything else needs the owner.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  liveToolVerdict,
  liveToolsNow,
} from "../../src/lib/friday/voice-engine/live-conversation-glue";

const require = createRequire(import.meta.url);
const bridge = require("../../electron/tool-model-bridge.cjs");
const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("Live function declarations", () => {
  it("lists only safe catalogue tools, named by their wire name, at most 64", () => {
    const tools = Array.from({ length: 70 }, (_, i) => ({
      wire: `tk__clock__now_${i}`,
      description: "Clock · now",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      risk: "safe",
    }));
    tools.unshift({
      wire: "tk__shell__run",
      description: "x",
      parameters: {},
      risk: "exec",
    } as never);
    const out = bridge.liveToolDeclarations(tools);
    expect(out).toHaveLength(64);
    expect(out[0].name).toBe("tk__clock__now_0");
    expect(out.some((t: { name: string }) => t.name === "tk__shell__run")).toBe(false);
    expect(out[0].parameters).toEqual({ type: "object", properties: {} });
  });

  it("gives the everyday core its places first, then the owner's habits, then every other toolkit", () => {
    const runtime = require("../../electron/tools.cjs");
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    let tools: { wire: string; toolkit: string; action: string; runs?: number }[];
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      tools = bridge.buildToolCatalog(
        runtime.list({ appRoot: ROOT, workspaceRoot: null }).tools,
      ).tools;
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    const byWire = new Map(tools.map((tool) => [tool.wire, tool]));
    const kits = (names: string[]) => new Set(names.map((name) => byWire.get(name)!.toolkit)).size;
    const namesOf = (list: unknown[]) =>
      bridge.liveToolDeclarations(list).map((tool: { name: string }) => tool.name) as string[];
    const idOf = (tool: { toolkit: string; action: string }) => `${tool.toolkit}#${tool.action}`;

    const plain = namesOf(tools);
    expect(plain).toHaveLength(64);
    expect(new Set(plain).size).toBe(64);
    // Every core action exists, is safe and leads the list.
    expect(plain.slice(0, bridge.LIVE_CORE.length).map((name) => idOf(byWire.get(name)!))).toEqual(
      bridge.LIVE_CORE,
    );
    expect(kits(plain)).toBeGreaterThanOrEqual(35);

    // What the owner uses most follows, and even one busy toolkit leaves room for the others.
    const busy = tools.map((tool) =>
      tool.toolkit === "tools/developer/git-code" ? { ...tool, runs: 40 } : tool,
    );
    busy.find((tool) => tool.wire === "tk__text-toolkit__slug")!.runs = 99;
    const used = namesOf(busy);
    expect(used).toHaveLength(64);
    expect(used[bridge.LIVE_CORE.length]).toBe("tk__text-toolkit__slug");
    expect(kits(used)).toBeGreaterThanOrEqual(35);
  });

  it("reduces a JSON schema to the Live subset", () => {
    expect(
      bridge.liveSchema({
        $schema: "x",
        type: "object",
        additionalProperties: false,
        required: ["city"],
        properties: {
          city: { type: ["string", "null"], description: "City", pattern: "^a" },
          days: { type: "array", items: { type: "integer", minimum: 1 } },
        },
      }),
    ).toEqual({
      type: "object",
      required: ["city"],
      properties: {
        city: { type: "string", nullable: true, description: "City" },
        days: { type: "array", items: { type: "integer", minimum: 1 } },
      },
    });
    expect(bridge.liveSchema(null)).toEqual({ type: "object" });
  });
});

describe("Live function calls", () => {
  it("runs through main's gate and answers with its output", async () => {
    const liveToolCall = vi.fn(async () => ({ ok: true, output: "fenced data" }));
    const verdict = await liveToolVerdict(
      { id: "1", name: "tk__clock__now", args: { zone: "IST" } },
      { liveToolCall },
    );
    expect(liveToolCall).toHaveBeenCalledWith("tk__clock__now", { zone: "IST" });
    expect(verdict).toEqual({ ok: true, result: "fenced data" });
  });

  it("passes a refusal back and never approves on its own", async () => {
    const verdict = await liveToolVerdict(
      { id: "2", name: "tk__files__delete", args: [] as never },
      {
        liveToolCall: async () => ({
          ok: false,
          needsOwner: true,
          error: "needs the owner's approval",
        }),
      },
    );
    expect(verdict).toEqual({ ok: false, error: "needs the owner's approval" });
    expect(await liveToolVerdict({ id: "3", name: "x", args: {} }, null)).toMatchObject({
      ok: false,
    });
  });

  it("offers no tools when the bridge is missing or refuses", async () => {
    expect(await liveToolsNow(null)).toEqual([]);
    expect(
      await liveToolsNow({
        liveTools: async () => ({ ok: false, tools: [] }),
      }),
    ).toEqual([]);
    expect(
      await liveToolsNow({
        liveTools: async () => {
          throw new Error("down");
        },
      }),
    ).toEqual([]);
  });

  it("main answers both channels only for FRIDAY's own window, through desktopToolCall", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(
      /ipcMain\.handle\("live:tools", \(e\) => \{\s*if \(!fromMainWindow\(e\)\)/,
    );
    expect(main).toMatch(
      /ipcMain\.handle\("live:tool-call", async \(e, wire, args\) => \{\s*if \(!fromMainWindow\(e\)\)[\s\S]{0,200}desktopToolCall\(\{ wire: String\(wire \|\| ""\), args \}, \{ cloud: true \}\)/,
    );
    const preload = read("electron/preload.cjs");
    expect(preload).toContain('liveTools: () => ipcRenderer.invoke("live:tools"),');
    expect(preload).toContain('ipcRenderer.invoke("live:tool-call", String(wire || ""), args)');
  });
});
