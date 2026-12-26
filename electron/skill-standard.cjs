// FRIDAY · the open SKILL.md format: read it, write it, open it a part at a time.
//
// A skill in the open standard is a folder whose SKILL.md starts with front matter (name, description, and optionally
// license, compatibility, metadata, allowed-tools), then the instructions, with scripts/, references/ and assets/ beside
// it (https://agentskills.io/specification.md). This module knows only the text: it runs nothing, reads no disk and trusts
// nothing the file says. `allowed-tools` is a wish the owner can read; no permission ever follows from it.

const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const MAX_TEXT = 256 * 1024;
/** What the standard advises for the whole body, and what one turn gets of it unless the caller says otherwise. */
const ADVISED_TOKENS = 5000;
const TURN_TOKENS = 2500;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A close, cheap count: four plain characters a token, and fewer for the scripts a tokenizer splits finely. */
function tokensOf(text) {
  const value = String(text ?? "");
  const other = (value.match(/[^\u0000-\u007f]/g) || []).length;
  return Math.ceil((value.length - other) / 4 + other / 1.5);
}

/* ------------------------------------------------------------------ front matter */

const indentOf = (line) => /^ */.exec(line)[0].length;
const isBlank = (line) => !line.trim() || /^\s*#/.test(line);

/** One plain, quoted or `[a, b]` value on a line. */
function scalar(raw) {
  const text = raw.trim();
  const double = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(text);
  if (double) {
    try {
      return JSON.parse(`"${double[1]}"`);
    } catch {
      return double[1];
    }
  }
  const single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(text);
  if (single) return single[1].replace(/''/g, "'");
  const plain = text.replace(/\s+#.*$/, "");
  const list = /^\[(.*)\]$/.exec(plain);
  if (list)
    return (list[1].match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) || [])
      .map((item) => scalar(item))
      .filter((item) => item !== "");
  return plain;
}

/** A `>` or `|` block: `fold` joins its lines, and the indentation of the first line is taken off every line. */
function blockText(lines, fold) {
  const first = lines.find((line) => line.trim());
  const cut = first ? indentOf(first) : 0;
  const rows = lines.map((line) => line.slice(Math.min(cut, indentOf(line))).trimEnd());
  if (!fold) return rows.join("\n").trim();
  return rows
    .join("\n")
    .trim()
    .replace(/([^\n])\n(?!\n)/g, "$1 ")
    .replace(/\n\n/g, "\n");
}

