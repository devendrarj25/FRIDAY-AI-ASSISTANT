import {
  applyCorrections,
  biasPrompt as biasLine,
  learnCorrection,
  resetCorrections,
} from "./asr-bias";

/** Hindi and Hinglish numbers, clock phrases, and relative days. No calendar date is required. */

const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  che: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  pandrah: 15,
  fifteen: 15,
  bees: 20,
  twenty: 20,
  pachees: 25,
  pachis: 25,
  tees: 30,
  thirty: 30,
  paintalis: 45,
};

const WEEKDAYS = ["somvar", "mangalvar", "budhvar", "guruvar", "shukravar", "shanivar", "ravivar"];

export type WhenPhrase = {
  label: string;
  dayOffset: number | null;
  weekday: string | null;
  hour: number | null;
  minute: number | null;
  /** am or pm when the words say so ("5pm", "shaam 5 baje"); hour stays 1 to 12. */
  meridiem?: "am" | "pm" | null;
  /** A time given as "in 10 minutes": minutes from now. */
  inMinutes?: number | null;
  /** "next friday", "agle shukravar": never today. */
  nextWeek?: boolean;
  /** The part of the day the words name, for a day without a clock time ("kal shaam"). */
  part?: "morning" | "noon" | "evening" | "night" | null;
  /** "raat 12 baje", "raat 1 baje": the early hours after that evening, so the next calendar day. */
  late?: boolean;
};

