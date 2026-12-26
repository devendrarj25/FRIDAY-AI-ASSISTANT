/**
 * Talking with FRIDAY from a messenger, end to end in the main process: the real connectors store and the real
 * transports, with a Telegram, a Slack and a Discord that answer the way their documentation says.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const connectors = require_("../../electron/connectors.cjs");
const credentials = require_("../../electron/credentials.cjs");
const { createChannels, partsOf, holdsPrivate } = require_("../../electron/channels.cjs");

type Row = Record<string, unknown>;
type Status = {
  halted: boolean;
  channels: {
    id: string;
    on: boolean;
    state: string;
    detail: string;
    missing: string[];
    ignored: number;
    people: Row[];
  }[];
  pairing: { code: string; channel: string } | null;
  waiting: { code: string; kind: string; text: string; name: string }[];
  impossible: { id: string; reason: string }[];
};

const until = async (test: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  return Boolean(test());
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

let root = "";
const ends: (() => void)[] = [];

/** A Telegram that keeps updates until the next poll confirms them, as the Bot API does. */
function telegram() {
  const queue: Row[] = [];
  const sent: { chat: string; text: string }[] = [];
  let id = 100;
  let wake: (() => void) | null = null;
  const state = { polls: 0, status: 200, body: null as unknown };
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/getMe")) return json({ ok: true, result: { username: "friday_bot" } });
    if (pathname.endsWith("/sendMessage")) {
      const body = JSON.parse(String(init.body)) as { chat_id: string; text: string };
      sent.push({ chat: body.chat_id, text: body.text });
      return json({ ok: true, result: { chat: { id: body.chat_id } } });
    }
    state.polls += 1;
    if (state.body) return json(state.body, state.status);
    const offset = Number(searchParams.get("offset") || 0);
    while (queue.length && Number(queue[0]!["update_id"]) < offset) queue.shift();
    if (!queue.length && searchParams.get("timeout") !== "0")
      await new Promise<void>((resolve, reject) => {
        wake = resolve;
        init.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    return json({ ok: true, result: queue.slice() });
  };
  const write = (from: number, text: string, extra: Row = {}) => {
    queue.push({
      update_id: (id += 1),
      message: {
        date: Math.floor(Date.now() / 1000),
        text,
        from: { id: from, first_name: `P${from}` },
        chat: { id: from, type: "private" },
        ...extra,
      },
    });
    wake?.();
  };
  return { fetchImpl, write, sent, state };
}

async function setup(options: Row = {}) {
  const tg = telegram();
  await connectors.connect(root, "telegram", { token: "t-1" }, tg.fetchImpl);
  const events: Row[] = [];
  const log: Row[] = [];
  const stop = { on: false };
  const channels = createChannels({
    root: () => root,
    connectors,
    fetchImpl: tg.fetchImpl,
    emit: (event: Row) => events.push(event),
    record: (row: Row) => log.push(row),
    halted: () => stop.on,
    ...options,
  });
  ends.push(() => channels.stopAll());
  const status = () => channels.status() as Status;
  const row = (id = "telegram") => status().channels.find((c) => c.id === id)!;
  const on = async () => {
    expect(channels.handle({ action: "on", channel: "telegram" })).toEqual({ ok: true });
    expect(await until(() => row().state === "live")).toBe(true);
  };
  const pair = async (from: number, role: "me" | "guest") => {
    const made = channels.handle({ action: "pair", channel: "telegram", role, name: `N${from}` });
    tg.write(from, made.pairing.code.toLowerCase());
    expect(await until(() => row().people.some((p) => p["id"] === String(from)))).toBe(true);
    await until(() => tg.sent.some((m) => /You are connected/.test(m.text)));
    tg.sent.length = 0;
    events.length = 0;
  };
  const got = (type: string) => events.find((event) => event["type"] === type);
  return { tg, channels, events, log, stop, status, row, on, pair, got };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-channels-"));
});
afterEach(() => {
  while (ends.length) ends.pop()!();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a channel is the owner's to open", () => {
  it("is off until he turns it on, and opens nothing before", async () => {
    const { tg, channels, row } = await setup();
    channels.sync();
    expect(row()).toMatchObject({ on: false, state: "off", people: [] });
    await new Promise((r) => setTimeout(r, 30));
    expect(tg.state.polls).toBe(0);
    expect(channels.handle({ action: "pair", channel: "telegram" }).ok).toBe(false);
  });

  it("asks for a connected service, and says what Slack still needs", async () => {
    const { channels, row, status } = await setup();
    expect(channels.handle({ action: "on", channel: "discord" }).error).toMatch(/Connect Discord/);
    await connectors.connect(root, "slack", { token: "b-1" }, async () =>
      json({ ok: true, user: "f", team: "t" }),
    );
    expect(row("slack").missing).toEqual(["appToken"]);
    expect(channels.handle({ action: "on", channel: "slack" }).error).toMatch(/app-level token/);
    expect(channels.handle({ action: "on", channel: "whatsapp" }).ok).toBe(false);
    expect(status().impossible[0]).toMatchObject({ id: "whatsapp" });
  });

  it("ends with its service, and nothing about it is left behind", async () => {
    const { channels, on, pair, row } = await setup();
    await on();
    await pair(7, "me");
    await connectors.disconnect(root, "telegram");
    channels.sync();
    expect(row()).toMatchObject({ on: false, state: "off", people: [] });
  });

  it("says when the token is refused and stops asking", async () => {
    const { tg, channels, row } = await setup();
    tg.state.body = { ok: false };
    tg.state.status = 401;
    channels.handle({ action: "on", channel: "telegram" });
    expect(await until(() => row().state === "error")).toBe(true);
    expect(row().detail).toMatch(/Connect Telegram again/);
    const polls = tg.state.polls;
    await new Promise((r) => setTimeout(r, 40));
    expect(tg.state.polls).toBe(polls);
  });
});

