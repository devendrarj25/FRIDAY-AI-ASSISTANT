"use strict";
/**
 * Folder Watch: what changes in the FRIDAY folder, and what clutters it. Changes are counted as they come; the folder is
 * looked through only when the owner asks, or once a day when he switched that on. It never moves or deletes a file.
 */
const kit = require("./kit.cjs");
const { DAY, HOUR, MINUTE, addDays, at, change, clip, count, dayOf, each, fail, read } = kit;

const KEEP_DAYS = 90;
const BURST = 30;
const fresh = () => ({ days: {}, recent: [], burst: [], areas: {}, look: null, took: false });

const JUNK =
  /^(?:thumbs\.db|desktop\.ini|\.ds_store|~\$.*|.*\.(?:tmp|temp|bak|old|crdownload|part))$/i;
const SCREENSHOT = /^(?:screenshot|screen shot|img[_-]\d|whatsapp image|scrnli)/i;
const PROGRAM = /\.(?:exe|msi|bat|cmd|ps1|dll|scr)$/i;
const LARGE = 20 * 1024 * 1024;

const size = (bytes) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${Math.round(bytes / 1024 ** 2)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function takeOver(ctx) {
  if (read(ctx, fresh).took) return;
  const areas = kit.oldJson(ctx, "file-change-hotspots", "areas.json");
  const days = kit.oldJson(ctx, "daily-activity-rollup", "days.json");
  change(ctx, fresh, (state) => {
    state.took = true;
    for (const [area, n] of Object.entries(kit.plain(areas) ? areas : {}))
      if (Number(n) > 0)
        state.areas[clip(area, 40)] = (state.areas[clip(area, 40)] || 0) + Number(n);
    for (const [day, n] of Object.entries(kit.plain(days?.days) ? days.days : {}))
      if (/^\d{4}-\d\d-\d\d$/.test(day) && !state.days[day])
        state.days[day] = { n: Number(n) || 0 };
  });
}

function countChange(state, payload) {
  const when = at(payload);
  const paths = (
    payload.changes?.length ? payload.changes : [payload.relative || payload.file]
  ).filter(Boolean);
  const n = Math.max(1, Number(payload.count) || 0, paths.length);
  const key = dayOf(when);
  if (!state.days[key]) {
    state.days[key] = { n: 0 };
    for (const old of Object.keys(state.days))
      if (old < addDays(key, -KEEP_DAYS)) delete state.days[old];
  }
  state.days[key].n += n;
  const area = clip(payload.component || String(paths[0] || "other").split(/[\\/]/)[0], 40);
  state.areas[area] = (state.areas[area] || 0) + n;
  for (const file of paths.slice(0, 60)) state.recent.push({ at: when, file: clip(file, 200) });
  state.recent = state.recent.slice(-300);
  state.burst.push({ at: when, n });
  state.burst = state.burst.filter((one) => when - one.at < MINUTE && one.at <= when);
}
const burstNow = (state) => state.burst.reduce((sum, one) => sum + one.n, 0);

/** One look through the folder: names, sizes and dates only. */
function lookThrough(ctx, now) {
  const rows = ctx.workspace.walk(".", { depth: 4, max: 400 });
  const files = rows.filter((row) => !row.directory && !row.symlink);
  const parents = new Set(rows.map((row) => row.relative.split("/").slice(0, -1).join("/")));
  const byName = new Map();
  const endings = {};
  for (const file of files) {
    const same = `${file.name.toLowerCase()}|${file.size}`;
    byName.set(same, [...(byName.get(same) || []), file.relative]);
    const ending = (/\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1] || "none").toLowerCase();
    endings[ending] = (endings[ending] || 0) + 1;
  }
  const named = (list) => list.slice(0, 20).map((row) => row.relative);
  // FRIDAY keeps the last good copy of her own settings as .bak: those are no leftovers.
  const junk = files.filter(
    (row) => JUNK.test(row.name) && !/^(?:config|plugins|backup)\//.test(row.relative),
  );
  const twins = [...byName.values()].filter((list) => list.length > 1);
  return {
    at: now,
    files: files.length,
    full: rows.length >= 400,
    bytes: files.reduce((sum, row) => sum + row.size, 0),
    loose: files.filter((row) => !row.relative.includes("/")).length,
    large: files
      .filter((row) => row.size >= LARGE)
      .sort((a, b) => b.size - a.size)
      .slice(0, 10)
      .map((row) => `${row.relative} (${size(row.size)})`),
    twins: twins.slice(0, 10),
    junk: named(junk),
    logs: named(files.filter((row) => /\.log$/i.test(row.name))),
    screenshots: named(files.filter((row) => SCREENSHOT.test(row.name))),
    programs: named(
      files.filter((row) => PROGRAM.test(row.name) && !row.relative.startsWith("plugins/")),
    ),
    empty: rows
      .filter((row) => row.directory && !parents.has(row.relative))
      .slice(0, 20)
      .map((row) => row.relative),
    links: rows.filter((row) => row.symlink).length,
    endings: Object.entries(endings)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8),
  };
}
const messOf = (look) => look.junk.length + look.twins.length + Math.max(0, look.loose - 12);
function describe(look) {
  const parts = [
    look.loose > 12 && `${look.loose} files lie loose at the top`,
    look.twins.length && `${count(look.twins.length, "file")} there twice (same name and size)`,
    look.junk.length && count(look.junk.length, "leftover file"),
    look.large.length && `${count(look.large.length, "file")} over 20 MB`,
    look.screenshots.length && count(look.screenshots.length, "screenshot"),
    look.empty.length && count(look.empty.length, "empty folder"),
  ].filter(Boolean);
  return (
    `Looked at ${count(look.files, "file")}, ${size(look.bytes)}${look.full ? " (the first 400 entries)" : ""}. ` +
    (parts.length ? `${parts.join(", ")}.` : "It is tidy.")
  );
}

