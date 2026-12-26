/**
 * FRIDAY · one sentence that becomes an automation
 *
 * "Every Monday 8 am open my Office setup", "jab Downloads me PDF aaye to Bill guard workflow chalao", "हर रोज़ रात 9 बजे
 * दवाई याद दिलाना": what starts it, and what is to be done. Times are read by speech-parse.ts, the one reader of every
 * schedule; this file adds the events a workflow can wait for. English, Hinglish and Hindi. Everything here is pure.
 */
import type { WorkflowTrigger } from "./brain/workflow-model";
import { parseRecurrence, type Recurrence } from "./speech-parse";
import { readTaskLine, withoutWhen } from "./task-words";
import { scheduleTextOf } from "./automations";

export type AutomationLine = {
  /** What starts it; null when the line names no time that repeats and no event. */
  trigger: WorkflowTrigger | null;
  /** One moment, for a line that happens once. */
  at: number | null;
  repeat: Recurrence | null;
  /** What to do, without the words that said when. */
  action: string;
  /** It asks to be told, not to have something done. */
  remind: boolean;
};

/* --------------------------------------------------------------- one script */

/** Hindi words of an event in Roman letters, so one set of rules reads all three ways of speaking. */
const SPELLED: [RegExp, string][] = (
  [
    ["जब\\s*भी|जब", "jab"],
    ["अगर", "agar"],
    ["तो|तब", "to"],
    ["हर\\s*बार", "har baar"],
    ["कोई", "koi"],
    ["नई|नयी|नया|नए", "naya"],
    ["में|मे", "me"],
    ["के\\s*बाद", "ke baad"],
    ["से\\s*पहले", "se pehle"],
    ["पर", "par"],
    ["से", "se"],
    ["आए|आये|आ\\s*जाए|आ\\s*जाये|आती\\s*है|आता\\s*है", "aaye"],
    ["फ़ाइल|फाइल|फ़ाइलें|फाइलें", "file"],
    ["फ़ोल्डर|फोल्डर", "folder"],
    ["फोटो|फ़ोटो", "photo"],
    ["पीडीएफ", "pdf"],
    ["डाउनलोड्स", "Downloads"],
    ["डाउनलोड", "download"],
    ["पूरा|पूरी", "poora"],
    ["खत्म|ख़त्म", "khatam"],
    ["हो\\s*जाए|हो\\s*जाये|हो|होने", "ho"],
    ["शुरू|शुरु", "shuru"],
    ["चालू", "chalu"],
    ["खुले|खुलने|खुलता\\s*है|खुलती\\s*है", "khule"],
    ["खोलूँ|खोलूं|खोलू", "kholu"],
    ["बैटरी", "battery"],
    ["प्रतिशत|फ़ीसदी|फीसदी", "percent"],
    ["कम|नीचे", "kam"],
    ["चार्जर", "charger"],
    ["लगाऊँ|लगाऊं|लगाऊ|लगे", "lage"],
    ["निकालूँ|निकालूं|निकाल|निकले", "nikle"],
    ["इंटरनेट|नेट|वाईफाई|वाई-फाई", "internet"],
    ["वापस", "wapas"],
    ["चला\\s*जाए|चला\\s*जाये|बंद", "band"],
    ["मैं", "main"],
    ["आऊँ|आऊं|आऊ", "aau"],
    ["कंप्यूटर|कम्प्यूटर|पीसी|लैपटॉप", "pc"],
    ["अनलॉक", "unlock"],
    ["करूँ|करूं|करू", "karu"],
    ["कॉपी", "copy"],
    ["लिंक", "link"],
    ["कुछ", "kuch"],
    ["मीटिंग", "meeting"],
    ["मिनट", "minute"],
    ["बोलूँ|बोलूं|बोलू|कहूँ|कहूं|कहू", "bolu"],
    ["वर्कफ़्लो|वर्कफ्लो", "workflow"],
    ["एजेंट", "agent"],
    ["सेटअप", "setup"],
    ["फेल|फ़ेल", "fail"],
    ["चलाओ|चलाना|चला\\s*दो|चला\\s*देना", "chalao"],
    ["खोलो|खोलना|खोल\\s*दो|खोल\\s*देना", "kholo"],
    ["बताओ|बताना|बता\\s*दो|बता\\s*देना", "batao"],
    ["फ्राइडे|फ़्राइडे", "friday"],
  ] as [string, string][]
).map(([source, form]) => [
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${source.normalize("NFC")})(?![\\p{L}\\p{M}])`, "giu"),
  form,
]);

const oneScript = (text: string): string => {
  let out = String(text ?? "")
    .normalize("NFC")
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  for (const [from, to] of SPELLED) out = out.replace(from, to);
  return out;
};

/* --------------------------------------------------------------- the events */

const WHEN =
  "(?:\\b(?:when(?:ever)?|if|once|as soon as|every time|each time|jab(?: bhi| kabhi)?|agar|har baar(?: jab)?)\\s+)";
const FILE_KINDS: readonly [RegExp, string][] = [
  [/^pdf/i, "*.pdf"],
  [/^(?:excel|xlsx?|sheet|spreadsheet)/i, "*.xlsx,*.xls,*.csv"],
  [/^csv/i, "*.csv"],
  [/^(?:word|docx?)/i, "*.docx,*.doc"],
  [/^(?:zip|archive)/i, "*.zip,*.rar,*.7z"],
  [/^(?:photo|picture|image|jpe?g|png|tasveer)/i, "*.jpg,*.jpeg,*.png,*.webp"],
  [/^video/i, "*.mp4,*.mkv,*.mov"],
  [/^(?:invoice|bill|receipt|statement)/i, ""],
];
const DOWNLOADS = /^(?:my |the )?downloads?$/i;

/** "pdf" as a pattern of a name; a word that is no type is looked for in the name ("invoice"). */
function patternOf(word: string | undefined): string {
  const said = String(word ?? "")
    .trim()
    .replace(/s$/i, "");
  if (!said || /^(?:file|document|something|anything|kuch|item)$/i.test(said)) return "";
  const known = FILE_KINDS.find(([test]) => test.test(said));
  return known ? known[1] || said.toLowerCase() : said.toLowerCase();
}

const fileTrigger = (folder: string, kind: string | undefined): WorkflowTrigger => {
  const pattern = patternOf(kind);
  const named = folder
    .replace(/^(?:the|my|mere|mera|apne)\s+/i, "")
    .replace(/\s+folder$/i, "")
    .trim();
  const extra = pattern ? { pattern } : {};
  return DOWNLOADS.test(named)
    ? { kind: "download", ...extra }
    : { kind: "file", folder: named, ...extra };
};

type EventRule = { find: RegExp; make: (hit: RegExpExecArray) => WorkflowTrigger | null };
const rule = (source: string, make: EventRule["make"]): EventRule => ({
  find: new RegExp(source, "iu"),
  make,
});
const NEW = "(?:(?:an?|any|the|koi|naya|nayi|naye|new|ek|some|i get|there is)\\s+)*";
const FOLDER =
  "((?:the |my |mere |apne )?(?:[\\p{L}\\p{N}_./\\\\:-]+(?: [\\p{L}\\p{N}_./\\\\-]+){0,3}? folder|[\\p{L}\\p{N}_./\\\\:-]+))";
const DONE =
  "(?:finish(?:es|ed)?|completes?|is (?:done|finished|complete)|(?:poora|pura|khatam|complete)(?: ho(?: jaye| jaaye)?)?|ho jaye|ho)";

/** The more exact shape first: "I open Excel" is a program, "FRIDAY opens" is a start. */
const EVENTS: readonly EventRule[] = [
  rule(
    `${WHEN}?(?:after\\s+)?(?:the |my |mera |mere )?([\\p{L}\\p{M}\\p{N}][\\p{L}\\p{M}\\p{N} '&._-]{1,60}?) workflow\\s+(fail(?:s|ed)?(?: ho(?: jaye)?)?|(?:poora |khatam |complete )?ho(?:ne)?(?: jaye)? ke baad|ke baad|${DONE})`,
    (hit) => ({
      kind: "workflow",
      ref: hit[1]!.replace(/^(?:after|when|jab|once)\s+/i, "").trim(),
      on: /^fail/i.test(hit[2]!) ? "failed" : "done",
    }),
  ),
  rule(`\\bafter (?:the |my )?([\\p{L}\\p{N}][\\p{L}\\p{N} '&._-]{1,60}?) workflow\\b`, (hit) => ({
    kind: "workflow",
    ref: hit[1]!.trim(),
    on: "done",
  })),
  rule(
    `(\\d{1,3}) ?min(?:ute)?s? (?:before|pehle)(?: (?:an?|any|my|every|each|the|har))* (?:meeting|event|call|appointment)s?(?: (?:with|named|called) ([\\p{L}\\p{N} ]{2,40}?)(?=,|$| then ))?`,
    (hit) => ({
      kind: "calendar",
      minutesBefore: Number(hit[1]),
      ...(hit[2] ? { matching: hit[2].trim() } : {}),
    }),
  ),
  rule(
    `(?:har |meri |my )?(?:meeting|event|call) (?:se|ke) (\\d{1,3}) ?min(?:ute)?s? (?:pehle|before)`,
    (hit) => ({ kind: "calendar", minutesBefore: Number(hit[1]) }),
  ),
  rule(
    `(?:before|se pehle)(?: (?:an?|any|my|every|each|the))* (?:meeting|event|call)s?|(?:har |meri )?meeting se pehle`,
    () => ({ kind: "calendar", minutesBefore: 10 }),
  ),
  rule(
    `${WHEN}?(?:the |my |meri )?battery (?:(?:is|goes|drops|gets|falls|level)\\s+)*(?:below|under|less than|lower than) (\\d{1,2}) ?(?:%|percent)?`,
    (hit) => ({ kind: "battery", below: Number(hit[1]) }),
  ),
  rule(
    `${WHEN}?(?:the |my |meri )?battery (\\d{1,2}) ?(?:%|percent)? se (?:kam|neeche|niche)(?: ho(?: jaye)?)?`,
    (hit) => ({ kind: "battery", below: Number(hit[1]) }),
  ),
  rule(
    `${WHEN}(?:the |my |meri )?battery (?:(?:is|gets|runs) low|kam ho(?: jaye)?|low ho(?: jaye)?)`,
    () => ({ kind: "battery", below: 20 }),
  ),
  rule(
    `${WHEN}(?:i (?:un ?plug|remove|disconnect)(?: the)? charger|(?:the )?charger is (?:un ?plugged|removed|disconnected)|(?:it|the pc|my pc|the laptop) (?:runs|is) on battery|charger (?:nikle|nikalu|hate|hatau)\\w*)`,
    () => ({ kind: "battery", on: "battery" }),
  ),
  rule(
    `${WHEN}(?:i (?:plug in|connect)(?: the)? charger|(?:the )?charger is (?:connected|plugged in)|charger (?:lage|lagau|lagaun|laga|connect)\\w*(?: ho)?)`,
    () => ({ kind: "battery", on: "charger" }),
  ),
  rule(
    `${WHEN}(?:the |my )?(?:internet|wi-?fi|net|connection) (?:(?:is|goes)\\s+)*(?:gone|down|off|away|lost|offline|drops|disconnects|band(?: ho(?: jaye)?)?|chala jaye|chali jaye)(?: for (\\d{1,3}) ?min(?:ute)?s?)?`,
    (hit) => ({
      kind: "network",
      on: "offline",
      ...(hit[1] ? { minutes: Number(hit[1]) } : {}),
    }),
  ),
  rule(
    `${WHEN}(?:the |my )?(?:internet|wi-?fi|net|connection) (?:(?:is|comes)\\s+)*(?:back|on|online|returns|connects|connected|wapas aaye|wapas|aaye|chalu ho(?: jaye)?)`,
    () => ({ kind: "network", on: "online" }),
  ),
  rule(
    `${WHEN}(?:i |main )?(?:unlock|log ?in(?: to)?)(?: (?:the|my|mera))?(?: (?:pc|computer|laptop|screen))?(?: (?:karu|ho|karun|karta hu|karta hoon))?|${WHEN}(?:main )?(?:pc|computer|laptop|screen) unlock (?:karu|karun|ho|karta \\w+)`,
    () => ({ kind: "unlock" }),
  ),
  rule(
    `${WHEN}(?:i (?:come back|return|am back|get back)(?: to (?:the |my )?(?:pc|computer|laptop|desk))?|(?:main )?wapas (?:aau|aaun|aata|aati|aao|aaye)(?: (?:hu|hoon))?)`,
    () => ({ kind: "return" }),
  ),
  rule(
    `${WHEN}(?:friday|you) (?:starts?|opens?|is (?:opened|started)|khule|shuru ho|chalu ho|start ho)(?: jaye)?|\\bfriday (?:start|khule|shuru|chalu)(?: hone)? par\\b`,
    () => ({ kind: "app-start" }),
  ),
  // Opening the PC itself is signing in, not a program in front.
  rule(
    `${WHEN}(?:main |mai )?(?:pc|computer|laptop) (?:kholu|kholun|khule|on karu|on karun|on ho|chalu karu|chalu karun|chalu ho|start karu|start karun)(?: jaye)?|${WHEN}(?:i )?(?:open|start|boot|turn on|switch on)(?: up)? (?:the |my )?(?:pc|computer|laptop)(?=\\s|,|$)`,
    () => ({ kind: "unlock" }),
  ),
  rule(`${WHEN}(?:a |any |the |my |koi )?downloads? ${DONE}`, () => ({ kind: "download" })),
  rule(
    `${WHEN}${NEW}([\\p{L}]+)?(?: files?| documents?)? (?:arrives?|comes?|lands?|shows? up|appears?|is (?:added|saved|put|copied|downloaded)|(?:is )?added|gets saved) (?:in|into|to|inside|on) ${FOLDER}`,
    (hit) => fileTrigger(hit[2]!, hit[1]),
  ),
  rule(`${WHEN}${NEW}([\\p{L}]+)?(?: files?)? (?:is |gets )?downloaded`, (hit) =>
    fileTrigger("downloads", hit[1]),
  ),
  // "Jab koi nayi PDF downloads me aaye": the kind of file stands before the folder.
  rule(
    `${WHEN}${NEW}([\\p{L}]+)?(?: files?)? ${FOLDER} (?:me|mein|main|par) (?:aaye|aaya|aayi|aa jaye|aa jaaye|aata hai|aati hai|aae|save ho|save hoye)(?: jaye)?`,
    (hit) => fileTrigger(hit[2]!, hit[1]),
  ),
  rule(
    `${WHEN}?${FOLDER} (?:me|mein|main|par) ${NEW}([\\p{L}]+)?(?: files?)? (?:aaye|aaye|aaya|aayi|aa jaye|aa jaaye|aata hai|aati hai|aaye|aae|save ho|save hoye)(?: jaye)?`,
    (hit) => fileTrigger(hit[1]!, hit[2]),
  ),
  rule(
    `${WHEN}(?:i )?copy(?: (?:an?|any|some|the))? (link|url|web address|email|e-mail|phone(?: number)?|number|text|something|anything)?`,
    (hit) => clipTrigger(hit[1]),
  ),
  rule(
    `${WHEN}(?:main )?(?:koi )?(link|url|email|phone(?: number)?|number|text|kuch)(?: bhi)? copy (?:karu|karun|ho|karta \\w+)`,
    (hit) => clipTrigger(hit[1]),
  ),
  rule(
    `${WHEN}(?:i )?say ["']([^"']{2,80})["']|${WHEN}(?:i )?say ([^,"']{2,60}?)(?=,| then |$)|${WHEN}(?:main )?["']([^"']{2,80})["'] (?:bolu|bolun|kahu|kahun|bolta \\w+)|${WHEN}main (?:bolu|bolun|kahu|kahun) ["']([^"']{2,80})["']`,
    (hit) => ({ kind: "phrase", say: [(hit[1] ?? hit[2] ?? hit[3] ?? hit[4])!.trim()] }),
  ),
  rule(
    `${WHEN}(?:i )?(?:open|start|launch) ([\\p{L}\\p{N}][\\p{L}\\p{N} .+-]{1,30}?)(?=,| then |$)`,
    (hit) => ({ kind: "app", matching: hit[1]!.trim() }),
  ),
  rule(
    `${WHEN}(?:main )?([\\p{L}\\p{N}][\\p{L}\\p{N} .+-]{1,30}?) (?:opens|is opened|comes? to the front|khule|kholu|kholun|open karu|open ho)(?: jaye)?`,
    (hit) => ({ kind: "app", matching: hit[1]!.trim() }),
  ),
];

function clipTrigger(word: string | undefined): WorkflowTrigger {
  const said = String(word ?? "").toLowerCase();
  const like = /link|url|web/.test(said)
    ? "link"
    : /mail/.test(said)
      ? "email"
      : /phone/.test(said)
        ? "phone"
        : /number/.test(said)
          ? "number"
          : "text";
  return { kind: "clipboard", like };
}

const LEAD =
  /^(?:[\s,;:.-]|(?:then|so|please|and|friday|to|toh|tab|aur|ki|kar)(?=[\s,])|(?:i want you to|can you|could you|you should|automatically|apne aap)(?=\s))+/iu;
const TAIL = /[\s,;:-]+$/u;
const tidy = (text: string): string =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEAD, "")
    .replace(TAIL, "")
    .replace(/[.!?।]+$/u, "")
    .trim();

