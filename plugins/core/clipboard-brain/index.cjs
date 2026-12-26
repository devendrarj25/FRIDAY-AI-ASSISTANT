"use strict";
/**
 * Clipboard Brain: copied text the owner can find again, sorted by what it is. The host takes keys, card and identity
 * numbers out before a word arrives here; what still looks like a password or a one-time code is not kept at all. Every
 * answer is private and stays on this PC.
 */
const kit = require("./kit.cjs");
const { DAY, MINUTE, ask, at, change, clip, clockOf, count, dayOf, each, fail, read } = kit;

const WRITE = "tools/automation/clipboard-manager#write";
const LONGEST = 2000;
const fresh = () => ({ clips: [], next: 1, pausedUntil: 0, skipped: 0 });

const KINDS = {
  link: "links",
  email: "email addresses",
  upi: "UPI ids",
  ifsc: "IFSC codes",
  gstin: "GST numbers",
  phone: "phone numbers",
  amount: "amounts",
  account: "account numbers",
  address: "addresses",
  code: "code",
  list: "lists",
  text: "texts",
};
const CODE =
  /(?:^|\n)\s*(?:import |from .+ import|const |let |var |function |def |class |#include|public |SELECT |INSERT |<\/?[a-z]+[^>]*>|\{|npm |git |pip )|=>|;\s*(?:\n|$)|\)\s*\{/;
function kindOf(text) {
  const one = text.trim();
  if (/^https?:\/\/\S+$/i.test(one)) return "link";
  if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(one)) return "email";
  if (/^[\w.-]{2,}@[a-z]{2,}$/i.test(one)) return "upi";
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(one)) return "ifsc";
  if (/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i.test(one)) return "gstin";
  if (/^(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}$/.test(one)) return "phone";
  if (/^(?:₹|rs\.?|inr|\$|usd|€)\s?[\d,]+(?:\.\d+)?(?:\s?(?:lakh|crore|k|cr))?$/i.test(one))
    return "amount";
  if (
    /^(?:a\/?c|account)?[^\d\n]{0,20}(?:\d[\s-]?){9,18}$/i.test(one) ||
    /^\[number ending \d+\]$/.test(one)
  )
    return "account";
  if (
    /\b[1-9]\d{2}\s?\d{3}\b/.test(one) &&
    /\b(?:road|street|nagar|colony|sector|flat|house|near|dist|marg|plot|floor|pin)\b/i.test(one)
  )
    return "address";
  if (CODE.test(one)) return "code";
  if ((one.match(/\n\s*(?:[-*•]|\d+[.)])\s/g) || []).length >= 2) return "list";
  return "text";
}

/** A password or a one-time code: one word of mixed signs, or a sentence that says so. */
function looksSecret(text) {
  const one = text.trim();
  if (/\[redacted\]/.test(one)) return true;
  if (
    /\b(?:otp|one[- ]time|verification code|passcode|password|pin|cvv)\b/i.test(one) &&
    /\d{3,8}|[:=]/.test(one)
  )
    return true;
  if (/^\d{4,8}$/.test(one)) return true;
  if (
    /\s/.test(one) ||
    one.length < 8 ||
    one.length > 128 ||
    /^[\w.-]+@|:\/\/|[\\/]|^#?[0-9a-f]+$/i.test(one)
  )
    return false;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((rule) => rule.test(one)).length;
  return kinds >= 3 && !/^[A-Z][a-z]+(?:[A-Z][a-z]+)*\d{0,4}$/.test(one) && kindOf(one) === "text";
}

const wordsOf = (text) =>
  String(text)
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 1);
const line = (row) => clip(row.text, 80);
const shown = (row) => ({
  id: row.id,
  kind: row.kind,
  text: row.text,
  at: `${dayOf(row.at)} ${clockOf(row.at)}`,
  ...(row.pinned ? { pinned: true } : {}),
  ...(row.times > 1 ? { times: row.times } : {}),
});

