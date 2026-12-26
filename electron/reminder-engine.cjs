/**
 * FRIDAY · reminder engine (main process)
 *
 * Persist due items in the selected workspace memory folder. This is not the
 * renderer personal-desk (that stays for the HUD). Catalog tools and skills
 * that need a real due-store use this file.
 */
const fs = require("node:fs");
const path = require("node:path");
const { dueFromText, nextOccurrence, readWhen } = require("./when-text.cjs");

function storePath(root) {
  if (!root) return null;
  return path.join(root, "memory", "reminders.json");
}

function load(root) {
  const file = storePath(root);
  if (!file) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(raw.items) ? raw.items : [];
  } catch {
    return [];
  }
}

function save(root, items) {
  const file = storePath(root);
  if (!file) return { ok: false, error: "No FRIDAY workspace is selected." };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ items }, null, 2), "utf8");
  return { ok: true, file, count: items.length };
}

/** A due value as a moment: a number is one already, anything else is read by when-text.cjs. Null when it says none. */
function parseDue(value, now = Date.now()) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value).trim();
  // Milliseconds since 1970 as text, never a short number from a sentence.
  if (/^\d{12,14}$/.test(text)) return Number(text);
  return dueFromText(text, now, 9);
}

/** What `add` was told about time: `{ dueAt, repeat }` or `{ error }` when it has to be asked. */
function dueOf(input, text, now) {
  const given = input.dueAt ?? input.due;
  const source = given == null || given === "" ? text : given;
  if (typeof source === "number" || /^\d{12,14}$/.test(String(source).trim()))
    return { dueAt: parseDue(source, now), repeat: null };
  const read = readWhen(source, now);
  const example =
    "Give a date and time, for example 2027-01-05 17:00, or words like tomorrow 5 pm.";
  if (read.unclear) return { error: `I could not tell when “${read.unclear}” is. ${example}` };
  if (read.at == null)
    return source === text
      ? { dueAt: null, repeat: null }
      : { error: `“${source}” is not a time I can read. ${example}` };
  if (read.at <= now) return { error: `That time has already passed. ${example}` };
  return { dueAt: read.at, repeat: read.repeat };
}

