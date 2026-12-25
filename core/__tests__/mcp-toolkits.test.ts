/**
 * The Tools section over MCP: friday.tools.search and friday.tools.call (scopes, the owner's approval, what never
 * leaves the desktop), friday.run_task on the kernel's real task state, and friday://catalog from the live tool list.
 * Hermetic: every owner is a stub, the clock and the wait are injected.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const proto = require_("../../electron/mcp-protocol.cjs");
const catalog = require_("../../electron/mcp-catalog.cjs");
const mcp = require_("../../electron/mcp-server.cjs");
const toolkits = require_("../../electron/mcp-toolkits.cjs");
const tools = require_("../../electron/tools.cjs");
const bridge = require_("../../electron/tool-model-bridge.cjs");

type Action = Record<string, unknown> & { name: string };
type Item = { id: string; name: string; actions: Action[] } & Record<string, unknown>;

const action = (name: string, extra: Record<string, unknown> = {}): Action => ({
  name,
  summary: `${name} something`,
  risk: "safe",
  effectiveRisk: "safe",
  enabled: true,
  params: { type: "object", properties: { text: { type: "string" } } },
  ...extra,
});
const item = (id: string, actions: Action[], extra: Record<string, unknown> = {}): Item => ({
  id,
  name: id.split("/").pop()!,
  permissions: [],
  origin: "app",
  actions,
  ...extra,
});

const ITEMS: Item[] = [
  item("tools/knowledge/weather", [
    action("current", { summary: "Weather now", network: true, keywords: ["weather"] }),
    action("off_one", { enabled: false }),
  ]),
  item(
    "tools/data/notes",
    [
      action("read"),
      action("save", { risk: "write", effectiveRisk: "write", secretParams: ["password"] }),
      action("wipe", { risk: "exec", effectiveRisk: "exec" }),
      action("diary", { private: true }),
      action("unlock", { sensitive: true, risk: "write", effectiveRisk: "write" }),
    ],
    { permissions: ["fs.read", "fs.write"], origin: "workspace" },
  ),
  item("tools/custom/lens", [action("look")], { permissions: ["screen.read"] }),
  item("tools/custom/clip", [action("copy", { mirrors: ["clipboard.read"] })]),
];

function desk(options: { scopes: string[]; deps?: Record<string, unknown>; autonomy?: string }) {
  let time = 1_700_000_000_000;
  const invoke = vi.fn(async (_id: string, _args: unknown): Promise<unknown> => ({
    ok: true,
    value: { answer: 42 },
  }));
  const row = mcp.createServer({
    now: () => time,
    workspace: "",
    risk: catalog.loadKernelRisk(),
    autonomy: options.autonomy ?? "balanced",
    taskWaitMs: 15,
    deps: {
      toolkits: {
        items: () => ITEMS,
        health: () => null,
        online: () => true,
        resolve: (id: string, args: Record<string, unknown>) => {
          const [toolkit, name] = id.split("#");
          const found = ITEMS.find((entry) => entry.id === toolkit);
          const act = found?.actions.find((entry) => entry.name === name);
          if (!found || !act) return null;
          return {
            toolkitId: found.id,
            action: act.name,
            risk: act["effectiveRisk"],
            private: act["private"] === true,
            sensitive: act["sensitive"] === true,
            secretParams: act["secretParams"] ?? [],
            enabled: act["enabled"],
            args,
          };
        },
        invoke,
      },
      ...options.deps,
    },
  });
  mcp.enable(row);
  const paired = mcp.approvePair(row, mcp.issuePairCode(row).code, options.scopes);
  let id = 0;
  const send = async (method: string, params: Record<string, unknown> = {}) => {
    id += 1;
    time += 1_000;
    const answer = await mcp.handleMessage(row, {
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": proto.CURRENT_VERSION,
          "io.friday/clientToken": paired.token,
        },
      },
    });
    return answer.result;
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    send("tools/call", { name, arguments: args });
  return { row, paired, invoke, send, call, lastId: () => id };
}

const saveArgs = { tool: "tools/data/notes", action: "save", arguments: { text: "hi" } };

describe("friday.tools.search", () => {
  it("lists what is on with its tier, scopes and parameters, and never a withheld action", async () => {
    const { call } = desk({ scopes: ["read"] });
    const all = (await call("friday.tools.search")).structuredContent;
    const ids = all.tools.map(
      (row: { tool: string; action: string }) => `${row.tool}#${row.action}`,
    );
    expect(ids.sort()).toEqual([
      "tools/data/notes#read",
      "tools/data/notes#save",
      "tools/data/notes#wipe",
      "tools/knowledge/weather#current",
    ]);
    const save = all.tools.find((row: { action: string }) => row.action === "save");
    expect(save).toMatchObject({ risk: "write", needsApproval: true, allowed: false });
    expect(save.scopes).toEqual(["write", "files"]);
    const found = (await call("friday.tools.search", { query: "weather" })).structuredContent;
    expect(found.tools).toHaveLength(1);
    expect(found.tools[0]).toMatchObject({ action: "current", risk: "safe", allowed: true });
    expect(found.tools[0].parameters.properties.text).toEqual({ type: "string" });
  });

  it("says why a listed action cannot run now", () => {
    const search = (extra: Record<string, unknown>) =>
      toolkits.searchTools(ITEMS, { query: "weather", scopes: ["read"], ...extra }).tools[0];
    expect(search({ online: false })).toMatchObject({ ready: false, note: "This PC is offline." });
    const health = {
      "tools/knowledge/weather": {
        actions: { current: { ok: false, missing: [{ name: "qpdf" }] } },
      },
    };
    expect(search({ health })).toMatchObject({ ready: false, note: "Needs qpdf on this PC." });
  });

  it("keeps every desktop-only, secret, device and PC-control action of the shipped toolkits out", () => {
    const shipped = tools.list({ appRoot: root, workspaceRoot: null }).tools as Item[];
    for (const kit of shipped) for (const act of kit.actions) act["enabled"] = true;
    const listed = new Set<string>();
    for (const kit of shipped)
      for (const act of kit.actions)
        if (!toolkits.withheldReason(kit, act)) listed.add(`${kit.id}#${act.name}`);
    expect(listed.has("tools/knowledge/weather#current")).toBe(true);
    expect(listed.has("tools/filesystem/archives#create")).toBe(true);
    for (const key of [...bridge.PC_CONTROL_ACTIONS, ...bridge.MODEL_EXCLUDED_ACTIONS])
      expect(listed.has(key), key).toBe(false);
    for (const kit of shipped)
      for (const act of kit.actions) {
        const key = `${kit.id}#${act.name}`;
        const reach = [act["kernelTool"], ...((act["mirrors"] as string[]) ?? [])];
        if (
          act["private"] ||
          act["sensitive"] ||
          reach.some((name) => name && catalog.WITHHELD[name as string])
        )
          expect(listed.has(key), key).toBe(false);
      }
    for (const key of listed)
      expect(key).not.toMatch(
        /secrets-vault|clipboard|desktop-control|\/shell#|env_vars|processes/,
      );
  });
});

describe("friday.tools.call", () => {
  it("runs a safe action at once through the one gated runner, with its output marked as data", async () => {
    const { call, invoke } = desk({ scopes: ["read"] });
    const ran = await call("friday.tools.call", {
      tool: "tools/knowledge/weather",
      action: "current",
      arguments: { text: "Pune" },
    });
    expect(ran.isError).toBe(false);
    expect(ran.structuredContent).toMatchObject({
      status: "ok",
      tool: "tools/knowledge/weather#current",
      value: { answer: 42 },
      instruction: false,
    });
    expect(invoke).toHaveBeenCalledWith("tools/knowledge/weather#current", { text: "Pune" });
  });

  it("needs the action's own scopes, not only the scope that shows the tool", async () => {
    const { call, invoke } = desk({ scopes: ["read"] });
    for (const name of ["read", "save", "wipe"]) {
      const refused = await call("friday.tools.call", { tool: "tools/data/notes", action: name });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toMatch(/scope/);
      expect(refused.content[0].text).toContain("files");
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses private, sensitive, off, withheld and unknown actions whatever the scopes and the dial", async () => {
    const { call, invoke } = desk({
      scopes: ["read", "write", "exec", "files", "memory", "browser", "sandbox"],
      autonomy: "full",
    });
    for (const [tool, name] of [
      ["tools/data/notes", "diary"],
      ["tools/data/notes", "unlock"],
      ["tools/knowledge/weather", "off_one"],
      ["tools/custom/lens", "look"],
      ["tools/custom/clip", "copy"],
      ["tools/data/none", "x"],
    ])
      expect((await call("friday.tools.call", { tool, action: name })).isError, name).toBe(true);
    const twoNames = { tool: "tools/data/notes#read", action: "wipe" };
    expect((await call("friday.tools.call", twoNames)).isError).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks the owner for a write or exec, shows a secret masked, and one yes covers one exact call once", async () => {
    const { call, invoke, row, paired } = desk({ scopes: ["read", "write", "files"] });
    const asked = {
      ...saveArgs,
      arguments: { text: "hi", password: "hunter22" },
    };
    const pending = (await call("friday.tools.call", asked)).structuredContent;
    expect(pending.status).toBe("pending");
    const waiting = row.approvals.get(pending.approvalId);
    expect(waiting).toMatchObject({
      risk: "write",
      tool: "friday.tools.call tools/data/notes#save",
    });
    expect(waiting.args).toEqual({ text: "hi", password: "••••••" });
    expect(invoke).not.toHaveBeenCalled();
    expect(mcp.decideApproval(row, pending.approvalId, "approved").ok).toBe(true);

    const other = { ...asked, arguments: { text: "other" }, _fridayApproval: pending.approvalId };
    expect((await call("friday.tools.call", other)).content[0].text).toMatch(/different call/);
    expect(invoke).not.toHaveBeenCalled();

    const same = { ...asked, _fridayApproval: pending.approvalId };
    expect((await call("friday.tools.call", same)).isError).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect((await call("friday.tools.call", same)).content[0].text).toMatch(/already used/);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(mcp.decideApproval(row, pending.approvalId, "approved").ok).toBe(false);
    // One standing yes for every tool FRIDAY has would be no gate at all.
    expect(mcp.alwaysAllow(row, paired.clientId, "friday.tools.call").ok).toBe(false);
  });

  it("does not run while Stop everything is on, and never hands out an answer the desktop keeps", async () => {
    const { call, invoke, row } = desk({ scopes: ["read"] });
    const weather = { tool: "tools/knowledge/weather", action: "current" };
    invoke.mockResolvedValueOnce({ ok: true, private: true, value: "for his eyes" });
    const kept = await call("friday.tools.call", weather);
    expect(kept.structuredContent.withheld).toBe(true);
    // The owner's books leave the PC on no client's call, whatever its scopes.
    invoke.mockResolvedValueOnce({ ok: true, ledger: true, value: { rows: ["rent 9000"] } });
    const books = await call("friday.tools.call", weather);
    expect(books.structuredContent).toMatchObject({ status: "ok", withheld: true });
    expect(JSON.stringify(books)).not.toContain("9000");
    expect(JSON.stringify(kept)).not.toContain("for his eyes");
    invoke.mockResolvedValueOnce({
      ok: false,
      error: "No program",
      needsInstall: { name: "qpdf" },
    });
    const failed = await call("friday.tools.call", weather);
    expect(failed).toMatchObject({ isError: true });
    expect(failed.structuredContent).toMatchObject({ status: "error", needsInstall: "qpdf" });
    mcp.halt(row);
    expect((await call("friday.tools.call", weather)).content[0].text).toMatch(/Stop everything/);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("keeps back text from the owner's files that looks like a secret, and says the tool ran", async () => {
    const { call, invoke } = desk({ scopes: ["read", "files"] });
    const secret = "password: hunter22-very-secret";
    invoke.mockResolvedValueOnce({ ok: true, value: { text: secret } });
    const kept = await call("friday.tools.call", { tool: "tools/data/notes", action: "read" });
    expect(kept.structuredContent).toMatchObject({ status: "ok", withheld: true });
    expect(JSON.stringify(kept)).not.toContain("hunter22");
  });
});

describe("friday.run_task", () => {
  it("starts nothing and says so when no task runner is connected", async () => {
    const { call, row } = desk({ scopes: ["read", "exec"], autonomy: "full" });
    const refused = await call("friday.run_task", { goal: "tidy" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/nothing was started/);
    expect(row.tasks).toEqual([]);
  });

  it("answers running, waiting-approval and done as the kernel says, never by itself", async () => {
    let finish: (value: unknown) => void = () => undefined;
    let state: Record<string, unknown> = { state: "waiting-approval", steps: 1 };
    const { call } = desk({
      scopes: ["read", "exec"],
      autonomy: "full",
      deps: {
        runTask: (_request: unknown, onEvent: (event: unknown) => void) => {
          onEvent({ taskId: "k1", type: "created" });
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
        taskState: async () => state,
      },
    });
    const started = await call("friday.run_task", { goal: "long", taskId: "t1" });
    expect(started.structuredContent).toMatchObject({ id: "t1", status: "running", steps: 0 });
    expect(JSON.stringify(started)).not.toContain("k1");
    finish({ state: "waiting-approval", taskId: "k1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const waiting = await call("friday.task.result", { taskId: "t1" });
    expect(waiting.structuredContent.status).toBe("waiting-approval");
    expect(waiting.content[0].text).toMatch(/owner's yes/);
    state = { state: "done", steps: 2, results: [{ tool: "x", result: "made" }] };
    const done = await call("friday.task.result", { taskId: "t1" });
    expect(done.structuredContent).toMatchObject({ status: "done", steps: 2 });
    expect(done.structuredContent.output).toContain("made");
    // The same id is the same task: nothing new starts.
    const again = await call("friday.run_task", { goal: "long", taskId: "t1" });
    expect(again.structuredContent.status).toBe("done");
  });

  it("reports a failure as a failure, and a cancel or Stop everything reaches the kernel", async () => {
    const cancelTask = vi.fn(async () => ({ ok: true }));
    let answer: () => Promise<unknown> = async () => ({ state: "failed", error: "no ready model" });
    const { call, row, paired, lastId } = desk({
      scopes: ["read", "exec"],
      autonomy: "full",
      deps: {
        cancelTask,
        runTask: async (_request: unknown, onEvent: (event: unknown) => void) => {
          onEvent({ taskId: `k${row.tasks.length}`, type: "created" });
          return answer();
        },
      },
    });
    const failed = await call("friday.run_task", { goal: "x" });
    expect(failed).toMatchObject({ isError: true });
    expect(failed.content[0].text).toContain("no ready model");

    answer = () => new Promise(() => undefined);
    const open = call("friday.run_task", { goal: "y" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cancel = (token: string) =>
      mcp.handleMessage(
        row,
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: lastId() } },
        { token },
      );
    await cancel("someone else");
    expect(cancelTask).not.toHaveBeenCalled();
    await cancel(paired.token);
    expect((await open).content[0].text).toMatch(/cancel/i);
    expect(cancelTask).toHaveBeenCalledWith("k2");

    await call("friday.run_task", { goal: "z" });
    mcp.halt(row);
    expect(cancelTask).toHaveBeenCalledWith("k3");
  });
});

describe("friday://catalog", () => {
  it("is the live tool list with state, counts and what a tool still needs", () => {
    const health = { "tools/data/notes": { ok: false, missing: [{ name: "Pandoc" }] } };
    const part = toolkits.catalogTools(ITEMS, health);
    expect(part).toMatchObject({ count: 4, healthChecked: true });
    const notes = part.tools.find((row: { id: string }) => row.id === "tools/data/notes");
    expect(notes).toMatchObject({
      origin: "added",
      state: "on",
      on: 2,
      asks: 3,
      off: 0,
      ready: false,
      needsSetup: ["Pandoc"],
    });
    const broken = toolkits.catalogTools([item("tools/custom/x", [], { healthy: false })], null);
    expect(broken.tools[0]).toMatchObject({ state: "broken", ready: false });
  });

  it("is given whole, and its subscribers are told once until they read", async () => {
    const names = Array.from({ length: 180 }, (_, index) => `category/some-longer-name-${index}`);
    const { row, send } = desk({
      scopes: ["read"],
      deps: { awareness: { catalog: async () => ({ skills: { read: true, names } }) } },
    });
    await send("resources/subscribe", { uri: "friday://catalog" });
    mcp.notifyResource(row, "friday://catalog");
    mcp.notifyResource(row, "friday://catalog");
    mcp.notifyResource(row, "friday://pc");
    expect(row.notes).toHaveLength(1);
    expect(row.notes[0]).toMatchObject({
      method: "notifications/resources/updated",
      params: { uri: "friday://catalog" },
    });
    const read = await send("resources/read", { uri: "friday://catalog" });
    const body = JSON.parse(read.contents[0].text);
    expect(body.data.skills.names).toHaveLength(180);
  });

  it("is wired in main to the live list, the health check, and both change broadcasts", () => {
    const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    const deps = main.slice(
      main.indexOf("function mcpDeskDeps()"),
      main.indexOf("function mcpAppRoot"),
    );
    expect(deps).toMatch(
      /catalogTools\(\s*toolkitInventoryItems\(\),\s*toolkitRuntime\.healthSnapshot\(\)/,
    );
    expect(deps).toContain('invokeCatalogTool(id, args, { via: "mcp" })');
    expect(deps).toContain("ownerAutonomyState().halted === true");
    const send = main.slice(main.indexOf("function send(channel, payload)"));
    expect(send.slice(0, send.indexOf("\n}\n"))).toMatch(
      /"capabilities:changed" \|\| channel === "toolpacks:health-changed"\)\s*noteMcpCatalogChanged\(\)/,
    );
  });
});