const EN_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** Devanagari time words, and other spellings of a weekday or a part of an hour, as the one form read below. */
const SPELLED: [RegExp, string][] = (
  [
    ["कल", "kal"],
    ["आज", "aaj"],
    ["परसों|परसो", "parso"],
    ["सुबह|सवेरे", "subah"],
    ["दोपहर", "dopahar"],
    ["शाम", "shaam"],
    ["रात", "raat"],
    ["बजे", "baje"],
    ["बाद", "baad"],
    ["में|मे", "me"],
    ["को", "ko"],
    ["घंटे|घंटा|घण्टे|घंटों", "ghante"],
    ["मिनट", "minute"],
    ["सेकंड|सेकेंड|सेकण्ड", "second"],
    ["दिन", "din"],
    ["maheen[aei]|mahiney|महीने|महीना", "mahine"],
    ["हफ्ते|हफ़्ते|हफ्ता", "hafte"],
    ["तारीख|तारीख़", "tarikh"],
    ["हर", "har"],
    ["रोज़|रोज|रोजाना", "roz"],
    ["अगले|अगली", "agle"],
    ["साढ़े|साढे|saadhe|sadhe|sade", "saade"],
    ["सवा", "sawa"],
    ["पौने", "paune"],
    ["आधे|आधा|aadha", "aadhe"],
    ["डेढ़|डेढ", "dedh"],
    ["ढाई|dhaai", "dhai"],
    ["एक", "ek"],
    ["दो", "do"],
    ["तीन", "teen"],
    ["चार", "char"],
    ["पांच|पाँच", "paanch"],
    ["छह|छः|छे", "chhe"],
    ["सात", "saat"],
    ["आठ", "aath"],
    ["नौ", "nau"],
    ["दस", "das"],
    ["ग्यारह", "gyarah"],
    ["बारह", "barah"],
    ["पंद्रह|पन्द्रह", "pandrah"],
    ["बीस", "bees"],
    ["पच्चीस", "pachees"],
    ["तीस", "tees"],
    ["पैंतालीस", "paintalis"],
    ["जनवरी", "january"],
    ["फरवरी|फ़रवरी", "february"],
    ["मार्च", "march"],
    ["अप्रैल", "april"],
    ["मई", "may"],
    ["जून", "june"],
    ["जुलाई", "july"],
    ["अगस्त", "august"],
    ["सितंबर|सितम्बर", "september"],
    ["अक्टूबर|अक्तूबर", "october"],
    ["नवंबर|नवम्बर", "november"],
    ["दिसंबर|दिसम्बर", "december"],
    ["somwar|सोमवार", "somvar"],
    ["mangalwar|मंगलवार", "mangalvar"],
    ["budhwar|बुधवार", "budhvar"],
    ["guruwar|brihaspativar|veervar|गुरुवार|गुरूवार|बृहस्पतिवार", "guruvar"],
    ["shukrawar|शुक्रवार", "shukravar"],
    ["shaniwar|शनिवार", "shanivar"],
    ["raviwar|itwar|itvar|रविवार|इतवार", "ravivar"],
  ] as [string, string][]
).map(([source, form]) => [
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${source.normalize("NFC")})(?![\\p{L}\\p{M}])`, "giu"),
  form,
]);

const AFTER =
  /(?<![\w.])(\d+(?:\.\d+)?|half an|[a-z]+)\s*(sec(?:ond)?s?|min(?:ute)?s?|ghant[ae]|hours?|hrs?|din|days?|haft[ae]|weeks?)\s+(?:ke baad|baad|me|mein|main|later|from now)\b/g;
const FROM_NOW =
  /\b(?:in|after|within)\s+(\d+(?:\.\d+)?|half an|[a-z]+)\s*(sec(?:ond)?s?|min(?:ute)?s?|ghant[ae]|hours?|hrs?|din|days?|haft[ae]|weeks?)\b/g;

/**
 * The time words of a text in the shapes `parseWhen` reads: one script, one spelling, "2 ghante baad" as "in 120
 * minutes", "3 din baad" as "dayplus 3", "half past 6" and "noon" as clock times.
 */
function plainWhen(text: string): string {
  let raw = String(text || "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));
  for (const [re, form] of SPELLED) raw = raw.replace(re, form);
  const later = (all: string, count: string, unit: string): string => {
    const n = /^\d/.test(count)
      ? Number(count)
      : /^(?:half an|half|aadhe)$/.test(count)
        ? 0.5
        : /^an?$/.test(count)
          ? 1
          : count === "sawa"
            ? 1.25
            : parseNumberToken(count);
    if (n === null || !Number.isFinite(n)) return all;
    if (/^s/.test(unit)) return `in ${Math.round(n)} seconds`;
    if (/^m/.test(unit))
      return Number.isInteger(n) ? `in ${n} minutes` : `in ${Math.round(n * 60)} seconds`;
    if (/^(?:g|h(?!aft))/.test(unit)) return `in ${Math.round(n * 60)} minutes`;
    return `dayplus ${Math.round(n * (/^(?:w|haft)/.test(unit) ? 7 : 1))}`;
  };
  return raw
    .replace(AFTER, later)
    .replace(FROM_NOW, later)
    .replace(/\b(?:next week|agle hafte)\b/g, "dayplus 7")
    .replace(/\bhalf past (\d{1,2})\b(?!:)(?=\s*(?:am|pm)\b)/g, "$1:30")
    .replace(/\bhalf past (\d{1,2})\b(?!:)/g, "$1:30 baje")
    .replace(/\bquarter past (\d{1,2})\b(?!:)(?=\s*(?:am|pm)\b)/g, "$1:15")
    .replace(/\bquarter past (\d{1,2})\b(?!:)/g, "$1:15 baje")
    .replace(
      /\bquarter to (\d{1,2})\b(?!:)/g,
      (_all, hour: string) => `${((Number(hour) + 10) % 12) + 1}:45`,
    )
    .replace(/\b(?:at )?noon\b/g, "12:00 pm")
    .replace(/\b(?:at )?midnight\b/g, "raat 12 baje");
}

function hourOf(word: string): number | null {
  const value = parseNumberToken(word);
  if (value === null || value < 1 || value > 12 || !Number.isInteger(value)) return null;
  return value;
}

export function parseNumberToken(token: string): number | null {
  const word = token.trim().toLowerCase();
  if (/^\d+$/.test(word)) return Number(word);
  if (word in ONES) return ONES[word] ?? null;
  if (word === "dedh") return 1.5;
  if (word === "dhai" || word === "adhai") return 2.5;
  return null;
}

export function parseWhen(text: string): WhenPhrase | null {
  const raw = plainWhen(text).trim();
  if (!raw) return null;
  let dayOffset: number | null = null;
  let weekday: string | null = null;
  let hour: number | null = null;
  let minute: number | null = null;
  let label = "";
  const part = partOfDay(raw);

  if (/\bparso\b/.test(raw)) {
    dayOffset = 2;
    label = "parso";
  } else if (/\bkal\b/.test(raw)) {
    dayOffset = /\b(subah|morning|baje)\b/.test(raw) ? 1 : null;
    label = "kal";
  }
  const plus = raw.match(/\bdayplus (\d{1,4})\b/);
  if (plus?.[1]) {
    dayOffset = Number(plus[1]);
    label = label || `${plus[1]} days`;
  }
  const nextDay = raw.match(new RegExp(`\\b(agle\\s+)?(${WEEKDAYS.join("|")})\\b`));
  if (nextDay?.[2]) {
    weekday = nextDay[2];
    label = label || `${nextDay[1] ? "agle " : ""}${nextDay[2]}`;
  }

  const paune = raw.match(/\bpaune\s+([a-z]+|\d+)\b/);
  const sawa = raw.match(/\bsawa\s+([a-z]+|\d+)\b/);
  const saade = raw.match(/\b(?:saade|sade|saade)\s+([a-z]+|\d+)\b/);
  if (paune?.[1]) {
    const base = hourOf(paune[1]) ?? (/^\d+$/.test(paune[1]) ? Number(paune[1]) : null);
    if (base && base >= 1) {
      hour = base - 1;
      minute = 45;
      label = label || "paune";
    }
  } else if (sawa?.[1]) {
    const base = hourOf(sawa[1]) ?? (/^\d+$/.test(sawa[1]) ? Number(sawa[1]) : null);
    if (base) {
      hour = base;
      minute = 15;
      label = label || "sawa";
    }
  } else if (saade?.[1]) {
    const base = hourOf(saade[1]) ?? (/^\d+$/.test(saade[1]) ? Number(saade[1]) : null);
    if (base) {
      hour = base;
      minute = 30;
      label = label || "saade";
    }
  } else {
    // "5:30 baje" is one clock reading; without this the minutes would be read as the hour.
    const exact = raw.match(/(?:^|[^\d:.])(\d{1,2})[:.]([0-5]\d)\s*baje\b/);
    const clock = exact ? null : raw.match(/\b([a-z]+|\d+)\s+baje\b/);
    if (exact?.[1] && Number(exact[1]) < 24) {
      hour = Number(exact[1]);
      minute = Number(exact[2]);
      label = label || "baje";
    } else if (clock?.[1]) {
      const base = hourOf(clock[1]) ?? (/^\d+$/.test(clock[1]) ? Number(clock[1]) : null);
      if (base) {
        hour = base;
        minute = 0;
        label = label || "baje";
      }
    }
  }

  let meridiem: "am" | "pm" | null = null;
  let inMinutes: number | null = null;

  // English shapes. They only fill what the Hindi reading above left empty, so nothing it understood changes.
  if (dayOffset === null && /\bday after tomorrow\b/.test(raw)) {
    dayOffset = 2;
    label = label || "day after tomorrow";
  } else if (dayOffset === null && /\btomorrow\b/.test(raw)) {
    dayOffset = 1;
    label = label || "tomorrow";
  } else if (dayOffset === null && /\b(today|tonight|aaj)\b/.test(raw)) {
    dayOffset = 0;
    label = label || raw.match(/\b(today|tonight|aaj)\b/)?.[1] || "today";
  }
  if (!weekday) {
    const named = raw.match(
      new RegExp(`\\b(?:next|on|this|coming)?\\s*(${EN_WEEKDAYS.join("|")})\\b`),
    );
    if (named?.[1]) {
      weekday = named[1];
      label = label || named[1];
    }
  }
  if (hour === null) {
    const clock12 = raw.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/);
    const clock24 = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*(?:am|pm))/);
    const atHour = raw.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/);
    if (clock12?.[1]) {
      const base = Number(clock12[1]);
      if (base >= 1 && base <= 12) {
        hour = base;
        minute = clock12[2] ? Number(clock12[2]) : 0;
        meridiem = clock12[3]?.startsWith("a") ? "am" : "pm";
        label = label || `${base}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${meridiem}`;
      }
    } else if (clock24?.[1]) {
      const base = Number(clock24[1]);
      hour = base % 12 === 0 ? 12 : base % 12;
      minute = Number(clock24[2]);
      // "18:30" and "05:30" say which half they mean; "9:30 raat" leaves it to the words.
      if (!part || base === 0 || base > 12 || clock24[1].startsWith("0"))
        meridiem = base >= 12 ? "pm" : "am";
      label = label || clock24[0];
    } else if (atHour?.[1]) {
      const base = Number(atHour[1]);
      if (base >= 1 && base <= 12) {
        hour = base;
        minute = atHour[2] ? Number(atHour[2]) : 0;
        label = label || `at ${base}`;
      }
    }
  }
  const relative = raw.match(
    /\bin\s+(\d+|an?|half an)\s*(secs?|seconds?|min|mins|minutes?|hours?|hrs?)\b/,
  );
  if (relative?.[2] && dayOffset === null && hour === null) {
    const count = /^\d+$/.test(relative[1] ?? "")
      ? Number(relative[1])
      : relative[1] === "half an"
        ? 0.5
        : 1;
    inMinutes = relative[2].startsWith("s")
      ? count / 60
      : Math.round(count * (relative[2].startsWith("h") ? 60 : 1));
    label = label || `in ${relative[1]} ${relative[2]}`;
  }
  // Night runs past midnight: twelve, one, two and three at night are the hours after it.
  const late = part === "night" && meridiem === null && (hour === 12 || (hour ?? 9) <= 3);
  if (meridiem === null && hour !== null && hour <= 12 && part)
    meridiem = part === "morning" || late ? "am" : "pm";

  if (dayOffset === null && !weekday && hour === null && inMinutes === null) return null;
  return {
    label: label || raw.slice(0, 40),
    dayOffset,
    weekday,
    hour,
    minute,
    meridiem,
    inMinutes,
    part,
    ...(late ? { late } : {}),
    ...(weekday && /\b(?:next|agle)\s/.test(raw) ? { nextWeek: true } : {}),
  };
}

function partOfDay(raw: string): NonNullable<WhenPhrase["part"]> | null {
  if (/\b(subah|morning)\b/.test(raw)) return "morning";
  if (/\b(dopahar|afternoon)\b/.test(raw)) return "noon";
  if (/\b(shaam|sham|evening)\b/.test(raw)) return "evening";
  if (/\b(raat|night|tonight)\b/.test(raw)) return "night";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAY_MONTH = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s*(\\d{4})\\b)?`,
);
const MONTH_DAY = new RegExp(
  `\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?::|am\\b|pm\\b|baje\\b))(?:,?\\s*(\\d{4})\\b)?`,
);

