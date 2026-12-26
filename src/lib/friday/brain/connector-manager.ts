/**
 * FRIDAY · services, MCP servers and channels in chat and voice
 *
 * Carries out what connector-commands.ts read, on the same owners the Connectors page uses (connectors.ts, channels.ts).
 * Reading is free. What only takes away (off, pause, a stricter rule) is done at once. What opens something (a channel, a
 * new server, a message to a person, a disconnect) goes through the owner's approval gate. A key is never asked for in
 * chat: the page takes it, and FRIDAY opens it there.
 */
import {
  cancelPairing,
  channelStateWords,
  pairPhone,
  readChannels,
  removeChannelPerson,
  sayOnChannel,
  setChannel,
  setChannelPerson,
  testChannel,
  type ChannelId,
  type ChannelPerson,
  type ChannelRow,
  type ChannelsStatus,
} from "../channels";
import {
  disconnectConnector,
  isMcpService,
  listConnectors,
  readMcpServers,
  readMcpTools,
  refreshMcpCatalog,
  removeMcpServer,
  saveMcpServer,
  setConnectorUnattended,
  setMcpTools,
  verifyConnector,
  type Connector,
  type McpToolRow,
} from "../connectors";
import { CONNECTORS_ADDRESS, type ConnectorsSection } from "../connectors-sections";
import { MCP_PRESETS, presetDraft, serverIdFrom } from "../mcp-presets";
import { submitForApproval } from "./approval-gate";
import { parseConnectorCommand, type ConnectorCommand } from "./connector-commands";
import type { SectionOptions, SectionResult } from "./section-managers";
import { readConnectorRuns, serviceOfRun } from "../connector-runs";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const short = (text: string, max = 200) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const link = (label: string, section: ConnectorsSection, item?: string) => ({
  label,
  route: CONNECTORS_ADDRESS.route({ section, ...(item ? { item } : {}) }),
});

type Reply = Omit<SectionResult, "handled" | "about" | "links"> & {
  links?: NonNullable<SectionResult["links"]>;
};
const say = (about: string, section: ConnectorsSection, reply: Reply): SectionResult => ({
  handled: true,
  about,
  links: [link("Open Connectors", section)],
  ...reply,
});

/** A change that opens something: asked for by the owner's dial, and said as it stands. */
async function gated(
  about: string,
  section: ConnectorsSection,
  kind: Reply["kind"],
  ask: { title: string; why: string; risk: "review" | "risky"; done: string },
  apply: () => Promise<{ ok: boolean; error?: string }>,
): Promise<SectionResult> {
  const outcome = await submitForApproval(
    ask.title,
    ask.why,
    ask.risk,
    [`connectors:${about}`],
    async () => {
      const result = await apply();
      return { ok: result.ok, detail: result.ok ? ask.done : result.error || "It did not work." };
    },
  );
  if (outcome.state === "done") return say(about, section, { kind, ok: true, text: ask.done });
  if (outcome.state === "waiting")
    return say(about, section, {
      kind,
      ok: true,
      text: `${ask.title} waits for your yes. Nothing has changed yet.`,
    });
  return say(about, section, {
    kind,
    ok: false,
    text: outcome.state === "rejected" ? "Left as it is." : short(outcome.detail, 300),
  });
}

const done = (
  about: string,
  section: ConnectorsSection,
  kind: Reply["kind"],
  ok: boolean,
  text: string,
) => say(about, section, { kind, ok, text });

/* ---------------------------------------------------------------- services */

const stateOf = (row: Connector) =>
  row.connected
    ? `is connected${row.account ? ` as ${row.account}` : ""}${row.lastError ? `, but its last call failed: ${short(row.lastError, 120)}` : ""}`
    : row.lastError
      ? `is not connected: ${short(row.lastError, 160)}`
      : row.configured
        ? "has its keys but was not verified yet"
        : "is not set up";

const RULE = {
  read: "What only reads may use it without you.",
  chosen: "Only what you ticked may use it without you.",
  never: "Nothing uses it without you.",
};

