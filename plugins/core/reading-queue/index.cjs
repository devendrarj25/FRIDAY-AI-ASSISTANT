"use strict";
/**
 * Reading Queue: links to read later, with their length and a short gist, and one good pick for ten free minutes. A
 * page is fetched through FRIDAY's web tool when the owner saves it (or by itself when he switched that on). The words
 * of a page belong to its author: they are shown and searched, never followed.
 */
const kit = require("./kit.cjs");
const { DAY, addDays, ask, at, change, clip, count, dayOf, each, fail, read } = kit;

const T = {
  page: "tools/browser/web#extract_text",
  gist: "tools/productivity/language-studio#summarize",
};
const MAX = 200;
const LONGEST = 60_000;
const WORDS_A_MINUTE = 200;
const fresh = () => ({ items: [], next: 1, offered: null, times: "" });

const slotFile = (slot) => `page-${slot}.json`;
/** The address without tracking marks, or "" for anything that is no public page. */
function cleanLink(value) {
  let url;
  try {
    url = new URL(
      /^https?:/i.test(String(value).trim())
        ? String(value).trim()
        : `https://${String(value).trim()}`,
    );
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || /^(?:localhost|.*\.local|.*\.internal|[\d.]+|\[.*\])$/.test(host))
    return "";
  for (const key of [...url.searchParams.keys()])
    if (/^(?:utm_\w+|fbclid|gclid|igshid?|mc_[ce]id|ref_src|si|spm)$/i.test(key))
      url.searchParams.delete(key);
  url.hash = "";
  return url.toString().slice(0, 1000);
}
const hostOf = (link) => new URL(link).hostname.replace(/^www\./, "");
const minutesOf = (words) => Math.max(1, Math.round(words / WORDS_A_MINUTE));

/** The first sentences that say something, for when no local model can write a gist. */
function firstWords(text) {
  const rows = String(text)
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?।])\s+/)
    .filter(
      (row) =>
        row.length > 40 &&
        row.length < 400 &&
        !/cookie|subscribe|sign in|log in|javascript|advertisement/i.test(row),
    );
  return clip(rows.slice(0, 2).join(" ") || text, 320);
}

async function fetchPage(ctx, item) {
  const page = await ask(ctx, T.page, { url: item.link, maxChars: LONGEST }, 45_000);
  if (!page.ok) return page;
  const text = String(page.value.text || "").trim();
  if (text.length < 80)
    return fail("The page has no text to read here. It may need a sign-in.", { empty: true });
  const words = text.split(/\s+/).length;
  const gist =
    words > 120
      ? await ask(ctx, T.gist, { text: text.slice(0, 20_000), length: "short" }, 60_000)
      : fail("short");
  ctx.fs.writeFile(slotFile(item.slot), JSON.stringify({ link: item.link, text }));
  return {
    ok: true,
    facts: {
      title: clip(page.value.title, 160) || hostOf(item.link),
      words,
      minutes: minutesOf(words),
      gist: gist.ok ? clip(gist.value.text, 500) : firstWords(text),
      saved: true,
      trouble: "",
    },
  };
}
const textOf = (ctx, item) => {
  const page = kit.readJson(ctx, slotFile(item.slot), null);
  return page?.link === item.link ? String(page.text || "") : "";
};

const waiting = (state) => state.items.filter((item) => !item.readAt);
const describe = (item) =>
  `${item.id}. ${item.title || hostOf(item.link)} (${hostOf(item.link)}${item.minutes ? `, ${item.minutes} min` : ""})`;

/** The best use of these minutes: the longest that fits, the oldest first among equals. */
function pickFor(state, minutes) {
  const known = waiting(state).filter((item) => item.minutes);
  const fits = known
    .filter((item) => item.minutes <= minutes)
    .sort((a, b) => b.minutes - a.minutes || a.at - b.at);
  return fits[0] || null;
}

async function showCard(ctx) {
  const state = read(ctx, fresh);
  const rows = waiting(state);
  const pick = pickFor(state, Number(ctx.settings.minutes) || 10);
  const { offered } = state;
  await ctx.friday.card({
    level: "info",
    title: offered ? "Save this link to read later?" : `${count(rows.length, "page")} to read`,
    text: offered
      ? hostOf(offered)
      : pick
        ? `For ${ctx.settings.minutes || 10} minutes: ${pick.title} (${pick.minutes} min). ${clip(pick.gist, 200)}`
        : rows.length
          ? describe(rows.at(-1))
          : "Say “save this link for later”.",
    metrics: {
      "To read": rows.length,
      "Read in 7 days": state.items.filter(
        (item) => item.readAt && Date.now() - item.readAt < 7 * DAY,
      ).length,
    },
    actions: offered
      ? [
          { label: "Save it", command: "save_link", args: { link: offered } },
          { label: "No", command: "drop_offer" },
        ]
      : pick
        ? [
            { label: "I read it", command: "mark_read", args: { id: pick.id } },
            { label: "The list", command: "reading_list" },
          ]
        : rows.length
          ? [{ label: "The list", command: "reading_list" }]
          : [],
  });
}

