/**
 * FRIDAY · what a plugin can hear: the one table of events.
 *
 * Each event has a documented payload. Only the documented fields leave the main process, each cut to a size and with
 * secrets taken out, so a plugin (or the file it writes) never holds a key that was in an error or on the clipboard.
 * An event that shows the owner's own things needs the permission it names, and an event of a sense is silent while the
 * owner's switch of that sense is off (electron/sense-feed.cjs then neither listens nor polls).
 *
 * `policy`: `coalesceMs` calls inside this window reach a plugin as one batch, `minGapMs` closer calls are not news
 * (idle), `droppable` false means it is sent at once and never joined (app start and quit).
 */
"use strict";

const { canonicalList } = require("./plugin-permissions.cjs");

const NOW = "when it happened (ms)";
const QUEUED = Object.freeze({ droppable: true, coalesceMs: 250, minGapMs: 0 });
const DIRECT = Object.freeze({ droppable: false });

const event = (summary, fields, policy = QUEUED, extra = {}) =>
  Object.freeze({ summary, fields, policy, permission: null, sense: null, aliases: [], ...extra });

const EVENTS = Object.freeze({
  "on-app-start": event("FRIDAY started", { at: NOW }, DIRECT),
  "on-app-quit": event("FRIDAY is closing", { at: NOW }, DIRECT),
  "on-turn-start": event("You asked something", {
    runId: "the turn",
    intent: "what kind of request",
  }),
  "on-turn-complete": event("A reply finished", {
    runId: "the turn",
    ms: "how long it took",
    ok: "whether it worked",
  }),
  "on-error": event(
    "Something failed",
    {
      runId: "the turn",
      error: "the message, without secrets",
      secret: "whether one was taken out of it",
      ms: "how long it ran",
    },
    { ...QUEUED, coalesceMs: 1000 },
  ),
  "on-idle": event(
    "FRIDAY is idle",
    { at: NOW, discovered: "found", researched: "read", note: "what she did" },
    { droppable: true, coalesceMs: 0, minGapMs: 30_000 },
  ),
  "on-skill-run": event("A skill ran", {
    runId: "the turn",
    skillId: "its name",
    name: "its name",
    label: "its title",
    id: "its full id",
    ok: "whether it worked",
    ms: "how long it took",
    trigger: "who asked",
    failure: "the kind of failure",
    error: "why not",
    at: NOW,
  }),
  "on-tool-run": event("A tool ran", {
    id: "its id",
    action: "which action",
    ok: "whether it worked",
    ms: "how long it took",
    risk: "safe, write or exec",
    trigger: "who asked",
    failure: "the kind of failure",
    at: NOW,
  }),
  "on-workflow-run": event("A workflow ran", {
    id: "its id",
    ok: "whether it worked",
    ms: "how long it took",
    trigger: "who asked",
    failure: "the kind of failure",
    at: NOW,
  }),
  "on-agent-run": event("An agent ran", {
    id: "its id",
    ok: "whether it worked",
    ms: "how long it took",
    trigger: "who asked",
    failure: "the kind of failure",
    at: NOW,
  }),
  "on-module-run": event("A module ran", {
    id: "its id",
    action: "which action",
    ok: "whether it worked",
    ms: "how long it took",
    trigger: "who asked",
    failure: "the kind of failure",
    at: NOW,
  }),
  "on-before-tool": event(
    "A tool that changes something is about to run",
    {
      id: "its id",
      action: "which action",
      risk: "write or exec",
      args: "its arguments, without secrets",
      at: NOW,
    },
    DIRECT,
    { permission: "tools.guard" },
  ),
  "on-file-change": event(
    "Files in the FRIDAY folder changed",
    {
      component: "the first folder",
      file: "the file",
      relative: "its path in the FRIDAY folder",
      path: "its path in the FRIDAY folder",
      changes: "the paths of a burst",
      count: "how many",
      at: NOW,
    },
    { ...QUEUED, coalesceMs: 1000 },
  ),
  "on-download": event(
    "A new file arrived in Downloads",
    { name: "its name", ext: "its ending", bytes: "its size", path: "where it is", at: NOW },
    { ...QUEUED, coalesceMs: 1000 },
    { permission: "senses.downloads", sense: "senseDownloads" },
  ),
  "on-clipboard": event(
    "You copied text",
    {
      text: "the text, without secrets",
      chars: "its length",
      link: "whether it is a link",
      at: NOW,
    },
    QUEUED,
    { permission: "senses.clipboard", sense: "senseClipboard", aliases: ["on-clip"] },
  ),
  "on-window": event(
    "Another window came to the front",
    { title: "its title", app: "the program, as its title says", at: NOW },
    QUEUED,
    { permission: "senses.window", sense: "senseForeground", aliases: ["on-app-focus"] },
  ),
  "on-away": event("You left the PC", { at: NOW }, QUEUED, { sense: "senseIdle" }),
  "on-return": event("You came back", { at: NOW, awayMs: "how long you were away" }, QUEUED, {
    sense: "senseIdle",
  }),
  "on-lock": event("The PC was locked", { at: NOW }, QUEUED, { sense: "senseLock" }),
  "on-unlock": event("The PC was unlocked", { at: NOW }, QUEUED, { sense: "senseLock" }),
  "on-power": event("Power changed", { state: "battery, ac, suspend or resume", at: NOW }, QUEUED, {
    sense: "sensePower",
    aliases: ["on-battery"],
  }),
  "on-network": event(
    "The internet came or went",
    { online: "whether there is one", at: NOW },
    QUEUED,
    {
      sense: "senseNetwork",
    },
  ),
  "on-calendar": event("Your next events changed", { titles: "their titles", at: NOW }, QUEUED, {
    permission: "senses.calendar",
    sense: "senseCalendar",
  }),
  "on-meeting-start": event(
    "A call or meeting started",
    { app: "which program", at: NOW },
    QUEUED,
    {
      sense: "senseMeeting",
    },
  ),
  "on-meeting-end": event(
    "The call or meeting ended",
    { app: "which program", ms: "how long it lasted", at: NOW },
    QUEUED,
    { sense: "senseMeeting" },
  ),
  "on-voice-start": event("Auto mode started to listen", { at: NOW }),
  "on-voice-end": event("Auto mode stopped listening", { at: NOW, ms: "how long it listened" }),
  "on-project-switch": event("You opened another project", {
    id: "its id",
    name: "its name",
    at: NOW,
  }),
  "on-approval": event("FRIDAY asked for permission", {
    id: "for what",
    risk: "write or exec",
    stage: "asked or answered",
    granted: "your answer",
    at: NOW,
  }),
  // Its words stay out: they may be about the owner's own things, and what counts here is which part of her speaks.
  "on-notice": event("FRIDAY showed a notice, or you opened or closed one", {
    source: "which part of her",
    level: "info, success, warn, error or action",
    outcome: "shown, opened or dismissed",
    at: NOW,
  }),
  "on-schedule": event("A time the plugin set came", {
    id: "its schedule",
    at: NOW,
    dueAt: "when it was due",
    late: "whether FRIDAY was off or busy then",
    data: "what the plugin left with it",
  }),
});

