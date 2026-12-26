// FRIDAY · skill: off-agenda-builder · shares the minutes of a meeting among its topics, decisions first.
const DECIDE =
  /\b(?:decide|decision|approve|approval|choose|select|finali[sz]e|agree|budget|yes or no)\b|\?|tay kar|faisla|मंज़ूरी|मंजूरी|तय|फ़ैसला|फैसला/i;
const INFORM = /\b(?:update|status|report|info|fyi|announce|welcome|intro)\b|जानकारी|अपडेट/i;
const clock = (value) =>
  `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;

export async function run(input = {}) {
  const said = String(input.prompt ?? "");
  const [head] = said.split("\n");
  const body = String(input.text ?? /^[^\n]*?(?::\s|\n)\s*([\s\S]+)$/.exec(said)?.[1] ?? "");
  const total = Number(
    input.minutes ??
      /(\d+)\s*-?\s*(?:minutes?|mins?|minat|मिनट)/i.exec(head)?.[1] ??
      (/(\d+(?:\.\d+)?)\s*-?\s*(?:hours?|hrs?|ghante|ghanta|घंटे|घंटा)/i.exec(head)?.[1] ?? NaN) * 60,
  );
  const topics = body
    .split(/\r?\n|;|,(?!\d)/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const own = /[([]?\s*(\d+)\s*(?:min|mins|minutes?|m|मिनट)\s*[)\]]?\s*$/i.exec(line);
      const topic = own ? line.slice(0, own.index).trim() : line;
      return {
        topic,
        own: own ? Number(own[1]) : null,
        kind: DECIDE.test(topic) ? "decide" : INFORM.test(topic) ? "inform" : "discuss",
      };
    });
  if (!topics.length)
    return {
      ok: false,
      needsInput: ["text"],
      error: "Which topics? One a line, or with commas between them.",
    };
  if (!(total > 0))
    return { ok: false, needsInput: ["minutes"], error: "How long is the meeting, in minutes?" };
  // The last five minutes are for who does what; the rest goes by the kind of topic.
  const close = total >= 20 ? 5 : 2;
  const fixed = topics.reduce((sum, one) => sum + (one.own ?? 0), 0);
  const open = topics.filter((one) => one.own === null);
  const room = total - close - fixed;
  if (room < open.length * 2)
    return {
      ok: false,
      needsInput: ["minutes"],
      error: `${total} minutes are too few for ${topics.length} topics${fixed ? ` (${fixed} minutes are already given away)` : ""}. Take more time, or fewer topics?`,
    };
  const WEIGHT = { decide: 3, discuss: 2, inform: 1 };
  const all = open.reduce((sum, one) => sum + WEIGHT[one.kind], 0);
  for (const one of open) one.minutes = Math.max(2, Math.floor((room * WEIGHT[one.kind]) / all));
  for (const one of topics) one.minutes ??= one.own;
  const order = [...topics].sort((a, b) => WEIGHT[b.kind] - WEIGHT[a.kind]);
  let spare = total - close - order.reduce((sum, one) => sum + one.minutes, 0);
  while (spare < 0) {
    const longest = open.reduce((a, b) => (b.minutes > a.minutes ? b : a));
    longest.minutes -= 1;
    spare += 1;
  }
  if (open.length) order.find((one) => one.own === null).minutes += spare;
  const from = /(\d{1,2}):(\d{2})/.exec(String(input.start ?? head));
  let now = from ? +from[1] * 60 + +from[2] : 0;
  const rows = [...order, { topic: "Who does what by when", kind: "close", minutes: close }].map(
    ({ topic, kind, minutes }) => {
      const row = { from: clock(now), to: clock(now + minutes), minutes, topic, kind };
      now += minutes;
      return row;
    },
  );
  const GOAL = {
    decide: "Decision",
    discuss: "Discussion",
    inform: "Information",
    close: "Wrap-up",
  };
  const markdown = [
    "| Time | Topic | Kind | Minutes |",
    "| --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.from}–${row.to} | ${row.topic.replace(/\|/g, "\\|")} | ${GOAL[row.kind]} | ${row.minutes} |`,
    ),
  ].join("\n");
  const decisions = rows.filter((row) => row.kind === "decide");
  return {
    ok: true,
    answer: `${total} minutes: ${rows.map((row) => `${row.from} ${row.topic} (${row.minutes})`).join(", ")}.${decisions.length ? "" : " No topic asks for a decision: could this be a message instead?"}${from ? "" : " Times count from 0:00; tell me the start to see the clock."}`,
    markdown,
    rows,
    minutes: total,
    decisions: decisions.length,
  };
}

export default run;
