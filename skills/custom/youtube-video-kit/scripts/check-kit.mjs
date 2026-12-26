// Checks a video kit against YouTube's own limits and tells how long the script takes to speak.
// {"script":"...","minutes":8,"wordsPerMinute":140,"titles":["..."],"description":"...","tags":["..."],
//  "chapters":[{"at":"0:00","title":"Why"}],"lengthSeconds":480}
import { linesOf, pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (
  given.prompt &&
  !["script", "titles", "description", "tags", "chapters"].some((key) => given[key])
) {
  const text = pasted(given.prompt);
  const rows = linesOf(text).map((line) => /^(\d{1,2}(?::\d{2}){1,2})\s*[-–]?\s*(.*)$/.exec(line));
  if (rows.length && rows.every(Boolean))
    given.chapters = rows.map((row) => ({ at: row[1], title: row[2] }));
  else if (text.split(/\s+/).length >= 25) given.script = text;
  given.minutes ??= /(\d+(?:\.\d+)?)\s*-?\s*(?:minutes?|mins?|minat|मिनट)/i.exec(
    String(given.prompt).split("\n")[0],
  )?.[1];
}
const notes = [];
const out = {};
const clock = (seconds) => {
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
};
const wordsOf = (text) =>
  (String(text || "").match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.%-]*/gu) || []).length;
if (given.script) {
  const pace = Number(given.wordsPerMinute) || 140;
  // What stands in [brackets] is a shot or a sound, not spoken.
  const spoken = String(given.script).replace(/\[[^\]]*\]/g, " ");
  const words = wordsOf(spoken);
  const seconds = Math.round((words / pace) * 60);
  out.speech = { words, wordsPerMinute: pace, seconds, clock: clock(seconds) };
  const want = Number(given.minutes) * 60;
  if (want > 0 && Math.abs(seconds - want) > want * 0.15)
    notes.push(
      `The script takes ${clock(seconds)}, not ${clock(want)}: ${seconds > want ? "cut" : "add"} about ${Math.round((Math.abs(seconds - want) / 60) * pace)} words.`,
    );
  const hook = spoken.trim().split(/(?<=[.!?।])\s+/)[0] || "";
  if (wordsOf(hook) > 25)
    notes.push(`The first sentence has ${wordsOf(hook)} words: a hook is short.`);
  if (/^(?:hi|hello|hey|namaste|namaskar|नमस्ते|नमस्कार|welcome|dosto|दोस्तो)/i.test(hook))
    notes.push("It opens with a greeting: open with the promise or the question instead.");
}
if (given.titles) {
  out.titles = [given.titles]
    .flat()
    .map((title) => ({ title, letters: [...String(title)].length }));
  for (const { title, letters } of out.titles) {
    if (letters > 100)
      notes.push(`“${title.slice(0, 40)}…” has ${letters} letters; YouTube allows 100.`);
    else if (letters > 60)
      notes.push(
        `“${title.slice(0, 40)}…” has ${letters} letters: after about 60 a phone cuts it.`,
      );
  }
}
if (given.description !== undefined) {
  const letters = [...String(given.description)].length;
  out.descriptionLetters = letters;
  if (letters > 5000) notes.push(`The description has ${letters} letters; YouTube allows 5000.`);
}
if (given.tags) {
  // Tags are counted with their commas, and one with a space with its quotes.
  const letters =
    given.tags.reduce((sum, tag) => sum + [...tag].length + (/\s/.test(tag) ? 2 : 0), 0) +
    Math.max(0, given.tags.length - 1);
  out.tagLetters = letters;
  if (letters > 500) notes.push(`The tags take ${letters} letters; YouTube allows 500.`);
}
if (given.chapters) {
  const rows = given.chapters.map((row) => {
    const parts = String(row.at).split(":").map(Number);
    if (parts.length < 2 || parts.some((part) => !(part >= 0)))
      stop(`A chapter time looks like 1:30, not “${row.at}”.`);
    return {
      seconds: parts.reduce((sum, part) => sum * 60 + part, 0),
      title: String(row.title || "").trim(),
    };
  });
  if (!rows.length || rows[0].seconds !== 0) notes.push("The first chapter must be 00:00.");
  if (rows.length < 3) notes.push(`${rows.length} chapters: YouTube needs at least three.`);
  const end = Number(given.lengthSeconds) || Infinity;
  rows.forEach((row, at) => {
    if (!row.title) notes.push(`The chapter at ${clock(row.seconds)} has no title.`);
    const next = rows[at + 1]?.seconds ?? end;
    if (next <= row.seconds)
      notes.push(`The chapter after ${clock(row.seconds)} does not come later.`);
    else if (next - row.seconds < 10)
      notes.push(`The chapter at ${clock(row.seconds)} is shorter than 10 seconds.`);
  });
  out.chapters = rows
    .map((row) => `${row.seconds < 600 ? "0" : ""}${clock(row.seconds)} ${row.title}`)
    .join("\n");
}
if (!Object.keys(out).length)
  stop(
    "There is nothing to check yet: write the script, titles, description, tags or chapters first.",
  );
say({
  ...out,
  ready: !notes.length,
  notes,
  answer: `${out.speech ? `${out.speech.words} words, about ${out.speech.clock} to speak. ` : ""}${notes.length ? `To fix: ${notes.join(" ")}` : "Within every limit."}`,
});
