/**
 * FRIDAY · channels: talking with FRIDAY from Telegram, Slack or Discord.
 *
 * A channel is a second use of a connected service. It is off until the owner turns it on, opens no port (see
 * electron/channel-transports.cjs) and keeps these rules here, in the main process, whatever a page or a model says:
 *
 *  - Only paired people are read. A person is paired by sending the short code the owner made in FRIDAY: one use, ten
 *    minutes, void after five wrong tries. Anyone else is not answered and nothing of the message is kept.
 *  - A message is data from outside. It is answered, never obeyed: only a person the owner allowed it to may give an
 *    order (`do …`), and even then the exact line waits for a yes first.
 *  - An answer that holds private details waits for a yes before it leaves this PC: the owner's own, on his phone or
 *    here; for anybody else, the owner's here.
 *  - Each person has a limit per minute and per hour. A long text is cut.
 *  - Stop everything ends every connection and drops what waits. Nothing starts again until FRIDAY is resumed.
 *
 * What is kept (which channels are on, who is paired) stands with the service in config/connectors.json, and goes when
 * the service is disconnected. The keys stay in the credential store. No message text is written to disk.
 */
"use strict";

const crypto = require("node:crypto");
const privacy = require("./privacy-firewall.cjs");
const { TRANSPORTS } = require("./channel-transports.cjs");

const CHANNELS = {
  telegram: {
    name: "Telegram",
    needs: ["token"],
    send: { action: "send", to: "chat_id" },
    max: 4000,
    how: [
      "In Telegram, write to BotFather, send /newbot and copy the token.",
      "Connect Telegram with that token under Services.",
      "Turn the channel on here and make a pairing code.",
      "Open your bot in Telegram and send it the code.",
    ],
  },
  slack: {
    name: "Slack",
    needs: ["appToken"],
    send: { action: "post", to: "channel" },
    max: 3500,
    how: [
      "In your Slack app, turn on Socket Mode and make an app-level token with connections:write.",
      "Give the bot im:history and chat:write, and subscribe it to message.im.",
      "Add the app-level token to Slack under Services.",
      "Turn the channel on here, make a pairing code, and send it to the app in Slack.",
    ],
  },
  discord: {
    name: "Discord",
    needs: ["token"],
    send: { action: "post", to: "channel" },
    max: 1900,
    how: [
      "Make a bot in the Discord developer portal and copy its token.",
      "Connect Discord with that token under Services, and invite the bot to a server you are in.",
      "Turn the channel on here and make a pairing code.",
      "Open a direct message with the bot and send it the code.",
    ],
  },
};

/** What cannot be a channel, and why. */
const IMPOSSIBLE = [
  {
    id: "whatsapp",
    name: "WhatsApp",
    reason:
      "WhatsApp hands messages only to a public web address, and FRIDAY opens none on your PC. She can still send with the WhatsApp Cloud service.",
  },
];

