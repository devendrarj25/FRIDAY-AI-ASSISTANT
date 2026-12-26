// Cuts a chapter into parts with their pages, finds its key words and definitions, plans the time, and checks that every
// note, card and answer quotes the text. Input: {text} or {text, check:[{quote, page}]}.
import { given, say, stop } from "./words.mjs";

const input = given();
const text = String(
  input.text ?? (String(input.prompt ?? "").length > 300 ? input.prompt : ""),
).replace(/\r\n?/g, "\n");
if (text.trim().split(/\s+/).length < 40)
  stop("I need the text of the chapter (drop the PDF or paste the pages).");

const pages = [];
let page = 1;
let marked = false;
for (const line of text.replace(/\f/g, "\n\f\n").split("\n")) {
  const mark = /^\s*(?:[-=–—[]*\s*)?page\s*(?:no\.?\s*)?(\d{1,4})\s*[-=–—\]:]*\s*$/i.exec(line);
  if (line === "\f" || mark) {
    page = mark ? Number(mark[1]) : page + 1;
    marked = true;
    continue;
  }
  pages.push({ page, line: line.trim() });
}
const place = (row) => (marked ? { page: row.page } : {});
const flat = (value) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

if (Array.isArray(input.check)) {
  const whole = flat(pages.map((row) => row.line).join(" "));
  const byPage = new Map();
  for (const row of pages) byPage.set(row.page, `${byPage.get(row.page) || ""} ${row.line}`);
  const rows = input.check.map((one) => {
    const quote = flat(String(one?.quote ?? one ?? ""));
    const found = quote.length > 3 && whole.includes(quote);
    const onPage =
      one?.page === undefined ||
      !marked ||
      flat(byPage.get(Number(one.page)) || "").includes(quote);
    const real =
      found && !onPage
        ? [...byPage].find(([, body]) => flat(body).includes(quote))?.[0]
        : undefined;
    return {
      quote: String(one?.quote ?? one).slice(0, 120),
      ok: found && onPage,
      ...(found
        ? onPage
          ? {}
          : { problem: `it stands on page ${real ?? "?"}` }
        : { problem: "these words are not in the chapter" }),
    };
  });
  const bad = rows.filter((row) => !row.ok);
  say({
    answer: bad.length
      ? `${bad.length} of ${rows.length} quotes do not hold: correct or drop them.`
      : `All ${rows.length} quotes stand in the chapter.`,
    quotes: rows,
    ok: !bad.length,
  });
} else {
  const words = text.trim().split(/\s+/).length;
  const head = (line) =>
    line.length > 2 &&
    line.length < 80 &&
    !/[.;,]$/.test(line) &&
    (/^(?:#{1,4}\s|\d+(?:\.\d+)*[.)]?\s+\p{Lu}|chapter\s|unit\s|अध्याय|पाठ)/iu.test(line) ||
      (line === line.toUpperCase() && /\p{Lu}{4}/u.test(line)));
  const parts = [];
  for (const row of pages) {
    if (!row.line) continue;
    if (head(row.line))
      parts.push({ title: row.line.replace(/^#+\s*/, ""), ...place(row), words: 0 });
    else {
      if (!parts.length) parts.push({ title: "Beginning", ...place(row), words: 0 });
      parts.at(-1).words += row.line.split(/\s+/).length;
    }
  }
  const STOP = new Set(
    "the and for that with this from are was were which have has had not but can its their they these those such also into than then when where will would may one two three more most some any all each other over under between about after before because through during being been called known used using very many much there here what how who why example figure table chapter page है हैं और का की के को में से पर यह वह ये वे एक भी नहीं तो जो कि था थी थे कर करते होता होती होते इस उस अपने लिए".split(
      " ",
    ),
  );
  const counts = new Map();
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}]{4,}/gu) || [])
    if (!STOP.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  const terms = [...counts]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([term, times]) => ({ term, times }));
  const definitions = [];
  const pieces = pages.reduce((out, row) => {
    const last = out.at(-1);
    if (head(row.line)) return [...out, { ...row, line: "" }];
    if (last && last.page === row.page && row.line) last.line += ` ${row.line}`;
    else out.push({ ...row });
    return out;
  }, []);
  for (const row of pieces)
    for (const sentence of row.line.split(/(?<=[.!?।])\s+/))
      if (
        definitions.length < 15 &&
        sentence.length < 300 &&
        /\b(?:is|are) (?:called|known as|defined as|the (?:process|rate|amount|study|ability))\b|\bis defined\b|\bmeans\b|\brefers to\b|कहते हैं|कहलाता|कहलाती/i.test(
          sentence,
        )
      )
        definitions.push({ sentence: sentence.trim(), ...place(row) });
  const cards = Math.max(8, Math.min(30, Math.round(words / 90)));
  say({
    answer: `${words} words${marked ? `, ${new Set(pages.filter((row) => row.line).map((row) => row.page)).size} pages` : ""}, ${parts.length} ${parts.length === 1 ? "part" : "parts"}. First reading about ${Math.max(2, Math.round(words / 150))} minutes; make about ${cards} cards and ${Math.max(5, Math.round(cards / 2))} quiz questions.`,
    parts: parts.slice(0, 40),
    keyWords: terms,
    definitions,
    pagesKnown: marked,
    plan: [
      { step: "Read once without notes", minutes: Math.max(2, Math.round(words / 150)) },
      { step: "Explain each part in own words", minutes: Math.max(3, parts.length * 3) },
      { step: "Cards and quiz", minutes: Math.max(5, Math.round(cards * 0.75)) },
      { step: "Again after 1, 3, 7 and 21 days", minutes: Math.max(3, Math.round(cards * 0.3)) },
    ],
  });
}