/** The part of YAML that front matter uses: maps, lists, quoted, folded and literal text. Every leaf is text. */
function readMap(lines) {
  const out = {};
  const base = indentOf(lines.find((line) => !isBlank(line)) || "");
  for (let i = 0; i < lines.length; i += 1) {
    if (isBlank(lines[i])) continue;
    const pair = /^( *)("[^"]+"|'[^']+'|[^\s:#-][^:]*?):(?:\s+(.*)|\s*)$/.exec(lines[i]);
    if (!pair || pair[1].length !== base) continue;
    const key = pair[2].replace(/^["']|["']$/g, "").trim();
    const value = (pair[3] || "").trim();
    const under = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      const belongs =
        !next.trim() ||
        indentOf(next) > base ||
        (!value && /^\s*-\s/.test(next) && indentOf(next) === base);
      if (!belongs) break;
      under.push(next);
      i += 1;
    }
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    const block = /^([>|])[-+\d]*\s*(?:#.*)?$/.exec(value);
    const rows = under.filter((line) => !isBlank(line));
    if (block) out[key] = blockText(under, block[1] === ">");
    else if (value) {
      // A long value may go on, indented, on the next lines.
      const more = /^["'[]/.test(value) && scalar(value) !== value ? [] : rows;
      out[key] = scalar([value, ...more.map((line) => line.trim())].join(" "));
    } else if (rows.length && rows.every((line) => /^\s*-(?:\s|$)/.test(line)))
      out[key] = rows.map((line) => scalar(line.replace(/^\s*-\s*/, ""))).filter(Boolean);
    else if (rows.length && /^[^:]+:(?:\s|$)/.test(rows[0].trim())) out[key] = readMap(under);
    else out[key] = blockText(under, true);
  }
  return out;
}

/** `{ fields, body }` of a file that starts with front matter, or null. */
function frontMatter(text) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(
    String(text ?? "").replace(/^\uFEFF/, ""),
  );
  if (!match) return null;
  const lines = match[1].replace(/\t/g, "  ").split(/\r?\n/);
  return { fields: readMap(lines), body: match[2].replace(/\r\n/g, "\n") };
}

/* ------------------------------------------------------------------------- read */

const slugName = (value) =>
  String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME)
    .replace(/-+$/, "");

const asText = (value) =>
  Array.isArray(value)
    ? value.join(", ")
    : value && typeof value === "object"
      ? ""
      : String(value ?? "").trim();

/** `allowed-tools` is a space or comma separated line, or a list; `Bash(git:*)` stays one item. */
const toolNames = (value) =>
  (Array.isArray(value)
    ? value.map(String)
    : String(value ?? "").match(/[^\s,(]+(?:\([^)]*\))?/g) || []
  )
    .map((item) => item.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 60);

/** Comments nobody sees when the file is shown are not instructions. */
const visible = (body) => body.replace(/<!--[\s\S]*?-->/g, "").trim();

/**
 * A SKILL.md as data: `{ ok, errors, warnings, name, description, license, compatibility, metadata, allowedTools, body,
 * tokens }`. `fallbackName` (the folder) names a file that does not name itself.
 */
function parseSkillMd(text, { fallbackName = "" } = {}) {
  const errors = [];
  const warnings = [];
  const empty = {
    name: "",
    description: "",
    license: "",
    compatibility: "",
    metadata: {},
    allowedTools: [],
    body: "",
    tokens: 0,
  };
  const raw = String(text ?? "");
  if (!raw.trim()) return { ok: false, errors: ["The SKILL.md is empty."], warnings, ...empty };
  if (raw.length > MAX_TEXT)
    return {
      ok: false,
      errors: [`The SKILL.md is larger than ${MAX_TEXT / 1024} KB.`],
      warnings,
      ...empty,
    };
  const parsed = frontMatter(raw);
  if (!parsed)
    return {
      ok: false,
      errors: [
        "The SKILL.md has no front matter. It starts with a line ---, then name and description, then --- again.",
      ],
      warnings,
      ...empty,
    };
  const { fields } = parsed;
  const said = asText(fields.name);
  let name = said || slugName(fallbackName);
  if (!name) errors.push("The SKILL.md has no name.");
  else if (!said) warnings.push("It has no name of its own, so the folder's name is used.");
  if (name && (name.length > MAX_NAME || !NAME.test(name))) {
    const fixed = slugName(name) || slugName(fallbackName);
    if (fixed) warnings.push(`Its name "${name.slice(0, 80)}" is written as ${fixed}.`);
    else errors.push("Its name has no letters or digits FRIDAY can use as an id.");
    name = fixed;
  }
  let description = asText(fields.description).replace(/\s+/g, " ").trim();
  if (!description) errors.push("The SKILL.md has no description, so nothing says when to use it.");
  if (description.length > MAX_DESCRIPTION) {
    warnings.push(`Its description is longer than ${MAX_DESCRIPTION} characters and was cut.`);
    description = description.slice(0, MAX_DESCRIPTION);
  }
  const body = visible(parsed.body);
  if (!body) errors.push("The SKILL.md has no instructions below its front matter.");
  const tokens = tokensOf(body);
  if (tokens > ADVISED_TOKENS)
    warnings.push(`It is long (about ${tokens} tokens): FRIDAY opens it a part at a time.`);
  const metadata = Object.fromEntries(
    Object.entries(
      fields.metadata && typeof fields.metadata === "object" && !Array.isArray(fields.metadata)
        ? fields.metadata
        : {},
    )
      .slice(0, 40)
      .map(([key, value]) => [key, asText(value).slice(0, 500)]),
  );
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    name,
    description,
    license: asText(fields.license).slice(0, 200),
    compatibility: asText(fields.compatibility).slice(0, 500),
    metadata,
    allowedTools: toolNames(fields["allowed-tools"]),
    body,
    tokens,
  };
}

/* ------------------------------------------------------------------------ write */