describe("only paired people are read", () => {
  it("does not answer a stranger and keeps nothing of the message", async () => {
    const { tg, events, log, on, row } = await setup();
    await on();
    tg.write(5, "what is his bank balance");
    expect(await until(() => row().ignored === 1)).toBe(true);
    expect(tg.sent).toEqual([]);
    expect(events).toEqual([]);
    expect(JSON.stringify(log)).not.toContain("bank");
    expect(fs.readFileSync(path.join(root, "config", "connectors.json"), "utf8")).not.toContain(
      "bank",
    );
  });

  it("ignores groups, channels and other bots, also from a paired person", async () => {
    const { tg, events, on, pair } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "in a group", { chat: { id: -9, type: "group" } });
    tg.write(7, "a bot", { from: { id: 7, is_bot: true } });
    tg.write(7, "really me");
    expect(await until(() => events.length > 0)).toBe(true);
    expect(events.map((event) => event["text"])).toEqual(["really me"]);
  });

  it("takes a pairing code once, and voids it after five wrong tries", async () => {
    const { tg, channels, status, on, row } = await setup();
    await on();
    channels.handle({ action: "pair", channel: "telegram", role: "me" });
    for (let i = 0; i < 5; i += 1) tg.write(9, `AAAA-AAA${i}`);
    expect(await until(() => status().pairing === null)).toBe(true);
    expect(row().people).toEqual([]);

    const { code } = channels.handle({
      action: "pair",
      channel: "telegram",
      role: "guest",
    }).pairing;
    tg.write(9, `/start ${code}`);
    expect(await until(() => row().people.length === 1)).toBe(true);
    tg.write(10, code);
    await until(() => row().ignored >= 1);
    expect(row().people.map((p) => p["id"])).toEqual(["9"]);
    // A guest gets no right of the owner, whatever is asked for him.
    channels.handle({
      action: "person",
      channel: "telegram",
      person: "9",
      set: { approvals: true, orders: true, reminders: true },
    });
    expect(row().people[0]).toMatchObject({ approvals: false, orders: false, reminders: false });
  });

  it("forgets the code after ten minutes", async () => {
    let time = Date.now();
    const { channels, status, on } = await setup({ now: () => time });
    await on();
    channels.handle({ action: "pair", channel: "telegram", role: "me" });
    expect(status().pairing).not.toBeNull();
    time += 10 * 60_000;
    expect(status().pairing).toBeNull();
  });

  it("does not read a paused or removed person", async () => {
    const { tg, channels, events, on, pair } = await setup();
    await on();
    await pair(7, "me");
    const set = (action: string, extra: Row = {}) =>
      channels.handle({ action, channel: "telegram", person: "7", ...extra });
    expect(set("person", { set: { paused: true } }).ok).toBe(true);
    tg.write(7, "one");
    expect(set("person", { set: { paused: false } }).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(set("remove").ok).toBe(true);
    tg.write(7, "two");
    await new Promise((r) => setTimeout(r, 40));
    expect(events.filter((event) => event["type"] === "message").length).toBeLessThanOrEqual(1);
    expect(events.some((event) => event["text"] === "two")).toBe(false);
  });
});

