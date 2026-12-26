// FRIDAY · PC Health Guardian
//
// One card a week with a score and what to do about it: space, crashes, faulty devices, updates, a waiting restart and
// the antivirus. Between the weeks it speaks only for two things that cannot wait: a full drive and a PC without
// protection. It also remembers what changed in this PC (Windows version, memory, processor). It repairs nothing itself.

const os = require("node:os");

const EMPTY = { weeks: [], pc: null, changes: [], session: null };
const DAY = 86_400_000;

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

const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)} GB`;
const PROTECTION = "tools/system/file-safety#protection_status";
const DRIVES = "tools/filesystem/disk-analyzer#drives";

const driveFindings = (drives) =>
  (drives.drives || []).flatMap((row) => {
    const free = 100 - row.usedPercent;
    if (free >= 10 || !row.totalBytes) return [];
    const last = free < 4;
    return [
      {
        cost: last ? 25 : 10,
        urgent: last,
        what: `${row.drive} has only ${row.free || gb(row.freeBytes)} free`,
        fix: "clean_temp",
      },
    ];
  });
const protectionFindings = (state) =>
  state.protected === false
    ? [
        {
          cost: 30,
          urgent: true,
          what: state.meaning || "No antivirus protects this PC",
          fix: "open_protection",
        },
      ]
    : (state.warnings || []).slice(0, 2).map((what) => ({
        cost: 8,
        what,
        fix: /definition/i.test(what) ? "update_definitions" : "",
      }));

/** Looks at everything that answers here. `{ ok, score, findings, checked, notChecked }`. */
async function examine(ctx) {
  const ask = (id, args = {}) => ctx.friday.tool(id, args);
  const [drives, checkup, protection, boots] = await Promise.all([
    ask(DRIVES),
    ask("tools/system/windows-repair#diagnose", { days: 7 }),
    ask(PROTECTION),
    ask("tools/system/event-logs#boot_history", { days: 7 }),
  ]);
  const findings = [];
  const checked = [];
  const notChecked = [];
  const part = (name, answer, read) => {
    if (!answer.ok) return notChecked.push(name);
    checked.push(name);
    findings.push(...read(answer.value));
  };
  part("free space", drives, driveFindings);
  part("crashes, devices and updates", checkup, (value) =>
    (value.findings || [])
      // The drives are looked at one by one above, and being offline is no illness of the PC.
      .filter((row) => !/nearly full|no internet/i.test(row.what))
      .map((row) => ({
        cost: row.level === "problem" ? 12 : 4,
        what: String(row.what).replace(/\.$/, ""),
        advice: /^By hand: /.test(row.fix || "")
          ? row.fix.slice(9)
          : row.fix
            ? `ask me to run “${row.fix.replace(/_/g, " ")}”`
            : "",
      })),
  );
  part("antivirus", protection, protectionFindings);
  part("unexpected restarts", boots, (value) =>
    value.unexpected > 0
      ? [
          {
            cost: Math.min(20, value.unexpected * 6),
            what: `it went off without a proper shutdown ${value.unexpected} time(s) this week`,
          },
        ]
      : [],
  );
  if (!checked.length) {
    const first =
      [drives, checkup, protection].find((answer) => answer.unsupported || answer.offline) ||
      drives;
    return {
      ok: false,
      unsupported: first.unsupported,
      offline: first.offline,
      error: first.error || "No check gave an answer.",
    };
  }
  findings.sort((a, b) => b.cost - a.cost);
  return {
    ok: true,
    score: Math.max(0, 100 - findings.reduce((sum, row) => sum + row.cost, 0)),
    findings,
    checked,
    notChecked,
  };
}

const FIXES = {
  clean_temp: { label: "Clean old temp files", command: "clean_temp" },
  update_definitions: { label: "Update the antivirus", command: "update_definitions" },
  open_protection: { label: "Update the antivirus", command: "update_definitions" },
};
/** A good score from half the checks is not called healthy. */
const grade = ({ score, checked, notChecked }) =>
  score < 60
    ? "in need of care"
    : score < 85
      ? "fair, with things to fix"
      : notChecked.length
        ? `nothing wrong in ${checked.length} of ${checked.length + notChecked.length} checks`
        : "healthy";

async function weekly(ctx, at) {
  const seen = await examine(ctx);
  if (!seen.ok) return seen;
  // The history goes out with the answer: who asks for both at once would read it before this check is in it.
  const kept = await change(ctx, (state) => {
    const last = state.weeks.filter((row) => at - row.at > 3 * DAY).at(-1);
    state.weeks = [
      ...state.weeks.filter((row) => at - row.at > DAY),
      {
        at,
        score: seen.score,
        checked: seen.checked.length,
        problems: seen.findings.map((row) => row.what).slice(0, 6),
      },
    ].slice(-12);
    return { before: last?.score ?? null, weeks: state.weeks };
  });
  const { before = null, weeks = [] } = kept;
  const fixes = [...new Set(seen.findings.map((row) => row.fix).filter(Boolean))].map(
    (name) => FIXES[name],
  );
  const trend = typeof before === "number" && before !== seen.score ? ` (${before} last time)` : "";
  await ctx.friday.card({
    level: seen.score >= 85 ? "good" : seen.score >= 60 ? "info" : "warn",
    title: `This PC: ${seen.score} of 100${trend}, ${grade(seen)}`,
    text: [
      seen.findings.length
        ? `${seen.findings
            .slice(0, 4)
            .map((row) => `${row.what}${row.advice ? ` (${row.advice})` : ""}`)
            .join(". ")}.`
        : "Nothing to fix in what I could check.",
      seen.notChecked.length ? `Not checked here: ${seen.notChecked.join(", ")}.` : "",
    ].join(" "),
    metrics: { score: seen.score, checks: seen.checked.length, problems: seen.findings.length },
    actions: [...fixes, { label: "Look again", command: "check_now" }].slice(0, 3),
  });
  return { ...seen, weeks };
}

/** The plain facts of this PC, compared with those of the last start. */
function facts(system) {
  return {
    system: `${{ win32: "Windows", linux: "Linux", darwin: "macOS" }[system.platform] || system.platform} ${system.release}`,
    arch: system.arch,
    processors: system.cpus,
    memory: gb(system.totalmem),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
  };
}
const LABEL = {
  system: "The system",
  arch: "The processor type",
  processors: "The processor count",
  memory: "The memory",
  timezone: "The time zone",
};

const answerOf = (seen) =>
  [
    `This PC scores ${seen.score} of 100: ${grade(seen)}.`,
    ...seen.findings.map((row) => `- ${row.what}${row.advice ? `: ${row.advice}` : ""}`),
    `Checked: ${seen.checked.join(", ")}.${seen.notChecked.length ? ` Not checked: ${seen.notChecked.join(", ")}.` : ""}`,
  ].join("\n");

module.exports = {
  register(ctx) {
    ctx.tools.register("check_now", async () => {
      const seen = await weekly(ctx, Date.now());
      return seen.ok ? { ...seen, answer: answerOf(seen) } : seen;
    });
    ctx.tools.register("health_history", async () => {
      const { weeks } = await load(ctx);
      const day = (at) =>
        new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
      return {
        ok: true,
        weeks,
        answer: weeks.length
          ? weeks
              .map(
                (row) =>
                  `${day(row.at)}: ${row.score}${row.problems.length ? ` (${row.problems[0]})` : ""}`,
              )
              .join("\n")
          : "No check was made yet. Say “check my PC”.",
      };
    });
    ctx.tools.register("this_pc", async () => {
      const now = facts(ctx.os);
      const { changes } = await load(ctx);
      const free = os.freemem();
      return {
        ok: true,
        ...now,
        freeMemory: gb(free),
        hoursOn: Math.round(os.uptime() / 3600),
        changes: changes.slice(-10).reverse(),
        answer: [
          `${now.system}, ${now.processors} processor threads, ${now.memory} memory (${gb(free)} free), on for ${Math.round(os.uptime() / 3600)} h.`,
          ...changes.slice(-5).map((row) => `- ${row.what}`),
        ].join("\n"),
      };
    });
    ctx.ipc.register("clean_temp", async () => {
      const done = await ctx.friday.tool("tools/filesystem/disk-analyzer#clean_temp", {
        olderThanDays: 7,
      });
      return done.ok
        ? {
            ok: true,
            ...done.value,
            answer: done.value.note || "The old temp files are in the Recycle Bin.",
          }
        : done;
    });
    ctx.ipc.register("update_definitions", async () => {
      const done = await ctx.friday.tool("tools/system/file-safety#update_definitions", {});
      return done.ok
        ? {
            ok: true,
            answer: done.value.meaning || done.value.message || "The antivirus update was started.",
          }
        : done;
    });
    ownData(ctx);
  },
  "on-app-start": (payload, ctx) =>
    change(ctx, (state) => {
      const now = facts(ctx.os);
      const at = payload.at || Date.now();
      if (state.pc)
        for (const [key, value] of Object.entries(now))
          if (state.pc[key] && value && state.pc[key] !== value)
            state.changes.push({
              at,
              what: `${LABEL[key]} changed from ${state.pc[key]} to ${value}`,
            });
      state.changes = state.changes.slice(-50);
      state.pc = now;
      state.session = { at, freeAtStart: gb(ctx.os.freemem) };
    }),
  "on-schedule": async (payload, ctx) => {
    const at = payload.at || Date.now();
    if (payload.id === "weekly") {
      const seen = await weekly(ctx, at);
      if (seen.ok && seen.score < 60 && ctx.settings.weeklyNotice !== false)
        await ctx.friday.notify({
          level: "warn",
          title: `This PC needs care: ${seen.score} of 100`,
          body: `${seen.findings[0].what}.`,
          key: `weekly-${Math.floor(at / DAY)}`,
        });
      return seen;
    }
    if (ctx.settings.dailyWatch === false) return { ok: true, off: true };
    const [drives, protection] = await Promise.all([
      ctx.friday.tool(DRIVES, {}),
      ctx.friday.tool(PROTECTION, {}),
    ]);
    const urgent = [
      ...(drives.ok ? driveFindings(drives.value) : []),
      ...(protection.ok ? protectionFindings(protection.value) : []),
    ].filter((row) => row.urgent);
    for (const row of urgent) {
      await ctx.friday.card({
        level: "warn",
        title: "This cannot wait for Sunday",
        text: `${row.what}.`,
        actions: [FIXES[row.fix]],
      });
      await tellAgain(ctx, at, row.fix, 3, {
        level: "warn",
        title: "This PC needs you",
        body: `${row.what}.`,
      });
    }
    return { ok: true, urgent: urgent.length };
  },
  selfTest() {
    const full = driveFindings({
      drives: [{ drive: "C:", usedPercent: 98, totalBytes: 1e11, free: "2 GB" }],
    });
    return full[0]?.urgent &&
      !driveFindings({ drives: [{ drive: "D:", usedPercent: 40, totalBytes: 1e11 }] }).length
      ? { ok: true }
      : { ok: false, error: "A full drive is no longer noticed." };
  },
};