/** "Make an automation that …": what is left is the automation itself. */
const ORDER =
  /^(?:(?:please|friday)[\s,]+)*(?:(?:create|make|add|set up|setup|build|new|schedule)\s+(?:me\s+)?(?:an?\s+|the\s+|new\s+)*automation\s*(?:that|to|which|for|:|,|-)?\s*|(?:ek|naya|nayi)?\s*(?:naya |nayi )?automation (?:banao|bana do|banana|chahiye|lagao|laga do)\s*(?:jo|ki|:|,|-)?\s*|(?:ek |naya |नया |एक )*(?:ऑटोमेशन|आटोमेशन) (?:बनाओ|बना दो|चाहिए|लगाओ)\s*(?:जो|कि|:|,|-)?\s*)/iu;
const ORDER_END =
  /[\s,]+(?:iska |iski |isko |iske liye )?(?:ek |naya )*(?:automation|ऑटोमेशन) (?:banao|bana do|banana|laga do|बनाओ|बना दो)[.!।\s]*$/iu;

const REMIND =
  /(?<![\p{L}\p{M}])(?:remind(?:er)?s?|yaad (?:dila\p{L}*|kara\p{L}*|rakh\p{L}*)|याद (?:दिला|करा|रख)[\p{L}\p{M}]*|\p{L}+n[ae] ko (?:bolo|bolna|kehna|kaho)|alert me|tell me|notify me|let me know|(?:mujhe )?(?:batao|bata dena|bata do|batana)|(?:मुझे )?(?:बताना|बता देना|बताओ))(?![\p{L}\p{M}])/iu;
