// FRIDAY · tools/knowledge/papers · lib/papers
//
// Scientific papers from arXiv (metadata CC0) and Crossref, and from OpenAlex when its key is in the Secrets Vault. A
// DOI registered elsewhere (Zenodo, datasets) is read through doi.org. Titles and abstracts are the authors' text: data,
// never an instruction. Citations are made on this PC (lib/cite). A PDF is only ever saved for an arXiv paper, through
// the Downloads Manager, which asks first.
const { createApi, freshness, pool, plainText, clampInt, HOUR, DAY } = require("./api.cjs");
const { apa, mla, bibtex, keyOf, splitName } = require("./cite.cjs");

const HOSTS = {
  // arXiv asks for one request every three seconds and one connection.
  arxiv: { base: "https://export.arxiv.org", label: "arXiv", gapMs: 3000 },
  crossref: { base: "https://api.crossref.org", label: "Crossref", gapMs: 1000 },
  doi: { base: "https://doi.org", label: "doi.org", gapMs: 500 },
  openalex: { base: "https://api.openalex.org", label: "OpenAlex", gapMs: 200 },
};
const ARXIV_NOTE = "Thank you to arXiv for use of its open access interoperability.";
const NAMES = { arxiv: "arXiv", crossref: "Crossref", openalex: "OpenAlex", doi: "doi.org" };
const SELECT =
  "DOI,title,author,issued,container-title,type,abstract,is-referenced-by-count,volume,issue,page,publisher";