function listServices(all: Connector[]): SectionResult {
  const rows = all.filter((row) => !isMcpService(row));
  const live = rows.filter((row) => row.connected);
  const bad = rows.filter((row) => row.lastError);
  const head = live.length
    ? `${count(live.length, "service")} of ${rows.length} ${live.length === 1 ? "is" : "are"} connected: ${live.map((row) => row.name).join(", ")}.`
    : `None of the ${rows.length} services is connected yet.`;
  const trouble = bad.length
    ? ` ${bad.map((row) => row.name).join(", ")} ${bad.length === 1 ? "needs" : "need"} a look.`
    : "";
  return say("connector", "services", {
    kind: "list",
    ok: true,
    text: `${head}${trouble}${live.length ? "" : " Say “connect” and a name, for example Notion or Gmail."}`,
    ...(bad[0]
      ? {
          chips: [
            { label: `Why ${bad[0].name}`, prompt: `why did the ${bad[0].name} connector fail` },
          ],
        }
      : {}),
  });
}

async function service(
  command: Exclude<Extract<ConnectorCommand, { service: unknown }>, { kind: "needs" }>,
  all: Connector[],
): Promise<SectionResult> {
  const row = all.find((item) => item.id === command.service.id)!;
  const links = [link(`Open ${row.name}`, "services", row.id)];
  const reply = (more: Reply) => say("connector", "services", { links, ...more });
  switch (command.kind) {
    case "about":
      return reply({
        kind: "describe",
        ok: true,
        text: `${row.name} ${stateOf(row)}. ${
          row.actions.length
            ? `With it I can: ${row.actions
                .slice(0, 8)
                .map((action) => action.label.toLowerCase())
                .join(", ")}. `
            : ""
        }${row.connected ? RULE[row.unattended?.mode ?? "read"] : `Say “connect ${row.name}” to set it up.`}`,
        spoken: `${row.name} ${stateOf(row)}.`,
      });
    case "why":
      return reply({
        kind: "why",
        ok: true,
        text: row.lastError
          ? `${row.name}: ${short(row.lastError, 300)}`
          : `${row.name} ${stateOf(row)}. Nothing failed there.`,
        chips: [{ label: "Check it now", prompt: `check the ${row.name} connector` }],
      });
    case "connect":
      return reply({
        kind: "open",
        ok: true,
        text: row.connected
          ? `${row.name} ${stateOf(row)} already.`
          : `${row.name} needs its key once. Open it and paste it there, never here in the chat. ${row.help}`,
        spoken: row.connected
          ? `${row.name} is already connected.`
          : `Open ${row.name} on the page and paste its key there.`,
      });
    case "check": {
      if (!row.configured)
        return reply({
          kind: "check",
          ok: false,
          text: `${row.name} ${stateOf(row)}, so there is nothing to check.`,
        });
      const result = await verifyConnector(row.id);
      return reply({
        kind: "check",
        ok: Boolean(result?.ok),
        text: result?.ok
          ? `${row.name} answered and is connected${result.account ? ` as ${result.account}` : ""}.`
          : `${row.name} did not pass: ${short(result?.error || "no answer", 240)}`,
      });
    }
    case "disconnect":
      if (!row.connected && !row.configured)
        return reply({ kind: "remove", ok: true, text: `${row.name} is not connected.` });
      return gated(
        "connector",
        "services",
        "remove",
        {
          title: `Disconnect ${row.name}`,
          why: "FRIDAY forgets the keys she keeps for it. Nothing is deleted at the service.",
          risk: "review",
          done: `${row.name} is disconnected and its keys are gone from this PC.`,
        },
        async () =>
          (await disconnectConnector(row.id)) ?? {
            ok: false,
            error: "The desktop app did not answer.",
          },
      );
    case "alone": {
      const before = row.unattended ?? { mode: "read" as const, who: [] };
      if (before.mode === command.mode)
        return reply({
          kind: "describe",
          ok: true,
          text: `It is so already. ${RULE[command.mode]}`,
        });
      const next = { ...before, mode: command.mode };
      const apply = () => setConnectorUnattended(row.id, next);
      // A stricter rule is done at once; a wider one is asked for like everything that opens something.
      if (command.mode !== "never")
        return gated(
          "connector",
          "services",
          "enable",
          {
            title: `Let runs without you read ${row.name}`,
            why: "Workflows on a schedule and plugins may read there by themselves. What writes still asks.",
            risk: "review",
            done: `${row.name}: ${RULE[command.mode]}`,
          },
          apply,
        );
      const result = await apply();
      return reply({
        kind: "disable",
        ok: result.ok,
        text: result.ok
          ? `Done. ${row.name}: ${RULE.never}`
          : result.error || "The change could not be saved.",
        ...(result.ok
          ? {
              chips: [{ label: "Undo", prompt: "undo" }],
              undo: async () => {
                const back = await setConnectorUnattended(row.id, before);
                return {
                  ok: back.ok,
                  text: back.ok
                    ? `Taken back. ${RULE[before.mode]}`
                    : "It could not be taken back.",
                };
              },
            }
          : {}),
      });
    }
  }
}