/** "in 2 months", "2 mahine baad": the same day of that month, or its last day when it is shorter. */
const MONTHS_ON = [
  /\b(?:in|after|within)\s+(\d+|[a-z]+)\s+(?:months?|mahin[ae])\b/,
  /\b(\d+|[a-z]+)\s+(?:months?|mahin[ae])\s+(?:ke baad|baad|mein|main|me|later|from now)\b/,
];
function monthsOn(raw: string, today: Date): number | "bad" | null {
  const words = MONTHS_ON.map((re) => re.exec(raw)).find(Boolean)?.[1];
  const count = words ? parseNumberToken(words.replace(/^an?$/, "one")) : null;
  if (!count || !Number.isInteger(count)) return null;
  // Beyond a hundred years it is a slip of the tongue.
  if (count > 1200) return "bad";
  const last = new Date(today.getFullYear(), today.getMonth() + count + 1, 0).getDate();
  const date = Math.min(today.getDate(), last);
  return new Date(today.getFullYear(), today.getMonth() + count, date).getTime();
}

/** "on the 3rd" is a day of the month; "on the 3rd floor" is not. */
const ON_THE_NTH =
  /\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:floor|page|line|row|day|time|try|attempt|place|team|level|step|one)\b)/;

/**
 * The calendar day a text names ("5 January", "Jan 5 2027", "5 tarikh"): local midnight, the next time that day comes
 * when no year is said, "bad" for a day that does not exist (30 February), or null when no date is named.
 */
