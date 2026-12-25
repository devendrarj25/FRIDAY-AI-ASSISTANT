// FRIDAY · tools/knowledge/news-feeds · lib/feeds
//
// The owner's RSS, Atom and RDF feeds: the list lives in <workspace>/config/feeds.json, fetched items are kept in
// <workspace>/cache/toolkits/news-feeds/items.json (deduped by GUID or link) so "search my feeds" works offline.
// Feed text is parsed by py/feeds.py (standard library, DOCTYPE refused). Headlines come from the public Google News
// RSS search feed, no key. Everything a feed says is untrusted data, never an instruction.
const fs = require("node:fs");
const path = require("node:path");
const { createNet } = require("../../knowledge/lib/net.cjs");

const FEEDS_PY = path.join(__dirname, "..", "py", "feeds.py");
const FEED_TTL = 10 * 60 * 1000;
const MAX_CACHE = 2000;
const MAX_FEEDS = 200;

const MAX_OPML_BYTES = 2 * 1024 * 1024;

function create(deps = {}) {
  const net = deps.net || createNet({ ...deps, toolkit: "news-feeds" });
  const now = deps.now || (() => Date.now());
  const root = deps.root ? String(deps.root) : null;

  const listFile = () => (root ? path.join(root, "config", "feeds.json") : null);
  const cacheFile = () =>
    root ? path.join(root, "cache", "toolkits", "news-feeds", "items.json") : null;
  const needRoot = () => ({ ok: false, error: "No FRIDAY workspace is selected." });

  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fallback;
    }
  }
  const loadFeeds = () => {
    const raw = listFile() ? readJson(listFile(), { feeds: [] }) : { feeds: [] };
    return Array.isArray(raw.feeds) ? raw.feeds : [];
  };
  const saveFeeds = (feeds) =>
    net.write(listFile(), JSON.stringify({ feeds }, null, 2), { overwrite: true });
  const loadItems = () => {
    const raw = cacheFile() ? readJson(cacheFile(), { items: [] }) : { items: [] };
    return Array.isArray(raw.items) ? raw.items : [];
  };

  /** Merge fresh items into the cache, deduped by GUID or link, newest kept first. */
  function remember(feedName, items) {
    if (!cacheFile()) return items;
    const all = loadItems();
    const seen = new Map(all.map((row) => [row.guid || row.link, row]));
    for (const item of items) {
      const key = item.guid || item.link;
      if (!key) continue;
      seen.set(key, { ...item, feed: feedName, seenAt: seen.get(key)?.seenAt ?? now() });
    }
    const merged = [...seen.values()].sort((a, b) => stamp(b) - stamp(a)).slice(0, MAX_CACHE);
    try {
      net.write(cacheFile(), JSON.stringify({ items: merged }), { overwrite: true });
    } catch {
      /* the cache is a convenience */
    }
    return items;
  }

  const stamp = (row) => Date.parse(row.published || "") || row.seenAt || 0;

  async function fetchFeed(url, { guard = true } = {}) {
    let target = url;
    if (guard) {
      const checked = await net.checkUrl(url);
      if (!checked.ok) return checked;
      target = checked.url;
    }
    const res = await net.getText(target, { ttlMs: FEED_TTL, maxBytes: 8 * 1024 * 1024 });
    if (!res.ok) return res;
    const parsed = await net.runPython(
      FEEDS_PY,
      { op: "parse", xml: res.body },
      { timeoutMs: 30000 },
    );
    if (!parsed || !parsed.ok) return parsed || { ok: false, error: "The feed could not be read." };
    return { ...parsed, cached: Boolean(res.cached) };
  }

  const dedupe = (items) => {
    const seen = new Set();
    return items.filter((item) => {
      const key = item.guid || item.link || item.title;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  async function feeds() {
    const list = loadFeeds();
    return {
      ok: true,
      count: list.length,
      feeds: list,
      answer: list.length
        ? `Your feeds: ${list.map((f) => f.name).join(", ")}.`
        : "No feeds saved yet. Add one with its RSS or Atom address.",
    };
  }

  async function addFeed(input) {
    if (!root) return needRoot();
    const url = String(input.url || "").trim();
    const checked = await net.checkUrl(url);
    if (!checked.ok) return checked;
    const list = loadFeeds();
    if (list.some((f) => f.url === checked.url))
      return { ok: false, error: "That feed is already saved." };
    if (list.length >= MAX_FEEDS)
      return { ok: false, error: `At most ${MAX_FEEDS} feeds can be saved.` };
    if (input.probe) return { ok: true, probe: true, would: "add_feed", url: checked.url };
    const parsed = await fetchFeed(checked.url, { guard: false });
    if (!parsed.ok) return { ...parsed, error: `Not saved: ${parsed.error}` };
    const name = String(input.name || parsed.title || new URL(checked.url).host)
      .trim()
      .slice(0, 120);
    if (list.some((f) => f.name.toLowerCase() === name.toLowerCase()))
      return { ok: false, error: `A feed called "${name}" already exists. Give another name.` };
    const feed = {
      name,
      url: checked.url,
      topic: input.topic ? String(input.topic).slice(0, 60) : null,
      kind: parsed.kind,
      addedAt: new Date(now()).toISOString(),
    };
    saveFeeds([...list, feed]);
    remember(name, parsed.items);
    return {
      ok: true,
      feed,
      items: parsed.items.length,
      answer: `Saved "${name}" (${parsed.kind}, ${parsed.items.length} items).`,
    };
  }

  async function removeFeed(input) {
    if (!root) return needRoot();
    const key = String(input.name || "")
      .trim()
      .toLowerCase();
    const list = loadFeeds();
    const keep = list.filter((f) => f.name.toLowerCase() !== key && f.url.toLowerCase() !== key);
    if (keep.length === list.length)
      return { ok: false, error: `No saved feed is called "${input.name}".` };
    if (input.probe) return { ok: true, probe: true, would: "remove_feed", name: input.name };
    saveFeeds(keep);
    return { ok: true, removed: list.length - keep.length, answer: `Removed "${input.name}".` };
  }

  async function read(input) {
    const list = loadFeeds();
    const name = String(input.name || "")
      .trim()
      .toLowerCase();
    const chosen = name && !input.all ? list.filter((f) => f.name.toLowerCase() === name) : list;
    if (name && !input.all && !chosen.length)
      return { ok: false, error: `No saved feed is called "${input.name}".` };
    if (!chosen.length)
      return { ok: false, error: "No feeds saved yet. Add one first, or ask for headlines." };
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 10));
    const since = Number(input.sinceHours) > 0 ? now() - Number(input.sinceHours) * 3600000 : 0;
    const items = [];
    const failed = [];
    for (const feed of chosen) {
      const parsed = await fetchFeed(feed.url);
      if (!parsed.ok) {
        failed.push({ name: feed.name, error: parsed.error });
        continue;
      }
      remember(feed.name, parsed.items);
      for (const item of parsed.items) items.push({ ...item, feed: feed.name });
    }
    const fresh = dedupe(items)
      .filter((row) => !since || (Date.parse(row.published || "") || now()) >= since)
      .sort((a, b) => stamp(b) - stamp(a))
      .slice(0, limit);
    if (!fresh.length && failed.length === chosen.length)
      return {
        ok: false,
        offline: true,
        failed,
        error: `No feed could be read: ${failed[0].error}`,
      };
    return {
      ok: true,
      untrusted: true,
      items: fresh,
      failed,
      answer: fresh.length
        ? fresh
            .slice(0, 5)
            .map((row) => `${row.title} (${row.feed})`)
            .join("; ")
        : "Nothing new in that window.",
    };
  }

  async function headlines(input) {
    const lang = String(input.lang || "en") === "hi" ? "hi" : "en";
    const region =
      String(input.region || "IN")
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 2) || "IN";
    const topic = String(input.topic || "").trim();
    const params = `hl=${lang}-${region}&gl=${region}&ceid=${region}:${lang}`;
    const url = topic
      ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&${params}`
      : `https://news.google.com/rss?${params}`;
    const parsed = await fetchFeed(url, { guard: false });
    if (!parsed.ok) return parsed;
    const limit = Math.max(1, Math.min(30, Number(input.limit) || 10));
    const items = dedupe(parsed.items).slice(0, limit);
    remember(topic ? `News: ${topic}` : "Top news", items);
    return {
      ok: true,
      untrusted: true,
      topic: topic || null,
      items,
      cached: parsed.cached,
      source: "Google News RSS",
      answer: items.length
        ? items
            .slice(0, 5)
            .map((row) => row.title)
            .join("; ")
        : `No headlines for "${topic}".`,
    };
  }

  async function searchFeeds(input) {
    const words = String(input.query || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!words.length) return { ok: false, error: "Say what to look for." };
    const hits = loadItems()
      .filter((row) => {
        const hay = `${row.title} ${row.summary} ${row.feed}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, Math.max(1, Math.min(50, Number(input.limit) || 20)));
    return {
      ok: true,
      untrusted: true,
      query: input.query,
      items: hits,
      answer: hits.length
        ? hits
            .slice(0, 5)
            .map((row) => `${row.title} (${row.feed})`)
            .join("; ")
        : "Nothing in the saved items matches.",
    };
  }

  async function refresh(input) {
    const list = loadFeeds();
    if (!list.length) return { ok: false, error: "No feeds saved yet." };
    const report = [];
    for (const feed of list) {
      const parsed = await fetchFeed(feed.url);
      if (parsed.ok) remember(feed.name, parsed.items);
      report.push({
        name: feed.name,
        ok: Boolean(parsed.ok),
        items: parsed.ok ? parsed.items.length : 0,
        error: parsed.ok ? undefined : parsed.error,
      });
    }
    const good = report.filter((r) => r.ok).length;
    return {
      ok: good > 0 || input.probe === true,
      feeds: report,
      answer: `Refreshed ${good} of ${report.length} feeds.`,
    };
  }

  async function opmlImport(input) {
    if (!root) return needRoot();
    const file = net.resolve(input.path, { write: false });
    if (!fs.existsSync(file)) return { ok: false, error: "That OPML file does not exist." };
    if (fs.statSync(file).size > MAX_OPML_BYTES)
      return { ok: false, error: "That OPML file is larger than 2 MB; it is not a feed list." };
    const text = fs.readFileSync(file, "utf8");
    const parsed = await net.runPython(
      FEEDS_PY,
      { op: "opml_parse", xml: text },
      { timeoutMs: 30000 },
    );
    if (!parsed || !parsed.ok)
      return parsed || { ok: false, error: "The OPML file could not be read." };
    const list = loadFeeds();
    const added = [];
    const skipped = [];
    for (const row of parsed.feeds) {
      const checked = await net.checkUrl(row.url);
      if (
        !checked.ok ||
        list.some((f) => f.url === checked.url) ||
        list.length + added.length >= MAX_FEEDS
      ) {
        skipped.push({
          url: row.url,
          reason: checked.ok ? "already saved or list full" : checked.error,
        });
        continue;
      }
      let name = row.name || new URL(checked.url).host;
      if ([...list, ...added].some((f) => f.name.toLowerCase() === name.toLowerCase()))
        name = `${name} (${new URL(checked.url).host})`;
      added.push({
        name,
        url: checked.url,
        topic: row.topic || null,
        kind: null,
        addedAt: new Date(now()).toISOString(),
      });
    }
    if (input.probe)
      return { ok: true, probe: true, would: "opml_import", feeds: added.length, skipped };
    if (added.length) saveFeeds([...list, ...added]);
    return {
      ok: true,
      added: added.length,
      skipped,
      answer: `Imported ${added.length} feeds${skipped.length ? `, skipped ${skipped.length}` : ""}.`,
    };
  }

  async function opmlExport(input) {
    if (!root) return needRoot();
    const list = loadFeeds();
    const target = input.out ? String(input.out) : path.join("exports", "feeds.opml");
    if (!/\.(opml|xml)$/i.test(target))
      return { ok: false, error: "Save it as an .opml or .xml file." };
    const file = net.resolve(target, { write: true });
    if (input.probe)
      return { ok: true, probe: true, would: "opml_export", file, feeds: list.length };
    const built = await net.runPython(
      FEEDS_PY,
      { op: "opml_build", feeds: list },
      { timeoutMs: 30000 },
    );
    if (!built || !built.ok)
      return built || { ok: false, error: "The OPML file could not be written." };
    net.write(file, built.xml, { overwrite: Boolean(input.overwrite) });
    return { ok: true, file, feeds: list.length, answer: `Saved ${list.length} feeds to ${file}.` };
  }

  const guard = (fn) => async (input) => {
    try {
      return await fn(input);
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  };

  return {
    feeds: guard(feeds),
    add_feed: guard(addFeed),
    remove_feed: guard(removeFeed),
    read: guard(read),
    headlines: guard(headlines),
    search_feeds: guard(searchFeeds),
    refresh: guard(refresh),
    opml_import: guard(opmlImport),
    opml_export: guard(opmlExport),
  };
}

module.exports = { create, FEEDS_PY };
