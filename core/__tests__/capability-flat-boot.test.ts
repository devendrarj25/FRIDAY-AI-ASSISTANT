/**
 * The flat boot of the capability manager: a workspace with 1000 plugins, 100 MCP servers and 50 models registers
 * everything and starts nothing. No process is spawned, no plugin code is required, no MCP server or model is touched,
 * and the registry answers from one cached view. Counters and spies prove it, not a wall clock. Fixtures live in temp
 * folders; nothing real is started.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const caps = require_("../../electron/capabilities.cjs");
const plugins = require_("../../electron/plugins.cjs");
const servers = require_("../../electron/mcp-servers.cjs");
const { createMcpSessions } = require_("../../electron/mcp-sessions.cjs");
const childProcess = require_("node:child_process");

type Any = any;

let root = "";
beforeEach(() => {
  root = makeTemp("friday-flat-boot-");
  caps.resetIndex();
  caps.configureIndex({ cacheDir: null });
  plugins.resetRuntime();
});
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  caps.setFacts("model-local", []);
  caps.setFacts("model-cloud", []);
  caps.configureIndex({ cacheDir: null });
  caps.resetIndex();
  removeTemp(root);
  vi.restoreAllMocks();
});

describe("1000 plugins, 100 MCP servers and 50 models", () => {
  it("boot spawns 0 processes, requires 0 extension files and serves the registry from one cache", async () => {
    const marker = path.join(root, "ran.txt");
    for (let i = 0; i < 1000; i += 1) {
      const id = `p${String(i).padStart(4, "0")}`;
      const dir = path.join(root, "plugins", id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "manifest.json"),
        JSON.stringify({ id, name: id, version: "1.0.0", entry: "index.cjs", tools: ["ping"] }),
      );
      fs.writeFileSync(
        path.join(dir, "index.cjs"),
        `require("fs").appendFileSync(${JSON.stringify(marker)}, "x");module.exports={register(){}}`,
      );
    }
    const mcpFile = path.join(root, servers.FILE);
    fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
    fs.writeFileSync(
      mcpFile,
      JSON.stringify({
        schema: 1,
        servers: Array.from({ length: 100 }, (_, i) => ({
          id: `srv${i}`,
          name: `Server ${i}`,
          transport: "stdio",
          command: "definitely-not-run",
          args: [],
        })),
        catalogs: {},
        pins: {},
      }),
    );
    caps.setFacts(
      "model-local",
      Array.from({ length: 30 }, (_, i) => ({
        id: `local-${i}`,
        engine: "ollama",
        ramMb: 4000,
        coldLoadMs: 3000,
      })),
    );
    caps.setFacts(
      "model-cloud",
      Array.from({ length: 20 }, (_, i) => ({
        id: `cloud-${i}`,
        provider: "p",
        costClass: "free",
        freeEvidence: "official",
        hasKey: true,
      })),
    );

    const spawn = vi.spyOn(childProcess, "spawn");
    const exec = vi.spyOn(childProcess, "execFile");
    const fork = vi.spyOn(childProcess, "fork");
    const execSync = vi.spyOn(childProcess, "execFileSync");
    const calls: string[] = [];
    const pool = {
      start: async () => (calls.push("start"), { tools: [], commands: [] }),
      request: async () => (calls.push("request"), { ok: true, result: "x", events: [] }),
      close: () => calls.push("close"),
      closeAll: () => 0,
      sweep: () => [],
      stats: () => ({ live: 0, cap: 2 }),
    };
    plugins.configureForTests({ pool });

    const services: Any = {
      log: () => {},
      emit: () => {},
      on: () => () => {},
      kernel: async () => ({}),
      workspaceRoot: () => root,
    };
    const results = await plugins.loadEnabled(root, services);
    expect(results).toHaveLength(1000);
    expect(results.every((r: Any) => r.ok && r.registered)).toBe(true);

    const sessions = createMcpSessions({ root: () => root, credentials: { getSecret: () => "" } });
    const rows = servers.list(root);
    expect(rows).toHaveLength(100);
    expect(rows.every((r: Any) => r.autostart === false)).toBe(true);
    expect(sessions.status().running).toEqual([]);

    const scansBefore = caps.indexStats().scans;
    const first = caps.rows({ appRoot: null, workspaceRoot: root });
    for (let i = 0; i < 50; i += 1) caps.rows({ appRoot: null, workspaceRoot: root });
    expect(caps.indexStats().scans - scansBefore).toBeLessThanOrEqual(1);
    expect(first.filter((r: Any) => r.kind === "model-local")).toHaveLength(30);
    expect(first.filter((r: Any) => r.kind === "model-cloud")).toHaveLength(20);
    expect(
      caps.getRow({ appRoot: null, workspaceRoot: root }, "local-7", "model-local"),
    ).not.toBeNull();

    expect(spawn).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(fork).not.toHaveBeenCalled();
    expect(execSync).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
    expect(plugins.status()).toMatchObject({ registered: 1000, active: [] });
    await sessions.stopAll("test-end");
  });
});
