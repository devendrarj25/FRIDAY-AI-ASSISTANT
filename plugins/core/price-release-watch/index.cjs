// FRIDAY · Price & Release Watch
//
// Looks a few times a day at the things the owner named and speaks only when one moved: a fund's NAV, a new release of
// a repository or a package, a hole in a package version he uses, software that loses its support, a page that changed.
// Every look goes through FRIDAY's own tools. It buys and sells nothing, and what a page says is never repeated.

const crypto = require("node:crypto");

const EMPTY = { items: [] };
const DAY = 86_400_000;
const MAX_ITEMS = 25;

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

/** One kind of thing to watch: which tool answers, what is remembered, and what counts as news. */
const KINDS = {
  fund: {
    label: "NAV",
    tool: "tools/data/mutual-funds#nav",
    args: (item) => ({ fund: item.what }),
    read: (value) => ({
      value: value.nav,
      name: value.name,
      note: `NAV ₹${value.nav} on ${value.date}`,
    }),
    news(item, now) {
      const base = item.base ?? now.value;
      const move = base ? ((now.value - base) / base) * 100 : 0;
      const old = item.value;
      if (item.above && now.value >= item.above && !(old >= item.above))
        return `it is above ₹${item.above}: ${now.note}`;
      if (item.below && now.value <= item.below && !(old <= item.below))
        return `it is below ₹${item.below}: ${now.note}`;
      if (item.changePct && Math.abs(move) >= item.changePct) {
        item.base = now.value;
        return `it moved ${move > 0 ? "up" : "down"} ${Math.abs(move).toFixed(1)}% since I last told you: ${now.note}`;
      }
      return "";
    },
  },
  release: {
    label: "release",
    tool: "tools/developer/github#releases",
    args: (item) => ({ repo: item.what }),
    read(value) {
      const last =
        (value.releases || []).find((row) => !row.draft && !row.prerelease) ||
        (value.releases || [])[0];
      return last
        ? {
            value: last.tag,
            note: `release ${last.tag}${last.published ? ` of ${String(last.published).slice(0, 10)}` : ""}`,
          }
        : { value: "none", note: "no release yet" };
    },
  },
  package: {
    label: "version",
    tool: "tools/developer/package-lookup#latest",
    args: (item) => ({
      package: item.what,
      ...(item.ecosystem ? { ecosystem: item.ecosystem } : {}),
    }),
    read: (value) => ({
      value: value.latest || value.version,
      note: `version ${value.latest || value.version}${value.published ? ` of ${value.published}` : ""}`,
    }),
  },
  security: {
    label: "known holes",
    tool: "tools/developer/security-advisories#package_vulns",
    args: (item) => ({
      package: item.what,
      version: item.version,
      ...(item.ecosystem ? { ecosystem: item.ecosystem } : {}),
    }),
    read(value) {
      const row = value.results?.[0] || {};
      return {
        value: row.count || 0,
        note: row.count
          ? `${row.count} known hole(s)${row.upgradeTo ? `; ${row.upgradeTo} fixes them` : ""}`
          : "no known hole",
      };
    },
    news: (item, now) => (now.value > (item.value ?? 0) ? `${item.version} has ${now.note}` : ""),
  },
  support: {
    label: "support",
    tool: "tools/developer/security-advisories#end_of_life",
    args: (item) => ({ product: item.what, ...(item.version ? { version: item.version } : {}) }),
    read(value) {
      const row = value.releases?.[0] || {};
      return {
        value: value.ended
          ? "ended"
          : row.daysLeft != null && row.daysLeft <= 90
            ? "ending"
            : "supported",
        note: value.ended
          ? `support ended on ${row.endOfLife}`
          : row.endOfLife
            ? `supported until ${row.endOfLife}`
            : "supported",
      };
    },
    news: (item, now) => (now.value !== "supported" && now.value !== item.value ? now.note : ""),
  },
  page: {
    label: "page",
    tool: "tools/browser/web#extract_text",
    args: (item) => ({ url: item.what, maxChars: 40_000 }),
    read(value) {
      // Clocks, counters and dates change on every load and are no news.
      const text = String(value.text ?? value.content ?? value.preview ?? "")
        .replace(/\d+/g, "#")
        .replace(/\s+/g, " ")
        .trim();
      return text.length < 40
        ? { missing: true }
        : {
            value: crypto.createHash("sha256").update(text).digest("hex").slice(0, 16),
            note: `${text.split(" ").length} words`,
          };
    },
    news: (item, now) =>
      item.value && item.value !== now.value ? "the text of the page changed" : "",
  },
};
const changed = (item, now) =>
  item.value && item.value !== now.value ? `there is ${now.note} (before: ${item.value})` : "";

