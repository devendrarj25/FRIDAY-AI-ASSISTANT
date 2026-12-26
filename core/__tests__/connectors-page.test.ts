// @vitest-environment jsdom
/**
 * Connectors & MCP, pressed like the owner presses it: every control gives a result at the desktop's own door, a
 * question before what cannot be taken back, or a disabled button that says why.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorsPage } from "../../src/components/friday/connectors/ConnectorsPage";
import { plainStartError } from "../../src/components/friday/connectors/connector-model";
// Loaded with the first question in the app; here before the tests, so none waits for it.
import "../../src/components/friday/OwnerQuestionDialog";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { CONNECTORS_ADDRESS } from "../../src/lib/friday/connectors-sections";
import {
  isOutsideAddress,
  MCP_PRESETS,
  presetDraft,
  serverIdFrom,
} from "../../src/lib/friday/mcp-presets";
import { governance } from "../../src/lib/friday/self/governance";
import { byLabel, click, mountInRouter, settle, visibleNames } from "./helpers/dom-mount";

type Call = [name: string, ...args: unknown[]];

const service = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  category: "communication",
  description: `${name} for you.`,
  help: "Paste the key.",
  authType: "apiKey",
  fields: [{ id: "token", label: "Bot token", secret: true, value: "" }],
  actions: [
    { id: "me", label: "Bot identity", risk: "safe", inputs: [] },
    { id: "send", label: "Send a message", risk: "write", inputs: ["chat_id", "message"] },
  ],
  configured: false,
  connected: false,
  account: "",
  lastVerifiedAt: 0,
  lastError: "",
  unattended: { mode: "read", who: [] },
  stored: [],
  ...over,
});

const person = {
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
};

function desktop() {
  const calls: Call[] = [];
  const state = {
    services: [
      service("telegram", "Telegram", {
        connected: true,
        configured: true,
        account: "friday_bot",
        stored: ["token"],
      }),
      service("notion", "Notion", {
        category: "notes",
        authType: "oauth",
        configured: true,
        lastError: "The service said no.",
      }),
      service("twilio", "Twilio", { authType: "phone" }),
      ...Array.from({ length: 30 }, (_, i) =>
        service(`s${i}`, `Service ${i}`, { category: "dev" }),
      ),
    ],
    server: { on: true },
    desk: { enabled: false, clients: [] as unknown[], approvals: [] as unknown[] },
    channel: {
      on: false,
      people: [] as unknown[],
      pairing: null as unknown,
      waiting: [] as unknown[],
    },
    tools: [
      {
        name: "echo",
        title: "",
        description: "Echo",
        risk: "safe",
        inputs: ["text"],
        required: [],
        on: true,
        waits: false,
      },
      {
        name: "wipe",
        title: "",
        description: "Wipe",
        risk: "exec",
        inputs: [],
        required: [],
        on: false,
        waits: false,
      },
    ],
    tell: () => undefined as void,
  };
  const log =
    (name: string, answer: unknown = { ok: true }) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return answer;
    };
  const bridge = {
    isDesktop: true,
    listConnectors: async () => ({
      ok: true,
      connectors: state.services,
      servers: [
        service("mcp:box", "Tool Box", {
          category: "mcp server",
          connected: true,
          actions: [{ id: "echo", label: "echo", risk: "safe", inputs: ["text"] }],
        }),
      ],
    }),
    connectConnector: async (id: string, values: unknown) => {
      calls.push(["connect", id, values]);
      const row = state.services.find((item) => item.id === id)!;
      Object.assign(row, { connected: true, configured: true, lastError: "" });
      return { ok: true, account: "me" };
    },
    disconnectConnector: log("disconnect"),
    verifyConnector: log("verify", { ok: false, error: "No answer." }),
    callConnector: log("call", { ok: true, lines: ["@friday_bot"], ms: 5 }),
    startOAuthConnector: log("oauth", { ok: true }),
    sendConnectorPhoneCode: log("sms"),
    confirmConnectorPhoneCode: log("sms-confirm", { ok: false, error: "Wrong code." }),
    setConnectorUnattended: log("alone"),
    onConnectorsChanged: (cb: () => void) => {
      state.tell = cb;
      return () => undefined;
    },
    listMcpServers: async () => ({
      ok: true,
      servers: [
        {
          id: "box",
          name: "Tool Box",
          transport: "stdio",
          command: "node",
          args: ["box.cjs"],
          url: "",
          envNames: [],
          enabled: state.server.on,
          source: "custom",
          running: false,
          catalog: { toolCount: 2, catalogHash: "h", lastRefreshError: "" },
        },
      ],
    }),
    pendingMcpTools: async () => ({ ok: true, tools: [], total: 0 }),
    refreshMcpCatalog: log("read"),
    saveMcpServer: log("save"),
    removeMcpServer: log("remove"),
    mcpServerTools: async () => ({ ok: true, read: true, tools: state.tools }),
    setMcpTools: log("tools"),
    mcpServerExtras: async () => ({
      ok: true,
      prompts: [
        {
          name: "greet",
          title: "",
          description: "Says hello",
          inputs: [{ name: "who", required: true }],
        },
      ],
      resources: [],
    }),
    readMcpExtra: log("extra", { ok: true, text: "Greet Asha" }),
    mcpDesk: async (payload: Record<string, unknown>) => {
      if (payload["action"] === "status") return { ok: true, ...state.desk };
      if (payload["action"] === "snippet")
        return {
          ok: true,
          clients: [
            { id: "one", title: "Editor One", text: "one-text", path: "C:/one.json", write: true },
            { id: "two", title: "Editor Two", text: "two-text", write: false },
          ],
        };
      calls.push(["desk", payload]);
      if (payload["action"] === "enable") state.desk.enabled = true;
      if (payload["action"] === "pair") return { ok: true, code: "K7QF2A" };
      if (payload["action"] === "approve") {
        state.desk.clients = [{ id: "c1", label: "Editor", scopes: ["read"] }];
        return { ok: true, token: "once-only" };
      }
      if (payload["action"] === "registry-search")
        return {
          ok: true,
          servers: [
            {
              name: "org/maps",
              title: "Maps",
              description: "Find places",
              version: "1",
              remotes: [{ type: "http", url: "https://maps.example/mcp" }],
            },
          ],
        };
      return { ok: true };
    },
    channels: async (payload: Record<string, unknown>) => {
      if (payload["action"] === "status")
        return {
          ok: true,
          halted: false,
          channels: [
            {
              id: "telegram",
              name: "Telegram",
              how: ["Write to BotFather."],
              connected: true,
              account: "friday_bot",
              missing: [],
              on: state.channel.on,
              state: state.channel.on ? "live" : "off",
              detail: "",
              since: 0,
              people: state.channel.people,
              ignored: 2,
            },
            {
              id: "slack",
              name: "Slack",
              how: ["Make an app."],
              connected: false,
              account: "",
              missing: ["appToken"],
              on: false,
              state: "off",
              detail: "",
              since: 0,
              people: [],
              ignored: 0,
            },
          ],
          impossible: [{ id: "whatsapp", name: "WhatsApp", reason: "It needs a public address." }],
          pairing: state.channel.pairing,
          waiting: state.channel.waiting,
        };
      calls.push(["channel", payload]);
      if (payload["action"] === "on") state.channel.on = true;
      if (payload["action"] === "pair")
        state.channel.pairing = {
          channel: "telegram",
          code: "ABCD-EFGH",
          role: payload["role"],
          name: payload["name"],
          expiresAt: Date.now() + 600_000,
        };
      if (payload["action"] === "remove") state.channel.people = [];
      if (payload["action"] === "release") state.channel.waiting = [];
      return { ok: true };
    },
    toolRuns: async () => ({
      ok: true,
      runs: [
        {
          at: Date.now(),
          id: "connectors/telegram",
          action: "send",
          ok: true,
          ms: 12,
          trigger: "chat",
          summary: "Send a message",
        },
        {
          at: Date.now(),
          id: "connectors/notion",
          action: "search",
          ok: false,
          ms: 5,
          trigger: "workflow",
          via: "Morning",
          error: "No answer.",
        },
        { at: Date.now(), id: "tools/life/weather", action: "now", ok: true, ms: 5 },
      ],
    }),
    listCapabilities: async () => ({
      items: [{ id: "workflows/life/morning", name: "Morning plan", enabled: true }],
    }),
  };
  Object.assign(window, { friday: bridge });
  return { calls, state, last: (name: string) => calls.filter((call) => call[0] === name).at(-1) };
}

let page: Awaited<ReturnType<typeof mountInRouter>>;
const wait = async () => {
  await settle(4);
  await act(async () => {
    await new Promise((next) => setTimeout(next, 30));
  });
  await settle(4);
};
const open = async (at = "/connectors") => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(ConnectorsPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await wait();
};
const button = (name: string, within: ParentNode = document.body) => {
  const all = Array.from(within.querySelectorAll<HTMLElement>("button"));
  return (
    all.find((b) => b.getAttribute("aria-label") === name) ??
    all.find((b) => (b.textContent ?? "").trim() === name) ??
    null
  );
};
/** The question on screen; its dialog is loaded with the first one. */
const question = async () => {
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  return dialog();
};
const press = async (name: string, within?: ParentNode) => {
  const node = button(name, within);
  if (!node) throw new Error(`no button “${name}”`);
  expect(node.hasAttribute("disabled"), `“${name}” is disabled`).toBe(false);
  await click(node);
  await wait();
};
const type = async (field: Element | null, value: string) => {
  if (!field) throw new Error("no field");
  await act(async () => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait();
};
const tab = async (name: string) => {
  const node = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) =>
    (t.textContent ?? "").startsWith(name),
  );
  await click(node);
  await wait();
};
const dialog = () => document.querySelector('[role="alertdialog"]')!;
const text = () => visibleNames(document.body);
const rows = () => document.querySelectorAll("[data-service]:not([aria-label])");

