/**
 * FRIDAY · when a sentence is due (main process)
 *
 * The main-process twin of `dueFromText`, `parseRecurrence` and `nextOccurrence` in src/lib/friday/speech-parse.ts: a
 * reminder added by an agent tool and one typed in chat get the same due moment (core/__tests__/due-date-parser.test.ts
 * holds the two to the same phrases). It also reads dates ("5 January", 5/1/2027, 5 tarikh), Hindi script and "har roz".
 *
 * A date is only ever read from words that say one: a number in "buy milk 2" is not a date. Words that do name a date
 * but cannot be understood (30 Feb, "end of the month") answer `unclear`, so the caller asks instead of guessing.
 * Pure: `now` is always passed in, and every result is local time.
 */
"use strict";

const DAY_MS = 86_400_000;

const NUMBERS = Object.assign(Object.create(null), {
  ek: 1,
  one: 1,
  an: 1,
  a: 1,
  do: 2,
  two: 2,
  teen: 3,
  tin: 3,
  three: 3,
  char: 4,
  chaar: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  che: 6,
  chhah: 6,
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
  baarah: 12,
  twelve: 12,
  pandrah: 15,
  fifteen: 15,
  bees: 20,
  twenty: 20,
  pachees: 25,
  pachis: 25,
  tees: 30,
  thirty: 30,
  paintalis: 45,
  dedh: 1.5,
  dhai: 2.5,
  adhai: 2.5,
  half: 0.5,
  "half an": 0.5,
  aadha: 0.5,
  aadhe: 0.5,
  adhe: 0.5,
});

/** JS getDay() values (Sunday is 0). */
const WEEKDAYS = Object.assign(Object.create(null), {
  sunday: 0,
  ravivar: 0,
  itvaar: 0,
  itwaar: 0,
  itwar: 0,
  monday: 1,
  somvar: 1,
  somwar: 1,
  somvaar: 1,
  tuesday: 2,
  mangalvar: 2,
  mangalwar: 2,
  mangalvaar: 2,
  wednesday: 3,
  budhvar: 3,
  budhwar: 3,
  budhvaar: 3,
  thursday: 4,
  guruvar: 4,
  guruwar: 4,
  guruvaar: 4,
  friday: 5,
  shukravar: 5,
  shukrawar: 5,
  shukravaar: 5,
  saturday: 6,
  shanivar: 6,
  shaniwar: 6,
  shanivaar: 6,
});
const WEEKDAY = Object.keys(WEEKDAYS).join("|");
/** Short names are ordinary words too ("sat", "sun"), so they count only after on, next, this, every or har. */
const SHORT_DAYS = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
};

const MONTHS = Object.assign(Object.create(null), {
  jan: 0,
  january: 0,
  janvari: 0,
  janwari: 0,
  feb: 1,
  february: 1,
  farvari: 1,
  farwari: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  mai: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  julai: 6,
  aug: 7,
  august: 7,
  agast: 7,
  sep: 8,
  sept: 8,
  september: 8,
  sitambar: 8,
  oct: 9,
  october: 9,
  aktubar: 9,
  nov: 10,
  november: 10,
  navambar: 10,
  dec: 11,
  december: 11,
  disambar: 11,
});
const MONTH = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|");

