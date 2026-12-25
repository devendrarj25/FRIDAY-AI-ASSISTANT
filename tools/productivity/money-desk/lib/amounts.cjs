// FRIDAY · tools/productivity/money-desk · lib/amounts
//
// Money as whole paise, dates that have already happened, and what a short line such as "250 chai nashta" says. Pure
// functions: the clock comes in. A line with two possible amounts is asked about, never guessed.
const two = (n) => String(n).padStart(2, "0");
const isoOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const latinDigits = (text) =>
  String(text)
    .normalize("NFC")
    .replace(/[\u0966-\u096f]/g, (d) => String(d.charCodeAt(0) - 0x966));

const WORTH = {
  k: 1000,
  hazar: 1000,
  hazaar: 1000,
  thousand: 1000,
  हज़ार: 1000,
  हजार: 1000,
  lakh: 100000,
  lac: 100000,
  लाख: 100000,
  crore: 10000000,
  cr: 10000000,
  करोड़: 10000000,
};
const TIMES = Object.fromEntries(
  Object.entries(WORTH).map(([word, by]) => [word.normalize("NFC"), by]),
);
const UNIT = Object.keys(TIMES).join("|");
const NUMBER = "\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?";
const RUPEES = "rs\\.?|rupees?|rupaye|rupaiye|rupay|inr|रुपये|रुपए|रु\\.?";
const AMOUNT = new RegExp(
  `^\\s*(?:₹|${RUPEES})?\\s*(${NUMBER}|\\.\\d+)\\s*(?:(${UNIT})(?![\\p{L}\\p{M}]))?` +
    `\\s*(?:(?:${RUPEES})(?![\\p{L}\\p{M}]))?\\s*(?:₹|\\/-)?\\s*(?:only|matra|मात्र)?\\s*$`,
  "iu",
);
/** Rupees (a number, or text such as "1,250.50", "₹2.5 lakh") as whole paise, or null. Never negative or zero. */
function toPaise(value) {
  if (typeof value === "number")
    return Number.isFinite(value) && value > 0 && value <= 1e11
      ? Math.round(value * 100) || null
      : null;
  const m = AMOUNT.exec(latinDigits(value ?? ""));
  if (!m) return null;
  return toPaise(Number(m[1].replace(/,/g, "")) * (m[2] ? TIMES[m[2].toLowerCase()] : 1));
}
const rupees = (paise) => paise / 100;
/** ₹1,25,000.50, with the paise only when there are any. */
function show(paise) {
  const abs = Math.abs(Math.round(paise));
  const whole = String(Math.floor(abs / 100));
  const head = whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ",")},` : "";
  const cents = abs % 100;
  return `${paise < 0 ? "-" : ""}₹${head}${whole.slice(-3)}${cents ? `.${two(cents)}` : ""}`;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** A real calendar day as ISO text, or null (31 Feb is none). */
function dayIso(y, m, d) {
  const at = new Date(y, m - 1, d);
  return y >= 1900 && y <= 2200 && at.getMonth() === m - 1 && at.getDate() === d ? isoOf(at) : null;
}

const PAST = [
  [/^(?:aaj|today|आज)$/iu, 0],
  // In a book of what was spent, "kal" is yesterday.
  [/^(?:kal|yesterday|beeta kal|कल)$/iu, 1],
  [/^(?:parso|parson|day before yesterday|परसों)$/iu, 2],
];
/** A day that has been: "kal", "2 din pehle", "5 Dec", 5/12/2026, 2026-12-05. `{ iso }` or `{ error }`. */
function pastDay(words, now) {
  const text = latinDigits(words ?? "").trim();
  const today = new Date(now);
  const back = (n) => isoOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
  if (!text) return { iso: back(0) };
  for (const [re, n] of PAST) if (re.test(text)) return { iso: back(n) };
  let m = /^(\d{1,3})\s*(?:din pehle|days? ago|दिन पहले)$/iu.exec(text);
  if (m) return { iso: back(Number(m[1])) };
  let iso = null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text))) iso = dayIso(+m[1], +m[2], +m[3]);
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(text)))
    iso = recent(m[3], +m[2], +m[1], today);
  else if (
    (m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?(?:\s+(\d{4}|\d{2}))?$/i.exec(text))
  )
    iso = recent(m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1], today);
  if (!iso)
    return { error: `“${words}” is not a day I can read. Give it like 5 Dec, kal or 2026-12-05.` };
  if (iso > back(0)) return { error: `${iso} has not come yet, so nothing was spent on it.` };
  return { iso };
}
/** Without a year, the last time that day was. */
function recent(year, month, day, today) {
  if (year) return dayIso(year.length === 2 ? 2000 + Number(year) : Number(year), month, day);
  const iso = dayIso(today.getFullYear(), month, day);
  return iso && iso > isoOf(today) ? dayIso(today.getFullYear() - 1, month, day) : iso;
}

/** The everyday categories, first match wins. The names are the ones the books already use. */
const CATEGORIES = [
  ["payroll", /\b(salary|stipend|wages|payroll|tankhwah|tankha)\b|वेतन|तनख्वाह/iu],
  ["rent", /\b(rent|kiraya|landlord|lease)\b|किराया/iu],
  [
    "groceries",
    /\b(kirana|ration|sabzi|sabji|doodh|milk|grocer\w*|vegetables?|fruits?|phal|atta|chawal|dal|blinkit|zepto|instamart|bigbasket|dmart)\b|किराना|राशन|सब्ज़ी|सब्जी|दूध/iu,
  ],
  [
    "food",
    /\b(chai|tea|coffee|nashta|breakfast|lunch|dinner|khana|snacks?|swiggy|zomato|restaurant|cafe|dhaba|biryani|pizza|burger|samosa|mithai|juice|hotel khana)\b|चाय|नाश्ता|खाना|मिठाई/iu,
  ],
  [
    "travel",
    /\b(petrol|diesel|fuel|cng|auto|rickshaw|uber|ola|rapido|taxi|cab|metro|bus|train|irctc|flight|toll|fastag|parking|hotel|travel|yatra)\b|पेट्रोल|ऑटो|बस|ट्रेन|यात्रा/iu,
  ],
  [
    "utilities",
    /\b(bijli|electric\w*|pani ka bill|water bill|gas cylinder|cylinder|lpg|recharge|mobile bill|phone bill|wifi|broadband|internet|airtel|jio|vodafone|dth)\b|बिजली|रिचार्ज|सिलेंडर/iu,
  ],
  [
    "health",
    /\b(dawai|dawa|medicines?|medical|doctor|hospital|clinic|pharmacy|chemist|apollo|1mg|pharmeasy|lab test)\b|दवाई|दवा|डॉक्टर|अस्पताल/iu,
  ],
  [
    "education",
    /\b(school|college|tuition|fees?|books?|kitab|course|coaching|exam)\b|स्कूल|फीस|किताब/iu,
  ],
  ["insurance", /\b(insurance|premium|lic|bima)\b|बीमा/iu],
  ["tax", /\b(gst|tds|income tax|tax|challan)\b/iu],
  ["loan", /\b(emi|loan|karz|credit card bill)\b|किस्त/iu],
  ["investment", /\b(sip|mutual fund|shares|fd|ppf|interest|dividend|zerodha|groww)\b/iu],
  [
    "entertainment",
    /\b(movie|film|netflix|prime video|hotstar|spotify|bookmyshow|game|picnic)\b|फिल्म/iu,
  ],
  [
    "shopping",
    /\b(amazon|flipkart|myntra|meesho|ajio|kapde|clothes|shoes|joote|shopping|shirt|mobile phone)\b|कपड़े|जूते/iu,
  ],
  ["home", /\b(plumber|electrician|maid|bai|repair|furniture|safai|cook)\b|मरम्मत/iu],
  ["gifts", /\b(gift|shagun|donation|daan|mandir)\b|दान|उपहार/iu],
];
function categoryOf(text) {
  for (const [name, re] of CATEGORIES) if (re.test(String(text || ""))) return name;
  return null;
}
const slug = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
/** The name the books use for a category the owner said ("petrol" and "यात्रा" are travel), or undefined. */
function categoryNamed(value) {
  const name = slug(value);
  if (!name) return undefined;
  return CATEGORIES.some(([known]) => known === name) ? name : categoryOf(value) || name;
}

// "1/2 kg" is a weight: a day and month without a year count only as "on 15/12" or "15/12 ko".
const DAY_WORDS = new RegExp(
  "(?<![\\p{L}\\p{M}\\p{N}/.-])(aaj|today|yesterday|kal|parso|day before yesterday|\\d{1,3} (?:din pehle|days? ago|दिन पहले)|आज|कल|परसों" +
    "|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-](?:\\d{4}|\\d{2})|(?<=\\bon )\\d{1,2}/\\d{1,2}|\\d{1,2}/\\d{1,2}(?= (?:ko|को))" +
    "|\\d{1,2}(?:st|nd|rd|th)? (?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?))" +
    "(?![\\p{L}\\p{M}\\p{N}/])",
  "iu",
);
const FILLER =
  /(?<![\p{L}\p{M}\p{N}])(?:i|maine|mene|spent|spend|paid|pay|kharcha|kharch|kharche|expense|hua|hue|hui|kiya|kiye|kar diya|diya|diye|likho|likh do|add|note|on|for|to|the|ka|ki|ke|ko|me|mein|par|pe|liye|rs|inr|rupees?|rupaye|rupaiye|rupay|received|mila|mili|mile|aaya|aayi|aaye|मैंने|खर्च|खर्चा|हुआ|किया|दिया|दिए|का|की|के|को|में|पर|रुपये|रुपए|लिखो|मिला|मिली|आया|आई)(?![\p{L}\p{M}\p{N}])/giu;
const INCOME =
  /(?<![\p{L}\p{M}])(?:received|income|credited|earned|mila|mili|mile|aaya|aayi|aaye|kamaya|मिला|मिली|आया|आई|कमाया)(?![\p{L}\p{M}])/iu;
const MONEY = new RegExp(
  `(?:(₹|(?<![\\p{L}\\p{M}])(?:${RUPEES}))\\s*|(?<![\\p{L}\\p{M}\\d.,]))(${NUMBER})(?![\\d]|[.,]\\d)` +
    `(?:\\s*(${UNIT})(?![\\p{L}\\p{M}]))?(?:\\s*(₹|\\/-|(?:${RUPEES})(?![\\p{L}\\p{M}\\d])))?(?![\\p{L}\\p{M}\\d])`,
  "giu",
);

/** `{ paise, day, side, what }` of a line, or `{ error }`. Fields already given win over the line. */
function readLine(text, given = {}) {
  let rest = latinDigits(text).replace(/\s+/g, " ").trim();
  const dayHit = DAY_WORDS.exec(rest);
  const day = given.day || (dayHit ? dayHit[1] : "");
  if (dayHit) rest = rest.replace(DAY_WORDS, " ");
  const side = given.side || (INCOME.test(rest) ? "income" : "expense");
  const found = [...rest.matchAll(MONEY)].map((m) => ({
    at: m.index,
    text: m[0],
    marked: Boolean(m[1] || m[4] || m[3]),
    paise: toPaise(`${m[2]}${m[3] ? ` ${m[3]}` : ""}`),
  }));
  const all = found.filter((f) => f.paise);
  const marked = all.filter((f) => f.marked);
  const used = marked.length === 1 ? marked[0] : all.length === 1 ? all[0] : null;
  if (!used)
    return {
      error: all.length
        ? "I see more than one number. Say the amount with Rs, for example “2 coffee Rs 120”."
        : "Say the amount too, for example “250 chai nashta”.",
    };
  rest = `${rest.slice(0, used.at)} ${rest.slice(used.at + used.text.length)}`;
  const what = rest
    .replace(FILLER, " ")
    .replace(/[₹]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "");
  return { paise: used.paise, day, side, what: what.slice(0, 120) };
}

/** The first and last day of a named period, and the one before it: `{ from, to, before:{from,to}, label }`. */
function periodOf(name, now) {
  const t = new Date(now);
  const at = (y, m, d) => new Date(y, m, d);
  const [y, m, d] = [t.getFullYear(), t.getMonth(), t.getDate()];
  const monday = d - ((t.getDay() + 6) % 7);
  const make = (label, a, b, c, e) => ({
    label,
    from: isoOf(a),
    to: isoOf(b),
    before: { from: isoOf(c), to: isoOf(e) },
  });
  switch (name) {
    case "today":
      return make("today", t, t, at(y, m, d - 1), at(y, m, d - 1));
    case "yesterday":
      return make("yesterday", at(y, m, d - 1), at(y, m, d - 1), at(y, m, d - 2), at(y, m, d - 2));
    case "week":
      return make("this week", at(y, m, monday), t, at(y, m, monday - 7), at(y, m, d - 7));
    case "last-week":
      return make(
        "last week",
        at(y, m, monday - 7),
        at(y, m, monday - 1),
        at(y, m, monday - 14),
        at(y, m, monday - 8),
      );
    case "last-month":
      return make("last month", at(y, m - 1, 1), at(y, m, 0), at(y, m - 2, 1), at(y, m - 1, 0));
    case "year":
      return make(
        "this year",
        at(y, 0, 1),
        t,
        at(y - 1, 0, 1),
        at(y - 1, m, Math.min(d, at(y - 1, m + 1, 0).getDate())),
      );
    default:
      // The same days of the month before, so a half month is not weighed against a whole one.
      return make(
        "this month",
        at(y, m, 1),
        t,
        at(y, m - 1, 1),
        at(y, m - 1, Math.min(d, at(y, m, 0).getDate())),
      );
  }
}

module.exports = {
  toPaise,
  rupees,
  show,
  pastDay,
  dayIso,
  isoOf,
  categoryOf,
  categoryNamed,
  readLine,
  periodOf,
  MONTHS,
};