beforeEach(() => governance.resetForTests());
afterEach(async () => {
  await page?.unmount();
  document.body.innerHTML = "";
  delete (window as { friday?: unknown }).friday;
});

describe("Services", () => {
  it("lists what is connected and what fails first, and narrows by word, category and state", async () => {
    desktop();
    await open();
    expect(rows()).toHaveLength(20);
    expect(rows()[0]!.textContent).toContain("Telegram");
    expect(rows()[1]!.textContent).toContain("Notion");
    expect(text()).toContain("33 shown of 33");
    // An MCP server is under its own tab, not among the services.
    expect(rows()[0]!.closest("table")!.textContent).not.toContain("Tool Box");
    await type(byLabel(document.body, "Search services"), "twil");
    expect(rows()).toHaveLength(1);
    await type(byLabel(document.body, "Search services"), "nothing like that");
    expect(text()).toContain("No service matches");
    await press("Clear filters");
    await tab("Connected (1)");
    expect(rows()).toHaveLength(1);
  });

  it("a number at the top opens exactly what it counts", async () => {
    desktop();
    await open();
    const tile = Array.from(document.querySelectorAll('[aria-label^="Needs attention: 1"]'))[0];
    await click(tile);
    await wait();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain("Notion");
  });

  it("connects with a key, shows that one is kept, and never shows the key", async () => {
    const { last } = desktop();
    await open("/connectors?section=services&item=s0");
    await type(document.getElementById("s0.token"), "k-1");
    await press("Connect & verify");
    expect(last("connect")).toEqual(["connect", "s0", { token: "k-1" }]);
    expect(text()).toContain("Send a message");
    await tab("Connection");
    expect((document.getElementById("s0.token") as HTMLInputElement).value).toBe("");
  });

  it("offers the sign-in of each kind of service", async () => {
    const { last } = desktop();
    await open("/connectors?section=services&item=notion");
    await press("Connect with Notion");
    expect(last("oauth")).toBeTruthy();
    await page.go("/connectors", { section: "services", item: "twilio" });
    await wait();
    expect(button("Confirm code")!.hasAttribute("disabled")).toBe(true);
    await press("Send SMS code");
    expect(last("sms")).toBeTruthy();
    await type(document.getElementById("twilio.sms-code"), "123456");
    await press("Confirm code");
    expect(last("sms-confirm")).toEqual(["sms-confirm", "twilio", { token: "", code: "123456" }]);
  });

  it("runs a reading action at once and a writing one only after the yes on this page", async () => {
    const { calls, last } = desktop();
    await open("/connectors?section=services&item=telegram");
    await press("Run Bot identity");
    expect(last("call")!.slice(1, 4)).toEqual(["telegram", "me", {}]);
    expect(byLabel(document.body, "Answer of Bot identity")!.textContent).toContain("@friday_bot");
    await type(byLabel(document.body, "Send a message: Chat id"), "7");
    await type(byLabel(document.body, "Send a message: Message"), "hi");
    await click(button("Run Send a message"));
    await wait();
    expect(calls.filter((call) => call[0] === "call")).toHaveLength(1);
    expect(byLabel(document.body, "Waits for your yes")).not.toBeNull();
    await press("Yes, do it");
    expect(last("call")!.slice(1, 5)).toEqual([
      "telegram",
      "send",
      { chat_id: "7", message: "hi" },
      { kind: "page" },
    ]);
  });

  it("checks again, and disconnects only after a question", async () => {
    const { calls, last } = desktop();
    await open("/connectors?section=services&item=telegram");
    await press("Re-check", document.querySelector("[data-capability-row]")!);
    expect(last("verify")).toEqual(["verify", "telegram"]);
    await press("Disconnect");
    expect((await question()).textContent).toContain("Disconnect Telegram?");
    expect(calls.some((call) => call[0] === "disconnect")).toBe(false);
    await press("Disconnect", await question());
    expect(last("disconnect")).toEqual(["disconnect", "telegram"]);
  });

  it("can disconnect a service whose check failed, and one that was never set up has nothing to disconnect", async () => {
    const { last } = desktop();
    await open("/connectors?section=services&item=notion");
    await press("Disconnect");
    await press("Disconnect", await question());
    expect(last("disconnect")).toEqual(["disconnect", "notion"]);
    await page.go("/connectors", { section: "services", item: "s0" });
    await wait();
    expect(button("Disconnect")).toBeNull();
  });

  it("keeps who may use a service without the owner", async () => {
    const { last } = desktop();
    await open("/connectors?section=services&item=telegram");
    await tab("Without you");
    await press("Nothing");
    expect(last("alone")).toEqual(["alone", "telegram", { mode: "never", who: [] }]);
  });
});

