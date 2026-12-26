// FRIDAY · tools/productivity/task-planner · lib/when
//
// Dates and times of a task: the moment read by electron/when-text.cjs (the same reader reminders use), the title with
// those words taken out, the hints a sentence carries (priority, list, length), and plain local labels. `now` is
// always passed in; nothing here reads the clock.
const { electronModule } = require("../../../knowledge/knowledge/lib/net.cjs");

const MIN = 60_000;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");
const clock = (at) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`;
const dayLabel = (at) => {
  const d = new Date(at);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
};
const label = (at) => `${dayLabel(at)} ${clock(at)}`;
/** Local midnight `days` after the day of `at` (through the calendar, so a clock change cannot shift it). */
function dayStart(at, days = 0) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

const read = (text, now, options) => electronModule("when-text.cjs").readWhen(text, now, options);
const MORNING = /(?<!\p{L})(?:subah|savere|morning)(?!\p{L})|सुबह|सवेरे/iu;

/**
 * The due moment the words give: `{ at }`, `{ at:null }` when they name none, or `{ error }` when they name one that
 * cannot be read or has passed.
 */
function dueOf(words, now, { required = false } = {}) {
  if (words == null || String(words).trim() === "") return { at: null };
  const text = String(words).trim();
  const example = "Give it like 2027-01-05 17:00, tomorrow 5 pm or kal 5 baje.";
  const when = read(text, now);
  if (when.unclear) return { error: `I could not tell when “${when.unclear}” is. ${example}` };
  if (when.at == null)
    return required ? { error: `“${text}” is not a time I can read. ${example}` } : { at: null };
  // "Today" with no time means nine in the morning to the reader; later in the day it is the evening, then midnight.
  if (when.at <= now && !MORNING.test(text)) {
    for (const hour of [18, 21]) {
      const later = read(text, now, { defaultHour: hour });
      if (later.at > now && dayStart(later.at) === dayStart(when.at)) return { at: later.at };
    }
    if (read(text, now, { defaultHour: 10 }).at !== when.at && now < dayStart(when.at, 1) - MIN)
      return { at: dayStart(when.at, 1) - MIN };
  }
  if (when.at <= now) return { error: `${label(when.at)} has already passed. ${example}` };
  return { at: when.at, repeat: when.repeat || null };
}

const TIME_WORD =
  /^(?:am|pm|a\.m\.?|p\.m\.?|baje|bajkar|subah|savere|dopahar|shaam|sham|raat|morning|afternoon|evening|night|noon|tonight|बजे|सुबह|दोपहर|शाम|रात)[,.]?$/iu;
/** The clock that stands beside a day: "8 baje", "9:30 am". */
const CLOCK = /^(?:\d{1,2}(?:[:.]\d{2})?|baje|बजे|am|pm|a\.m\.?|p\.m\.?|at)[,.]?$/iu;
const MARK = "\u0001";
/** The title without the words that said when: each shortest run of words that reads as a time goes, with its joiners. */
/** "Weekly report" beside "every Sunday" is the name of the report. */
const HOW_OFTEN = /^(?:daily|weekly|monthly|yearly)$/i;

function withoutWhen(text, now) {
  let words = String(text).trim().split(/\s+/);
  const has = (list) => {
    const got = read(list.filter((w) => w !== MARK).join(" "), now);
    return got.at != null;
  };
  for (let round = 0; round < 4 && has(words); round += 1) {
    let cut = null;
    let often = null;
    for (let size = 1; size <= Math.min(6, words.length) && !cut; size += 1)
      for (let i = 0; i + size <= words.length && !cut; i += 1) {
        const part = words.slice(i, i + size);
        if (part.includes(MARK) || !has(part)) continue;
        if (!part.some((word) => HOW_OFTEN.test(word))) cut = [i, size];
        else if (size > 1) continue;
        else if (i + 1 < words.length) often ??= [i, 1];
        else cut = [i, 1];
      }
    if (!cut && often && !words.includes(MARK)) cut = often;
    if (!cut) {
      if (words.includes(MARK)) break;
      return String(text).trim();
    }
    // "at 5" reads as a time by itself; the "pm" or "shaam" beside it belongs to it.
    while (TIME_WORD.test(words[cut[0] + cut[1]] || "")) cut[1] += 1;
    // "har somvar subah 8 baje": the clock belongs to the day before it.
    if (
      /^\d/.test(words[cut[0] + cut[1]] || "") &&
      /^(?:baje|बजे|am|pm)/iu.test(words[cut[0] + cut[1] + 1] || "")
    )
      while (CLOCK.test(words[cut[0] + cut[1]] || "")) cut[1] += 1;
    while (cut[0] > 0 && TIME_WORD.test(words[cut[0] - 1])) cut = [cut[0] - 1, cut[1] + 1];
    words = [...words.slice(0, cut[0]), MARK, ...words.slice(cut[0] + cut[1])];
  }
  const joined = ` ${words.join(" ")} `;
  const tidy = joined
    .replace(
      new RegExp(
        `(?:\\s(?:by|at|on|for|before|till|until|in|from|this|next|coming|every|har|agle|is|to|हर|अगले|इस))*\\s${MARK}`,
        "giu",
      ),
      ` ${MARK}`,
    )
    .replace(
      new RegExp(
        `${MARK}\\s(?:(?:of (?:the |every )?month|tak|ko|ke liye|ka|ki|ke|se pehle|pe|par|तक|को|के लिए|का|की|के|से पहले|पर)(?=\\s))?`,
        "giu",
      ),
      `${MARK} `,
    )
    .replaceAll(MARK, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:-]+|[\s,;:-]+$/g, "");
  return tidy || String(text).trim();
}

/** What a sentence says besides the task: "urgent", "#home", "+Project", "@Ravi", "takes 30 min". The words it used leave the title. */
function hintsOf(text) {
  let rest = ` ${String(text)} `;
  const out = {};
  const take = (re, use) => {
    const hit = re.exec(rest);
    if (!hit) return;
    use(hit);
    rest = rest.replace(re, " ");
  };
  take(
    /\s(?:!high|high priority|urgent(?:ly)?|asap|bahut zaroori|zaroori|ज़रूरी|जरूरी)(?=[\s,.!:])/iu,
    () => (out.priority = "high"),
  );
  if (!out.priority) take(/\s(?:!low|low priority)(?=[\s,.!])/iu, () => (out.priority = "low"));
  take(/\s#([\p{L}\p{M}\p{N}_-]{1,40})(?=\s)/u, (m) => (out.list = m[1]));
  take(
    /\s\+(?:"([^"]{1,60})"|([\p{L}][\p{L}\p{M}\p{N}_-]{0,59}))(?=\s)/u,
    (m) => (out.project = m[1] || m[2]),
  );
  take(/\s@([\p{L}][\p{L}\p{M}_-]{0,39})(?=\s)/u, (m) => (out.waitingOn = m[1]));
  take(
    /\s(?:takes?|about|lagega|~)\s*(\d{1,3})\s*(min(?:ute)?s?|h(?:ou)?rs?|h)(?=[\s,.])/iu,
    (m) => (out.estimateMin = Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1)),
  );
  return {
    ...out,
    text: rest
      .replace(/\s+/g, " ")
      .replace(/^[\s,:-]+/, "")
      .trim(),
  };
}

module.exports = { MIN, clock, label, dayLabel, dayStart, dueOf, withoutWhen, hintsOf };