export function calendarDayIn(text: string, now: number): number | "bad" | null {
  const raw = plainWhen(text);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const real = (year: number, month: number, day: number) => {
    const at = new Date(year, month, day);
    return at.getDate() === day && at.getMonth() === ((month % 12) + 12) % 12 ? at.getTime() : null;
  };
  const first = (days: (number | null)[]) =>
    days.find((at): at is number => at !== null && at >= today.getTime()) ?? "bad";
  // "2027-01-05", and "5/1/2027" with the day first, as it is written in India.
  const iso = /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(raw);
  if (iso) return real(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) ?? "bad";
  const slashed = /(?<![\d/])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?!\d)/.exec(raw);
  if (slashed) return real(Number(slashed[3]), Number(slashed[2]) - 1, Number(slashed[1])) ?? "bad";
  const dayFirst = DAY_MONTH.exec(raw);
  const monthFirst = dayFirst ? null : MONTH_DAY.exec(raw);
  const [day, name, year] = dayFirst
    ? [dayFirst[1], dayFirst[2], dayFirst[3]]
    : [monthFirst?.[2], monthFirst?.[1], monthFirst?.[3]];
  if (day && name) {
    const month = MONTHS.indexOf(name.slice(0, 3));
    if (year) return real(Number(year), month, Number(day)) ?? "bad";
    // 29 February may be a few years away.
    return first(
      Array.from({ length: 8 }, (_, i) => real(today.getFullYear() + i, month, Number(day))),
    );
  }
  const tarikh = /\b(\d{1,2})\s*tarikh\b/.exec(raw) ?? ON_THE_NTH.exec(raw);
  if (!tarikh?.[1]) return monthsOn(raw, today);
  return first(
    Array.from({ length: 12 }, (_, i) =>
      real(today.getFullYear(), today.getMonth() + i, Number(tarikh[1])),
    ),
  );
}