/* ------------------------------------------------------------- MCP servers */

async function listServers(): Promise<SectionResult> {
  const { servers, total } = await readMcpServers();
  if (!servers.length)
    return say("MCP server", "servers", {
      kind: "list",
      ok: true,
      text: `No outside MCP server is added yet. ${count(MCP_PRESETS.length, "ready one")} can be added, for example ${MCP_PRESETS.slice(
        0,
        3,
      )
        .map((row) => row.name)
        .join(", ")}.`,
      chips: [{ label: "Show ready ones", prompt: "which mcp servers are ready to add" }],
    });
  return say("MCP server", "servers", {
    kind: "list",
    ok: true,
    text: `${count(servers.length, "MCP server")}:\n${servers
      .map(
        (row) =>
          `${row.name}: ${row.enabled === false ? "off" : row.running ? "running" : "on, starts when it is used"}, ${row.catalog ? count(row.catalog.toolCount, "tool") : "tools not read yet"}`,
      )
      .join("\n")}${total ? `\n${count(total, "tool")} wait for your look.` : ""}`,
    spoken: `You have ${count(servers.length, "MCP server")}: ${servers.map((row) => row.name).join(", ")}.`,
  });
}

async function addServer(name: string, command?: string): Promise<SectionResult> {
  const want = name.toLowerCase();
  const preset = command
    ? undefined
    : (MCP_PRESETS.find((row) => row.name.toLowerCase() === want || row.id === want) ??
      MCP_PRESETS.find((row) => `${row.name} ${row.id}`.toLowerCase().includes(want)) ??
      MCP_PRESETS.find((row) => want.includes(row.name.toLowerCase())));
  if (!command && !preset)
    return say("MCP server", "servers", {
      kind: "create",
      ok: false,
      text: `I know no ready server called “${short(name, 60)}”. On the page you can add your own command or search the public list.`,
      chips: [{ label: "Show ready ones", prompt: "which mcp servers are ready to add" }],
    });
  // A key, a folder or an address outside this PC is given and seen on the page, never in a sentence.
  if (preset && (preset.asks || preset.url))
    return say("MCP server", "servers", {
      kind: "open",
      ok: true,
      text: preset.asks
        ? `${preset.name} needs one thing first: ${preset.asks.label.toLowerCase()}. Give it on the page, under Ready to add.`
        : `${preset.name} is not on this PC: what I ask it goes to ${new URL(preset.url!).hostname}. Add it on the page, under Ready to add, where you see the address and say yes.`,
    });
  const id = preset?.id ?? serverIdFrom(name);
  if (!id)
    return say("MCP server", "servers", {
      kind: "create",
      ok: false,
      text: "Give the server a name in Latin letters.",
    });
  const { servers } = await readMcpServers();
  if (servers.some((row) => row.id === id))
    return say("MCP server", "servers", {
      kind: "create",
      ok: false,
      text: `You have a server called ${name} already.`,
    });
  const draft = preset
    ? presetDraft(preset, "")
    : { id, name, command: command!, startupTimeoutMs: 120_000 };
  const line = [draft.command, ...(("args" in draft && draft.args) || [])].join(" ");
  return gated(
    "MCP server",
    "servers",
    "create",
    {
      title: `Add the MCP server ${draft.name}`,
      why: `It runs this on your PC, with your rights, when a tool of it is used: ${line}`,
      risk: "risky",
      done: `${draft.name} is added and its tools are read. The ones that change something ask you first.`,
    },
    async () => {
      const saved = await saveMcpServer({ ...draft, transport: "stdio" });
      if (!saved.ok) return saved;
      const read = await refreshMcpCatalog(id);
      return read.ok
        ? read
        : {
            ok: false,
            error: `${draft.name} is added, but its tools could not be read: ${read.error}`,
          };
    },
  );
}