describe("a message and its answer", () => {
  it("reaches the window once and the answer goes back to that person", async () => {
    const { tg, channels, log, on, pair, got } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "kal mausam kaisa hai?");
    expect(await until(() => got("message"))).toBe(true);
    expect(got("message")).toMatchObject({
      channel: "telegram",
      service: "Telegram",
      name: "N7",
      role: "me",
      text: "kal mausam kaisa hai?",
    });
    const key = got("message")!["key"];
    expect(channels.handle({ action: "take", key })).toEqual({ ok: true });
    expect((await channels.handle({ action: "answer", key, text: "Dhoop rahegi." })).ok).toBe(true);
    expect(tg.sent).toEqual([{ chat: "7", text: "Dhoop rahegi." }]);
    // The same key answers nothing a second time.
    expect((await channels.handle({ action: "answer", key, text: "x" })).ok).toBe(false);
    expect(log.at(-1)).toMatchObject({ id: "connectors/telegram", trigger: "channel", ok: true });
    expect(JSON.stringify(log)).not.toContain("mausam");
  });

  it("keeps an answer with private details on the PC until the owner says yes", async () => {
    const { tg, channels, status, on, pair, got } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "Asha ka number do");
    await until(() => got("message"));
    const key = got("message")!["key"];
    const secret = `Her number is ${["98765", "43210"].join("")} and mail asha@example.com`;
    expect(holdsPrivate(secret)).toBe(true);
    await channels.handle({ action: "answer", key, text: secret });
    expect(tg.sent).toHaveLength(1);
    expect(tg.sent[0]!.text).not.toContain("98765");
    const { code } = status().waiting[0]!;
    expect(tg.sent[0]!.text).toContain(code);
    tg.write(7, `haan ${code}`);
    expect(await until(() => tg.sent.length === 2)).toBe(true);
    expect(tg.sent[1]!.text).toBe(secret);
    expect(status().waiting).toEqual([]);
    tg.write(7, `yes ${code}`);
    await until(() => tg.sent.length === 3);
    expect(tg.sent[2]!.text).toMatch(/not waiting/);
  });

  it("lets only the PC release a private answer to a guest", async () => {
    const { tg, channels, status, on, pair, got } = await setup();
    await on();
    await pair(8, "guest");
    tg.write(8, "address?");
    await until(() => got("message"));
    await channels.handle({
      action: "answer",
      key: got("message")!["key"],
      text: "Nothing secret in the words",
      private: true,
    });
    const { code } = status().waiting[0]!;
    expect(tg.sent[0]!.text).not.toContain(code);
    tg.write(8, `yes ${code}`);
    // For a guest that line is just one more question.
    await until(() => tg.sent.length > 1);
    expect(status().waiting).toHaveLength(1);
    expect(channels.handle({ action: "release", code, allow: true }).ok).toBe(true);
    await until(() => tg.sent.some((m) => m.text === "Nothing secret in the words"));
    expect(tg.sent.at(-1)).toEqual({ chat: "8", text: "Nothing secret in the words" });
  });

  it("holds each person to a limit and says so once", async () => {
    const { tg, events, on, pair } = await setup();
    await on();
    await pair(7, "me");
    for (let i = 0; i < 16; i += 1) tg.write(7, "/help");
    await until(() => tg.sent.length >= 11);
    await new Promise((r) => setTimeout(r, 30));
    expect(tg.sent.filter((m) => /at once/.test(m.text))).toHaveLength(1);
    expect(tg.sent.length).toBe(11);
    expect(events).toEqual([]);
  });

  it("does not answer what waited while FRIDAY was closed as if it were new", async () => {
    const { tg, events, on, pair } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "turn on the light", { date: Math.floor(Date.now() / 1000) - 3600 });
    await until(() => tg.sent.length);
    expect(tg.sent[0]!.text).toMatch(/not running/);
    expect(events).toEqual([]);
  });

  it("says so when the window does not take a message", async () => {
    const timers: { run: () => void; ms: number }[] = [];
    const { tg, on, pair, got } = await setup({
      setTimer: (run: () => void, ms: number) =>
        ms === 15_000 ? timers.push({ run, ms }) : setTimeout(run, ms),
    });
    await on();
    await pair(7, "me");
    tg.write(7, "hi there");
    await until(() => got("message"));
    timers[0]!.run();
    await until(() => tg.sent.length);
    expect(tg.sent[0]!.text).toMatch(/not ready on the PC/);
  });

  it("cuts a long answer into parts the service takes", () => {
    const parts = partsOf("word ".repeat(5000), 4000) as string[];
    expect(parts).toHaveLength(4);
    expect(parts.every((part) => part.length <= 4000)).toBe(true);
    expect(parts.at(-1)).toMatch(/The rest is in FRIDAY/);
    expect(partsOf("short", 4000)).toEqual(["short"]);
  });
});

