// Measures a draft before and after an edit: length, long sentences, filler words. {"before":"...","after":"...","words":40}
import { pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
given.before ||= pasted(given.prompt);
if (!String(given.before || "").trim()) stop("There is no draft to measure yet.");
const FILLERS = {
  "in order to": "to",
  "due to the fact that": "because",
  "at this point in time": "now",
  "in the event that": "if",
  "with regard to": "about",
  "for the purpose of": "for",
  "it is important to note that": "",
  "it should be noted that": "",
  "as a matter of fact": "",
  "in spite of the fact that": "although",
  "a large number of": "many",
  "the majority of": "most",
  "has the ability to": "can",
  "is able to": "can",
  "in the near future": "soon",
  "each and every": "every",
  basically: "",
  actually: "",
  really: "",
  very: "",
  "kind of": "",
  "sort of": "",
  "needless to say": "",
  "i would like to": "I",
  "please be informed that": "",
};
const wordsOf = (text) => (text.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) || []).length;
const measure = (text) => {
  const sentences = text.split(/(?<=[.!?।])\s+|\n+/).filter((line) => /[\p{L}\p{N}]/u.test(line));
  const lengths = sentences.map(wordsOf);
  const fillers = Object.entries(FILLERS).flatMap(([phrase, instead]) => {
    const times = (text.match(new RegExp(`\\b${phrase}\\b`, "gi")) || []).length;
    return times ? [{ phrase, times, instead }] : [];
  });
  return {
    words: wordsOf(text),
    sentences: sentences.length,
    longest: Math.max(0, ...lengths),
    long: sentences.filter((_, at) => lengths[at] > 25),
    fillers,
  };
};
const before = measure(String(given.before));
const after = String(given.after || "").trim() ? measure(String(given.after)) : null;
const last = after || before;
const notes = [];
const want = Number(given.words);
if (want > 0 && last.words > want * 1.1)
  notes.push(`${last.words} words, ${last.words - want} over the ${want} you want.`);
if (last.long.length)
  notes.push(
    `${last.long.length} sentence${last.long.length > 1 ? "s" : ""} over 25 words (longest ${last.longest}).`,
  );
if (last.fillers.length)
  notes.push(
    `Filler: ${last.fillers.map((one) => `“${one.phrase}”${one.instead ? ` → “${one.instead}”` : " (drop it)"}`).join(", ")}.`,
  );
// Figures and names that were there must still be there.
const facts = (text) => new Set(String(text).match(/\d[\d,.:/-]*\d|\d/g) || []);
const lost = after ? [...facts(given.before)].filter((one) => !facts(given.after).has(one)) : [];
const added = after ? [...facts(given.after)].filter((one) => !facts(given.before).has(one)) : [];
if (lost.length) notes.push(`Numbers that went missing: ${lost.join(", ")}.`);
if (added.length) notes.push(`Numbers that were not in the draft: ${added.join(", ")}.`);
say({
  before,
  ...(after
    ? { after, changePercent: Math.round((after.words / before.words - 1) * 100), lost, added }
    : {}),
  notes,
  answer: `${after ? `From ${before.words} to ${after.words} words (${Math.round((after.words / before.words - 1) * 100)}%).` : `${before.words} words in ${before.sentences} sentence${before.sentences > 1 ? "s" : ""}.`} ${notes.length ? notes.join(" ") : "Nothing to tighten."}`,
});
