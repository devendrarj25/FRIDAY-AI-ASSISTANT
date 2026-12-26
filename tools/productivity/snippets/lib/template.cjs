// FRIDAY · tools/productivity/snippets · lib/template
//
// Fills the placeholders of a snippet: {date}, {time}, {datetime}, {day} (with format and offset), {clipboard},
// {uuid}, {field:name}, {calculator:2*3}, and the same things in Raycast's spelling ({date offset="+2d"},
// {argument name="x" default="y"}, {snippet name="x"}, modifiers after "|"). A pure function: the clock, the clipboard and
// the id come in. What a placeholder puts in is never read again as a template, and braces that are no placeholder
// (code, JSON) stay as they are.
const { evaluate } = require("../../../math/math-units/lib/expr.cjs");

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const two = (n) => String(n).padStart(2, "0");
const FORMATS = { date: "dd/MM/yyyy", time: "HH:mm", datetime: "dd/MM/yyyy HH:mm", day: "EEEE" };
const HEAD =
  /^(date|time|datetime|day|clipboard|uuid|field|argument|calculator|calc|snippet|cursor|[Qq]uery|selection|browser-tab)(?=$|[\s:|])/;

/**
 * "dd/mm/yyyy" and "DD/MM/YYYY" are how people write a date; to a formatter "mm" is minutes and "DD" is nothing. An
 * "mm" beside a day or a year is the month, and so is one in a pattern that has no hour.
 */
function asMeant(pattern) {
  return pattern
    .split(/('[^']*')/)
    .map((part, i) => {
      if (i % 2) return part;
      const text = part
        .replace(/Y{2,4}/g, (y) => y.toLowerCase())
        .replace(/D{1,2}/g, (d) => d.toLowerCase())
        .replace(/(d[^A-Za-z:]{1,3})mm?(?=[^A-Za-z:]{1,3}y)/g, (m) => m.replace(/m/g, "M"))
        .replace(/(y[^A-Za-z:]{1,3})mm?(?=[^A-Za-z:]{1,3}d)/g, (m) => m.replace(/m/g, "M"));
      return /[hHs]/.test(pattern) || !/[dy]/.test(text) ? text : text.replace(/m/g, "M");
    })
    .join("");
}

function formatDate(at, wanted) {
  const pattern = asMeant(String(wanted));
  const d = new Date(at);
  const hour = d.getHours() % 12 || 12;
  const parts = {
    yyyy: d.getFullYear(),
    yy: two(d.getFullYear() % 100),
    MMMM: MONTHS[d.getMonth()],
    MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: two(d.getMonth() + 1),
    M: d.getMonth() + 1,
    dd: two(d.getDate()),
    d: d.getDate(),
    EEEE: DAYS[d.getDay()],
    EEE: DAYS[d.getDay()].slice(0, 3),
    HH: two(d.getHours()),
    H: d.getHours(),
    hh: two(hour),
    h: hour,
    mm: two(d.getMinutes()),
    m: d.getMinutes(),
    ss: two(d.getSeconds()),
    a: d.getHours() < 12 ? "am" : "pm",
  };
  return pattern.replace(
    /'([^']*)'|yyyy|yy|M{1,4}|dd?|EEEE|E{1,3}|HH?|hh?|mm?|ss|a/g,
    (token, quoted) => (quoted !== undefined ? quoted || "'" : String(parts[token] ?? parts.EEE)),
  );
}

/** "+2y +5M", "-3d": m minutes, h hours, d days, w weeks, M months, y years. Null when it cannot be read. */
function shift(at, offset) {
  const text = String(offset).trim();
  if (!/^(?:[+-]?\d{1,5}[mhdwMy]\s*)+$/.test(text)) return null;
  const d = new Date(at);
  for (const [, sign, n, unit] of text.matchAll(/([+-]?)(\d+)([mhdwMy])/g)) {
    const by = Number(n) * (sign === "-" ? -1 : 1);
    if (unit === "m") d.setMinutes(d.getMinutes() + by);
    else if (unit === "h") d.setHours(d.getHours() + by);
    else if (unit === "d") d.setDate(d.getDate() + by);
    else if (unit === "w") d.setDate(d.getDate() + by * 7);
    else {
      // The last day of a shorter month, never a day of the next one (31 Jan + 1 month is 28 Feb).
      const day = d.getDate();
      d.setDate(1);
      if (unit === "M") d.setMonth(d.getMonth() + by);
      else d.setFullYear(d.getFullYear() + by);
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    }
  }
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

const MODIFIERS = {
  uppercase: (t) => t.toUpperCase(),
  lowercase: (t) => t.toLowerCase(),
  trim: (t) => t.trim(),
  "percent-encode": (t) => encodeURIComponent(t),
  "json-stringify": (t) => JSON.stringify(t),
  raw: (t) => t,
};

/** The most text and placeholders one expansion may make: snippets that name each other grow by multiplying. */
const MAX_TEXT = 1_000_000;
const MAX_FILLED = 20_000;

/** The matching "}" of the "{" at `from`, or -1. */
function closing(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}" && (depth -= 1) === 0) return i;
  }
  return -1;
}