describe("orders, approvals and stop from the phone", () => {
  it("refuses an order until the owner allows orders, then asks for a yes to the exact words", async () => {
    const { tg, channels, status, events, on, pair, got } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "do delete my downloads");
    await until(() => tg.sent.length);
    expect(tg.sent[0]!.text).toMatch(/Orders from this phone are off/);
    channels.handle({
      action: "person",
      channel: "telegram",
      person: "7",
      set: { orders: true },
    });
    tg.write(7, "do clean the downloads folder");
    await until(() => status().waiting.length);
    expect(events).toEqual([]);
    expect(tg.sent[1]!.text).toContain("clean the downloads folder");
    tg.write(7, `yes ${status().waiting[0]!.code}`);
    expect(await until(() => got("order"))).toBe(true);
    expect(got("order")).toMatchObject({ text: "clean the downloads folder", role: "me" });
  });

  it("a right he takes back takes back what waits on it", async () => {
    const { tg, channels, status, events, on, pair } = await setup();
    const set = (patch: Row) =>
      channels.handle({ action: "person", channel: "telegram", person: "7", set: patch });
    await on();
    await pair(7, "me");
    set({ orders: true });
    tg.write(7, "do clean the downloads folder");
    await until(() => status().waiting.length);
    const code = status().waiting[0]!.code;
    await channels.handle({ action: "notify", kind: "approval", ref: "gov-1", title: "Clock" });
    const approval = /yes (\d{6})/.exec(tg.sent.at(-1)!.text)![1]!;
    set({ orders: false });
    expect(status().waiting).toEqual([]);
    expect(channels.handle({ action: "release", code, allow: true }).ok).toBe(false);
    set({ approvals: false });
    tg.sent.length = 0;
    tg.write(7, `yes ${code}`);
    tg.write(7, `yes ${approval}`);
    await until(() => tg.sent.length === 2);
    expect(tg.sent[1]!.text).toMatch(/not waiting for an answer any more/);
    expect(events).toEqual([]);
  });

  it("offers an approval to the owner's phone alone, and hands back his answer", async () => {
    const { tg, channels, on, pair, got } = await setup();
    await on();
    await pair(8, "guest");
    await pair(7, "me");
    const told = await channels.handle({
      action: "notify",
      kind: "approval",
      ref: "gov-1",
      title: "Install the clock tool",
    });
    expect(told).toEqual({ ok: true, sent: 1 });
    expect(tg.sent[0]!.chat).toBe("7");
    const code = /yes (\d{6})/.exec(tg.sent[0]!.text)![1]!;
    tg.write(8, `yes ${code}`);
    await until(() => got("message"));
    expect(got("decide")).toBeUndefined();
    tg.write(7, `नहीं ${code}`);
    expect(await until(() => got("decide"))).toBe(true);
    expect(got("decide")).toMatchObject({ ref: "gov-1", allow: false, person: "7" });
  });

  it("only says that something waits when it is risky or private", async () => {
    const { tg, channels, on, pair } = await setup();
    await on();
    await pair(7, "me");
    await channels.handle({
      action: "notify",
      kind: "approval",
      ref: "a",
      title: "Edit policy",
      phone: false,
    });
    await channels.handle({
      action: "notify",
      kind: "reminder",
      title: `Pay with card ${["4111", "1111", "1111", "1111"].join(" ")}`,
    });
    expect(tg.sent.map((m) => m.text)).toEqual([
      "“Edit policy” waits for your yes in FRIDAY on the PC.",
      "You have a reminder. It is in FRIDAY on the PC.",
    ]);
  });

  it("voids every code after five wrong ones", async () => {
    const { tg, channels, on, pair, got } = await setup();
    await on();
    await pair(7, "me");
    await channels.handle({ action: "notify", kind: "approval", ref: "gov-1", title: "Clock" });
    const code = /yes (\d{6})/.exec(tg.sent[0]!.text)![1]!;
    for (let i = 0; i < 5; i += 1)
      tg.write(7, `yes ${String((Number(code) + 1 + i) % 1_000_000).padStart(6, "0")}`);
    await until(() => tg.sent.some((m) => /Too many wrong codes/.test(m.text)));
    tg.write(7, `yes ${code}`);
    await until(() => tg.sent.length >= 7);
    expect(got("decide")).toBeUndefined();
  });

  it("stops everything from the phone, and Stop everything ends the channel", async () => {
    const { tg, channels, status, stop, row, on, pair, got, events } = await setup();
    await on();
    await pair(7, "me");
    tg.write(7, "sab band karo");
    expect(await until(() => got("stop"))).toBe(true);
    stop.on = true;
    channels.stopAll();
    expect(row()).toMatchObject({ on: true, state: "stopped", detail: "Stop everything is on." });
    expect(channels.handle({ action: "on", channel: "telegram" }).ok).toBe(false);
    const polls = tg.state.polls;
    events.length = 0;
    tg.write(7, "are you there");
    channels.sync();
    await new Promise((r) => setTimeout(r, 30));
    expect(tg.state.polls).toBe(polls);
    expect(events).toEqual([]);
    // Resume opens it again, with its people.
    stop.on = false;
    channels.sync();
    expect(await until(() => status().channels[0]!.state === "live")).toBe(true);
    expect(row().people).toHaveLength(1);
  });

  it("carries people into a backup and brings them back paused", async () => {
    const { channels, on, pair, row } = await setup();
    await on();
    await pair(7, "me");
    const file = JSON.parse(JSON.stringify(channels.handle({ action: "save" }).channels));
    expect(JSON.stringify(file)).not.toContain("t-1");
    channels.handle({ action: "remove", channel: "telegram", person: "7" });
    expect(channels.handle({ action: "restore", channels: file })).toEqual({ ok: true, count: 1 });
    expect(row().people[0]).toMatchObject({ id: "7", paused: true, orders: false });
    expect(channels.handle({ action: "restore", channels: { telegram: "x" } }).count).toBe(0);
  });
});

