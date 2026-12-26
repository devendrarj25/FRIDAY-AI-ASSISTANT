// @vitest-environment jsdom
/**
 * Services, MCP servers and channels by chat and voice: what the owner says in English, Hinglish and Hindi, and what
 * really happens at the desktop's own doors when he does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseConnectorCommand,
  type ConnectorCommand,
} from "../../src/lib/friday/brain/connector-commands";
import { connectorManager } from "../../src/lib/friday/brain/connector-manager";
import { manageSection, sectionNamed } from "../../src/lib/friday/brain/section-managers";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";

const KNOWN = {
  services: [
    { id: "telegram", name: "Telegram" },
    { id: "slack", name: "Slack" },
    { id: "discord", name: "Discord" },
    { id: "notion", name: "Notion" },
    { id: "google-gmail", name: "Gmail" },
    { id: "google-calendar", name: "Google Calendar" },
    { id: "github", name: "GitHub" },
    { id: "mcp:box", name: "Tool Box" },
  ],
  people: ["Asha", "My phone"],
};
const read = (line: string) => parseConnectorCommand(line, KNOWN);
const svc = (id: string) => KNOWN.services.find((row) => row.id === id)!;

describe("what the owner says", () => {
  const CASES: [string, ConnectorCommand][] = [
    ["which connectors are connected?", { kind: "list", what: "services" }],
    ["mere connectors dikhao", { kind: "list", what: "services" }],
    ["कौन से कनेक्टर जुड़े हैं", { kind: "list", what: "services" }],
    ["is Notion connected?", { kind: "about", service: svc("notion") }],
    ["notion connector ka status batao", { kind: "about", service: svc("notion") }],
    ["क्या जीमेल जुड़ा है", { kind: "about", service: svc("google-gmail") }],
    ["what can the slack connector do", { kind: "about", service: svc("slack") }],
    ["connect Notion", { kind: "connect", service: svc("notion") }],
    ["google calendar connect karo", { kind: "connect", service: svc("google-calendar") }],
    ["टेलीग्राम कनेक्ट करो", { kind: "connect", service: svc("telegram") }],
    ["disconnect GitHub", { kind: "disconnect", service: svc("github") }],
    ["github connector hatao", { kind: "disconnect", service: svc("github") }],
    ["check the notion connection", { kind: "check", service: svc("notion") }],
    ["notion connector test karo", { kind: "check", service: svc("notion") }],
    ["why did the notion connector fail", { kind: "why", service: svc("notion") }],
    ["notion connector kyun nahi chal raha", { kind: "why", service: svc("notion") }],
    [
      "don't let anything use gmail without me",
      { kind: "alone", service: svc("google-gmail"), mode: "never" },
    ],
    [
      "gmail mere bina use mat karo",
      { kind: "alone", service: svc("google-gmail"), mode: "never" },
    ],
    [
      "let workflows read gmail without me",
      { kind: "alone", service: svc("google-gmail"), mode: "read" },
    ],
    ["what did my connectors do today", { kind: "history" }],
    ["open connectors", { kind: "open", section: "services" }],

    ["show my channels", { kind: "list", what: "channels" }],
    ["मेरे चैनल दिखाओ", { kind: "list", what: "channels" }],
    ["which channels are on", { kind: "list", what: "channels" }],
    ["turn on the telegram channel", { kind: "channel", channel: "telegram", on: true }],
    ["telegram channel band karo", { kind: "channel", channel: "telegram", on: false }],
    ["टेलीग्राम चैनल चालू करो", { kind: "channel", channel: "telegram", on: true }],
    ["टेलीग्राम चैनल बंद करो", { kind: "channel", channel: "telegram", on: false }],
    ["is the telegram channel on?", { kind: "channel-about", channel: "telegram" }],
    ["telegram par kaun juda hai", { kind: "channel-about", channel: "telegram" }],
    ["test the telegram channel", { kind: "test", channel: "telegram" }],
    ["pair my phone with telegram", { kind: "pair", role: "me", channel: "telegram" }],
    ["telegram pe mera phone jodo", { kind: "pair", role: "me", channel: "telegram" }],
    ["मेरा फ़ोन टेलीग्राम से जोड़ो", { kind: "pair", role: "me", channel: "telegram" }],
    ["pair Ravi on telegram", { kind: "pair", role: "guest", name: "Ravi", channel: "telegram" }],
    ["cancel the pairing code", { kind: "pair-cancel" }],
    [
      "remove Asha from telegram",
      { kind: "person", person: "Asha", act: "remove", channel: "telegram" },
    ],
    [
      "telegram par Asha ko roko",
      { kind: "person", person: "Asha", act: "pause", channel: "telegram" },
    ],
    [
      "send reminders to my phone on telegram",
      { kind: "phone", what: "reminders", on: true, channel: "telegram" },
    ],
    [
      "telegram pe reminder mat bhejo",
      { kind: "phone", what: "reminders", on: false, channel: "telegram" },
    ],
    ["फ़ोन पर अप्रूवल भेजो", { kind: "phone", what: "approvals", on: true }],
    [
      "tell Asha on telegram: I am ten minutes late",
      { kind: "say", person: "Asha", channel: "telegram", text: "I am ten minutes late" },
    ],
    [
      "telegram par Asha ko bolo ki main late hoon",
      { kind: "say", person: "Asha", channel: "telegram", text: "main late hoon" },
    ],
    [
      "टेलीग्राम पर Asha को बोलो कि मैं आ रहा हूँ",
      { kind: "say", person: "Asha", channel: "telegram", text: "मैं आ रहा हूँ" },
    ],

    ["list my mcp servers", { kind: "list", what: "servers" }],
    ["mcp servers dikhao", { kind: "list", what: "servers" }],
    ["which mcp servers are ready to add", { kind: "list", what: "ready" }],
    ["add the time zones mcp server", { kind: "server-add", name: "time zones" }],
    [
      "add an mcp server called My Notes with command npx -y my-notes-mcp",
      { kind: "server-add", name: "My Notes", command: "npx -y my-notes-mcp" },
    ],
    ["turn off the tool box mcp server", { kind: "server", server: svc("mcp:box"), act: "off" }],
    ["tool box mcp server chalu karo", { kind: "server", server: svc("mcp:box"), act: "on" }],
    ["remove the tool box mcp server", { kind: "server", server: svc("mcp:box"), act: "remove" }],
    [
      "what tools does the tool box mcp server have",
      { kind: "server", server: svc("mcp:box"), act: "tools" },
    ],
  ];
  it.each(CASES)("%s", (line, command) => {
    expect(read(line)).toEqual(command);
    expect(sectionNamed(line)).toBe(true);
  });

  it.each([
    "post to slack: the build is ready",
    "connect my bluetooth headphones",
    "connect to the wifi",
    "open the youtube channel of the news",
    "best tv channels in India",
    "write a poem about connection",
    "is the internet connected",
    "what is a telegram",
    "explain how slack works internally",
    "summarise my gmail inbox",
  ])("leaves “%s” to the rest of FRIDAY", (line) => {
    expect(read(line)).toBeNull();
  });
});

/* ------------------------------------------------------------------ carrying out */