function tidy(state, settings, now) {
  const oldest = now - Math.max(1, Number(settings.days) || 30) * DAY;
  const kept = state.clips.filter((row) => row.pinned || row.at >= oldest);
  const max = Math.min(500, Math.max(20, Number(settings.keep) || 300));
  let room = Math.max(0, kept.length - max);
  state.clips = kept.filter((row) => !(room > 0 && !row.pinned && room--));
}

function find(state, { query = "", kind = "", limit = 10 }) {
  const words = wordsOf(query);
  return state.clips
    .filter((row) => !kind || row.kind === kind)
    .map((row) => {
      const low = row.text.toLowerCase();
      return { row, hits: words.filter((word) => low.includes(word)).length };
    })
    .filter(
      (one) =>
        !words.length ||
        one.hits === words.length ||
        (words.length > 2 && one.hits >= words.length - 1),
    )
    .sort((a, b) => b.hits - a.hits || b.row.at - a.row.at)
    .slice(0, limit)
    .map((one) => one.row);
}
const pick = (state, { id, query }) =>
  id
    ? state.clips.find((row) => row.id === id)
    : query
      ? find(state, { query, limit: 1 })[0]
      : [...state.clips].sort((a, b) => b.at - a.at)[0];

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const kinds = {};
  for (const row of state.clips) kinds[KINDS[row.kind]] = (kinds[KINDS[row.kind]] || 0) + 1;
  const paused = state.pausedUntil > now;
  // The card says how many, never what.
  await ctx.friday.card({
    level: "info",
    title: paused ? "Clipboard is paused" : "Clipboard",
    text: paused
      ? `Nothing is kept until ${clockOf(state.pausedUntil)}.`
      : `${count(state.clips.length, "copied text")} kept${state.skipped ? `, ${state.skipped} that looked secret were not` : ""}.`,
    metrics: Object.fromEntries(
      Object.entries(kinds)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5),
    ),
    actions: [
      { label: "Show the last", command: "list_clips" },
      paused
        ? { label: "Go on", command: "pause_clips", args: { minutes: 0 } }
        : { label: "Pause 1 hour", command: "pause_clips", args: { minutes: 60 } },
      { label: "Forget the last hour", command: "forget_clips", args: { minutes: 60 } },
    ],
  });
}

