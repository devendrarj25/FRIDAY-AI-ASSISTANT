// Counts and adds up what a rubric leaves to arithmetic: the words against the limit, the shape of the answer, the marks.
// {"answer":"...","limit":150,"rubric":[{"part":"Introduction","max":2,"given":1.5}],"keywords":["federalism"]}
import { pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
const text = String(given.answer || pasted(given.prompt)).trim();
if (!text) stop("I need the answer itself: paste it under the question.");
const words = text.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) || [];
const paragraphs = text.split(/\n\s*\n|\n/).filter((part) => part.trim());
const sentences = text.split(/(?<=[.!?।])\s+/).filter((part) => /[\p{L}\p{N}]/u.test(part));
const out = {
  words: words.length,
  paragraphs: paragraphs.length,
  sentences: sentences.length,
  averageSentence: Math.round((words.length / Math.max(1, sentences.length)) * 10) / 10,
  notes: [],
};

const limit = Number(
  given.limit ??
    /(\d{2,4})\s*(?:-\s*)?(?:words?|shabd|शब्द)/i.exec(
      String(given.prompt || "").split(/[:\n]/)[0],
    )?.[1],
);
if (limit > 0) {
  out.limit = limit;
  out.ofLimit = Math.round((words.length / limit) * 100);
  const gap = words.length - limit;
  if (gap > limit * 0.1) out.notes.push(`${gap} words over the limit of ${limit}: cut them.`);
  else if (gap < -limit * 0.2)
    out.notes.push(`${-gap} words under the limit of ${limit}: a point or an example is missing.`);
}
if (paragraphs.length < 3 && words.length > 120)
  out.notes.push(
    "No clear introduction, body and conclusion: split it into at least three paragraphs.",
  );
const longest = sentences.reduce((top, one) => Math.max(top, one.split(/\s+/).length), 0);
if (longest > 35)
  out.notes.push(`The longest sentence has ${longest} words: break it at one idea each.`);
if (words.length > 100 && !/\d/.test(text))
  out.notes.push("No date, article, figure or number anywhere: add one that proves a point.");
if (Array.isArray(given.keywords) && given.keywords.length) {
  const said = text.toLowerCase();
  out.used = given.keywords.filter((word) => said.includes(String(word).toLowerCase()));
  out.missing = given.keywords.filter((word) => !out.used.includes(word));
  if (out.missing.length) out.notes.push(`Not mentioned: ${out.missing.join(", ")}.`);
}

let marks = "";
if (Array.isArray(given.rubric) && given.rubric.length) {
  const rows = given.rubric.map((row) => ({
    part: String(row.part || "Part"),
    max: Number(row.max),
    given: Number(row.given),
  }));
  const wrong = rows.find((row) => !(row.max > 0) || !(row.given >= 0) || row.given > row.max);
  if (wrong) stop(`${wrong.part}: marks go from 0 to its maximum.`);
  const sum = (key) => Math.round(rows.reduce((all, row) => all + row[key], 0) * 100) / 100;
  out.marks = { given: sum("given"), max: sum("max") };
  out.marks.percent = Math.round((out.marks.given / out.marks.max) * 1000) / 10;
  out.weakest = [...rows].sort((a, b) => a.given / a.max - b.given / b.max)[0].part;
  marks = `${out.marks.given} of ${out.marks.max} marks (${out.marks.percent}%), weakest: ${out.weakest}. `;
}
out.answer = `${marks}${words.length} words${limit > 0 ? ` for a limit of ${limit}` : ""}.${out.notes.length ? ` ${out.notes.join(" ")}` : ""}`;
say(out);
