// FRIDAY · tools/data/mutual-funds · lib/schemes
//
// The AMFI daily list as rows, and finding the scheme a person means in it. The list is read by its header names (its
// columns have changed before). A fund has up to four or more schemes: direct or regular plan, growth or IDCW option.
// Names are compared as people say them ("ppfas", "smallcap", "एसबीआई"), and a tie is asked about, never guessed.
const { dayOf, daysBetween } = require("../../../math/math-units/lib/days.cjs");

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** A scheme whose last NAV is older than this many days than the newest one is closed or merged. */
const CLOSED_AFTER_DAYS = 20;

/** "24-Dec-2026" or "24-12-2026" as a day. */
function dayIn(text) {
  const m = /^(\d{1,2})-([A-Za-z]{3}|\d{1,2})-(\d{4})$/.exec(String(text || "").trim());
  if (!m) return null;
  const month = /^\d/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].toLowerCase()) + 1;
  return month ? dayOf(Number(m[3]), month, Number(m[1])) : null;
}

/** Without the words that belong to a fund's own name: a Dividend Yield fund is no payout option. */
const ownWords = (text) =>
  String(text || "")
    .replace(/\bdividend\s+(?:yield|leaders|opportunities)\b|\bstable\s+dividend\b/gi, " ")
    .replace(/\bregular\s+(?:savings|saver|income)\b/gi, " ");
const planIn = (name) => {
  const text = ownWords(name);
  return /\bdirect\b/i.test(text) ? "direct" : /\bregular\b/i.test(text) ? "regular" : null;
};
const optionIn = (name) => {
  const text = ownWords(name);
  return /\b(?:idcw|dividend|income distribution|payout|re-?investment)\b/i.test(text)
    ? "idcw"
    : /\bbonus\b/i.test(text)
      ? "bonus"
      : /\b(?:growth|cumulative)\b/i.test(text)
        ? "growth"
        : null;
};
const PART = /\b(?:direct|regular|growth|idcw|dividend|payout|re-?investment|bonus|cumulative)\b/i;

/** A full scheme name split into the fund, its older name, the plan and the option. */
function readName(name, planText = "", optionText = "") {
  let text = String(name || "")
    .replace(/\s+/g, " ")
    .trim();
  let was = null;
  text = text.replace(
    /\s*\((?:erstwhile|formerly(?: known as)?|earlier(?: known as)?)\s+([^)]*)\)/i,
    (_m, older) => {
      was = older.trim();
      return "";
    },
  );
  const pieces = text.split(/\s+-\s*|\s*-\s+/);
  const kept = pieces.filter((piece, index) => index === 0 || !PART.test(piece));
  const rest = pieces.filter((piece, index) => index > 0 && PART.test(piece)).join(" ");
  return {
    fund: kept.join(" - ") || text,
    was,
    plan: planIn(planText) || planIn(rest) || planIn(text),
    option: optionIn(optionText) || optionIn(rest) || optionIn(text),
  };
}

/** The columns by what they are called; the scheme code, name, NAV and date must be there. */
function columnsOf(header) {
  const names = header.split(";").map((name) => name.trim().toLowerCase());
  const at = (test) => names.findIndex((name) => test.test(name));
  const columns = {
    code: at(/scheme code/),
    isin: at(/isin.*growth/),
    isinReinvest: at(/isin.*reinvest/),
    name: at(/scheme name/),
    plan: at(/^plan$/),
    option: at(/^option$/),
    nav: at(/net asset value|^nav$/),
    date: at(/^date$/),
  };
  return [columns.code, columns.name, columns.nav, columns.date].every((index) => index >= 0)
    ? columns
    : null;
}

/** Every scheme with a usable NAV: `{ rows, date }`, `date` being the newest day, or null when it is no such list. */
function parseNavAll(text) {
  const rows = [];
  let columns = null;
  let category = "";
  let house = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.includes(";")) {
      const group = /^(?:open|close|interval)\w*\s+(?:ended|fund)[^(]*\((.*)\)$/i.exec(line);
      if (group) category = group[1].trim();
      else house = line;
      continue;
    }
    if (/^scheme code;/i.test(line)) {
      columns = columnsOf(line);
      continue;
    }
    if (!columns) continue;
    const cells = line.split(";").map((cell) => cell.trim());
    const cell = (key) => (columns[key] >= 0 ? cells[columns[key]] || "" : "");
    const nav = Number(cell("nav"));
    const date = dayIn(cell("date"));
    if (!/^\d+$/.test(cell("code")) || !(nav > 0) || !date) continue;
    const isins = [cell("isin"), cell("isinReinvest")].filter((id) => /^INF/i.test(id));
    rows.push({
      code: Number(cell("code")),
      ...readName(cell("name"), cell("plan"), cell("option")),
      variant: cell("option"),
      category,
      house,
      isins,
      nav,
      date,
    });
  }
  if (!rows.length) return null;
  const date = rows.reduce((last, row) => (row.date > last ? row.date : last), "");
  for (const row of rows) row.closed = daysBetween(row.date, date) > CLOSED_AFTER_DAYS;
  return { rows, date };
}

