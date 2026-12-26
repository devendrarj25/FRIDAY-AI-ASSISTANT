// FRIDAY · Privacy Guard
//
// Watches three doors: what is copied, what a tool is about to send out, and which program holds the microphone in a
// call. It keeps the kind of thing it saw and when, never the thing itself.

const EMPTY = { seen: [], calls: [], lastSecretAt: 0, call: null, pausedUntil: 0 };
const DAY = 86_400_000;
const WINDOW_MS = 2 * 60_000;

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

/* what a text holds */

const VERHOEFF_D = [
  "0123456789",
  "1234067895",
  "2340178956",
  "3401289567",
  "4012395678",
  "5987604321",
  "6598710432",
  "7659821043",
  "8765932104",
  "9876543210",
];
const VERHOEFF_P = [
  "0123456789",
  "1576283094",
  "5803796142",
  "8916043527",
  "9453126870",
  "4286573901",
  "2793806415",
  "7046913258",
];
/** The check digit every Aadhaar number ends with, so any twelve digits are not called one. */
const isAadhaar = (digits) =>
  /^[2-9]\d{11}$/.test(digits) &&
  [...digits]
    .reverse()
    .reduce((sum, digit, i) => +VERHOEFF_D[sum][+VERHOEFF_P[i % 8][+digit]], 0) === 0;
