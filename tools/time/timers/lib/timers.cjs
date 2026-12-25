// FRIDAY · tools/time/timers · lib/timers
//
// Timers, a stopwatch and pomodoro cycles live in this process only: they change no file and no system state, can
// be cancelled, end on Stop everything (each is registered with electron/toolkit-jobs.cjs, whose stopAll stops it)
// and are gone after a restart. When one ends FRIDAY shows a local notification; it is spoken only in Auto mode.
//
// Alarms persist: they are rows in the reminder store (<workspace>/memory/reminders.json, electron/reminder-engine.cjs)
// that the personal desk takes over and fires when due, so they survive a restart. A repeating alarm (daily,
// weekdays) gets its next row when the current one comes due.
const { createNet, electronModule } = require("../../../knowledge/knowledge/lib/net.cjs");

const MAX_TIMER_MS = 24 * 60 * 60 * 1000;
const MAX_LIVE = 50;
const TOOLKIT = "tools/time/timers";

const loadOptional = (name) => {
  try {
    return electronModule(name);
  } catch {
    return null;
  }
};

function createState() {
  return { seq: 0, timers: new Map(), stopwatches: new Map(), rollers: new Map() };
}
const SHARED = createState();

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min${r ? ` ${r} s` : ""}` : `${r} s`;
};

/**
 * The next moment for "07:00", "7:00 am", "kal 7 baje" or an ISO time, by the reader reminders use (a time without a day
 * is today if still ahead, else tomorrow); null when it cannot be read.
 */
function parseAt(at, now) {
  // "7.30" is a time here, where the whole text is one.
  const text = String(at || "")
    .trim()
    .replace(/^(\d{1,2})\.(\d{2})(?=$|\s*[ap]\.?m)/i, "$1:$2");
  const read = electronModule("when-text.cjs").readWhen(text, now);
  return read.repeat ? null : read.at;
}

/** The following occurrence of a repeating alarm. */
function nextRepeat(dueAt, repeat) {
  const d = new Date(dueAt);
  do d.setDate(d.getDate() + 1);
  while (repeat === "weekdays" && (d.getDay() === 0 || d.getDay() === 6));
  return d.getTime();
}

function create(deps = {}, state = SHARED) {
  const now = deps.now || (() => Date.now());
  const setT = deps.setTimeout || setTimeout;
  const clearT = deps.clearTimeout || clearTimeout;
  const jobs = deps.jobs || loadOptional("toolkit-jobs.cjs");
  const reminders = deps.reminders || loadOptional("reminder-engine.cjs");
  const root = deps.root ? String(deps.root) : null;
  const net = deps.net || createNet({ ...deps, toolkit: "timers" });

  const halted = () => {
    try {
      return Boolean(typeof deps.halted === "function" ? deps.halted() : false);
    } catch {
      return false;
    }
  };

  /** Register with the job owner so Stop everything and quit end it. Returns the job id, or null when refused. */
  function register(kind, label, stop, meta) {
    if (!jobs || typeof jobs.start !== "function") return { ok: true, jobId: null };
    try {
      const jobId = jobs.start({ toolkitId: TOOLKIT, kind, label, stop, meta });
      if (!jobId)
        return {
          ok: false,
          error: "FRIDAY is stopped (Stop everything). Resume before starting a timer.",
        };
      return { ok: true, jobId };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }
  function release(jobId) {
    if (!jobId || !jobs) return;
    try {
      if (typeof jobs.end === "function") jobs.end(jobId);
      else if (typeof jobs.stop === "function") jobs.stop(jobId);
    } catch {
      /* the job owner may already have dropped it */
    }
  }

  async function notifyOwner(title, body) {
    let shown = false;
    try {
      if (typeof deps.notify === "function") {
        // The desktop's notify answers false when it could not show one (quiet hours, no window yet).
        shown = (await deps.notify(title, body)) !== false;
      } else {
        const electron = (() => {
          try {
            return require("electron");
          } catch {
            return null;
          }
        })();
        if (
          electron &&
          electron.Notification &&
          typeof electron.Notification.isSupported === "function" &&
          electron.Notification.isSupported()
        ) {
          new electron.Notification({ title, body }).show();
          shown = true;
        }
      }
    } catch {
      shown = false;
    }
    // Spoken only in Auto mode: Chat and Manual never speak. On the desktop `speak` hands the line to the page, whose
    // Auto mode applies that rule itself (no `voiceMode` is given); a caller that knows the mode passes `voiceMode`.
    let spoken = false;
    try {
      const mode = typeof deps.voiceMode === "function" ? await deps.voiceMode() : "auto";
      if (mode === "auto" && typeof deps.speak === "function") {
        spoken = (await deps.speak(`${title}. ${body}`)) !== false;
      }
    } catch {
      spoken = false;
    }
    return { shown, spoken };
  }

  function startCountdown({ ms, label, kind, onDone, meta }) {
    if (halted())
      return {
        ok: false,
        halted: true,
        error: "FRIDAY is stopped (Stop everything). Resume before starting a timer.",
      };
    if (state.timers.size >= MAX_LIVE)
      return { ok: false, error: `At most ${MAX_LIVE} timers can run at once.` };
    state.seq += 1;
    const id = `${kind === "pomodoro" ? "p" : "t"}${state.seq}`;
    const row = {
      id,
      kind,
      label,
      startedAt: now(),
      endsAt: now() + ms,
      handle: null,
      jobId: null,
      meta: meta || {},
    };
    const stop = () => {
      if (row.handle) clearT(row.handle);
      row.handle = null;
      state.timers.delete(id);
    };
    // The job owner knows timers; a pomodoro is a timer that runs in phases.
    const job = register(kind === "pomodoro" ? "timer" : kind, label, stop, {
      id,
      endsAt: row.endsAt,
      pomodoro: kind === "pomodoro",
      ...row.meta,
    });
    if (!job.ok) return job;
    row.jobId = job.jobId;
    const arm = (delay, fire) => {
      row.handle = setT(fire, delay);
      if (row.handle && typeof row.handle.unref === "function") row.handle.unref();
    };
    row.arm = arm;
    arm(ms, async () => {
      row.handle = null;
      await onDone(row);
    });
    state.timers.set(id, row);
    return { ok: true, row };
  }

  async function timer(input) {
    const ms = Math.round(
      (Number(input.minutes) || 0) * 60000 + (Number(input.seconds) || 0) * 1000,
    );
    if (!(ms >= 1000)) return { ok: false, error: "Give the length: minutes, seconds, or both." };
    if (ms > MAX_TIMER_MS)
      return { ok: false, error: "A timer can run for at most 24 hours. Use an alarm for longer." };
    const label = String(input.label || "Timer").slice(0, 80);
    if (input.probe) return { ok: true, probe: true, would: "timer", ms };
    const started = startCountdown({
      ms,
      label,
      kind: "timer",
      onDone: async (row) => {
        state.timers.delete(row.id);
        release(row.jobId);
        row.notified = await notifyOwner("Timer done", `${label} (${fmt(ms)})`);
      },
    });
    if (!started.ok) return started;
    const { row } = started;
    return {
      ok: true,
      id: row.id,
      label,
      endsAt: new Date(row.endsAt).toISOString(),
      answer: `Timer set: ${label}, ${fmt(ms)}. Cancel it with id ${row.id}.`,
    };
  }

  function timers() {
    const t = now();
    const rows = [...state.timers.values()].map((row) => ({
      id: row.id,
      kind: row.kind,
      label: row.label,
      endsAt: new Date(row.endsAt).toISOString(),
      remainingMs: Math.max(0, row.endsAt - t),
      ...(row.kind === "pomodoro"
        ? { phase: row.meta.phase, cycle: row.meta.cycle, cycles: row.meta.cycles }
        : {}),
    }));
    const watches = [...state.stopwatches.entries()].map(([name, w]) => ({
      name,
      running: w.running,
      elapsedMs: elapsed(w),
      laps: w.laps.length,
    }));
    return {
      ok: true,
      timers: rows,
      stopwatches: watches,
      answer: rows.length
        ? rows.map((r) => `${r.label} (${r.id}): ${fmt(r.remainingMs)} left`).join("; ")
        : "No timers running.",
    };
  }

  function cancel(input) {
    let id = String(input.id || "").trim();
    if (!id) {
      const running = timers();
      if (running.timers.length !== 1)
        return {
          ok: false,
          error: running.timers.length
            ? `More than one timer is running. Say which one: ${running.answer}`
            : "No timer is running.",
          timers: running.timers,
        };
      id = running.timers[0].id;
    }
    const row = state.timers.get(id);
    if (!row) return { ok: false, error: `No running timer has id ${id}.` };
    if (row.handle) clearT(row.handle);
    state.timers.delete(id);
    release(row.jobId);
    return { ok: true, id, answer: `Cancelled ${row.label}.` };
  }

  const elapsed = (w) => w.total + (w.running ? now() - w.since : 0);

  function stopwatch(input) {
    const op = String(input.op || "read");
    const name = String(input.name || "main").slice(0, 40);
    let w = state.stopwatches.get(name);
    if (op === "start") {
      if (halted())
        return { ok: false, halted: true, error: "FRIDAY is stopped (Stop everything)." };
      if (w && w.running)
        return {
          ok: true,
          name,
          elapsedMs: elapsed(w),
          answer: `Stopwatch ${name} is already running: ${fmt(elapsed(w))}.`,
        };
      if (!w) w = { total: 0, since: 0, running: false, laps: [], jobId: null };
      w.since = now();
      w.running = true;
      const job = register(
        "stopwatch",
        `Stopwatch ${name}`,
        () => {
          if (w.running) {
            w.total += now() - w.since;
            w.running = false;
          }
        },
        { name },
      );
      if (!job.ok) return job;
      w.jobId = job.jobId;
      state.stopwatches.set(name, w);
      return { ok: true, name, elapsedMs: elapsed(w), answer: `Stopwatch ${name} started.` };
    }
    if (!w) return { ok: false, error: `No stopwatch called ${name}. Start one first.` };
    if (op === "lap") {
      const at = elapsed(w);
      w.laps.push(at);
      return {
        ok: true,
        name,
        lap: w.laps.length,
        elapsedMs: at,
        laps: w.laps,
        answer: `Lap ${w.laps.length}: ${fmt(at)}.`,
      };
    }
    if (op === "stop") {
      if (w.running) {
        w.total += now() - w.since;
        w.running = false;
        release(w.jobId);
        w.jobId = null;
      }
      return {
        ok: true,
        name,
        elapsedMs: w.total,
        laps: w.laps,
        answer: `Stopwatch ${name} stopped at ${fmt(w.total)}.`,
      };
    }
    if (op === "reset") {
      release(w.jobId);
      state.stopwatches.delete(name);
      return { ok: true, name, answer: `Stopwatch ${name} reset.` };
    }
    return {
      ok: true,
      name,
      running: w.running,
      elapsedMs: elapsed(w),
      laps: w.laps,
      answer: `Stopwatch ${name}: ${fmt(elapsed(w))}${w.running ? " and running" : ""}.`,
    };
  }

  async function pomodoro(input) {
    const work = Math.max(1, Math.min(120, Number(input.work) || 25));
    const rest = Math.max(1, Math.min(60, Number(input.rest) || 5));
    const cycles = Math.max(1, Math.min(8, Number(input.cycles) || 4));
    if (input.probe) return { ok: true, probe: true, would: "pomodoro", work, rest, cycles };
    const meta = { phase: "work", cycle: 1, cycles, work, rest };
    const started = startCountdown({
      ms: work * 60000,
      label: `Pomodoro (${work}/${rest} × ${cycles})`,
      kind: "pomodoro",
      meta,
      onDone: async function step(row) {
        const m = row.meta;
        if (m.phase === "work" && m.cycle >= m.cycles) {
          state.timers.delete(row.id);
          release(row.jobId);
          await notifyOwner("Pomodoro complete", `${m.cycles} focus blocks done. Well earned.`);
          return;
        }
        if (m.phase === "work") {
          m.phase = "rest";
          row.endsAt = now() + m.rest * 60000;
          await notifyOwner(
            "Break time",
            `Focus block ${m.cycle} of ${m.cycles} done. Rest ${m.rest} min.`,
          );
          row.arm(m.rest * 60000, () => step(row));
          return;
        }
        m.phase = "work";
        m.cycle += 1;
        row.endsAt = now() + m.work * 60000;
        await notifyOwner("Back to focus", `Block ${m.cycle} of ${m.cycles}: ${m.work} min.`);
        row.arm(m.work * 60000, () => step(row));
      },
    });
    if (!started.ok) return started;
    return {
      ok: true,
      id: started.row.id,
      work,
      rest,
      cycles,
      answer: `Pomodoro started: ${cycles} × ${work} min focus with ${rest} min breaks. Cancel with id ${started.row.id}.`,
    };
  }

  /* ---------------------------------------------------------------- alarms */

  const storeFile = () => (reminders && root ? reminders.storePath(root) : null);
  const loadItems = () => (reminders && root ? reminders.load(root) : []);
  const saveItems = (items) =>
    net.write(storeFile(), JSON.stringify({ items }, null, 2), { overwrite: true });
  const alarmText = (label, dueAt, repeat) => {
    const d = new Date(dueAt);
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return `Alarm: ${label} (${hhmm}${repeat !== "none" ? `, ${repeat}` : ""})`;
  };

  /** Due repeating alarms get their next row (the desk fires the due one); returns how many rolled. */
  function rollRepeats(items) {
    const t = now();
    let rolled = 0;
    const fresh = [];
    for (const item of items) {
      if (item.kind !== "alarm" || item.repeat === "none" || !item.repeat || item.rolled) continue;
      if (Number(item.dueAt) > t) continue;
      let due = nextRepeat(item.dueAt, item.repeat);
      while (due <= t) due = nextRepeat(due, item.repeat);
      item.rolled = true;
      fresh.push({
        id: `alarm-${t.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        text: alarmText(item.label, due, item.repeat),
        label: item.label,
        dueAt: due,
        createdAt: t,
        done: false,
        kind: "alarm",
        repeat: item.repeat,
      });
      rolled += 1;
    }
    if (rolled) saveItems([...items, ...fresh]);
    return { rolled, items: [...items, ...fresh] };
  }

  /** Keep one in-process roller for the next repeating alarm, so a daily alarm keeps coming while FRIDAY runs. */
  function scheduleRoller(item) {
    if (!item || item.repeat === "none") return;
    const delay = Math.max(1000, Number(item.dueAt) - now() + 1000);
    if (delay > 2 ** 31 - 1) return;
    const handle = setT(() => {
      state.rollers.delete(item.id);
      const { items } = rollRepeats(loadItems());
      const next = items.find(
        (row) =>
          row.kind === "alarm" &&
          !row.done &&
          !row.rolled &&
          row.label === item.label &&
          row.repeat === item.repeat,
      );
      scheduleRoller(next);
    }, delay);
    if (handle && typeof handle.unref === "function") handle.unref();
    state.rollers.set(item.id, handle);
  }

  function alarm(input) {
    if (!reminders || !root) return { ok: false, error: "No FRIDAY workspace is selected." };
    let dueAt = parseAt(input.at, now());
    if (dueAt == null)
      return {
        ok: false,
        error: 'I could not read that time. Say it like "07:00", "7 am" or "2027-01-05 07:00".',
      };
    if (dueAt <= now()) return { ok: false, error: "That time has already passed." };
    const repeat = ["daily", "weekdays"].includes(String(input.repeat))
      ? String(input.repeat)
      : "none";
    // A weekday alarm never rings first on a Saturday or Sunday.
    if (repeat === "weekdays") {
      const day = new Date(dueAt).getDay();
      if (day === 0 || day === 6) dueAt = nextRepeat(dueAt, "weekdays");
    }
    const label = String(input.label || "Alarm").slice(0, 80);
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: "alarm",
        dueAt: new Date(dueAt).toISOString(),
        repeat,
      };
    const t = now();
    const item = {
      id: `alarm-${t.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      text: alarmText(label, dueAt, repeat),
      label,
      dueAt,
      createdAt: t,
      done: false,
      kind: "alarm",
      repeat,
    };
    saveItems([...loadItems(), item]);
    scheduleRoller(item);
    return {
      ok: true,
      id: item.id,
      at: new Date(dueAt).toISOString(),
      repeat,
      answer: `Alarm set for ${new Date(dueAt).toLocaleString()}${repeat !== "none" ? `, ${repeat}` : ""}: ${label}.`,
    };
  }

  function alarms() {
    const { items } = rollRepeats(loadItems());
    const rows = items
      .filter((row) => row.kind === "alarm" && !row.done && Number(row.dueAt) > now())
      .map((row) => ({
        id: row.id,
        label: row.label,
        at: new Date(row.dueAt).toISOString(),
        repeat: row.repeat || "none",
      }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return {
      ok: true,
      alarms: rows,
      answer: rows.length
        ? rows
            .map((r) => `${r.label} at ${r.at}${r.repeat !== "none" ? ` (${r.repeat})` : ""}`)
            .join("; ")
        : "No alarms set.",
    };
  }

  function removeAlarm(input) {
    if (!reminders || !root) return { ok: false, error: "No FRIDAY workspace is selected." };
    let id = String(input.id || "").trim();
    if (!id) {
      const set = alarms().alarms;
      if (set.length !== 1)
        return {
          ok: false,
          error: set.length
            ? `More than one alarm is set. Say which one: ${set
                .map((row) => `${row.label} (${row.id}) at ${new Date(row.at).toLocaleString()}`)
                .join("; ")}`
            : "No alarm is set.",
          alarms: set,
        };
      id = set[0].id;
    }
    const items = loadItems();
    const item = items.find((row) => row.id === id && row.kind === "alarm");
    if (!item) return { ok: false, error: `No alarm has id ${id}.` };
    if (input.probe) return { ok: true, probe: true, would: "remove_alarm", id };
    // Ending a repeating alarm ends the whole series: every open row with its label and repeat.
    for (const row of items)
      if (
        row.kind === "alarm" &&
        !row.done &&
        (row.id === id ||
          (item.repeat !== "none" && row.label === item.label && row.repeat === item.repeat))
      ) {
        row.done = true;
        row.doneAt = now();
        row.rolled = true;
        const handle = state.rollers.get(row.id);
        if (handle) clearT(handle);
        state.rollers.delete(row.id);
      }
    saveItems(items);
    return {
      ok: true,
      id,
      answer: `Alarm removed: ${item.label}.${
        item.synced ? " The personal desk already had it, so mark it done there too." : ""
      }`,
    };
  }

  async function notify(input) {
    const title = String(input.title || "")
      .trim()
      .slice(0, 120);
    if (!title) return { ok: false, error: "Give the notification a title." };
    const body = String(input.body || "").slice(0, 400);
    const shown = await notifyOwner(title, body);
    if (!shown.shown)
      return { ok: false, error: "Notifications are only available in the FRIDAY desktop app." };
    return { ok: true, ...shown, answer: "Notification shown." };
  }

  return {
    timer,
    timers,
    cancel,
    stopwatch,
    pomodoro,
    alarm,
    alarms,
    remove_alarm: removeAlarm,
    notify,
  };
}

/** After a restart: pick up the open repeating alarms again (rows whose time passed while FRIDAY was closed roll on). */
function restore(root, deps = {}) {
  const api = create({ ...deps, root });
  return api.alarms();
}

/** Stop every in-process timer, stopwatch and roller of this toolkit (the job owner's stopAll also does this). */
function stopAll(state = SHARED, clearT = clearTimeout) {
  for (const row of state.timers.values()) if (row.handle) clearT(row.handle);
  state.timers.clear();
  for (const w of state.stopwatches.values()) w.running = false;
  for (const handle of state.rollers.values()) clearT(handle);
  state.rollers.clear();
}

module.exports = { create, createState, restore, stopAll, parseAt, nextRepeat, TOOLKIT };