/* ------------------------------------------------------------ one due-date reading */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Monday-first words to JS getDay() (Sunday is 0). Hindi and English share one table. */
const WEEKDAY_INDEX: Record<string, number> = {
  somvar: 1,
  mangalvar: 2,
  budhvar: 3,
  guruvar: 4,
  shukravar: 5,
  shanivar: 6,
  ravivar: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 0,
};

const WEEKDAY_WORDS = Object.keys(WEEKDAY_INDEX).join("|");

/** The hour of day (0 to 23) a clock reading means, from its words; a bare 1 to 12 takes the likelier half. */
function clockHour(phrase: WhenPhrase, now: number, onToday: boolean): number {
  const base = phrase.hour ?? 9;
  if (phrase.meridiem === "am") return base % 12;
  if (phrase.meridiem === "pm") return (base % 12) + 12;
  if (base === 0 || base > 12) return base % 24;
  if (onToday) {
    // Today: the next occurrence of that clock reading, morning half first.
    const nowHour = new Date(now).getHours();
    const nowMinute = new Date(now).getMinutes();
    const minute = phrase.minute ?? 0;
    const morning = base % 12;
    if (morning > nowHour || (morning === nowHour && minute > nowMinute)) return morning;
    return morning + 12;
  }
  if (base === 12) return 12;
  return base >= 7 ? base : base + 12;
}

/**
 * The moment a reading points at, in local time, or null when it names no day or time. A time without a
 * day means the next time that clock reading comes round. A day without a time takes `defaultHour`
 * (9, or 21 for "tonight"). Nothing here reads the clock: `now` is always passed in.
 */
export function resolveWhen(
  phrase: WhenPhrase,
  now: number,
  /** `day` is the local midnight of a calendar date the words name. */
  options: { defaultHour?: number; day?: number } = {},
): number | null {
  if (typeof phrase.inMinutes === "number") return now + phrase.inMinutes * 60_000;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const minute = phrase.minute ?? 0;
  const tonight = /tonight/.test(phrase.label);
  let dayOffset = phrase.dayOffset;
  if (dayOffset === null && phrase.weekday) {
    const want = WEEKDAY_INDEX[phrase.weekday.replace(/^agle\s+/, "")];
    if (want !== undefined) {
      const ahead = (want - start.getDay() + 7) % 7;
      dayOffset = ahead || 7;
      // "Friday 5pm" said on a Friday at three is today; said at six it is next week.
      if (!ahead && phrase.hour !== null && !phrase.nextWeek) {
        const today = new Date(start.getTime());
        today.setHours(clockHour(phrase, now, true), minute, 0, 0);
        if (today.getTime() > now && today.getDay() === want && !phrase.late) dayOffset = 0;
      }
    }
  }
  const hasHour = phrase.hour !== null;
  if (dayOffset === null && !hasHour && !phrase.part && options.day === undefined) return null;
  const explicitDay = dayOffset !== null || options.day !== undefined;
  const day = new Date(options.day ?? start.getTime());
  if (options.day === undefined) day.setDate(day.getDate() + (dayOffset ?? 0));
  const onToday = day.getTime() === start.getTime();
  if (phrase.late && (explicitDay || new Date(now).getHours() > 3)) day.setDate(day.getDate() + 1);
  const hour = hasHour
    ? clockHour(phrase, now, onToday)
    : tonight
      ? 21
      : phrase.part && phrase.part !== "morning"
        ? { noon: 13, evening: 18, night: 21 }[phrase.part]
        : (options.defaultHour ?? 9);
  day.setHours(hour, hasHour ? minute : 0, 0, 0);
  let at = day.getTime();
  if (!explicitDay && at <= now) at += DAY_MS;
  return at;
}

const LOOSE_PART =
  /\b(?:this|in the) (?:morning|afternoon|evening)\b|\b(?:subah|dopahar|shaam|sham|raat) ko\b/;

