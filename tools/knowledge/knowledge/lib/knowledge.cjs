// FRIDAY · tools/knowledge/knowledge · lib/knowledge
//
// Encyclopedia, dictionary and word tools from public, keyless sources:
// - Wikipedia through the MediaWiki Action API first (RESTBase is being folded into MediaWiki core REST), the REST
//   page summary and core REST search as fallbacks; "on this day" from the Wikimedia feed API.
// - Wikidata (wbsearchentities, wbgetentities) for one fact, answered with labels only.
// - Wiktionary's REST definition endpoint, with the Action API extract as the fallback.
// - Datamuse for synonyms, antonyms, rhymes, sound-alikes, spelling and "a word that means". Datamuse is keyless
//   until 2027-02-01; from then on it needs a key, read from the Secrets Vault entry "datamuse.key".
// - Offline transliteration between Devanagari, ITRANS, Harvard-Kyoto and IAST through py/translit.py.
const path = require("node:path");
const { createNet } = require("./net.cjs");

const TTL = 6 * 60 * 60 * 1000;
/** Datamuse is an English word list; it would call every Hindi word misspelled. */
const ENGLISH_ONLY = Object.freeze({
  ok: false,
  error: "This word tool knows English words only. For a Hindi word, ask for its meaning instead.",
});
const DATAMUSE = "https://api.datamuse.com";
const DATAMUSE_KEY_FROM = Date.parse("2027-02-01T00:00:00Z");
const DATAMUSE_ATTRIBUTION = "Words from the Datamuse API (datamuse.com)";
const WIKI_ATTRIBUTION = "Text from Wikipedia, CC BY-SA 4.0";
const WIKIMEDIA_UA =
  "FRIDAY-desktop/1.0 (https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT; local assistant)";
const TRANSLIT = path.join(__dirname, "..", "py", "translit.py");

const LANG = /^[a-z]{2,3}(-[a-z]+)?$/;
const langOf = (value) => {
  const lang = String(value || "en").toLowerCase();
  return LANG.test(lang) ? lang : "en";
};

