/**
 * What a connected service gives FRIDAY beside its own actions: an added MCP server as one more service with a switch
 * per tool, its prompts and resources, the owner's rule for runs without him, and one line per call in the run log.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const connectors = require_("../../electron/connectors.cjs");
const { OWNERSHIP } = require_("../../electron/friday-contract.cjs");
const fixture = path.join(import.meta.dirname, "fixtures", "mcp-fake-server.cjs");

type Row = Record<string, unknown>;
type Service = {
  id: string;
  name: string;
  connected: boolean;
  actions: { id: string; risk: string; inputs: string[] }[];
  unattended: { mode: string; who: string[] };
};

let root = "";
const TOOLS = [
  {
    name: "echo",
    description: "Echo text back",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string" },
        times: { type: "integer" },
        loud: { type: "boolean" },
      },
    },
  },
  { name: "pid", description: "Report the process id" },
];
const add = async (over: Row = {}) => {
  const saved = await connectors.saveMcpServer(root, {
    id: "box",
    name: "Tool Box",
    transport: "stdio",
    command: process.execPath,
    args: [fixture],
    env: { FAKE_TOOLS: JSON.stringify(TOOLS), FAKE_EXTRAS: "1" },
    ...over,
  });
  expect(saved.ok, saved.error).toBe(true);
  const read = await connectors.refreshMcpCatalog(root, "box");
  expect(read.ok, read.error).toBe(true);
};
const box = () =>
  (connectors.listConnectors(root).servers as Service[]).find((row) => row.id === "mcp:box")!;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-services-"));
});
afterEach(async () => {
  connectors.onConnectorCall(null);
  await connectors.stopMcp("test-end");
  fs.rmSync(root, { recursive: true, force: true });
});

describe("an added MCP server is one more service", () => {
  it("lists its tools as actions and runs one, with the words in the types the tool asks for", async () => {
    await add();
    expect(box()).toMatchObject({ name: "Tool Box", connected: true });
    expect(box().actions.map((action) => action.id)).toEqual(["echo", "pid"]);
    expect(box().actions[0]!.inputs).toEqual(["text", "times", "loud"]);
    const log: Row[] = [];
    connectors.onConnectorCall((row: Row) => log.push(row));
    // `prompt` is a word FRIDAY adds to every call; a tool that does not know it never gets it.
    const out = await connectors.callConnector(root, "mcp:box", "echo", {
      text: "namaste",
      times: "2",
      loud: "yes",
      prompt: "say it",
    });
    expect(out).toMatchObject({ ok: true, untrusted: true, lines: ["namaste"] });
    expect(log).toEqual([
      expect.objectContaining({
        id: "connectors/mcp:box",
        action: "echo",
        ok: true,
        trigger: "chat",
      }),
    ]);
    expect(JSON.stringify(log)).not.toContain("namaste");
    expect(connectors.actionRisk(root, "mcp:box", "echo")).toBe(box().actions[0]!.risk);
    expect(connectors.actionRisk(root, "github", "nothing")).toBeNull();
  });

  it("a tool that is off is neither offered nor run, and on again it works", async () => {
    await add();
    expect(connectors.setMcpTools(root, "box", ["echo"], false).ok).toBe(true);
    expect(box().actions.map((action) => action.id)).toEqual(["pid"]);
    const tools = connectors.mcpServerTools(root, "box").tools as Row[];
    expect(tools.map((tool) => [tool["name"], tool["on"]])).toEqual([
      ["echo", false],
      ["pid", true],
    ]);
    expect(
      connectors.mcpToolExposure(root, { query: "echo" }).tools.map((t: Row) => t["name"]),
    ).not.toContain("box__echo");
    const refused = await connectors.callConnector(root, "mcp:box", "echo", { text: "x" });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error).toMatch(/allow list/);
    connectors.setMcpTools(root, "box", ["echo"], true);
    expect((await connectors.callConnector(root, "mcp:box", "echo", { text: "x" })).ok).toBe(true);
    expect(connectors.setMcpTools(root, "box", ["nope"], true).ok).toBe(false);
    // Turning the server off keeps the choice.
    connectors.setMcpTools(root, "box", ["pid"], false);
    await connectors.saveMcpServer(root, { id: "box", enabled: false });
    expect(box().connected).toBe(false);
    await connectors.saveMcpServer(root, { id: "box", enabled: true });
    expect(box().actions.map((action) => action.id)).toEqual(["echo"]);
  });

  it("the MCP connector has the same switch", async () => {
    const values = { command: `"${process.execPath}" "${fixture}"` };
    const made = await connectors.connect(root, "mcp", values);
    expect(made.ok, made.error).toBe(true);
    const actions = () =>
      (connectors.listConnectors(root).connectors as Service[])
        .find((row) => row.id === "mcp")!
        .actions.map((action) => action.id);
    expect(actions()).toContain("mcp:echo");
    expect(connectors.setMcpTools(root, "mcp", ["echo"], false).ok).toBe(true);
    expect(actions()).not.toContain("mcp:echo");
    expect(
      (await connectors.callConnector(root, "mcp", "mcp:echo", { arguments: { text: "x" } })).ok,
    ).toBe(false);
    connectors.setMcpTools(root, "mcp", ["echo"], true);
    expect(actions()).toContain("mcp:echo");
  });

  it("shows and reads its prompts and resources as text from outside", async () => {
    await add();
    const extras = await connectors.mcpServerExtras(root, "box");
    expect(extras.prompts).toEqual([
      {
        name: "greet",
        title: "Greeting",
        description: "",
        inputs: [{ name: "who", required: true }],
      },
    ]);
    expect(extras.resources).toEqual([
      { uri: "note://one", name: "Note one", description: "", type: "" },
    ]);
    const prompt = await connectors.readMcpExtra(root, "box", {
      prompt: "greet",
      args: { who: "Asha" },
    });
    expect(prompt).toMatchObject({ ok: true, untrusted: true, text: "Greet Asha" });
    expect((await connectors.readMcpExtra(root, "box", { uri: "note://one" })).text).toBe(
      "The note.",
    );
    await connectors.saveMcpServer(root, { id: "box", enabled: false });
    expect((await connectors.mcpServerExtras(root, "box")).ok).toBe(false);
  });
});

it("starts a batch file like npx through cmd.exe on Windows, every word quoted", () => {
  const { launchPlan } = require_("../../electron/mcp-client.cjs");
  const plan = launchPlan(["npx", "-y", "my server"], "win32");
  expect(plan.file).toMatch(/cmd(?:\.exe)?$/i);
  expect(plan.args.at(-1)).toBe('""npx" "-y" "my server""');
  expect(plan.windowsVerbatimArguments).toBe(true);
  expect(launchPlan(["uvx", "x"], "win32")).toEqual({ file: "uvx", args: ["x"] });
  expect(launchPlan(["npx", "x"], "linux")).toEqual({ file: "npx", args: ["x"] });
});

it("reads Todoist where it answers now", async () => {
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ results: [{ content: "Milk" }] }));
  };
  const made = await connectors.connect(root, "todoist", { token: "t" }, fetchImpl);
  expect(made).toMatchObject({ ok: true, account: "1 project(s)" });
  const tasks = await connectors.callConnector(root, "todoist", "tasks", {}, fetchImpl);
  expect(tasks.lines).toEqual(["Milk"]);
  expect(urls.every((url) => url.startsWith("https://api.todoist.com/api/v1/"))).toBe(true);
});

describe("runs without the owner", () => {
  const plan = {
    kind: "workflow",
    id: "workflows/life/morning",
    name: "Morning",
    unattended: true,
  };
  const call = (by: Row | null) =>
    connectors.callConnector(root, "mcp:box", "echo", { text: "x" }, undefined, { by });

  it("are held to the owner's rule for that service, and nothing else is", async () => {
    await add();
    expect(box().unattended).toEqual({ mode: "read", who: [] });
    expect((await call(plan)).ok).toBe(true);

    connectors.setUnattended(root, "mcp:box", { mode: "never" });
    const log: Row[] = [];
    connectors.onConnectorCall((row: Row) => log.push(row));
    expect(await call(plan)).toMatchObject({ ok: false, denied: true });
    expect(log[0]).toMatchObject({ trigger: "workflow", via: "Morning", failure: "denied" });
    // The owner himself, in chat or on the page, is never held back by it.
    expect((await call({ kind: "chat" })).ok).toBe(true);

    connectors.setUnattended(root, "mcp:box", { mode: "chosen", who: [plan.id] });
    expect((await call(plan)).ok).toBe(true);
    expect((await call({ ...plan, id: "agents/system/other" })).error).toMatch(/Connectors page/);
    expect(connectors.setUnattended(root, "mcp:box", { mode: "all" }).ok).toBe(false);
    expect(connectors.setUnattended(root, "nothing", { mode: "never" }).ok).toBe(false);
  });

  it("goes away with the server, and is saved where an update backs it up", async () => {
    await add();
    connectors.setUnattended(root, "mcp:box", { mode: "never" });
    expect(fs.existsSync(path.join(root, "config", "connectors.json"))).toBe(true);
    expect(OWNERSHIP.backedUp).toContain("config");
    expect((await connectors.removeMcpServer(root, "box")).ok).toBe(true);
    await add();
    expect(box().unattended.mode).toBe("read");
  });
});
