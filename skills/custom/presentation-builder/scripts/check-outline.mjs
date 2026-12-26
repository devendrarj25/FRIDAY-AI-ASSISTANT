// Checks an outline before a deck is made: one claim a slide, room on the page, time to say it.
// {"minutes":10,"slides":[{"title":"Sales grew 18% in the south","bullets":["..."],"notes":"what I say"}]}
import { linesOf, pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
if (given.prompt && !given.slides) {
  // An outline pasted as "Slide 1: title" or "# title", with its points under it.
  given.slides = [];
  for (const line of linesOf(pasted(given.prompt))) {
    const head = /^(?:#+\s+|slide\s*\d+\s*[:.)-]\s*)(.+)$/i.exec(line);
    const note = /^(?:notes?|say|bolna)\s*:\s*(.+)$/i.exec(line);
    const last = given.slides.at(-1);
    if (head) given.slides.push({ title: head[1], bullets: [], notes: "" });
    else if (last && note) last.notes = `${last.notes} ${note[1]}`.trim();
    else if (last) last.bullets.push(line.replace(/^[-*•]\s*/, ""));
  }
  given.minutes ??= /(\d+)\s*(?:minutes?|mins?|minat|मिनट)/i.exec(given.prompt)?.[1];
}
const slides = Array.isArray(given.slides) ? given.slides : [];
if (!slides.length)
  stop(
    "There is no outline to check yet: write the slides first, each with a title, its points and what is said.",
  );
const wordsOf = (text) =>
  (String(text || "").match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.%-]*/gu) || []).length;
const PACE = Number(given.wordsPerMinute) || 130;
const LABEL =
  /^(?:introduction|overview|agenda|background|results?|conclusions?|summary|data|analysis|about(?: us)?|problem|solution|market|team|next steps|thank you|thanks|questions?|q\s*&\s*a|parichay|परिचय|निष्कर्ष|धन्यवाद)$/i;
const notes = [];
const rows = slides.map((slide, index) => {
  const bullets = (slide.bullets || []).map(String);
  const title = String(slide.title || "").trim();
  const onSlide = wordsOf(title) + bullets.reduce((sum, line) => sum + wordsOf(line), 0);
  const spoken = wordsOf(slide.notes);
  const at = `Slide ${index + 1}`;
  if (!title) notes.push(`${at} has no title.`);
  else if (LABEL.test(title) && index > 0 && index < slides.length - 1)
    notes.push(`${at}: “${title}” is a label. Say the point in the title.`);
  else if (wordsOf(title) > 14)
    notes.push(`${at}: the title has ${wordsOf(title)} words; 14 is the most that fits.`);
  if (bullets.length > 5) notes.push(`${at} has ${bullets.length} points: split it.`);
  if (onSlide > 45)
    notes.push(`${at} has ${onSlide} words on it: over 45 is a page to read, not a slide.`);
  const long = bullets.filter((line) => wordsOf(line) > 14).length;
  if (long)
    notes.push(
      `${at}: ${long === 1 ? "one point is" : `${long} points are`} longer than 14 words.`,
    );
  return {
    slide: index + 1,
    title,
    wordsOnSlide: onSlide,
    seconds: Math.round((spoken / PACE) * 60),
  };
});
const silent = rows.filter((row) => !row.seconds).map((row) => row.slide);
const seconds = rows.reduce((sum, row) => sum + row.seconds, 0);
const minutes = Number(given.minutes);
const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
if (silent.length) notes.push(`Nothing to say yet on slide ${silent.join(", ")}.`);
if (minutes > 0) {
  if (seconds > minutes * 60)
    notes.push(`The talk takes ${clock}, more than the ${minutes} minutes you have.`);
  else if (!silent.length && seconds < minutes * 60 * 0.6)
    notes.push(
      `The talk takes ${clock} of ${minutes} minutes: room for questions, or for a point more.`,
    );
  if (slides.length > minutes * 1.5)
    notes.push(`${slides.length} slides in ${minutes} minutes is a hurry.`);
}
say({
  slides: rows,
  seconds,
  ready: notes.length === 0,
  notes,
  answer: notes.length
    ? `${slides.length} slides, ${clock} to say. To fix: ${notes.join(" ")}`
    : `${slides.length} slides, ${clock} to say, nothing to fix.`,
});
