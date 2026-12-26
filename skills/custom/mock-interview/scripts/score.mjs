// Scores an interview from the marks given per answer and names what to practise first.
import { given, say, stop } from "./words.mjs";

const PARTS = [
  [
    "answersTheQuestion",
    "answers the question",
    25,
    "Say the answer in the first sentence, then the story.",
  ],
  [
    "proof",
    "proof from own work",
    25,
    "Take one real example with a number: situation, task, action, result.",
  ],
  ["structure", "clear order", 20, "Three parts at most; say 'first, then, in the end'."],
  [
    "knowledge",
    "knows the subject",
    20,
    "Read up on what was asked and explain it aloud in two minutes.",
  ],
  ["delivery", "calm and short", 10, "60 to 90 seconds; stop when the point is made."],
];
const input = given();
const answers = Array.isArray(input.answers)
  ? input.answers.filter((one) => one && typeof one === "object")
  : [];
if (!answers.length)
  stop(
    "I need the marks per answer after the round, each part from 0 to 5: answersTheQuestion, proof, structure, knowledge, delivery.",
  );
const rows = answers.map((one, index) => {
  const marks = PARTS.map(([key]) => {
    const value = Number(one[key]);
    if (one[key] === undefined || one[key] === null) return null;
    if (!Number.isFinite(value) || value < 0 || value > 5)
      stop(`Answer ${index + 1}: "${key}" must be from 0 to 5.`);
    return value;
  });
  const used = PARTS.filter((_, at) => marks[at] !== null);
  if (!used.length) stop(`Answer ${index + 1} has no marks.`);
  const weight = used.reduce((sum, part) => sum + part[2], 0);
  const score = PARTS.reduce(
    (sum, part, at) => sum + (marks[at] === null ? 0 : (marks[at] / 5) * part[2]),
    0,
  );
  return {
    question: String(one.question || `Question ${index + 1}`).slice(0, 160),
    score: Math.round((score / weight) * 100),
    marks,
    words: one.text ? String(one.text).trim().split(/\s+/).length : null,
  };
});
const parts = PARTS.map(([key, name, weight, tip], at) => {
  const list = rows.map((row) => row.marks[at]).filter((mark) => mark !== null);
  return list.length
    ? {
        key,
        name,
        weight,
        average: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10,
        tip,
      }
    : null;
}).filter(Boolean);
const total = Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length);
const weak = [...parts].sort((a, b) => a.average - b.average || b.weight - a.weight).slice(0, 2);
const last =
  Number.isFinite(Number(input.lastScore)) &&
  input.lastScore !== undefined &&
  input.lastScore !== null
    ? Number(input.lastScore)
    : null;
const worst = [...rows].sort((a, b) => a.score - b.score)[0];
say({
  answer: `${total} of 100 over ${rows.length} ${rows.length === 1 ? "answer" : "answers"}${last === null ? "" : ` (${total >= last ? "+" : ""}${total - last} since last time)`}. Practise first: ${weak.map((part) => part.name).join(" and ")}.`,
  score: total,
  answers: rows.map(({ marks, words, ...row }) => ({
    ...row,
    ...(words
      ? {
          words,
          ...(words > 220
            ? { note: "too long: about 90 seconds are 200 words" }
            : words < 30
              ? { note: "too short to prove anything" }
              : {}),
        }
      : {}),
  })),
  parts: parts.map(({ key, ...part }) => part),
  practise: weak.map((part) => ({ part: part.name, how: part.tip })),
  repeatThis: worst.question,
});
