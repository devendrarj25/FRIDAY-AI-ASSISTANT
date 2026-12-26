// FRIDAY · skill: study-tools
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// Spaced repetition, grade conversion, exam plan and pomodoro. Planning and arithmetic for students.
// It holds 4 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** Numbers and units said in Hindi or Hinglish, in the words the tools below read. */
const units = (text) =>
  text
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/(\d)\s*(?:लाख)/g, "$1 lakh")
    .replace(/(\d)\s*(?:करोड़|करोड़)/g, "$1 crore")
    .replace(/(\d)\s*(?:हज़ार|हज़ार|हजार|hazaa?r|hajaa?r)(?![a-z])/gi, "$1 thousand")
    .replace(/(\d)\s*(?:प्रतिशत|फ़ीसदी|फीसदी|pratishat|feesadi)/gi, "$1%")
    .replace(/(\d)\s*(?:सालों|साल|वर्षों|वर्ष|saal|varsh)(?![a-z])/gi, "$1 years")
    .replace(/(\d)\s*(?:महीनों|महीने|महीना|माह|mahine|mahina|maheene)(?![a-z])/gi, "$1 months")
    .replace(/(\d)\s*(?:दिनों|दिन|din)(?![a-z])/gi, "$1 days")
    .replace(/(\d)\s*(?:घंटे|घंटा|ghante|ghanta)(?![a-z])/gi, "$1 hours")
    .replace(/(\d)\s*(?:मिनट|minat)(?![a-z])/gi, "$1 minutes")
    .replace(/(\d)\s*(?:किलोमीटर|किमी)/g, "$1 km")
    .replace(/(\d)\s*(?:किलोग्राम|किलो|kilo)(?![a-z])/gi, "$1 kg")
    .replace(/(\d)\s*(?:सेंटीमीटर|सेमी)/g, "$1 cm");
const heard = units;

