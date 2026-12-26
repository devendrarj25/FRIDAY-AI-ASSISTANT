"use strict";
/**
 * Download Sorter: a new download is looked at, gets a proposed folder and a clean name, and waits. It is moved only
 * when the owner says so, through FRIDAY's own file tool, and Undo puts it back.
 */
const kit = require("./kit.cjs");
const { DAY, ask, at, change, clip, count, dayOf, each, fail, read } = kit;

const T = { inspect: "tools/system/file-safety#inspect_file", move: "tools/filesystem/files#move" };
const fresh = () => ({ waiting: [], moved: [], rules: [], next: 1 });

/** What a file is by its name and its ending; the first that fits. */
const FOLDERS = [
  [
    "Bills",
    /\b(?:invoice|bill|receipt|gst|tax[-_ ]?invoice|recharge|electricity|challan)\b/i,
    /pdf|jpe?g|png|docx?|html?/,
  ],
  ["Statements", /\b(?:statement|passbook|ledger|form[-_ ]?16|26as|ais)\b/i, /pdf|xlsx?|csv/],
  ["Tickets", /\b(?:ticket|boarding|itinerary|booking|pnr|irctc)\b/i, /pdf|pkpass|jpe?g|png/],
  ["Installers", null, /exe|msi|msix|appx|apk|iso/],
  ["Pictures", null, /jpe?g|png|gif|webp|heic|svg|bmp|tiff?/],
  ["Videos", null, /mp4|mkv|mov|avi|webm|m4v/],
  ["Music", null, /mp3|wav|m4a|flac|ogg|aac/],
  ["Archives", null, /zip|rar|7z|tar|gz/],
  ["Sheets", null, /xlsx?|csv|tsv|ods/],
  ["Slides", null, /pptx?|odp|key/],
  ["Documents", null, /pdf|docx?|txt|md|rtf|odt|epub/],
  ["Code", null, /js|ts|py|json|html?|css|java|ipynb|sql/],
];
const endingOf = (name) => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] || "").toLowerCase();
const wordy = (name) => name.replace(/[_.+-]+/g, " ");
function folderFor(name, rules) {
  const low = wordy(name).toLowerCase();
  const own = rules.find((rule) =>
    rule.words.startsWith(".") ? `.${endingOf(name)}` === rule.words : low.includes(rule.words),
  );
  if (own) return own.folder;
  const ending = endingOf(name);
  const hit = FOLDERS.find(
    ([, words, endings]) =>
      (!words || words.test(wordy(name))) && new RegExp(`^(?:${endings.source})$`).test(ending),
  );
  return hit ? hit[0] : "Other";
}

/** A name without the marks a browser or a site leaves in it. The ending stays as it is. */
function cleanName(name) {
  const ending = endingOf(name);
  let stem = ending ? name.slice(0, -ending.length - 1) : name;
  try {
    stem = decodeURIComponent(stem);
  } catch {
    /* a plain % */
  }
  stem = stem
    .replace(/\+/g, " ")
    .replace(/[\\/:*?"<>|\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g, " ")
    .replace(/\s*\(\d{1,2}\)$|\s*-\s*copy(?:\s*\(\d+\))?$/i, "")
    .replace(/\b(?:www\.)?[\w-]+\.(?:com|net|org|in|co)\b\s*[-_]?\s*/i, "")
    .replace(/[-_ ](?:[0-9a-f]{16,}|\d{13,})$/i, "")
    .replace(/_+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "");
  // Windows keeps these names for itself.
  if (!stem || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) return name;
  return `${stem.slice(0, 120)}${ending ? `.${ending}` : ""}`;
}
const folderOf = (file) =>
  file.slice(0, Math.max(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))));
const join = (base, ...parts) =>
  [base.replace(/[\\/]+$/, ""), ...parts].join(base.includes("\\") ? "\\" : "/");
const baseOf = (settings, file) => clip(settings.folder, 300) || folderOf(file);

const pending = (state) => state.waiting;
const describe = (one) =>
  `${one.id}. ${one.name} → ${one.folder}/${one.clean}${one.verdict === "danger" ? " (looks dangerous)" : one.verdict === "careful" ? " (look twice)" : ""}`;