/* ------------------------------------------------------------ names as people say them */

const SAID = [
  [/ppfas/g, "parag parikh"],
  [/\babsl\b/g, "aditya birla sun life"],
  [/\bicici pru\b/g, "icici prudential"],
  [/\b(small|mid|large|multi|flexi)cap/g, "$1 cap"],
  [/blue chip/g, "bluechip"],
  [/एसबीआई/g, "sbi"],
  [/एचडीएफसी/g, "hdfc"],
  [/आईसीआईसीआई/g, "icici"],
  [/एक्सिस/g, "axis"],
  [/कोटक/g, "kotak"],
  [/निप्पॉन|निप्पोन/g, "nippon"],
  [/क्वांट/g, "quant"],
  [/टाटा/g, "tata"],
  [/यूटीआई/g, "uti"],
  [/मिराए|मिरै/g, "mirae"],
  [/पराग पार(?:ि|ी)ख/g, "parag parikh"],
  [/निफ्टी/g, "nifty"],
  [/स्म(?:ॉ|ा)ल/g, "small"],
  [/मिड/g, "mid"],
  [/ल(?:ा|ॉ)र्ज/g, "large"],
  [/फ्लेक्सी/g, "flexi"],
  [/मल्टी/g, "multi"],
  [/कैप/g, "cap"],
  [/इंडेक्स/g, "index"],
  [/लिक्विड/g, "liquid"],
  [/डायरेक्ट/g, "direct"],
  [/रेगुलर/g, "regular"],
  [/ग्रोथ/g, "growth"],
  [/डिविडेंड|डिविडेन्ड/g, "dividend"],
  [/यील्ड/g, "yield"],
  [/म्यूचुअल|फंड/g, " "],
  // Here the word is part of a fund's own name, not an option or a plan: it is kept as one word with the next.
  [/\bdividend\s+(yield|leaders|opportunities)\b/g, "dividend$1"],
  [/\bregular\s+(savings|saver|income)\b/g, "regular$1"],
];
const SMALL = new Set(
  "a an the of and in my fund funds mf mutual scheme schemes plan option direct regular growth idcw dividend payout reinvestment".split(
    " ",
  ),
);

function wordsOf(text) {
  let said = String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ");
  for (const [from, to] of SAID) said = said.replace(from, to);
  return said.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word && !SMALL.has(word));
}

/** The words of a search for a service that reads names as they are written. */
const written = (text) =>
  wordsOf(text)
    .map((word) => word.replace(/^(dividend|regular)(?=[a-z]{3})/, "$1 "))
    .join(" ");

/** The plan and option the words themselves ask for ("... direct growth"). */
function askedFor(text) {
  let said = String(text || "").toLowerCase();
  for (const [from, to] of SAID) said = said.replace(from, to);
  return { plan: planIn(said), option: optionIn(said) };
}

/**
 * Rows whose fund says every word; `extra` counts the words of the name that were not said (0 is the exact name),
 * and a word that is only the beginning of a word of the name ("quant" in Quantum) counts half more.
 */
function named(rows, text) {
  const tryWords = (wanted) => {
    if (!wanted.length) return [];
    const seen = new Map();
    const hits = [];
    for (const row of rows) {
      const key = `${row.fund}|${row.was || ""}`;
      if (!seen.has(key)) {
        const extras = [row.fund, row.was]
          .filter(Boolean)
          .map((name) => wordsOf(name))
          .filter((have) =>
            wanted.every((word) =>
              have.some((w) => w === word || (word.length >= 3 && w.startsWith(word))),
            ),
          )
          .map(
            (have) =>
              Math.max(0, have.length - wanted.length) +
              (wanted.every((word) => have.includes(word)) ? 0 : 0.5),
          );
        seen.set(key, extras.length ? Math.min(...extras) : null);
      }
      const extra = seen.get(key);
      if (extra !== null) hits.push({ row, extra });
    }
    return hits;
  };
  const wanted = wordsOf(text);
  let hits = tryWords(wanted);
  // "Nippon India Growth Fund": growth is in the name of the fund itself, so those funds are meant.
  if (/\bgrowth\s+fund\b/i.test(text) && !hits.some((hit) => hit.extra === 0)) {
    const own = hits.filter(({ row }) => /\bgrowth\s+[a-z]/i.test(row.fund));
    if (own.length) hits = own;
  }
  // The "bluechip" funds were renamed to "large cap".
  return hits.length || !wanted.includes("bluechip")
    ? hits
    : tryWords(wanted.flatMap((word) => (word === "bluechip" ? ["large", "cap"] : [word])));
}

const OPTION_WORD = { growth: "Growth", idcw: "IDCW", bonus: "Bonus" };
function labelOf(row) {
  const plan = row.plan ? `${row.plan === "direct" ? "Direct" : "Regular"} plan` : "";
  const option =
    row.option === "idcw" && row.variant ? row.variant : OPTION_WORD[row.option] || row.variant;
  return [row.fund, plan, option].filter(Boolean).join(", ");
}

module.exports = { parseNavAll, readName, dayIn, wordsOf, askedFor, written, named, labelOf };