const HOOKS = Object.freeze(Object.keys(EVENTS));
const HOOK_SET = new Set(HOOKS);
const ALIASES = new Map();
for (const [name, entry] of Object.entries(EVENTS))
  for (const alias of entry.aliases) ALIASES.set(alias, name);

/** The table's name of an event in any spelling (kebab, camel, snake, an old name), or null. */
function canonicalHook(name) {
  const raw = String(name || "")
    .trim()
    .replace(/[_\s]+/g, "-");
  if (!raw) return null;
  for (const text of [
    raw.toLowerCase(),
    raw.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(),
  ]) {
    if (HOOK_SET.has(text)) return text;
    if (ALIASES.has(text)) return ALIASES.get(text);
  }
  return null;
}

/* --------------------------------------------------------------- redaction */

const SECRET_PAIR =
  /((?:password|passwd|passcode|pwd|secret|token|api[_-]?key|access[_-]?key|authorization|otp|cvv|pin)["']?\s*(?:[:=]|\bis\b)\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]+/gi;
const SECRET_SHAPES = [
  /\bbearer\s+[a-z0-9._~+/-]{12,}=*/gi,
  /\b(?:sk|pk|rk|xox[abpr]|gh[pousr]|glpat|github_pat|hf|npm|pypi)[-_][A-Za-z0-9_-]{12,}/g,
  /\bA(?:KIA|SIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // The user name and password inside an address.
  /(?<=[a-z][a-z0-9+.-]{1,12}:\/\/)[^\s/@:]+:[^\s/@]+(?=@)/gi,
];

/** Text without the secrets it holds. A digit run that is a card or an identity number loses its middle. */
function redact(value) {
  let text = String(value ?? "").replace(SECRET_PAIR, "$1[redacted]");
  for (const shape of SECRET_SHAPES) text = text.replace(shape, "[redacted]");
  return text.replace(/(?<![\d.])\d(?:[ -]?\d){11,18}(?![\d.])/g, (digits) => {
    const plain = digits.replace(/\D/g, "");
    // A moment in milliseconds is not a card.
    return plain.length === 13 && /^1[5-9]/.test(plain)
      ? digits
      : `[number ending ${plain.slice(-2)}]`;
  });
}

const SECRET_NAME =
  /pass(?:word|wd|code)?$|secret|token|api_?-?key|authorization|cookie|credential|otp$|cvv$|^pin$/i;
const MAX_TEXT = 2000;
const MAX_LIST = 60;

/** Plain data of a payload: redacted text, bounded lists and depth, nothing a message cannot carry. */
function clean(value, depth = 0) {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return redact(value.slice(0, MAX_TEXT * 2)).slice(0, MAX_TEXT);
  if (depth >= 4 || typeof value !== "object") return null;
  if (Array.isArray(value)) return value.slice(0, MAX_LIST).map((entry) => clean(entry, depth + 1));
  const out = {};
  for (const [key, entry] of Object.entries(value).slice(0, MAX_LIST)) {
    if (key === "__proto__") continue;
    out[key] = SECRET_NAME.test(key) && entry ? "[redacted]" : clean(entry, depth + 1);
  }
  return out;
}

/** What a plugin gets of one event: its documented fields, clean. A field nobody documented stays in main. */
function cleanPayload(hook, payload) {
  const fields = EVENTS[hook]?.fields;
  if (!fields || !payload || typeof payload !== "object") return {};
  const out = {};
  for (const key of Object.keys(fields))
    if (payload[key] !== undefined) out[key] = clean(payload[key]);
  if (
    hook === "on-error" &&
    typeof payload.error === "string" &&
    redact(payload.error) !== payload.error
  )
    out.secret = true;
  return out;
}

/* ------------------------------------------------------------------ senses */

const LINK = /^https?:\/\/\S+$/i;

/** One raw sense of the feed as the events it is, `[{hook, payload}]`. */
function fromSense(raw) {
  const text = String(raw?.text || "");
  const at = Number(raw?.at) || 0;
  switch (raw?.sense) {
    case "lock":
      return [{ hook: text === "locked" ? "on-lock" : "on-unlock", payload: { at } }];
    case "power":
      return [{ hook: "on-power", payload: { state: text, at } }];
    case "network":
      return [{ hook: "on-network", payload: { online: text === "online", at } }];
    case "calendar":
      return [{ hook: "on-calendar", payload: { titles: text.split("; ").filter(Boolean), at } }];
    case "clipboard":
      return [
        { hook: "on-clipboard", payload: { text, chars: text.length, link: LINK.test(text), at } },
      ];
    case "foreground": {
      const app = text.split(/\s[-–—|]\s/).pop() || text;
      return [{ hook: "on-window", payload: { title: text, app: app.trim(), at } }];
    }
    default:
      return [];
  }
}

const RUN_HOOK = {
  tools: "on-tool-run",
  skills: "on-skill-run",
  workflows: "on-workflow-run",
  agents: "on-agent-run",
  modules: "on-module-run",
};

/** The events that come from the run log alone, after the run and with how it ended. The page need not report them too. */
const FROM_RUN_LOG = new Set(Object.values(RUN_HOOK));

/** One row of the run log as an event, or null (a plugin's own run is no news to plugins). */
function fromRun(entry) {
  const id = String(entry?.id || "");
  const hook = RUN_HOOK[entry?.tree || id.split("/")[0]];
  if (!hook) return null;
  const name = id.split("/").pop();
  return {
    hook,
    payload: {
      ...(hook === "on-skill-run" ? { skillId: name, name } : {}),
      id,
      action: entry.action ?? null,
      ok: Boolean(entry.ok),
      ms: Number(entry.ms) || 0,
      risk: entry.risk ?? null,
      trigger: entry.trigger || entry.via || null,
      failure: entry.failure || (entry.decision === "deny" ? "denied" : null),
      at: Number(entry.at) || Date.parse(String(entry.at || "")) || 0,
    },
  };
}

/** May a plugin with these permissions hear this event? "" or the reason. */
function deniedEvent(hook, permissions) {
  const need = EVENTS[hook]?.permission;
  return need && !canonicalList(permissions).includes(need)
    ? `“${hook}” needs the permission “${need}” in plugin.json.`
    : "";
}

/** The table for the page and the plugin writer. */
const describeEvents = () =>
  HOOKS.map((hook) => {
    const { summary, fields, permission, sense } = EVENTS[hook];
    return { hook, summary, fields: { ...fields }, permission, sense };
  });

/** A believable payload of an event, for a check that has none of its own. */
function samplePayload(hook) {
  const at = 1_700_000_000_000;
  const samples = {
    "on-turn-start": { runId: "sample", intent: "chat" },
    "on-turn-complete": { runId: "sample", ms: 1200, ok: true },
    "on-error": { runId: "sample", error: "Sample error", ms: 10 },
    "on-idle": { at, discovered: 0, researched: 0, note: "sample" },
    "on-skill-run": {
      runId: "sample",
      skillId: "sample-skill",
      name: "Sample skill",
      ok: true,
      ms: 40,
    },
    "on-before-tool": { id: "tools/files/files", action: "move", risk: "write", args: {}, at },
    "on-file-change": {
      component: "skills",
      file: "sample.json",
      relative: "skills/sample.json",
      path: "skills/sample.json",
      changes: ["skills/sample.json"],
      count: 1,
      at,
    },
    "on-download": {
      name: "invoice.pdf",
      ext: "pdf",
      bytes: 20480,
      path: "Downloads/invoice.pdf",
      at,
    },
    "on-clipboard": { text: "https://example.com/page", chars: 24, link: true, at },
    "on-window": { title: "Notes - Editor", app: "Editor", at },
    "on-return": { at, awayMs: 600_000 },
    "on-power": { state: "battery", at },
    "on-network": { online: false, at },
    "on-calendar": { titles: ["Team call"], at },
    "on-meeting-start": { app: "Zoom", at },
    "on-meeting-end": { app: "Zoom", ms: 1_800_000, at },
    "on-voice-end": { at, ms: 60_000 },
    "on-project-switch": { id: "sample", name: "Sample project", at },
    "on-approval": { id: "sample", risk: "write", stage: "answered", granted: false, at },
    "on-notice": { source: "tasks", level: "info", outcome: "shown", at },
    "on-schedule": { id: "sample", at, dueAt: at, late: false, data: null },
  };
  if (samples[hook]) return samples[hook];
  const run = { id: "sample", action: "run", ok: true, ms: 40, risk: "safe", trigger: "chat", at };
  return hook in EVENTS && /-run$/.test(hook) ? run : { at };
}

module.exports = {
  EVENTS,
  HOOKS,
  canonicalHook,
  redact,
  clean,
  cleanPayload,
  fromSense,
  fromRun,
  FROM_RUN_LOG,
  deniedEvent,
  describeEvents,
  samplePayload,
};