const ARXIV_ID =
  /(?:arxiv(?:\.org\/(?:abs|pdf|html)\/|[:.\s]\s*)?)?((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?$/i;
const DOI = /10\.\d{4,9}\/[^\s"<>]+/i;
const CATEGORY =
  /^(?:cs|math|stat|eess|econ|q-bio|q-fin|physics|astro-ph|cond-mat|nlin)\.[A-Za-z-]{2,20}$|^(?:hep-(?:ph|th|ex|lat)|gr-qc|quant-ph|nucl-(?:th|ex)|math-ph)$/;

/** `{ arxivId }`, `{ doi }` or `{}` for what a text names: an arXiv number or link, a DOI or its link. */
function readId(raw) {
  const text = String(raw || "").trim();
  const doi = DOI.exec(text);
  if (doi) {
    // A closing bracket or a full stop after the DOI belongs to the sentence, unless the bracket opened inside it.
    let value = doi[0].replace(/[.,;:'’”]+$/, "");
    while (/[)\]]$/.test(value) && value.split(/[([]/).length < value.split(/[)\]]/).length)
      value = value.slice(0, -1).replace(/[.,;:]+$/, "");
    const inside = /^10\.48550\/arxiv\.(.+)$/i.exec(value);
    return inside ? { arxivId: inside[1].replace(/v\d+$/, "") } : { doi: value };
  }
  const arxiv = ARXIV_ID.exec(
    // "arXiv:1706.03762v5 [cs.CL] 6 Dec 2017" is the stamp on the paper's first page.
    text.replace(/[?#].*$/, "").replace(/\s+\[[a-z-]+(?:\.[a-z-]+)?\].*$/i, ""),
  );
  return arxiv ? { arxivId: arxiv[1] } : {};
}

const tag = (xml, name) => {
  const hit = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return hit ? hit[1] : "";
};

/** The papers of an arXiv Atom answer. */
function parseAtom(xml) {
  const text = String(xml || "");
  const total = Number(tag(text, "opensearch:totalResults")) || 0;
  const entries = text.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  const works = [];
  for (const entry of entries) {
    const id = /arxiv\.org\/abs\/(.+)$/.exec(plainText(tag(entry, "id"), 300));
    if (!id) {
      if (/api\/errors/.test(tag(entry, "id")))
        return { total: 0, works: [], error: plainText(tag(entry, "summary"), 200) };
      continue;
    }
    const arxivId = id[1].replace(/v\d+$/, "");
    const published = tag(entry, "published").slice(0, 10);
    const journal = plainText(tag(entry, "arxiv:journal_ref"), 300);
    works.push({
      title: plainText(tag(entry, "title"), 500),
      authors: (entry.match(/<author>[\s\S]*?<\/author>/g) || []).map((one) =>
        splitName(plainText(tag(one, "name"), 200)),
      ),
      year: Number(published.slice(0, 4)) || null,
      published,
      updated: tag(entry, "updated").slice(0, 10) || null,
      type: "preprint",
      abstract: plainText(tag(entry, "summary"), 6000),
      category: (/<arxiv:primary_category[^>]*term="([^"]+)"/.exec(entry) || [])[1] || null,
      ...(journal ? { publishedIn: journal } : {}),
      ...(plainText(tag(entry, "arxiv:comment"), 300)
        ? { comment: plainText(tag(entry, "arxiv:comment"), 300) }
        : {}),
      doi: plainText(tag(entry, "arxiv:doi"), 200) || null,
      arxivId,
      url: `https://arxiv.org/abs/${arxivId}`,
      pdf: `https://arxiv.org/pdf/${arxivId}`,
      source: "arxiv",
    });
  }
  return { total, works };
}

/** A Crossref work, or the citation JSON of doi.org (the same field names, some as plain text). */
function crossrefWork(row, source = "crossref") {
  const one = (value) => (Array.isArray(value) ? value[0] : value) || "";
  const date = (row.issued && row.issued["date-parts"] && row.issued["date-parts"][0]) || [];
  const doi = String(row.DOI || "").toLowerCase();
  const subtitle = plainText(one(row.subtitle), 300);
  const title = plainText(one(row.title), 500);
  return {
    title:
      subtitle && !title.toLowerCase().includes(subtitle.toLowerCase())
        ? `${title}: ${subtitle}`
        : title,
    authors: (row.author || [])
      .map((who) =>
        who.family
          ? { given: plainText(who.given || "", 200), family: plainText(who.family, 200) }
          : { name: plainText(who.name || who.literal || "", 200) },
      )
      .filter((who) => who.family || who.name),
    year: Number(date[0]) || null,
    published: date[0] ? date.map((part) => String(part).padStart(2, "0")).join("-") : null,
    type: row.type || null,
    venue: plainText(one(row["container-title"]), 300) || null,
    volume: row.volume || null,
    issue: row.issue || null,
    pages: row.page || null,
    publisher: plainText(row.publisher || "", 200) || null,
    abstract: plainText(row.abstract || "", 6000).replace(/^Abstract[:.]?\s+/i, ""),
    citations: row["is-referenced-by-count"] ?? null,
    doi,
    url: `https://doi.org/${doi}`,
    source,
  };
}

/** OpenAlex keeps an abstract as word positions. */
function openalexAbstract(index) {
  if (!index || typeof index !== "object") return "";
  const words = [];
  for (const [word, places] of Object.entries(index))
    for (const at of Array.isArray(places) ? places : []) if (at < 5000) words[at] = word;
  return plainText(words.filter(Boolean).join(" "), 6000);
}

function openalexWork(row) {
  const doi = String(row.doi || "")
    .replace(/^https?:\/\/doi\.org\//i, "")
    .toLowerCase();
  const spot = row.primary_location || {};
  const arxiv =
    readId(doi).arxivId ||
    readId(/arxiv\.org/.test(spot.landing_page_url || "") ? spot.landing_page_url : "").arxivId;
  const biblio = row.biblio || {};
  return {
    title: plainText(row.display_name || row.title, 500),
    authors: (row.authorships || []).map((one) =>
      splitName(plainText(one.author && one.author.display_name, 200)),
    ),
    year: row.publication_year || null,
    published: row.publication_date || null,
    type: row.type === "article" ? "journal-article" : row.type || null,
    venue: plainText((spot.source && spot.source.display_name) || "", 300) || null,
    volume: biblio.volume || null,
    issue: biblio.issue || null,
    pages: [biblio.first_page, biblio.last_page].filter(Boolean).join("-") || null,
    publisher: null,
    abstract: openalexAbstract(row.abstract_inverted_index),
    citations: row.cited_by_count ?? null,
    doi: arxiv ? null : doi || null,
    ...(arxiv ? { arxivId: arxiv, pdf: `https://arxiv.org/pdf/${arxiv}` } : {}),
    url: arxiv ? `https://arxiv.org/abs/${arxiv}` : doi ? `https://doi.org/${doi}` : row.id,
    source: "openalex",
  };
}

const wordsOf = (text) =>
  String(text || "")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];

/** How much of the search the title says, 0 to 1. */
function titleFit(query, title) {
  const asked = [...new Set(wordsOf(query))];
  const has = new Set(wordsOf(title));
  return asked.length ? asked.filter((word) => has.has(word)).length / asked.length : 0;
}

const nameOf = (one) => one.name || [one.given, one.family].filter(Boolean).join(" ");
const whoText = (work) => {
  const names = work.authors.map(nameOf);
  return names.length > 3
    ? `${names[0]} and ${names.length - 1} others`
    : names.join(", ") || "no author named";
};
const cutAbstract = (text, max) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function create(deps = {}) {
  const api = createApi(deps, { toolkit: "papers", hosts: HOSTS });

  const shown = (work, abstractMax = 600) => {
    const { authors, abstract, ...rest } = work;
    const clean = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value != null && value !== ""),
    );
    return {
      ...clean,
      authors: authors.slice(0, 25).map(nameOf),
      ...(authors.length > 25 ? { authorCount: authors.length } : {}),
      abstract: abstract ? cutAbstract(abstract, abstractMax) : null,
    };
  };
  const credit = (works) => {
    const from = [...new Set(works.map((work) => work.source))];
    return [
      from.includes("arxiv") ? ARXIV_NOTE : "",
      from.some((name) => name !== "arxiv")
        ? `Metadata from ${from
            .filter((name) => name !== "arxiv")
            .map((name) => NAMES[name])
            .join(" and ")}.`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  };

  async function arxiv(params) {
    const query = Object.entries(params)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
    const res = await api.request("arxiv", `/api/query?${query}`, {
      text: true,
      accept: "application/atom+xml",
      ttlMs: 6 * HOUR,
      timeoutMs: 30_000,
    });
    if (!res.ok) return res;
    const parsed = parseAtom(res.body);
    if (parsed.error) return { ok: false, error: `arXiv did not accept that: ${parsed.error}` };
    if (!/<feed[\s>]/.test(res.body))
      return { ok: false, error: "arXiv sent something FRIDAY cannot read." };
    return { ...res, ...parsed };
  }

  /** arXiv's own search words: every word must be there; text in quotes stays together. */
  function arxivTerms(text, field = "all") {
    const parts = String(text).match(/"[^"]+"|[^\s"]+/g) || [];
    return parts
      .map((part) =>
        part
          .replace(/[^\p{L}\p{M}\p{N}\s.'-]/gu, " ")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter((part) => part && !/^(?:and|or|andnot|the|a|an|of|on|in|for|with|to)$/i.test(part))
      .map((part) => `${field}:${/\s/.test(part) ? `"${part}"` : part}`)
      .join(" AND ");
  }

  /**
   * arXiv ranks loose words poorly, so the words as one phrase of the title come first ("attention is all you need");
   * a second request for papers that hold every word follows only when that did not fill the page.
   */
  async function searchArxiv(text, input, count, wanted = count) {
    const limits = [input.author ? arxivTerms(`"${input.author}"`, "au") : ""];
    if (input.yearFrom || input.yearTo)
      limits.push(
        `submittedDate:[${input.yearFrom || 1991}01010000 TO ${input.yearTo || 2100}12312359]`,
      );
    const ask = (terms) =>
      arxiv({
        search_query: [terms, ...limits].filter(Boolean).join(" AND "),
        start: 0,
        max_results: count,
        sortBy: "relevance",
      });
    const words = arxivTerms(text);
    if (!words) return input.author ? ask("") : { ok: true, works: [], total: 0 };
    if (text.includes('"') || !words.includes(" AND ")) return ask(words);
    const phrase = await ask(arxivTerms(`"${text}"`, "ti"));
    if (!phrase.ok || phrase.works.length >= wanted) return phrase;
    const loose = await ask(words);
    if (!loose.ok) return phrase;
    const seen = new Set(phrase.works.map((work) => work.arxivId));
    return {
      ...phrase,
      cached: phrase.cached && loose.cached,
      stale: phrase.stale || loose.stale,
      total: loose.total,
      works: [...phrase.works, ...loose.works.filter((work) => !seen.has(work.arxivId))],
    };
  }

  async function searchCrossref(text, input, count) {
    const filter = [
      input.yearFrom ? `from-pub-date:${input.yearFrom}` : "",
      input.yearTo ? `until-pub-date:${input.yearTo}` : "",
    ]
      .filter(Boolean)
      .join(",");
    const res = await api.request(
      "crossref",
      `/works?rows=${count}&select=${SELECT}${text ? `&query.bibliographic=${encodeURIComponent(text)}` : ""}` +
        `${input.author ? `&query.author=${encodeURIComponent(input.author)}` : ""}${filter ? `&filter=${filter}` : ""}`,
      { ttlMs: 6 * HOUR, timeoutMs: 30_000 },
    );
    if (!res.ok) return res;
    const message = res.body.message || {};
    return {
      ...res,
      total: message["total-results"] || 0,
      works: (message.items || [])
        .filter((row) => row.title && row.title[0])
        .map((row) => crossrefWork(row)),
    };
  }

  async function searchOpenalex(text, input, count) {
    if (!(await api.hasSecret("openalex.key")))
      return {
        ok: false,
        needsKey: true,
        error:
          "OpenAlex needs a free key. Make one at openalex.org/settings/api and save it in the Secrets Vault as openalex.key, or search arXiv and Crossref without a key.",
      };
    const filter = [
      input.yearFrom ? `from_publication_date:${input.yearFrom}-01-01` : "",
      input.yearTo ? `to_publication_date:${input.yearTo}-12-31` : "",
    ]
      .filter(Boolean)
      .join(",");
    // OpenAlex searches one text: an author's name goes in with the words.
    const words = [text, input.author].filter(Boolean).join(" ");
    const res = await api.request(
      "openalex",
      `/works?search=${encodeURIComponent(words)}&per-page=${count}${filter ? `&filter=${filter}` : ""}`,
      {
        secret: { id: "openalex.key", header: "authorization", prefix: "Bearer" },
        timeoutMs: 30_000,
      },
    );
    if (!res.ok) return res;
    return {
      ...res,
      total: (res.body.meta && res.body.meta.count) || 0,
      works: (res.body.results || []).filter((row) => row.display_name).map(openalexWork),
    };
  }

  const SEARCHERS = { arxiv: searchArxiv, crossref: searchCrossref, openalex: searchOpenalex };

  /** The same paper from two services once: by DOI, arXiv number or title and year. The fuller row keeps its place. */
  function merge(lists, query) {
    const rows = [];
    lists.forEach((works) => {
      works.forEach((work, at) => {
        const title = wordsOf(work.title).join(" ");
        // A reprint years later is another record: its DOI must not end up in a citation of the first paper.
        const near = (other) => !work.year || !other.year || Math.abs(work.year - other.year) <= 3;
        const same = rows.find(
          ({ work: other }) =>
            (work.doi && work.doi === other.doi) ||
            (work.arxivId && work.arxivId === other.arxivId) ||
            (title.length > 15 &&
              near(other) &&
              wordsOf(other.title).join(" ") === title &&
              wordsOf(work.authors[0] && nameOf(work.authors[0])).pop() ===
                wordsOf(other.authors[0] && nameOf(other.authors[0])).pop()),
        );
        if (!same) {
          rows.push({ work, at });
          return;
        }
        same.at = Math.min(same.at, at);
        // The published record leads (its year, journal and pages belong together); the preprint adds its abstract.
        const [lead, other] = same.work.type === "preprint" ? [work, same.work] : [same.work, work];
        same.work = { ...lead };
        for (const [key, value] of Object.entries(other))
          if (same.work[key] == null || same.work[key] === "") same.work[key] = value;
      });
    });
    return rows
      .map((row) => ({ ...row, fit: titleFit(query, row.work.title) }))
      .sort((a, b) => Math.round(b.fit * 4) - Math.round(a.fit * 4) || a.at - b.at)
      .map((row) => row.work);
  }

  async function find(input, limit) {
    const text = String(input.query || "").trim();
    const author = String(input.author || "").trim();
    const years = { yearFrom: input.year_from, yearTo: input.year_to, author };
    const source = input.source || "auto";
    const names =
      source === "auto"
        ? ["arxiv", (await api.hasSecret("openalex.key")) ? "openalex" : "crossref"]
        : [source];
    const count = Math.min(50, Math.max(limit, 5));
    const got = await Promise.all(names.map((name) => SEARCHERS[name](text, years, count, limit)));
    if (got.every((res) => !res.ok)) return got[0];
    return {
      ok: true,
      got,
      works: merge(
        got.map((res) => (res.ok ? res.works : [])),
        text || author,
      ),
      silent: names.filter((_, i) => !got[i].ok).map((name) => NAMES[name]),
      names: names.filter((_, i) => got[i].ok).map((name) => NAMES[name]),
    };
  }

  const line = (work) =>
    `${work.title} (${whoText(work)}, ${work.year || "no year"}${work.venue ? `, ${work.venue}` : work.arxivId ? ", arXiv" : ""})`;

  async function search(input) {
    if (!String(input.query || input.author || "").trim())
      return {
        ok: false,
        error: "What should the papers be about? Give a few words or an author.",
      };
    if (input.year_from && input.year_to && input.year_from > input.year_to)
      return { ok: false, error: "The first year is after the last year." };
    const limit = clampInt(input.limit, 1, 25, 8);
    const got = await find(input, limit);
    if (!got.ok) return got;
    const works = got.works.slice(0, limit);
    const fresh = freshness(...got.got);
    const missed = got.silent.length ? `No answer from ${got.silent.join(" and ")}.` : "";
    return {
      ok: true,
      query: String(input.query || input.author).trim(),
      count: works.length,
      papers: works.map((work) => shown(work, 400)),
      ...fresh,
      ...(missed ? { note: [fresh.note, missed].filter(Boolean).join(" ") } : {}),
      attribution: credit(works),
      answer: works.length
        ? `${works
            .slice(0, 6)
            .map((work, i) => `${i + 1}. ${line(work)}`)
            .join("; ")}.${missed ? ` ${missed}` : ""}`
        : `No paper found for "${String(input.query || input.author).trim()}" on ${got.names.join(" and ")}.${missed ? ` ${missed}` : ""}`,
    };
  }

  async function byArxiv(id) {
    const res = await arxiv({ id_list: id, max_results: 1 });
    if (!res.ok) return res;
    return res.works.length
      ? { ...res, work: res.works[0] }
      : { ok: false, notFound: true, error: `arXiv has no paper ${id}.` };
  }

  async function byDoi(doi) {
    // Crossref keeps the "/" of a DOI in the path; every other sign is encoded.
    const path = doi.split("/").map(encodeURIComponent).join("/");
    const res = await api.request("crossref", `/works/${path}`, { ttlMs: 7 * DAY });
    if (res.ok) return { ...res, work: crossrefWork(res.body.message) };
    if (!res.notFound && !res.rateLimited) return res;
    // Crossref is busy, or the DOI is registered with another agency (Zenodo, DataCite): doi.org sends the facts from there.
    const other = await api.request("doi", `/${path}`, {
      accept: "application/vnd.citationstyles.csl+json",
      ttlMs: 7 * DAY,
    });
    if (other.ok && other.body && other.body.title)
      return { ...other, work: crossrefWork({ ...other.body, DOI: other.body.DOI || doi }, "doi") };
    if (!res.notFound) return res;
    return other.ok || other.notFound
      ? { ok: false, notFound: true, error: `No paper is registered under the DOI ${doi}.` }
      : other;
  }

  /** One paper by its arXiv number, DOI, link, or title (the closest title, only when it really is close). */
  async function onePaper(raw) {
    const text = String(raw || "").trim();
    if (!text) return { ok: false, error: "Which paper? Give its title, DOI or arXiv number." };
    const id = readId(text);
    if (id.arxivId) return byArxiv(id.arxivId);
    if (id.doi) return byDoi(id.doi);
    const got = await find({ query: text.replace(/^["“”']|["“”']$/g, "") }, 10);
    if (!got.ok) return got;
    const [top] = got.works;
    if (!top || titleFit(text, top.title) < 0.6 || titleFit(top.title, text) < 0.4)
      return {
        ok: false,
        notFound: true,
        suggestions: got.works
          .slice(0, 5)
          .map((work) => ({ title: work.title, year: work.year, url: work.url })),
        error:
          `No paper with a title close to "${cutAbstract(text, 120)}" was found.` +
          `${top ? ` The nearest: ${got.works.slice(0, 3).map(line).join("; ")}.` : ""}`,
      };
    // The exact title comes first; the search row can lack volume and pages, so the full record is read.
    // Several papers can share a title: the most cited one is meant, and an arXiv paper (which has no count here) goes
    // before one that hardly anyone cites.
    const weight = (work) => work.citations ?? (work.arxivId ? 500 : 0);
    const named = got.works
      .filter((work) => wordsOf(work.title).join(" ") === wordsOf(text).join(" "))
      .sort((a, b) => weight(b) - weight(a));
    const exact = named[0] || top;
    const sameTitle = named.slice(1, 5).map((work) => ({
      title: work.title,
      authors: whoText(work),
      year: work.year,
      url: work.url,
    }));
    const full = exact.doi ? await byDoi(exact.doi) : null;
    return full && full.ok
      ? {
          ...full,
          work: { ...full.work, abstract: full.work.abstract || exact.abstract },
          byTitle: true,
          sameTitle,
        }
      : { ok: true, work: exact, byTitle: true, sameTitle, ...freshness(...got.got) };
  }

  /** What to check when a paper was found by its title: the others that carry the same one. */
  const titleNote = (found) =>
    !found.byTitle
      ? ""
      : found.sameTitle.length
        ? `Found by its title, which others share: ${found.sameTitle.map((row) => `${row.authors}, ${row.year || "no year"} (${row.url})`).join("; ")}.`
        : "Found by its title: check that it is the paper you mean.";

  const paperAnswer = (found) => {
    const { work } = found;
    return {
      ok: true,
      ...shown(work, 5000),
      ...(found.sameTitle && found.sameTitle.length ? { sameTitle: found.sameTitle } : {}),
      ...freshness(found),
      attribution: credit([work]),
      answer:
        `${line(work)}.` +
        `${work.citations != null ? ` Cited ${Number(work.citations).toLocaleString("en-US")} times (Crossref and OpenAlex counts differ).` : ""}` +
        `${work.abstract ? ` ${cutAbstract(work.abstract, 700)}` : " No abstract is given here; read it at the link."} ${work.url}`,
    };
  };

  async function paper(input) {
    const found = await onePaper(input.query);
    return found.ok ? paperAnswer(found) : found;
  }

  async function resolveDoi(input) {
    const id = readId(input.doi);
    if (!id.doi && !id.arxivId)
      return { ok: false, error: 'That is not a DOI. One looks like "10.1038/nature14539".' };
    const found = id.arxivId ? await byArxiv(id.arxivId) : await byDoi(id.doi);
    return found.ok ? paperAnswer(found) : found;
  }

  async function recentInTopic(input) {
    const topic = String(input.topic || "").trim();
    if (!topic)
      return { ok: false, error: 'Which topic? For example "diffusion models" or "cs.CL".' };
    const limit = clampInt(input.limit, 1, 25, 8);
    const query = CATEGORY.test(topic)
      ? `cat:${topic}`
      : arxivTerms(/\s/.test(topic) && !topic.includes('"') ? `"${topic}"` : topic, "abs");
    if (!query) return { ok: false, error: "Give the topic in a few words." };
    const res = await arxiv({
      search_query: query,
      sortBy: "submittedDate",
      sortOrder: "descending",
      start: 0,
      max_results: limit,
    });
    if (!res.ok) return res;
    const days = input.days == null ? null : clampInt(input.days, 1, 365, 30);
    const since = days ? new Date(api.now() - days * DAY).toISOString().slice(0, 10) : "";
    const works = res.works.filter((work) => work.published >= since);
    return {
      ok: true,
      topic,
      count: works.length,
      papers: works.map((work) => shown(work, 500)),
      ...freshness(res),
      attribution: ARXIV_NOTE,
      answer: works.length
        ? `Newest on arXiv about ${topic}: ${works
            .slice(0, 6)
            .map((work) => `${work.title} (${whoText(work)}, ${work.published})`)
            .join("; ")}. These are preprints: most are not reviewed yet.`
        : `arXiv has no paper about ${topic}${days ? ` from the last ${days} days` : ""}.` +
          `${days && res.works[0] ? ` The newest is from ${res.works[0].published}: ${res.works[0].title}.` : ""}`,
    };
  }

  async function cite(input) {
    const found = await onePaper(input.query);
    if (!found.ok) return found;
    const { work } = found;
    const style = input.style || "all";
    const out = {
      ...(style === "apa" || style === "all" ? { apa: apa(work) } : {}),
      ...(style === "mla" || style === "all" ? { mla: mla(work) } : {}),
      ...(style === "bibtex" ? { bibtex: bibtex(work) } : {}),
    };
    return {
      ok: true,
      title: work.title,
      year: work.year,
      url: work.url,
      citations: out,
      ...(found.sameTitle && found.sameTitle.length ? { sameTitle: found.sameTitle } : {}),
      ...freshness(found),
      attribution: credit([work]),
      answer:
        `${Object.entries(out)
          .map(([name, text]) => (style === "all" ? `${name.toUpperCase()}: ${text}` : text))
          .join("\n")}` + `${found.byTitle ? `\n${titleNote(found)}` : ""}`,
    };
  }

  async function bibtexFor(input) {
    const wanted = [
      ...new Set(
        String(input.query || "")
          .split(/\r?\n|;/)
          .flatMap((row) => {
            // Several numbers on one line are several papers; a title may hold a comma.
            const parts = row.split(/[\s,]+/).filter(Boolean);
            return parts.length > 1 &&
              parts.every((part) => readId(part).doi || readId(part).arxivId)
              ? parts
              : [row];
          })
          .map((row) => row.trim())
          .filter(Boolean),
      ),
    ];
    if (!wanted.length)
      return { ok: false, error: "Which papers? Give a DOI, an arXiv number or a title." };
    if (wanted.length > 10) return { ok: false, error: "At most ten papers at a time." };
    const found = await pool(wanted, 1, onePaper);
    const good = found.filter((row) => row.ok);
    const missed = wanted
      .map((text, i) => (found[i].ok ? null : { asked: text.slice(0, 160), error: found[i].error }))
      .filter(Boolean);
    if (!good.length) return found[0];
    const keys = new Map();
    const entries = good.map(({ work }) => {
      const base = keyOf(work);
      const seen = keys.get(base) || 0;
      keys.set(base, seen + 1);
      return { key: seen ? `${base}${String.fromCharCode(97 + seen)}` : base, work };
    });
    const text = entries.map(({ key, work }) => bibtex(work, key)).join("\n\n");
    return {
      ok: true,
      count: entries.length,
      keys: entries.map((row) => row.key),
      bibtex: text,
      ...(missed.length ? { missed } : {}),
      ...freshness(...good),
      attribution: credit(good.map((row) => row.work)),
      answer:
        `${text}${missed.length ? `\n\nNot found: ${missed.map((row) => row.asked).join("; ")}.` : ""}` +
        `${good.some((row) => row.byTitle) ? "\n\nFound by title: check that they are the papers you mean." : ""}`,
    };
  }

  async function savePdf(input) {
    const found = await onePaper(input.query);
    if (!found.ok) return found;
    const { work } = found;
    if (!work.arxivId)
      return {
        ok: false,
        url: work.url,
        error: `FRIDAY saves PDFs only from arXiv. "${work.title}" is on its publisher's page: ${work.url}`,
      };
    const url = `https://arxiv.org/pdf/${work.arxivId}`;
    const name = `${keyOf(work)}-${work.arxivId.replace(/[^\w.-]+/g, "-")}.pdf`;
    if (input.probe) return { ok: true, probe: true, would: "save_pdf", url, name };
    if (typeof deps.invoke !== "function")
      return {
        ok: false,
        error: "The Downloads Manager is not reachable here, so nothing was saved.",
      };
    const got = await deps.invoke("tools/network/downloads#add", { url, name });
    if (!got || !got.ok)
      return {
        ok: false,
        url,
        error: `Nothing was saved: ${(got && got.error) || "the Downloads Manager gave no answer."}`,
      };
    return {
      ok: true,
      title: work.title,
      url,
      name,
      download: got,
      attribution: ARXIV_NOTE,
      answer: `The PDF of "${work.title}" is downloading as ${name}. Ask for your downloads to see when it is done. The paper stays under its authors' copyright.`,
    };
  }

  return {
    search,
    paper,
    by_doi: resolveDoi,
    recent_in_topic: recentInTopic,
    cite,
    bibtex: bibtexFor,
    save_pdf: savePdf,
  };
}

module.exports = { create, parseAtom, readId, crossrefWork, HOSTS };
