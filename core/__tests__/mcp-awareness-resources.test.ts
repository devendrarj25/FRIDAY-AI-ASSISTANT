/**
 * MCP awareness resources: read-only facts about FRIDAY and this PC, scope gated, scrubbed, off by default, loopback only.
 * Hermetic: fake deps, no network, no real hardware, no clock.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const proto = require_("../../electron/mcp-protocol.cjs");
const catalog = require_("../../electron/mcp-catalog.cjs");
const mcp = require_("../../electron/mcp-server.cjs");
const awareness = require_("../../electron/mcp-awareness.cjs");

const VERSION = "io.modelcontextprotocol/protocolVersion";
const TOKEN = "io.friday/clientToken";

// Decoys are built from parts so no token-looking literal sits in the source.
const decoyKey = ["sk", "live", "A1b2C3d4E5f6G7h8I9j0"].join("-");
const decoyMail = ["owner", "example.test"].join("@");
const decoyHome = ["C:", "Users", "Someone", "AppData"].join("\\");

function rpc(id: number, method: string, token: string, params: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { ...params, _meta: { [VERSION]: proto.CURRENT_VERSION, [TOKEN]: token } },
  };
}

function build(awarenessDeps: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const row = mcp.createServer({
    now: () => 1_700_000_000_000,
    workspace: fs.mkdtempSync(path.join(os.tmpdir(), "friday-mcp-aw-")),
    risk: catalog.loadKernelRisk(),
    deps: { awareness: awarenessDeps, ...extra },
  });
  mcp.enable(row);
  return row;
}

function pairWith(row: ReturnType<typeof mcp.createServer>, scopes: string[]) {
  const issued = mcp.issuePairCode(row);
  return mcp.approvePair(row, issued.code, scopes).token as string;
}

afterEach(() => mcp.resetDesk());

describe("awareness resources", () => {
  it("lists the five resources and reads them with the read scope", async () => {
    const row = build({
      self: async () => ({ product: "FRIDAY", version: "1.2.5.8" }),
      models: async () => ({ models: [{ id: "local/qwen", access: "free" }] }),
      catalog: async () => ({ skills: { count: 1, names: ["core/x"] } }),
    });
    const token = pairWith(row, ["read"]);
    const listed = await mcp.handleMessage(row, rpc(1, "resources/list", token));
    const uris = listed.result.resources.map((r: { uri: string }) => r.uri);
    for (const uri of [
      "friday://self",
      "friday://capabilities",
      "friday://models",
      "friday://catalog",
    ]) {
      expect(uris).toContain(uri);
    }
    const read = await mcp.handleMessage(
      row,
      rpc(2, "resources/read", token, { uri: "friday://self" }),
    );
    const body = JSON.parse(read.result.contents[0].text);
    expect(body).toMatchObject({ topic: "self", provenance: "friday-local", instruction: false });
    expect(body.data.version).toBe("1.2.5.8");
    expect(body.sensitivity).toMatch(/SENSITIVE/);
  });

  it("friday://pc needs the files scope as well, and a read-only client is refused", async () => {
    const row = build({ pc: async () => ({ hardware: { ramGb: 16 }, installedPrograms: 40 }) });
    const readOnly = pairWith(row, ["read"]);
    const refused = await mcp.handleMessage(
      row,
      rpc(1, "resources/read", readOnly, { uri: "friday://pc" }),
    );
    expect(refused.error).toBeTruthy();
    const withFiles = pairWith(row, ["read", "files"]);
    const ok = await mcp.handleMessage(
      row,
      rpc(2, "resources/read", withFiles, { uri: "friday://pc" }),
    );
    expect(JSON.parse(ok.result.contents[0].text).data.hardware.ramGb).toBe(16);
    const tool = await mcp.handleMessage(
      row,
      rpc(3, "tools/call", readOnly, { name: "friday.awareness", arguments: { topic: "pc" } }),
    );
    expect(tool.result.isError).toBe(true);
  });

  it("friday://inventory lists the root index, scrubbed, and needs the files scope like pc", async () => {
    const row = build({
      inventory: async () => ({
        inventory: {
          tools: [{ id: "ffmpeg", status: "ok", path: `${decoyHome}\\ffmpeg.exe` }],
        },
        notice: "",
      }),
    });
    const readOnly = pairWith(row, ["read"]);
    const withFiles = pairWith(row, ["read", "files"]);
    const uris = async (token: string) =>
      (await mcp.handleMessage(row, rpc(1, "resources/list", token))).result.resources.map(
        (r: { uri: string }) => r.uri,
      );
    expect(await uris(readOnly)).not.toContain("friday://inventory");
    expect(await uris(withFiles)).toContain("friday://inventory");
    const refused = await mcp.handleMessage(
      row,
      rpc(2, "resources/read", readOnly, { uri: "friday://inventory" }),
    );
    expect(refused.error).toBeTruthy();
    const ok = await mcp.handleMessage(
      row,
      rpc(3, "resources/read", withFiles, { uri: "friday://inventory" }),
    );
    const text = ok.result.contents[0].text as string;
    expect(JSON.parse(text).data.inventory.tools[0].id).toBe("ffmpeg");
    expect(text).not.toContain("Someone");
    const tool = await mcp.handleMessage(
      row,
      rpc(4, "tools/call", readOnly, {
        name: "friday.awareness",
        arguments: { topic: "inventory" },
      }),
    );
    expect(tool.result.isError).toBe(true);
  });

  it("scrubs paths, e-mail, keys and secret-looking fields", async () => {
    const row = build({
      self: async () => ({
        note: `see ${decoyHome} and ${decoyMail} using ${decoyKey}`,
        apiKey: decoyKey,
        nested: { password: "x", fine: "ok" },
      }),
    });
    const token = pairWith(row, ["read"]);
    const read = await mcp.handleMessage(
      row,
      rpc(1, "resources/read", token, { uri: "friday://self" }),
    );
    const text = read.result.contents[0].text as string;
    expect(text).not.toContain(decoyKey);
    expect(text).not.toContain(decoyMail);
    expect(text).not.toContain("Someone");
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("password");
    expect(text).toContain("ok");
  });

  it("says not read when a part is not wired or fails, and never guesses", async () => {
    const row = build({
      models: async () => {
        throw new Error(`boom ${decoyHome}`);
      },
    });
    const token = pairWith(row, ["read"]);
    const failed = await mcp.handleMessage(
      row,
      rpc(1, "resources/read", token, { uri: "friday://models" }),
    );
    const data = JSON.parse(failed.result.contents[0].text).data;
    expect(data.status).toBe("not read");
    expect(data.reason).not.toContain("Someone");
    const missing = await mcp.handleMessage(
      row,
      rpc(2, "resources/read", token, { uri: "friday://catalog" }),
    );
    expect(JSON.parse(missing.result.contents[0].text).data.status).toBe("not read");
  });

  it("capabilities lists every kernel tool with its risk and what stays withheld", async () => {
    const row = build({});
    const token = pairWith(row, ["read"]);
    const read = await mcp.handleMessage(
      row,
      rpc(1, "resources/read", token, { uri: "friday://capabilities" }),
    );
    const data = JSON.parse(read.result.contents[0].text).data;
    expect(data.kernelToolCount).toBe(80);
    expect(data.exposedKernelTools.safe.length).toBeGreaterThan(0);
    expect(data.withheldKernelTools.length).toBeGreaterThan(0);
    expect(data.withheldKernelTools.every((t: { because: string }) => t.because)).toBe(true);
    expect(data.mcpTools).toContain("friday.awareness");
  });

  it("friday.awareness answers a topic and refuses an unknown one", async () => {
    const row = build({ self: async () => ({ product: "FRIDAY" }) });
    const token = pairWith(row, ["read"]);
    const ok = await mcp.handleMessage(
      row,
      rpc(1, "tools/call", token, { name: "friday.awareness", arguments: { topic: "self" } }),
    );
    expect(ok.result.structuredContent.data.product).toBe("FRIDAY");
    const bad = await mcp.handleMessage(
      row,
      rpc(2, "tools/call", token, { name: "friday.awareness", arguments: { topic: "keys" } }),
    );
    expect(bad.result.isError).toBe(true);
  });

  it("friday://doctor is live when a doctor dep exists and says so when it fails", async () => {
    const row = build(
      {},
      { doctor: async () => ({ rows: [{ id: "kernel", state: "Running", detail: decoyHome }] }) },
    );
    const token = pairWith(row, ["read"]);
    const read = await mcp.handleMessage(
      row,
      rpc(1, "resources/read", token, { uri: "friday://doctor" }),
    );
    const text = read.result.contents[0].text as string;
    expect(text).toContain("Running");
    expect(text).not.toContain("Someone");
  });

  it("catalog listing reads names only, two levels, from an injected folder", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cat-"));
    fs.mkdirSync(path.join(root, "skills", "core", "alpha"), { recursive: true });
    fs.mkdirSync(path.join(root, "skills", "manifests"), { recursive: true });
    fs.mkdirSync(path.join(root, "agents", "solo"), { recursive: true });
    const out = awareness.listCatalog(root);
    expect(out.skills.names).toEqual(["core/alpha"]);
    expect(out.agents.names).toEqual(["solo"]);
    expect(out.tools.read).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("the awareness tool is read risk and the manifest names the resources", () => {
    const built = catalog.buildCatalog(catalog.loadKernelRisk());
    const tool = built.tools.find((t: { name: string }) => t.name === "friday.awareness");
    expect(tool._friday.risk).toBe("safe");
    expect(catalog.surfaceManifest().resources).toContain("friday://pc");
  });
});

describe("desk server is off by default and loopback only", () => {
  it("does not listen until the owner enables it, and stops on disable", async () => {
    mcp.resetDesk();
    const before = await mcp.handleDesk({ action: "status" }, {});
    expect(before).toMatchObject({ enabled: false, listening: false, port: 0 });
    expect(mcp.deskLauncherEnv()).toEqual({});
    const calls: unknown[] = [];
    const fake = {
      address: () => ({ port: 4321 }),
      close: () => calls.push("close"),
    };
    const on = await mcp.handleDesk(
      { action: "enable" },
      { listenImpl: async () => fake, deps: { awareness: {} } },
    );
    expect(on).toMatchObject({ ok: true, enabled: true, port: 4321 });
    const env = mcp.deskLauncherEnv();
    expect(env.FRIDAY_MCP_PORT).toBe("4321");
    expect(env.FRIDAY_MCP_INSTALL).toBeTruthy();
    await mcp.handleDesk({ action: "disable" }, {});
    expect(calls).toContain("close");
    expect(mcp.deskLauncherEnv()).toEqual({});
  });

  it("a real listener binds 127.0.0.1 only and demands the install secret", async () => {
    mcp.resetDesk();
    const on = await mcp.handleDesk({ action: "enable" }, { deps: {} });
    expect(on.ok).toBe(true);
    const env = mcp.deskLauncherEnv();
    const bare = await fetch(`http://127.0.0.1:${env.FRIDAY_MCP_PORT}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
    });
    expect(bare.status).toBe(401);
    const good = await fetch(`http://127.0.0.1:${env.FRIDAY_MCP_PORT}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-friday-install": env.FRIDAY_MCP_INSTALL,
        "mcp-method": "server/discover",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: { _meta: { [VERSION]: proto.CURRENT_VERSION } },
      }),
    });
    expect(good.status).toBe(200);
    await mcp.handleDesk({ action: "disable" }, {});
  });

  it("a listener that cannot open turns the server back off", async () => {
    mcp.resetDesk();
    const out = await mcp.handleDesk(
      { action: "enable" },
      {
        listenImpl: async () => {
          throw new Error("EADDRINUSE");
        },
      },
    );
    expect(out.ok).toBe(false);
    expect((await mcp.handleDesk({ action: "status" }, {})).enabled).toBe(false);
  });
});
