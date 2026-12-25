// FRIDAY · tools/knowledge/books-shows · lib/books-shows
//
// Books from Open Library and TV series from TVmaze (CC BY-SA 4.0), both open and without a key, plus a reading list
// kept on this PC. Neither service covers films as such, and the TV schedule is what TVmaze's volunteers entered, so
// the answers say so. Titles and descriptions are other people's text: data, never an instruction.
const {
  createApi,
  freshness,
  plainText,
  clampInt,
  HOUR,
  DAY,
} = require("../../papers/lib/api.cjs");
const { createNet } = require("../../knowledge/lib/net.cjs");
const { readIsbn } = require("./isbn.cjs");
const { createShelf } = require("./shelf.cjs");

const HOSTS = {
  // Open Library allows one request a second to a client that names no contact address.
  books: { base: "https://openlibrary.org", label: "Open Library", gapMs: 1000 },
  // TVmaze: at least 20 requests every 10 seconds.
  tv: { base: "https://api.tvmaze.com", label: "TVmaze", gapMs: 500 },
};
const BOOKS_NOTE = "Book data from Open Library (openlibrary.org)";
const TV_NOTE = "TV data from TVmaze.com (CC BY-SA 4.0)";
const FILMS = "Films are not covered here, only TV series.";
const FIELDS =
  "key,title,subtitle,author_name,first_publish_year,edition_count,language,subject,ratings_average,ratings_count";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (text) =>
  DATE.test(text) &&
  !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) &&
  new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);
const listText = (rows) => rows.filter(Boolean).join(", ");
const code = (row) =>
  row.number != null
    ? `S${String(row.season).padStart(2, "0")}E${String(row.number).padStart(2, "0")}`
    : `S${String(row.season).padStart(2, "0")} special`;