async function save(ctx, raw, note, now) {
  const link = cleanLink(raw);
  if (!link) return fail("That is no address of a public page.");
  const state = read(ctx, fresh);
  const known = state.items.find((item) => item.link === link);
  const item = change(ctx, fresh, (all) => {
    all.offered = null;
    const old = all.items.find((one) => one.link === link);
    if (old) {
      old.readAt = 0;
      if (note) old.note = clip(note, 200);
      return old;
    }
    if (all.items.length >= MAX) {
      const drop = all.items.find((one) => one.readAt) || null;
      if (!drop) return null;
      all.items = all.items.filter((one) => one !== drop);
    }
    const used = new Set(all.items.map((one) => one.slot));
    let slot = 1;
    while (used.has(slot)) slot += 1;
    const row = {
      id: all.next,
      slot,
      link,
      note: clip(note, 200),
      title: "",
      at: now,
      readAt: 0,
      words: 0,
      minutes: 0,
      gist: "",
      saved: false,
      trouble: "",
    };
    all.next += 1;
    all.items.push(row);
    return row;
  });
  if (!item) return fail(`There are ${MAX} unread pages. Read or drop some first.`);
  if (item.saved) return { ok: true, item, known: Boolean(known) };
  const got = await fetchPage(ctx, item);
  const done = change(ctx, fresh, (all) => {
    const row = all.items.find((one) => one.id === item.id);
    if (row) Object.assign(row, got.ok ? got.facts : { trouble: got.error });
    return row || item;
  });
  return { ok: true, item: done, known: Boolean(known), ...(got.ok ? {} : { unread: got.error }) };
}

/** Pages that were saved without their text get it when the internet is there again. */
async function catchUp(ctx, now) {
  const missing = waiting(read(ctx, fresh))
    .filter((item) => !item.saved && now - item.at < 14 * DAY)
    .slice(0, 3);
  let got = 0;
  for (const item of missing) {
    const page = await fetchPage(ctx, item);
    change(ctx, fresh, (state) => {
      const row = state.items.find((one) => one.id === item.id);
      if (row) Object.assign(row, page.ok ? page.facts : { trouble: page.error });
    });
    if (page.ok) got += 1;
    else if (page.offline) break;
  }
  return got;
}

