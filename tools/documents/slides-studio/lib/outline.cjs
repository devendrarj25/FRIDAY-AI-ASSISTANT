// FRIDAY · tools/documents/slides-studio · lib/outline
//
// Notes to a slide plan and back, with no model: headings start slides, lists become bullets, loose sentences become
// short points, and a "Notes:" line goes to the speaker notes. The same small form is what the model is asked for, so a
// plan from either side can be read, corrected by hand and made into a deck.

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/;
const SLIDE = /^\s*(?:slide|स्लाइड)\s*\d+\s*[:.\-–]\s*(.*)$/i;
const ITEM = /^(\s*)(?:[-*+•▪●–]|\d{1,2}[.)])\s+(.*)$/;
const NOTES = /^\s*(?:speaker\s+)?notes?\s*:\s*(.*)$/i;
const MAX_BULLETS = 7;

const tidy = (text) =>
  String(text)
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\][]+)\]\([^()]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** Sentences of a paragraph, in Hindi and English. */
const sentences = (text) =>
  String(text)
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?।]) |(?<=।)(?=[^\s.!?।])/)
    .map((s) =>
      s
        .replace(/^[\s.!?।]+/, "")
        .trim()
        .replace(/[.।]$/, ""),
    )
    .filter(Boolean);

/** Notes in Markdown or plain text → `{ title, slides: [{ title, bullets, notes? }] }`. */
function parseOutline(text) {
  const lines = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r/g, "")
    .replace(/^```\w*$/gm, "")
    .split("\n");
  const headings = lines.map((l) => HEADING.exec(l)).filter(Boolean);
  const marked = headings.length > 0 || lines.some((l) => SLIDE.test(l));
  const topOnly = headings.filter((m) => m[1].length === 1).length === 1 && headings.length > 1;
  let title = "";
  const slides = [];
  let slide = null;
  let talking = false;
  const open = (name) => {
    slide = { title: tidy(name), bullets: [] };
    talking = false;
    slides.push(slide);
  };
  const addNote = (words) => {
    slide.notes = slide.notes ? `${slide.notes}\n${words}` : words;
  };
  let block = [];
  const closeBlock = () => {
    if (!block.length) return;
    const body = block;
    block = [];
    if (!marked && !body.some((l) => ITEM.test(l))) {
      // Plain paragraphs: a short first line is the slide's title, the sentences are its points.
      const first = body[0].trim();
      const named = body.length > 1 && first.length <= 70 && !/[.।]$/.test(first);
      const all = sentences((named ? body.slice(1) : body).join(" "));
      open(named ? first : all[0].split(" ").slice(0, 8).join(" "));
      slide.bullets.push(...(named || all.length > 1 ? all : []));
      return;
    }
    for (const line of body) {
      const item = ITEM.exec(line);
      if (item) {
        if (!slide) open("");
        const depth = Math.min(4, Math.floor(item[1].replace(/\t/g, "  ").length / 2));
        slide.bullets.push(`${"  ".repeat(depth)}${tidy(item[2])}`);
      } else if (!marked && (!slide || slide.bullets.length)) open(line);
      else {
        if (!slide) open("");
        slide.bullets.push(...sentences(tidy(line)));
      }
    }
  };
  for (const line of lines) {
    const heading = HEADING.exec(line);
    const numbered = SLIDE.exec(line);
    const note = slide ? NOTES.exec(line) : null;
    if (heading || numbered || note || !line.trim()) closeBlock();
    if (heading && topOnly && heading[1].length === 1) title = tidy(heading[2]);
    else if (heading || numbered)
      open(heading ? (SLIDE.exec(heading[2])?.[1] ?? heading[2]) : numbered[1]);
    else if (note) {
      talking = true;
      if (note[1].trim()) addNote(tidy(note[1]));
    } else if (!line.trim()) talking = false;
    else if (talking) addNote(tidy(line));
    else block.push(line);
  }
  closeBlock();
  const kept = slides.filter((s) => s.title || s.bullets.length);
  if (!title && kept.length > 1 && !kept[0].bullets.length && !kept[0].notes)
    title = kept.shift().title;
  return { title, slides: kept.flatMap(divide) };
}

/** A slide with too many points becomes two or more, each a size people read. */
function divide(slide) {
  if (slide.bullets.length <= MAX_BULLETS + 1) return [slide];
  const parts = Math.ceil(slide.bullets.length / MAX_BULLETS);
  const size = Math.ceil(slide.bullets.length / parts);
  return Array.from({ length: parts }, (_x, i) => ({
    title: slide.title ? `${slide.title} (${i + 1})` : "",
    bullets: slide.bullets.slice(i * size, (i + 1) * size),
    ...(i === 0 && slide.notes ? { notes: slide.notes } : {}),
  }));
}

/** A plan as text the owner can correct and hand back. */
function toText({ title, slides }) {
  const out = title ? [`# ${title}`, ""] : [];
  for (const slide of slides) {
    out.push(`## ${slide.title || "Untitled"}`);
    for (const bullet of slide.bullets) {
      const lead = /^ */.exec(bullet)[0];
      out.push(`${lead}- ${bullet.trim()}`);
    }
    if (slide.notes) out.push(`Notes: ${slide.notes.replace(/\n+/g, " ")}`);
    out.push("");
  }
  return out.join("\n").trim();
}

module.exports = { parseOutline, toText, sentences };