module.exports = {
  "on-clipboard": async (payload, ctx) => {
    const never = String(ctx.settings.never || "")
      .split(",")
      .map((word) => word.trim().toLowerCase())
      .filter(Boolean);
    change(ctx, fresh, (state) => {
      for (const one of each(payload)) {
        const when = at(one);
        const text = String(one.text || "")
          .trim()
          .slice(0, LONGEST);
        if (!text || when < state.pausedUntil) continue;
        if (looksSecret(text) || never.some((word) => text.toLowerCase().includes(word))) {
          state.skipped += 1;
          continue;
        }
        const known = state.clips.find((row) => row.text === text);
        if (known) {
          known.at = when;
          known.times += 1;
          continue;
        }
        state.clips.push({
          id: state.next,
          text,
          kind: kindOf(text),
          at: when,
          times: 1,
          ...(one.chars > LONGEST ? { cut: true } : {}),
        });
        state.next += 1;
      }
      tidy(state, ctx.settings, at(payload));
    });
    await showCard(ctx, at(payload));
    return { ok: true };
  },
  "on-schedule": async (payload, ctx) => {
    change(ctx, fresh, (state) => tidy(state, ctx.settings, at(payload)));
    await showCard(ctx, at(payload));
    return { ok: true };
  },

  register(ctx) {
    ctx.tools.register("find_clip", (args) => {
      const state = read(ctx, fresh);
      const rows = find(state, args);
      const what = args.kind ? KINDS[args.kind] : "copied text";
      return {
        ok: true,
        clips: rows.map(shown),
        answer: rows.length
          ? rows
              .slice(0, 5)
              .map((row) => `${row.id}. ${line(row)} (${dayOf(row.at)} ${clockOf(row.at)})`)
              .join("\n")
          : `No ${what} matches${args.query ? ` “${clip(args.query, 60)}”` : ""}.`,
      };
    });
    ctx.tools.register("last_clip", ({ kind }) => {
      const row = find(read(ctx, fresh), { kind, limit: 1 })[0];
      return row
        ? {
            ok: true,
            clip: shown(row),
            answer: `${line(row)}, copied on ${dayOf(row.at)} at ${clockOf(row.at)}.`,
          }
        : { ok: true, clip: null, answer: `No copied ${kind || "text"} is kept.` };
    });
    ctx.tools.register("list_clips", (args) => {
      const rows = find(read(ctx, fresh), { kind: args.kind, limit: args.limit ?? 10 });
      return {
        ok: true,
        clips: rows.map(shown),
        answer: rows.length
          ? rows.map((row) => `${row.id}. ${line(row)}`).join("\n")
          : "Nothing is kept yet.",
      };
    });
    ctx.tools.register("copy_clip", async (args) => {
      const row = pick(read(ctx, fresh), args);
      if (!row) return fail("No kept text fits that.", { notFound: true });
      const done = await ask(ctx, WRITE, { text: row.text }, 0);
      return done.ok
        ? {
            ok: true,
            id: row.id,
            answer: `Copied again: ${line(row)}${row.cut ? " (it was cut to 2,000 signs)" : ""}`,
          }
        : done;
    });
    ctx.tools.register("pin_clip", ({ on = true, ...args }) => {
      const row = change(ctx, fresh, (state) => {
        const one = pick(state, args);
        if (one) one.pinned = on;
        return one;
      });
      return row
        ? { ok: true, id: row.id, answer: `${on ? "Pinned" : "No longer pinned"}: ${line(row)}` }
        : fail("No kept text fits that.", { notFound: true });
    });
    ctx.tools.register("forget_clips", async ({ id, query, minutes }) => {
      if (!id && !query && !minutes)
        return fail("Say which one: its number, some words of it, or the last minutes.");
      const now = Date.now();
      const gone = change(ctx, fresh, (state) => {
        const match = new Set(query ? find(state, { query, limit: 500 }) : []);
        const drop = (row) =>
          id ? row.id === id : query ? match.has(row) : now - row.at <= minutes * MINUTE;
        const before = state.clips.length;
        state.clips = state.clips.filter((row) => !drop(row));
        return before - state.clips.length;
      });
      await showCard(ctx, now);
      return {
        ok: true,
        forgotten: gone,
        answer: gone
          ? `${count(gone, "copied text")} forgotten.`
          : "Nothing fits that, so nothing was forgotten.",
      };
    });
    ctx.tools.register("pause_clips", async ({ minutes = 60 }) => {
      const now = Date.now();
      const until = minutes ? now + minutes * MINUTE : 0;
      change(ctx, fresh, (state) => {
        state.pausedUntil = until;
      });
      await showCard(ctx, now);
      return {
        ok: true,
        until,
        answer: until
          ? `Nothing you copy is kept until ${clockOf(until)}.`
          : "Copied text is kept again.",
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const cases = {
      "https://a.in/x": "link",
      "asha@okaxis": "upi",
      HDFC0001234: "ifsc",
      "98765 43210": "phone",
      "₹1,250": "amount",
      "a/c 123456789": "account",
      "Buy milk": "text",
    };
    const wrong = Object.entries(cases).find(([text, kind]) => kindOf(text) !== kind);
    if (wrong) return fail(`“${wrong[0]}” was read as ${kindOf(wrong[0])}.`);
    return looksSecret(["Ab3$", "xY9!q"].join("")) &&
      looksSecret("482913") &&
      !looksSecret("Buy milk")
      ? { ok: true }
      : fail("Secrets are not recognised.");
  },
};