/** Free text to one due moment: the Hindi, Hinglish and English shapes `parseWhen` reads, and "kal" as tomorrow. */
export function dueFromText(
  text: string,
  now: number,
  options: { defaultHour?: number } = {},
): number | null {
  const raw = plainWhen(text);
  const day = calendarDayIn(raw, now);
  // A date that does not exist is asked about, never moved to another day.
  if (day === "bad") return null;
  let phrase = parseWhen(raw);
  if (day !== null) {
    const none = { label: "date", dayOffset: null, weekday: null, hour: null, minute: null };
    return resolveWhen({ part: partOfDay(raw), ...(phrase ?? none), inMinutes: null }, now, {
      ...options,
      day,
    });
  }
  // "shaam ko", "this evening": a part of the day by itself is the next time it comes.
  if (!phrase && LOOSE_PART.test(raw))
    phrase = {
      label: raw.slice(0, 40),
      dayOffset: null,
      weekday: null,
      hour: null,
      minute: null,
      part: partOfDay(raw),
    };
  if (!phrase && /\bkal\b/.test(raw)) {
    phrase = {
      label: "kal",
      dayOffset: 1,
      weekday: null,
      hour: null,
      minute: null,
      part: partOfDay(raw),
    };
  } else if (phrase && phrase.dayOffset === null && !phrase.weekday && /\bkal\b/.test(raw)) {
    phrase = { ...phrase, dayOffset: 1 };
  }
  return phrase ? resolveWhen(phrase, now, options) : null;
}

export type Recurrence = {
  /** `interval` is every `minutes` minutes, counted from midnight. */
  every: "interval" | "hour" | "day" | "week" | "month";
  minutes?: number;
  /** Every second day or third week: `step` is 2 or 3. */
  step?: number;
  /** JS getDay() values for a weekly rule (Sunday is 0). */
  weekdays?: number[];
  dayOfMonth?: number;
  /** The last day of the month that is Monday to Friday. */
  lastWorkingDay?: boolean;
  /** The months (0 to 11) of a quarterly or yearly rule; without it every month. */
  months?: number[];
  hour: number;
  minute: number;
};

/** "every month on the last day": the 31st, which is the last day of a shorter month too. */
const LAST_DAY = /\blast day\b|\b(?:aa?khri|aa?khiri) (?:din|tarikh)\b/;

const LAST_WORKING_DAY =
  /\blast (?:working|business|week) ?day\b|\b(?:aa?khri|aa?khiri) (?:kaam ka|working) (?:din|day)\b/;
const EACH_COUNT =
  /\b(?:every|each|har)\s+(\d{1,4})\s*(m|mins?|minutes?|minat|h|hrs?|hours?|ghante|ghanta|days?|din|weeks?|hafte|hafta)\b/;