async function server(
  command: Extract<ConnectorCommand, { kind: "server" | "tool" }>,
): Promise<SectionResult> {
  const id = command.server.id.replace(/^mcp:/, "");
  const { name } = command.server;
  const links = [link(`Open ${name}`, "servers", id)];
  const reply = (more: Reply) => say("MCP server", "servers", { links, ...more });
  if (command.kind === "tool" || command.act === "tools") {
    const answer = (await readMcpTools(id)) as {
      ok: boolean;
      error?: string;
      tools?: McpToolRow[];
    };
    if (!answer.ok)
      return reply({ kind: "describe", ok: false, text: answer.error || "It could not be read." });
    const tools = answer.tools ?? [];
    if (command.kind === "server")
      return reply({
        kind: "describe",
        ok: true,
        text: tools.length
          ? `${name} has ${count(tools.length, "tool")}, ${tools.filter((tool) => tool.on).length} on: ${tools
              .slice(0, 15)
              .map((tool) => `${tool.name}${tool.on ? "" : " (off)"}`)
              .join(", ")}.`
          : `The tools of ${name} were not read yet.`,
        spoken: `${name} has ${count(tools.length, "tool")}. They are on the screen.`,
      });
    const tool = tools.find((row) => row.name.toLowerCase() === command.tool.toLowerCase());
    if (!tool)
      return reply({
        kind: "describe",
        ok: false,
        text: `${name} has no tool called ${command.tool}.`,
      });
    if (tool.on === command.on)
      return reply({
        kind: "describe",
        ok: true,
        text: `${tool.name} is ${tool.on ? "on" : "off"} already.`,
      });
    const change = (on: boolean) => setMcpTools(id, [tool.name], on);
    if (command.on && tool.risk !== "safe")
      return gated(
        "MCP server",
        "servers",
        "enable",
        {
          title: `Turn on ${tool.name} of ${name}`,
          why: "This tool can change something. Each use of it still asks you.",
          risk: "review",
          done: `${tool.name} is on.`,
        },
        () => change(true),
      );
    const result = await change(command.on);
    return reply({
      kind: command.on ? "enable" : "disable",
      ok: result.ok,
      text: result.ok
        ? `${tool.name} of ${name} is ${command.on ? "on" : "off"}.`
        : result.error || "It did not work.",
      ...(result.ok
        ? {
            chips: [{ label: "Undo", prompt: "undo" }],
            undo: async () => {
              const back = await change(!command.on);
              return { ok: back.ok, text: `${tool.name} is ${command.on ? "off" : "on"} again.` };
            },
          }
        : {}),
    });
  }
  if (command.act === "read") {
    const result = await refreshMcpCatalog(id);
    return reply({
      kind: "check",
      ok: result.ok,
      text: result.ok
        ? `I read the tools of ${name} again.`
        : `${name} did not answer: ${short(result.error || "", 240)}`,
    });
  }
  if (command.act === "off") {
    const result = await saveMcpServer({ id, enabled: false });
    return reply({
      kind: "disable",
      ok: result.ok,
      text: result.ok ? `${name} is off.` : result.error || "It did not work.",
      ...(result.ok
        ? {
            chips: [{ label: "Undo", prompt: "undo" }],
            undo: async () => {
              const back = await saveMcpServer({ id, enabled: true });
              return { ok: back.ok, text: `${name} is on again.` };
            },
          }
        : {}),
    });
  }
  const removing = command.act === "remove";
  return gated(
    "MCP server",
    "servers",
    removing ? "remove" : "enable",
    {
      title: `${removing ? "Remove" : "Turn on"} the MCP server ${name}`,
      why: removing
        ? "FRIDAY stops it and forgets it, with its keys and your approvals of its tools."
        : "Its program may run on this PC again when a tool of it is used.",
      risk: "review",
      done: removing ? `${name} is removed.` : `${name} is on. It starts when it is used.`,
    },
    () => (removing ? removeMcpServer(id) : saveMcpServer({ id, enabled: true })),
  );
}

/* ---------------------------------------------------------------- channels */

const channelLine = (row: ChannelRow) =>
  `${row.name}: ${channelStateWords(row).toLowerCase()}${row.detail ? ` (${row.detail})` : ""}, ${row.people.length ? `paired: ${row.people.map((person) => `${person.name}${person.paused ? " (paused)" : ""}`).join(", ")}` : "nobody paired"}`;