/** "heat pump kya hai", "what is a heat pump?": the encyclopaedia is asked for the subject, not for the question. */
function topicOf(value) {
  const said = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  const topic = said
    .replace(/[?।]+$/, "")
    .replace(
      /^(?:what|who|where)(?:'s| is| are| was| were)\s+(?:an?\s+|the\s+)?|^(?:tell me about|explain)\s+/i,
      "",
    )
    .replace(
      /\s+(?:(?:kya|kaun|kahan|kaise) (?:hai|hain|hota hai|hoti hai|hote hain|the|tha|thi)|ke bare (?:me|mein)(?: (?:batao|bataiye))?|(?:क्या|कौन|कहाँ|कहां) (?:है|हैं|होता है|होती है|होते हैं|था|थे|थी)|के बारे में(?: (?:बताओ|बताइए))?)$/iu,
      "",
    )
    .trim();
  return topic || said;
}

/** Plain text from a fragment of HTML: tags dropped, the common entities decoded, spaces folded. */
function plain(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

const firstSentences = (text, max = 3) => {
  const parts = String(text || "").match(/[^.!?।]+[.!?।]+/g) || [String(text || "")];
  return parts
    .slice(0, max)
    .map((part) => part.trim())
    .join(" ")
    .trim();
};

function create(deps = {}) {
  const net = deps.net || createNet({ ...deps, toolkit: "knowledge" });
  const now = deps.now || (() => Date.now());
  const wiki = (lang) => `https://${lang}.wikipedia.org`;
  // Wikimedia asks every client for a User-Agent that names the program and where to read about it (no personal data).
  const wget = (url, options = {}) =>
    net.getJson(url, {
      ...options,
      headers: { "user-agent": WIKIMEDIA_UA, ...(options.headers || {}) },
    });

  /* ---------------------------------------------------------- Wikipedia */

  async function summary(input) {
    const title = String(input.title || "").trim();
    if (!title) return { ok: false, error: "Name the topic or page title." };
    const lang = langOf(input.lang);
    const action =
      `${wiki(lang)}/w/api.php?action=query&format=json&formatversion=2&redirects=1` +
      `&prop=extracts|info&inprop=url&exintro=1&explaintext=1&titles=${encodeURIComponent(title)}`;
    const first = await wget(action, { ttlMs: TTL });
    const page = first.ok && first.body && first.body.query && (first.body.query.pages || [])[0];
    if (page && !page.missing && page.extract) {
      return {
        ok: true,
        title: page.title,
        lang,
        url:
          page.fullurl || `${wiki(lang)}/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`,
        extract: page.extract.slice(0, 4000),
        answer: firstSentences(page.extract),
        source: "action-api",
        cached: Boolean(first.cached),
        attribution: WIKI_ATTRIBUTION,
      };
    }
    if (page && page.missing)
      return { ok: false, notFound: true, error: `Wikipedia has no page called "${title}".` };
    // Fallback 1: the REST page summary.
    const rest = await wget(
      `${wiki(lang)}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      { ttlMs: TTL },
    );
    if (rest.ok && rest.body && rest.body.extract) {
      return {
        ok: true,
        title: rest.body.title,
        lang,
        url: rest.body.content_urls?.desktop?.page || null,
        description: rest.body.description || null,
        extract: String(rest.body.extract).slice(0, 4000),
        answer: firstSentences(rest.body.extract),
        source: "rest-summary",
        cached: Boolean(rest.cached),
        attribution: WIKI_ATTRIBUTION,
      };
    }
    // Fallback 2: core REST search, the best match's excerpt and description.
    const found = await coreSearch(title, lang, 1);
    if (found.ok && found.results.length) {
      const top = found.results[0];
      return {
        ok: true,
        title: top.title,
        lang,
        url: top.url,
        description: top.description,
        extract: top.snippet,
        answer: [top.description, top.snippet].filter(Boolean).join(". "),
        source: "core-search",
        partial: true,
        cached: found.cached,
        attribution: WIKI_ATTRIBUTION,
      };
    }
    if (!first.ok && first.offline && !rest.ok && rest.offline) return first;
    return {
      ok: false,
      error: `Wikipedia gave no summary for "${title}" (${first.error || rest.error || "no text"}).`,
    };
  }

  async function coreSearch(query, lang, limit) {
    const res = await wget(
      `${wiki(lang)}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${limit}`,
      { ttlMs: TTL },
    );
    if (!res.ok) return res;
    const pages = Array.isArray(res.body && res.body.pages) ? res.body.pages : [];
    return {
      ok: true,
      cached: Boolean(res.cached),
      results: pages.map((p) => ({
        title: p.title,
        description: p.description || null,
        snippet: plain(p.excerpt),
        url: `${wiki(lang)}/wiki/${encodeURIComponent(String(p.key || p.title).replace(/ /g, "_"))}`,
      })),
    };
  }

  async function search(input) {
    const query = topicOf(input.query);
    if (!query) return { ok: false, error: "Say what to search for." };
    const lang = langOf(input.lang || (/\p{Script=Devanagari}/u.test(query) ? "hi" : ""));
    const limit = Math.max(1, Math.min(20, Number(input.limit) || 5));
    const res = await wget(
      `${wiki(lang)}/w/api.php?action=query&format=json&formatversion=2&list=search` +
        `&srsearch=${encodeURIComponent(query)}&srlimit=${limit}`,
      { ttlMs: TTL },
    );
    let results;
    let cached = Boolean(res.cached);
    if (res.ok && res.body && res.body.query && Array.isArray(res.body.query.search)) {
      results = res.body.query.search.map((row) => ({
        title: row.title,
        snippet: plain(row.snippet),
        url: `${wiki(lang)}/wiki/${encodeURIComponent(row.title.replace(/ /g, "_"))}`,
      }));
    } else {
      const fallback = await coreSearch(query, lang, limit);
      if (!fallback.ok) return fallback;
      results = fallback.results;
      cached = fallback.cached;
    }
    return {
      ok: true,
      query,
      lang,
      results,
      answer: results.length
        ? `Top Wikipedia matches: ${results.map((r) => r.title).join(", ")}.`
        : `No Wikipedia page matches "${query}".`,
      cached,
      attribution: WIKI_ATTRIBUTION,
    };
  }

  async function sections(input) {
    const title = String(input.title || "").trim();
    if (!title) return { ok: false, error: "Name the page title." };
    const lang = langOf(input.lang);
    const res = await wget(
      `${wiki(lang)}/w/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=sections` +
        `&page=${encodeURIComponent(title)}`,
      { ttlMs: TTL },
    );
    if (!res.ok) return res;
    if (res.body && res.body.error)
      return {
        ok: false,
        notFound: true,
        error: plain(res.body.error.info || "Wikipedia has no such page."),
      };
    const list = (res.body && res.body.parse && res.body.parse.sections) || [];
    const rows = list.map((s) => ({
      number: s.number,
      level: Number(s.level),
      heading: plain(s.line),
    }));
    return {
      ok: true,
      title: (res.body.parse && res.body.parse.title) || title,
      lang,
      sections: rows,
      answer: rows.length
        ? `Sections: ${rows
            .filter((r) => r.level <= 2)
            .map((r) => r.heading)
            .join(", ")}.`
        : "That page has no sections.",
      cached: Boolean(res.cached),
      attribution: WIKI_ATTRIBUTION,
    };
  }

  async function onThisDay(input) {
    const today = new Date(now());
    const month = Number(input.month) || today.getMonth() + 1;
    const day = Number(input.day) || today.getDate();
    if (month < 1 || month > 12 || day < 1 || day > 31)
      return { ok: false, error: "That is not a calendar day." };
    const lang = langOf(input.lang);
    const mm = String(month).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    const res = await wget(
      `https://api.wikimedia.org/feed/v1/wikipedia/${lang}/onthisday/all/${mm}/${dd}`,
      { ttlMs: 24 * 60 * 60 * 1000 },
    );
    if (!res.ok) return res;
    const body = res.body || {};
    const pick = (rows, n) =>
      (Array.isArray(rows) ? rows : [])
        .slice(0, n)
        .map((row) => ({ year: row.year ?? null, text: plain(row.text) }));
    const events = pick(body.selected && body.selected.length ? body.selected : body.events, 8);
    const births = pick(body.births, 5);
    const deaths = pick(body.deaths, 3);
    const holidays = pick(body.holidays, 5);
    return {
      ok: true,
      month,
      day,
      lang,
      events,
      births,
      deaths,
      holidays,
      answer: events.length
        ? `On ${dd}/${mm}: ${events
            .slice(0, 3)
            .map((e) => `${e.year}: ${e.text}`)
            .join(" ")}`
        : "Nothing listed for that day.",
      cached: Boolean(res.cached),
      attribution: WIKI_ATTRIBUTION,
    };
  }

  /* ------------------------------------------------------------ Wikidata */

  const WD = "https://www.wikidata.org/w/api.php";

  async function wdSearch(text, type = "item") {
    const res = await wget(
      `${WD}?action=wbsearchentities&format=json&language=${/[\u0900-\u097f]/.test(text) ? "hi" : "en"}&uselang=en&limit=1&type=${type}` +
        `&search=${encodeURIComponent(text)}`,
      { ttlMs: TTL },
    );
    if (!res.ok) return res;
    const hit = Array.isArray(res.body && res.body.search) ? res.body.search[0] : null;
    return { ok: true, hit: hit || null };
  }

  async function wdEntities(ids, props) {
    const res = await wget(
      `${WD}?action=wbgetentities&format=json&languages=en&props=${props}&ids=${ids.map(encodeURIComponent).join("|")}`,
      { ttlMs: TTL },
    );
    if (!res.ok) return res;
    return { ok: true, entities: (res.body && res.body.entities) || {} };
  }

  async function valueText(snak) {
    const dv = snak && snak.datavalue;
    if (!dv) return null;
    const v = dv.value;
    if (dv.type === "wikibase-entityid") {
      const id = v.id || `Q${v["numeric-id"]}`;
      const got = await wdEntities([id], "labels");
      return (got.ok && got.entities[id] && got.entities[id].labels?.en?.value) || id;
    }
    if (dv.type === "quantity") {
      const amount = Number(v.amount);
      const unit = String(v.unit || "");
      let unitLabel = "";
      const unitId = /\/(Q\d+)$/.exec(unit);
      if (unitId) {
        const got = await wdEntities([unitId[1]], "labels");
        unitLabel = (got.ok && got.entities[unitId[1]]?.labels?.en?.value) || "";
      }
      return `${amount.toLocaleString("en-IN")}${unitLabel ? ` ${unitLabel}` : ""}`;
    }
    if (dv.type === "time")
      return String(v.time)
        .replace(/^\+/, "")
        .replace(/T00:00:00Z$/, "");
    if (dv.type === "monolingualtext") return v.text;
    if (dv.type === "globecoordinate") return `${v.latitude}, ${v.longitude}`;
    if (typeof v === "string") return v;
    return null;
  }

  async function fact(input) {
    const entity = String(input.entity || "").trim();
    if (!entity) return { ok: false, error: "Name the thing to look up." };
    const item = await wdSearch(entity, "item");
    if (!item.ok) return item;
    if (!item.hit)
      return { ok: false, notFound: true, error: `Wikidata has nothing called "${entity}".` };
    const id = item.hit.id;
    const got = await wdEntities([id], "labels|descriptions|claims");
    if (!got.ok) return got;
    const row = got.entities[id] || {};
    const label = row.labels?.en?.value || item.hit.label || entity;
    const description = row.descriptions?.en?.value || item.hit.description || null;
    const wanted = String(input.property || "").trim();
    if (!wanted) {
      return {
        ok: true,
        id,
        label,
        description,
        url: `https://www.wikidata.org/wiki/${id}`,
        answer: description ? `${label}: ${description}.` : `${label} (${id}).`,
        attribution: "Data from Wikidata (CC0)",
      };
    }
    let pid = /^P\d+$/i.test(wanted) ? wanted.toUpperCase() : null;
    let propertyLabel = wanted;
    if (!pid) {
      const prop = await wdSearch(wanted, "property");
      if (!prop.ok) return prop;
      if (!prop.hit) return { ok: false, error: `Wikidata has no property called "${wanted}".` };
      pid = prop.hit.id;
      propertyLabel = prop.hit.label || wanted;
    }
    const claims = (row.claims && row.claims[pid]) || [];
    const preferred = claims.filter((c) => c.rank === "preferred");
    const chosen = (
      preferred.length ? preferred : claims.filter((c) => c.rank !== "deprecated")
    ).slice(0, 5);
    const values = [];
    for (const claim of chosen) {
      const text = await valueText(claim.mainsnak);
      if (text != null) values.push(text);
    }
    if (!values.length)
      return {
        ok: false,
        notFound: true,
        id,
        label,
        error: `Wikidata does not list ${propertyLabel} for ${label}.`,
      };
    return {
      ok: true,
      id,
      label,
      description,
      property: pid,
      propertyLabel,
      values,
      url: `https://www.wikidata.org/wiki/${id}#${pid}`,
      answer: `${label} — ${propertyLabel}: ${values.join(", ")}.`,
      attribution: "Data from Wikidata (CC0)",
    };
  }

  /* ---------------------------------------------------------- Wiktionary */

  async function define(input) {
    const word = String(input.word || "").trim();
    if (!word) return { ok: false, error: "Give the word to define." };
    const lang = langOf(input.lang);
    const res = await wget(
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`,
      { ttlMs: TTL },
    );
    if (res.ok && res.body && typeof res.body === "object" && !res.body.type) {
      const sections = res.body[lang] || res.body.en || Object.values(res.body)[0] || [];
      const senses = [];
      for (const part of Array.isArray(sections) ? sections : []) {
        for (const d of part.definitions || []) {
          const text = plain(d.definition);
          if (!text) continue;
          senses.push({
            partOfSpeech: part.partOfSpeech || null,
            language: part.language || null,
            definition: text,
            examples: (d.examples || []).slice(0, 2).map(plain),
          });
        }
      }
      if (senses.length)
        return {
          ok: true,
          word,
          lang,
          senses: senses.slice(0, 12),
          answer: senses
            .slice(0, 3)
            .map((s, i) => `${i + 1}. (${s.partOfSpeech || "?"}) ${s.definition}`)
            .join(" "),
          cached: Boolean(res.cached),
          attribution: "Definitions from Wiktionary, CC BY-SA 4.0",
        };
    }
    const fallback = await wget(
      `https://en.wiktionary.org/w/api.php?action=query&format=json&formatversion=2&prop=extracts&explaintext=1` +
        `&redirects=1&titles=${encodeURIComponent(word)}`,
      { ttlMs: TTL },
    );
    const page = fallback.ok && fallback.body?.query?.pages?.[0];
    if (page && !page.missing && page.extract) {
      const extract = String(page.extract);
      return {
        ok: true,
        word,
        lang,
        senses: [],
        extract: extract.slice(0, 3000),
        answer: firstSentences(extract.replace(/==+[^=]+==+/g, " "), 3),
        partial: true,
        attribution: "Definitions from Wiktionary, CC BY-SA 4.0",
      };
    }
    if (page && page.missing)
      return { ok: false, notFound: true, error: `Wiktionary has no entry for "${word}".` };
    return res.ok
      ? { ok: false, notFound: true, error: `No definition found for "${word}".` }
      : res;
  }

  /* ------------------------------------------------------------ Datamuse */

  /**
   * A Datamuse GET. Before 2027-02-01 it is keyless and cached. From then on the key saved in the Secrets Vault as
   * "datamuse.key" is put into the request by the desktop (ctx.services.secrets.fetch): the toolkit never sees it,
   * and keyed answers are not cached under the key. Without a saved key the answer says so honestly.
   */
  async function datamuseGet(url, cacheKey) {
    if (now() < DATAMUSE_KEY_FROM) return net.getJson(url, { ttlMs: TTL, cacheKey });
    const vault = deps.secrets;
    let saved = false;
    try {
      saved = Boolean(
        vault && typeof vault.has === "function" && (await vault.has("datamuse.key")),
      );
    } catch {
      saved = false;
    }
    if (!saved || typeof vault.fetch !== "function")
      return {
        ok: false,
        needsKey: true,
        error:
          "Datamuse needs an API key from 1 February 2027. Save it in the Secrets Vault as datamuse.key, then try again.",
      };
    const res = await vault.fetch("datamuse.key", url, {
      headers: { accept: "application/json" },
      timeoutMs: 15000,
    });
    if (!res || !res.ok)
      return {
        ok: false,
        ...(res && res.status ? { status: res.status } : {}),
        ...(res && res.offline ? { offline: true } : {}),
        error:
          (res && res.error) ||
          (res && res.status ? `Datamuse answered ${res.status}.` : "No answer."),
      };
    try {
      return { ok: true, body: JSON.parse(res.text), cached: false };
    } catch {
      return { ok: false, error: "Datamuse sent something that is not JSON." };
    }
  }

  async function datamuse(query, word, label, max = 15) {
    const text = String(word || "").trim();
    if (!text) return { ok: false, error: "Give the word." };
    if (!/[a-z]/i.test(text)) return ENGLISH_ONLY;
    const res = await datamuseGet(
      `${DATAMUSE}${query}${encodeURIComponent(text)}&max=${max}`,
      `${DATAMUSE}${query}${text.toLowerCase()}&max=${max}`,
    );
    if (!res.ok) return res;
    const words = (Array.isArray(res.body) ? res.body : []).map((row) => row.word).filter(Boolean);
    return {
      ok: true,
      word: text,
      words,
      answer: words.length
        ? `${label} "${text}": ${words.slice(0, 10).join(", ")}.`
        : `No ${label.toLowerCase()} "${text}" found.`,
      cached: Boolean(res.cached),
      attribution: DATAMUSE_ATTRIBUTION,
    };
  }

  /** Damerau-Levenshtein distance (a swapped pair counts as one edit). */
  function distance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
    for (let i = 1; i <= a.length; i += 1)
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    return d[a.length][b.length];
  }

  /**
   * Spelling from Datamuse's spelled-like and sounds-like lists with word frequencies (per million words): a word
   * used at least once in two million words counts as correct; otherwise the closest common words are suggested.
   */
  async function spell(input) {
    const word = String(input.word || "").trim();
    if (!word) return { ok: false, error: "Give the word to check." };
    if (!/[a-z]/i.test(word)) return ENGLISH_ONLY;
    const lower = word.toLowerCase();
    const lists = [];
    for (const query of ["sp", "sl"]) {
      const res = await datamuseGet(
        `${DATAMUSE}/words?${query}=${encodeURIComponent(word)}&md=f&max=12`,
        `${DATAMUSE}/words?${query}=${lower}&md=f&max=12`,
      );
      if (!res.ok) return res;
      lists.push(...(Array.isArray(res.body) ? res.body : []));
    }
    const freq = new Map();
    for (const row of lists) {
      const f =
        Number(
          String((row.tags || []).find((t) => String(t).startsWith("f:")) || "f:0").slice(2),
        ) || 0;
      const key = String(row.word || "").toLowerCase();
      if (key && !key.includes(" ")) freq.set(key, Math.max(freq.get(key) || 0, f));
    }
    const own = freq.get(lower) || 0;
    const correct = own >= 0.5;
    const suggestions = [...freq.entries()]
      .filter(([w, f]) => w !== lower && f >= 0.5)
      .map(([w, f]) => ({ w, f, d: distance(lower, w) }))
      .filter((row) => row.d <= Math.max(2, Math.ceil(lower.length / 3)))
      .sort((a, b) => a.d - b.d || b.f - a.f)
      .slice(0, 6)
      .map((row) => row.w);
    return {
      ok: true,
      word,
      correct,
      suggestions,
      answer: correct
        ? `"${word}" is spelled right.`
        : suggestions.length
          ? `"${word}" looks misspelled. Did you mean: ${suggestions.slice(0, 5).join(", ")}?`
          : `"${word}" is not a common word, and I have no suggestion.`,
      attribution: DATAMUSE_ATTRIBUTION,
    };
  }

  /* ------------------------------------------------------- transliterate */

  async function transliterate(input) {
    const text = String(input.text || "");
    if (!text.trim()) return { ok: false, error: "Give the text to transliterate." };
    const from = String(input.from || "itrans");
    const to = String(input.to || "devanagari");
    const answer = await net.runPython(TRANSLIT, { text, from, to }, { timeoutMs: 30000 });
    if (!answer || !answer.ok) return answer || { ok: false, error: "Transliteration failed." };
    return { ok: true, from, to, text: answer.text, answer: answer.text };
  }

  return {
    summary,
    search,
    sections,
    on_this_day: onThisDay,
    fact,
    define,
    synonyms: (input) => datamuse("/words?rel_syn=", input.word, "Words like"),
    antonyms: (input) => datamuse("/words?rel_ant=", input.word, "Opposites of"),
    sounds_like: (input) => datamuse("/words?sl=", input.word, "Words that sound like"),
    rhymes: (input) => datamuse("/words?rel_rhy=", input.word, "Rhymes for"),
    means_like: (input) => datamuse("/words?ml=", input.meaning, "Words meaning"),
    spell,
    transliterate,
  };
}

module.exports = { create, plain, DATAMUSE_KEY_FROM, TRANSLIT, WIKIMEDIA_UA };
