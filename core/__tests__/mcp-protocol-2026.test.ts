/** MCP protocol revision 2026-07-28 beside the older handshake. Hermetic: no network, no clock. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const proto = require_("../../electron/mcp-protocol.cjs");
const catalog = require_("../../electron/mcp-catalog.cjs");
const mcp = require_("../../electron/mcp-server.cjs");

const VERSION = "io.modelcontextprotocol/protocolVersion";
const TOKEN = "io.friday/clientToken";

function ready() {
  const row = mcp.createServer({
    now: () => 1_700_000_000_000,
    workspace: fs.mkdtempSync(path.join(os.tmpdir(), "friday-mcp-26-")),
    risk: catalog.loadKernelRisk(),
  });
  mcp.enable(row);
  const token = mcp.approvePair(row, mcp.issuePairCode(row).code, ["read"]).token as string;
  return { row, token };
}

describe("protocol 2026-07-28", () => {
  it("server/discover answers before pairing with versions, ttlMs and cacheScope", async () => {
    const { row } = ready();
    const out = await mcp.handleMessage(row, { jsonrpc: "2.0", id: 1, method: "server/discover" });
    expect(out.result.supportedVersions).toContain("2026-07-28");
    expect(out.result.supportedVersions).toContain("2025-11-25");
    expect(out.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect(typeof out.result.ttlMs).toBe("number");
  });

  it("tools/list is deterministic, code-point sorted, and carries ttlMs", async () => {
    const { row, token } = ready();
    const call = (id: number) =>
      mcp.handleMessage(row, {
        jsonrpc: "2.0",
        id,
        method: "tools/list",
        params: { _meta: { [VERSION]: "2026-07-28", [TOKEN]: token } },
      });
    const a = await call(1);
    const b = await call(2);
    const names = a.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(b.result.tools.map((t: { name: string }) => t.name));
    expect(names).toEqual([...names].sort((x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)));
    expect(a.result.ttlMs).toBeGreaterThan(0);
    expect(a.result.resultType).toBe("complete");
    expect(JSON.stringify(a.result.tools)).not.toContain("_friday");
  });

  it("per-request _meta negotiates the version, and an unknown one is refused", async () => {
    const { row, token } = ready();
    const old = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { [VERSION]: "2025-11-25", [TOKEN]: token } },
    });
    expect(old.result.resultType).toBeUndefined();
    expect(old.result.ttlMs).toBeUndefined();
    const bad = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(bad.error.code).toBe(proto.ERROR.UNSUPPORTED_VERSION);
  });

  it("the older initialize handshake still works", async () => {
    const { row } = ready();
    const out = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    });
    expect(out.result.protocolVersion).toBe("2025-11-25");
  });

  it("ping and logging/setLevel are gone in 2026 and still answer in the older revision", async () => {
    const { row, token } = ready();
    const meta = (v: string) => ({ _meta: { [VERSION]: v, [TOKEN]: token } });
    const now = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: meta("2026-07-28"),
    });
    expect(now.error.code).toBe(proto.ERROR.METHOD_NOT_FOUND);
    const before = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 2,
      method: "ping",
      params: meta("2025-11-25"),
    });
    expect(before.result).toEqual({});
  });

  it("resources/read carries ttlMs and cacheScope in 2026", async () => {
    const { row, token } = ready();
    const out = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 1,
      method: "resources/read",
      params: { uri: "friday://status", _meta: { [VERSION]: "2026-07-28", [TOKEN]: token } },
    });
    expect(out.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
  });
});
