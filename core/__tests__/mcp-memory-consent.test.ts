/**
 * An MCP client's own `consent` flag is never trusted. A memory write needs the owner's recorded grant for that client
 * (the write and memory scopes chosen at pairing); the row it stores is quoted data tagged with its source, and the
 * owner forgetting a fact drops the same sentence from the client rows and refuses it when a client sends it again.
 */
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

function fresh() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-mcp-consent-"));
  return mcp.createServer({
    now: () => 1_700_000_000_000,
    workspace,
    risk: catalog.loadKernelRisk(),
    deps: {},
    autonomy: "full",
  });
}

function pair(row: ReturnType<typeof fresh>, scopes: string[]) {
  mcp.enable(row);
  return mcp.approvePair(row, mcp.issuePairCode(row).code, scopes);
}

function remember(token: string, text: string, consent?: boolean, id = 1) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "friday.memory.remember",
      arguments: { text, ...(consent === undefined ? {} : { consent }) },
      _meta: { [VERSION]: proto.CURRENT_VERSION, [TOKEN]: token },
    },
  };
}

describe("MCP memory writes", () => {
  it("a client that was never granted memory writes cannot write, whatever it sends", async () => {
    const row = fresh();
    const client = pair(row, ["read", "write"]);
    const answer = await mcp.handleMessage(
      row,
      remember(client.token, "the gate code is blue", true),
    );
    expect(JSON.stringify(answer)).not.toContain('"status":"stored"');
    expect(row.memory).toHaveLength(0);
  });

  it("a granted client writes without sending any consent flag; the row is tagged as that client's", async () => {
    const row = fresh();
    const client = pair(row, ["read", "write", "memory"]);
    const answer = await mcp.handleMessage(row, remember(client.token, "the gate code is blue"));
    expect(answer.result.structuredContent.status).toBe("stored");
    expect(row.memory[0]).toMatchObject({ source: "mcp", clientId: client.clientId });
    const found = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "friday.memory.search",
        arguments: { query: "gate code" },
        _meta: { [VERSION]: proto.CURRENT_VERSION, [TOKEN]: client.token },
      },
    });
    expect(found.result.structuredContent.instruction).toBe(false);
    expect(found.result.structuredContent.provenance).toBe("memory");
  });

  it("sensitive text is still refused", async () => {
    const row = fresh();
    const client = pair(row, ["read", "write", "memory"]);
    const key = ["pass", "word"].join("") + ": hunter2hunter2";
    const answer = await mcp.handleMessage(row, remember(client.token, key));
    expect(JSON.stringify(answer)).not.toContain('"status":"stored"');
    expect(row.memory).toHaveLength(0);
  });

  it("forgetting drops the same sentence from client rows and refuses it when sent again", async () => {
    const row = fresh();
    const client = pair(row, ["read", "write", "memory"]);
    await mcp.handleMessage(row, remember(client.token, "The side door opens with the green tag"));
    await mcp.handleMessage(row, remember(client.token, "the garage closes at nine", undefined, 2));
    expect(row.memory).toHaveLength(2);
    expect(
      mcp.forgetMatching(row, { ids: [], texts: ["the side door opens with the green tag."] }),
    ).toBe(1);
    expect(row.memory.map((item: { text: string }) => item.text)).toEqual([
      "the garage closes at nine",
    ]);
    const again = await mcp.handleMessage(
      row,
      remember(client.token, "THE SIDE DOOR OPENS WITH THE GREEN TAG", undefined, 3),
    );
    expect(JSON.stringify(again)).not.toContain('"status":"stored"');
    expect(row.memory).toHaveLength(1);
  });

  it("the forgotten fingerprints survive a restart and hold no plaintext", async () => {
    const row = fresh();
    const client = pair(row, ["read", "write", "memory"]);
    mcp.forgetMatching(row, { ids: [], texts: ["The side door opens with the green tag"] });
    const saved = JSON.parse(JSON.stringify(mcp.exportState(row)));
    expect(JSON.stringify(saved)).not.toContain("green tag");
    expect(JSON.stringify(saved)).not.toContain("side door");
    const reborn = fresh();
    mcp.importState(reborn, saved);
    const again = pair(reborn, ["read", "write", "memory"]);
    const answer = await mcp.handleMessage(
      reborn,
      remember(again.token, "the SIDE door opens with the green tag"),
    );
    expect(JSON.stringify(answer)).not.toContain('"status":"stored"');
    expect(reborn.memory).toHaveLength(0);
    expect(client.token).toBeTruthy();
  });
});
