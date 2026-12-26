"use strict";
/**
 * Smart Paste: changes the copied text on request, plain, as a table, as a list, as Markdown or in another language,
 * and puts it back on the clipboard. The clipboard is read and written through FRIDAY's own tool, which asks. Nothing of
 * the text is saved; the text of before is held in memory only, for Undo.
 */
const kit = require("./kit.cjs");
const { ask, change, count, fail, read } = kit;

const T = {
  read: "tools/automation/clipboard-manager#read",
  write: "tools/automation/clipboard-manager#write",
  translate: "tools/productivity/language-studio#translate",
  proofread: "tools/productivity/language-studio#proofread",
};
const LONGEST = 200_000;
const fresh = () => ({ used: {} });
let before = null;

const rowsOf = (text) => text.replace(/\r\n?/g, "\n").split("\n");
const filled = (text) =>
  rowsOf(text)
    .map((row) => row.trim())
    .filter(Boolean);
const bare = (row) => row.replace(/^\s*(?:[-*•▪◦]|\d+[.)])\s+/, "");

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'", "#39": "'" };
/** Markup, odd spaces and hidden signs out; lines and words stay. */
function plainText(text) {
  const html =
    /<\/?(?:p|div|br|span|a|b|i|strong|em|h[1-6]|ul|ol|li|table|t[rdh]|td)\b[^>]*>/i.test(text);
  let out = text;
  if (html)
    out = out
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<\/t[dh]>/gi, "\t")
      .replace(/<[^>]+>/g, "")
      .replace(/&(#39|\w+);/g, (all, name) => ENTITIES[name.toLowerCase()] ?? all);
  return rowsOf(
    out.replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "").replace(/[\u00a0\u2007\u202f]/g, " "),
  )
    .map((row) => row.replace(/[ ]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Rows and cells of copied cells (tabs), CSV or a Markdown table, or null when it is no table. */
function tableOf(text) {
  const rows = rowsOf(plainText(text.includes("\t") ? text : text)).filter((row) => row.trim());
  if (rows.length < 2 && !text.includes("\t")) return null;
  if (rows.some((row) => /^\s*\|.*\|\s*$/.test(row)))
    return rows
      .filter((row) => /^\s*\|/.test(row) && !/^\s*\|[\s:|-]+\|\s*$/.test(row))
      .map((row) =>
        row
          .trim()
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
  const comma = (row) => {
    const cells = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < row.length; i += 1) {
      const sign = row[i];
      if (quoted && sign === '"' && row[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (sign === '"') quoted = !quoted;
      else if (sign === "," && !quoted) {
        cells.push(cell.trim());
        cell = "";
      } else cell += sign;
    }
    return [...cells, cell.trim()];
  };
  const cut = rows.every((row) => row.includes("\t"))
    ? (row) => row.split("\t").map((cell) => cell.trim())
    : rows.every((row) => row.includes(";")) && !rows.every((row) => row.includes(","))
      ? (row) => row.split(";").map((cell) => cell.trim())
      : comma;
  const cells = rows.map(cut);
  const wide = cells[0].length;
  return wide >= 2 && cells.filter((row) => row.length === wide).length >= cells.length * 0.8
    ? cells
    : null;
}
const markdownTable = (cells) => {
  const wide = Math.max(...cells.map((row) => row.length));
  const row = (list) =>
    `| ${Array.from({ length: wide }, (_, i) => String(list[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
  return [row(cells[0]), `|${" --- |".repeat(wide)}`, ...cells.slice(1).map(row)].join("\n");
};
const csvCell = (cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
const NOT_A_TABLE =
  "This text is no table: copy cells from a sheet, a web table or lines with commas.";
const needTable = (text) => tableOf(text) || { error: NOT_A_TABLE };
const small = new Set("a an and as at but by for in nor of on or the to with".split(" "));

const FORMATS = {
  plain: plainText,
  one_line: (text) => filled(plainText(text)).join(" "),
  bullets: (text) =>
    filled(plainText(text))
      .map((row) => `- ${bare(row)}`)
      .join("\n"),
  numbered: (text) =>
    filled(plainText(text))
      .map((row, i) => `${i + 1}. ${bare(row)}`)
      .join("\n"),
  markdown: (text) => {
    const cells = tableOf(text);
    if (cells) return markdownTable(cells);
    return text
      .replace(
        /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
        (_, n, inner) => `\n${"#".repeat(Number(n))} ${inner}\n`,
      )
      .replace(/<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>/gi, "**$1**")
      .replace(/<(?:i|em)>([\s\S]*?)<\/(?:i|em)>/gi, "*$1*")
      .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<[^>]+>/g, (tag) => (/^<(?:br|\/p|\/div|\/li)/i.test(tag) ? "\n" : ""))
      .replace(/&(#39|\w+);/g, (all, name) => ENTITIES[name.toLowerCase()] ?? all)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  },
  table: (text) => {
    const cells = needTable(text);
    return cells.error ? cells : markdownTable(cells);
  },
  csv: (text) => {
    const cells = needTable(text);
    return cells.error ? cells : cells.map((row) => row.map(csvCell).join(",")).join("\n");
  },
  json: (text) => {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      const cells = tableOf(text);
      if (!cells) return { error: "This is neither JSON nor a table." };
      const [head, ...rows] = cells;
      return JSON.stringify(
        rows.map((row) =>
          Object.fromEntries(head.map((name, i) => [name || `column ${i + 1}`, row[i] ?? ""])),
        ),
        null,
        2,
      );
    }
  },
  upper: (text) => text.toUpperCase(),
  lower: (text) => text.toLowerCase(),
  title: (text) =>
    text
      .toLowerCase()
      .replace(/[^\s-]+/g, (word, i) =>
        i && small.has(word) ? word : word[0].toUpperCase() + word.slice(1),
      ),
  digits: (text) => text.replace(/\D/g, "") || { error: "There is no number in this text." },
  links: (text) =>
    [...new Set(text.match(/https?:\/\/[^\s<>"')\]]+/gi) || [])].join("\n") || {
      error: "There is no link in this text.",
    },
  no_tracking: (text) =>
    text.replace(/https?:\/\/[^\s<>"')\]]+/gi, (link) => {
      try {
        const url = new URL(link);
        for (const key of [...url.searchParams.keys()])
          if (/^(?:utm_\w+|fbclid|gclid|igshid|igsh|mc_[ce]id|si|ref_src|spm)$/i.test(key))
            url.searchParams.delete(key);
        return url.toString();
      } catch {
        return link;
      }
    }),
  rupees: (text) => {
    const n = Number(text.replace(/[^\d.-]/g, ""));
    return /\d/.test(text) && Number.isFinite(n)
      ? kit.rupees(n)
      : { error: "There is no amount in this text." };
  },
};

/** The text to change: the one he gave, or the clipboard after the gate said yes. */
async function source(ctx, given) {
  if (String(given || "").trim())
    return { ok: true, text: String(given).slice(0, LONGEST), own: true };
  const got = await ask(ctx, T.read, {}, 0);
  if (!got.ok) return got;
  const text = String(got.value.text || "");
  return text.trim()
    ? { ok: true, text: text.slice(0, LONGEST) }
    : fail("There is no text on the clipboard.");
}

/** Puts the result on the clipboard unless he only wants to see it. */
async function give(ctx, from, text, what, copy) {
  change(ctx, fresh, (state) => {
    state.used[what] = (state.used[what] || 0) + 1;
  });
  if (copy === false) return { ok: true, text, copied: false, answer: text };
  const put = await ask(ctx, T.write, { text }, 0);
  if (!put.ok) return { ...put, text, error: `The text is ready but was not copied: ${put.error}` };
  if (!from.own) before = from.text;
  return {
    ok: true,
    text,
    copied: true,
    answer: `Ready to paste (${count(text.length, "sign")}).`,
  };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("paste_as", async ({ format, text, copy }) => {
      const make = Object.hasOwn(FORMATS, format) ? FORMATS[format] : null;
      if (!make) return fail(`The forms are ${Object.keys(FORMATS).join(", ")}.`);
      const from = await source(ctx, text);
      if (!from.ok) return from;
      const made = make(from.text);
      return typeof made === "string"
        ? give(ctx, from, made, format, copy)
        : fail(made.error, { notFitting: true });
    });
    ctx.tools.register("paste_translated", async ({ to = "en", text, copy }) => {
      const from = await source(ctx, text);
      if (!from.ok) return from;
      const done = await ask(ctx, T.translate, { text: from.text.slice(0, 60_000), to }, 90_000);
      if (!done.ok) return done;
      return give(ctx, from, String(done.value.text || ""), "translated", copy);
    });
    ctx.tools.register("paste_corrected", async ({ text, copy }) => {
      const from = await source(ctx, text);
      if (!from.ok) return from;
      const done = await ask(ctx, T.proofread, { text: from.text.slice(0, 60_000) }, 90_000);
      if (!done.ok) return done;
      const out = await give(
        ctx,
        from,
        String(done.value.corrected || done.value.text || ""),
        "corrected",
        copy,
      );
      return { ...out, changes: (done.value.changes || []).slice(0, 20) };
    });
    ctx.tools.register("paste_undo", async () => {
      if (before === null) return { ok: true, undone: false, answer: "There is nothing to undo." };
      const put = await ask(ctx, T.write, { text: before }, 0);
      if (!put.ok) return put;
      before = null;
      return { ok: true, undone: true, answer: "The text of before is on the clipboard again." };
    });
    ctx.tools.register("paste_forms", () => {
      const { used } = read(ctx, fresh);
      return {
        ok: true,
        forms: Object.keys(FORMATS),
        used,
        answer: `I can paste as ${Object.keys(FORMATS).join(", ").replaceAll("_", " ")}, translated or corrected.`,
      };
    });
    kit.dataDoors(ctx, fresh, {
      onClear: () => {
        before = null;
      },
    });
  },
  deactivate() {
    before = null;
  },
  selfTest() {
    const table = FORMATS.table("Name\tAge\nAsha\t30");
    const checks = [
      table === "| Name | Age |\n| --- | --- |\n| Asha | 30 |",
      FORMATS.plain("<p>Hi&nbsp;<b>there</b></p>") === "Hi there",
      FORMATS.csv('Name\tNote\nAsha\ta, "b"') === 'Name,Note\nAsha,"a, ""b"""',
      FORMATS.bullets("1. one\n2) two") === "- one\n- two",
      FORMATS.rupees("Rs 125000") === "₹1,25,000",
    ];
    const bad = checks.indexOf(false);
    return bad < 0 ? { ok: true } : fail(`Form ${bad + 1} came out wrong.`);
  },
};
