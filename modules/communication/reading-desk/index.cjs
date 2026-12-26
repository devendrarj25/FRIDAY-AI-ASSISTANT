"use strict";
// Reading Desk: the page of the Reading Queue, which keeps the pages and their text, next to FRIDAY's feeds and citations.

const QUEUE = "plugins/installed/reading-queue";
const NEWS = "tools/knowledge/news-feeds";
const ask = (as, tool, args = {}, optional = false) => ({ as, tool, args, optional });
const asks = (...calls) => ({ ok: true, calls });
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const siteOf = (link) => {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const titleOf = (one) => one.title || siteOf(one.link) || one.link || "Page";

function overview(_tools, { show = "unread", feeds = true, given }) {
  if (!given)
    return asks(
      ask("list", `${QUEUE}#reading_list`, { show, limit: 60 }),
      ...(feeds ? [ask("news", `${NEWS}#read`, { all: true, limit: 20 }, true)] : []),
    );
  const items = (given.list.items || []).map((one) => ({
    ...one,
    title: titleOf(one),
    site: siteOf(one.link),
    state: one.readAt
      ? "read"
      : one.saved === false
        ? one.trouble || "the text is not here yet"
        : "saved, readable offline",
  }));
  const news = given.news?.ok ? given.news.items || [] : [];
  const unread = items.filter((one) => !one.readAt);
  const minutes = unread.reduce((sum, one) => sum + (one.minutes || 0), 0);
  const problem =
    given.news && !given.news.ok && !/No feeds saved/.test(given.news.error)
      ? ` The feeds could not be read: ${given.news.error}`
      : "";
  return {
    ok: true,
    answer: `${items.length ? `${many(items.length, "page")}, ${minutes} minutes to read.${unread[0] ? ` First: ${unread[0].title}.` : ""}` : "Nothing is saved to read."}${news.length ? ` ${many(news.length, "headline")} in your feeds.` : ""}${problem}`,
    count: items.length,
    minutes,
    short: unread.filter((one) => one.minutes && one.minutes < 5).length,
    news: given.news?.ok ? news.length : null,
    items,
    headlines: news.map((one) => ({
      title: one.title,
      feed: one.feed || one.source || "",
      at: one.at || one.published || one.date || "",
      link: one.link || "",
    })),
  };
}

/** Without a name it is the unread page that waits longest, found on the list first. */
function open(_tools, { words = "", part = 1, given }) {
  if (!words && !given)
    return asks(ask("list", `${QUEUE}#reading_list`, { show: "unread", limit: 60 }));
  if (!given?.page) {
    const oldest = (given?.list.items || [])
      .filter((one) => one.saved !== false)
      .sort((a, b) => a.at - b.at)[0];
    if (!words && !oldest)
      return {
        ok: false,
        error: "No unread page with its text is saved. Put an address in “Save a page”.",
      };
    return asks(
      ask("page", `${QUEUE}#read_saved`, { ...(words ? { words } : { id: oldest.id }), part }),
    );
  }
  const { page } = given;
  return {
    ok: true,
    answer: `${titleOf(page)}${page.parts > 1 ? `, part ${page.part} of ${page.parts}` : ""}.`,
    text: page.text || "",
  };
}

function find(_tools, { words, given }) {
  if (!given) return asks(ask("hits", `${QUEUE}#find_in_reading`, { words, limit: 20 }));
  const rows = given.hits.found || [];
  return {
    ok: true,
    answer: rows.length ? `In ${many(rows.length, "page")}.` : "Those words are in no saved page.",
    found: rows.map((one) => ({
      title: titleOf(one),
      text: one.near || "",
    })),
  };
}

/** A web page in APA and MLA style. The day it was saved is the day it was looked at; nothing unknown is made up. */
function pageCitation(one) {
  const at = new Date(one.at);
  const day = `${at.getFullYear()}, ${at.toLocaleString("en-US", { month: "long" })} ${at.getDate()}`;
  const mla = `${at.getDate()} ${at.toLocaleString("en-US", { month: "short" })}. ${at.getFullYear()}`;
  const [title, site] = [titleOf(one), siteOf(one.link)];
  return [
    {
      style: "APA",
      text: `${title}. (n.d.). ${site}. Retrieved ${day.split(", ")[1]}, ${at.getFullYear()}, from ${one.link}`,
    },
    { style: "MLA", text: `“${title}.” ${site}, ${one.link}. Accessed ${mla}.` },
  ];
}

function cite(_tools, { what, kind = "paper", given }) {
  if (!given)
    return asks(
      kind === "paper"
        ? ask("paper", "tools/knowledge/papers#cite", { query: what, style: "all" })
        : ask("list", `${QUEUE}#reading_list`, { show: "all", limit: 60 }),
    );
  if (given.list) {
    const wanted = what.toLowerCase().split(/\s+/);
    const hit = (given.list.items || []).find((one) =>
      wanted.every((word) => `${one.title} ${one.link}`.toLowerCase().includes(word)),
    );
    if (!hit) return { ok: false, error: `No saved page fits “${what}”.` };
    return {
      ok: true,
      answer: "Author and date are not known, so check them on the page itself.",
      citations: pageCitation(hit),
    };
  }
  const { paper } = given;
  const all = paper.citations || { APA: paper.apa, MLA: paper.mla, BibTeX: paper.bibtex };
  const citations = Object.entries(all)
    .filter(([, text]) => typeof text === "string" && text)
    .map(([style, text]) => ({ style: style.length < 5 ? style.toUpperCase() : style, text }));
  return {
    ok: true,
    answer: citations.length
      ? "Check it against the paper once."
      : paper.answer || "Nothing to cite.",
    citations,
  };
}

const through = (action, tool = `${QUEUE}#${action}`) =>
  function pass(_tools, { given, ...args }) {
    if (!given) return asks(ask("done", tool, args));
    return { ok: true, answer: given.done.answer };
  };

function selfTest() {
  const seen = overview(null, {
    given: {
      list: {
        items: [
          { title: "", link: "https://www.example.com/a", minutes: 3 },
          { title: "B", link: "https://b.example/x", minutes: 9, readAt: 5 },
        ],
      },
      news: { ok: false, error: "offline" },
    },
  });
  if (
    seen.minutes !== 3 ||
    seen.short !== 1 ||
    seen.items[0].title !== "example.com" ||
    seen.news !== null
  )
    throw new Error(`the list is wrong: ${JSON.stringify(seen)}`);
  const [apa] = pageCitation({
    title: "A page",
    link: "https://example.com/a",
    at: new Date(2026, 11, 5).getTime(),
  });
  if (
    apa.text !==
    "A page. (n.d.). example.com. Retrieved December 5, 2026, from https://example.com/a"
  )
    throw new Error(`the citation is wrong: ${apa.text}`);
  return { ok: true };
}

module.exports = {
  overview,
  save: through("save_link"),
  open,
  choose: through("what_to_read"),
  find,
  done: through("mark_read"),
  remove: through("drop_link"),
  feed: through("", `${NEWS}#add_feed`),
  cite,
  selfTest,
};
