import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const connectors = require_("../../electron/connectors.cjs");
const mcp = require_("../../electron/mcp-client.cjs");

const fixture = path.join(import.meta.dirname, "fixtures", "mcp-fake-server.cjs");
const command = `${process.execPath} ${JSON.stringify(fixture)}`;
const roots: string[] = [];

afterEach(async () => {
  await connectors.stopMcp("test-end");
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const temp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-mcp-connector-"));
  roots.push(root);
  return root;
};

describe("the MCP connector runs on the session manager", () => {
  it("returns only isolated output as data, keeps the catalog while stopped and shows the connector as the first server", async () => {
    const root = temp();
    expect((await connectors.connect(root, "mcp", { command })).ok).toBe(true);
    const sessions = connectors.mcpSessionsFor(root);
    // The check that connected it kept what it read: served with no process running.
    expect(sessions.catalogOf("mcp").tools.map((t: { rawName: string }) => t.rawName)).toContain(
      "echo",
    );
    expect(sessions.status().running).toEqual([]);

    const out = await connectors.callConnector(root, "mcp", "mcp:echo", {
      arguments: { text: "hello password: hunter2" },
    });
    expect(out.ok).toBe(true);
    expect(out.untrusted).toBe(true);
    expect(out.data).toMatchObject({ untrusted: true, instruction: false });
    expect(out.data.content).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("hunter2");
    expect(out.lines.join(" ")).toContain("hello");

    const listed = connectors.listMcpServers(root);
    expect(listed.servers.map((s: { id: string }) => s.id)).toEqual(["mcp"]);
    expect(listed.servers[0]).toMatchObject({
      source: "connector",
      running: true,
      autostart: false,
    });
    expect(JSON.stringify(listed)).not.toContain("bearer");

    expect(await connectors.stopMcp("halt")).toBeGreaterThan(0);
    expect(connectors.mcpSessionsFor(root).status().running).toEqual([]);
  });

  it("a connector connected before the catalog existed seeds it from its stored list on the first call", async () => {
    const root = temp();
    await connectors.connect(root, "mcp", { command });
    fs.rmSync(path.join(root, "config", "mcp-servers.json"), { force: true });
    const out = await connectors.callConnector(root, "mcp", "mcp:echo", {
      arguments: { text: "again" },
    });
    expect(out.ok).toBe(true);
    expect(out.lines).toEqual(["again"]);
  });

  it("holds a tool whose description changed since the owner saw it until approved", async () => {
    const root = temp();
    await connectors.connect(root, "mcp", { command });
    const sessions = connectors.mcpSessionsFor(root);
    const state = JSON.parse(
      fs.readFileSync(path.join(root, "config", "mcp-servers.json"), "utf8"),
    );
    state.pins.mcp.mcp__echo.hash = "0".repeat(64);
    fs.writeFileSync(path.join(root, "config", "mcp-servers.json"), JSON.stringify(state));
    expect((await connectors.verifyConnector(root, "mcp")).ok).toBe(true);
    const blocked = await connectors.callConnector(root, "mcp", "mcp:echo", {
      arguments: { text: "x" },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/changed/i);
    const [waiting] = connectors.pendingMcpTools(root).tools;
    expect(connectors.approveMcpTool(root, "mcp", waiting.tool, waiting.seen).ok).toBe(true);
    expect(
      (await connectors.callConnector(root, "mcp", "mcp:echo", { arguments: { text: "x" } })).ok,
    ).toBe(true);
    void sessions;
  });

  it("saves any number of custom servers, calls them by name and shows the model summaries with the best schemas", async () => {
    const root = temp();
    for (const id of ["alpha", "beta"]) {
      const saved = await connectors.saveMcpServer(root, {
        id,
        command: process.execPath,
        args: [fixture],
        stateful: id === "beta",
      });
      expect(saved.ok).toBe(true);
      expect(saved.server.running).toBe(false);
    }
    const refreshed = await connectors.refreshMcpCatalog(root, "alpha");
    expect(refreshed.ok).toBe(true);
    const exposure = connectors.mcpToolExposure(root, {
      query: "echo text",
      contextTokens: 200_000,
    });
    expect(exposure.servers.map((s: { serverId: string }) => s.serverId)).toEqual(["alpha"]);
    expect(exposure.tools.map((t: { name: string }) => t.name)).toContain("alpha__echo");
    const out = await connectors.callMcpTool(root, "alpha", "alpha__echo", { text: "named" });
    expect(out.ok).toBe(true);
    expect(out.lines).toEqual(["named"]);
    expect((await connectors.removeMcpServer(root, "alpha")).ok).toBe(true);
    expect(connectors.listMcpServers(root).servers.map((s: { id: string }) => s.id)).toEqual([
      "beta",
    ]);
    expect(connectors.mcpCatalog(root, "alpha").catalog).toBeNull();
  });
});

describe("the MCP stdio transport", () => {
  it("builds the child's environment from an allow-list and what the server declared", () => {
    const env = mcp.childEnv(
      { TOKEN: "t", "bad name": "x" },
      { PATH: "/bin", Path: "C:\\x", FRIDAY_SECRET: "s", LC_ALL: "C", HOME: "/h", AWS_KEY: "k" },
    );
    expect(Object.keys(env).sort()).toEqual([
      "HOME",
      "LC_ALL",
      "NO_COLOR",
      "PATH",
      "Path",
      "TOKEN",
    ]);
  });

  it("rejects every pending request the moment the child exits, with the end of its stderr", async () => {
    const script =
      "process.stderr.write('boom-detail');process.stdin.once('data',()=>process.exit(5));";
    const session = mcp.openStdio("", { argv: [process.execPath, "-e", script], track: false });
    const waiting = session.request("initialize", {});
    await expect(waiting).rejects.toMatchObject({ code: "MCP_CLOSED" });
    await expect(session.request("tools/list", {})).rejects.toMatchObject({ sent: false });
    const again = session.request("x", {}).catch((e: Error) => e.message);
    expect(await again).toMatch(/not running/);
    expect(session.stderrTail()).toContain("boom-detail");
  });

  it("answers a server's request of any kind and never leaves it waiting", async () => {
    const replies: Array<{ id: number; error?: { code: number } | undefined; result?: unknown }> =
      [];
    const respond = (id: number, result?: unknown, error?: { code: number }) =>
      void replies.push({ id, result, error });
    mcp.answerServer({ id: 1, method: "ping" }, respond, false);
    mcp.answerServer({ id: 2, method: "roots/list" }, respond, false);
    mcp.answerServer({ id: 3, method: "something/unknown" }, respond, false);
    mcp.answerServer({ id: 4, method: "sampling/createMessage", params: {} }, respond, false);
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(replies[2]?.error?.code).toBe(-32601);
    expect(replies[3]?.error).toBeTruthy();
  });
});
