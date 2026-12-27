/**
 * FRIDAY · reads the official price pages (pure text in, table out).
 *
 * The daily refresh (`refreshDueKnowledge`, model-access.cjs) hands a page here and gets the table that page really
 * holds: which models are free, which ids need billing, and the published prices. A page that does not hold the table
 * it should (a sign-in wall, a robot check, a new layout) gives null, so no date moves and the last good table keeps
 * serving. Nothing here is a guess: a model a page does not name is not in the result.
 */
"use strict";

const ENTITIES = Object.freeze({
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&nbsp;": " ",
  "&amp;": "&",
});

/** Google's page carries its own Markdown, escaped, inside the HTML. `&amp;` is decoded last, so nothing is decoded twice. */
function decode(text) {
  return Object.keys(ENTITIES).reduce(
    (out, key) => out.split(key).join(ENTITIES[key]),
    String(text || ""),
  );
}

function clean(cell) {
  return decode(
    String(cell || "")
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\\/g, "")
      .replace(/[`*]/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Every table of a page, HTML first and then Markdown: `[[{ text, raw }]]` rows in page order. */
function tablesOf(page) {
  const tables = [];
  const text = String(page || "");
  for (const table of text.match(/<table\b[\s\S]*?<\/table>/gi) || []) {
    const rows = (table.match(/<tr\b[\s\S]*?<\/tr>/gi) || []).map((row) =>
      (row.match(/<t[hd]\b[^>]*>[\s\S]*?<\/t[hd]>/gi) || []).map((raw) => ({
        raw,
        text: clean(raw),
      })),
    );
    if (rows.length) tables.push(rows);
  }
  let open = null;
  for (const line of text.split(/\r?\n/)) {
    const bare = line.replace(/^\s*(?:>\s*)*/, "");
    if (!bare.startsWith("|")) {
      if (open?.length) tables.push(open);
      open = null;
      continue;
    }
    open ||= [];
    const cells = bare.split(/(?<!\\)\|/).slice(1, -1);
    if (cells.every((cell) => /^[\s:-]*$/.test(cell))) continue;
    open.push(cells.map((raw) => ({ raw, text: clean(raw) })));
  }
  if (open?.length) tables.push(open);
  return tables;
}

/** The first dollar amount of a cell; `Free` is 0; anything else is null, never 0. */
function dollars(text) {
  const value = String(text || "").trim();
  if (/^free$/i.test(value)) return 0;
  const hit = /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)/.exec(value);
  return hit ? Number(hit[1].replace(/,/g, "")) : null;
}

const PER_1M = "per_1m_tokens";

/**
 * Rows of every table with an input and an output column, as `{ name, raw, input, output }`. The first table that
 * names a model wins: the pages list the standard price before the fast and the batch ones; `{ firstTable }` stops there.
 */
function priceRows(page, { firstTable = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const table of tablesOf(page)) {
    let input = -1;
    let output = -1;
    let width = 0;
    for (const row of table) {
      const heads = row.map((cell) => cell.text.toLowerCase());
      const i = heads.findIndex((h) => /^(base )?input( tokens| price)?$/.test(h));
      const o = heads.findIndex((h) => /^output( tokens| price)?$/.test(h));
      if (i > 0 && o > 0) {
        input = i;
        output = o;
        // A row of another width shares a cell with its neighbour, so its columns do not line up with the headings.
        width = /^model\b/.test(heads[0]) ? row.length : 0;
        continue;
      }
      if (input < 0 || row.length !== width) continue;
      const name = row[0].text;
      const prices = { input: dollars(row[input].text), output: dollars(row[output].text) };
      if (!name || prices.input == null || prices.output == null || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, raw: row[0].raw, ...prices });
    }
    if (firstTable && out.length) break;
  }
  return out;
}

const pricedFrom = (rows, idOf) => {
  const priced = {};
  for (const row of rows) {
    const id = idOf(row);
    if (id && !priced[id]) priced[id] = { input: row.input, output: row.output, unit: PER_1M };
  }
  return Object.keys(priced).length ? { priced } : null;
};

/**
 * The dearest token price of a Gemini cell. A cell can hold several (text and audio, a short and a long prompt, a price
 * a minute beside the one per million tokens): the highest one per million counts, so a cost is never understated.
 */
function dearestTokenPrice(text) {
  const found = [
    ...String(text || "").matchAll(
      /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?![\d.])(?!\s*(?:\/|per)\s*(?:min|hour|image|second|1,000))/gi,
    ),
  ]
    .map((hit) => Number(hit[1].replace(/,/g, "")))
    .filter((value) => value > 0);
  return found.length ? Math.max(...found) : null;
}

/**
 * Gemini: one section per model family. Free means every input, output and session row of its first (Standard) table
 * says "Free of charge" in the Free Tier column. The ids are the ones the section names in code letters; Gemma names
 * none, so its anchor counts as the family.
 */
function parseGemini(page) {
  const text = decode(page);
  const free = [];
  const notFree = [];
  const priced = {};
  for (const section of text.split(/^(?=## )/m).slice(1)) {
    const anchor = /^## .*\{#([\w.-]+)\}/.exec(section);
    const start = section.search(/<table\b/i);
    if (!anchor || start < 0) continue;
    const table = tablesOf(section.slice(start))[0] || [];
    if (!/free tier/i.test(table[0]?.[1]?.text || "")) continue;
    const named = [...section.slice(0, start).matchAll(/\[`([\w.-]+)`\]\(/g)].map((hit) => hit[1]);
    const ids = named.length ? named : /^gemma-/.test(anchor[1]) ? [anchor[1]] : [];
    const rows = table.filter((row) =>
      /\b(input|output) price|\bthinking (input|output)\b|^session time/i.test(row[0]?.text || ""),
    );
    const cells = rows
      .filter((row) => !/caching/i.test(row[0].text))
      .map((row) => row[1]?.text || "")
      .filter((cell) => !/^not applicable/i.test(cell));
    const isFree = cells.length > 0 && cells.every((cell) => /^free of charge/i.test(cell));
    (isFree ? free : notFree).push(...ids);
    // The paid tier, for the owner's spending cap: a section sold by the picture or the second has no token price.
    const paid = /per 1M tokens/i.test(table[0]?.[2]?.text || "");
    // The raw cell: "prompts <= 200k ... > 200k" reads as one long tag to the tag stripper, and the dearer row is in it.
    const paidOf = (name) =>
      dearestTokenPrice(
        rows.find((row) => name.test(row[0].text) && !/caching/i.test(row[0].text))?.[2]?.raw,
      );
    const input = paid ? paidOf(/\binput price/i) : null;
    const output = paid ? paidOf(/\boutput price/i) : null;
    if (input != null && output != null) {
      for (const id of ids) priced[id] ||= { input, output, unit: PER_1M };
    }
  }
  // A page with only free or only paid rows is not the price page: both are always on it.
  if (!free.length || !notFree.length) return null;
  return { freeTierPrefixes: [...new Set(free)], notFreeIds: [...new Set(notFree)], priced };
}

/** Groq prices: the id stands in the model link of the row; `Contact Sales` rows have no price and stay out. */
function parseGroqModels(page) {
  const priced = {};
  for (const table of tablesOf(page)) {
    for (const row of table) {
      const id = /\/docs\/model\/([\w./-]+)/.exec(row[0]?.raw || "")?.[1];
      const price = row[2]?.text || "";
      if (!id || priced[id]) continue;
      const pair = /\$([\d.,]+)\s*input.*?\$([\d.,]+)\s*output/i.exec(price);
      const first = dollars(price);
      if (pair) {
        priced[id] = {
          input: dollars(`$${pair[1]}`),
          output: dollars(`$${pair[2]}`),
          unit: PER_1M,
        };
      } else if (first != null && /per hour/i.test(price)) {
        priced[id] = { input: first, output: null, unit: "per_hour" };
      } else if (first != null && /characters/i.test(price)) {
        priced[id] = { input: first, output: null, unit: "per_1m_characters" };
      }
    }
  }
  return Object.keys(priced).length ? { priced } : null;
}

const count = (text) => {
  const hit = /^([\d.,]+)\s*([KM]?)$/i.exec(String(text || "").trim());
  if (!hit) return null;
  const scale = { K: 1000, M: 1_000_000 }[hit[2].toUpperCase()] || 1;
  return Math.round(Number(hit[1].replace(/,/g, "")) * scale);
};

/**
 * Groq's free plan: the table under the "Free Plan Limits" tab. The Markdown copy of the page calls the same numbers the
 * Developer plan, so a page without that tab proves nothing.
 */
function parseGroqLimits(page) {
  if (!/free plan limits/i.test(page)) return null;
  const limits = {};
  // The page draws the headings and the rows as two tables, one after the other.
  let rpd = -1;
  let tpm = -1;
  for (const table of tablesOf(page)) {
    for (const row of table) {
      const heads = row.map((cell) => cell.text.toUpperCase());
      if (heads.includes("RPD") && heads.includes("MODEL ID")) {
        rpd = heads.indexOf("RPD");
        tpm = heads.indexOf("TPM");
        continue;
      }
      const id = row[0]?.text || "";
      if (rpd < 0 || !/^[\w./-]+$/.test(id) || limits[id]) continue;
      const day = count(row[rpd]?.text);
      if (day) limits[id] = { requestsPerDay: day, tokensPerMinute: count(row[tpm]?.text) };
    }
    if (Object.keys(limits).length) break;
  }
  const ids = Object.keys(limits);
  return ids.length ? { ids, limits } : null;
}

/** Z.ai: free is Free in the input and in the output column. A free cache alone is not a free model. */
function parseZhipu(page) {
  const rows = priceRows(page);
  const table = pricedFrom(rows, (row) => row.name.toLowerCase().replace(/\s+/g, "-"));
  if (!table) return null;
  const ids = Object.keys(table.priced).filter(
    (id) => table.priced[id].input === 0 && table.priced[id].output === 0,
  );
  return { ids, priced: table.priced };
}

/** DeepSeek: one column per model, a price row for each hour class. The peak price counts, so a cost is never understated. */
function parseDeepseek(page) {
  for (const table of tablesOf(page)) {
    const head = table.find((row) => /^model$/i.test(row[0]?.text || ""));
    const ids = (head || [])
      .map((cell) => /^(deepseek-[\w.-]+?)(?:\s*\(\d+\))?$/i.exec(cell.text)?.[1])
      .filter(Boolean);
    if (!ids.length) continue;
    const priced = Object.fromEntries(
      ids.map((id) => [id, { input: null, output: null, unit: PER_1M }]),
    );
    let kind = null;
    for (const row of table) {
      const line = row.map((cell) => cell.text).join(" ");
      if (/input tokens/i.test(line)) kind = /cache hit/i.test(line) ? null : "input";
      else if (/output tokens/i.test(line)) kind = "output";
      if (!kind || row.length < ids.length) continue;
      row.slice(-ids.length).forEach((cell, at) => {
        const value = dollars(cell.text);
        if (value != null) priced[ids[at]][kind] = Math.max(value, priced[ids[at]][kind] ?? 0);
      });
    }
    if (ids.every((id) => priced[id].input > 0 && priced[id].output > 0)) return { priced };
  }
  return null;
}

/** `Claude Opus 5.6` is `claude-opus-5-6` in the API. A retired row is no offer. */
function parseAnthropic(page) {
  return pricedFrom(
    priceRows(page).filter((row) => !/retired/i.test(row.raw)),
    (row) => {
      const name = row.name.replace(/\s*\(.*$/, "").toLowerCase();
      return /^claude [\w .]+$/.test(name) ? name.trim().replace(/[\s.]+/g, "-") : null;
    },
  );
}

const parseOpenai = (page) =>
  pricedFrom(priceRows(page, { firstTable: true }), (row) =>
    /^[a-z][\w.-]+$/.test(row.name) ? row.name : null,
  );

/** Mistral names its rows for people, not with API ids: the page proves that the API is metered, no price per id. */
const parseMistral = (page) =>
  priceRows(page).some((row) => /mistral/i.test(row.name) && row.input > 0 && row.output > 0)
    ? { metered: true }
    : null;

/** NVIDIA: the sentence that makes the whole hosted catalogue a trial. */
const parseNvidia = (page) =>
  /all models offer a free trial tier with no credit card required/i.test(page)
    ? { freeTrial: true }
    : null;

/** Perplexity charges for every request; its page has no token table of chat models to read. */
const parsePerplexity = (page) =>
  /\$\s*\d+(?:\.\d+)?\s*per (?:1,000|invocation|request)|price per 1k requests/i.test(
    String(page).replace(/\\/g, ""),
  )
    ? { metered: true }
    : null;

/**
 * Cloudflare Workers AI: the daily free allowance, the models that need a payment method all the same, and every model
 * with a Neuron price.
 */
function parseCloudflare(page) {
  const text = clean(page);
  const allowance = /([\d,]+) neurons per day at no charge/i.exec(text);
  const paid = /require a paid billing method\.?\s*This applies to ([\s\S]*?)\.\s/i.exec(text);
  if (!allowance || !paid) return null;
  const paidIds = paid[1].match(/@cf\/[\w./-]+[\w-]/g) || [];
  const listed = new Set();
  for (const table of tablesOf(page)) {
    for (const row of table) {
      const id = /^@cf\/[\w./-]+$/.exec(row[0]?.text || "")?.[0];
      if (id && /neurons/i.test(row[2]?.text || "")) listed.add(id);
    }
  }
  if (!paidIds.length || !listed.size) return null;
  return {
    neuronsPerDay: Number(allowance[1].replace(/,/g, "")),
    paidIds: [...new Set(paidIds)],
    ids: [...listed].filter((id) => !paidIds.includes(id)),
  };
}

const PARSERS = Object.freeze({
  gemini: parseGemini,
  groq: parseGroqModels,
  "groq-limits": parseGroqLimits,
  zhipu: parseZhipu,
  deepseek: parseDeepseek,
  anthropic: parseAnthropic,
  openai: parseOpenai,
  mistral: parseMistral,
  nvidia: parseNvidia,
  perplexity: parsePerplexity,
  cloudflare: parseCloudflare,
});

/** The table of one source, or null when the page does not hold it. Never throws. */
function parsePricingPage(id, page) {
  try {
    return PARSERS[id]?.(String(page || "")) || null;
  } catch {
    return null;
  }
}

module.exports = { parsePricingPage, tablesOf, dollars, PARSERS };
