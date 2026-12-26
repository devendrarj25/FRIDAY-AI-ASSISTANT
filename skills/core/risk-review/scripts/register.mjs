// Ranks risks by likelihood times impact, 1 to 5 each, before and after what you do about them.
// {"risks":[{"risk":"Vendor late","likelihood":4,"impact":3,"action":"second vendor","owner":"me","after":{"likelihood":2,"impact":3}}]}
// {"lines":["Vendor late | 4 | 3 | second vendor"]}   the same from plain lines
import { linesOf } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.risks && !given.lines)
  given.lines = linesOf(given.prompt).filter((line) => line.split("|").length >= 3);
const WORDS = {
  "very low": 1,
  low: 2,
  medium: 3,
  high: 4,
  "very high": 5,
  kam: 2,
  zyada: 4,
  कम: 2,
  मध्यम: 3,
  ज़्यादा: 4,
  ज्यादा: 4,
};
const level = (raw) => {
  const text = String(raw ?? "")
    .trim()
    .toLowerCase();
  return WORDS[text] ?? (/^[1-5]$/.test(text) ? Number(text) : null);
};
const risks = (given.risks || []).concat(
  (given.lines || [])
    .filter((line) => String(line).trim())
    .map((line) => {
      const [risk, likelihood, impact, action, owner] = String(line)
        .split("|")
        .map((part) => part.trim());
      return { risk, likelihood, impact, action, owner };
    }),
);
if (!risks.length)
  stop("I need the risks: what may happen, how likely (1 to 5), how bad (1 to 5).");
const band = (score) => (score >= 15 ? "act now" : score >= 8 ? "plan for it" : "watch");
const rows = risks.map((one, at) => {
  const [likelihood, impact] = [level(one.likelihood), level(one.impact)];
  if (!one.risk) stop(`Risk ${at + 1} has no words.`);
  if (!likelihood || !impact) stop(`“${one.risk}”: how likely and how bad, each from 1 to 5?`);
  const score = likelihood * impact;
  const after = one.after
    ? (level(one.after.likelihood) ?? likelihood) * (level(one.after.impact) ?? impact)
    : null;
  return {
    risk: String(one.risk),
    likelihood,
    impact,
    score,
    band: band(score),
    action: one.action || null,
    owner: one.owner || null,
    ...(after === null ? {} : { after, afterBand: band(after) }),
  };
});
rows.sort((a, b) => b.score - a.score || b.impact - a.impact);
const bare = rows.filter((row) => row.score >= 8 && !row.action).map((row) => row.risk);
const idle = rows
  .filter((row) => row.after !== undefined && row.after >= row.score)
  .map((row) => row.risk);
const cell = (value) => String(value ?? "–").replace(/\|/g, "\\|");
say({
  rows,
  table: [
    "| Risk | Likely | Bad | Score | What to do | Who |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${[row.risk, row.likelihood, row.impact, `${row.score} ${row.band}`, row.action, row.owner].map(cell).join(" | ")} |`,
    ),
  ].join("\n"),
  withoutAction: bare,
  answer: `Biggest: ${rows[0].risk} (${rows[0].likelihood} × ${rows[0].impact} = ${rows[0].score}, ${rows[0].band}).${bare.length ? ` Nothing planned yet for ${bare.join(", ")}.` : " Everything that matters has an action."}${idle.length ? ` The action changes nothing for ${idle.join(", ")}.` : ""}`,
});
