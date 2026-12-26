// The next version by the commits since the last one (semver.org), and the notes in groups.
// {"current":"1.4.2","commits":["feat: add export","fix(ui): right total","feat!: new file format"],"date":"2027-01-10"}
// {"version":"1.5.0","changes":["Export to Excel","Fixes the total"]}   a short what's-new note from plain lines
import { linesOf, pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.commits && !given.version) {
  const [ask] = String(given.prompt).split("\n");
  given.current ||= /\bv?(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/.exec(ask)?.[1];
  given.commits = linesOf(pasted(given.prompt));
}
const parse = (text) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[\w.]+)?(\+[\w.]+)?$/.exec(String(text || "").trim());
  return match ? { numbers: match.slice(1, 4).map(Number), pre: match[4] || "" } : null;
};
const clean = (line) =>
  String(line)
    .replace(/^\s*(?:[-*•]|[0-9a-f]{7,40}(?=\s))\s*/, "")
    .trim();
const heading = (version) => `## ${version}${given.date ? ` (${given.date})` : ""}`;

if (given.version) {
  const lines = (given.changes || []).map(clean).filter(Boolean);
  if (!lines.length) stop("I need the changes: one line each.");
  const notes = `${heading(given.version)}\n\n${lines.map((line) => `- ${line}`).join("\n")}`;
  say({ version: String(given.version), notes, answer: notes });
  process.exit(0);
}
const now = parse(given.current);
if (!now) stop("I need the version of now, like 1.4.2.");
const commits = (given.commits || [])
  .map(String)
  .map((text) => text.trim())
  .filter(Boolean);
if (!commits.length) stop("I need the commits since the last release.");
const GROUPS = {
  feat: "New",
  fix: "Fixed",
  perf: "Faster",
  refactor: null,
  docs: null,
  test: null,
  chore: null,
  build: null,
  ci: null,
  style: null,
  revert: "Taken back",
};
const groups = { Breaking: [] };
const unknown = [];
let quiet = 0;
for (const commit of commits) {
  const line = clean(commit.split("\n")[0]);
  const match = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(line);
  const breaking = /^BREAKING[ -]CHANGE:\s*(.+)$/m.exec(commit)?.[1];
  if (!match || !(match[1].toLowerCase() in GROUPS)) {
    unknown.push(line);
    continue;
  }
  const [, type, scope, mark, subject] = match;
  const text = `${scope ? `${scope}: ` : ""}${subject}`;
  if (mark || breaking) groups.Breaking.push(breaking || text);
  const group = GROUPS[type.toLowerCase()];
  if (mark || breaking) continue;
  if (group) (groups[group] ||= []).push(text);
  else quiet += 1;
}
const [major, minor, patch] = now.numbers;
const kind = groups.Breaking.length
  ? "major"
  : groups.New
    ? "minor"
    : groups.Fixed || groups.Faster || groups["Taken back"]
      ? "patch"
      : "none";
// Before 1.0.0 anything may change, so a break raises the middle number.
const bump = major === 0 && kind === "major" ? "minor" : kind;
const base = now.numbers.join(".");
const next = now.pre
  ? base
  : {
      major: `${major + 1}.0.0`,
      minor: `${major}.${minor + 1}.0`,
      patch: `${major}.${minor}.${patch + 1}`,
      none: base,
    }[bump];
const notes = [
  heading(next),
  ...Object.entries(groups)
    .filter(([, list]) => list.length)
    .map(([name, list]) => `### ${name}\n\n${list.map((line) => `- ${line}`).join("\n")}`),
].join("\n\n");
const release = kind !== "none";
say({
  current: String(given.current),
  next: release ? next : null,
  bump,
  notes: release ? notes : null,
  notInNotes: quiet,
  unreadable: unknown,
  answer: `${release ? `Next version: ${next} (${bump}${groups.Breaking.length ? `, because of ${groups.Breaking.length} breaking change${groups.Breaking.length > 1 ? "s" : ""}` : ""}).` : "Nothing for the people who use it changed, so no release is needed."}${unknown.length ? ` I could not place: ${unknown.join("; ")}.` : ""}`,
});
