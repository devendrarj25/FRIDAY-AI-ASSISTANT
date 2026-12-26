// FRIDAY · Creator Desk
//
// The pipeline of a one-person channel: what is an idea, what is being cut, what is ready and when it goes out. A new
// video in Downloads is offered to the project it belongs to, checked before the upload and can get its captions. It
// uploads and posts nothing: that click stays the owner's.

const path = require("node:path");

const EMPTY = { videos: [], published: [], exports: [] };
const DAY = 86_400_000;
const STAGES = ["idea", "script", "record", "edit", "ready", "published"];
const VIDEO = /^(?:mp4|mov|mkv|webm|avi|m4v)$/i;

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

const two = (n) => String(n).padStart(2, "0");
const dayOf = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** Midday of a day written 2027-03-12 or 12/3/2027, or null when there is no such day. */
function readDay(text) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(text || "").trim());
  const indian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(text || "").trim());
  const [y, m, d] = iso
    ? iso.slice(1).map(Number)
    : indian
      ? [+indian[3], +indian[2], +indian[1]]
      : [];
  const at = y ? new Date(y, m - 1, d, 12) : null;
  return at && at.getMonth() === m - 1 && at.getDate() === d ? at.getTime() : null;
}
const daysUntil = (at, now) => Math.round((at - readDay(dayOf(now))) / DAY);
const inWords = (days) =>
  days === 0
    ? "today"
    : days === 1
      ? "tomorrow"
      : days < 0
        ? `${-days} day(s) ago`
        : `in ${days} days`;

/** Tells about the same thing at most once in `days`; one that was held back (a call, quiet hours) is tried again. */
async function tellAgain(ctx, at, key, days, note) {
  const { told = {} } = await load(ctx);
  if (at - (told[key] || 0) < days * DAY - 3_600_000) return false;
  const { shown } = await ctx.friday.notify({ ...note, key });
  if (shown)
    await change(ctx, (state) => {
      const all = Object.entries({ ...state.told, [key]: at }).sort((a, b) => b[1] - a[1]);
      state.told = Object.fromEntries(all.slice(0, 60));
    });
  return shown === true;
}

const fold = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
function find(videos, wanted) {
  const name = fold(wanted);
  if (!name) return null;
  return (
    videos.find((row) => fold(row.title) === name) ||
    videos.find((row) => fold(row.title).includes(name) || name.includes(fold(row.title))) ||
    // “diwali-vlog-final2.mp4” belongs to “Diwali vlog in Jaipur”: two real words in common are enough.
    videos.find((row) => {
      const words = new Set(
        fold(row.title)
          .split(" ")
          .filter((word) => word.length > 3),
      );
      return name.split(" ").filter((word) => words.has(word)).length >= 2;
    }) ||
    null
  );
}