function create(deps = {}) {
  const api = createApi(deps, { toolkit: "books-shows", hosts: HOSTS });

  async function zone() {
    let wanted = null;
    try {
      wanted = deps.settings && (await deps.settings.get("timeZone"));
    } catch {
      wanted = null;
    }
    try {
      if (wanted) {
        new Intl.DateTimeFormat("en-GB", { timeZone: String(wanted) });
        return String(wanted);
      }
    } catch {
      /* not a time zone: this PC's own is used */
    }
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  }
  const dayIn = (ms, timeZone) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .formatToParts(new Date(ms))
        .map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const clockIn = (ms, timeZone) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(ms));

  /* ------------------------------------------------------------------ books */

  const bookRow = (doc) => ({
    title: plainText(doc.title, 300) + (doc.subtitle ? `: ${plainText(doc.subtitle, 200)}` : ""),
    authors: (doc.author_name || []).slice(0, 6).map((name) => plainText(name, 120)),
    firstPublished: doc.first_publish_year || null,
    editions: doc.edition_count ?? null,
    ...(doc.language ? { languages: doc.language.slice(0, 8) } : {}),
    ...(doc.subject ? { subjects: doc.subject.slice(0, 8).map((row) => plainText(row, 80)) } : {}),
    ...(doc.ratings_count
      ? { rating: Math.round(doc.ratings_average * 10) / 10, ratings: doc.ratings_count }
      : {}),
    url: `https://openlibrary.org${doc.key}`,
  });
  const bookLine = (row) =>
    `${row.title}${row.authors.length ? ` by ${listText(row.authors.slice(0, 2))}` : ""}${row.firstPublished ? ` (${row.firstPublished})` : ""}`;

  const searchBooks = (query, limit) =>
    api.request("books", `/search.json?${query}&fields=${FIELDS}&limit=${limit}`, {
      ttlMs: DAY,
      timeoutMs: 30_000,
    });

  async function bookSearch(input) {
    const text = String(input.query || "").trim();
    if (!text) return { ok: false, error: "Which book? Give a title, an author or a few words." };
    if (/^[\d\sXx-]{10,20}$/.test(text) && readIsbn(text).ok) return bookByIsbn({ isbn: text });
    const limit = clampInt(input.limit, 1, 25, 6);
    const res = await searchBooks(`q=${encodeURIComponent(text)}`, limit);
    if (!res.ok) return res;
    const books = (res.body.docs || []).filter((doc) => doc.title).map(bookRow);
    return {
      ok: true,
      query: text,
      total: res.body.numFound || books.length,
      books,
      ...freshness(res),
      attribution: BOOKS_NOTE,
      answer: books.length
        ? `${books
            .slice(0, 6)
            .map((row, i) => `${i + 1}. ${bookLine(row)}`)
            .join("; ")}.`
        : `Open Library has no book for "${text}". Try fewer words, or the title in another spelling.`,
    };
  }

  async function bookByIsbn(input) {
    const isbn = readIsbn(input.isbn);
    if (!isbn.ok) return isbn;
    const edition = await api.request("books", `/isbn/${isbn.isbn13}.json`, {
      ttlMs: 30 * DAY,
      timeoutMs: 30_000,
    });
    const work = await searchBooks(`q=isbn:${isbn.isbn13}`, 1);
    const doc = work.ok ? (work.body.docs || [])[0] : null;
    if (!edition.ok && !doc) {
      if (edition.notFound && work.ok)
        return {
          ok: false,
          notFound: true,
          isbn13: isbn.isbn13,
          error: `${isbn.isbn13} is a valid ISBN, but Open Library does not know the book.`,
        };
      return edition.notFound ? work : edition;
    }
    const e = edition.ok ? edition.body : {};
    const about = doc ? bookRow(doc) : null;
    const title = plainText(e.title, 300) || about.title;
    const publisher = listText((e.publishers || []).slice(0, 2).map((row) => plainText(row, 120)));
    return {
      ok: true,
      isbn13: isbn.isbn13,
      ...(isbn.isbn10 ? { isbn10: isbn.isbn10 } : {}),
      title: title + (e.subtitle ? `: ${plainText(e.subtitle, 200)}` : ""),
      authors: about ? about.authors : [],
      publisher: publisher || null,
      published: plainText(e.publish_date, 60) || null,
      pages: e.number_of_pages || null,
      languages: (e.languages || [])
        .map((row) =>
          String(row.key || "")
            .split("/")
            .pop(),
        )
        .filter(Boolean),
      firstPublished: about ? about.firstPublished : null,
      subjects: (about && about.subjects) || [],
      url: `https://openlibrary.org${e.key || `/isbn/${isbn.isbn13}`}`,
      ...freshness(edition, work),
      attribution: BOOKS_NOTE,
      answer:
        `ISBN ${isbn.isbn13}: ${title}${about && about.authors.length ? ` by ${listText(about.authors.slice(0, 3))}` : ""}` +
        `${publisher ? `, ${publisher}` : ""}${e.publish_date ? `, ${plainText(e.publish_date, 60)}` : ""}` +
        `${e.number_of_pages ? `, ${e.number_of_pages} pages` : ""}.` +
        `${about && about.firstPublished ? ` First published in ${about.firstPublished}.` : ""}`,
    };
  }

  async function authorBooks(input) {
    const name = String(input.author || "").trim();
    if (!name) return { ok: false, error: "Which author?" };
    const limit = clampInt(input.limit, 1, 50, 12);
    const order =
      input.sort === "new" ? "&sort=new" : input.sort === "old" ? "&sort=old" : "&sort=editions";
    const res = await searchBooks(`author=${encodeURIComponent(name)}${order}`, limit);
    if (!res.ok) return res;
    const books = (res.body.docs || []).filter((doc) => doc.title).map(bookRow);
    if (!books.length)
      return {
        ok: false,
        notFound: true,
        error: `Open Library has no author called "${name}". Check the spelling.`,
      };
    // Several people can share a name: the ones these books name are listed, so a mix-up is visible.
    const words = name.toLowerCase().split(/\s+/);
    const people = [
      ...new Set(
        books
          .flatMap((row) => row.authors)
          .filter((who) => words.some((word) => who.toLowerCase().includes(word))),
      ),
    ];
    return {
      ok: true,
      author: name,
      matchedAuthors: people,
      total: res.body.numFound || books.length,
      books,
      ...freshness(res),
      attribution: BOOKS_NOTE,
      answer:
        `${people[0] || name}, ${input.sort === "new" ? "newest first" : input.sort === "old" ? "oldest first" : "most printed first"}: ` +
        `${books
          .slice(0, 10)
          .map((row) => `${row.title}${row.firstPublished ? ` (${row.firstPublished})` : ""}`)
          .join("; ")}.` +
        ` ${res.body.numFound || books.length} titles in all.` +
        `${people.length > 1 ? ` The list may mix people of a similar name: ${people.slice(0, 5).join(", ")}.` : ""}`,
    };
  }

  /* ------------------------------------------------------------------ shows */

  const showRow = (show) => ({
    title: plainText(show.name, 200),
    language: show.language || null,
    genres: show.genres || [],
    status: show.status || null,
    premiered: show.premiered || null,
    ended: show.ended || null,
    on:
      plainText(
        (show.webChannel && show.webChannel.name) || (show.network && show.network.name) || "",
        120,
      ) || null,
    country:
      (show.network && show.network.country && show.network.country.name) ||
      (show.webChannel && show.webChannel.country && show.webChannel.country.name) ||
      null,
    rating: (show.rating && show.rating.average) || null,
    minutes: show.averageRuntime || show.runtime || null,
    summary: plainText(show.summary, 700) || null,
    url: show.url,
  });
  const showLine = (row) =>
    `${row.title} (${[row.language, row.premiered ? row.premiered.slice(0, 4) : "", row.on].filter(Boolean).join(", ")})`;

  async function showSearch(input) {
    const text = String(input.query || "").trim();
    if (!text) return { ok: false, error: "Which show? Give its name." };
    const res = await api.request("tv", `/search/shows?q=${encodeURIComponent(text)}`, {
      ttlMs: 12 * HOUR,
    });
    if (!res.ok) return res;
    const shows = (Array.isArray(res.body) ? res.body : [])
      .slice(0, clampInt(input.limit, 1, 10, 5))
      .map((row) => showRow(row.show));
    const [top] = shows;
    return {
      ok: true,
      query: text,
      shows,
      note: FILMS,
      ...freshness(res),
      attribution: TV_NOTE,
      answer: top
        ? `${showLine(top)}: ${top.status ? `${top.status.toLowerCase()}. ` : ""}${top.summary ? `${top.summary.slice(0, 350)}${top.summary.length > 350 ? "…" : ""}` : "No summary."}` +
          `${top.rating ? ` Rated ${top.rating} of 10.` : ""}` +
          `${shows.length > 1 ? ` Also found: ${shows.slice(1, 5).map(showLine).join("; ")}.` : ""}`
        : `TVmaze has no show called "${text}". ${FILMS}`,
    };
  }

  /** One show with what `embeds` names; the closest name TVmaze finds. */
  async function oneShow(raw, embeds, ttlMs) {
    const name = String(raw || "").trim();
    if (!name) return { ok: false, error: "Which show?" };
    const res = await api.request(
      "tv",
      `/singlesearch/shows?q=${encodeURIComponent(name)}${embeds.map((one) => `&embed[]=${one}`).join("")}`,
      { ttlMs, maxBytes: 16 * 1024 * 1024 },
    );
    return res.notFound || (res.ok && !res.body)
      ? { ok: false, notFound: true, error: `TVmaze has no show called "${name}". ${FILMS}` }
      : res;
  }

  /** When an episode is on, in the owner's time zone; a show without a set hour has only a date. */
  function airs(episode, timeZone) {
    const at = Date.parse(episode.airstamp || "");
    const timed = Boolean(episode.airtime) && Number.isFinite(at);
    return {
      date: timed ? dayIn(at, timeZone) : episode.airdate || null,
      time: timed ? clockIn(at, timeZone) : null,
      at: Number.isFinite(at) ? at : null,
    };
  }
  const episodeRow = (episode, timeZone) => {
    const when = airs(episode, timeZone);
    return {
      code: code(episode),
      season: episode.season,
      number: episode.number ?? null,
      title: plainText(episode.name, 200),
      date: when.date,
      time: when.time,
      minutes: episode.runtime || null,
      summary: plainText(episode.summary, 300) || null,
    };
  };

  async function showEpisodes(input) {
    const res = await oneShow(input.show, ["episodes"], 12 * HOUR);
    if (!res.ok) return res;
    const timeZone = await zone();
    const all = (res.body._embedded && res.body._embedded.episodes) || [];
    const name = plainText(res.body.name, 200);
    if (!all.length)
      return {
        ok: false,
        notFound: true,
        show: name,
        error: `TVmaze lists no episodes of ${name} yet.`,
      };
    const seasons = [...new Set(all.map((row) => row.season))].sort((a, b) => a - b);
    const season = input.season == null ? seasons[seasons.length - 1] : Number(input.season);
    if (!seasons.includes(season))
      return {
        ok: false,
        notFound: true,
        show: name,
        seasons,
        error: `${name} has no season ${season} on TVmaze. It has ${seasons.length === 1 ? `season ${seasons[0]}` : `seasons ${seasons[0]} to ${seasons[seasons.length - 1]}`}.`,
      };
    const episodes = all
      .filter((row) => row.season === season)
      .map((row) => episodeRow(row, timeZone));
    return {
      ok: true,
      show: name,
      season,
      seasons,
      totalEpisodes: all.length,
      count: episodes.length,
      episodes: episodes.slice(0, 200),
      timeZone,
      url: res.body.url,
      ...freshness(res),
      attribution: TV_NOTE,
      answer:
        `${name}, season ${season} of ${seasons.length}, ${episodes.length} episodes: ` +
        `${episodes
          .slice(0, 12)
          .map(
            (row) => `${row.number ?? "special"}. ${row.title}${row.date ? ` (${row.date})` : ""}`,
          )
          .join("; ")}${episodes.length > 12 ? `; and ${episodes.length - 12} more` : ""}.`,
    };
  }

  async function nextEpisode(input) {
    const res = await oneShow(input.show, ["nextepisode", "previousepisode"], 3 * HOUR);
    if (!res.ok) return res;
    const timeZone = await zone();
    const show = showRow(res.body);
    const embedded = res.body._embedded || {};
    const today = dayIn(api.now(), timeZone);
    const coming = embedded.nextepisode || null;
    const next = coming ? episodeRow(coming, timeZone) : null;
    const last = embedded.previousepisode ? episodeRow(embedded.previousepisode, timeZone) : null;
    const days =
      next && next.date ? Math.round((Date.parse(next.date) - Date.parse(today)) / DAY) : null;
    // A cached or stale copy can name an episode that is already out.
    const past = days != null && days < 0;
    const when = (row) =>
      `${row.date || "a date not set yet"}${row.time ? ` at ${row.time} your time` : ""}`;
    const lastText = last ? ` The last one was ${last.code}, ${last.title}, on ${last.date}.` : "";
    return {
      ok: true,
      show: show.title,
      status: show.status,
      on: show.on,
      next: next && !past ? { ...next, daysLeft: days } : null,
      previous: past ? next : last,
      timeZone,
      url: show.url,
      ...freshness(res),
      attribution: TV_NOTE,
      answer:
        next && !past
          ? `The next episode of ${show.title} is ${next.code}, ${next.title}, on ${when(next)}` +
            `${days === 0 ? " (today)" : days === 1 ? " (tomorrow)" : days > 1 ? ` (in ${days} days)` : ""}${show.on ? `, on ${show.on}` : ""}.`
          : /^Ended$/i.test(show.status || "")
            ? `${show.title} has ended${show.ended ? ` (${show.ended})` : ""}; no more episodes.${lastText}`
            : `No date for the next episode of ${show.title} is known yet.${lastText}`,
    };
  }

  async function tvSchedule(input) {
    const timeZone = await zone();
    const country = String(input.country || "IN")
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{2}$/.test(country))
      return { ok: false, error: "Give the country as two letters, for example IN, US or GB." };
    const said = String(input.date || "today")
      .trim()
      .toLowerCase();
    const today = dayIn(api.now(), timeZone);
    const shift = { today: 0, tomorrow: 1, yesterday: -1 }[said];
    const date =
      shift != null
        ? new Date(Date.parse(`${today}T00:00:00Z`) + shift * DAY).toISOString().slice(0, 10)
        : said;
    if (!realDate(date))
      return { ok: false, error: "Give the date as YYYY-MM-DD, today or tomorrow." };
    const code2 = country === "UK" ? "GB" : country;
    const ask = (path) => api.request("tv", path, { ttlMs: 3 * HOUR, maxBytes: 16 * 1024 * 1024 });
    // Channels, streaming services of that country, and the worldwide ones (an empty country, as TVmaze documents).
    const [air, web, world] = await Promise.all([
      ask(`/schedule?country=${code2}&date=${date}`),
      ask(`/schedule/web?country=${code2}&date=${date}`),
      ask(`/schedule/web?country=&date=${date}`),
    ]);
    if (!air.ok && !web.ok && !world.ok) return air;
    const rows = new Map();
    const take = (res, kind) => {
      for (const episode of res.ok && Array.isArray(res.body) ? res.body : []) {
        const show = episode.show || (episode._embedded && episode._embedded.show);
        if (!show) continue;
        const key = show.id;
        const row = rows.get(key) || {
          show: plainText(show.name, 200),
          language: show.language || null,
          on:
            plainText(
              (show.webChannel && show.webChannel.name) ||
                (show.network && show.network.name) ||
                "",
              120,
            ) || null,
          kind,
          weight: show.weight || 0,
          url: show.url,
          episodes: [],
        };
        const one = episodeRow(episode, timeZone);
        if (row.episodes.some((old) => old.code === one.code)) continue;
        row.episodes.push({ code: one.code, title: one.title, date: one.date, time: one.time });
        rows.set(key, row);
      }
    };
    take(air, "channel");
    take(web, "streaming");
    take(world, "worldwide streaming");
    const language = String(input.language || "")
      .trim()
      .toLowerCase();
    const sorted = [...rows.values()]
      .filter((row) => !language || String(row.language || "").toLowerCase() === language)
      .sort(
        (a, b) =>
          Number(a.kind === "worldwide streaming") - Number(b.kind === "worldwide streaming") ||
          b.weight - a.weight,
      )
      .map(({ weight: _weight, ...row }) => ({ ...row, episodes: row.episodes.slice(0, 20) }));
    const limit = clampInt(input.limit, 1, 60, 20);
    const fresh = freshness(air, web, world);
    const best =
      "TVmaze's volunteers enter these, so many channels, Indian ones above all, are missing.";
    const failed = [air, web, world].some((res) => !res.ok)
      ? " Part of the schedule did not answer."
      : "";
    return {
      ok: true,
      country: code2,
      date,
      timeZone,
      count: sorted.length,
      shows: sorted.slice(0, limit),
      ...fresh,
      note: [fresh.note, best + failed].filter(Boolean).join(" "),
      attribution: TV_NOTE,
      answer: sorted.length
        ? `On ${date} (${code2}, times in ${timeZone}): ${sorted
            .slice(0, 10)
            .map(
              (row) =>
                `${row.show}${row.on ? ` on ${row.on}` : ""} ${row.episodes[0].code}${row.episodes.length > 1 ? ` and ${row.episodes.length - 1} more` : ""}${row.episodes[0].time ? ` at ${row.episodes[0].time}${row.episodes[0].date === date ? "" : ` on ${row.episodes[0].date}`}` : ""}`,
            )
            .join("; ")}. ${best}${failed}`
        : `TVmaze lists nothing for ${code2} on ${date}${language ? ` in ${input.language}` : ""}. ${best}${failed}`,
    };
  }

  const shelf = () => {
    const net = createNet({ ...deps, toolkit: "books-shows" });
    return createShelf({
      root: deps.root,
      now: api.now,
      write: (file, text) =>
        net.write(net.resolve(file, { write: true }), text, { overwrite: true }),
    });
  };

  return {
    book_search: bookSearch,
    book_by_isbn: bookByIsbn,
    author_books: authorBooks,
    show_search: showSearch,
    show_episodes: showEpisodes,
    next_episode: nextEpisode,
    tv_schedule: tvSchedule,
    list_add: (input) => shelf().add(input),
    list: (input) => shelf().list(input),
    list_remove: (input) => shelf().remove(input),
  };
}

module.exports = { create, HOSTS };