const person = (over: Record<string, unknown> = {}) => ({
  id: "7",
  chat: "7",
  name: "Asha",
  role: "me",
  pairedAt: 1,
  lastAt: 1,
  paused: false,
  approvals: true,
  reminders: true,
  orders: false,
  ...over,
});

function desktop() {
  const calls: Record<string, unknown>[] = [];
  const state = {
    services: [
      {
        id: "telegram",
        name: "Telegram",
        category: "communication",
        description: "",
        help: "Make a bot.",
        fields: [],
        actions: [{ id: "send", label: "Send a message", risk: "write", inputs: [] }],
        configured: true,
        connected: true,
        account: "friday_bot",
        lastVerifiedAt: 1,
        lastError: "",
        unattended: { mode: "read", who: [] },
      },
      {
        id: "notion",
        name: "Notion",
        category: "notes",
        description: "",
        help: "Paste the token.",
        fields: [],
        actions: [],
        configured: false,
        connected: false,
        account: "",
        lastVerifiedAt: 0,
        lastError: "",
      },
    ],
    on: false,
    people: [person()],
  };
  const done =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
      return Promise.resolve({ ok: true });
    };
  const bridge = {
    listConnectors: async () => ({ ok: true, connectors: state.services }),
    disconnectConnector: done("disconnect"),
    setConnectorUnattended: vi.fn(async (_id: string, value: { mode: string }) => {
      calls.push({ name: "alone", args: [value.mode] });
      state.services[0]!.unattended = value as never;
      return { ok: true };
    }),
    listMcpServers: async () => ({ ok: true, servers: [] }),
    pendingMcpTools: async () => ({ ok: true, tools: [], total: 0 }),
    saveMcpServer: done("saveServer"),
    refreshMcpCatalog: done("readServer"),
    channels: async (payload: Record<string, unknown>) => {
      if (payload["action"] === "status")
        return {
          ok: true,
          halted: false,
          channels: ["telegram", "slack", "discord"].map((id) => ({
            id,
            name: id[0]!.toUpperCase() + id.slice(1),
            how: ["Step one."],
            connected: id === "telegram",
            account: "",
            missing: [],
            on: id === "telegram" && state.on,
            state: id === "telegram" && state.on ? "live" : "off",
            detail: "",
            since: 0,
            people: id === "telegram" ? state.people : [],
            ignored: 0,
          })),
          impossible: [],
          pairing: null,
          waiting: [],
        };
      calls.push({ name: `channel:${String(payload["action"])}`, args: [payload] });
      if (payload["action"] === "on") state.on = true;
      if (payload["action"] === "off") state.on = false;
      if (payload["action"] === "person")
        state.people = [person({ ...state.people[0], ...(payload["set"] as object) })];
      if (payload["action"] === "pair")
        return {
          ok: true,
          pairing: {
            channel: "telegram",
            code: "ABCD-EFGH",
            role: payload["role"],
            name: payload["name"],
            expiresAt: 9e15,
          },
        };
      return { ok: true };
    },
  };
  Object.assign(window, { friday: bridge });
  return { calls, state, names: () => calls.map((call) => call["name"]) };
}

