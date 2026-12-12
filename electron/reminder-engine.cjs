/**
 * FRIDAY · reminder engine (main process)
 *
 * Persist due items in the selected workspace memory folder. This is not the
 * renderer personal-desk (that stays for the HUD). Catalog tools and skills
 * that need a real due-store use this file.
 */
const fs = require("node:fs");
const path = require("node:path");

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

const NUMBER_WORDS = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  char: 4,
  chaar: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  six: 6,
  saat: 7,
  seven: 7,
  aath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
  das: 10,
  ten: 10,
  gyarah: 11,
  eleven: 11,
  barah: 12,
  twelve: 12,
};

/**
 * The main-process twin of `dueFromText` in src/lib/friday/speech-parse.ts: the same shapes (aaj, kal, parso,
 * tomorrow, tonight, "5pm", "shaam 5 baje", "in 2 hours") resolved the same way, so a reminder added by an
 * agent tool and one typed in chat get the same due moment. core/__tests__/due-date-parser.test.ts holds the
 * two to the same phrases. Weekday, recurrence and the half-hour Hindi forms stay in the renderer parser.
 */
function dueFromText(text, now, defaultHour) {
  const raw = String(text || "").toLowerCase();
  const rel = /\bin\s+(\d+|an?|half an)\s*(min|mins|minutes?|hours?|hrs?)\b/.exec(raw);
  let dayOffset = null;
  if (/\bparso\b|\bday after tomorrow\b/.test(raw)) dayOffset = 2;
  else if (/\bkal\b|\btomorrow\b/.test(raw)) dayOffset = 1;
  else if (/\b(today|tonight|aaj)\b/.test(raw)) dayOffset = 0;
  let hour = null;
  let minute = 0;
  let meridiem = null;
  const c12 = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/.exec(raw);
  const baje = /\b([a-z]+|\d+)\s+baje\b/.exec(raw);
  if (c12 && Number(c12[1]) >= 1 && Number(c12[1]) <= 12) {
    hour = Number(c12[1]);
    minute = c12[2] ? Number(c12[2]) : 0;
    meridiem = c12[3].startsWith("a") ? "am" : "pm";
  } else if (baje) {
    const n = /^\d+$/.test(baje[1]) ? Number(baje[1]) : NUMBER_WORDS[baje[1]];
    if (n >= 1 && n <= 12) hour = n;
  }
  if (rel && dayOffset === null && hour === null) {
    const n = /^\d+$/.test(rel[1]) ? Number(rel[1]) : rel[1] === "half an" ? 0.5 : 1;
    return now + Math.round(n * (rel[2].startsWith("h") ? 60 : 1)) * 60000;
  }
  if (dayOffset === null && hour === null) return null;
  if (meridiem === null && hour !== null) {
    if (/\b(subah|morning)\b/.test(raw)) meridiem = "am";
    else if (/\b(shaam|sham|evening|raat|night|dopahar|afternoon)\b/.test(raw)) meridiem = "pm";
  }
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const explicitDay = dayOffset !== null;
  const day = new Date(start.getTime());
  day.setDate(day.getDate() + (dayOffset || 0));
  let at;
  if (hour === null) {
    day.setHours(/tonight/.test(raw) ? 21 : defaultHour, 0, 0, 0);
    at = day.getTime();
  } else {
    let h;
    if (meridiem === "am") h = hour % 12;
    else if (meridiem === "pm") h = (hour % 12) + 12;
    else if (!explicitDay || dayOffset === 0) {
      const cur = new Date(now);
      const morning = hour % 12;
      h =
        morning > cur.getHours() || (morning === cur.getHours() && minute > cur.getMinutes())
          ? morning
          : morning + 12;
    } else if (hour === 12) h = 12;
    else h = hour >= 7 ? hour : hour + 12;
    day.setHours(h, minute, 0, 0);
    at = day.getTime();
  }
  if (!explicitDay && at <= now) at += 86400000;
  return at;
}

function parseDue(value, now = Date.now()) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text);
  const iso = Date.parse(text);
  if (!Number.isNaN(iso)) return iso;
  const inDays = /\bin\s+(\d+)\s+days?\b/i.exec(text);
  if (inDays) return now + Number(inDays[1]) * 86400_000;
  return dueFromText(text, now, 9);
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
    const dueAt = parseDue(input.dueAt || input.due || text, now);
    const item = {
      id: `rem-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      text: text.slice(0, 400),
      dueAt,
      createdAt: now,
      done: false,
    };
    items.push(item);
    const saved = save(root, items);
    if (!saved.ok) return saved;
    return { ok: true, item, count: items.length };
  }
  if (action === "done") {
    const id = String(input.id || "").trim();
    const item = items.find((row) => row.id === id);
    if (!item) return { ok: false, error: "Reminder not found." };
    item.done = true;
    item.doneAt = now;
    const saved = save(root, items);
    if (!saved.ok) return saved;
    return { ok: true, item };
  }
  return { ok: false, error: `Unknown reminder action: ${action}` };
}

/**
 * Reminders an agent tool added to this file become reminders on the personal desk, which is what shows them
 * and what fires them when due. Each one is handed over once: it is marked `synced` here and never offered again.
 */
function pull(root) {
  const items = load(root);
  const fresh = items.filter((item) => !item.done && !item.synced);
  if (!fresh.length) return { ok: true, items: [] };
  for (const item of fresh) item.synced = true;
  const saved = save(root, items);
  if (!saved.ok) return { ok: false, error: saved.error, items: [] };
  return {
    ok: true,
    items: fresh.map((item) => ({ id: item.id, text: item.text, dueAt: item.dueAt ?? null })),
  };
}

module.exports = { run, load, pull, parseDue, dueFromText, storePath };