/** A socket of the service's side: what FRIDAY sends is kept, frames are handed to her. */
class FakeSocket extends EventTarget {
  sent: Row[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(JSON.parse(data) as Row);
  }
  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
  frame(value: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  }
}

describe("Slack and Discord by their own sockets", () => {
  const sockets: { url: string; socket: FakeSocket }[] = [];
  const openSocket = async (url: string) => {
    const socket = new FakeSocket();
    sockets.push({ url, socket });
    return socket;
  };
  beforeEach(() => {
    sockets.length = 0;
  });

  async function engine(id: string, values: Row, fetchImpl: typeof fetch) {
    await connectors.connect(root, id, values, fetchImpl);
    const events: Row[] = [];
    const channels = createChannels({
      root: () => root,
      connectors,
      fetchImpl,
      openSocket,
      emit: (event: Row) => events.push(event),
    });
    ends.push(() => channels.stopAll());
    expect(channels.handle({ action: "on", channel: id })).toEqual({ ok: true });
    await until(() => sockets.length);
    const state = () => (channels.status() as Status).channels.find((row) => row.id === id)!;
    return { channels, events, state, socket: sockets[0]!.socket };
  }

  it("acknowledges every Slack envelope, reads direct messages once, and answers in that chat", async () => {
    const sent: Row[] = [];
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      calls.push(`${url} ${(init.headers as Record<string, string>)["Authorization"]}`);
      if (url.endsWith("auth.test")) return json({ ok: true, user: "friday", team: "home" });
      if (url.endsWith("apps.connections.open"))
        return json({ ok: true, url: "wss://slack.test/1" });
      sent.push(JSON.parse(String(init.body)) as Row);
      return json({ ok: true, channel: "D1" });
    }) as unknown as typeof fetch;
    const { channels, events, state, socket } = await engine(
      "slack",
      { token: "bot-1", appToken: "app-1" },
      fetchImpl,
    );
    expect(calls.some((call) => /connections\.open Bearer app-1$/.test(call))).toBe(true);
    expect(sockets[0]!.url).toBe("wss://slack.test/1");
    socket.frame({ type: "hello" });
    expect(state().state).toBe("live");
    const { code } = channels.handle({ action: "pair", channel: "slack", role: "me" }).pairing;
    let n = 0;
    const say = (text: string, over: Row = {}, id = `E${(n += 1)}`) =>
      socket.frame({
        type: "events_api",
        envelope_id: `env-${id}`,
        payload: {
          event_id: id,
          event: {
            type: "message",
            channel_type: "im",
            user: "U1",
            channel: "D1",
            ts: String(Date.now() / 1000),
            text,
            ...over,
          },
        },
      });
    say(code);
    expect(state().people).toHaveLength(1);
    say("a &amp; b", {}, "same");
    say("a &amp; b", {}, "same");
    say("edited", { subtype: "message_changed" });
    say("in a room", { channel_type: "channel" });
    const messages = events.filter((event) => event["type"] === "message");
    expect(messages.map((event) => event["text"])).toEqual(["a & b"]);
    expect(socket.sent.filter((frame) => frame["envelope_id"])).toHaveLength(5);
    await channels.handle({ action: "take", key: messages[0]!["key"] });
    await channels.handle({ action: "answer", key: messages[0]!["key"], text: "done" });
    expect(sent.at(-1)).toEqual({ channel: "D1", text: "done" });
    channels.stopAll();
    expect(socket.closed).toBe(true);
  });

  it("signs in to Discord for direct messages alone and gives up on a refused token", async () => {
    const fetchImpl = (async () =>
      json({ id: "1", username: "friday" })) as unknown as typeof fetch;
    const { channels, events, state, socket } = await engine(
      "discord",
      { token: "d-1" },
      fetchImpl,
    );
    socket.frame({ op: 10, d: { heartbeat_interval: 60_000 } });
    expect(socket.sent[0]).toMatchObject({ op: 2, d: { token: "d-1", intents: 4096 } });
    socket.frame({ op: 0, t: "READY", s: 1, d: {} });
    expect(state().state).toBe("live");
    const { code } = channels.handle({ action: "pair", channel: "discord", role: "me" }).pairing;
    const say = (content: string, over: Row = {}) =>
      socket.frame({
        op: 0,
        t: "MESSAGE_CREATE",
        s: 2,
        d: {
          author: { id: "55", username: "asha" },
          channel_id: "DM",
          timestamp: new Date().toISOString(),
          content,
          ...over,
        },
      });
    say(code);
    say("in a server", { guild_id: "9" });
    say("hello");
    expect(events.filter((e) => e["type"] === "message").map((e) => e["text"])).toEqual(["hello"]);
    socket.frame({ op: 1 });
    expect(socket.sent.at(-1)).toEqual({ op: 1, d: 2 });
    socket.close(4004);
    expect(state()).toMatchObject({ state: "error" });
    expect(state().detail).toMatch(/Connect Discord again/);
    expect(sockets).toHaveLength(1);
  });
});

it("never writes a key of a channel to the settings file", async () => {
  await connectors.connect(root, "telegram", { token: "very-secret" }, telegram().fetchImpl);
  expect(fs.readFileSync(path.join(root, "config", "connectors.json"), "utf8")).not.toContain(
    "very-secret",
  );
  expect(credentials.getSecret(root, "connector.telegram.token")).toBe("very-secret");
});