const newId = (now) => `rem-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The next row of a repeating reminder, after `from`. */
function pushNext(items, item, from, now) {
  const dueAt = nextOccurrence(item.repeat, from);
  if (dueAt)
    items.push({
      id: newId(now),
      series: item.series,
      text: item.text,
      dueAt,
      repeat: item.repeat,
      createdAt: now,
      done: false,
    });
}

/**
 * A repeating reminder that came due gets its next row, so the desk (which shows and fires each row once) gets it in
 * time. The old row is closed once the desk has it. Answers whether anything changed.
 */
function rollRepeats(items, now) {
  let changed = false;
  for (const item of [...items]) {
    // An alarm keeps its own word there ("daily") and is rolled by the Timers toolkit.
    if (!item.repeat || typeof item.repeat !== "object" || item.done) continue;
    if (!item.rolled && Number(item.dueAt) <= now) {
      item.rolled = true;
      changed = true;
      pushNext(items, item, now, now);
    }
    if (item.rolled && item.synced) {
      item.done = true;
      item.doneAt = now;
      changed = true;
    }
  }
  return changed;
}

function run(input = {}) {
  const root = input.root;
  const action = String(input.action || "list").toLowerCase();
  const items = load(root);
  const now = Date.now();
  if (action === "list") {
    return { ok: true, count: items.length, items };
  }
  if (action === "due") {
    const due = items.filter((item) => !item.done && item.dueAt && item.dueAt <= now);
    return { ok: true, count: due.length, items: due, now };
  }
  if (action === "add") {
    const text = String(input.text || input.prompt || "").trim();
    if (!text) return { ok: false, error: "Reminder text is required." };
    const when = dueOf(input, text, now);
    if (when.error) return { ok: false, needsTime: true, error: when.error };
    const id = newId(now);
    const item = {
      id,
      text: text.slice(0, 400),
      dueAt: when.dueAt,
      createdAt: now,
      done: false,
      ...(when.repeat ? { repeat: when.repeat, series: id } : {}),
    };
    items.push(item);
    const saved = save(root, items);
    if (!saved.ok) return saved;
    // "Sun, 27 Dec, 7:00 am": the day by name, and no month that could be read as a day.
    const at = when.dueAt
      ? new Date(when.dueAt).toLocaleString("en-IN", {
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        })
      : "";
    return {
      ok: true,
      item,
      count: items.length,
      answer: !at
        ? "Reminder saved without a time."
        : when.repeat
          ? `Reminder set. First on ${at}, then every ${repeatWords(when.repeat)}.`
          : `Reminder set for ${at}.`,
    };
  }
  if (action === "done") {
    const id = String(input.id || "").trim();
    const item = items.find((row) => row.id === id);
    if (!item) return { ok: false, error: "Reminder not found." };
    // Finishing a repeating reminder ends the series.
    for (const row of items)
      if (row === item || (item.series && row.series === item.series && !row.done)) {
        row.done = true;
        row.doneAt = now;
        // The desk still shows it: `pull` tells it once that this one is over.
        if (row.synced) row.tell = true;
      }
    const saved = save(root, items);
    if (!saved.ok) return saved;
    return {
      ok: true,
      item,
    };
  }
  return { ok: false, error: `Unknown reminder action: ${action}` };
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function repeatWords(rule) {
  if (rule.every !== "week") return rule.every;
  const days = rule.weekdays || [1];
  return days.join() === "1,2,3,4,5" ? "weekday" : days.map((day) => DAY_NAMES[day]).join(" and ");
}

/**
 * Reminders an agent tool added to this file become reminders on the personal desk, which is what shows them
 * and what fires them when due. Each one is handed over once: it is marked `synced` here and never offered again. A
 * repeating one is handed over one occurrence at a time, the next as soon as the last came due. `closed` are the ones a
 * tool finished after the desk had them.
 */
function pull(root) {
  const items = load(root);
  const rolled = rollRepeats(items, Date.now());
  const fresh = items.filter((item) => !item.done && !item.synced);
  const over = items.filter((item) => item.tell);
  if (!fresh.length && !rolled && !over.length) return { ok: true, items: [], closed: [] };
  for (const item of fresh) item.synced = true;
  for (const item of over) delete item.tell;
  const saved = save(root, items);
  if (!saved.ok) return { ok: false, error: saved.error, items: [] };
  return {
    ok: true,
    items: fresh.map((item) => ({ id: item.id, text: item.text, dueAt: item.dueAt ?? null })),
    closed: over.map((item) => item.id),
  };
}

/**
 * What the owner did on the desk with a reminder that came from here: finished, opened again, moved or renamed. A
 * series goes on; only the row he touched changes.
 */
function settle(root, id, change = {}) {
  const items = load(root);
  const item = items.find((row) => row.id === String(id || ""));
  if (!item) return { ok: false, error: "Reminder not found." };
  if (typeof change.done === "boolean" && change.done !== Boolean(item.done)) {
    const now = Date.now();
    item.done = change.done;
    // Finished before its time: the series still goes on with the next one.
    if (change.done && item.repeat && typeof item.repeat === "object" && !item.rolled) {
      item.rolled = true;
      pushNext(items, item, Math.max(now, Number(item.dueAt) || 0), now);
    }
    if (change.done) item.doneAt = now;
    else delete item.doneAt;
  }
  if (change.dueAt === null || Number.isFinite(change.dueAt)) item.dueAt = change.dueAt;
  if (typeof change.text === "string" && change.text.trim())
    item.text = change.text.trim().slice(0, 400);
  const saved = save(root, items);
  return saved.ok ? { ok: true, item } : { ok: false, error: saved.error };
}

module.exports = { run, load, pull, settle, parseDue, dueFromText, readWhen, storePath };
