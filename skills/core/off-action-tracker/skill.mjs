// FRIDAY · skill: off-action-tracker · reads tasks out of notes with who, by when and how far, and puts them in order.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const HINDI_DAYS = {
  ravivar: 0,
  somvar: 1,
  mangalvar: 2,
  budhvar: 3,
  guruvar: 4,
  shukravar: 5,
  shanivar: 6,
  रविवार: 0,
  सोमवार: 1,
  मंगलवार: 2,
  बुधवार: 3,
  गुरुवार: 4,
  शुक्रवार: 5,
  शनिवार: 6,
};
const DAY = 86400000;
const iso = (time) => new Date(time).toISOString().slice(0, 10);
const dayOf = (text) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? ""));
  const now = new Date();
  return match
    ? Date.UTC(+match[1], +match[2] - 1, +match[3])
    : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
};

/** The due date a line names, as { words, date }, counted from `today`. */
function dueIn(line, today) {
  const year = new Date(today).getUTCFullYear();
  const make = (words, y, m, d) => {
    const time = Date.UTC(y, m, d);
    return new Date(time).getUTCDate() === d ? { words, date: iso(time) } : null;
  };
  let match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(line);
  if (match) return make(match[0], +match[1], +match[2] - 1, +match[3]);
  match = /\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?\b/.exec(line);
  if (match && +match[2] <= 12)
    return make(
      match[0],
      match[3] ? (+match[3] < 100 ? 2000 + +match[3] : +match[3]) : year,
      +match[2] - 1,
      +match[1],
    );
  match =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(\d{4}))?/i.exec(
      line,
    );
  if (match) {
    const month = MONTHS.indexOf(match[2].toLowerCase());
    const own = Date.UTC(year, month, +match[1]);
    return make(
      match[0],
      match[3] ? +match[3] : own < today - 60 * DAY ? year + 1 : year,
      month,
      +match[1],
    );
  }
  match = /(?<!\p{L})(?:today|eod|aaj|आज)(?!\p{L})/iu.exec(line);
  if (match) return { words: match[0], date: iso(today) };
  match = /(?<!\p{L})(?:tomorrow|कल)(?!\p{L})|\bkal(?= tak|.*(?:eg[ai]|enge)\b)/iu.exec(line);
  if (match) return { words: match[0], date: iso(today + DAY) };
  const weekday = new Date(today).getUTCDay();
  match =
    /\b(?:by |before |on |next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(
      line,
    );
  const hindi = Object.keys(HINDI_DAYS).find((name) => line.toLowerCase().includes(name));
  const day = match ? DAYS.indexOf(match[1].toLowerCase()) : hindi ? HINDI_DAYS[hindi] : -1;
  if (day >= 0)
    return { words: match?.[0] ?? hindi, date: iso(today + ((day - weekday + 7) % 7 || 7) * DAY) };
  match = /\b(?:eow|this week|end of week|is hafte)\b/i.exec(line);
  return match ? { words: match[0], date: iso(today + ((5 - weekday + 7) % 7) * DAY) } : null;
}
const NOBODY =
  /^(?:The|This|That|We|I|It|He|She|They|Please|Send|Call|Make|Fix|Write|Pay|Buy|Check|Review|Update|Done|Todo|Pending|Open|Task|Action|Need|All|New|Get|Book|Ask|Plan|Finish|Prepare|Share|Meet|Order|Clean|Create|Add|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
function ownerIn(line) {
  const match =
    /@([\p{L}\p{M}][\p{L}\p{M}\w.-]*)/u.exec(line) ??
    /\b(?:owner|assigned to|by whom)\s*[:=]?\s*([A-Z][\p{L}]+)/u.exec(line) ??
    /^([A-Z][\p{L}]+(?: [A-Z][\p{L}]+)?)(?: (?:ji|sir|madam))?\s*(?::|will\b|to\b|should\b|must\b|ko\b|karega\b|karegi\b)/u.exec(
      line,
    ) ??
    /^([A-Z][\p{L}]+)\s+(?:.*(?:eg[ai]|enge)\b|ne\b)/u.exec(line) ??
    /^(?!(?:हम|यह|वह|सब|कल|आज|मैं)\s)([\p{Script=Devanagari}\p{M}]{2,20})\s+.*(?:ेगा|ेगी|ेंगे)/u.exec(
      line,
    ) ??
    /\(([A-Z][\p{L}]+)\)/u.exec(line) ??
    /[-–—|]\s*([A-Z][\p{L}]+)\s*(?:$|[,|(])/u.exec(line);
  return match && !NOBODY.test(match[1]) ? match[1] : null;
}
const DONE =
  /\b(?:done|completed?|finished|closed|ho gaya|ho chuka|kar diya|kar di|bhej diya|bhej di|de diya|de di|ho gayi)\b|✓|✔|\[x\]|हो गया|हो गई|भेज दिया|कर दिया|दे दिया/i;
const STUCK = /\b(?:blocked|waiting|stuck|on hold|atka|ruka)\b|अटका|रुका/i;

export async function run(input = {}) {
  const said = String(input.prompt ?? "");
  const text =
    String(input.text ?? /^[^\n]*?[:\n]\s*([\s\S]+)$/.exec(said)?.[1] ?? "") ||
    // One task said by itself, with somebody who will do it.
    (/\bwill\b|(?:eg[ai]|enge)\b|(?:ेगा|ेगी|ेंगे)/u.test(said) ? said : "");
  const lines = text
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter((line) => /[\p{L}]{2}/u.test(line));
  if (!lines.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: "I need the tasks: one a line, with a name and a day if there is one.",
    };
  const today = dayOf(input.today);
  const rows = lines.map((raw) => {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "");
    const due = dueIn(line, today);
    const status = DONE.test(line)
      ? "done"
      : STUCK.test(line)
        ? "blocked"
        : due && due.date < iso(today)
          ? "late"
          : "open";
    const task = line
      .replace(/^\[[ x]?\]\s*/i, "")
      .replace(due?.words ?? "\u0000", "")
      .replace(/@[\p{L}\p{M}\w.-]+/gu, "")
      .replace(/\s*\b(?:by|before|on|until|tak|due)\s*[:]?\s*(?=[,.;|)-]|$)/gi, "")
      .replace(/[\s,;|–-]+$/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    return { task, owner: ownerIn(line), due: due?.date ?? null, status };
  });
  const RANK = { late: 0, blocked: 1, open: 2, done: 3 };
  rows.sort(
    (a, b) =>
      RANK[a.status] - RANK[b.status] ||
      String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")),
  );
  const count = (test) => rows.filter(test).length;
  const active = rows.filter((row) => row.status !== "done");
  const noOwner = active.filter((row) => !row.owner).map((row) => row.task);
  const noDate = active.filter((row) => !row.due).map((row) => row.task);
  const cell = (value) => String(value ?? "–").replace(/\|/g, "\\|");
  const markdown = [
    "| Task | Owner | Due | Status |",
    "| --- | --- | --- | --- |",
    ...rows.map(
      (row) => `| ${cell(row.task)} | ${cell(row.owner)} | ${cell(row.due)} | ${row.status} |`,
    ),
  ].join("\n");
  const say = (n, word) => (n ? `, ${n} ${word}` : "");
  return {
    ok: true,
    answer: `${rows.length} task${rows.length > 1 ? "s" : ""}${say(
      count((row) => row.status === "late"),
      "late",
    )}${say(
      count((row) => row.status === "blocked"),
      "blocked",
    )}${say(
      count((row) => row.status === "done"),
      "done",
    )}.${noOwner.length ? ` Nobody is named for: ${noOwner.join("; ")}.` : ""}${noDate.length ? ` No day for: ${noDate.join("; ")}.` : ""}`,
    markdown,
    rows,
    today: iso(today),
  };
}

export default run;