const quoted = (value) => {
  const text = String(value).replace(/\s+/g, " ").trim();
  return /^[\p{L}\p{N}(][^:#"'`\\{}[\]]*$/u.test(text) &&
    !/^(?:true|false|null|yes|no|on|off|[\d.]+)$/i.test(text)
    ? text
    : JSON.stringify(text);
};

/** A SKILL.md from its parts. What it writes reads back the same. */
function writeSkillMd({ name, description, license, compatibility, metadata, allowedTools, body }) {
  const lines = ["---", `name: ${slugName(name) || "skill"}`];
  lines.push(`description: ${quoted(String(description || name || "").slice(0, MAX_DESCRIPTION))}`);
  if (license) lines.push(`license: ${quoted(license)}`);
  if (compatibility) lines.push(`compatibility: ${quoted(compatibility)}`);
  if (Array.isArray(allowedTools) && allowedTools.length)
    lines.push(`allowed-tools: ${quoted(allowedTools.join(" "))}`);
  const facts = Object.entries(metadata || {}).filter(([, value]) => String(value ?? "").trim());
  if (facts.length) {
    lines.push("metadata:");
    for (const [key, value] of facts)
      lines.push(`  ${/^[\w.-]+$/.test(key) ? key : JSON.stringify(key)}: ${quoted(value)}`);
  }
  return `${[...lines, "---", ""].join("\n")}\n${String(body || "")
    .replace(/\r\n/g, "\n")
    .trim()}\n`;
}

/* ----------------------------------------------------------------- a part at a time */

/** The body cut at its headings: `[{ title, level, text }]`; the first may have no title. Fenced code is left whole. */
function sectionsOf(body) {
  const out = [{ title: "", level: 0, lines: [] }];
  let fence = "";
  for (const line of String(body || "").split("\n")) {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    const head = fence || mark ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (head)
      out.push({
        title: head[2].replace(/[*_`]/g, "").trim(),
        level: head[1].length,
        lines: [line],
      });
    else out[out.length - 1].lines.push(line);
  }
  return out
    .map(({ title, level, lines }) => ({ title, level, text: lines.join("\n").trim() }))
    .filter((section) => section.text);
}

const wordsOf = (text) =>
  new Set(
    String(text || "")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]{3,}/gu) || [],
  );

/** `text` up to about `budget` tokens, ended at a paragraph or a line. */
function clip(text, budget) {
  if (tokensOf(text) <= budget) return text;
  const room = Math.max(200, Math.floor((text.length * budget) / tokensOf(text)));
  const head = text.slice(0, room);
  const at = Math.max(head.lastIndexOf("\n\n"), head.lastIndexOf("\n"));
  return `${(at > room / 2 ? head.slice(0, at) : head).trimEnd()}\n…`;
}

/**
 * What one turn gets of a method: all of it when it fits, else its opening and the sections the request speaks about, in
 * their own order, and the headings that were left out so one of them can be asked for.
 */
function openBody(body, { prompt = "", budget = TURN_TOKENS } = {}) {
  const text = String(body || "");
  const tokens = tokensOf(text);
  if (tokens <= budget) return { text, tokens, cut: false, left: [] };
  const sections = sectionsOf(text);
  const top = Math.min(...sections.filter((s) => s.level > 1).map((s) => s.level), 7);
  // Sections below the main level stay with the one they belong to.
  const groups = [];
  for (const section of sections) {
    if (groups.length && section.level > top)
      groups[groups.length - 1].text += `\n\n${section.text}`;
    else groups.push({ ...section });
  }
  const asked = wordsOf(prompt);
  const rank = groups.map((group, index) => {
    const title = wordsOf(group.title);
    const own = wordsOf(group.text);
    let score = index === 0 ? 100 : 0;
    for (const word of asked) score += title.has(word) ? 3 : own.has(word) ? 1 : 0;
    return { index, score };
  });
  const keep = new Map();
  let room = budget;
  for (const { index } of rank.sort((a, b) => b.score - a.score || a.index - b.index)) {
    const cost = tokensOf(groups[index].text);
    if (cost <= room) {
      keep.set(index, groups[index].text);
      room -= cost;
    } else if (index === 0 || !keep.size || (keep.size === 1 && keep.has(0) && room > budget / 2)) {
      const part = clip(groups[index].text, index === 0 ? Math.floor(budget / 2) : room);
      keep.set(index, part);
      room -= tokensOf(part);
    }
  }
  const chosen = [...keep].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  const result = chosen.join("\n\n");
  return {
    text: result,
    tokens: tokensOf(result),
    cut: true,
    left: groups
      .filter((group, index) => !keep.has(index) && group.title)
      .map((group) => group.title),
  };
}

/** One section by its heading (any level, with what stands under it), or null. */
function sectionNamed(body, title) {
  const sections = sectionsOf(body);
  const wanted = String(title || "")
    .trim()
    .toLowerCase();
  const at = wanted ? sections.findIndex((section) => section.title.toLowerCase() === wanted) : -1;
  if (at < 0) return null;
  const end = sections.findIndex(
    (section, index) => index > at && section.level <= sections[at].level,
  );
  return sections
    .slice(at, end < 0 ? undefined : end)
    .map((section) => section.text)
    .join("\n\n");
}

/** The pack's own files a method points at: Markdown links and plain `references/…`, `scripts/…`, `assets/…` paths. */
function linkedFiles(body) {
  const found = new Set();
  const text = String(body || "");
  for (const match of text.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) found.add(match[1]);
  for (const match of text.matchAll(
    /(?<![\w/.-])(?:\.\/)?((?:references|scripts|assets)\/[\w./-]*\w\.\w+)/g,
  ))
    found.add(match[1]);
  return [...new Set([...found].map((name) => name.split("#")[0].replace(/^\.\//, "")))]
    .filter((name) => name && !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(name) && /\.\w+$/.test(name))
    .slice(0, 200);
}

module.exports = {
  ADVISED_TOKENS,
  TURN_TOKENS,
  tokensOf,
  frontMatter,
  parseSkillMd,
  writeSkillMd,
  slugName,
  sectionsOf,
  openBody,
  sectionNamed,
  linkedFiles,
  clip,
};
