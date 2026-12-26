// FRIDAY · Notification Curator
//
// One digest instead of many small notices about what FRIDAY did by herself: runs that failed, runs that finished and
// questions that wait. It holds back in a call and while the owner is away, tells at once only what keeps failing, and
// learns from the digests he closes unread which sources can wait for Sunday.

const EMPTY = {
  open: {},
  done: {},
  asks: {},
  sources: {},
  notices: {},
  last: null,
  call: false,
  away: false,
  owed: false,
};
const DAY = 86_400_000;
const HALF_HOUR = 30 * 60_000;
const DISMISSED_IS_QUIET = 3;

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

const KIND = {
  tools: "tool",
  skills: "skill",
  workflows: "workflow",
  agents: "agent",
  modules: "module",
};
/** What the owner asked for himself he saw himself; only work that ran without him belongs in a digest. */
const ON_ITS_OWN = new Set([
  "schedule",
  "event",
  "agent",
  "workflow",
  "model",
  "trigger",
  "background",
]);
const byItself = (row) =>
  ON_ITS_OWN.has(String(row.trigger || "")) ||
  /^(?:agents|workflows)\//.test(String(row.trigger || ""));
const nameOf = (id) =>
  String(id || "something")
    .split(/[/#]/)
    .filter(Boolean)
    .pop()
    .replace(/[-_.]/g, " ")
    .slice(0, 60);
const FAILURES = {
  timeout: "took too long",
  offline: "was offline",
  denied: "was not allowed",
  "needs-install": "needs something installed",
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const trim = (map, max = 40) =>
  Object.fromEntries(
    Object.entries(map)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, max),
  );
const isMuted = (state, id, at) => (state.sources[id]?.mutedUntil || 0) > at;
const isQuiet = (state, id) => (state.sources[id]?.dismissed || 0) >= DISMISSED_IS_QUIET;

/** What the digest holds now. A quiet source comes only on Sundays, a muted one not at all; both are counted. */
function build(state, at, all = false) {
  const sunday = new Date(at).getDay() === 0;
  const shown = (id) => all || (!isMuted(state, id, at) && (sunday || !isQuiet(state, id)));
  const pick = (map) =>
    Object.entries(map)
      .filter(([id]) => shown(id))
      .sort((a, b) => b[1].n - a[1].n);
  const failed = pick(state.open);
  const done = pick(state.done);
  const asks = Object.values(state.asks).filter((ask) => at - ask.at < DAY);
  const held =
    Object.keys({ ...state.open, ...state.done }).length -
    new Set([...failed, ...done].map(([id]) => id)).size;
  const runs = done.reduce((sum, [, row]) => sum + row.n, 0);
  const lines = [
    ...(asks.length
      ? [
          `${plural(asks.length, "question waits", "questions wait")} for you: ${asks
            .slice(0, 3)
            .map((ask) => ask.name)
            .join(", ")}.`,
        ]
      : []),
    ...failed
      .slice(0, 5)
      .map(
        ([, row]) =>
          `${row.name} (${row.kind}) failed ${row.n === 1 ? "once" : `${row.n} times`}${FAILURES[row.failure] ? `: it ${FAILURES[row.failure]}` : ""}.`,
      ),
    ...(failed.length > 5 ? [`${failed.length - 5} more failed.`] : []),
    ...(runs
      ? [
          `${plural(runs, "run")} finished well: ${done
            .slice(0, 4)
            .map(([, row]) => row.name)
            .join(", ")}.`,
        ]
      : []),
  ];
  return {
    empty: !lines.length,
    lines,
    sources: [...new Set([...failed, ...done].map(([id]) => id))],
    failed: failed.length,
    finished: runs,
    questions: asks.length,
    heldBack: Math.max(0, held),
  };
}

async function show(ctx, at, { tell }) {
  const digest = await change(ctx, (state) => {
    const made = build(state, at);
    if (tell && (state.call || state.away)) {
      state.owed = !made.empty;
      return { ...made, waits: true };
    }
    state.owed = false;
    if (!made.empty) state.last = { at, sources: made.sources };
    // The same problems were told already: the card shows them, a second notice would be noise.
    const mark = JSON.stringify([made.sources, made.questions]);
    const fresh = state.toldMark !== mark || at - (state.toldAt || 0) >= DAY - HALF_HOUR;
    if (tell && fresh && (made.failed || made.questions))
      Object.assign(state, { toldMark: mark, toldAt: at });
    return { ...made, fresh };
  });
  if (digest.ok === false || digest.empty || digest.waits) return digest;
  await ctx.friday.card({
    level: digest.failed || digest.questions ? "warn" : "good",
    title: `While you worked: ${[digest.questions && plural(digest.questions, "question"), digest.failed && plural(digest.failed, "problem"), digest.finished && `${digest.finished} done`].filter(Boolean).join(", ")}`,
    text: digest.lines.join(" "),
    actions: [
      { label: "Seen, clear it", command: "clear_digest" },
      { label: "Not useful", command: "not_useful" },
    ],
  });
  if (!tell || !digest.fresh || !(digest.failed || digest.questions)) return digest;
  const note = await ctx.friday.notify({
    level: "info",
    title: "Your digest",
    body: digest.lines[0],
    key: `digest-${Math.floor(at / HALF_HOUR)}`,
  });
  // Quiet hours or a call FRIDAY knows of: the digest is owed and comes when he is back.
  if (note.shown === false && note.dryRun !== true)
    await change(ctx, (state) => {
      Object.assign(state, { owed: true, toldMark: "" });
    });
  return { ...digest, told: note.shown === true };
}

function noteRuns(payload, ctx) {
  const rows = (payload.batch || [payload]).filter((row) => row.id && byItself(row));
  if (!rows.length) return { ok: true, noted: 0 };
  return change(ctx, (state) => {
    const loud = [];
    for (const row of rows) {
      const id = String(row.id);
      const at = row.at || Date.now();
      const list = row.ok ? state.done : state.open;
      const kept = list[id] && at - list[id].at < 2 * DAY ? list[id] : { n: 0, times: [] };
      kept.n += 1;
      kept.at = at;
      kept.name = nameOf(id);
      kept.kind = KIND[id.split("/")[0]] || "task";
      if (row.ok) delete state.open[id];
      else {
        kept.failure = row.failure || "";
        kept.times = [...(kept.times || []), at].filter((one) => at - one <= HALF_HOUR).slice(-20);
        if (
          kept.times.length === (ctx.settings.repeat ?? 3) &&
          !isMuted(state, id, at) &&
          !isQuiet(state, id)
        )
          loud.push(kept);
      }
      list[id] = kept;
    }
    state.open = trim(state.open);
    state.done = trim(state.done);
    return { ok: true, noted: rows.length, loud };
  }).then(async (out) => {
    for (const row of out.loud || [])
      await ctx.friday.notify({
        level: "warn",
        title: `${row.name} keeps failing`,
        body: `It failed ${row.times.length} times in half an hour. Ask me why, or switch it off.`,
        key: `loud:${row.name}`,
      });
    return out;
  });
}

const settle = (ctx, at) =>
  load(ctx).then((state) =>
    state.owed ? show(ctx, at, { tell: true }) : { ok: true, owed: false },
  );

module.exports = {
  register(ctx) {
    ctx.tools.register("digest", async () => {
      const made = await change(ctx, (state) => {
        const now = build(state, Date.now(), true);
        // He asked for it, so these sources matter to him.
        for (const id of now.sources) if (state.sources[id]) state.sources[id].dismissed = 0;
        state.owed = false;
        return now;
      });
      if (made.ok === false) return made;
      return {
        ok: true,
        ...made,
        answer: made.empty
          ? "Nothing ran by itself, nothing failed and no question waits."
          : made.lines.join("\n"),
      };
    });
    ctx.tools.register("noisy_sources", async () => {
      const state = await load(ctx);
      const at = Date.now();
      const rows = [
        ...new Set([
          ...Object.keys(state.open),
          ...Object.keys(state.done),
          ...Object.keys(state.sources),
        ]),
      ]
        .map((id) => ({
          id,
          name: nameOf(id),
          failed: state.open[id]?.n || 0,
          finished: state.done[id]?.n || 0,
          muted: isMuted(state, id, at),
          onlySundays: isQuiet(state, id),
        }))
        .sort((a, b) => b.failed + b.finished - a.failed - a.finished)
        .slice(0, 20);
      const notices = Object.entries(state.notices)
        .map(([source, row]) => ({ source, shown: row.shown, closedUnread: row.closed }))
        .sort((a, b) => b.shown - a.shown)
        .slice(0, 20);
      const spoken = notices
        .slice(0, 8)
        .map(
          (row) =>
            `- ${row.source}: ${plural(row.shown, "notice")}${row.closedUnread ? `, ${row.closedUnread} closed unread` : ""}`,
        );
      const heard = spoken.length
        ? ["My own notices, by the part of me that sent them:", ...spoken]
        : [];
      return {
        ok: true,
        sources: rows,
        notices,
        answer:
          rows.length || heard.length
            ? [
                ...rows.map(
                  (row) =>
                    `- ${row.name}: ${row.failed} failed, ${row.finished} finished${row.muted ? " (muted)" : row.onlySundays ? " (Sundays only)" : ""}`,
                ),
                ...heard,
              ].join("\n")
            : "No source made a sound yet.",
      };
    });
    const setMute =
      (on) =>
      async ({ source, days = 7 }) => {
        const wanted = String(source || "")
          .toLowerCase()
          .trim();
        if (!wanted)
          return { ok: false, error: "Say which source, for example the name of a workflow." };
        return change(ctx, (state) => {
          const id = [
            ...Object.keys(state.open),
            ...Object.keys(state.done),
            ...Object.keys(state.sources),
          ].find(
            (one) =>
              one.toLowerCase() === wanted ||
              nameOf(one).toLowerCase().includes(wanted.replace(/[-_.]/g, " ")),
          );
          if (!id)
            return {
              ok: true,
              changed: false,
              answer: `I have not heard from “${wanted.slice(0, 60)}” yet, so there is nothing to change.`,
            };
          state.sources[id] = {
            dismissed: 0,
            at: Date.now(),
            mutedUntil: on ? Date.now() + days * DAY : 0,
          };
          return {
            ok: true,
            changed: true,
            answer: on
              ? `${nameOf(id)} stays out of the digest for ${plural(days, "day")}. Its failures are still counted.`
              : `${nameOf(id)} is back in the digest.`,
          };
        });
      };
    ctx.tools.register("mute_source", setMute(true));
    ctx.tools.register("unmute_source", setMute(false));
    ctx.ipc.register("clear_digest", async () => {
      await change(ctx, (state) => {
        Object.assign(state, { open: {}, done: {}, asks: {}, owed: false, toldMark: "" });
      });
      await ctx.friday.card(null);
      return { ok: true, answer: "The digest is empty again." };
    });
    ctx.ipc.register("not_useful", async () => {
      const n = await change(ctx, (state) => {
        const ids = state.last?.sources || [];
        for (const id of ids) {
          const row = state.sources[id] || { dismissed: 0 };
          state.sources[id] = { ...row, dismissed: row.dismissed + 1, at: Date.now() };
        }
        state.sources = trim(state.sources, 80);
        Object.assign(state, { open: {}, done: {}, owed: false });
        return ids.filter((id) => isQuiet(state, id)).length;
      });
      await ctx.friday.card(null);
      return {
        ok: true,
        answer: n
          ? `Understood. ${plural(n, "source")} will come only on Sundays now.`
          : `Understood. After ${DISMISSED_IS_QUIET} times a source comes only on Sundays.`,
      };
    });
    ownData(ctx);
  },
  "on-tool-run": noteRuns,
  "on-skill-run": noteRuns,
  "on-workflow-run": noteRuns,
  "on-agent-run": noteRuns,
  "on-module-run": noteRuns,
  "on-approval": (payload, ctx) =>
    change(ctx, (state) => {
      for (const row of payload.batch || [payload]) {
        const id = String(row.id || "");
        if (row.stage === "asked")
          state.asks[id] = { name: nameOf(id), risk: row.risk, at: row.at || Date.now() };
        else delete state.asks[id];
      }
      state.asks = trim(state.asks, 20);
    }),
  // FRIDAY's own notices are only counted: which part of her speaks, and which notices he closes unread.
  "on-notice": (payload, ctx) =>
    change(ctx, (state) => {
      for (const row of payload.batch || [payload]) {
        const source = String(row.source || "").slice(0, 60);
        if (!source) continue;
        const kept = state.notices[source] || { shown: 0, closed: 0 };
        if (row.outcome === "shown") kept.shown += 1;
        if (row.outcome === "dismissed") kept.closed += 1;
        state.notices[source] = { ...kept, at: row.at || Date.now() };
      }
      state.notices = trim(state.notices);
    }),
  "on-meeting-start": (_payload, ctx) =>
    change(ctx, (state) => {
      state.call = true;
    }),
  "on-meeting-end": async (payload, ctx) => {
    await change(ctx, (state) => {
      state.call = false;
    });
    return settle(ctx, payload.at || Date.now());
  },
  "on-away": (_payload, ctx) =>
    change(ctx, (state) => {
      state.away = true;
    }),
  "on-return": async (payload, ctx) => {
    await change(ctx, (state) => {
      state.away = false;
      if ((payload.awayMs || 0) >= 2 * 3_600_000) state.owed = true;
    });
    return settle(ctx, payload.at || Date.now());
  },
  "on-schedule": async (payload, ctx) => {
    if (ctx.settings[payload.id] === false) return { ok: true, off: true };
    return show(ctx, payload.at || Date.now(), { tell: true });
  },
  selfTest() {
    const at = Date.UTC(2026, 0, 7, 6);
    const row = { n: 4, at, name: "night sync", kind: "workflow", failure: "timeout" };
    const made = build({ ...EMPTY, open: { "workflows/saved/night-sync": row } }, at);
    return made.lines[0]?.includes("4 times")
      ? { ok: true }
      : { ok: false, error: "The digest came out wrong." };
  },
};