describe("MCP servers", () => {
  it("opens a server, switches a tool, tries one and reads a prompt", async () => {
    const { last } = desktop();
    await open("/connectors?section=servers");
    await press("Open Tool Box");
    await click(byLabel(document.body, "wipe"));
    await wait();
    expect(last("tools")).toEqual(["tools", "box", ["wipe"], true]);
    await press("All off");
    expect(last("tools")).toEqual(["tools", "box", ["echo", "wipe"], false]);
    expect(button("Try wipe")!.hasAttribute("disabled")).toBe(true);
    await press("Try echo");
    await type(byLabel(document.body, "echo: Text"), "namaste");
    await press("Run echo");
    expect(last("call")!.slice(1, 4)).toEqual(["mcp:box", "echo", { text: "namaste" }]);
    await tab("Prompts");
    expect(button("Show greet")!.hasAttribute("disabled")).toBe(true);
    await type(byLabel(document.body, "greet: Who"), "Asha");
    await press("Show greet");
    expect(last("extra")).toEqual(["extra", "box", { prompt: "greet", args: { who: "Asha" } }]);
    expect(byLabel(document.body, "Answer of the server")!.textContent).toBe("Greet Asha");
    await tab("Resources");
    expect(text()).toContain("Tool Box offers no resources");
  });

  it("adds a ready server, and asks for the one value another needs", async () => {
    const { calls, last } = desktop();
    await open("/connectors?section=servers");
    await press("Ready to add");
    await press("Add Time zones");
    expect(last("save")![1]).toMatchObject({ id: "time", command: "uvx", transport: "stdio" });
    expect(last("read")).toEqual(["read", "time"]);
    await press("Ready to add");
    const saved = calls.filter((call) => call[0] === "save").length;
    await press("Add Notion workspace");
    expect(calls.filter((call) => call[0] === "save")).toHaveLength(saved);
    expect(button("Add Notion workspace")!.hasAttribute("disabled")).toBe(true);
    await type(document.getElementById("ready-notion"), "n-1");
    await press("Add Notion workspace");
    // The key goes beside the server, never inside it.
    expect(last("save")![2]).toEqual({ NOTION_TOKEN: "n-1" });
    expect(JSON.stringify(last("save")![1])).not.toContain("n-1");
  });

  it("an address outside this PC is saved only after a yes that names it", async () => {
    const { calls, last } = desktop();
    await open("/connectors?section=servers");
    await press("Find");
    await press("Search");
    await press("Use Maps");
    await press("Add and read its tools");
    expect((await question()).textContent).toContain("maps.example");
    await press("Cancel", await question());
    expect(calls.some((call) => call[0] === "save")).toBe(false);
    await press("Add and read its tools");
    await press("Add it", await question());
    expect(last("save")![1]).toMatchObject({
      id: "maps",
      url: "https://maps.example/mcp",
      ownerApprovedRemote: true,
    });
  });

  it("the form says what is missing and keeps keys apart", async () => {
    const { last } = desktop();
    await open("/connectors?section=servers");
    await press("Add your own");
    expect(button("Add and read its tools")!.hasAttribute("disabled")).toBe(true);
    await type(document.getElementById("mcp-name"), "Tool Box");
    await type(document.getElementById("mcp-command"), "node x.cjs");
    await type(document.getElementById("mcp-keys"), "not a key");
    expect(text()).toContain("NAME=value");
    await type(document.getElementById("mcp-keys"), "API_KEY = abc");
    await press("Add and read its tools");
    expect(last("save")!.slice(1)).toEqual([
      expect.objectContaining({ id: "tool-box", command: "node x.cjs", envNames: ["API_KEY"] }),
      { API_KEY: "abc" },
    ]);
  });
});