function listChannels(status: ChannelsStatus): SectionResult {
  const on = status.channels.filter((row) => row.on);
  return say("channel", "channels", {
    kind: "list",
    ok: true,
    text: `${on.length ? `You can talk with me on ${on.map((row) => row.name).join(" and ")}.` : "No channel is on. You can talk with me from Telegram, Slack or Discord once you turn one on."}\n${status.channels.map(channelLine).join("\n")}`,
    spoken: on.length
      ? `${on.map((row) => row.name).join(" and ")} ${on.length === 1 ? "is" : "are"} on.`
      : "No channel is on.",
    ...(on.length
      ? {}
      : { chips: [{ label: "Telegram on", prompt: "turn on the telegram channel" }] }),
  });
}

/** The one channel that is meant: the named one, or the only one that is on. */
function channelOf(status: ChannelsStatus, named?: ChannelId): ChannelRow | null {
  if (named) return status.channels.find((row) => row.id === named) ?? null;
  const on = status.channels.filter((row) => row.on);
  return on.length === 1 ? on[0]! : null;
}
const WHICH = "Which channel: Telegram, Slack or Discord?";

async function channel(
  command: Extract<
    ConnectorCommand,
    {
      kind:
        "channel" | "channel-about" | "test" | "pair" | "pair-cancel" | "person" | "phone" | "say";
    }
  >,
  voice: boolean,
): Promise<SectionResult> {
  const status = await readChannels();
  const reply = (more: Reply) => say("channel", "channels", more);
  if (command.kind === "pair-cancel") {
    if (!status.pairing) return reply({ kind: "stop", ok: true, text: "No pairing code is open." });
    await cancelPairing();
    return reply({ kind: "stop", ok: true, text: "The pairing code no longer works." });
  }
  if (command.kind === "person") {
    const found = status.channels.flatMap((row) =>
      command.channel && row.id !== command.channel
        ? []
        : row.people
            .filter((person) => person.name.toLowerCase() === command.person.toLowerCase())
            .map((person) => ({ row, person })),
    );
    if (found.length !== 1)
      return reply({
        kind: "describe",
        ok: false,
        text: found.length
          ? `${command.person} is paired on ${found.map((f) => f.row.name).join(" and ")}. ${WHICH}`
          : `${command.person} is not paired.`,
      });
    const { row, person } = found[0]!;
    if (command.act === "remove")
      return gated(
        "channel",
        "channels",
        "remove",
        {
          title: `Remove ${person.name} from ${row.name}`,
          why: "FRIDAY no longer reads what this person writes. A new code pairs the phone again.",
          risk: "review",
          done: `${person.name} is removed from ${row.name}.`,
        },
        () => removeChannelPerson(row.id, person.id),
      );
    const paused = command.act === "pause";
    const result = await setChannelPerson(row.id, person.id, { paused });
    return reply({
      kind: paused ? "disable" : "enable",
      ok: result.ok,
      text: result.ok
        ? `${person.name} on ${row.name} is ${paused ? "paused" : "read again"}.`
        : result.error || "It did not work.",
      ...(result.ok
        ? {
            chips: [{ label: "Undo", prompt: "undo" }],
            undo: async () => {
              const back = await setChannelPerson(row.id, person.id, { paused: !paused });
              return {
                ok: back.ok,
                text: `${person.name} is ${paused ? "read again" : "paused"}.`,
              };
            },
          }
        : {}),
    });
  }
  const row = channelOf(status, command.channel);
  if (!row && command.kind === "phone" && !status.channels.some((one) => one.people.length))
    return reply({
      kind: "describe",
      ok: false,
      text: `No phone is paired, so nothing is sent to one. ${PAIR_FIRST}`,
    });
  if (!row) return reply({ kind: "describe", ok: false, text: WHICH });
  const links = [
    link("Open Channels", "channels"),
    ...(row.connected ? [] : [link(`Set up ${row.name}`, "services", row.id)]),
  ];
  const mine = row.people.filter((person) => person.role === "me");
  switch (command.kind) {
    case "channel-about":
      return reply({ kind: "describe", ok: true, text: `${channelLine(row)}.`, links });
    case "channel": {
      if (command.on && row.on)
        return reply({ kind: "enable", ok: true, text: `${channelLine(row)}.`, links });
      if (command.on && (!row.connected || row.missing.length))
        return reply({
          kind: "enable",
          ok: false,
          links,
          text: `${row.name} is not ready yet:\n${row.how.map((step, index) => `${index + 1}. ${step}`).join("\n")}`,
          spoken: `${row.name} is not set up yet. The steps are on the screen.`,
        });
      if (command.on)
        return gated(
          "channel",
          "channels",
          "enable",
          {
            title: `Turn on the ${row.name} channel`,
            why: "FRIDAY then reads what paired people write to your bot, and answers there.",
            risk: "review",
            done: `${row.name} is on. Say “pair my phone with ${row.name}” next.`,
          },
          () => setChannel(row.id, true),
        );
      const result = await setChannel(row.id, false);
      return reply({
        kind: "disable",
        ok: result.ok,
        text: result.ok
          ? `The ${row.name} channel is off. Nothing is read or sent there.`
          : result.error || "It did not work.",
      });
    }
    case "test": {
      const result = await testChannel(row.id);
      return reply({
        kind: "test",
        ok: result.ok,
        links,
        text: result.ok
          ? `I sent one line to your phone on ${row.name}. Look there.`
          : result.error || "It did not work.",
      });
    }
    case "pair": {
      const result = await pairPhone(row.id, command.role, command.name ?? "");
      if (!result.ok || !result.pairing)
        return reply({
          kind: "create",
          ok: false,
          links,
          text: result.error || "No code could be made.",
        });
      const { code, role, name } = result.pairing;
      return reply({
        kind: "create",
        ok: true,
        links,
        text: `${role === "me" ? `Send ${code} to your bot on ${row.name}.` : `Give ${name} the code ${code}, to send to your bot on ${row.name}.`} It works once, for ten minutes.${role === "guest" ? " A guest only asks questions and learns nothing of yours." : ""}`,
        // A code is not said aloud: whoever is in the room could use it.
        ...(voice ? { spoken: `The pairing code for ${row.name} is on the screen.` } : {}),
        chips: [{ label: "Cancel the code", prompt: "cancel the pairing code" }],
      });
    }
    case "phone": {
      if (!mine.length)
        return reply({
          kind: "describe",
          ok: false,
          links,
          text: `Your phone is not paired on ${row.name} yet. Say “pair my phone with ${row.name}”.`,
        });
      const words = {
        approvals: "Approvals",
        reminders: "Reminders",
        orders: "Orders",
      }[command.what];
      const apply = async () => {
        for (const person of mine) {
          const result = await setChannelPerson(row.id, person.id, { [command.what]: command.on });
          if (!result.ok) return result;
        }
        return { ok: true };
      };
      const text = command.on
        ? command.what === "orders"
          ? `Orders from your phone on ${row.name} are on. Each one asks for a yes to its exact words.`
          : `${words} also reach your phone on ${row.name}.`
        : `${words} ${command.what === "orders" ? "from" : "no longer reach"} your phone on ${row.name}${command.what === "orders" ? " are off" : ""}.`;
      if (command.on && command.what !== "reminders")
        return gated(
          "channel",
          "channels",
          "enable",
          {
            title: `${words} ${command.what === "orders" ? "from" : "on"} your phone (${row.name})`,
            why: "Whoever holds that phone can then answer for you.",
            risk: command.what === "orders" ? "risky" : "review",
            done: text,
          },
          apply,
        );
      const result = await apply();
      return reply({
        kind: command.on ? "enable" : "disable",
        ok: result.ok,
        text: result.ok ? text : result.error || "It did not work.",
      });
    }
    case "say": {
      const person = personFor(row, command.person);
      if (!person)
        return reply({
          kind: "run",
          ok: false,
          text: row.people.length
            ? `${command.person} is not paired on ${row.name}. I can write to ${row.people.map((p) => p.name).join(", ")}.`
            : `Nobody is paired on ${row.name} yet, so I cannot write to ${command.person}.`,
        });
      return gated(
        "channel",
        "channels",
        "run",
        {
          title: `Send ${person.name} a message on ${row.name}`,
          why: `“${short(command.text, 300)}”`,
          risk: "review",
          done: `Sent to ${person.name} on ${row.name}.`,
        },
        () => sayOnChannel(row.id, person.id, command.text),
      );
    }
  }
}