const isCard = (digits) => {
  if (!/^[2-6]\d{12,18}$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((total, digit, i) => {
    const twice = i % 2 ? digit * 2 : +digit;
    return total + (twice > 9 ? twice - 9 : twice);
  }, 0);
  return sum % 10 === 0;
};

const NUMBER = /(?<![\d.])\d(?:[ -]?\d){11,18}(?![\d.])/g;
const UPI =
  /\b[\w.-]{2,60}@(?:ok(?:axis|hdfcbank|icici|sbi)|ybl|ibl|axl|paytm|pt(?:axis|yes|sbi|hdfc)|upi|apl|yapl|jupiteraxis|ikwik|airtel|fbl|sbi|icici|hdfcbank|axisbank)\b/gi;
/** Kinds with a shape of their own. `secret` ones open something, `personal` ones say who the owner is. */
const SHAPES = [
  {
    kind: "a password or key",
    level: "secret",
    find: /\[redacted\]|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\b(?:sk|pk|rk|xox[abpr]|gh[pousr]|glpat|github_pat|hf|npm|pypi)[-_][\w-]{12,}|\bA(?:KIA|SIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\b(?:password|passwd|pwd|api[_-]?key|secret|token)\s*[:=]\s*\S+/gi,
  },
  {
    kind: "a one-time code",
    level: "secret",
    find: /\b(?:otp|one[- ]time (?:password|code)|verification code|upi pin|ओटीपी)\b[^\d\n]{0,30}\d{4,8}\b|\b\d{4,8}\b(?=[^\n]{0,20}\b(?:is|hai)\b[^\n]{0,20}\b(?:otp|one[- ]time|verification)\b)/gi,
  },
  {
    kind: "a long number (card, Aadhaar or account)",
    level: "personal",
    find: /\[number ending \d{2}\]/g,
  },
  { kind: "a PAN", level: "personal", find: /\b[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]\b/g },
  { kind: "a UPI ID", level: "personal", find: UPI },
  { kind: "a bank branch code (IFSC)", level: "personal", find: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g },
];

/** `{ kinds: [{kind, level, count}], safe }`, where `safe` is the text with every find covered. */
function look(raw) {
  const kinds = new Map();
  const note = (kind, level) => {
    const row = kinds.get(kind) || { kind, level, count: 0 };
    row.count += 1;
    kinds.set(kind, row);
  };
  let safe = String(raw ?? "")
    .slice(0, 20_000)
    .replace(NUMBER, (found) => {
      const digits = found.replace(/\D/g, "");
      const kind = isAadhaar(digits) ? "an Aadhaar number" : isCard(digits) ? "a card number" : "";
      if (!kind) return found;
      note(kind, "personal");
      return `•••• ${digits.slice(-4)}`;
    });
  for (const { kind, level, find } of SHAPES)
    safe = safe.replace(find, () => {
      note(kind, level);
      return "••••";
    });
  return { kinds: [...kinds.values()], safe };
}
const names = (kinds) => kinds.map((row) => row.kind).join(", ");
const paused = (state, at) => at < state.pausedUntil;
const isOn = (ctx, key) => ctx.settings[key] !== false;

function keepSeen(state, at, where, kinds, stopped = false) {
  state.seen = [...state.seen, { at, where, kinds: kinds.map((row) => row.kind), stopped }]
    .filter((row) => at - row.at < 90 * DAY)
    .slice(-300);
}

const CLEAR = { label: "Clear the clipboard", command: "clear_clipboard" };

/* the doors */

/** Actions that carry words out of this PC. A shell counts only when its command talks to the internet. */
function leaves(call) {
  const id = String(call.id || "");
  const action = String(call.action || "");
  if (/\/shell$/.test(id))
    return /\b(?:curl|wget|scp|ftp|irm|iwr|invoke-(?:webrequest|restmethod))\b/i.test(
      JSON.stringify(call.args || {}),
    );
  if (/\/github$/.test(id)) return /^(?:issue_|pr_create)/.test(action);
  if (/\/contacts$/.test(id)) return /^draft_/.test(action);
  return (
    /\/(?:http-client|browser-pilot)$/.test(id) && !/^(?:save|bookmarks|history)$/.test(action)
  );
}

async function beforeTool(call, ctx) {
  if (!leaves(call)) return null;
  const found = look(JSON.stringify(call.args || {}));
  if (!found.kinds.length) return null;
  const at = call.at || Date.now();
  const mode = ctx.settings.outgoing || "Stop keys, warn on numbers";
  const secret = found.kinds.some((row) => row.level === "secret");
  const state = await load(ctx);
  const stop = !paused(state, at) && mode !== "Only warn" && (secret || mode === "Stop both");
  const what = names(found.kinds);
  await change(ctx, (kept) => keepSeen(kept, at, "going out", found.kinds, stop));
  if (paused(state, at)) return null;
  await ctx.friday.card({
    level: "warn",
    title: stop ? "Stopped something private from leaving" : "Something private is going out",
    text: `A tool wanted to send ${what}. ${stop ? "It was stopped before it ran." : "It was let through, because you chose only a warning for this."}`,
    actions: [
      { label: "Let it through for 10 minutes", command: "pause_guard", args: { minutes: 10 } },
    ],
  });
  if (!stop)
    await ctx.friday.notify({
      level: "warn",
      title: "Private data is going out",
      body: `A tool is sending ${what}.`,
      key: `out:${what}`,
    });
  return stop
    ? { block: true, reason: `it would send ${what} out of this PC` }
    : { warned: true, what };
}

async function clipboard(payload, ctx) {
  if (!isOn(ctx, "watchClipboard")) return { ok: true, watched: false };
  const at = payload.at || Date.now();
  const found = (payload.batch || [payload]).flatMap((row) => look(row.text).kinds);
  if (!found.length) return { ok: true, found: 0 };
  const kinds = [...new Map(found.map((row) => [row.kind, row])).values()];
  const secret = kinds.some((row) => row.level === "secret");
  const quiet = await change(ctx, (state) => {
    keepSeen(state, at, "copied", kinds);
    if (secret) state.lastSecretAt = at;
    return paused(state, at);
  });
  if (quiet === true) return { ok: true, found: kinds.length, paused: true };
  await ctx.friday.card({
    level: secret ? "warn" : "info",
    title: `You copied ${names(kinds)}`,
    text: "Any program can read the clipboard. Clear it when you have pasted it.",
    actions: [CLEAR],
  });
  if (secret)
    await ctx.friday.notify({
      level: "warn",
      title: "A secret is on the clipboard",
      body: `You copied ${names(kinds)}. Clear it after you paste it.`,
      key: "copied-secret",
    });
  return { ok: true, found: kinds.length };
}

/** A chat, a post or a paste site came to the front right after a secret was copied. */
async function windowInFront(payload, ctx) {
  const at = payload.at || Date.now();
  const state = await load(ctx);
  if (
    !state.lastSecretAt ||
    at - state.lastSecretAt > WINDOW_MS ||
    at < state.lastSecretAt ||
    paused(state, at)
  )
    return { ok: true, warned: false };
  await change(ctx, (kept) => {
    kept.lastSecretAt = 0;
  });
  await ctx.friday.card({
    level: "warn",
    title: "Careful: a secret is on the clipboard",
    text: "You copied a password or key, and a chat or web page where others read is in front now.",
    actions: [CLEAR],
  });
  const shown = await ctx.friday.notify({
    level: "warn",
    title: "Do not paste that here",
    body: "The clipboard still holds a password or key.",
    key: "paste-place",
  });
  return { ok: true, warned: true, shown: shown.shown === true };
}

async function report({ days = 7 }, ctx) {
  const state = await load(ctx);
  const since = Date.now() - days * DAY;
  const seen = state.seen.filter((row) => row.at >= since);
  const byKind = {};
  for (const row of seen) for (const kind of row.kinds) byKind[kind] = (byKind[kind] || 0) + 1;
  const calls = {};
  for (const row of state.calls.filter((one) => one.at >= since))
    calls[row.app] = (calls[row.app] || 0) + Math.round(row.ms / 60_000);
  const stopped = seen.filter((row) => row.stopped).length;
  const list = Object.entries(byKind).map(([kind, n]) => `${kind}: ${n}`);
  return {
    ok: true,
    days,
    copied: seen.filter((row) => row.where === "copied").length,
    goingOut: seen.filter((row) => row.where === "going out").length,
    stopped,
    byKind,
    microphoneMinutes: calls,
    answer: [
      seen.length
        ? `In ${days} days I saw private things ${seen.length} time(s) (${list.join(", ")}) and stopped ${stopped}.`
        : `In ${days} days I saw nothing private being copied or sent.`,
      Object.keys(calls).length
        ? `The microphone was used by ${Object.entries(calls)
            .map(([app, minutes]) => `${app} (${minutes} min)`)
            .join(", ")}.`
        : "No call was noticed.",
    ].join(" "),
  };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("check_text", ({ text }) => {
      const found = look(text);
      return {
        ok: true,
        private: found.kinds.length > 0,
        found: found.kinds,
        answer: found.kinds.length
          ? `This holds ${names(found.kinds)}. Do not share it as it is.`
          : "I found no password, key, card, Aadhaar, PAN or UPI ID in this. Read it once yourself too.",
      };
    });
    ctx.tools.register("mask_text", ({ text }) => {
      const found = look(text);
      return { ok: true, covered: found.kinds, answer: found.safe };
    });
    ctx.tools.register("privacy_report", (args) => report(args, ctx));
    ctx.ipc.register("clear_clipboard", async () => {
      const done = await ctx.friday.tool("tools/automation/clipboard-manager#write", { text: "" });
      if (!done.ok) return done;
      await ctx.friday.card(null);
      return { ok: true, answer: "The clipboard is empty." };
    });
    ctx.ipc.register("pause_guard", async ({ minutes = 10 }) => {
      const until = Date.now() + minutes * 60_000;
      await change(ctx, (state) => {
        state.pausedUntil = until;
      });
      return {
        ok: true,
        until,
        answer: `Privacy Guard is quiet for ${minutes} minutes and stops nothing until then.`,
      };
    });
    ownData(ctx);
  },
  "on-before-tool": beforeTool,
  "on-clipboard": clipboard,
  "on-window": windowInFront,
  "on-meeting-start": (payload, ctx) =>
    change(ctx, (state) => {
      state.call = { app: String(payload.app || "a program").slice(0, 60), at: payload.at };
    }),
  "on-meeting-end": (payload, ctx) =>
    change(ctx, (state) => {
      const app = String(payload.app || state.call?.app || "a program").slice(0, 60);
      state.calls = [...state.calls, { app, at: payload.at, ms: Number(payload.ms) || 0 }].slice(
        -200,
      );
      state.call = null;
    }),
  selfTest() {
    const card = ["4111", "1111", "1111", "1111"].join(" ");
    const found = look(`card ${card} and PAN ${"ABCPE" + "1234F"}`);
    const plain = look("order 1234 5678 9012 came at 10:30 on 25.12.2026");
    const ok = found.kinds.length === 2 && !found.safe.includes(card) && !plain.kinds.length;
    return ok ? { ok } : { ok: false, error: "The number checks no longer work." };
  },
};
