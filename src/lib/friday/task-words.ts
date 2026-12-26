/**
 * FRIDAY · one line that becomes a task
 *
 * "kal 5 baje bill bharna #ghar zaroori", "har somvar report bhejna", "call Ravi on friday +Tender takes 30 min": the
 * title without the words that said something else, and what they said. The moment and the repeat are read by
 * speech-parse.ts, the reader chat and reminders use; the task-planner toolkit reads the same line in the main process
 * (tools/productivity/task-planner/lib/when.cjs) and core/__tests__/task-words.test.ts holds the two together. Pure.
 */
import { dueFromText, nextOccurrence, parseRecurrence, type Recurrence } from "./speech-parse";

export type TaskLine = {
  title: string;
  dueAt: number | null;
  repeat: Recurrence | null;
  priority: "high" | "normal" | "low";
  list: string;
  project: string;
  waitingOn: string;
  estimateMin: number | null;
};

const ORDER =
  /^\s*(?:please\s+)?(?:remind me (?:to|about)|remind me(?=\s+(?:every|each|daily|at|on|in|today|tonight|tomorrow|next)\b)|add (?:a |the )?(?:new )?(?:task|to-?do)(?:\s+to)?|new task|(?:meri )?to-?do (?:list )?(?:me|mein) (?=.*(?:add|daal|likh))|to-?do\s*(?::|-|\s)|remember to|yaad dilana(?: ki| ke)?|mujhe yaad dilana(?: ki| ke)?|याद दिलाना(?: कि)?)\s*[:,-]?\s*/iu;
const ORDER_END =
  /[\s,]+(?:(?:add|daal|likh) ?(?:karo|kar do|do|lo|na)|(?:ka |ki |ke liye )?(?:yaad|reminder) (?:dilana|dila dena|dilao|laga do|laga dena|set karo)|(?:का |की |के लिए )?याद (?:दिलाना|दिला देना|दिलाओ))[.!।\s]*$/iu;
const TIME_WORD =
  /^(?:am|pm|a\.m\.?|p\.m\.?|baje|bajkar|subah|savere|dopahar|shaam|sham|raat|morning|afternoon|evening|night|noon|tonight|बजे|सुबह|दोपहर|शाम|रात)[,.]?$/iu;
/** The clock that stands beside a day: "8 baje", "9:30 am". */
const CLOCK = /^(?:\d{1,2}(?:[:.]\d{2})?|baje|बजे|am|pm|a\.m\.?|p\.m\.?|at)[,.]?$/iu;
const MARK = "\u0001";
/** "Weekly report" beside "every Sunday" is the name of the report. */
const HOW_OFTEN = /^(?:daily|weekly|monthly|yearly)$/i;
const EVERY_FEW =
  /((?:\b(?:har|every|each)|हर)\s+[\d०-९]{1,4}\s*(?:min(?:ute)?s?|ghant[ae]|hours?|hrs?|din|days?|मिनट|घंटे|घंटा|दिन))\s+(?:me|mein|main|में)(?=\s)/giu;
const PART_OF_DAY =
  /(?<![\p{L}\p{M}])(?:subah|savere|morning|dopahar|afternoon|shaam|sham|evening|raat|night|tonight|सुबह|सवेरे|दोपहर|शाम|रात)(?![\p{L}\p{M}])/iu;

/** The moment a line names. A bare day still open today keeps to this evening, like the toolkit. */
function dueOf(text: string, now: number): { at: number | null; repeat: Recurrence | null } {
  const repeat = parseRecurrence(text);
  if (repeat) return { at: nextOccurrence(repeat, now), repeat };
  let at = dueFromText(text, now, { defaultHour: 9 });
  if (at !== null && at <= now && !PART_OF_DAY.test(text)) {
    for (const defaultHour of [18, 21]) {
      const later = dueFromText(text, now, { defaultHour });
      if (later !== null && later > now) return { at: later, repeat: null };
    }
    const end = new Date(at);
    end.setHours(23, 59, 0, 0);
    if (dueFromText(text, now, { defaultHour: 10 }) !== at && end.getTime() > now)
      at = end.getTime();
  }
  // A time that has passed is no reminder; the words stay in the title, so nothing is lost.
  return { at: at !== null && at > now ? at : null, repeat: null };
}

