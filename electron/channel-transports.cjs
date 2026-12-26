/**
 * FRIDAY · channels: how a message arrives from Telegram, Slack and Discord.
 *
 * Every one of them is an outgoing connection of this PC: a long poll or a socket that FRIDAY opens herself. No port is
 * opened and no public address exists. A transport only reads direct messages and hands them on as plain rows
 * `{ sender, chat, name, text, at }`; who may write, what is answered and how it is sent is electron/channels.cjs.
 *
 *  - Telegram: Bot API getUpdates with a long poll (https://core.telegram.org/bots/api#getupdates).
 *  - Slack: Socket Mode, apps.connections.open with the app-level token; every envelope is acknowledged
 *    (https://docs.slack.dev/apis/events-api/using-socket-mode).
 *  - Discord: the gateway with the DIRECT_MESSAGES intent alone. A bot reads the text of its own direct messages without
 *    the privileged message content intent (https://docs.discord.com/developers/events/gateway#message-content-intent).
 *
 * `open(ctx)` starts one and returns `{ stop() }`. After `stop` nothing is handed on, also not what was on its way.
 */
"use strict";

const netFetch = require("./net-fetch.cjs");

const POLL_SECONDS = 25;
const RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
const CONFLICT_RETRY_MS = 60_000;

const text = (value) => (value == null ? "" : String(value));

/** A socket the way every other request leaves this PC: the local-only switch first, then the proxy Windows names. */
async function openSocket(url) {
  const asWeb = url.replace(/^ws/i, "http");
  if (!netFetch.egressDecision(asWeb).allow)
    throw Object.assign(new Error("privacy mode keeps this request on the device"), {
      code: "LOCAL_ONLY",
    });
  const undici = netFetch.loadUndici();
  if (typeof undici?.WebSocket !== "function") return new globalThis.WebSocket(url);
  await netFetch.primeSystemProxy();
  const dispatcher =
    netFetch.dispatcherFor(await netFetch.electronProxyFor(asWeb)) || netFetch.nodeDispatcher();
  return new undici.WebSocket(url, dispatcher ? { dispatcher } : undefined);
}