/** What a title gains or loses. The numbers are YouTube's own limit and the length phones show; the rest is craft. */
function readTitle(title) {
  const text = String(title || "").trim();
  const length = [...text].length;
  const letters = text.replace(/[^A-Za-z]/g, "");
  const caps = text
    .split(/\s+/)
    .filter((word) => word.length > 3 && word === word.toUpperCase() && /[A-Z]/.test(word)).length;
  const issues = [
    length > 100 && `YouTube cuts at 100 characters; this has ${length}`,
    length <= 100 &&
      length > 60 &&
      `phones show about 60 characters; this has ${length}, so the main words must come first`,
    length > 0 && length < 20 && "it is very short: say what the viewer gets",
    letters.length > 12 && letters === letters.toUpperCase() && "all capitals read as shouting",
    letters !== letters.toUpperCase() && caps > 2 && "more than two shouted words",
    /!{2,}|\?{2,}/.test(text) && "one ! or ? is enough",
    (text.match(/\p{Extended_Pictographic}/gu) || []).length > 2 && "too many emojis",
    /\b(?:you won'?t believe|shocking|gone wrong|must watch|viral)\b/i.test(text) &&
      "worn-out bait words lose trust",
    /#\w+.*#\w+.*#\w+/.test(text) && "hashtags belong in the description",
  ].filter(Boolean);
  const good = [
    /\d/.test(text) && "a number",
    /\b(?:how|why|what|kaise|kyun|kya)\b|कैसे|क्यों/i.test(text) && "a question the viewer has",
    /[|:–-]\s/.test(text) && "a clear second part",
  ].filter(Boolean);
  return {
    length,
    issues,
    good,
    score: Math.max(0, Math.min(100, 85 + good.length * 5 - issues.length * 20)),
  };
}

const oneLine = (row, now) =>
  `${row.title} (${row.stage}${row.at ? `, goes out ${inWords(daysUntil(row.at, now))}` : ", no date"}${row.checked === false ? ", check failed" : ""})`;

/** What is late or too near for its stage. */
function risks(videos, now) {
  const needs = { idea: 6, script: 5, record: 4, edit: 2, ready: 0 };
  return videos.filter((row) => row.at && daysUntil(row.at, now) < needs[row.stage]);
}

async function board(ctx, now) {
  const state = await load(ctx);
  const open = [...state.videos].sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
  const goal = ctx.settings.perWeek ?? 1;
  const week = state.published.filter((row) => now - row.at < 7 * DAY).length;
  const late = risks(open, now);
  await ctx.friday.card(
    open.length
      ? {
          level: late.length ? "warn" : "info",
          title: late.length
            ? `“${late[0].title.slice(0, 60)}” is running late`
            : `${open.length} video(s) in work`,
          text: `${open
            .slice(0, 4)
            .map((row) => oneLine(row, now))
            .join(". ")}. Published this week: ${week} of ${goal}.`,
          metrics: { inWork: open.length, publishedThisWeek: week, goal },
          actions: open[0]
            ? [
                {
                  label: "Move the first one on",
                  command: "move_on",
                  args: { title: open[0].title.slice(0, 100) },
                },
              ]
            : [],
        }
      : null,
  );
  return { open, late, week, goal };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("add_video", async ({ title, date, stage = "idea", place = "youtube" }) => {
      const at = date ? readDay(date) : null;
      if (date && at === null)
        return { ok: false, error: "Give the day like 2027-01-20 or 20/1/2027." };
      const name = String(title).trim().slice(0, 140);
      const done = await change(ctx, (state) => {
        const old = state.videos.find((row) => fold(row.title) === fold(name));
        if (!old && state.videos.length >= 60)
          return { ok: false, error: "Sixty videos are open already. Publish or drop some first." };
        const row = {
          ...old,
          title: name,
          stage,
          place,
          at: at ?? old?.at ?? null,
          since: Date.now(),
        };
        state.videos = [...state.videos.filter((one) => one !== old), row];
        return { ok: true, video: row };
      });
      if (!done.ok) return done;
      await board(ctx, Date.now());
      return { ...done, answer: `Noted: ${oneLine(done.video, Date.now())}.` };
    });
    ctx.tools.register("upload_calendar", async () => {
      const now = Date.now();
      const { open, late, week, goal } = await board(ctx, now);
      return {
        ok: true,
        videos: open.map((row) => ({
          title: row.title,
          stage: row.stage,
          day: row.at ? dayOf(row.at) : null,
          place: row.place,
        })),
        publishedThisWeek: week,
        goal,
        answer: open.length
          ? `${open.map((row) => `- ${oneLine(row, now)}`).join("\n")}\nPublished this week: ${week} of ${goal}.${late.length ? ` Running late: ${late.map((row) => row.title).join(", ")}.` : ""}`
          : `No video is in work. Published this week: ${week} of ${goal}. Tell me an idea and I will put it on the list.`,
      };
    });
    ctx.tools.register("move_on", async ({ title, stage }) => {
      const done = await change(ctx, (state) => {
        const row = find(state.videos, title);
        if (!row)
          return {
            ok: true,
            changed: false,
            answer: `I do not know a video called “${String(title).slice(0, 80)}”.`,
          };
        row.stage = stage || STAGES[STAGES.indexOf(row.stage) + 1] || "published";
        row.since = Date.now();
        if (row.stage === "published") {
          state.videos = state.videos.filter((one) => one !== row);
          state.published = [
            ...state.published,
            { title: row.title, place: row.place, at: Date.now() },
          ].slice(-300);
        }
        return {
          ok: true,
          changed: true,
          stage: row.stage,
          answer:
            row.stage === "published"
              ? `“${row.title}” is published. Well done.`
              : `“${row.title}” is at: ${row.stage}.`,
        };
      });
      if (done.changed) await board(ctx, Date.now());
      return done;
    });
    ctx.tools.register("drop_video", ({ title }) =>
      change(ctx, (state) => {
        const row = find(state.videos, title);
        state.videos = state.videos.filter((one) => one !== row);
        return {
          ok: true,
          removed: Boolean(row),
          answer: row
            ? `“${row.title}” is off the list. No file was touched.`
            : `I do not know a video called “${String(title).slice(0, 80)}”.`,
        };
      }),
    );
    ctx.tools.register("check_title", ({ title }) => {
      if (!String(title || "").trim()) return { ok: false, error: "Give me the title." };
      const read = readTitle(title);
      return {
        ok: true,
        ...read,
        answer: `${read.score} of 100, ${read.length} characters. ${read.issues.length ? `Change: ${read.issues.join("; ")}.` : "Nothing to change."}${read.good.length ? ` It has ${read.good.join(" and ")}.` : ""}`,
      };
    });
    ctx.tools.register("check_export", async ({ path: file, target }) => {
      const state = await load(ctx);
      const chosen = file || state.exports.at(-1)?.path;
      if (!chosen)
        return {
          ok: false,
          needsOwner: true,
          error: "Say which video file, for example Downloads/vlog.mp4.",
        };
      const video = find(state.videos, path.parse(String(chosen).replace(/\\/g, "/")).name);
      const got = await ctx.friday.tool("tools/media/creator-kit#upload_check", {
        path: chosen,
        target: target || video?.place || "youtube",
      });
      if (!got.ok) return got;
      const ready = got.value.ready === true;
      if (video)
        await change(ctx, (kept) => {
          const row = find(kept.videos, video.title);
          if (row) Object.assign(row, { checked: ready, file: chosen });
        });
      await ctx.friday.card({
        level: ready ? "good" : "warn",
        title: ready ? "This video can go out" : "Do not upload this yet",
        text: String(got.value.answer || "").slice(0, 500),
        actions: ready
          ? [{ label: "Write the captions", command: "make_captions", args: { path: chosen } }]
          : [],
      });
      return { ok: true, ready, checks: got.value.checks, answer: got.value.answer };
    });
    ctx.ipc.register("make_captions", async ({ path: file }) => {
      const done = await ctx.friday.tool("tools/media/av-studio#subtitles", { path: file });
      return done.ok
        ? {
            ok: true,
            ...done.value,
            answer:
              done.value.answer || "The captions are being written on this PC, next to the video.",
          }
        : done;
    });
    ownData(ctx);
  },
  "on-download": async (payload, ctx) => {
    const files = (payload.batch || [payload]).filter(
      (row) => VIDEO.test(String(row.ext || "").replace(/^\./, "")) && row.bytes > 1_000_000,
    );
    if (!files.length) return { ok: true, videos: 0 };
    const last = files.at(-1);
    const match = await change(ctx, (state) => {
      state.exports = [
        ...state.exports,
        ...files.map((row) => ({ path: row.path, name: row.name, at: row.at || Date.now() })),
      ].slice(-30);
      const video = find(state.videos, path.parse(String(last.name)).name);
      // An export of a video that was still being cut means the cut is done.
      if (video && video.stage === "edit") video.stage = "ready";
      return video ? { title: video.title } : {};
    });
    await ctx.friday.card({
      level: "info",
      title: match.title
        ? `New export for “${match.title.slice(0, 70)}”`
        : "A new video is in Downloads",
      text: `${String(last.name).slice(0, 100)}, ${Math.round(last.bytes / 1024 / 1024)} MB. I can check it before you upload it.`,
      actions: [
        { label: "Check it", command: "check_export", args: { path: last.path } },
        { label: "Write captions", command: "make_captions", args: { path: last.path } },
      ],
    });
    return { ok: true, videos: files.length, matched: Boolean(match.title) };
  },
  "on-schedule": async (payload, ctx) => {
    const now = payload.at || Date.now();
    const { late, open, week, goal } = await board(ctx, now);
    const out = open.find((row) => row.at && daysUntil(row.at, now) === 0);
    const sunday = new Date(now).getDay() === 0;
    const word = out
      ? { title: "A video goes out today", body: `“${out.title}” is at: ${out.stage}.` }
      : late.length
        ? {
            title: "A video is running late",
            body: `“${late[0].title}” goes out ${inWords(daysUntil(late[0].at, now))} and is still at: ${late[0].stage}.`,
          }
        : sunday && open.length && week < goal
          ? {
              title: "This week's upload is open",
              body: `${week} of ${goal} published. Nearest: “${open[0].title}”.`,
            }
          : null;
    if (word && ctx.settings.notice !== false)
      await tellAgain(ctx, now, word.title, out ? 1 : 3, { level: "info", ...word });
    return { ok: true, told: Boolean(word) };
  },
  selfTest() {
    const found = find([{ title: "Diwali vlog in Jaipur" }], "diwali-vlog-final2");
    return found &&
      readTitle("THIS IS THE BEST VIDEO EVER!!!").issues.length >= 2 &&
      !readTitle("5 phone settings that save your battery").issues.length
      ? { ok: true }
      : { ok: false, error: "Titles are no longer read right." };
  },
};