/** Hindi script -> the Hinglish word the rules below read. Longer words first, so कल never cuts into another word. */
const DEVANAGARI = [
  ["परसों", "parso"],
  ["कल", "kal"],
  ["आज", "aaj"],
  ["सुबह", "subah"],
  ["दोपहर", "dopahar"],
  ["शाम", "shaam"],
  ["रात", "raat"],
  ["बजकर", "baje"],
  ["बजे", "baje"],
  ["साढ़े", "saade"],
  ["साढ़े", "saade"],
  ["सवा", "sawa"],
  ["पौने", "paune"],
  ["डेढ़", "dedh"],
  ["डेढ़", "dedh"],
  ["ढाई", "dhai"],
  ["आधे", "aadhe"],
  ["आधा", "aadha"],
  ["मिनट", "minute"],
  ["सेकंड", "second"],
  ["सेकेंड", "second"],
  ["सेकण्ड", "second"],
  ["घंटे", "ghante"],
  ["घण्टे", "ghante"],
  ["घंटा", "ghanta"],
  ["दिन", "din"],
  ["हफ्ते", "hafte"],
  ["हफ़्ते", "hafte"],
  ["हफ्ता", "hafta"],
  ["महीने", "mahine"],
  ["महीना", "mahine"],
  ["साल", "saal"],
  ["बाद", "baad"],
  ["में", "mein"],
  ["हर", "har"],
  ["रोज़", "roz"],
  ["रोज", "roz"],
  ["अगले", "agle"],
  ["को", "ko"],
  ["तारीख", "tarikh"],
  ["तारीख़", "tarikh"],
  ["सोमवार", "somvar"],
  ["मंगलवार", "mangalvar"],
  ["बुधवार", "budhvar"],
  ["गुरुवार", "guruvar"],
  ["शुक्रवार", "shukravar"],
  ["शनिवार", "shanivar"],
  ["रविवार", "ravivar"],
  ["इतवार", "ravivar"],
  ["जनवरी", "january"],
  ["फरवरी", "february"],
  ["फ़रवरी", "february"],
  ["मार्च", "march"],
  ["अप्रैल", "april"],
  ["मई", "mai"],
  ["जून", "june"],
  ["जुलाई", "july"],
  ["अगस्त", "august"],
  ["सितंबर", "september"],
  ["सितम्बर", "september"],
  ["अक्टूबर", "october"],
  ["अक्तूबर", "october"],
  ["नवंबर", "november"],
  ["नवम्बर", "november"],
  ["दिसंबर", "december"],
  ["दिसम्बर", "december"],
  ["एक", "ek"],
  ["दो", "do"],
  ["तीन", "teen"],
  ["चार", "char"],
  ["पांच", "paanch"],
  ["पाँच", "paanch"],
  ["छह", "chhe"],
  ["छः", "chhe"],
  ["सात", "saat"],
  ["आठ", "aath"],
  ["नौ", "nau"],
  ["दस", "das"],
  ["ग्यारह", "gyarah"],
  ["बारह", "barah"],
  ["पंद्रह", "pandrah"],
  ["पन्द्रह", "pandrah"],
  ["बीस", "bees"],
  ["पच्चीस", "pachees"],
  ["तीस", "tees"],
  ["पैंतालीस", "paintalis"],
];
const HINDI = new Map(DEVANAGARI.map(([hindi, word]) => [hindi.normalize("NFC"), word]));

function normalise(text) {
  return String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[\u0900-\u097f]+/g, (word) => HINDI.get(word) || word)
    .replace(/\b(?:maheen[aei]|mahiney)\b/g, "mahine")
    .replace(/\ba\.m\./g, "am")
    .replace(/\bp\.m\./g, "pm")
    .replace(/\s+/g, " ")
    .trim();
}

const numberOf = (word) => (/^\d+(\.\d+)?$/.test(word) ? Number(word) : NUMBERS[word]);
const midnight = (at) => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day;
};
/** Local midnight of a calendar day, or null when there is no such day (30 February). */
function calendarDay(year, month, day) {
  const at = new Date(year, month, day);
  return at.getFullYear() === year && at.getMonth() === month && at.getDate() === day ? at : null;
}
const fullYear = (text) => (text.length === 2 ? 2000 + Number(text) : Number(text));