/** One running transport: its timers, its state and the end that nothing outlives. */
function session({ onText, onState, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let over = false;
  let failures = 0;
  const timers = new Set();
  const ends = new Set();
  const later = (run, ms) => {
    const timer = setTimer(() => {
      timers.delete(timer);
      if (!over) run();
    }, ms);
    timer?.unref?.();
    timers.add(timer);
    return timer;
  };
  return {
    later,
    cancel(timer) {
      clearTimer(timer);
      timers.delete(timer);
    },
    get over() {
      return over;
    },
    live() {
      failures = 0;
      if (!over) onState("live", "");
    },
    text(row) {
      if (!over && row.sender && row.chat && row.text) onText(row);
    },
    /** Tries again after a growing pause. */
    retry(why, run, ms) {
      if (over) return;
      onState("waiting", why);
      later(run, ms ?? RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
      failures += 1;
    },
    /** The service will not take it: trying again would change nothing until the owner does something. */
    fail(why) {
      if (!over) onState("error", why);
      this.stop();
    },
    onStop: (end) => ends.add(end),
    stop() {
      over = true;
      for (const timer of timers) clearTimer(timer);
      timers.clear();
      for (const end of ends) end();
      ends.clear();
    },
  };
}

const said = (error) =>
  error?.code === "LOCAL_ONLY"
    ? "Privacy mode keeps everything on this PC, so no message is fetched."
    : "The service could not be reached.";

/* ---------------------------------------------------------------- telegram */

function telegram(ctx) {
  const run = session(ctx);
  const base = `https://api.telegram.org/bot${text(ctx.fields.token)}`;
  const abort = new AbortController();
  run.onStop(() => abort.abort());
  let offset = 0;
  // The first request answers at once, so the channel shows that it works without waiting for a message.
  let wait = 0;

  const row = (update) => {
    const message = update?.message;
    // Only a person who writes to the bot alone: no group, no channel, no other bot.
    if (!message || message.chat?.type !== "private" || message.from?.is_bot) return null;
    return {
      sender: text(message.from?.id),
      chat: text(message.chat.id),
      name: [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" "),
      text: text(message.text),
      at: Number(message.date) * 1000 || 0,
    };
  };

  const poll = async () => {
    let body;
    let status = 0;
    try {
      const query = new URLSearchParams({
        timeout: String(wait),
        allowed_updates: '["message"]',
        ...(offset ? { offset: String(offset) } : {}),
      });
      const res = await ctx.fetchImpl(`${base}/getUpdates?${query}`, { signal: abort.signal });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch (error) {
      return run.retry(said(error), poll);
    }
    if (run.over) return undefined;
    if (!body?.ok) {
      if (status === 401 || status === 404)
        return run.fail("Telegram no longer accepts this bot's token. Connect Telegram again.");
      if (status === 409)
        return run.retry(
          "Another program reads this bot's messages. Close it, or make a new bot for FRIDAY.",
          poll,
          CONFLICT_RETRY_MS,
        );
      const pause = Number(body?.parameters?.retry_after) * 1000;
      return run.retry("Telegram did not answer as expected.", poll, pause > 0 ? pause : undefined);
    }
    run.live();
    wait = POLL_SECONDS;
    // The next request, with the new offset, is what tells Telegram these were received.
    for (const update of Array.isArray(body.result) ? body.result : []) {
      offset = Math.max(offset, Number(update?.update_id) + 1 || 0);
      const found = row(update);
      if (found) run.text(found);
    }
    run.later(poll, 0);
    return undefined;
  };
  void poll();
  return run;
}

/* ------------------------------------------------------------------- slack */

const unescapeSlack = (value) =>
  text(value).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function slack(ctx) {
  const run = session(ctx);
  const seen = new Set();
  let socket = null;
  run.onStop(() => socket?.close());

  const receive = (frame, from) => {
    if (frame?.envelope_id) from.send(JSON.stringify({ envelope_id: frame.envelope_id }));
    if (frame?.type === "hello") return run.live();
    if (frame?.type === "disconnect") return from.close();
    const event = frame?.type === "events_api" ? frame.payload?.event : null;
    if (event?.type !== "message" || event.channel_type !== "im") return undefined;
    // An edit, a join or a bot's own line has a subtype or a bot id.
    if (event.subtype || event.bot_id || !event.user) return undefined;
    const id = text(frame.payload.event_id || `${event.channel}:${event.ts}`);
    if (seen.has(id)) return undefined;
    seen.add(id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    return run.text({
      sender: text(event.user),
      chat: text(event.channel),
      name: "",
      text: unescapeSlack(event.text),
      at: Number(event.ts) * 1000 || 0,
    });
  };

  const connect = async () => {
    let opened;
    try {
      const res = await ctx.fetchImpl("https://slack.com/api/apps.connections.open", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${text(ctx.fields.appToken)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
      });
      opened = await res.json().catch(() => null);
    } catch (error) {
      return run.retry(said(error), connect);
    }
    if (run.over) return undefined;
    if (!opened?.ok) {
      const why = text(opened?.error);
      if (/invalid_auth|not_authed|account_inactive|token_revoked|not_allowed_token/.test(why))
        return run.fail("Slack does not accept the app-level token (it starts with xapp-).");
      if (/missing_scope/.test(why))
        return run.fail("The app-level token needs the scope connections:write.");
      return run.retry("Slack did not open a connection.", connect);
    }
    return listen(run, ctx, text(opened.url), connect, {
      take: (next) => (socket = next),
      receive,
    });
  };
  void connect();
  return run;
}

/* ----------------------------------------------------------------- discord */

const DISCORD_GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
const DIRECT_MESSAGES = 1 << 12;
/** Close codes after which the same request would be refused again. */
const DISCORD_FATAL = {
  4004: "Discord no longer accepts this bot's token. Connect Discord again.",
  4013: "Discord did not accept what FRIDAY asked to read.",
  4014: "Discord did not accept what FRIDAY asked to read.",
};

function discord(ctx) {
  const run = session(ctx);
  let socket = null;
  let beat = null;
  let last = null;
  run.onStop(() => socket?.close());

  const receive = (frame, from) => {
    if (typeof frame?.s === "number") last = frame.s;
    const heartbeat = () => from.send(JSON.stringify({ op: 1, d: last }));
    if (frame?.op === 10) {
      const every = Math.max(5_000, Number(frame.d?.heartbeat_interval) || 41_250);
      const again = () => {
        heartbeat();
        beat = run.later(again, every);
      };
      beat = run.later(again, every / 2);
      return from.send(
        JSON.stringify({
          op: 2,
          d: {
            token: text(ctx.fields.token),
            intents: DIRECT_MESSAGES,
            properties: { os: process.platform, browser: "FRIDAY", device: "FRIDAY" },
          },
        }),
      );
    }
    if (frame?.op === 1) return heartbeat();
    // Reconnect and "invalid session": a new connection signs in again.
    if (frame?.op === 7 || frame?.op === 9) return from.close(4000);
    if (frame?.t === "READY") return run.live();
    const message = frame?.t === "MESSAGE_CREATE" ? frame.d : null;
    if (!message || message.guild_id || message.author?.bot) return undefined;
    return run.text({
      sender: text(message.author?.id),
      chat: text(message.channel_id),
      name: text(message.author?.global_name || message.author?.username),
      text: text(message.content),
      at: Date.parse(text(message.timestamp)) || 0,
    });
  };

  const connect = () => {
    if (beat) run.cancel(beat);
    beat = null;
    last = null;
    return listen(run, ctx, DISCORD_GATEWAY, connect, {
      take: (next) => (socket = next),
      receive,
      fatal: (code) => DISCORD_FATAL[code],
    });
  };
  void connect();
  return run;
}

/** Opens a socket, reads its JSON frames, and connects again when it ends. */
async function listen(run, ctx, url, again, { take, receive, fatal = () => "" }) {
  let socket;
  try {
    socket = await (ctx.openSocket || openSocket)(url);
  } catch (error) {
    return run.retry(said(error), again);
  }
  if (run.over) return socket.close();
  take(socket);
  let ended = false;
  const end = (code) => {
    if (ended || run.over) return;
    ended = true;
    const why = fatal(code);
    if (why) run.fail(why);
    else run.retry("The connection ended and is opened again.", again);
  };
  socket.addEventListener("message", (event) => {
    if (run.over) return;
    let frame;
    try {
      frame = JSON.parse(String(event.data));
    } catch {
      return;
    }
    receive(frame, socket);
  });
  socket.addEventListener("close", (event) => end(event?.code));
  socket.addEventListener("error", () => end(0));
  return undefined;
}

module.exports = { TRANSPORTS: { telegram, slack, discord }, openSocket };
