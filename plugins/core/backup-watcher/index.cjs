// FRIDAY · Backup Watcher
//
// Knows which folder should be copied where, how long ago the last good copy was, and whether the drive is plugged in.
// It looks at the backups FRIDAY really made (Backup & Sync keeps the list), reads some files back every month, and
// copies only when the owner presses the button: the question of the tool comes as always.

const EMPTY = { folders: [], toldNothing: false };
const DAY = 86_400_000;
const KIT = "tools/filesystem/backup-sync";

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

const same = (a, b) =>
  String(a || "")
    .replace(/[\\/]+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase() ===
  String(b || "")
    .replace(/[\\/]+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase();
const lastPart = (place) => String(place).split(/[\\/]/).filter(Boolean).pop() || String(place);
const daysSince = (at, now) => Math.max(0, Math.floor((now - at) / DAY));
const ago = (days) => (days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);
const letterOf = (place) => /^([a-z]):/i.exec(String(place || ""))?.[1]?.toUpperCase() || "";

/** Every watched folder with its last good copy and whether its drive is here. */
async function survey(ctx, now) {
  const [history, drives, state] = await Promise.all([
    ctx.friday.tool(`${KIT}#history`, { limit: 200 }),
    ctx.friday.tool("tools/filesystem/disk-analyzer#drives", {}),
    load(ctx),
  ]);
  if (!history.ok) return { ...history, rows: [] };
  const runs = (history.value.runs || []).filter(
    (run) => run.kind === "backup" || run.kind === "mirror",
  );
  // A folder the owner once backed up himself is one he wants backed up.
  const watched = [...state.folders];
  for (const run of runs)
    if (
      run.source &&
      run.dest &&
      !watched.some((one) => same(one.source, run.source) && same(one.dest, run.dest))
    )
      if (watched.length < 12 && !(state.dropped || []).some((one) => same(one, run.source)))
        watched.push({ name: lastPart(run.source), source: run.source, dest: run.dest });
  const letters = drives.ok
    ? new Set((drives.value.drives || []).map((row) => letterOf(row.drive)).filter(Boolean))
    : null;
  const limit = ctx.settings.remindAfterDays ?? 7;
  const rows = watched.map((one) => {
    const mine = runs.filter((run) => same(run.source, one.source) && same(run.dest, one.dest));
    const good = mine.find((run) => run.ok);
    const lastAt = good ? Date.parse(good.at) : null;
    const every = one.everyDays || limit;
    const letter = letterOf(one.dest);
    return {
      ...one,
      lastAt,
      lastDays: lastAt ? daysSince(lastAt, now) : null,
      lastFailed: Boolean(mine[0] && !mine[0].ok),
      overdue: !lastAt || now - lastAt >= every * DAY,
      driveHere: letter && letters?.size ? letters.has(letter) : null,
      drive: letter ? `${letter}:` : "",
    };
  });
  return { ok: true, rows };
}

const sentence = (row) =>
  `${row.name}: ${row.lastAt ? `last good backup ${ago(row.lastDays)}` : "never backed up"}${row.lastFailed ? ", the last try failed" : ""}${row.overdue ? (row.driveHere === false ? `, and ${row.drive} is not plugged in` : row.driveHere ? `, and ${row.drive} is here` : "") : ""}`;

async function look(ctx, now, { tell = false } = {}) {
  const seen = await survey(ctx, now);
  if (!seen.ok) return seen;
  const { rows } = seen;
  if (!rows.length) {
    await ctx.friday.card({
      level: "info",
      title: "No backup is set up",
      text: "Say “watch my Documents, copy to D:\\Backup” and I will remind you, check the copies and run them when you say so.",
    });
    return { ok: true, rows };
  }
  const late = rows.filter((row) => row.overdue);
  const ready = late.filter((row) => row.driveHere !== false);
  const bad = rows.filter((row) => row.testOk === false);
  await ctx.friday.card({
    level: late.length || bad.length ? "warn" : "good",
    title: bad.length
      ? `The copy of ${bad[0].name} is not complete`
      : late.length
        ? `${late.length} of ${rows.length} backups ${late.length === 1 ? "is" : "are"} due`
        : "Your backups are fresh",
    text: `${rows.slice(0, 5).map(sentence).join(". ")}.`,
    actions: [
      ...(ready.length
        ? [
            {
              label: `Back up ${ready[0].name}`.slice(0, 40),
              command: "back_up_now",
              args: { name: ready[0].name },
            },
          ]
        : []),
      ...(rows.some((row) => row.lastAt)
        ? [{ label: "Check the copies", command: "check_copies" }]
        : []),
    ],
  });
  if (tell && late.length) {
    const row = ready[0] || late[0];
    // Every third day for the same folder; a drive that was plugged in since is news.
    await tellAgain(ctx, now, `${row.name}:${row.driveHere}`, 3, {
      level: "warn",
      title: "A backup is due",
      body: `${sentence(row)}.`,
    });
  }
  return { ok: true, rows };
}

const find = (rows, name) => {
  const wanted = String(name || "")
    .trim()
    .toLowerCase();
  return wanted
    ? rows.find((row) => row.name.toLowerCase() === wanted) ||
        rows.find((row) => row.name.toLowerCase().includes(wanted) || same(row.source, wanted))
    : rows.length === 1
      ? rows[0]
      : null;
};
const NOTHING = {
  ok: false,
  needsOwner: true,
  error: "No backup is set up yet. Tell me the folder and where its copy should go.",
};

/** Reads some files of each copy back and compares them with the originals. A copy whose drive is away is left out. */
async function checkCopies(ctx, now, only = "") {
  const seen = await survey(ctx, now);
  if (!seen.ok) return seen;
  const rows = seen.rows.filter(
    (row) => row.lastAt && row.driveHere !== false && (!only || find([row], only)),
  );
  if (!rows.length)
    return seen.rows.length
      ? {
          ok: false,
          needsOwner: true,
          error: "No copy can be checked now: plug in the backup drive, or make the first backup.",
        }
      : NOTHING;
  const results = [];
  for (const row of rows.slice(0, 5)) {
    const got = await ctx.friday.tool(`${KIT}#verify`, {
      source: row.source,
      dest: row.dest,
      sample: 40,
    });
    const wrong = got.ok ? (got.value.mismatched?.count || 0) + (got.value.missing?.count || 0) : 0;
    results.push({
      name: row.name,
      read: got.ok ? got.value.checked : 0,
      wrong,
      ok: got.ok ? wrong === 0 : null,
      ...(got.ok ? {} : { error: got.error }),
    });
  }
  await change(ctx, (state) => {
    for (const result of results) {
      if (result.ok === null) continue;
      const row = rows.find((one) => one.name === result.name);
      let kept = state.folders.find(
        (one) => same(one.source, row.source) && same(one.dest, row.dest),
      );
      if (!kept)
        state.folders.push((kept = { name: row.name, source: row.source, dest: row.dest }));
      Object.assign(kept, { testAt: now, testOk: result.ok, testWrong: result.wrong });
    }
  });
  const text = results.map((row) =>
    row.ok === null
      ? `${row.name}: could not be read (${row.error})`
      : row.ok
        ? `${row.name}: ${row.read} files read back, all the same as the originals`
        : `${row.name}: ${row.wrong} of ${row.read} files are missing or older in the copy; changed files are normal until the next backup`,
  );
  return {
    ok: results.some((row) => row.ok !== null),
    results,
    answer: `${text.join(". ")}.`,
    ...(results.every((row) => row.ok === null) ? { error: `${text.join(". ")}.` } : {}),
  };
}

module.exports = {
  register(ctx) {
    ctx.tools.register("backup_status", async () => {
      const seen = await look(ctx, Date.now());
      if (!seen.ok) return seen;
      return {
        ok: true,
        folders: seen.rows.map(
          ({ name, source, dest, lastDays, overdue, driveHere, testOk = null }) => ({
            name,
            source,
            dest,
            lastDays,
            overdue,
            driveHere,
            testOk,
          }),
        ),
        answer: seen.rows.length ? `${seen.rows.map(sentence).join("\n")}` : NOTHING.error,
      };
    });
    ctx.tools.register("watch_folder", async ({ source, dest, name, everyDays }) => {
      if (same(source, dest))
        return { ok: false, error: "The copy must go somewhere else than the folder itself." };
      const done = await change(ctx, (state) => {
        const title = String(name || lastPart(source)).slice(0, 60);
        const old = state.folders.find((one) => same(one.source, source));
        if (!old && state.folders.length >= 12)
          return { ok: false, error: "Twelve folders are watched already. Stop one first." };
        const row = {
          ...(old && same(old.dest, dest) ? old : {}),
          name: title,
          source,
          dest,
          ...(everyDays ? { everyDays } : {}),
        };
        state.folders = [...state.folders.filter((one) => one !== old), row];
        state.dropped = (state.dropped || []).filter((one) => !same(one, source));
        return { ok: true, folder: row };
      });
      if (!done.ok) return done;
      await look(ctx, Date.now());
      return {
        ...done,
        answer: `I watch ${done.folder.name} and remind you after ${done.folder.everyDays || ctx.settings.remindAfterDays || 7} days. Nothing was copied yet: say “back up ${done.folder.name} now”.`,
      };
    });
    ctx.tools.register("stop_watching", async ({ name }) => {
      const { rows } = await survey(ctx, Date.now());
      return change(ctx, (state) => {
        const row = find([...state.folders, ...rows], name);
        state.folders = state.folders.filter((one) => !row || !same(one.source, row.source));
        // A folder known only from the history stays away as well.
        if (row) state.dropped = [...(state.dropped || []), row.source].slice(-50);
        return {
          ok: true,
          removed: Boolean(row),
          answer: row
            ? `I no longer watch ${row.name}. Its copy stays where it is.`
            : `I was not watching “${String(name).slice(0, 60)}”.`,
        };
      });
    });
    ctx.tools.register("back_up_now", async ({ name }) => {
      const seen = await survey(ctx, Date.now());
      if (!seen.ok) return seen;
      if (!seen.rows.length) return NOTHING;
      const row = find(seen.rows, name);
      if (!row)
        return {
          ok: false,
          needsOwner: true,
          error: `Say which one: ${seen.rows.map((one) => one.name).join(", ")}.`,
        };
      if (row.driveHere === false)
        return {
          ok: false,
          needsOwner: true,
          error: `${row.drive} is not plugged in. Connect it and say it again.`,
        };
      const done = await ctx.friday.tool(`${KIT}#backup`, { source: row.source, dest: row.dest });
      if (!done.ok) return done;
      await look(ctx, Date.now());
      return {
        ok: true,
        copied: done.value.copied,
        answer: `${row.name} is backed up: ${done.value.copied} new or changed files (${done.value.size}). Nothing in the copy was deleted.`,
      };
    });
    ctx.tools.register("check_copies", async ({ name }) => {
      const done = await checkCopies(ctx, Date.now(), name);
      if (done.results) await look(ctx, Date.now());
      return done;
    });
    ownData(ctx);
  },
  "on-schedule": async (payload, ctx) => {
    const now = payload.at || Date.now();
    if (ctx.settings.checkMonthly !== false) {
      const { folders } = await load(ctx);
      const newest = Math.max(0, ...folders.map((row) => row.testAt || 0));
      if (now - newest >= 30 * DAY) {
        const done = await checkCopies(ctx, now);
        const bad = (done.results || []).filter(
          (row) => row.ok === false && row.wrong > row.read / 5,
        );
        if (bad.length)
          await ctx.friday.notify({
            level: "warn",
            title: `The copy of ${bad[0].name} has gaps`,
            body: `${bad[0].wrong} of ${bad[0].read} files I read back are missing or different. Run the backup again.`,
          });
      }
    }
    return look(ctx, now, { tell: true });
  },
  "on-return": (payload, ctx) => look(ctx, payload.at || Date.now(), { tell: true }),
  selfTest() {
    return same("D:\\Backup\\", "d:/backup") && letterOf("E:\\x") === "E" && !same("D:/a", "D:/b")
      ? { ok: true }
      : { ok: false, error: "Folder names are no longer compared right." };
  },
};