/** "Remind me" alone asks for words of the owner's own; "tell me the weather" asks her to look something up. */
const REMIND_ONLY =
  /(?<![\p{L}\p{M}])(?:remind(?:er)?s?|yaad (?:dila\p{L}*|kara\p{L}*|rakh\p{L}*)|याद (?:दिला|करा|रख)[\p{L}\p{M}]*|\p{L}+n[ae] ko (?:bolo|bolna|kehna|kaho))(?![\p{L}\p{M}])/iu;

/** The words of a reminder without "remind me to". */
export function reminderText(text: string): string {
  return tidy(
    text
      .replace(
        /^(?:please\s+)?(?:remind me(?: to| about| that)?|set (?:a |an )?reminder(?: to| for| about)?|(?:tell|alert|notify) me(?: to| that| about)?|let me know(?: that)?|(?:mujhe )?yaad (?:dila\p{L}*|kara\p{L}*)(?: (?:dena|do))?(?: ki| ke)?|(?:mujhe )?(?:bata(?:o|na)?|bata (?:do|dena))(?= )(?: ki)?)\s*/iu,
        "",
      )
      .replace(
        /\s*(?:(?:ka|ki|ke|ke liye|का|की|के|के लिए)\s+)?(?:(?:mujhe|मुझे)\s+)?(?:yaad (?:dila\p{L}*|kara\p{L}*)(?: (?:dena|do))?|याद (?:दिला|करा)[\p{L}\p{M}]*(?: (?:देना|दो))?|reminder (?:laga|set|bana)\p{L}*(?: (?:do|dena|karo))?|ko (?:bolo|bolna|kehna|kaho)|bata (?:do|dena)|batao|batana)$/iu,
        "",
      ),
  );
}