const options = (rest) => {
  const out = {};
  for (const m of rest.matchAll(/([a-z]+)=(?:"([^"]*)"|“([^”]*)”|'([^']*)'|(\S+))/g))
    out[m[1]] = m[2] ?? m[3] ?? m[4] ?? m[5];
  return out;
};

/** The field names a template asks for, with the ones that have a default. */
const fieldsOf = (text) => expand(text, { now: 0, dry: true }).fields;

/**
 * `expand(text, { now, clipboard(), uuid(), fields, query, snippet(name), encode })` ->
 * `{ text, missing:[field], fields:[{name, default?, options?}], problems:[text], used:[head] }`.
 */
function expand(template, ctx) {
  const out = { missing: [], fields: [], problems: [], used: [] };
  const seen = new Map();
  let filled = 0;
  let size = 0;
  const note = (list, value) => {
    if (!list.includes(value)) list.push(value);
  };
  const given = new Map(
    Object.entries(ctx.fields || {}).map(([k, v]) => [k.trim().toLowerCase(), String(v)]),
  );
  const field = (name, fallback, choices) => {
    const key = name.trim().toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, true);
      out.fields.push({
        name: name.trim(),
        ...(fallback !== undefined ? { default: fallback } : {}),
        ...(choices ? { options: choices } : {}),
      });
    }
    if (given.has(key)) return given.get(key);
    if (fallback !== undefined) return fallback;
    note(out.missing, name.trim());
    return "";
  };

  function one(inner, depth) {
    const word = HEAD.exec(inner)[1];
    const head = word.toLowerCase();
    let rest = inner.slice(word.length);
    // Modifiers come last: "{clipboard | trim | uppercase}".
    const mods = [];
    for (;;) {
      const m = /\|\s*(uppercase|lowercase|trim|percent-encode|json-stringify|raw)\s*$/.exec(rest);
      if (!m) break;
      mods.unshift(m[1]);
      rest = rest.slice(0, m.index);
    }
    const colon = rest.startsWith(":") ? rest.slice(1).trim() : null;
    const opts = colon === null ? options(rest) : {};
    note(out.used, head);
    let value = "";
    if (head in FORMATS) {
      // {date:yyyy-MM-dd}, {date:+2d}, {date:+2d dd MMM}
      let offset = opts.offset;
      let format = opts.format;
      if (colon) {
        const m = /^((?:[+-]\d+[mhdwMy]\s*)+)?(.*)$/s.exec(colon);
        offset = m[1];
        format = m[2].trim() || undefined;
      }
      const at = offset ? shift(ctx.now, offset) : ctx.now;
      if (at === null) note(out.problems, `the offset “${offset}” in {${inner}}`);
      else value = formatDate(at, format || FORMATS[head]);
    } else if (head === "clipboard") {
      if (opts.offset && opts.offset !== "0") note(out.problems, "an older clipboard entry");
      else if (!ctx.dry) value = String(ctx.clipboard() ?? "");
    } else if (head === "uuid") value = ctx.dry ? "" : ctx.uuid();
    else if (head === "field") {
      const m = /^([^=]+)(?:=([\s\S]*))?$/.exec(colon ?? opts.name ?? "");
      if (!m) note(out.problems, "a field without a name");
      else value = field(m[1], m[2] ?? opts.default);
    } else if (head === "argument") {
      const choices = opts.options
        ? opts.options
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean)
        : undefined;
      value = field(opts.name || "text", opts.default, choices);
    } else if (head === "query") value = ctx.query == null ? field("query") : String(ctx.query);
    else if (head === "calculator" || head === "calc") {
      const sum = render(colon ?? rest.trim(), depth + 1);
      if (!ctx.dry && !out.missing.length) {
        try {
          const n = evaluate(sum);
          value = String(Math.round(n * 1e10) / 1e10);
        } catch {
          note(out.problems, `the sum “${sum}”`);
        }
      }
    } else if (head === "snippet") {
      const name = opts.name || colon || "";
      const text = ctx.snippet ? ctx.snippet(name) : null;
      if (depth >= 3) note(out.problems, "snippets inside each other more than 3 deep");
      else if (text == null) {
        if (!ctx.dry) note(out.problems, `the snippet “${name}”, which is not saved`);
      } else value = render(text, depth + 1);
    } else if (head !== "cursor") note(out.problems, `{${head}}, which only works in another app`);
    for (const mod of mods) value = MODIFIERS[mod](value);
    return ctx.encode ? encodeURIComponent(value) : value;
  }

  function render(text, depth) {
    let done = "";
    let i = 0;
    while (i < text.length) {
      const at = text.indexOf("{", i);
      if (at < 0) break;
      const end = closing(text, at);
      // "{{name}}" is another template language's mark (a code snippet), so it stays whole.
      if (end > 0 && text[at + 1] === "{") {
        done += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      const inner = end > 0 ? text.slice(at + 1, end) : "";
      if (end < 0 || !HEAD.test(inner)) {
        done += text.slice(i, at + 1);
        i = at + 1;
        continue;
      }
      const value = (filled += 1) > MAX_FILLED || size > MAX_TEXT ? "" : one(inner, depth);
      size += value.length;
      if (filled > MAX_FILLED || size > MAX_TEXT) {
        note(out.problems, "it grows too large to fill");
        return "";
      }
      done += text.slice(i, at) + value;
      i = end + 1;
    }
    return done + text.slice(i);
  }

  out.text = render(String(template), 0);
  return out;
}

/**
 * `expand` for a clipboard that answers later (Electron's `readText` is a promise): it is read once, and only when the
 * template or a snippet inside it has a {clipboard}.
 */
async function expandAsync(template, ctx) {
  const asks = expand(template, { ...ctx, dry: true }).used.includes("clipboard");
  const copied = asks ? String((await ctx.clipboard()) ?? "") : "";
  return expand(template, { ...ctx, clipboard: () => copied });
}

module.exports = { expand, expandAsync, fieldsOf, formatDate, shift };