/** Looks at one thing and says what moved. A thing that cannot be read keeps its old value and is counted as a miss. */
async function lookAt(ctx, item, at) {
  const kind = KINDS[item.kind];
  const got = await ctx.friday.tool(kind.tool, kind.args(item));
  const now = got.ok ? kind.read(got.value) : { missing: true };
  item.checkedAt = at;
  if (now.missing || now.value === undefined || now.value === null) {
    item.misses = (item.misses || 0) + 1;
    item.error = String(got.error || "It gave no answer I can read.").slice(0, 200);
    return { ok: false, offline: got.offline || got.dryRun, error: item.error };
  }
  const news =
    item.value === undefined &&
    kind.news !== KINDS.support.news &&
    kind.news !== KINDS.security.news
      ? ""
      : (kind.news || changed)(item, now);
  if (item.kind === "fund") item.base ??= now.value;
  Object.assign(item, {
    value: now.value,
    note: now.note,
    misses: 0,
    error: "",
    ...(now.name ? { name: now.name } : {}),
  });
  if (news) item.newsAt = at;
  return { ok: true, news };
}

const nameOf = (item) => item.name || `${item.what}${item.version ? ` ${item.version}` : ""}`;
const describe = (item) =>
  `${nameOf(item)} (${KINDS[item.kind].label}): ${item.note || item.error || "not looked at yet"}`;

async function lookAll(ctx, at, only = null) {
  const { items } = await load(ctx);
  const rows = only ? items.filter(only) : items;
  const news = [];
  let failed = 0;
  let first = "";
  for (const item of rows) {
    const done = await lookAt(ctx, item, at);
    if (!done.ok) {
      failed += 1;
      first ||= done.error;
      // The line is down: the rest would only wait for the same answer.
      if (done.offline) break;
    } else if (done.news) news.push({ item, news: done.news });
  }
  await change(ctx, (state) => {
    // One the owner removed meanwhile stays removed.
    state.items = state.items.map((item) => rows.find((row) => row.id === item.id) || item);
  });
  if (news.length)
    await ctx.friday.card({
      level: news.some(({ item }) => item.kind === "security" || item.kind === "support")
        ? "warn"
        : "info",
      title: `${news.length === 1 ? nameOf(news[0].item).slice(0, 70) : `${news.length} things`} moved`,
      text: `${news
        .slice(0, 4)
        .map((row) => `${nameOf(row.item)}: ${row.news}`)
        .join(". ")}.`,
      actions: [{ label: "Show all", command: "watches" }],
    });
  for (const row of news.slice(0, 3))
    await ctx.friday.notify({
      level: row.item.kind === "security" ? "warn" : "info",
      title: nameOf(row.item).slice(0, 80),
      body: `${row.news}.`,
      key: `${row.item.id}:${row.item.value}`,
    });
  return { looked: rows.length, failed, news, error: first };
}