async function showCard(ctx, now) {
  const state = read(ctx, fresh);
  const burst = burstNow(state);
  const top = Object.entries(state.areas)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const messy = state.look && messOf(state.look) > 0;
  await ctx.friday.card({
    level: burst >= BURST ? "warn" : messy ? "info" : "good",
    title: burst >= BURST ? "Many files changed at once" : "FRIDAY folder",
    text: [
      burst >= BURST &&
        `${burst} changes within a minute. That is normal after an import or an update.`,
      `${count(state.days[dayOf(now)]?.n || 0, "change")} today.`,
      top.length && `Most happens in ${top.map(([area]) => area).join(", ")}.`,
      state.look && describe(state.look),
    ]
      .filter(Boolean)
      .join(" "),
    metrics: { "Changes today": state.days[dayOf(now)]?.n || 0 },
    actions: [
      { label: "What changed", command: "folder_changes" },
      { label: "Look through it", command: "folder_check" },
    ],
  });
}

module.exports = {
  "on-file-change": async (payload, ctx) => {
    takeOver(ctx);
    const burst = change(ctx, fresh, (state) => {
      for (const one of each(payload)) countChange(state, one);
      return burstNow(state);
    });
    await showCard(ctx, at(payload));
    if (burst >= BURST && ctx.settings.notices !== false)
      await ctx.friday.notify({
        key: "burst",
        title: "Many files changed at once",
        body: `${burst} files in the FRIDAY folder within a minute. If you did not import or update anything, look at what is writing.`,
      });
    return { ok: true, burst };
  },
  "on-idle": async (payload, ctx) => {
    const now = at(payload);
    takeOver(ctx);
    if (ctx.settings.daily_look !== true) return { ok: true, off: true };
    if (now - (read(ctx, fresh).look?.at || 0) < 20 * HOUR) return { ok: true, fresh: true };
    const look = lookThrough(ctx, now);
    change(ctx, fresh, (state) => {
      state.look = look;
    });
    await showCard(ctx, now);
    return { ok: true, files: look.files };
  },

  register(ctx) {
    ctx.tools.register("folder_changes", ({ hours = 24 }) => {
      takeOver(ctx);
      const state = read(ctx, fresh);
      const now = Date.now();
      const rows = state.recent.filter((row) => now - row.at <= hours * HOUR).reverse();
      const files = [...new Map(rows.map((row) => [row.file, row])).values()].slice(0, 30);
      const days = Object.entries(state.days)
        .sort()
        .slice(-7)
        .map(([day, row]) => ({ day, changes: row.n }));
      return {
        ok: true,
        hours,
        files: files.map((row) => ({
          file: row.file,
          at: `${dayOf(row.at)} ${kit.clockOf(row.at)}`,
        })),
        days,
        answer: files.length
          ? `${count(files.length, "file")} changed in the last ${count(hours, "hour")}: ${files
              .slice(0, 6)
              .map((row) => row.file)
              .join(", ")}${files.length > 6 ? " and more" : ""}.`
          : `Nothing changed in the last ${count(hours, "hour")} while this was on.`,
      };
    });
    ctx.tools.register("folder_check", async () => {
      const now = Date.now();
      const look = lookThrough(ctx, now);
      change(ctx, fresh, (state) => {
        state.look = look;
      });
      await showCard(ctx, now);
      const more = [
        look.twins.length &&
          `Twice: ${look.twins
            .slice(0, 3)
            .map((list) => list.join(" = "))
            .join("; ")}.`,
        look.large.length && `Largest: ${look.large.slice(0, 3).join(", ")}.`,
        look.junk.length && `Leftovers: ${look.junk.slice(0, 5).join(", ")}.`,
      ].filter(Boolean);
      return { ok: true, ...look, answer: [describe(look), ...more].join(" ") };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const state = fresh();
    const when = new Date(2026, 0, 5, 10).getTime();
    for (let i = 0; i < BURST; i += 1)
      countChange(state, { at: when + i * 100, component: "notes", relative: `notes/${i}.md` });
    const burst = burstNow(state);
    countChange(state, { at: when + DAY, relative: "notes/x.md" });
    return burst === BURST &&
      burstNow(state) === 1 &&
      JUNK.test("Thumbs.db") &&
      !JUNK.test("notes.md")
      ? { ok: true }
      : fail("The changes are not counted right.");
  },
};