describe("FRIDAY as MCP server", () => {
  it("is one switch, pairs with a code and ticked rights, and unpairs after a question", async () => {
    const { state, last } = desktop();
    await open("/connectors?section=friday");
    expect(button("New code")!.hasAttribute("disabled")).toBe(true);
    expect(button("Approve code")!.hasAttribute("disabled")).toBe(true);
    await click(byLabel(document.body, "Let programs on this PC connect"));
    await wait();
    expect(last("desk")![1]).toEqual({ action: "enable" });
    await press("New code");
    expect(text()).toContain("K7QF2A");
    await click(document.getElementById("scope-memory"));
    await wait();
    await press("Approve code");
    expect(last("desk")![1]).toEqual({
      action: "approve",
      code: "K7QF2A",
      scopes: ["read", "memory"],
    });
    expect(text()).toContain("once-only");
    await press("Revoke Editor");
    await press("Unpair", await question());
    expect(last("desk")![1]).toEqual({ action: "revoke", clientId: "c1" });
    await press("Turn off and unpair all");
    await press("Turn off and unpair", await question());
    expect(last("desk")![1]).toEqual({ action: "panic" });
    state.desk.approvals = [
      { id: "a1", tool: "friday.files.write", risk: "write", clientId: "c1", args: { path: "x" } },
    ];
    await press("Refresh");
    await press("Always allow this tool");
    expect(last("desk")![1]).toEqual({
      action: "always",
      clientId: "c1",
      tool: "friday.files.write",
    });
    await press("Deny");
    expect(last("desk")![1]).toEqual({ action: "decide", approvalId: "a1", allow: false });
  });

  it("shows each program's own text and writes it when asked", async () => {
    const { last } = desktop();
    await open("/connectors?section=friday");
    const box = () => document.querySelector<HTMLTextAreaElement>("textarea[readonly]")!;
    expect(box().value).toBe("one-text");
    await press("Write it for me");
    expect(last("desk")![1]).toEqual({ action: "write-config", id: "one" });
    await tab("Editor Two");
    expect(box().value).toBe("two-text");
    expect(button("Write it for me")).toBeNull();
  });
});

