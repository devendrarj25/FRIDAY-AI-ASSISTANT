// FRIDAY · tools/knowledge/papers · lib/cite
//
// Citations made on this PC from a paper's facts: APA 7, MLA 9 and BibTeX. A work is
// `{ title, authors: [{ given, family }] | [{ name }], year, type, venue, volume, issue, pages, publisher, doi, arxivId, url }`.
// What is not known is left out, never guessed.

/** Family-name particles that belong to the last name ("Ludwig van Beethoven" → "van Beethoven"). */
const PARTICLE = /^(?:van|von|der|den|de|del|della|di|da|dos|du|la|le|bin|ibn|al|el|ter|ten)$/i;

/** "Aidan N. Gomez" → { given: "Aidan N.", family: "Gomez" }; a single word is a family name. */
function splitName(name) {
  const words = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return { given: "", family: words[0] || "" };
  let suffix = "";
  if (words.length > 2 && /^(?:jr|sr|ii|iii|iv)\.?$/i.test(words[words.length - 1]))
    suffix = ` ${words.pop()}`;
  let at = words.length - 1;
  while (at > 1 && PARTICLE.test(words[at - 1])) at -= 1;
  return { given: words.slice(0, at).join(" "), family: words.slice(at).join(" ") + suffix };
}

/** "Jean-Pierre Q." → "J.-P. Q." */
const initials = (given) =>
  String(given || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) =>
      word
        .split("-")
        .filter(Boolean)
        .map((part) => `${[...part][0].toUpperCase()}.`)
        .join("-"),
    )
    .join(" ");

const stop = (text) => (/[.?!]$/.test(text) ? text : `${text}.`);
const doiUrl = (work) =>
  work.doi
    ? `https://doi.org/${work.doi}`
    : work.arxivId
      ? `https://doi.org/10.48550/arXiv.${work.arxivId}`
      : work.url || "";

function apa(work) {
  const people = (work.authors || []).filter((one) => one.family || one.name);
  const named = people.map((one) =>
    one.name && !one.family
      ? one.name
      : [one.family, initials(one.given)].filter(Boolean).join(", "),
  );
  const who =
    named.length > 20
      ? `${named.slice(0, 19).join(", ")}, . . . ${named[named.length - 1]}`
      : named.length > 1
        ? `${named.slice(0, -1).join(", ")}, & ${named[named.length - 1]}`
        : named[0] || "";
  const year = `(${work.year || "n.d."}).`;
  const place = work.venue || "";
  const numbers = [
    place,
    work.volume
      ? `${work.volume}${work.issue ? `(${work.issue})` : ""}`
      : work.issue
        ? `(${work.issue})`
        : "",
    work.pages ? String(work.pages).replace(/(\d)-(?=\d)/g, "$1–") : "",
  ]
    .filter(Boolean)
    .join(", ");
  const source =
    work.arxivId && !place
      ? "arXiv."
      : work.type === "book-chapter" && place
        ? `In ${stop(`${place}${work.pages ? ` (pp. ${String(work.pages).replace(/(\d)-(?=\d)/g, "$1–")})` : ""}`)}${work.publisher ? ` ${stop(work.publisher)}` : ""}`
        : numbers
          ? stop(numbers)
          : work.publisher
            ? stop(work.publisher)
            : "";
  const title =
    work.arxivId && !place ? `${work.title} (arXiv:${work.arxivId}).` : stop(work.title);
  return [who ? `${stop(who)} ${year} ${title}` : `${title} ${year}`, source, doiUrl(work)]
    .filter(Boolean)
    .join(" ");
}