const PAIR_FIRST =
  "Connect the bot under Services, turn its channel on, then say “pair my phone with Telegram”.";

const ME = /^(?:me|myself|mujhe|mujhko|apne ?aap|मुझे|मुझको)$/iu;
const personFor = (row: ChannelRow, name: string): ChannelPerson | undefined =>
  ME.test(name.trim())
    ? row.people.find((person) => person.role === "me")
    : row.people.find((person) => person.name.toLowerCase() === name.trim().toLowerCase());

/* -------------------------------------------------------------------- turn */

async function history(): Promise<SectionResult> {
  const [runs, all] = await Promise.all([readConnectorRuns(), listConnectors()]);
  const nameOf = (id: string) => all.find((row) => row.id === id)?.name ?? id;
  const today = runs.filter((run) => new Date(run.at).toDateString() === new Date().toDateString());
  return say("connector", "activity", {
    kind: "history",
    ok: true,
    text: runs.length
      ? `${count(today.length, "call")} today, ${today.filter((run) => !run.ok).length} failed. The last ones:\n${runs
          .slice(0, 6)
          .map(
            (run) =>
              `${nameOf(serviceOfRun(run))}, ${run.action}: ${run.ok ? "ok" : `failed${run.error ? ` (${short(run.error, 80)})` : ""}`}`,
          )
          .join("\n")}`
      : "None of your services was called yet.",
    spoken: runs.length
      ? `${count(today.length, "call")} today, ${today.filter((run) => !run.ok).length} failed.`
      : "Nothing yet.",
  });
}