/** An explicit calendar day in the text: `{ day }`, `{ bad: "30 feb" }`, or null. */
function calendarDate(raw, today) {
  const settle = (words, year, month, day) => {
    if (year != null) {
      const at = calendarDay(year, month, day);
      return at ? { day: at, month, date: day, year } : { bad: words };
    }
    // No year: the next time that day comes. 29 February may be a few years away.
    for (let ahead = 0; ahead < 8; ahead += 1) {
      const at = calendarDay(today.getFullYear() + ahead, month, day);
      if (at && at >= today) return { day: at, month, date: day };
    }
    return { bad: words };
  };
  let m = /\b(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(raw);
  if (m) return settle(m[0], Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Day first, as India writes it; only a date that cannot be day first is read the other way round.
  m = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/.exec(raw);
  if (m) {
    const [first, second, year] = [Number(m[1]), Number(m[2]), fullYear(m[3])];
    const dayFirst = settle(m[0], year, second - 1, first);
    if (!dayFirst.bad) return dayFirst;
    const monthFirst = settle(m[0], year, first - 1, second);
    // "98-76-54" is a number, not a mistyped date; only a four-digit year makes it one.
    return !monthFirst.bad || m[3].length === 4 ? monthFirst : null;
  }
  m = /\b(?:on|by|due)\s+(\d{1,2})\/(\d{1,2})\b/.exec(raw);
  if (m) return settle(m[0], null, Number(m[2]) - 1, Number(m[1]));
  m = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s*(\\d{4})\\b)?`,
  ).exec(raw);
  if (m) return settle(m[0], m[3] ? Number(m[3]) : null, MONTHS[m[2]], Number(m[1]));
  m = new RegExp(
    `\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?::|am\\b|pm\\b|baje\\b))(?:,?\\s*(\\d{4})\\b)?`,
  ).exec(raw);
  if (m) return settle(m[0], m[3] ? Number(m[3]) : null, MONTHS[m[1]], Number(m[2]));
  m =
    /\b(\d{1,2})\s*tarikh\b/.exec(raw) ||
    /\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:floor|page|line|row|day|time|try|attempt|place|team|level|step|one)\b)/.exec(
      raw,
    );
  if (m) {
    const date = Number(m[1]);
    for (let ahead = 0; ahead < 12; ahead += 1) {
      const at = calendarDay(
        today.getFullYear() + Math.floor((today.getMonth() + ahead) / 12),
        (today.getMonth() + ahead) % 12,
        date,
      );
      if (at && at >= today) return { day: at };
    }
    return { bad: m[0] };
  }
  return null;
}

const MONTHS_ON = [
  /\b(?:in|after|within)\s+(\d+|[a-z]+)\s+(?:months?|mahin[ae])\b/,
  /\b(\d+|[a-z]+)\s+(?:months?|mahin[ae])\s+(?:ke baad|baad|mein|main|me|later|from now)\b/,
];
/** "in 2 months", "2 mahine baad": the same day of that month, or its last day when it is shorter. `{ day }` or null. */
function monthsOn(raw, today) {
  const words = MONTHS_ON.map((re) => re.exec(raw)).find(Boolean);
  const count = words ? numberOf(words[1]) : null;
  if (!count || !Number.isInteger(count)) return null;
  // Beyond a hundred years it is a slip of the tongue.
  if (count > 1200) return { bad: words[0] };
  const last = new Date(today.getFullYear(), today.getMonth() + count + 1, 0).getDate();
  return {
    day: new Date(today.getFullYear(), today.getMonth() + count, Math.min(today.getDate(), last)),
  };
}

/** The day the words name: `{ day }`, `{ bad }`, or null. */
function dayOf(raw, now) {
  const today = midnight(now);
  const plus = (days) => {
    const day = new Date(today.getTime());
    day.setDate(day.getDate() + days);
    return { day, offset: days };
  };
  const dated = calendarDate(raw, today);
  if (dated) return dated;
  const months = monthsOn(raw, today);
  if (months) return months;
  if (/\bparso\b|\bday after tomorrow\b/.test(raw)) return plus(2);
  if (/\bkal\b|\btomorrow\b/.test(raw)) return plus(1);
  if (/\b(today|tonight|aaj)\b/.test(raw)) return plus(0);
  const named =
    new RegExp(`\\b(${WEEKDAY})\\b`).exec(raw) ||
    new RegExp(`\\b(?:on|next|this|coming|by)\\s+(${Object.keys(SHORT_DAYS).join("|")})\\b`).exec(
      raw,
    );
  if (named) {
    const want = WEEKDAYS[named[1]] ?? SHORT_DAYS[named[1]];
    return plus((want - today.getDay() + 7) % 7 || 7);
  }
  if (/\b(next week|agle (hafte|hafta))\b/.test(raw)) return plus(7);
  if (/\b(next month|agle (mahine|mahina|mahine))\b/.test(raw)) {
    const last = new Date(today.getFullYear(), today.getMonth() + 2, 0).getDate();
    return {
      day: new Date(today.getFullYear(), today.getMonth() + 1, Math.min(today.getDate(), last)),
    };
  }
  if (/\b(this|on the|next) weekend\b/.test(raw)) return plus((6 - today.getDay() + 7) % 7 || 7);
  return null;
}

/** The time the words name: `{ hour (1-12 or 0-23), minute, half: "am"|"pm"|null, exact }`, or null. */
function clockOf(raw) {
  let hour = null;
  let minute = 0;
  let half = null;
  let exact = false;
  const part = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/.exec(raw);
  const spoken = /\b(saade|sadhe|sade|sawa|paune)\s+([a-z]+|\d{1,2})\b(?:\s+baje\b)?/.exec(raw);
  const baje =
    /(?:^|[^\d:.])(\d{1,2})[:.](\d{2})\s*baje\b/.exec(raw) ||
    /\b([a-z]+|\d{1,2})\s+baje\b/.exec(raw);
  const digits = /(?:^|[^\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])/.exec(raw);
  const plain = /\bat\s+(\d{1,2})\b(?![\d:/-])/.exec(raw);
  if (part && Number(part[1]) >= 1 && Number(part[1]) <= 12 && Number(part[2] || 0) < 60) {
    hour = Number(part[1]);
    minute = Number(part[2] || 0);
    half = part[3];
  } else if (spoken && numberOf(spoken[2]) >= 1 && numberOf(spoken[2]) <= 12) {
    const base = numberOf(spoken[2]);
    hour = spoken[1] === "paune" ? base - 1 || 12 : base;
    minute = { sawa: 15, paune: 45 }[spoken[1]] || 30;
  } else if (
    baje &&
    numberOf(baje[1]) >= 1 &&
    numberOf(baje[1]) < (/^\d/.test(baje[1]) ? 24 : 13) &&
    Number(baje[2] || 0) < 60
  ) {
    const value = numberOf(baje[1]);
    hour = Math.floor(value);
    minute = value % 1 ? 30 : Number(baje[2] || 0);
    exact = hour > 12;
  } else if (digits) {
    hour = Number(digits[1]);
    minute = Number(digits[2]);
    exact = true;
  } else if (plain && Number(plain[1]) >= 1 && Number(plain[1]) <= 12) {
    hour = Number(plain[1]);
  } else if (/\b(?:at|by) noon\b/.test(raw))
    return { hour: 12, minute: 0, half: null, exact: true };
  else if (/\b(?:at|by) midnight\b/.test(raw))
    return { hour: 0, minute: 0, half: null, exact: true, late: true };
  if (hour === null) return null;
  if (!half && (!exact || hour <= 12)) {
    const words = partOfDay(raw);
    // "18:30" and "05:30" already say which half; "5:30 shaam" does not.
    if (words && !(exact && /^0/.test(digits ? digits[1] : ""))) {
      half = words === "morning" ? "am" : "pm";
      exact = false;
      // Night runs past midnight: "raat 12 baje" and "raat 1 baje" are the early hours after that evening.
      if (words === "night" && (hour === 12 || hour <= 3))
        return { hour: hour % 12, minute, half: "am", exact, late: true };
    }
  }
  return { hour, minute, half, exact };
}

/** "morning", "noon", "evening", "night", or "" when the words name no part of the day. */
function partOfDay(raw) {
  if (/\b(subah|morning)\b/.test(raw)) return "morning";
  if (/\b(dopahar|afternoon)\b/.test(raw)) return "noon";
  if (/\b(shaam|sham|evening)\b/.test(raw)) return "evening";
  if (/\b(raat|night|tonight)\b/.test(raw)) return "night";
  return "";
}

/** The hour (0 to 23) a clock reading means on a day; a bare 1 to 12 takes the likelier half. */
function hourOn(clock, now, today) {
  if (clock.half === "am") return clock.hour % 12;
  if (clock.half === "pm") return (clock.hour % 12) + 12;
  if (clock.exact) return clock.hour;
  if (today) {
    const cur = new Date(now);
    const morning = clock.hour % 12;
    return morning * 60 + clock.minute > cur.getHours() * 60 + cur.getMinutes()
      ? morning
      : morning + 12;
  }
  if (clock.hour === 12) return 12;
  return clock.hour >= 7 ? clock.hour : clock.hour + 12;
}

const UNIT_MS = { sec: 1000, min: 60_000, hour: 3_600_000, day: DAY_MS, week: 7 * DAY_MS };
const unitOf = (word) =>
  /^s/.test(word)
    ? "sec"
    : /^m/.test(word)
      ? "min"
      : /^(h(ou)?r|gh)/.test(word)
        ? "hour"
        : /^d/.test(word)
          ? "day"
          : "week";

/** "in 2 hours", "after 10 minutes", "2 ghante baad": `{ ms, unit }`, or null. */
function relativeOf(raw) {
  const count = "(\\d+(?:\\.\\d+)?|half an|[a-z]+)";
  const m =
    new RegExp(
      `\\b(?:in|after|within)\\s+${count}\\s*(secs?|seconds?|min|mins|minutes?|hours?|hrs?|days?|weeks?|ghante|ghanta|din|hafte)\\b`,
    ).exec(raw) ||
    new RegExp(
      `\\b${count}\\s*(secs?|seconds?|min|mins|minutes?|hours?|hrs?|ghante|ghanta|din|days?|hafte|hafta|weeks?)\\s+(?:ke baad|baad|mein|main|me|later|from now)\\b`,
    ).exec(raw);
  const n = m ? numberOf(m[1]) : null;
  if (!n) return null;
  const unit = unitOf(m[2]);
  return { ms: Math.round((n * UNIT_MS[unit]) / 1000) * 1000, unit, count: n };
}

/** "every month on the last day": the 31st, which is the last day of a shorter month too. */
const LAST_DAY = /\blast day\b|\b(?:aa?khri|aa?khiri) (?:din|tarikh)\b/;

/** "every day at 9 pm", "har somvar subah 8 baje", "monthly on the 5th": the rule, `{ unclear }`, or null. */
function parseRecurrence(text) {
  const raw = normalise(text);
  if (!raw) return null;
  const strong = /\b(every|each|har|roz|rozana|everyday)\b/.test(raw);
  const adjective = /\b(daily|weekly|monthly|yearly|hourly|nightly|weekdays)\b/.exec(raw);
  const clock = clockOf(raw);
  if (!strong) {
    if (!adjective) return null;
    // "send the daily report tomorrow" is one reminder: the adjective is a schedule only with a time of its own or at
    // the end, and never beside another day.
    const atEnd = raw.endsWith(adjective[0]);
    // ("monthly on the 5th" and "weekly on monday" name the day of the schedule itself.)
    const oneDay = /^(weekly|monthly|yearly)$/.test(adjective[0])
      ? /\b(today|tonight|aaj|kal|tomorrow|parso)\b/.test(raw)
      : Boolean(dayOf(raw, 0));
    if ((!clock && !atEnd) || oneDay) return null;
  }
  let at = { hour: 9, minute: 0 };
  if (clock) at = { hour: hourOn(clock, 0, false), minute: clock.minute };
  else if (partOfDay(raw))
    at.hour = { morning: 8, noon: 13, evening: 18, night: 21 }[partOfDay(raw)];
  if (/\bhourly\b|\b(every|each|har)\s+(hour|ghante|ghanta)\b/.test(raw))
    return { every: "hour", hour: 9, minute: clock ? clock.minute : 0 };
  if (/\bweekdays?\b|\bworking days?\b/.test(raw))
    return { every: "week", weekdays: [1, 2, 3, 4, 5], ...at };
  const short = Object.keys(SHORT_DAYS).join("|");
  const days = [
    ...[...raw.matchAll(new RegExp(`\\b(${WEEKDAY})s?\\b`, "g"))].map((m) => WEEKDAYS[m[1]]),
    ...[...raw.matchAll(new RegExp(`\\b(?:every|each|har|and)\\s+(${short})\\b`, "g"))].map(
      (m) => SHORT_DAYS[m[1]],
    ),
  ];
  if (days.length) return { every: "week", weekdays: [...new Set(days)].sort(), ...at };
  if (/\byearly\b|\b(every|each|har)\s+(year|saal)\b/.test(raw)) {
    const dated = calendarDate(raw, new Date(2024, 0, 1));
    return dated && dated.date
      ? { every: "year", month: dated.month, dayOfMonth: dated.date, ...at }
      : { unclear: true };
  }
  if (/\bmonthly\b|\b(every|each|har)\s+(month|mahine|mahina)\b/.test(raw)) {
    const date =
      /\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/.exec(raw) ||
      /\b(\d{1,2})(?:st|nd|rd|th)\b/.exec(raw) ||
      /\b(\d{1,2})\s*tarikh\b/.exec(raw);
    const last = LAST_DAY.test(raw);
    return {
      every: "month",
      dayOfMonth: last ? 31 : Math.min(31, Math.max(1, Number(date ? date[1] : 1))),
      ...at,
    };
  }
  if (/\bweekly\b|\b(every|each|har)\s+(week|hafte|hafta)\b/.test(raw))
    return { every: "week", weekdays: [1], ...at };
  if (
    /\b(daily|nightly|everyday|rozana|roz)\b|\b(every|each|har)\s+(day|din|night|raat|morning|subah|evening|shaam)\b/.test(
      raw,
    )
  )
    return { every: "day", ...at };
  // "every 2 days", "har do ghante": a repeat FRIDAY's reminders do not have.
  return /\b(every|each|har)\s+(other|\d+|do|teen|two|three)\b/.test(raw)
    ? { unclear: true }
    : null;
}

/** The date a monthly rule falls on in the month of a day: the 31st is the last day of a shorter month. */
const dateInMonth = (rule, at) =>
  Math.min(rule.dayOfMonth || 1, new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate());

/** The first moment of a rule after `after`, or null when none comes within eight years. */
function nextOccurrence(rule, after) {
  if (rule.every === "hour") {
    const at = new Date(after);
    at.setMinutes(rule.minute, 0, 0);
    if (at.getTime() <= after) at.setHours(at.getHours() + 1);
    return at.getTime();
  }
  const day = midnight(after);
  for (let ahead = 0; ahead < 366 * 8; ahead += 1) {
    const at = new Date(day.getTime());
    at.setDate(at.getDate() + ahead);
    if (rule.every === "week" && !(rule.weekdays || [1]).includes(at.getDay())) continue;
    if (rule.every === "month" && at.getDate() !== dateInMonth(rule, at)) continue;
    if (rule.every === "year" && (at.getMonth() !== rule.month || at.getDate() !== rule.dayOfMonth))
      continue;
    at.setHours(rule.hour, rule.minute, 0, 0);
    if (at.getTime() > after) return at.getTime();
  }
  return null;
}

/**
 * Everything a sentence says about time: `{ at, repeat, unclear }`. `at` is null when it names no time; `unclear`
 * holds the words when it does name one that cannot be read; `repeat` is a rule for nextOccurrence.
 */
function readWhen(text, now, { defaultHour = 9 } = {}) {
  const none = { at: null, repeat: null, unclear: null };
  const source = String(text == null ? "" : text).trim();
  const raw = normalise(source);
  if (!raw) return none;
  // A full timestamp says its own zone.
  const stamp =
    /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?(?![\w:])/i.exec(
      source,
    );
  if (stamp) {
    const at = Date.parse(stamp[0]);
    return Number.isNaN(at) ? { ...none, unclear: stamp[0] } : { ...none, at };
  }
  const named = dayOf(raw, now);
  if (named && named.bad) return { ...none, unclear: named.bad };
  const repeat = parseRecurrence(raw);
  if (repeat && repeat.unclear) return { ...none, unclear: source.slice(0, 80) };
  if (repeat) {
    // "every day from tomorrow" starts on the named day; a weekday or a date inside the rule is the rule itself.
    const start =
      named && named.offset > 0 && repeat.every !== "week" ? named.day.getTime() - 1 : now;
    return { ...none, at: nextOccurrence(repeat, Math.max(now, start)), repeat };
  }
  const clock = clockOf(raw);
  const relative = relativeOf(raw);
  if (relative && !named) {
    // Beyond a hundred years it is a slip of the tongue, and far beyond it no date at all.
    if (relative.ms > 36525 * DAY_MS) return { ...none, unclear: source.slice(0, 80) };
    // "in 2 days at 5 pm" names a day; "in 2 hours" names the moment itself.
    if (!clock || (relative.unit !== "day" && relative.unit !== "week"))
      return { ...none, at: now + relative.ms };
    const day = midnight(now);
    day.setDate(day.getDate() + Math.round(relative.ms / DAY_MS));
    day.setHours(hourOn(clock, now, false), clock.minute, 0, 0);
    return { ...none, at: day.getTime() };
  }
  const words = partOfDay(raw);
  const loose =
    /\b(this|in the) (morning|afternoon|evening)\b|\b(subah|dopahar|shaam|sham|raat) ko\b/.test(
      raw,
    );
  if (!named && !clock && !loose) {
    const vague =
      /\b(end of (the )?(month|week|year)|(mahine|hafte|saal) ke (end|ant)|next (year|quarter)|agle saal|(kuch|few|some|couple of) (din|days|hours|ghante|weeks))\b/.exec(
        raw,
      );
    return vague ? { ...none, unclear: vague[0] } : none;
  }
  const day = named ? new Date(named.day.getTime()) : midnight(now);
  const today = day.getTime() === midnight(now).getTime();
  if (clock) {
    if (clock.late) day.setDate(day.getDate() + (named || new Date(now).getHours() > 3 ? 1 : 0));
    day.setHours(hourOn(clock, now, today && !clock.late), clock.minute, 0, 0);
  } else
    day.setHours(
      { morning: defaultHour, noon: 13, evening: 18, night: 21 }[words] ?? defaultHour,
      0,
      0,
      0,
    );
  // A time without a day is the next time it comes round.
  if (!named && day.getTime() <= now) day.setDate(day.getDate() + 1);
  return { ...none, at: day.getTime() };
}

/** Free text to one due moment, or null. */
function dueFromText(text, now, defaultHour = 9) {
  return readWhen(text, now, { defaultHour }).at;
}

module.exports = { readWhen, dueFromText, parseRecurrence, nextOccurrence };