const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const MONTH_WORD =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** The day and month a yearly rule names ("on 1 april", "15th march", "march 15"). */
function yearlyDay(raw: string): { dayOfMonth: number; month: number } | null {
  const first = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORD})\\b`).exec(
    raw,
  );
  const second = first ? null : new RegExp(`\\b(${MONTH_WORD})\\s+(\\d{1,2})\\b`).exec(raw);
  const day = Number(first?.[1] ?? second?.[2]);
  const month = MONTH_NAMES.indexOf(String(first?.[2] ?? second?.[1]).slice(0, 3));
  return month >= 0 && day >= 1 && day <= 31 ? { dayOfMonth: day, month } : null;
}

/**
 * "daily 9am", "every monday", "har somvar subah 8 baje", "monthly on the 5th", "weekdays at 7pm", "every 15 minutes",
 * "every 6h", "quarterly", "yearly on 1 april", "last working day of the month". Otherwise null.
 */
export function parseRecurrence(text: string): Recurrence | null {
  const raw = plainWhen(text).trim();
  if (!raw || /^(on demand|manual|manually|event|webhook|none|never)$/.test(raw)) return null;
  const phrase = parseWhen(raw);
  let hour = 9;
  let minute = 0;
  if (phrase && phrase.hour !== null) {
    hour = clockHour(phrase, 0, false);
    minute = phrase.minute ?? 0;
  } else if (/\b(subah|morning)\b/.test(raw)) hour = 8;
  else if (/\b(shaam|sham|evening)\b/.test(raw)) hour = 18;
  else if (/\b(raat|night)\b/.test(raw)) hour = 21;
  const at = { hour, minute };

  const each = EACH_COUNT.exec(raw);
  if (each) {
    const count = Number(each[1]);
    const unit = each[2]!;
    if (count < 1) return null;
    if (/^m/.test(unit))
      return { every: "interval", minutes: Math.min(count, 1440), hour: 0, minute: 0 };
    if (/^(?:h|g)/.test(unit) && !/^haf/.test(unit))
      return { every: "interval", minutes: Math.min(count * 60, 1440), hour: 0, minute: 0 };
    if (/^d/.test(unit)) return { every: "day", ...(count > 1 ? { step: count } : {}), ...at };
    return { every: "week", weekdays: [1], ...(count > 1 ? { step: count } : {}), ...at };
  }
  const monthly = /\b(?:monthly|(?:every|each|har|the|of)\s+(?:month|mah?ine?a?))\b/.test(raw);
  if (LAST_WORKING_DAY.test(raw) && (monthly || !/\b(?:every|each|har)\b/.test(raw)))
    return { every: "month", lastWorkingDay: true, ...at };
  if (/\b(?:quarterly|(?:every|each|har)\s+(?:quarter|timahi))\b/.test(raw))
    return LAST_DAY.test(raw)
      ? { every: "month", months: [2, 5, 8, 11], dayOfMonth: 31, ...at }
      : { every: "month", months: [0, 3, 6, 9], dayOfMonth: 1, ...at };
  if (/\b(?:yearly|annually|(?:every|each|har)\s+(?:year|saal))\b/.test(raw)) {
    const day = yearlyDay(raw);
    return day
      ? { every: "month", months: [day.month], dayOfMonth: day.dayOfMonth, ...at }
      : { every: "month", months: [0], dayOfMonth: 1, ...at };
  }
  if (LAST_DAY.test(raw) && monthly) return { every: "month", dayOfMonth: 31, ...at };

  if (/\b(hourly|every\s+hour|har\s+ghante)\b/.test(raw)) return { every: "hour", ...at };
  if (/\b(weekdays?|working days)\b/.test(raw) && !/\bweekday of\b/.test(raw)) {
    return { every: "week", weekdays: [1, 2, 3, 4, 5], ...at };
  }
  const named = [...raw.matchAll(new RegExp(`\\b(${WEEKDAY_WORDS})\\b`, "g"))]
    .map((m) => WEEKDAY_INDEX[m[1] ?? ""])
    .filter((n): n is number => n !== undefined);
  if (named.length && /\b(every|each|har|weekly|hafte)\b/.test(raw)) {
    return { every: "week", weekdays: [...new Set(named)].sort(), ...at };
  }
  if (/\b(monthly|every\s+month|each\s+month|har\s+mah?ine?a?|har\s+mahina)\b/.test(raw)) {
    const date =
      raw.match(/\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/) ??
      raw.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each|the)\s+month\b/) ??
      raw.match(/\b(\d{1,2})\s*tarikh\b/) ??
      raw.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/);
    const dayOfMonth = LAST_DAY.test(raw) ? 31 : Math.min(31, Math.max(1, Number(date?.[1] ?? 1)));
    return { every: "month", dayOfMonth, ...at };
  }
  if (/\b(weekly|every\s+week|har\s+hafta|har\s+hafte)\b/.test(raw)) {
    return { every: "week", weekdays: [1], ...at };
  }
  if (
    /\b(daily|every\s*day|everyday|har\s+roz|har\s+din|roz|rozana|nightly)\b|\b(?:every|each|har)\s+(?:morning|evening|night|afternoon|subah|shaam|sham|raat|dopahar)\b/.test(
      raw,
    )
  ) {
    return { every: "day", ...at };
  }
  return null;
}

const DAY_WORDS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_WORDS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const nth = (day: number): string =>
  `${day}${day % 100 >= 11 && day % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th")}`;

/** One rule as the plain English text every schedule field reads back to the same rule ("every monday 08:00"). */
export function scheduleTextOf(rule: Recurrence): string {
  const clock = `${String(rule.hour).padStart(2, "0")}:${String(rule.minute).padStart(2, "0")}`;
  const step = rule.step ?? 1;
  if (rule.every === "interval") return `every ${rule.minutes ?? 60} minutes`;
  if (rule.every === "hour") return "every 60 minutes";
  if (rule.every === "day") return step > 1 ? `every ${step} days ${clock}` : `daily ${clock}`;
  if (rule.every === "week") {
    if (step > 1) return `every ${step} weeks ${clock}`;
    const days = rule.weekdays ?? [1];
    return days.join() === "1,2,3,4,5"
      ? `weekdays ${clock}`
      : `every ${days.map((day) => DAY_WORDS[day]).join(" and ")} ${clock}`;
  }
  if (rule.months?.length === 1)
    return `yearly on ${rule.dayOfMonth ?? 1} ${MONTH_WORDS[rule.months[0]!]} ${clock}`;
  if (rule.months?.length)
    return `quarterly${rule.dayOfMonth === 31 ? " on the last day" : ""} ${clock}`;
  if (rule.lastWorkingDay) return `last working day of the month ${clock}`;
  if (rule.dayOfMonth === 31) return `last day of the month ${clock}`;
  return `monthly on the ${nth(rule.dayOfMonth ?? 1)} ${clock}`;
}

function matchesDay(rule: Recurrence, day: Date): boolean {
  // Counted from a fixed Monday, so every second day or week stays the same after a restart.
  const step = rule.step ?? 1;
  const count = Math.round(
    (Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) - Date.UTC(2024, 0, 1)) / DAY_MS,
  );
  if (rule.every === "day") return count % step === 0;
  if (rule.every === "week")
    return (rule.weekdays ?? [1]).includes(day.getDay()) && Math.floor(count / 7) % step === 0;
  if (rule.every === "month") {
    if (rule.months && !rule.months.includes(day.getMonth())) return false;
    if (rule.lastWorkingDay) {
      const end = new Date(day.getFullYear(), day.getMonth() + 1, 0);
      while (end.getDay() === 0 || end.getDay() === 6) end.setDate(end.getDate() - 1);
      return day.getDate() === end.getDate();
    }
    // The 31st is the last day of a shorter month.
    const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
    return day.getDate() === Math.min(rule.dayOfMonth ?? 1, last);
  }
  return true;
}