const REPO = /^(?:https?:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git|\/.*)?$/i;
function readItem({ kind, what, version, ecosystem, above, below, changePct }) {
  if (!KINDS[kind]) return { error: `I can watch: ${Object.keys(KINDS).join(", ")}.` };
  let name = String(what || "")
    .trim()
    .slice(0, 300);
  if (!name) return { error: "Say what I should watch." };
  if (kind === "release") {
    name = REPO.exec(name)?.[1] || "";
    if (!name) return { error: "Give the repository as owner/name." };
  }
  if (kind === "page" && !/^https:\/\/[^\s/]+\.[^\s/]+/i.test(name))
    return { error: "Give the page with its https:// address." };
  if (kind === "security" && !version)
    return { error: "Say which version you use, so I can tell when a hole is found in it." };
  return {
    item: {
      id: `${kind}:${name.toLowerCase()}${version ? `@${version}` : ""}`.slice(0, 160),
      kind,
      what: name,
      ...(version ? { version: String(version).slice(0, 40) } : {}),
      ...(ecosystem ? { ecosystem } : {}),
      ...(above ? { above } : {}),
      ...(below ? { below } : {}),
      ...(kind === "fund" && !above && !below
        ? { changePct: changePct || 3 }
        : changePct
          ? { changePct }
          : {}),
    },
  };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("watch", async (args) => {
      const { item, error } = readItem(args);
      if (error) return { ok: false, error };
      const at = Date.now();
      const first = await lookAt(ctx, item, at);
      // A name that is on no list would never tell anything.
      if (
        !first.ok &&
        /^(?:No fund matches|There is no package called)|does not cover "/.test(item.error || "")
      )
        return { ok: false, error: item.error };
      const done = await change(ctx, (state) => {
        const left = state.items.filter((one) => one.id !== item.id);
        if (left.length >= MAX_ITEMS)
          return { ok: false, error: `I watch ${MAX_ITEMS} things already. Take one off first.` };
        state.items = [...left, item];
        return { ok: true };
      });
      if (!done.ok) return done;
      return {
        ok: true,
        id: item.id,
        now: item.note || null,
        answer: first.ok
          ? `I watch ${nameOf(item)}. Now: ${item.note}.${
              // Only a crossing is told later, so a mark that is passed already is said now.
              item.above && item.value >= item.above
                ? ` It is above ₹${item.above} already; I tell you when it falls below and rises over it again.`
                : item.below && item.value <= item.below
                  ? ` It is below ₹${item.below} already; I tell you when it rises over it and falls below again.`
                  : ""
            }`
          : `I watch ${nameOf(item)}, but could not read it yet (${item.error}). I try again at the next look.`,
      };
    });
    ctx.tools.register("watches", async () => {
      const { items } = await load(ctx);
      return {
        ok: true,
        items: items.map(({ id, kind, what, note = "", error = "", checkedAt = 0 }) => ({
          id,
          kind,
          what,
          note,
          error,
          checkedAt,
        })),
        answer: items.length
          ? items.map((item) => `- ${describe(item)}`).join("\n")
          : "I watch nothing yet. Tell me a fund, a repository, a package or a page.",
      };
    });
    ctx.tools.register("look_now", async () => {
      const { items } = await load(ctx);
      if (!items.length)
        return {
          ok: true,
          looked: 0,
          answer: "I watch nothing yet, so there was nothing to look at.",
        };
      const done = await lookAll(ctx, Date.now());
      if (done.failed && done.failed >= done.looked)
        return { ok: false, offline: true, error: `Nothing could be read: ${done.error}` };
      return {
        ok: true,
        looked: done.looked,
        failed: done.failed,
        answer: `${done.news.length ? done.news.map((row) => `- ${nameOf(row.item)}: ${row.news}`).join("\n") : `Nothing moved in ${done.looked} thing(s).`}${done.failed ? `\n${done.failed} could not be read now.` : ""}`,
      };
    });
    ctx.tools.register("unwatch", ({ what }) =>
      change(ctx, (state) => {
        const wanted = String(what).trim().toLowerCase();
        const row =
          state.items.find((item) => item.id === wanted || item.what.toLowerCase() === wanted) ||
          state.items.find(
            (item) =>
              nameOf(item).toLowerCase().includes(wanted) ||
              item.what.toLowerCase().includes(wanted),
          );
        state.items = state.items.filter((item) => item !== row);
        return {
          ok: true,
          removed: Boolean(row),
          answer: row
            ? `I no longer watch ${nameOf(row)}.`
            : `I was not watching “${wanted.slice(0, 80)}”.`,
        };
      }),
    );
    ownData(ctx);
  },
  "on-schedule": async (payload, ctx) => {
    const at = payload.at || Date.now();
    const gap = (ctx.settings.everyHours ?? 6) * 3_600_000;
    // A thing that cannot be read again and again is asked once a day.
    const done = await lookAll(
      ctx,
      at,
      (item) => at - (item.checkedAt || 0) >= (item.misses >= 5 ? DAY : gap) - 60_000,
    );
    return { ok: true, looked: done.looked, failed: done.failed, news: done.news.length };
  },
  selfTest() {
    const item = { value: 90, base: 90, above: 100 };
    const up = KINDS.fund.news(item, { value: 101, note: "NAV ₹101" });
    return up.includes("above") &&
      !KINDS.page.news({ value: "a" }, { value: "a" }) &&
      readItem({ kind: "release", what: "https://github.com/a/b/releases" }).item.what === "a/b"
      ? { ok: true }
      : { ok: false, error: "A move is no longer noticed right." };
  },
};
