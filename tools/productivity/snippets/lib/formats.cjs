// FRIDAY · tools/productivity/snippets · lib/formats
//
// What other snippet apps export, turned into rows of this library. Raycast: a JSON list of { name, text, keyword }
// or of quick links { name, link }. espanso: the match list its YAML holds, for the parts that are plain text, dates,
// the clipboard and forms. A match that runs a shell command or a script, or that shows a picture, is left out with
// the reason; nothing from the file is ever run.
const STRFTIME = {
  Y: "yyyy",
  y: "yy",
  m: "MM",
  d: "dd",
  e: "d",
  B: "MMMM",
  b: "MMM",
  h: "MMM",
  A: "EEEE",
  a: "EEE",
  H: "HH",
  I: "hh",
  M: "mm",
  S: "ss",
  p: "a",
  F: "yyyy-MM-dd",
  T: "HH:mm:ss",
  R: "HH:mm",
  D: "MM/dd/yy",
  v: "d-MMM-yyyy",
};

/** "%d %B at %H:%M" -> "dd MMMM 'at' HH:mm", or null when it uses a code this library does not have. */
function fromStrftime(text) {
  let out = "";
  for (const m of String(text).matchAll(/%(-?)(.)|([A-Za-z]+)|('+)|([^%A-Za-z']+)|(%)$/gs)) {
    if (m[2] === "%") out += "%";
    else if (m[2]) {
      const one = STRFTIME[m[2]];
      if (!one) return null;
      out += m[1] && /^(MM|dd|HH|hh)$/.test(one) ? one[0] : one;
    } else if (m[3]) out += `'${m[3]}'`;
    else if (m[4]) out += "''".repeat(m[4].length);
    else if (m[6]) return null;
    else out += m[5];
  }
  return out;
}

/** espanso's offset in seconds as "+2d", "+90m"; null when it is no whole minute. */
function fromSeconds(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n % 60) return null;
  if (!n) return "";
  const sign = n < 0 ? "-" : "+";
  const abs = Math.abs(n);
  return abs % 86400 === 0 ? `${sign}${abs / 86400}d` : `${sign}${abs / 60}m`;
}

const NAME = /^[\p{L}\p{N}_ .-]{1,60}$/u;

function variable(row) {
  const params = row && typeof row.params === "object" && row.params ? row.params : {};
  switch (String(row && row.type)) {
    case "date": {
      const format = fromStrftime(params.format || "%d/%m/%Y");
      const offset = params.offset === undefined ? "" : fromSeconds(params.offset);
      if (format === null || offset === null || /[{}]/.test(format))
        return { skip: "a date format FRIDAY does not have" };
      return { text: `{date:${offset ? `${offset} ` : ""}${format}}` };
    }
    case "clipboard":
      return { text: "{clipboard}" };
    case "echo":
      return { text: String(params.echo ?? "") };
    case "form":
      return { form: true };
    case "shell":
    case "script":
      return { skip: `it runs a ${row.type}, which FRIDAY does not import` };
    default:
      return { skip: `it uses the variable type “${String(row && row.type).slice(0, 30)}”` };
  }
}

const layout = (text, fields) =>
  String(text).replace(/\[\[\s*([^\]]+?)\s*\]\]/g, (whole, name) => {
    if (!NAME.test(name)) return whole;
    const spec = fields && typeof fields === "object" ? fields[name] : null;
    const first = spec && typeof spec.default === "string" ? `=${spec.default}` : "";
    return `{field:${name}${/[{}|]/.test(first) ? "" : first}}`;
  });

function espansoRows(matches, globalVars = []) {
  const rows = [];
  const skipped = [];
  for (const match of matches) {
    if (!match || typeof match !== "object" || Array.isArray(match)) continue;
    const triggers = Array.isArray(match.triggers) ? match.triggers : [match.trigger];
    const keyword = String(triggers.find((t) => typeof t === "string" && t.trim()) || "").trim();
    const label = typeof match.label === "string" ? match.label.trim() : "";
    const name = (label || keyword.replace(/^[:;/\\,.]+/, "") || keyword).slice(0, 80);
    const skip = (reason) => skipped.push({ name: name || "(no trigger)", reason });
    if (match.regex) skip("it uses a pattern as its trigger");
    else if (match.image_path) skip("it is a picture");
    else if (!name) skip("it has no trigger");
    else {
      const vars = new Map();
      for (const row of [...globalVars, ...(Array.isArray(match.vars) ? match.vars : [])])
        if (row && row.name) vars.set(String(row.name), row);
      let text = match.replace ?? match.markdown ?? match.html;
      if (match.form !== undefined) text = layout(match.form, match.form_fields);
      if (typeof text !== "string" || !text) {
        skip("it has no text");
        continue;
      }
      let why = "";
      text = text.replace(/\{\{\s*([\w-]+)(?:\.([\w -]+))?\s*\}\}/g, (whole, id, part) => {
        const row = vars.get(id);
        if (!row) return whole;
        const got = variable(row);
        if (got.skip) why ||= got.skip;
        if (got.form) return part ? `{field:${part.trim()}}` : (why ||= "its form has no field");
        return got.text ?? "";
      });
      if (why) skip(why);
      else rows.push({ name, keyword, text: text.replace(/\$\|\$/g, "{cursor}") });
    }
  }
  return { rows, skipped };
}

/** `{ snippets, links, skipped }` from a Raycast export (a list, or our own { snippets, links }). */
function raycastRows(data) {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? [
          ...(Array.isArray(data.snippets) ? data.snippets : []),
          ...(Array.isArray(data.links) ? data.links : []),
          ...(Array.isArray(data.quicklinks) ? data.quicklinks : []),
        ]
      : [];
  const snippets = [];
  const links = [];
  const skipped = [];
  for (const row of list.slice(0, 5000)) {
    if (!row || typeof row !== "object") continue;
    const name = String(row.name || row.keyword || "")
      .trim()
      .slice(0, 80);
    const keyword = String(row.keyword || "").trim();
    const link = row.link ?? row.url;
    if (!name) skipped.push({ name: "(no name)", reason: "it has no name" });
    else if (typeof row.text === "string" && row.text)
      snippets.push({
        name,
        keyword,
        text: row.text,
        ...(row.kind === "prompt"
          ? { kind: "prompt", category: row.category, about: row.about, material: row.material }
          : {}),
      });
    else if (typeof link === "string" && link) links.push({ name, keyword, url: link });
    else skipped.push({ name, reason: "it has neither a text nor a link" });
  }
  return { snippets, links, skipped };
}

module.exports = { espansoRows, raycastRows, fromStrftime, fromSeconds };
