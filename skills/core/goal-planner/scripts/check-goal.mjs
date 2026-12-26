// Where a measurable result stands: how much is done, how much a week is still needed, and whether the pace reaches it.
// {"today":"2027-02-01","results":[{"name":"Paying customers","start":10,"now":16,"target":40,from:"2027-01-01","by":"2027-03-31"}]}
import { dates, given as read, plain, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.results) {
  // "10 se 40 customers by 31-03-2027, now 16"
  const line = plain(given.prompt);
  const by = dates(given.prompt).at(-1);
  const span = /(\d+(?:\.\d+)?)\s*(?:to|se|से|->|→)\s*(\d+(?:\.\d+)?)/.exec(line);
  if (!span || !by)
    stop(
      "To measure a goal I need its numbers: where it starts, where it should be, and by which date.",
    );
  const value = /(?:now|abhi|currently|अभी)\s*(?:at\s*)?(\d+(?:\.\d+)?)/.exec(line)?.[1];
  given.results = [
    { name: "Your goal", start: +span[1], target: +span[2], by, ...(value ? { now: +value } : {}) },
  ];
}
const day = (text, what) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ""));
  const time = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
  if (!match || new Date(time).toISOString().slice(0, 10) !== text)
    stop(`${what} must be a date like 2027-03-31.`);
  return time / 86_400_000;
};
if (!given.results?.length)
  stop("I need the results you measure: a name, a start, a target and a date.");
const now = new Date();
const today = given.today
  ? day(given.today, "today")
  : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
const round = (value) => Math.round(value * 100) / 100;
const rows = given.results.map((one, at) => {
  const name = String(one.name || `Result ${at + 1}`);
  if (![one.start, one.target].every(Number.isFinite))
    stop(`${name}: where does it start and where should it be, in numbers?`);
  if (one.start === one.target) stop(`${name}: start and target are the same.`);
  const value = Number.isFinite(one.now) ? one.now : one.start;
  const by = day(one.by, `${name}: the date`);
  const from = one.from ? day(one.from, `${name}: the first day`) : today;
  if (by <= from) stop(`${name}: the end is not after the start.`);
  const done = (value - one.start) / (one.target - one.start);
  const time = Math.min(1, Math.max(0, (today - from) / (by - from)));
  const left = by - today;
  const missing = one.target - value;
  const passed = today - from;
  const pace = passed > 0 ? ((value - one.start) / passed) * 7 : 0;
  const perWeek = left > 0 ? (missing / left) * 7 : null;
  const reached = done >= 1;
  const state = reached
    ? "reached"
    : left <= 0
      ? "missed"
      : passed <= 0
        ? done > 0
          ? "under way"
          : "not started"
        : done >= time - 0.1
          ? "on the way"
          : done >= time * 0.6
            ? "behind"
            : "far behind";
  return {
    name,
    now: value,
    target: one.target,
    donePercent: Math.round(done * 100),
    timePercent: Math.round(time * 100),
    daysLeft: Math.max(0, left),
    neededPerWeek: reached || perWeek === null ? null : round(perWeek),
    paceAWeek: round(pace),
    endsAt: passed > 0 && left > 0 && !reached ? round(value + (pace / 7) * left) : null,
    state,
  };
});
say({
  results: rows,
  answer: rows
    .map(
      (row) =>
        `${row.name}: ${row.donePercent}% done with ${row.timePercent}% of the time gone, ${row.state}${row.neededPerWeek === null ? "" : `; it needs ${row.neededPerWeek} a week${row.endsAt === null ? "" : `, at today's pace of ${row.paceAWeek} it ends at ${row.endsAt}`}`}.`,
    )
    .join(" "),
});