const PARTS = [
  {
    id: "spaced-repetition",
    gate: /spaced|sm-?2|flashcard|review schedule|anki|revision schedule|leitner/,
    run: (() => {
      // Spaced repetition (SM-2): when to review a flashcard or topic next, from how well you remembered it.
      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "").toLowerCase();
        const num = (key, re, fallback) =>
          input[key] != null ? Number(input[key]) : re.exec(t) ? Number(re.exec(t)[1]) : fallback;
        const quality = num(
          "quality",
          /(?:quality|grade|rating|score)\s*(?:of|is|=|:)?\s*([0-5])\b/,
          NaN,
        );
        const reps = num(
          "repetitions",
          /(?:reps?|repetitions?|streak)\s*(?:of|is|=|:)?\s*(\d+)/,
          0,
        );
        let ease = num("easeFactor", /ease(?:\s*factor)?\s*(?:of|is|=|:)?\s*(\d(?:\.\d+)?)/, 2.5);
        const interval = num("interval", /interval\s*(?:of|is|=|:)?\s*(\d+)/, 0);
        if (!Number.isFinite(quality)) {
          const plan = [];
          let i = 0;
          let e = 2.5;
          for (let n = 0; n < 7; n++) {
            i = n === 0 ? 1 : n === 1 ? 6 : Math.round(i * e);
            plan.push(i);
          }
          const days = [];
          let total = 0;
          for (const d of plan) {
            total += d;
            days.push(total);
          }
          return {
            ok: true,
            scheduleIfAlwaysRecalled: days,
            answer: `Review on day ${days.join(", ")} after first learning (if you recall each time with quality 4). Give a quality 0-5 for one card to get its next date.`,
          };
        }
        if (quality < 0 || quality > 5)
          return { ok: false, error: "Quality is 0 (blackout) to 5 (perfect)." };
        ease = Math.max(1.3, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
        let nextReps;
        let next;
        if (quality < 3) {
          nextReps = 0;
          next = 1;
        } else {
          nextReps = reps + 1;
          next = reps === 0 ? 1 : reps === 1 ? 6 : Math.round(Math.max(1, interval) * ease);
        }
        return {
          ok: true,
          nextIntervalDays: next,
          repetitions: nextReps,
          easeFactor: Math.round(ease * 100) / 100,
          answer:
            quality < 3
              ? "Forgotten: start over, review again tomorrow."
              : `Review again in ${next} day(s); ease ${Math.round(ease * 100) / 100}, repetition ${nextReps}.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "grade-convert",
    lead: /cgpa|sgpa|\bgpa\b/,
    gate: /cgpa|gpa|sgpa|marks|\d\s*out of\s*\d|percentage of|to percentage|to cgpa|division/,
    run: (() => {
      // Marks and grades: marks to percentage, CGPA to percentage (x9.5, CBSE rule) and back, division by percentage.
      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "").toLowerCase();
        let m;
        const r2 = (n) => Math.round(n * 100) / 100;
        const div = (p) =>
          p >= 75
            ? "distinction"
            : p >= 60
              ? "first division"
              : p >= 50
                ? "second division"
                : p >= 40
                  ? "third division / pass"
                  : "below pass marks";
        if (
          (m = /(\d+(?:\.\d+)?)\s*(?:\/|out of)\s*(\d+(?:\.\d+)?)/.exec(t)) &&
          !/cgpa|gpa/.test(t)
        ) {
          const p = (Number(m[1]) / Number(m[2])) * 100;
          if (!(Number(m[2]) > 0)) return { ok: false, error: "Total marks must be above 0." };
          return {
            ok: true,
            percentage: r2(p),
            cgpaEquivalent: r2(p / 9.5),
            answer: `${m[1]} out of ${m[2]} = ${r2(p)}% (${div(p)}); about ${r2(p / 9.5)} CGPA on the CBSE 10-point scale.`,
          };
        }
        // "85% in 10 gpa": a percentage is given and the grade is asked for.
        if (
          (m = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(t)) &&
          !/(?:to|in|into|=)\s*(?:%|percent)/.test(t)
        ) {
          const p = Number(m[1]);
          if (p > 100) return { ok: false, error: "A percentage of marks is at most 100." };
          return {
            ok: true,
            cgpa: r2(Math.min(10, p / 9.5)),
            division: div(p),
            answer: `${p}% = ${r2(Math.min(10, p / 9.5))} CGPA on the 10-point scale (CBSE 9.5 rule; many universities publish their own), ${div(p)}.`,
          };
        }
        if (
          (m = /(\d+(?:\.\d+)?)\s*(?:cgpa|gpa|sgpa)/.exec(t)) ||
          (m = /(?:cgpa|gpa|sgpa)\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)/.exec(t))
        ) {
          const g = Number(m[1]);
          if (g > 10)
            return { ok: false, error: "CGPA is on a 10-point scale (or 4-point for GPA)." };
          if (g <= 4 && /\bgpa\b/.test(t) && !/cgpa|sgpa/.test(t))
            return {
              ok: true,
              percentage: r2((g / 4) * 100),
              answer: `GPA ${g} on a 4.0 scale is roughly ${r2((g / 4) * 100)}% (universities differ; ask yours for the official rule).`,
            };
          return {
            ok: true,
            percentage: r2(g * 9.5),
            answer: `CGPA ${g} x 9.5 = ${r2(g * 9.5)}% (CBSE formula; many universities publish their own).`,
          };
        }
        return {
          ok: false,
          error: "Say it like 432 out of 500, CGPA 8.2 to percentage, or 78% to CGPA.",
        };
      }

      return run;
    })(),
  },
  {
    id: "exam-plan",
    gate: /exam|study plan|revision plan|days left|timetable/,
    run: (() => {
      // Exam plan: splits the days left into learning, revision and mock-test days for a number of subjects or topics.
      const parseDate = (s) => {
        let m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
        if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
        m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(s);
        if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
        return NaN;
      };

      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "").toLowerCase();
        const now = new Date();
        const today = input.today
          ? parseDate(String(input.today))
          : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        let days = input.days != null ? Number(input.days) : NaN;
        const MONTHS = [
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
        const named =
          /(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:[ ,]+(\d{4}))?/.exec(
            t,
          );
        const onDay = (year) => Date.UTC(year, MONTHS.indexOf(named[2]), Number(named[1]));
        const thisYear = new Date(today).getUTCFullYear();
        const worded = !named
          ? NaN
          : named[3]
            ? onDay(Number(named[3]))
            : onDay(thisYear) >= today
              ? onDay(thisYear)
              : onDay(thisYear + 1);
        const typed = parseDate(t.replace(/today\s*[:=]\s*\S+/, ""));
        const exam = Number.isFinite(typed) ? typed : worded;
        if (Number.isFinite(exam) && exam <= today)
          return { ok: false, error: "That exam day is not ahead any more. Give the coming date." };
        if (!(days > 0) && Number.isFinite(exam)) days = Math.round((exam - today) / 86400000);
        const dm = /(\d+)\s*days?\b(?!\s*(?:a|per) week)/.exec(t);
        if (!(days > 0) && dm) days = Number(dm[1]);
        const subjects =
          input.subjects != null
            ? Number(input.subjects)
            : Number((/(\d+)\s*(?:subjects?|papers?|chapters?|topics?|units?)/.exec(t) ?? [])[1]) ||
              // "exam plan maths, physics and chemistry": the subjects are named.
              new Set(
                t.match(
                  /\b(?:maths?|physics|chemistry|biology|history|geography|economics|english|hindi|sanskrit|science|civics|polity|accounts?|reasoning|computer|statistics|social science|gk|current affairs|aptitude)\b/g,
                ) ?? [],
              ).size;
        const hours =
          input.hours != null
            ? Number(input.hours)
            : Number(
                (/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(?:a|per|each|\/)?\s*day/.exec(t) ?? [])[1],
              ) || 4;
        if (!(days > 0) || !(subjects > 0)) {
          return {
            ok: false,
            error:
              "Give the exam date (or days left) and the number of subjects or topics, e.g. exam on 2026-12-15, 6 subjects, 4 hours a day.",
          };
        }
        const revision = Math.max(1, Math.round(days * 0.25));
        const mocks = Math.max(
          0,
          Math.min(Math.floor(days / 7), Math.round(days * 0.1) || (days > 14 ? 1 : 0)),
        );
        const learning = Math.max(1, days - revision);
        const perDay = Math.round((subjects / learning) * 100) / 100;
        const daysPerSubject = Math.round((learning / subjects) * 10) / 10;
        return {
          ok: true,
          daysLeft: days,
          learningDays: learning,
          revisionDays: revision,
          mockTests: mocks,
          daysPerSubject,
          topicsPerDay: perDay,
          hoursPerDay: hours,
          totalStudyHours: Math.round(days * hours),
          answer: `${days} day(s) left, ${subjects} subject(s) at ${hours} h a day: about ${daysPerSubject} day(s) per subject for ${learning} learning days, then ${revision} revision days${mocks ? ` with ${mocks} full mock test(s)` : ""}. ${Math.round(days * hours)} study hours in total. Keep one rest day a week.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "pomodoro-plan",
    lead: /pomodoro|पोमोडोरो/,
    gate: /pomodoro|focus (?:sessions|blocks)|study blocks/,
    run: (() => {
      // Pomodoro: breaks a study or work stretch into focus blocks with short and long breaks.
      async function run(input = {}) {
        const t = String(input?.prompt ?? input?.text ?? "").toLowerCase();
        const h = Number((/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(t) ?? [])[1]);
        const mm = Number((/(\d+)\s*(?:minutes?|mins?|m)\b/.exec(t) ?? [])[1]);
        const total =
          input.minutes != null
            ? Number(input.minutes)
            : (Number.isFinite(h) ? h * 60 : 0) + (Number.isFinite(mm) ? mm : 0);
        if (!(total >= 25))
          return { ok: false, error: "Give the time you have, e.g. pomodoro plan for 3 hours." };
        const focus =
          Number(input.focus) ||
          Number((/(\d+)\s*(?:min|minute)s?\s*(?:focus|work|blocks?)/.exec(t) ?? [])[1]) ||
          25;
        const short = 5;
        const long = 20;
        const blocks = [];
        let used = 0;
        let n = 0;
        let clock = 0;
        const hhmm = (x) => `${Math.floor(x / 60)}:${String(x % 60).padStart(2, "0")}`;
        while (used + focus <= total) {
          n++;
          blocks.push({ block: n, focusFrom: hhmm(clock), focusTo: hhmm(clock + focus) });
          used += focus;
          clock += focus;
          const gap = n % 4 === 0 ? long : short;
          if (used + gap + focus > total) break;
          used += gap;
          clock += gap;
        }
        return {
          ok: true,
          focusBlocks: n,
          focusMinutes: n * focus,
          blocks,
          answer: `${n} focus block(s) of ${focus} min with a ${short} min break after each and ${long} min after every fourth (offsets from the start: ${blocks.map((b) => `${b.focusFrom}-${b.focusTo}`).join(", ")}). Total focused time ${n * focus} min.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "std-spaced-rep",
    only: true,
    lead: /(?:review|revision|revise) dates|spaced[- ]repeat dates|kab kab (?:revise|dohra)/,
    async run(input) {
      const said = String(input.prompt ?? "");
      const day = /(\d{4}-\d{2}-\d{2})/.exec(String(input.start ?? said))?.[1];
      const base = day ? Date.parse(`${day}T00:00:00Z`) : NaN;
      const now = new Date();
      const start = Number.isFinite(base)
        ? base
        : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
      const items = String(input.text ?? /^[^\n]*?[:\n]\s*([\s\S]+)$/.exec(said)?.[1] ?? "")
        .split(/\r?\n|,|;/)
        .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
        .filter((line) => line && line !== day);
      if (!items.length)
        return {
          ok: false,
          needsInput: ["text"],
          error: "What do you want to review? One topic a line.",
        };
      const dates = [1, 3, 7, 21].map((days) =>
        new Date(start + days * 86400000).toISOString().slice(0, 10),
      );
      return {
        ok: true,
        answer: `Review ${items.join(", ")} on ${dates.join(", ")} (1, 3, 7 and 21 days after ${new Date(start).toISOString().slice(0, 10)}).`,
        schedule: items.map((item) => ({ item, reviews: dates })),
      };
    },
  },
  {
    id: "std-pomodoro",
    only: true,
    run: (input) => partOf("pomodoro-plan").run(input),
  },
];

const partOf = (id) => PARTS.find((part) => part.id === id);

/** How the same things are said in Hindi and Hinglish, in the words the tools below read. */
const SPOKEN = [
  [/सीजीपीए/gi, "cgpa"],
  [/(\d+(?:\.\d+)?)\s+cgpa/gi, "cgpa $1"],
  [
    /^([\s\S]+?)\s+(?:की|का|ki|ka)\s+(?:रिवीज़न|रिवीजन|revision)\s+(?:तारीखें|तारीख|dates?).*$/gi,
    "revision dates for $1",
  ],
];
/** Only the request itself: nothing that is pasted under it or behind a colon is changed. */
function inOneTongue(text) {
  const at = text.search(/\n|：|(?<!https?|\b[a-z]):(?!\d\d(?!\d))/i);
  const ask = (at < 0 ? text : text.slice(0, at)).normalize("NFC");
  const known = SPOKEN.reduce((line, [from, to]) => line.replace(from, to), ask);
  return at < 0 ? known : known + text.slice(at);
}

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "grade-convert": ["cgpa"],
  "std-spaced-rep": ["text"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "Spaced repetition, grade conversion, exam plan and pomodoro: that is what this skill does. Say it like: CGPA 8.2 to percentage.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(inOneTongue(said)) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    let r;
    try {
      r = await p.run(input);
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;