/** The title without the words that said when: the shortest runs of words that read as a time go, with their joiners. */
export function withoutWhen(text: string, now: number): string {
  let words = text.trim().split(/\s+/);
  const reads = (list: string[]) => {
    const part = list.filter((word) => word !== MARK).join(" ");
    return dueFromText(part, now) !== null || parseRecurrence(part) !== null;
  };
  for (let round = 0; round < 4 && reads(words); round += 1) {
    let cut: [number, number] | null = null;
    let often: [number, number] | null = null;
    for (let size = 1; size <= Math.min(6, words.length) && !cut; size += 1)
      for (let i = 0; i + size <= words.length && !cut; i += 1) {
        const part = words.slice(i, i + size);
        if (part.includes(MARK) || !reads(part)) continue;
        if (!part.some((word) => HOW_OFTEN.test(word))) cut = [i, size];
        else if (size > 1) continue;
        else if (i + 1 < words.length) often ??= [i, 1];
        else cut = [i, 1];
      }
    if (!cut && often && !words.includes(MARK)) cut = often;
    if (!cut) {
      if (words.includes(MARK)) break;
      return text.trim();
    }
    while (TIME_WORD.test(words[cut[0] + cut[1]] ?? "")) cut[1] += 1;
    // "har somvar subah 8 baje": the clock belongs to the day before it.
    if (
      /^\d/.test(words[cut[0] + cut[1]] ?? "") &&
      /^(?:baje|बजे|am|pm)/iu.test(words[cut[0] + cut[1] + 1] ?? "")
    )
      while (CLOCK.test(words[cut[0] + cut[1]] ?? "")) cut[1] += 1;
    while (cut[0] > 0 && TIME_WORD.test(words[cut[0] - 1]!)) cut = [cut[0] - 1, cut[1] + 1];
    words = [...words.slice(0, cut[0]), MARK, ...words.slice(cut[0] + cut[1])];
  }
  const tidy = ` ${words.join(" ")} `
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
  return tidy || text.trim();
}

/** Reads one line. What is not understood stays in the title. */
export function readTaskLine(text: string, now: number): TaskLine {
  let rest = ` ${String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()} `;
  const out: TaskLine = {
    title: "",
    dueAt: null,
    repeat: null,
    priority: "normal",
    list: "",
    project: "",
    waitingOn: "",
    estimateMin: null,
  };
  rest = ` ${rest
    .trim()
    .replace(ORDER, "")
    .replace(ORDER_END, "")
    // "Har 2 ghante me" is every two hours, not once in two hours.
    .replace(EVERY_FEW, "$1")
    .trim()} `;
  const take = (pattern: RegExp, note: (hit: RegExpExecArray) => void) => {
    const hit = pattern.exec(rest);
    if (!hit) return;
    note(hit);
    rest = rest.replace(pattern, " ");
  };
  take(
    /\s(?:!high|!1|high priority|urgent(?:ly)?|asap|bahut zaroori|zaroori|ज़रूरी|जरूरी)(?=[\s,.!:])/iu,
    () => (out.priority = "high"),
  );
  if (out.priority === "normal")
    take(/\s(?:!low|!3|low priority)(?=[\s,.!])/iu, () => (out.priority = "low"));
  take(/\s#([\p{L}\p{M}\p{N}_-]{1,40})(?=\s)/u, (hit) => (out.list = hit[1]!));
  take(
    /\s\+(?:"([^"]{1,60})"|([\p{L}][\p{L}\p{M}\p{N}_-]{0,59}))(?=\s)/u,
    (hit) => (out.project = (hit[1] ?? hit[2])!),
  );
  take(/\s@([\p{L}][\p{L}\p{M}_-]{0,39})(?=\s)/u, (hit) => (out.waitingOn = hit[1]!));
  take(
    /\s(?:takes?|about|lagega|~)\s*(\d{1,3})\s*(min(?:ute)?s?|h(?:ou)?rs?|h)(?=[\s,.])/iu,
    (hit) => (out.estimateMin = Number(hit[1]) * (/^h/i.test(hit[2]!) ? 60 : 1)),
  );
  const said = rest
    .replace(/\s+/g, " ")
    .replace(/^[\s,:-]+/, "")
    .trim();
  const due = dueOf(said, now);
  out.dueAt = due.at;
  out.repeat = due.repeat;
  out.title = (due.at === null ? said : withoutWhen(said, now))
    .replace(/[.!?।]+$/u, "")
    .replace(due.at === null ? /^$/ : /^(?:to|ki|कि)\s+(?=\S)/iu, "")
    .trim()
    .slice(0, 200);
  return out;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A repeat in few words: "every Monday", "every 2 days", "monthly on the 5". Pure. */
export function repeatWords(rule: Recurrence): string {
  if (rule.every === "interval") {
    const minutes = rule.minutes ?? 60;
    return minutes % 60 ? `every ${minutes} minutes` : `every ${minutes / 60} hours`;
  }
  if (rule.every === "hour") return "every hour";
  if (rule.every === "day") return (rule.step ?? 1) > 1 ? `every ${rule.step} days` : "every day";
  if (rule.every === "week") {
    const days = rule.weekdays ?? [1];
    const names =
      days.join() === "1,2,3,4,5" ? "weekday" : days.map((day) => DAYS[day]).join(" and ");
    return (rule.step ?? 1) > 1 ? `every ${rule.step} weeks on ${names}` : `every ${names}`;
  }
  const date = rule.lastWorkingDay
    ? "the last working day"
    : (rule.dayOfMonth ?? 1) >= 31
      ? "the last day"
      : `day ${rule.dayOfMonth ?? 1}`;
  if (!rule.months) return `every month on ${date}`;
  const months = rule.months.map((month) => MONTHS[month]).join(", ");
  return rule.months.length === 1
    ? `every year on ${date} of ${months}`
    : `on ${date} of ${months}`;
}