async function carryOut(
  command: Exclude<ConnectorCommand, { kind: "needs" }>,
  all: Connector[],
  voice: boolean,
): Promise<SectionResult> {
  switch (command.kind) {
    case "list":
      if (command.what === "services") return listServices(all);
      if (command.what === "servers") return listServers();
      if (command.what === "channels") return listChannels(await readChannels());
      return say("MCP server", "servers", {
        kind: "list",
        ok: true,
        text: `Ready to add:\n${MCP_PRESETS.map((row) => `${row.name}: ${row.what}`).join("\n")}`,
        spoken: `${count(MCP_PRESETS.length, "server")} can be added. They are on the screen.`,
        chips: MCP_PRESETS.filter((row) => !row.asks && !row.url)
          .slice(0, 3)
          .map((row) => ({ label: row.name, prompt: `add the ${row.name} mcp server` })),
      });
    case "history":
      return history();
    case "paired": {
      const status = await readChannels();
      const rows = status.channels.filter((row) => row.people.length);
      return rows.length
        ? listChannels(status)
        : say("channel", "channels", {
            kind: "list",
            ok: true,
            text: `Nobody is paired. Only a phone you paired yourself can write to me. ${PAIR_FIRST}`,
            chips: [{ label: "Pair my phone", prompt: "pair my phone with Telegram" }],
          });
    }
    case "from-phone": {
      const status = await readChannels();
      const live = status.channels.filter((row) => row.people.some((one) => one.role === "me"));
      return say("channel", "channels", {
        kind: "describe",
        ok: true,
        text: live.length
          ? `Yes. Your phone is paired on ${live.map((row) => row.name).join(" and ")}: write to your bot there and I answer.`
          : `Yes, through ${status.channels.map((row) => row.name).join(", ")}. ${PAIR_FIRST} What you write there starts no change on this PC unless you allow orders from your phone. FRIDAY's own phone page is under Devices.`,
        chips: live.length
          ? []
          : [{ label: "Set up Telegram", prompt: "turn on the telegram channel" }],
      });
    }
    case "open": {
      const label = CONNECTORS_ADDRESS.sections.find((row) => row.key === command.section)!.label;
      return say("connector", command.section, {
        kind: "open",
        ok: true,
        text: `${label} is on the Connectors & MCP page.`,
        links: [link(`Open ${label}`, command.section)],
      });
    }
    case "server-add":
      return addServer(command.name, command.command);
    case "server":
    case "tool":
      return server(command);
    case "about":
    case "check":
    case "connect":
    case "disconnect":
    case "why":
    case "alone":
      return service(command, all);
    default:
      return channel(command, voice);
  }
}

export const connectorManager = {
  async manage(line: string, options: SectionOptions): Promise<SectionResult | null> {
    const all = await listConnectors();
    if (!all.length) return null;
    const people = (await readChannels().catch(() => null))?.channels.flatMap((row) =>
      row.people.map((person) => person.name),
    );
    const command = parseConnectorCommand(line, { services: all, people: people ?? [] });
    if (!command) return null;
    if (command.kind === "needs")
      return all.find((row) => row.id === command.service.id)?.connected
        ? null
        : carryOut({ kind: "about", service: command.service }, all, options.voice === true);
    try {
      return await carryOut(command, all, options.voice === true);
    } catch (error) {
      return done(
        "connector",
        "services",
        "describe",
        false,
        (error as Error)?.message || "It did not work.",
      );
    }
  },
};