async function showCard(ctx) {
  const state = read(ctx, fresh);
  const rows = pending(state);
  const risky = rows.filter((one) => one.verdict === "danger");
  await ctx.friday.card({
    level: risky.length ? "warn" : "info",
    title: risky.length
      ? "A download looks dangerous"
      : rows.length
        ? `${count(rows.length, "download")} to sort`
        : "Downloads are sorted",
    text: risky.length
      ? `${risky[0].name}: ${risky[0].why || "do not open it"}`
      : rows
          .slice(-3)
          .map((one) => `${one.name} → ${one.folder}`)
          .join("; ") || "New downloads show up here.",
    metrics: { Waiting: rows.length, Moved: state.moved.length },
    actions: rows.length
      ? [
          ...(rows.length > risky.length
            ? [{ label: "Sort them", command: "sort_downloads" }]
            : []),
          { label: "Leave them", command: "skip_download" },
        ]
      : state.moved.length
        ? [{ label: "Undo the last", command: "undo_sort" }]
        : [],
  });
}

async function moveOne(ctx, one) {
  const to = join(one.base, one.folder, one.clean);
  const done = await ask(ctx, T.move, { from: one.path, to }, 0);
  if (!done.ok) return done;
  change(ctx, fresh, (state) => {
    state.waiting = state.waiting.filter((row) => row.id !== one.id);
    state.moved = [...state.moved, { id: one.id, from: one.path, to, at: Date.now() }].slice(-100);
  });
  return { ok: true, to };
}

const pick = (state, { id, words }) => {
  if (id) return pending(state).filter((one) => one.id === id);
  if (!words) return pending(state).filter((one) => one.verdict !== "danger");
  const low = String(words).toLowerCase();
  return pending(state).filter((one) => `${one.name} ${one.folder}`.toLowerCase().includes(low));
};