const PAIR_MS = 10 * 60_000;
const PAIR_TRIES = 5;
const YES_MS = 10 * 60_000;
const YES_TRIES = 5;
/** A message that waited longer than this (FRIDAY was closed) is not answered as if it were new. */
const LATE_MS = 15 * 60_000;
const PER_MINUTE = 10;
const PER_HOUR = 60;
const MAX_WAITING = 10;
const MAX_TEXT = 4000;
const MAX_PARTS = 4;
const TAKE_MS = 15_000;
const ANSWER_MS = 4 * 60_000;
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const text = (value) => (value == null ? "" : String(value));
const oneLine = (value, max) =>
  text(value)
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const codeOf = (value) =>
  text(value)
    .replace(/^\s*\/(?:start|pair)\b/i, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

const YES = /^\/?(?:yes|y|ok|haan?|ha|ji|हाँ|हां|हा|जी)[\s:,-]*(\d{6})[.!।]?$/iu;
const NO = /^\/?(?:no|n|nahi|nahin|na|mat|नहीं|नही|ना|मत)[\s:,-]*(\d{6})[.!।]?$/iu;
const STOP =
  /^\/?(?:stop|stop everything|sab (?:band|roko|rok do)(?: karo)?|सब (?:बंद|रोको|रोक दो)(?: करो)?)[.!।]?$/iu;
const HELP = /^\/?(?:help|start|madad|मदद)[?.!।]?$/iu;
const ORDER = /^\/?(?:do|karo|करो)[\s:]+(\S[\s\S]*)$/iu;

/** Is this text something that may not leave the PC by itself? */
const holdsPrivate = (value) =>
  ["sensitive", "private"].includes(privacy.classify(text(value)).level);

/** A long answer in parts the service takes, broken at a line or a word. */
function partsOf(value, max) {
  let rest = text(value).trim();
  const parts = [];
  while (rest && parts.length < MAX_PARTS) {
    if (rest.length <= max) {
      parts.push(rest);
      return parts;
    }
    const room = parts.length === MAX_PARTS - 1 ? max - 40 : max;
    const head = rest.slice(0, room);
    const at = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(" "));
    const cut = at > room / 2 ? at : room;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts[parts.length - 1] += "\n… The rest is in FRIDAY.";
  return parts;
}

const cleanPerson = (row) => ({
  id: text(row?.id),
  chat: text(row?.chat),
  name: oneLine(row?.name, 60) || "Someone",
  role: row?.role === "me" ? "me" : "guest",
  pairedAt: Number(row?.pairedAt) || 0,
  lastAt: Number(row?.lastAt) || 0,
  paused: row?.paused === true,
  // Only the owner's own phone can be told about approvals and reminders, answer them, or give an order.
  approvals: row?.role === "me" && row?.approvals === true,
  reminders: row?.role === "me" && row?.reminders === true,
  orders: row?.role === "me" && row?.orders === true,
});

function createChannels({
  root = () => null,
  connectors,
  fetchImpl = undefined,
  openSocket = undefined,
  transports = TRANSPORTS,
  emit = () => undefined,
  changed = () => undefined,
  record = () => undefined,
  halted = () => false,
  now = Date.now,
  random = (max) => crypto.randomInt(max),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const live = new Map(); // channel id -> { run, state, detail, since }
  const jobs = new Map(); // key -> { channel, person, at, taken, timer }
  const waits = new Map(); // code -> { kind, channel, person, ref, text, expiresAt }
  const rates = new Map(); // `${channel}:${person}` -> { times, warned, wrong }
  const ignored = new Map(); // channel id -> how many messages of strangers
  let pairing = null;
  let seq = 0;

  const rootNow = () => (typeof root === "function" ? root() : root);
  const stored = (id) => {
    const row = connectors.readChannel(rootNow(), id) || {};
    return { on: row.on === true, people: (row.people || []).map(cleanPerson) };
  };
  const keep = (id, patch) => connectors.writeChannel(rootNow(), id, { ...stored(id), ...patch });
  const personOf = (id, person) => stored(id).people.find((row) => row.id === person) || null;
  const service = (id) => connectors.serviceState(rootNow(), id);
  const missingOf = (id) => {
    const fields = connectors.loadFields(rootNow(), id) || {};
    return CHANNELS[id].needs.filter((name) => !text(fields[name]).trim());
  };

  function sixDigits() {
    for (;;) {
      const code = String(random(1_000_000)).padStart(6, "0");
      if (!waits.has(code)) return code;
    }
  }

  function sweep() {
    const at = now();
    if (pairing && pairing.expiresAt <= at) pairing = null;
    for (const [code, wait] of waits) if (wait.expiresAt <= at) waits.delete(code);
  }

  /* --------------------------------------------------------------- sending */

  /** Sends through the connector's own action, so one signed-in client does every call. */
  async function send(channel, person, message) {
    const { send: way, max } = CHANNELS[channel];
    const started = now();
    let result = { ok: false, error: "Stop everything is on." };
    for (const part of partsOf(message, max)) {
      if (halted()) break;
      result = await connectors.callConnector(
        rootNow(),
        channel,
        way.action,
        { [way.to]: person.chat, message: part },
        fetchImpl,
        { by: { kind: "channel", id: channel }, silent: true },
      );
      if (!result.ok) break;
    }
    if (!result.ok) note(channel, "send", started, false, result.error);
    return result;
  }

  const note = (channel, action, at, ok, detail) =>
    record({
      id: `connectors/${channel}`,
      action,
      trigger: "channel",
      ok,
      ms: Math.max(0, now() - at),
      ...(ok ? { summary: detail } : { error: detail }),
    });

  /* --------------------------------------------------------------- pairing */

  function tryPair(channel, row) {
    sweep();
    if (!pairing || pairing.channel !== channel) {
      ignored.set(channel, (ignored.get(channel) || 0) + 1);
      changed();
      return;
    }
    if (codeOf(row.text) !== pairing.code) {
      pairing.tries += 1;
      if (pairing.tries >= PAIR_TRIES) {
        pairing = null;
        note(
          channel,
          "pair",
          now(),
          false,
          "The pairing code was cancelled after five wrong tries.",
        );
      } else
        void send(
          channel,
          row,
          "That is not the pairing code. It stands in FRIDAY, under Channels.",
        );
      changed();
      return;
    }
    const { role, name } = pairing;
    pairing = null;
    const person = cleanPerson({
      id: row.sender,
      chat: row.chat,
      name: name || row.name || (role === "me" ? "Me" : "Guest"),
      role,
      pairedAt: now(),
      lastAt: now(),
      approvals: role === "me",
      reminders: role === "me",
    });
    const people = stored(channel).people.filter((old) => old.id !== person.id);
    keep(channel, { people: [...people, person] });
    note(channel, "pair", now(), true, `${person.name} is paired`);
    emit({ type: "paired", channel, name: person.name });
    changed();
    void send(channel, person, `You are connected to FRIDAY, ${person.name}.\n${helpFor(person)}`);
  }

  const helpFor = (person) =>
    [
      "Write a question and I answer it here.",
      ...(person.role === "me"
        ? [
            "yes 123456 or no 123456: answer something that waits for you.",
            "stop: Stop everything on the PC.",
          ]
        : []),
      ...(person.orders ? ["do …: something I should do on the PC. I ask before I start."] : []),
    ].join("\n");

  /* -------------------------------------------------------------- incoming */

  function limited(channel, person) {
    const key = `${channel}:${person.id}`;
    const row = rates.get(key) || { times: [], warned: 0, wrong: [] };
    rates.set(key, row);
    const at = now();
    row.times = row.times.filter((time) => at - time < 3_600_000);
    const minute = row.times.filter((time) => at - time < 60_000).length;
    if (minute >= PER_MINUTE || row.times.length >= PER_HOUR) {
      if (at - row.warned > 60_000) {
        row.warned = at;
        void send(
          channel,
          person,
          "That is a lot at once. Please wait a little and send it again.",
        );
      }
      return true;
    }
    row.times.push(at);
    return false;
  }

  /** Too many wrong codes void every code of this person. */
  function wrongCode(channel, person) {
    const row = rates.get(`${channel}:${person.id}`);
    const at = now();
    row.wrong = [...row.wrong.filter((time) => at - time < YES_MS), at];
    if (row.wrong.length < YES_TRIES) return "That code is not waiting for an answer any more.";
    row.wrong = [];
    for (const [code, wait] of waits)
      if (wait.channel === channel && wait.person === person.id) waits.delete(code);
    changed();
    return "Too many wrong codes. Answer in FRIDAY on the PC.";
  }

  function onText(channel, row) {
    if (halted() || !live.has(channel)) return;
    const person = personOf(channel, row.sender);
    if (!person) {
      tryPair(channel, row);
      return;
    }
    if (person.paused) return;
    if (limited(channel, person)) return;
    if (row.at && now() - row.at > LATE_MS) {
      void send(channel, person, "I was not running when you wrote. Please send it again.");
      return;
    }
    const people = stored(channel).people.map((old) =>
      old.id === person.id ? { ...old, chat: row.chat, lastAt: now() } : old,
    );
    keep(channel, { people });
    person.chat = row.chat;
    const line = text(row.text).trim().slice(0, MAX_TEXT);
    if (!line) return;

    const answered = YES.exec(line) || NO.exec(line);
    if (answered && person.role === "me") {
      settle(channel, person, answered[1], YES.test(line));
      return;
    }
    if (HELP.test(line)) {
      void send(channel, person, helpFor(person));
      return;
    }
    if (person.role === "me" && STOP.test(line)) {
      // Said first: once everything is stopped, this road is closed too.
      void send(channel, person, "Stopping everything. Resume FRIDAY on the PC.").then(() =>
        emit({ type: "stop", channel, name: person.name }),
      );
      return;
    }
    const order = ORDER.exec(line)?.[1]?.trim();
    if (order && person.role === "me") {
      if (!person.orders) {
        void send(
          channel,
          person,
          "Orders from this phone are off. You can allow them in FRIDAY, under Channels.",
        );
        return;
      }
      const code = hold({ kind: "order", channel, person: person.id, text: order });
      void send(
        channel,
        person,
        `I would do this on the PC: “${oneLine(order, 300)}”\nyes ${code} to start it, no ${code} to leave it.`,
      );
      return;
    }
    ask(channel, person, line, "message");
  }

  function ask(channel, person, line, type) {
    const mine = [...jobs.values()].filter((job) => job.person === person.id);
    if (jobs.size >= MAX_WAITING || mine.length >= 3) {
      void send(channel, person, "I am still on what you sent before. One moment.");
      return;
    }
    seq += 1;
    const key = `ch-${now().toString(36)}-${seq}`;
    const job = { channel, person: person.id, at: now(), taken: false, timer: null };
    job.timer = setTimer(() => {
      if (job.taken) return;
      jobs.delete(key);
      note(channel, type, job.at, false, "FRIDAY's window did not take the message.");
      void send(channel, person, "FRIDAY is not ready on the PC. Please try again in a minute.");
    }, TAKE_MS);
    job.timer?.unref?.();
    jobs.set(key, job);
    emit({
      type,
      key,
      channel,
      service: CHANNELS[channel].name,
      name: person.name,
      role: person.role,
      text: line,
    });
  }

  /* ----------------------------------------------------- waiting for a yes */

  function hold(wait) {
    sweep();
    const code = sixDigits();
    waits.set(code, { ...wait, at: now(), expiresAt: now() + YES_MS });
    changed();
    return code;
  }

  /** A yes or a no from the phone. A code works once, for the person it was sent to. */
  function settle(channel, person, code, yes) {
    sweep();
    const wait = waits.get(code);
    if (!wait || wait.channel !== channel || wait.person !== person.id) {
      void send(channel, person, wrongCode(channel, person));
      return;
    }
    decide(code, wait, yes, person);
  }

  function decide(code, wait, yes, person) {
    waits.delete(code);
    changed();
    if (wait.kind === "approval") {
      emit({ type: "decide", ref: wait.ref, allow: yes, channel: wait.channel, person: person.id });
      return;
    }
    if (!yes) {
      const kept = wait.kind === "order" ? "Left as it is." : "I keep the answer in FRIDAY.";
      void send(wait.channel, person, kept);
      return;
    }
    if (wait.kind === "order") ask(wait.channel, person, wait.text, "order");
    else void send(wait.channel, person, wait.text);
  }

  /* ------------------------------------------------- what the window answers */

  /** The window took a message. */
  function take(key) {
    const job = jobs.get(text(key));
    if (!job) return { ok: false, error: "That message is no longer waiting." };
    job.taken = true;
    clearTimer(job.timer);
    job.timer = setTimer(() => {
      if (!jobs.delete(text(key))) return;
      const person = personOf(job.channel, job.person);
      note(job.channel, "message", job.at, false, "The answer took too long.");
      if (person) void send(job.channel, person, "That took too long, so I stopped. Try it again.");
    }, ANSWER_MS);
    job.timer?.unref?.();
    return { ok: true };
  }

  /** The window's answer. Whether it may leave is decided here again, from its own text. */
  async function answer(key, reply = {}) {
    const job = jobs.get(text(key));
    if (!job) return { ok: false, error: "That message is no longer waiting." };
    jobs.delete(text(key));
    clearTimer(job.timer);
    const person = personOf(job.channel, job.person);
    if (!person || halted()) return { ok: false, error: "This person is no longer connected." };
    const said = text(reply.text).trim();
    if (!said) {
      note(job.channel, "message", job.at, false, text(reply.error) || "No answer.");
      return send(job.channel, person, "I could not answer that now. Please try again.");
    }
    if (reply.private === true || holdsPrivate(said)) {
      const code = hold({
        kind: "answer",
        channel: job.channel,
        person: person.id,
        text: said,
      });
      note(job.channel, "message", job.at, true, `private answer for ${person.name} waits`);
      emit({ type: "held", channel: job.channel, name: person.name });
      return send(
        job.channel,
        person,
        person.role === "me"
          ? `The answer holds private details, so it is still on the PC. yes ${code} to get it here, no ${code} to leave it there.`
          : "I have to ask before I can send that. You hear from me when I may.",
      );
    }
    const sent = await send(job.channel, person, said);
    if (sent.ok) note(job.channel, "message", job.at, true, `answered ${person.name}`);
    return sent;
  }

  /**
   * Something the owner should know on his phone: an approval that waits, or a reminder. Private words are not sent; the
   * line then only says that something waits. A risky approval is never decided from a phone.
   */
  async function notify({ kind, ref = "", title = "", phone = true } = {}) {
    if (kind !== "approval" && kind !== "reminder") return { ok: false, error: "Unknown notice." };
    if (halted()) return { ok: true, sent: 0 };
    const wants = kind === "approval" ? "approvals" : "reminders";
    const line = oneLine(title, 300);
    const secret = holdsPrivate(line);
    let sent = 0;
    for (const [channel, row] of live) {
      if (row.state !== "live") continue;
      for (const person of stored(channel).people) {
        if (!person[wants] || person.paused) continue;
        let message;
        if (kind === "reminder")
          message = secret ? "You have a reminder. It is in FRIDAY on the PC." : line;
        else if (!phone || secret)
          message = `${secret ? "Something" : `“${line}”`} waits for your yes in FRIDAY on the PC.`;
        else {
          const code = hold({ kind: "approval", channel, person: person.id, ref: text(ref) });
          message = `FRIDAY asks: ${line}\nyes ${code} to allow it, no ${code} to refuse it.`;
        }
        if ((await send(channel, person, message)).ok) sent += 1;
      }
    }
    return { ok: true, sent };
  }

  /** A message of the owner to one paired person, in full. The window asked him before when his dial says so. */
  async function say(id, person, message) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    if (live.get(id)?.state !== "live")
      return { ok: false, error: `The ${CHANNELS[id].name} channel is not connected.` };
    const found = personOf(id, text(person));
    if (!found) return { ok: false, error: "This person is not paired." };
    if (!text(message).trim()) return { ok: false, error: "There is nothing to send." };
    const started = now();
    const sent = await send(id, found, message);
    if (!sent.ok) return { ok: false, error: sent.error };
    note(id, "say", started, true, `sent to ${found.name}`);
    return { ok: true, name: found.name };
  }

  /** Answers a yes or no that came by phone ("Allowed."), once the window has done it. */
  async function tell({ channel, person, text: message }) {
    const found = CHANNELS[channel] ? personOf(channel, text(person)) : null;
    if (!found) return { ok: false, error: "This person is no longer connected." };
    return send(channel, found, oneLine(message, 300));
  }

  /* --------------------------------------------------------------- running */

  function end(id) {
    live.get(id)?.run.stop();
    live.delete(id);
    for (const [key, job] of jobs)
      if (job.channel === id) {
        clearTimer(job.timer);
        jobs.delete(key);
      }
    for (const [code, wait] of waits) if (wait.channel === id) waits.delete(code);
  }

  function begin(id) {
    if (live.has(id)) return;
    const row = { run: null, state: "connecting", detail: "", since: now() };
    live.set(id, row);
    row.run = transports[id]({
      fields: connectors.loadFields(rootNow(), id) || {},
      fetchImpl: fetchImpl || connectors.fetchCompat,
      openSocket,
      setTimer,
      clearTimer,
      onText: (message) => {
        if (live.get(id) === row) onText(id, message);
      },
      onState: (state, detail) => {
        if (live.get(id) !== row || (row.state === state && row.detail === detail)) return;
        if (state === "error") note(id, "connect", now(), false, detail);
        Object.assign(row, { state, detail, since: now() });
        changed();
      },
    });
  }

  /** Makes what runs match what is on: called at the start, after a change of a service, and on Resume. */
  function sync() {
    for (const id of Object.keys(CHANNELS)) {
      const may = !halted() && rootNow() && stored(id).on && service(id).connected;
      if (may && !missingOf(id).length) begin(id);
      else if (live.has(id)) end(id);
    }
    changed();
  }

  /** Stop everything: every connection ends, and what waited is dropped. */
  function stopAll() {
    const count = live.size;
    for (const id of [...live.keys()]) end(id);
    waits.clear();
    pairing = null;
    changed();
    return count;
  }

  /* ------------------------------------------------------------- the owner */

  const known = (id) =>
    Object.prototype.hasOwnProperty.call(CHANNELS, id) ? null : "Unknown channel.";

  function setOn(id, on) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    const { name } = CHANNELS[id];
    if (on) {
      if (halted()) return { ok: false, error: "Stop everything is on. Resume FRIDAY first." };
      if (!service(id).connected)
        return { ok: false, error: `Connect ${name} under Services first.` };
      if (missingOf(id).length)
        return { ok: false, error: `${name} needs its app-level token. Add it under Services.` };
    }
    if (!keep(id, { on: on === true }))
      return { ok: false, error: "The change could not be saved." };
    // A channel that stopped on an error starts afresh.
    if (live.get(id)?.state === "error") end(id);
    if (!on && pairing?.channel === id) pairing = null;
    sync();
    return { ok: true };
  }

  function pair(id, { role = "guest", name = "" } = {}) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    if (!live.has(id))
      return { ok: false, error: `Turn the ${CHANNELS[id].name} channel on first.` };
    pairing = {
      channel: id,
      code: Array.from({ length: 8 }, () => CODE_LETTERS[random(CODE_LETTERS.length)]).join(""),
      role: role === "me" ? "me" : "guest",
      name: oneLine(name, 60),
      tries: 0,
      expiresAt: now() + PAIR_MS,
    };
    changed();
    return { ok: true, pairing: shownPairing() };
  }

  const shownPairing = () => {
    sweep();
    if (!pairing) return null;
    const { channel, code, role, name, expiresAt } = pairing;
    return { channel, code: `${code.slice(0, 4)}-${code.slice(4)}`, role, name, expiresAt };
  };

  function cancelPair() {
    pairing = null;
    changed();
    return { ok: true };
  }

  function setPerson(id, person, patch = {}) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    const found = personOf(id, text(person));
    if (!found) return { ok: false, error: "This person is not paired." };
    const next = cleanPerson({
      ...found,
      ...Object.fromEntries(
        ["paused", "approvals", "reminders", "orders"]
          .filter((key) => typeof patch[key] === "boolean")
          .map((key) => [key, patch[key]]),
      ),
      ...(typeof patch.name === "string" && patch.name.trim() ? { name: patch.name } : {}),
    });
    const people = stored(id).people.map((row) => (row.id === next.id ? next : row));
    if (!keep(id, { people })) return { ok: false, error: "The change could not be saved." };
    dropWaits(id, next);
    changed();
    return { ok: true, person: next };
  }

  function removePerson(id, person) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    const found = personOf(id, text(person));
    if (!found) return { ok: false, error: "This person is not paired." };
    if (!keep(id, { people: stored(id).people.filter((row) => row.id !== found.id) }))
      return { ok: false, error: "The change could not be saved." };
    for (const [code, wait] of waits)
      if (wait.channel === id && wait.person === found.id) waits.delete(code);
    for (const [key, job] of jobs)
      if (job.channel === id && job.person === found.id) {
        clearTimer(job.timer);
        jobs.delete(key);
      }
    note(id, "unpair", now(), true, `${found.name} was removed`);
    changed();
    return { ok: true, name: found.name };
  }

  /** A right the owner takes back also takes back what still waits on it: its code works no more. */
  function dropWaits(channel, person) {
    const right = { approval: person.approvals, order: person.orders };
    for (const [code, wait] of waits)
      if (wait.channel === channel && wait.person === person.id)
        if (person.paused || right[wait.kind] === false) waits.delete(code);
  }

  /** The owner decides here, on the PC, about an answer or an order that waits. */
  function release(code, yes) {
    sweep();
    const wait = waits.get(text(code));
    const person = wait && wait.kind !== "approval" ? personOf(wait.channel, wait.person) : null;
    if (!person) return { ok: false, error: "That is no longer waiting." };
    decide(text(code), wait, yes === true, person);
    return { ok: true };
  }

  /** Sends one line to the paired phones of the owner, to show that it works. */
  async function test(id) {
    const wrong = known(id);
    if (wrong) return { ok: false, error: wrong };
    if (live.get(id)?.state !== "live")
      return { ok: false, error: `The ${CHANNELS[id].name} channel is not connected.` };
    const mine = stored(id).people.filter((row) => row.role === "me" && !row.paused);
    if (!mine.length) return { ok: false, error: "Pair your own phone first." };
    for (const person of mine) {
      const sent = await send(id, person, "This is FRIDAY. The channel works.");
      if (!sent.ok) return { ok: false, error: sent.error };
    }
    note(id, "test", now(), true, "test message sent");
    return { ok: true, sent: mine.length };
  }

  function status() {
    sweep();
    const stopped = halted();
    return {
      ok: true,
      halted: stopped,
      channels: Object.entries(CHANNELS).map(([id, spec]) => {
        const state = service(id);
        const running = live.get(id);
        const { on, people } = stored(id);
        const missing = missingOf(id);
        return {
          id,
          name: spec.name,
          how: spec.how,
          connected: state.connected,
          account: state.account,
          missing,
          on,
          state: running ? running.state : on ? "stopped" : "off",
          detail: running
            ? running.detail
            : !on
              ? ""
              : stopped
                ? "Stop everything is on."
                : !state.connected
                  ? `${spec.name} is not connected.`
                  : missing.length
                    ? "The app-level token is missing."
                    : "",
          since: running?.since || 0,
          people,
          ignored: ignored.get(id) || 0,
        };
      }),
      impossible: IMPOSSIBLE,
      pairing: shownPairing(),
      waiting: [...waits]
        .filter(([, wait]) => wait.kind !== "approval")
        .map(([code, wait]) => ({
          code,
          kind: wait.kind,
          channel: wait.channel,
          name: personOf(wait.channel, wait.person)?.name || "Someone",
          text: wait.text,
          expiresAt: wait.expiresAt,
        })),
    };
  }

  /** The settings a backup carries: who is paired and what each may do, never a key. */
  const saved = () =>
    Object.fromEntries(
      Object.keys(CHANNELS)
        .map((id) => [id, stored(id)])
        .filter(([, row]) => row.on || row.people.length),
    );

  /** Reads a backup back. People who are there already stay as they are, and every channel stays as it is now. */
  function restore(value) {
    let count = 0;
    for (const id of Object.keys(CHANNELS)) {
      const rows = Array.isArray(value?.[id]?.people) ? value[id].people.map(cleanPerson) : [];
      const here = stored(id).people;
      const fresh = rows.filter(
        (row) => row.id && row.chat && !here.some((old) => old.id === row.id),
      );
      // A person from a file starts paused and without an order right: the owner looks at the list first.
      if (fresh.length)
        if (
          keep(id, {
            people: [...here, ...fresh.map((row) => ({ ...row, paused: true, orders: false }))],
          })
        )
          count += fresh.length;
    }
    if (count) changed();
    return { ok: true, count };
  }

  /** Everything the window may ask, by name. */
  function handle(payload = {}) {
    const { action, channel, person } = payload;
    switch (action) {
      case "status":
        return status();
      case "on":
        return setOn(channel, true);
      case "off":
        return setOn(channel, false);
      case "pair":
        return pair(channel, payload);
      case "cancel-pair":
        return cancelPair();
      case "person":
        return setPerson(channel, person, payload.set || {});
      case "remove":
        return removePerson(channel, person);
      case "release":
        return release(payload.code, payload.allow === true);
      case "test":
        return test(channel);
      case "take":
        return take(payload.key);
      case "answer":
        return answer(payload.key, payload);
      case "notify":
        return notify(payload);
      case "tell":
        return tell(payload);
      case "say":
        return say(channel, person, payload.text);
      case "save":
        return { ok: true, channels: saved() };
      case "restore":
        return restore(payload.channels);
      default:
        return { ok: false, error: "Unknown request." };
    }
  }

  return { handle, sync, stopAll, status };
}

module.exports = { createChannels, CHANNELS, IMPOSSIBLE, partsOf, holdsPrivate };
