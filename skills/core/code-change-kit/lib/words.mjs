// FRIDAY · reads numbers, dates and amounts out of a sentence in English, Hinglish or Hindi.
// The same file stands in each skill that calculates; core/__tests__/skills-builtin.test.ts keeps the copies equal.

/** The inputs of this run: the typed fields and the words of the request, as FRIDAY hands them over. */
export function given() {
  try {
    const value = JSON.parse(process.argv[2] || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return stop("Give the inputs as one JSON object.");
  }
}

/** The answer: one JSON object, its sentence first. */
export const say = (answer) => console.log(JSON.stringify(answer));

/** Ends the run with the one thing that is missing or wrong. */
export function stop(sentence) {
  console.log(sentence);
  process.exit(1);
}

const HINDI = [
  [/लाख/g, " lakh "],
  [/करोड़|करोड़/g, " crore "],
  [/हज़ार|हजार|हज़ार/g, " thousand "],
  [/प्रतिशत|फ़ीसदी|फीसदी|फ़ीसदी/g, "%"],
  [/साल|वर्ष/g, " years "],
  [/महीनों|महीने|महीना|माह/g, " months "],
  [/दिनों|दिन/g, " days "],
  [/घंटे|घंटा/g, " hours "],
];

/** Lower case, Latin digits, one spelling for the counting words. New lines stay. */
export function plain(text) {
  let out = String(text ?? "")
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .toLowerCase();
  for (const [from, to] of HINDI) out = out.replace(from, to);
  return out
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/\bpercent\b|\bper cent\b|\bpratishat\b|\bfeesadi\b/g, "%")
    .replace(/\b(?:saal|varsh|yrs?|year)\b/g, "years")
    .replace(/\b(?:mahine|mahina|maheene|mahino|mths?|month)\b/g, "months")
    .replace(/\b(?:din|day)\b/g, "days")
    .replace(/[^\S\n]+/g, " ");
}

const SCALE = {
  k: 1e3,
  thousand: 1e3,
  hazaar: 1e3,
  hazar: 1e3,
  hajar: 1e3,
  l: 1e5,
  lac: 1e5,
  lacs: 1e5,
  lakh: 1e5,
  lakhs: 1e5,
  lpa: 1e5,
  cr: 1e7,
  crore: 1e7,
  crores: 1e7,
};
const AMOUNT =
  /(?<![\w./-])(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(thousand|hazaar|hazar|hajar|lakhs?|lacs?|lpa|crores?|cr|k|l)?(?![\w-]|\.\d|\s*(?:%|years|months|days|hours|baje|bje|बजे|[ap]\.?m\b|x\s*\d|\/\d))/g;

/** Every amount of money in a sentence with its place: never a rate, a length of time or a date. */
export function amounts(text) {
  return [...plain(text).matchAll(AMOUNT)]
    .map((hit) => ({
      value: Math.round(Number(hit[1]) * (SCALE[hit[2]] || 1) * 100) / 100,
      at: hit.index + hit[0].search(/\S/),
      end: hit.index + hit[0].length,
      scaled: Boolean(hit[2]) || /₹|rs|inr/.test(hit[0]),
    }))
    .filter((one) => one.value <= 1e13);
}

/** The amount said for a label: "extra 2 lakh", "emi is 26000", or right before it: "2 lakh extra". */
export function amountFor(text, label, taken = new Set()) {
  const line = plain(text);
  const all = amounts(line).filter((one) => !taken.has(one.at));
  for (const hit of line.matchAll(new RegExp(label.source, "g"))) {
    const end = hit.index + hit[0].length;
    const before = all.filter((one) => one.end <= hit.index).at(-1);
    const after = all.find((one) => one.at >= end);
    const gapBefore = before ? line.slice(before.end, hit.index) : null;
    const gapAfter = after ? line.slice(end, after.at) : null;
    const close = (gap, room) => gap !== null && gap.length <= room && !/[\n;,]/.test(gap);
    const found =
      close(gapAfter, 14) && !(close(gapBefore, 4) && gapAfter.length > gapBefore.length)
        ? after
        : close(gapBefore, 12)
          ? before
          : close(gapAfter, 26)
            ? after
            : null;
    if (found) {
      taken.add(found.at);
      return found.value;
    }
  }
  return null;
}

/** The percentage said for a label, or the only one there is. */
export function rateFor(text, label = null) {
  const all = [...plain(text).matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((hit) => ({
    value: Number(hit[1]),
    at: hit.index,
    end: hit.index + hit[0].length,
  }));
  if (!label) return all.length === 1 ? all[0].value : null;
  const line = plain(text);
  let best = null;
  for (const hit of line.matchAll(new RegExp(label.source, "g")))
    for (const one of all) {
      const gap =
        one.at >= hit.index + hit[0].length
          ? line.slice(hit.index + hit[0].length, one.at)
          : line.slice(one.end, hit.index);
      if (gap.length <= 22 && !/[,;\n]/.test(gap) && (!best || gap.length < best.gap))
        best = { value: one.value, gap: gap.length };
    }
  return best ? best.value : null;
}

/** A length of time in months: "20 years", "2 saal 6 mahine", "18 months". */
export function monthsSaid(text) {
  const line = plain(text);
  const years = /(\d+(?:\.\d+)?)\s*years\b/.exec(line);
  const months = /(\d+(?:\.\d+)?)\s*months\b/.exec(line);
  if (!years && !months) return null;
  return Math.round((years ? Number(years[1]) * 12 : 0) + (months ? Number(months[1]) : 0));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
};

/** Every date in a text as YYYY-MM-DD, day first as in India: 2026-07-31, 31/07/2026, 31-07-26, 31 July 2026. */
export function dates(text) {
  const line = String(text ?? "")
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .toLowerCase();
  const found = [];
  const add = (at, value) => value && found.push({ at, value });
  for (const hit of line.matchAll(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g))
    add(hit.index, iso(Number(hit[1]), Number(hit[2]), Number(hit[3])));
  for (const hit of line.matchAll(/(?<![\d-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g))
    add(
      hit.index,
      iso(Number(hit[3]) + (hit[3].length === 2 ? 2000 : 0), Number(hit[2]), Number(hit[1])),
    );
  for (const hit of line.matchAll(
    /(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3})[a-z]*[\s,-]+(\d{4})/g,
  ))
    add(hit.index, iso(Number(hit[3]), MONTHS.indexOf(hit[2]) + 1, Number(hit[1])));
  return found.sort((a, b) => a.at - b.at).map((one) => one.value);
}

export const addDays = (day, count) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
export const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
/** The same day so many months on; the last day of a shorter month. */
export function addMonths(day, count) {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + count + 1, 0));
  last.setUTCDate(Math.min(date, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

export const inr = (value) =>
  `${Math.round(value) < 0 ? "-" : ""}₹${Math.abs(Math.round(value)).toLocaleString("en-IN")}`;
export const round = (value) => Math.round(value * 100) / 100;
export const number = (value) =>
  value === undefined || value === null || value === "" || !Number.isFinite(Number(value))
    ? null
    : Number(value);
/** "31 Jul 2026" */
export const longDate = (day) => {
  const [year, month, date] = day.split("-").map(Number);
  const name = MONTHS[month - 1];
  return `${date} ${name[0].toUpperCase()}${name.slice(1)} ${year}`;
};