const turn = (line: string, voice = false) => connectorManager.manage(line, { voice });
const waiting = () => governance.pending().filter((item) => item.stage === "waiting-approval");

describe("what happens then", () => {
  beforeEach(() => {
    governance.resetForTests();
    autonomy.update({ approvalLevel: "balanced", halted: false });
  });
  afterEach(() => {
    delete (window as { friday?: unknown }).friday;
    governance.resetForTests();
  });

  it("says what is connected and never asks for a key in the chat", async () => {
    desktop();
    expect((await turn("which connectors are connected"))!.text).toMatch(
      /1 service of 2 is connected: Telegram/,
    );
    const answer = (await turn("connect Notion"))!;
    expect(answer.text).toMatch(/never here in the chat/);
    expect(answer.links![0]!.route).toBe("/connectors?section=services&item=notion");
  });

  it("turns a channel on only after the owner's yes, and off at once", async () => {
    const { names, state } = desktop();
    const asked = (await turn("telegram channel chalu karo"))!;
    expect(asked.text).toMatch(/waits for your yes/);
    expect(names()).toEqual([]);
    governance.approve(waiting()[0]!.id);
    await vi.waitFor(() => expect(state.on).toBe(true));
    expect((await turn("telegram channel band karo"))!.ok).toBe(true);
    expect(state.on).toBe(false);
  }, 15_000);

  it("puts a pairing code on the screen and does not say it aloud", async () => {
    const { state } = desktop();
    state.on = true;
    const answer = (await turn("pair my phone with telegram", true))!;
    expect(answer.text).toContain("ABCD-EFGH");
    expect(answer.spoken).not.toContain("ABCD");
  });

  it("writes to a paired person only, after a yes to the words", async () => {
    const { calls, state } = desktop();
    state.on = true;
    expect((await turn("tell Ravi on telegram: hi"))!.text).toMatch(/not paired/);
    await turn("tell me on telegram: the cake is ready");
    expect(waiting()[0]!.rationale).toContain("the cake is ready");
    expect(calls).toEqual([]);
    governance.approve(waiting()[0]!.id);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      name: "channel:say",
      args: [{ person: "7", channel: "telegram", text: "the cake is ready" }],
    });
  }, 15_000);

  it("closes a service to runs without the owner at once, with a way back", async () => {
    const { calls } = desktop();
    const answer = (await turn("telegram connector mere bina use mat karo"))!;
    expect(answer.text).toMatch(/Nothing uses it without you/);
    expect((await answer.undo!()).ok).toBe(true);
    expect(calls.map((call) => call["args"])).toEqual([["never"], ["read"]]);
  });

  it("adds a ready MCP server after a yes that shows its command, and sends one with a key to the page", async () => {
    const { names } = desktop();
    const page = (await turn("add the notion workspace mcp server"))!;
    expect(page.text).toMatch(/Ready to add/);
    expect((await turn("add the microsoft learn mcp server"))!.text).toContain(
      "learn.microsoft.com",
    );
    await turn("add the time zones mcp server");
    const item = waiting()[0]!;
    expect(item.rationale).toContain("uvx mcp-server-time");
    expect(item.risk).toBe("risky");
    expect(names()).toEqual([]);
    governance.approve(item.id);
    await vi.waitFor(() => expect(names()).toEqual(["saveServer", "readServer"]));
  }, 15_000);

  it("is reached from the turn through the one list of sections", async () => {
    desktop();
    const answer = await manageSection(["telegram par kaun juda hai"], {});
    expect(answer).toMatchObject({ handled: true, about: "channel" });
    expect(answer!.text).toContain("paired: Asha");
  });
});