module.exports = {
  "on-download": async (payload, ctx) => {
    const news = [];
    for (const one of each(payload)) {
      const name = String(one.name || "");
      const file = String(one.path || "");
      if (!name || !file) continue;
      const seen = await ask(ctx, T.inspect, { path: file });
      const verdict = seen.ok ? String(seen.value.level || "") : "";
      const row = change(ctx, fresh, (state) => {
        const item = {
          id: state.next,
          name: clip(name, 200),
          path: file,
          bytes: Number(one.bytes) || 0,
          at: at(one),
          folder: folderFor(name, state.rules),
          clean: ctx.settings.clean_names === false ? name : cleanName(name),
          base: baseOf(ctx.settings, file),
          verdict: ["danger", "careful"].includes(verdict) ? verdict : "",
          ...(seen.ok
            ? { why: clip((seen.value.reasons || [])[0] || "", 200) }
            : { unchecked: clip(seen.error, 120) }),
        };
        state.next += 1;
        state.waiting = [...state.waiting.filter((old) => old.path !== file), item].slice(-100);
        return item;
      });
      news.push(row);
    }
    await showCard(ctx);
    const risky = news.find((one) => one.verdict === "danger");
    if (risky)
      await ctx.friday.notify({
        key: `danger:${risky.path}`,
        level: "warn",
        title: "Do not open this download",
        body: `${risky.name}: ${risky.why}`,
      });
    else if (news.length && ctx.settings.notices === true)
      await ctx.friday.notify({
        key: `new:${news[0].path}`,
        title: `${count(news.length, "new download")}`,
        body: `${news[0].name} belongs in ${news[0].folder}.`,
      });
    return { ok: true, waiting: news.length };
  },
  "on-schedule": async (payload, ctx) => {
    const now = at(payload);
    change(ctx, fresh, (state) => {
      state.waiting = state.waiting.filter((one) => now - one.at < 30 * DAY);
    });
    const { waiting } = read(ctx, fresh);
    await showCard(ctx);
    if (waiting.length >= 5 && ctx.settings.reminder !== false)
      await ctx.friday.notify({
        key: `many:${dayOf(now)}`,
        title: `${count(waiting.length, "download")} to sort`,
        body: "Say “sort my downloads” and I put each into its folder.",
      });
    return { ok: true, waiting: waiting.length };
  },

  register(ctx) {
    ctx.tools.register("downloads_waiting", () => {
      const rows = pending(read(ctx, fresh));
      return {
        ok: true,
        downloads: rows,
        answer: rows.length ? rows.map(describe).join("\n") : "No download waits to be sorted.",
      };
    });
    ctx.tools.register("sort_downloads", async ({ id, words, folder, name }) => {
      const rows = pick(read(ctx, fresh), { id, words });
      if (!rows.length)
        return {
          ok: true,
          moved: 0,
          answer:
            "No download fits that. Files that look dangerous are moved only by their number.",
        };
      if (name && (/[\\/:*?"<>|]/.test(name) || rows.length > 1))
        return fail("A new name is for one file and has no folder in it.");
      const moved = [];
      for (const one of rows.slice(0, 25)) {
        const ending = endingOf(one.name);
        const wanted = {
          ...one,
          folder: folder ? clip(folder, 60).replace(/[\\/:*?"<>|]+/g, " ") : one.folder,
          clean: name
            ? endingOf(name) === ending || !ending
              ? name
              : `${name}.${ending}`
            : one.clean,
        };
        const done = await moveOne(ctx, wanted);
        if (!done.ok) {
          await showCard(ctx);
          const error = `${one.name} was not moved: ${done.error}`;
          return moved.length
            ? {
                ok: true,
                moved: moved.length,
                stopped: error,
                answer: `${count(moved.length, "file")} moved, then it stopped. ${error}`,
              }
            : { ...done, error };
        }
        moved.push(done.to);
      }
      await showCard(ctx);
      return {
        ok: true,
        moved: moved.length,
        files: moved,
        answer: `${count(moved.length, "file")} moved: ${moved.slice(0, 4).join(", ")}${moved.length > 4 ? " and more" : ""}. Undo puts them back.`,
      };
    });
    ctx.tools.register("skip_download", async ({ id, words }) => {
      const gone = change(ctx, fresh, (state) => {
        const drop = new Set(
          (id || words ? pick(state, { id, words }) : pending(state)).map((one) => one.id),
        );
        state.waiting = state.waiting.filter((one) => !drop.has(one.id));
        return drop.size;
      });
      await showCard(ctx);
      return {
        ok: true,
        skipped: gone,
        answer: gone ? `${count(gone, "download")} left where they are.` : "No download fits that.",
      };
    });
    ctx.tools.register("undo_sort", async ({ id }) => {
      const { moved } = read(ctx, fresh);
      const last = id ? moved.find((one) => one.id === id) : moved.at(-1);
      if (!last) return { ok: true, undone: false, answer: "There is nothing to undo." };
      const done = await ask(ctx, T.move, { from: last.to, to: last.from }, 0);
      if (!done.ok) return { ...done, error: `It was not put back: ${done.error}` };
      change(ctx, fresh, (state) => {
        state.moved = state.moved.filter((one) => one !== last && one.to !== last.to);
      });
      await showCard(ctx);
      return { ok: true, undone: true, answer: `Back where it was: ${last.from}.` };
    });
    ctx.tools.register("download_rule", ({ words, into, remove = false }) => {
      const key = String(words).trim().toLowerCase();
      const folder = clip(into, 60)
        .replace(/[\\/:*?"<>|]+/g, " ")
        .replace(/^[\s.]+|[\s.]+$/g, "");
      if (!remove && !folder)
        return fail("Say which folder inside Downloads these files go to, like Bills.");
      change(ctx, fresh, (state) => {
        state.rules = state.rules.filter((rule) => rule.words !== key);
        if (!remove) state.rules = [{ words: key, folder }, ...state.rules].slice(0, 60);
        for (const one of state.waiting) one.folder = folderFor(one.name, state.rules);
      });
      return {
        ok: true,
        answer: remove ? `The rule for “${key}” is gone.` : `Files with “${key}” go to ${folder}.`,
      };
    });
    ctx.tools.register("download_rules", () => {
      const { rules } = read(ctx, fresh);
      return {
        ok: true,
        rules,
        answer: rules.length
          ? rules.map((rule) => `${rule.words} → ${rule.folder}`).join("\n")
          : "No rule of your own yet. FRIDAY sorts by the kind of file.",
      };
    });
    kit.dataDoors(ctx, fresh);
  },
  selfTest() {
    const checks = [
      folderFor("tax_invoice_Dec.pdf", []) === "Bills",
      folderFor("setup.exe", []) === "Installers",
      folderFor("notes.pdf", [{ words: "notes", folder: "Study" }]) === "Study",
      cleanName("My%20Report_final (2).pdf") === "My Report final.pdf",
      cleanName("con.txt") === "con.txt",
      join("C:\\Users\\a\\Downloads", "Bills", "x.pdf") === "C:\\Users\\a\\Downloads\\Bills\\x.pdf",
    ];
    const bad = checks.indexOf(false);
    return bad < 0 ? { ok: true } : fail(`Rule ${bad + 1} sorts wrong.`);
  },
};