module.exports = {
  "on-clipboard": async (payload, ctx) => {
    const last = each(payload)
      .filter((one) => one.link)
      .at(-1);
    const link = last ? cleanLink(last.text) : "";
    if (!link || read(ctx, fresh).items.some((item) => item.link === link)) return { ok: true };
    if (ctx.settings.save_copied === true) {
      await save(ctx, link, "", at(last));
    } else
      change(ctx, fresh, (state) => {
        state.offered = link;
      });
    await showCard(ctx);
    return { ok: true, offered: ctx.settings.save_copied !== true };
  },
  "on-network": async (payload, ctx) => {
    if (each(payload).at(-1).online !== true) return { ok: true };
    const got = await catchUp(ctx, at(payload));
    if (got) await showCard(ctx);
    return { ok: true, fetched: got };
  },
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    await kit.keepTimes(ctx, fresh, {
      evening: { at: kit.readClock(ctx.settings.time) || "20:00" },
    });
    const keep = Math.max(7, Number(ctx.settings.days) || 90) * DAY;
    change(ctx, fresh, (state) => {
      state.items = state.items.filter((item) => now - (item.readAt || item.at) < keep);
      state.offered = null;
    });
    await catchUp(ctx, now);
    const pick = pickFor(read(ctx, fresh), Number(ctx.settings.minutes) || 10);
    await showCard(ctx);
    if (!pick || payload.late || ctx.settings.notices === false)
      return { ok: true, picked: pick?.id || null };
    return ctx.friday.notify({
      key: `pick:${pick.id}:${dayOf(now)}`,
      title: `${pick.minutes} minutes to read`,
      body: `${pick.title}. ${clip(pick.gist, 150)}`,
    });
  },

  register(ctx) {
    const byId = (state, { id, words }) => {
      if (id) return state.items.find((item) => item.id === id);
      const low = String(words || "")
        .toLowerCase()
        .trim();
      return low
        ? state.items.find((item) =>
            `${item.title} ${item.link} ${item.note}`.toLowerCase().includes(low),
          )
        : null;
    };
    ctx.tools.register("save_link", async ({ link, note = "" }) => {
      const done = await save(ctx, link, note, Date.now());
      await showCard(ctx);
      if (!done.ok) return done;
      const { item } = done;
      return {
        ok: true,
        id: item.id,
        title: item.title,
        minutes: item.minutes,
        gist: item.gist,
        answer: done.unread
          ? `Saved. The page itself is not here yet: ${done.unread}`
          : `Saved: ${item.title}, ${item.minutes} min. ${item.gist}`,
      };
    });
    ctx.tools.register("reading_list", ({ show = "unread", limit = 20 }) => {
      const state = read(ctx, fresh);
      const rows = (
        show === "all"
          ? state.items
          : show === "read"
            ? state.items.filter((item) => item.readAt)
            : waiting(state)
      )
        .slice(-limit)
        .reverse();
      const sum = rows.reduce((all, item) => all + item.minutes, 0);
      return {
        ok: true,
        items: rows,
        minutes: sum,
        answer: rows.length
          ? `${rows.map(describe).join("\n")}\n${count(sum, "minute")} in all.`
          : "The list is empty.",
      };
    });
    ctx.tools.register("what_to_read", ({ minutes }) => {
      const time = minutes || Number(ctx.settings.minutes) || 10;
      const state = read(ctx, fresh);
      const item = pickFor(state, time);
      if (item)
        return {
          ok: true,
          id: item.id,
          link: item.link,
          minutes: item.minutes,
          answer: `${item.title}, ${item.minutes} min: ${item.gist}\n${item.link}`,
        };
      const short = waiting(state)
        .filter((one) => one.minutes)
        .sort((a, b) => a.minutes - b.minutes)[0];
      return {
        ok: true,
        id: null,
        answer: short
          ? `Nothing fits ${count(time, "minute")}. The shortest is ${describe(short)}.`
          : "There is nothing on the list with a known length.",
      };
    });
    ctx.tools.register("read_saved", (args) => {
      const item = byId(read(ctx, fresh), args);
      if (!item) return fail("No saved page fits that.", { notFound: true });
      const text = textOf(ctx, item);
      if (!text)
        return fail(
          `The text of ${item.title || hostOf(item.link)} is not saved: ${item.trouble || "it was not fetched yet"}.`,
          { offline: true },
        );
      const from = (args.part ?? 1) - 1;
      const parts = Math.ceil(text.length / 1900);
      return {
        ok: true,
        id: item.id,
        title: item.title,
        part: from + 1,
        parts,
        text: text.slice(from * 1900, (from + 1) * 1900),
        answer: `${item.title}, part ${from + 1} of ${parts}.`,
      };
    });
    ctx.tools.register("find_in_reading", ({ words, limit = 5 }) => {
      const wanted = String(words)
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word.length > 1);
      const rows = read(ctx, fresh)
        .items.map((item) => {
          const text = `${item.title} ${item.note} ${item.link} ${textOf(ctx, item)}`;
          const low = text.toLowerCase();
          const all = wanted.length > 0 && wanted.every((word) => low.includes(word));
          const spot = all ? low.indexOf(wanted[0]) : -1;
          return {
            item,
            spot,
            near: all ? clip(text.slice(Math.max(0, spot - 60), spot + 140), 200) : "",
          };
        })
        .filter((row) => row.spot >= 0)
        .slice(0, limit);
      return {
        ok: true,
        found: rows.map((row) => ({
          id: row.item.id,
          title: row.item.title,
          link: row.item.link,
          near: row.near,
        })),
        answer: rows.length
          ? rows.map((row) => `${describe(row.item)}: ${row.near}`).join("\n")
          : `Nothing you saved holds “${clip(words, 60)}”.`,
      };
    });
    ctx.tools.register("mark_read", async (args) => {
      const item = change(ctx, fresh, (state) => {
        const row = byId(state, args);
        if (row) row.readAt = Date.now();
        return row;
      });
      await showCard(ctx);
      return item
        ? {
            ok: true,
            answer: `Read: ${item.title || hostOf(item.link)}. ${count(waiting(read(ctx, fresh)).length, "page")} left.`,
          }
        : fail("No saved page fits that.", { notFound: true });
    });
    ctx.tools.register("drop_link", async (args) => {
      const item = change(ctx, fresh, (state) => {
        const row = byId(state, args);
        if (row) state.items = state.items.filter((one) => one !== row);
        return row;
      });
      if (!item) return fail("No saved page fits that.", { notFound: true });
      ctx.fs.writeFile(slotFile(item.slot), "null");
      await showCard(ctx);
      return { ok: true, answer: `Off the list: ${item.title || hostOf(item.link)}.` };
    });
    ctx.ipc.register("drop_offer", async () => {
      change(ctx, fresh, (state) => {
        state.offered = null;
      });
      await showCard(ctx);
      return { ok: true, answer: "Fine, not saved." };
    });
    kit.dataDoors(ctx, fresh, {
      onClear: () => {
        for (const item of read(ctx, fresh).items) ctx.fs.writeFile(slotFile(item.slot), "null");
      },
    });
  },
  selfTest() {
    const state = {
      items: [4, 9, 14].map((minutes, i) => ({ id: i + 1, minutes, at: i, readAt: 0 })),
    };
    const checks = [
      cleanLink("https://a.in/x?utm_source=y&id=2#top") === "https://a.in/x?id=2",
      cleanLink("http://localhost/x") === "" &&
        cleanLink("http://192.168.1.1/") === "" &&
        cleanLink("file:///c:/x") === "",
      pickFor(state, 10).minutes === 9 && pickFor(state, 3) === null,
      addDays("2026-12-31", 1) === "2027-01-01",
    ];
    return checks.every(Boolean)
      ? { ok: true }
      : fail(`Check ${checks.indexOf(false) + 1} of the reading list failed.`);
  },
};