/** The moment of an interval rule at or before `at`, counted from that day's midnight. */
function intervalAt(rule: Recurrence, at: number): number {
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  const step = Math.max(1, rule.minutes ?? 60) * 60_000;
  return start.getTime() + Math.floor((at - start.getTime()) / step) * step;
}

/** The latest scheduled moment at or before `now`, looking back at most 400 days; null when none. */
export function lastOccurrence(rule: Recurrence, now: number): number | null {
  if (rule.every === "interval") return intervalAt(rule, now);
  if (rule.every === "hour") {
    const d = new Date(now);
    d.setMinutes(rule.minute, 0, 0);
    return d.getTime() > now ? d.getTime() - HOUR_MS : d.getTime();
  }
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  for (let back = 0; back < 400; back += 1) {
    const d = new Date(day.getTime());
    d.setDate(d.getDate() - back);
    if (!matchesDay(rule, d)) continue;
    d.setHours(rule.hour, rule.minute, 0, 0);
    if (d.getTime() <= now) return d.getTime();
  }
  return null;
}

/** The first scheduled moment after `after`, looking ahead at most 400 days; null when none. */
export function nextOccurrence(rule: Recurrence, after: number): number | null {
  if (rule.every === "interval") {
    const next = intervalAt(rule, after) + Math.max(1, rule.minutes ?? 60) * 60_000;
    const midnight = new Date(after);
    midnight.setHours(24, 0, 0, 0);
    return Math.min(next, midnight.getTime());
  }
  if (rule.every === "hour") {
    const d = new Date(after);
    d.setMinutes(rule.minute, 0, 0);
    return d.getTime() <= after ? d.getTime() + HOUR_MS : d.getTime();
  }
  const day = new Date(after);
  day.setHours(0, 0, 0, 0);
  for (let ahead = 0; ahead < 400; ahead += 1) {
    const d = new Date(day.getTime());
    d.setDate(d.getDate() + ahead);
    if (!matchesDay(rule, d)) continue;
    d.setHours(rule.hour, rule.minute, 0, 0);
    if (d.getTime() > after) return d.getTime();
  }
  return null;
}

function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j] ?? 0;
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row[j] = Math.min(current + 1, (row[j - 1] ?? 0) + 1, prev + cost);
      prev = current;
    }
  }
  return row[right.length] ?? left.length;
}

export function phoneticHit(heard: string, names: readonly string[]): string | null {
  const left = heard.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (left.length < 3) return null;
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const name of names) {
    const right = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (!right) continue;
    if (left === right || left.includes(right) || right.includes(left)) return name;
    const distance = editDistance(left, right);
    const limit = Math.max(1, Math.floor(Math.max(left.length, right.length) * 0.34));
    if (distance <= limit && distance < bestDistance) {
      bestDistance = distance;
      best = name;
    }
  }
  return best;
}

export function rememberCorrection(heard: string, fixed: string): void {
  learnCorrection(heard, fixed);
}

export function applyCorrection(heard: string): string {
  return applyCorrections(heard);
}

export function resetSpeechCorrections(): void {
  resetCorrections();
}

export function biasPrompt(names: readonly string[]): string {
  const line = biasLine(names, "");
  return line.replace(/^\s+/, "");
}