function mla(work) {
  const people = (work.authors || []).filter((one) => one.family || one.name);
  const first = people[0];
  const inverted = first
    ? first.family
      ? [first.family, first.given].filter(Boolean).join(", ")
      : first.name
    : "";
  const second = people[1]
    ? people[1].family
      ? [people[1].given, people[1].family].filter(Boolean).join(" ")
      : people[1].name
    : "";
  const who =
    people.length > 2
      ? `${inverted}, et al.`
      : people.length === 2
        ? `${inverted}, and ${second}.`
        : stop(inverted);
  const whole = work.type === "book" || work.type === "monograph";
  const title = whole ? stop(work.title) : `“${stop(work.title)}”`;
  const rest = [
    work.arxivId && !work.venue ? "arXiv" : work.venue,
    work.volume ? `vol. ${work.volume}` : "",
    work.issue ? `no. ${work.issue}` : "",
    whole || (!work.venue && !work.arxivId) ? work.publisher : "",
    work.year ? String(work.year) : "",
    work.pages ? `pp. ${String(work.pages).replace(/(\d)-(?=\d)/g, "$1–")}` : "",
    doiUrl(work),
  ]
    .filter(Boolean)
    .join(", ");
  return [first ? who : "", title, rest ? stop(rest) : ""].filter(Boolean).join(" ");
}

const ascii = (text) =>
  String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[øØ]/g, "o")
    .replace(/[łŁ]/g, "l")
    .replace(/[^A-Za-z0-9]/g, "");

/** The characters BibTeX and LaTeX read as commands. Letters of any script stay as they are (UTF-8). */
const TEX = {
  "\\": "\\textbackslash{}",
  "&": "\\&",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "{": "\\{",
  "}": "\\}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};
const tex = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\\&%$#_{}~^]/g, (char) => TEX[char]);

const SMALL = new Set([
  "the",
  "and",
  "for",
  "are",
  "with",
  "from",
  "into",
  "that",
  "this",
  "its",
  "does",
  "how",
]);

/** "vaswani2017attention": family name, year and the first real word of the title, in plain letters. */
function keyOf(work) {
  const one = (work.authors || [])[0] || {};
  const family = ascii(
    one.family ||
      String(one.name || "")
        .split(/\s+/)
        .pop(),
  ).toLowerCase();
  const word =
    String(work.title || "")
      .split(/[^\p{L}\p{N}]+/u)
      .map((part) => ascii(part).toLowerCase())
      .find((part) => part.length > 2 && /[a-z]/.test(part) && !SMALL.has(part)) || "";
  return `${family || "anon"}${work.year || ""}${word}`;
}

const KINDS = {
  "journal-article": "article",
  "article-journal": "article",
  "proceedings-article": "inproceedings",
  "paper-conference": "inproceedings",
  "book-chapter": "incollection",
  chapter: "incollection",
  book: "book",
  monograph: "book",
  "edited-book": "book",
  dissertation: "phdthesis",
  thesis: "phdthesis",
  report: "techreport",
};

function bibtex(work, key = keyOf(work)) {
  const kind = KINDS[work.type] || "misc";
  const authors = (work.authors || [])
    .map((one) =>
      one.family
        ? [tex(one.family), tex(one.given)].filter(Boolean).join(", ")
        : `{${tex(one.name)}}`,
    )
    .join(" and ");
  const place = { article: "journal", inproceedings: "booktitle", incollection: "booktitle" }[kind];
  const printer = { phdthesis: "school", techreport: "institution" }[kind] || "publisher";
  const fields = [
    ["title", work.title ? `{${tex(work.title)}}` : ""],
    ["author", authors],
    [place || "howpublished", work.venue ? tex(work.venue) : ""],
    ["year", work.year || ""],
    ["volume", tex(work.volume)],
    ["number", tex(work.issue)],
    ["pages", tex(work.pages).replace(/(\d)\s*[-–]+\s*(?=\d)/g, "$1--")],
    [printer, kind === "article" ? "" : tex(work.publisher)],
    ["eprint", work.arxivId || ""],
    ["archivePrefix", work.arxivId ? "arXiv" : ""],
    ["primaryClass", work.arxivId ? work.category || "" : ""],
    ["doi", work.doi || ""],
    ["url", work.doi ? "" : work.url || ""],
  ].filter(([, value]) => value);
  return `@${kind}{${key},\n${fields.map(([name, value]) => `  ${name} = {${value}},`).join("\n")}\n}`;
}

module.exports = { apa, mla, bibtex, keyOf, splitName };