describe("Channels", () => {
  it("is turned on, pairs a phone, and lets the owner narrow what it may do", async () => {
    const { state, last } = desktop();
    await open("/connectors?section=channels");
    expect(text()).toContain("WhatsApp cannot be a channel");
    expect(byLabel(document.body, "Talk with FRIDAY on Slack")!.hasAttribute("disabled")).toBe(
      true,
    );
    expect(button("Set up Slack")).not.toBeNull();
    await click(byLabel(document.body, "Talk with FRIDAY on Telegram"));
    await wait();
    expect(last("channel")![1]).toEqual({ action: "on", channel: "telegram" });
    expect(button("Send a test")!.hasAttribute("disabled")).toBe(true);
    await press("New pairing code");
    expect(last("channel")![1]).toMatchObject({ action: "pair", role: "me" });
    expect(text()).toContain("ABCD-EFGH");
    await press("Cancel");
    expect(last("channel")![1]).toEqual({ action: "cancel-pair" });

    state.channel.people = [person];
    await act(async () => state.tell());
    await wait();
    await press("What Asha may do");
    await click(byLabel(document.body, "Orders from this phone"));
    await wait();
    expect(last("channel")![1]).toEqual({
      action: "person",
      channel: "telegram",
      person: "7",
      set: { orders: true },
    });
    await press("Pause Asha");
    expect(last("channel")![1]).toMatchObject({ set: { paused: true } });
    await press("Remove Asha");
    await press("Remove", await question());
    expect(last("channel")![1]).toEqual({ action: "remove", channel: "telegram", person: "7" });
  });

  it("puts an answer with private details before the owner first, on every tab", async () => {
    const { state, last } = desktop();
    state.channel.waiting = [
      {
        code: "123456",
        kind: "answer",
        channel: "telegram",
        name: "Ravi",
        text: "The secret line",
        expiresAt: 9e15,
      },
    ];
    await open();
    expect(text()).toContain("1 on a channel wait for your yes");
    await press("Review");
    expect(text()).toContain("The secret line");
    await press("Send it");
    expect(last("channel")![1]).toEqual({ action: "release", code: "123456", allow: true });
  });
});