/** Reads one sentence. An event wins over a time; a line with neither has no trigger. */
export function readAutomationLine(text: string, now: number): AutomationLine {
  const line = oneScript(text).replace(ORDER, "").replace(ORDER_END, "").trim();
  for (const { find, make } of EVENTS) {
    const hit = find.exec(line);
    if (!hit) continue;
    const trigger = make(hit);
    if (!trigger) continue;
    const rest = `${line.slice(0, hit.index)} ${line.slice(hit.index + hit[0].length)}`;
    const only = /\bonce a day\b|\bdin me ek baar\b/iu.exec(rest);
    const action = tidy(only ? rest.replace(only[0], " ") : rest);
    return {
      trigger: { ...trigger, ...(only ? { oncePerDay: true } : {}) },
      at: null,
      repeat: null,
      action,
      remind: REMIND.test(action) && !needsLook(action),
    };
  }
  const repeat = parseRecurrence(line);
  if (repeat) {
    const action = tidy(withoutWhen(line, now));
    return {
      trigger: { kind: "schedule", when: scheduleTextOf(repeat) },
      at: null,
      repeat,
      action,
      remind: REMIND_ONLY.test(action),
    };
  }
  const once = readTaskLine(line, now);
  return {
    trigger: null,
    at: once.dueAt,
    repeat: null,
    action: once.dueAt === null ? tidy(line) : tidy(withoutWhen(line, now)),
    remind: REMIND_ONLY.test(line),
  };
}

/** "Tell me the weather" has something to look up; "tell me" and "tell me to save" have not. */
const LOOK_UP =
  /(?<![\p{L}\p{M}])(?:weather|mausam|news|khabar|price|rate|bhav|score|summary|report|status|list|count|how|what|which|kitn[aeiy]\p{L}*|kya|kaun\p{L}*|kaam|tasks?|to-?dos?|plan|schedule|agenda|meetings?|काम|टास्क|मौसम|खबर|समाचार|भाव|कितन[ाीे])(?![\p{L}\p{M}])/iu;
const needsLook = (action: string) => LOOK_UP.test(action);

/** An item of a list whose name the action says; the longest name wins. Pure. */
export function namedIn<T extends { name: string }>(action: string, items: readonly T[]): T | null {
  const plain = (text: string) =>
    ` ${text
      .toLowerCase()
      .normalize("NFC")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .trim()} `;
  const said = plain(action);
  return (
    [...items]
      .filter((item) => plain(item.name).trim().length > 1 && said.includes(plain(item.name)))
      .sort((a, b) => b.name.length - a.name.length)[0] ?? null
  );
}
