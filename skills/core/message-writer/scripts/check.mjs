// Checks a finished message before it goes out: length, one clear wish, a date, open blanks and sharp words.
import { dates, given, say, stop } from "./words.mjs";

const input = given();
const text = String(input.draft ?? "").trim();
if (!text) stop("I need the finished message as `draft`.");
const kind = String(input.kind || "email");
const ROOM = {
  email: [30, 180],
  "status update": [8, 120],
  chat: [3, 70],
  apology: [25, 120],
  thanks: [15, 90],
  introduction: [15, 70],
};
const [least, most] = ROOM[kind] || ROOM.email;
const body = text.replace(/^subject\s*:.*$/im, "").trim();
const words = body.split(/\s+/).filter(Boolean).length;
const subject = /^subject\s*:\s*(.*)$/im.exec(text)?.[1]?.trim() ?? null;
const found = [];
const add = (what, how) => found.push({ what, how });
if (words > most) add(`${words} words`, `cut to ${most}: keep the wish, one reason, one next step`);
if (words < least) add(`only ${words} words`, "say who, what and by when");
if (kind === "email" && !subject) add("no subject", "name the matter and the wish in six words");
if (subject && subject.split(/\s+/).length > 9) add("long subject", "at most nine words");
for (const blank of [...text.matchAll(/\[[^\]\n]{1,60}\]|\bxxx+\b|\bTBD\b/gi)].map((hit) => hit[0]))
  add(`open blank ${blank}`, "fill it, or ask for it");
const wishes = (body.match(/\?|\b(?:please|kindly|could you|can you|would you)\b|कृपया/gi) || [])
  .length;
if (["email", "chat"].includes(kind) && !wishes) add("no wish", "say what the reader should do");
if (wishes > 4) add(`${wishes} wishes`, "one message, one wish; number the rest");
if (/\b(?:asap|soon|at the earliest|jaldi)\b/i.test(body) && !dates(body).length)
  add("no real date", "write the day instead of 'soon'");
for (const hit of body.match(
  /\b(?:you always|you never|obviously|as i already said|per my last|fault|ridiculous|useless)\b/gi,
) || [])
  add(`sharp words: "${hit}"`, "say the fact and the wish instead");
if ((body.match(/!/g) || []).length > 1) add("many exclamation marks", "one at most");
if (/\b[A-Z]{4,}(?:\s+[A-Z]{3,})+\b/.test(body)) add("capital letters", "they read as shouting");
if (kind === "apology" && /\b(?:but|if anyone|if you felt)\b/i.test(body))
  add("an apology with 'but' or 'if'", "take it out: what happened, what it caused, what changes");
say({
  answer: found.length
    ? `${found.length} ${found.length === 1 ? "thing" : "things"} to put right: ${found.map((row) => row.what).join("; ")}.`
    : `Ready: ${words} words, nothing open.`,
  words,
  ...(subject ? { subject } : {}),
  toFix: found,
  ready: !found.length,
});