describe("Activity and the page itself", () => {
  it("shows the calls of services alone, and who asked", async () => {
    desktop();
    await open("/connectors?section=activity");
    const table = () => document.querySelector("table")!.textContent!;
    expect(table()).toContain("Telegram");
    expect(table()).toContain("Morning");
    expect(table()).not.toContain("weather");
    await tab("Failed (1)");
    expect(table()).not.toContain("Telegram");
  });

  it("answers questions with the page's facts closed at the end, and has no unnamed control", async () => {
    desktop();
    for (const section of CONNECTORS_ADDRESS.sections) {
      await open(`/connectors?section=${section.key}`);
      const nameless = Array.from(
        document.querySelectorAll("button, input, select, textarea, [role=switch]"),
      ).filter((el) => {
        const id = el.getAttribute("id");
        return !(
          el.getAttribute("aria-label") ||
          (el.textContent ?? "").trim() ||
          (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) ||
          el.closest("label")
        );
      });
      expect(nameless.map((el) => el.outerHTML.slice(0, 120))).toEqual([]);
      await page.unmount();
      document.body.innerHTML = "";
    }
    await open();
  });
});

describe("ready servers", () => {
  it("each has a plain id, a maker and one way to start", () => {
    const ids = MCP_PRESETS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of MCP_PRESETS) {
      expect(serverIdFrom(row.id)).toBe(row.id);
      expect(Boolean(row.command)).toBe(!row.url);
      expect(row.source).toMatch(/^https:\/\//);
      const draft = presetDraft(row, "value");
      expect(JSON.stringify({ ...draft, secrets: null })).not.toMatch(
        row.asks?.kind === "secret" ? /"value"/ : /(?!)/,
      );
    }
    expect(isOutsideAddress("http://127.0.0.1:3000/mcp")).toBe(false);
    expect(isOutsideAddress("http://localhost/mcp")).toBe(false);
    expect(isOutsideAddress("https://127.example.com/mcp")).toBe(true);
  });

  it("says which program is missing in plain words", () => {
    expect(plainStartError("spawn npx ENOENT")).toMatch(/Node\.js is not on this PC/);
    expect(plainStartError("'uvx' is not recognized as a command")).toMatch(
      /^uv is not on this PC/,
    );
    expect(plainStartError("something else")).toBe("something else");
  });
});

it("keeps the poller and the page quiet after it is left", async () => {
  desktop();
  await open();
  const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await page.unmount();
  await new Promise((next) => setTimeout(next, 50));
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
