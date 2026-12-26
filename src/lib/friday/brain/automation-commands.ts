/**
 * FRIDAY · what the owner says about his automations and work setups
 *
 * One line in English, Hinglish or Hindi becomes one command, or null when it is about something else. Reading comes
 * first: a question is only answered, a refusal ("mat karo") changes nothing. Everything here is pure.
 */
import type { AutomationSource } from "../automations";
import { readAutomationLine } from "../automation-words";

export type AutomationCommand =
  | { kind: "list"; status: "all" | "on" | "paused" | "attention" | "ready" }
  | { kind: "week"; day: "today" | "tomorrow" | "week" }
  | { kind: "about"; target: string }
  | { kind: "switch"; target: string; on: boolean }
  /** Only those of one source when it is named: "pause all scheduled workflows". */
  | { kind: "switch-all"; on: boolean; source?: AutomationSource }
  | { kind: "run"; target: string }
  | { kind: "time"; target: string; words: string }
  | { kind: "remove"; target: string }
  | { kind: "create"; line: string }
  | { kind: "create-ask" }
  | { kind: "ran" }
  /** The one that starts next. */
  | { kind: "next" }
  | { kind: "open" }
  /** The parts of a work setup besides what it opens. */
  | {
      kind: "setup-part";
      setup: string;
      quiet?: boolean | null;
      volume?: number | null;
      model?: string | null;
    }
  | { kind: "setups-ready" }
  /** Which are saved; with `what`, also what a work setup is. */
  | { kind: "setups"; what?: boolean }
  | { kind: "setup-open"; name: string }
  | { kind: "setup-make"; name: string; open: string[] }
  | { kind: "setup-add"; name: string };

/** Hindi words of these commands in Roman letters. */
const SPELLED: [RegExp, string][] = (
  [
    ["ऑटोमेशन्स|ऑटोमेशनों|ऑटोमेशन|आटोमेशन|ऑटोमेशंस", "automation"],
    ["वर्क\\s*सेटअप", "work setup"],
    ["सेटअप", "setup"],
    ["मेरे|मेरा|मेरी|अपने|अपना", "mere"],
    ["सारे|सभी|सब", "sab"],
    [
      "kaun\\s?s[aei]|konsi|kon\\s?s[aei]|कौन\\s*सी|कौनसी|कौन\\s*कौन\\s*से|कौन\\s*से|कौन\\s*सा|कौनसे",
      "kaun se",
    ],
    ["क्या\\s*क्या|क्या", "kya"],
    ["क्यों|क्यूँ|क्यूं", "kyun"],
    ["कब", "kab"],
    ["आज", "aaj"],
    ["कल", "kal"],
    ["इस\\s*हफ़्ते|इस\\s*हफ्ते", "is hafte"],
    ["अपने\\s*आप|खुद", "apne aap"],
    ["चलेगा|चलेगी|चलेंगे|चलेंगी", "chalega"],
    ["चला|चली|चले", "chala"],
    ["चलता|चलते|चलती", "chalta"],
    ["चालू|शुरू", "chalu"],
    ["बंद|बन्द", "band"],
    ["रोको|रोक\\s*दो", "rok do"],
    ["चलाओ|चला\\s*दो", "chalao"],
    ["हटाओ|हटा\\s*दो|मिटाओ|डिलीट", "hatao"],
    ["दिखाओ|दिखा\\s*दो", "dikhao"],
    ["बताओ|बता\\s*दो", "batao"],
    ["बनाओ|बना\\s*दो", "banao"],
    ["करो|कर\\s*दो", "karo"],
    ["नया|नयी|नई", "naya"],
    ["समय|टाइम", "time"],
    ["बदलो|बदल\\s*दो", "badlo"],
    ["नहीं", "nahi"],
    ["मत", "mat"],
    ["है", "hai"],
    ["हैं", "hain"],
    ["को", "ko"],
    ["का|की|के", "ka"],
    ["में", "me"],
    ["आवाज़|आवाज", "awaaz"],
    ["चुप", "chup"],
    ["पर", "par"],
  ] as [string, string][]
).map(([source, form]) => [
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${source.normalize("NFC")})(?![\\p{L}\\p{M}])`, "giu"),
  form,
]);

const plain = (line: string): string => {
  let text = String(line ?? "")
    .normalize("NFC")
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  for (const [from, to] of SPELLED) text = text.replace(from, to);
  return text
    .replace(
      /^(?:(?:please|friday|hey friday|ok friday|zara|kindly|can you|could you|will you)[\s,]+)+/i,
      "",
    )
    .replace(/[?.!।]+$/u, "")
    .trim();
};

const A = "automations?";
const NAME = "[\"']?(.{2,70}?)[\"']?";
const HAS = new RegExp(`\\b${A}\\b`, "i");
const ALONE =
  /\b(?:by (?:itself|themselves|yourself)|on (?:your|its|their) own|apne aap|automatically|without me)\b/i;
const REFUSAL = /\b(?:don'?t|do not|never|mat|nahi)\b/i;

/** The name without the words around it. */
const target = (raw: string): string =>
  raw
    .replace(/^(?:(?:the|my|mere|mera|this|that|ye|wo|sab)\s+)+/i, "")
    .replace(new RegExp(`\\s*\\b(?:wala|wali|named|called)?\\s*${A}$`, "i"), "")
    .replace(/\s+(?:ko|ka|ki|ke|wala|wali)$/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();

const LIST = new RegExp(
  `^(?:(?:show|list|see|display|give me|tell me(?: about)?|what are|which are|dikhao|batao)\\s+)?(?:me\\s+)?(?:(?:all|of|my|your|the|mere|sab|active|running|paused|broken|failed|failing|ready|kaun se|which|what|how many|kitne|kya)\\s+)*${A}(?:\\s+(?:list|dikhao|batao|are (?:on|active|running|scheduled|paused|off|there|broken|ready|failing)|chal rah[aei] hain?|do (?:i|you) have|kaun se(?: hain)?|chalu hain?|band hain?|hain?|hai kya|need attention|failed|chal rahe hain))*$`,
  "i",
);
const statusIn = (text: string): "all" | "on" | "paused" | "attention" | "ready" =>
  /\b(?:paused|off|band|held)\b/i.test(text)
    ? "paused"
    : /\b(?:broken|fail\w*|attention|kharab|problem)\b/i.test(text)
      ? "attention"
      : /\bready\b/i.test(text)
        ? "ready"
        : /\b(?:active|running|are on|chalu|chal rahe)\b/i.test(text)
          ? "on"
          : "all";

const DAY = (text: string): "today" | "tomorrow" | "week" =>
  /\b(?:tomorrow|kal)\b/i.test(text)
    ? "tomorrow"
    : /\b(?:today|tonight|aaj)\b/i.test(text)
      ? "today"
      : "week";

const WHAT_IS_DUE =
  /^(?:(?:aaj|kal|today|tomorrow|(?:in\s+)?(?:the\s+)?next\s+(?:7|seven)\s+days|is\s+hafte|this\s+week)\s+(?:me\s+|mein\s+)?)?(?:kya(?:\s+kya)?\s+(?:schedule(?:d)?\s+(?:par\s+|pe\s+)?(?:hai|hain)|(?:apne\s+aap\s+)?chalega|chalne\s+wala\s+hai)|what(?:'s|\s+is|\s+all\s+is)?\s+(?:scheduled|on\s+(?:the|my)\s+schedule|going\s+to\s+run))(?:\s+(?:mere\s+|my\s+|for\s+|the\s+)?(?:workflows?|agents?|aaj|kal|today|tomorrow|week|this\s+week)(?:\s+(?:ka|ke|ki|me))?)*$/i;

/** An order at the start or at the end of a line: what an automation may be told to do. */
const ORDER =
  /^(?:tell|show|send|open|run|start|play|read|check|say|give|make|save|copy|clean|back ?up|scan|turn|switch|mute|unmute|pause|summari[sz]e|list|download|remind|notify|alert)\b|(?:batao|bata (?:do|dena)|dikhao|sunao|chalao|chala (?:do|dena)|kholo|khol (?:do|dena)|bhejo|karo|kar (?:do|dena)|lagao|band karo|yaad dila\w*|बताना|दिलाना|चलाना|खोलना|सुनाओ|भेजो)$/iu;
/** What the six kinds' own grammar reads ("schedule the backup workflow daily 9am"). */
const OTHER_KIND = /\b(?:tools?|toolkits?|skills?|plug-?ins?|agents?|work ?flows?|modules?)\b/i;

export function parseAutomationCommand(line: string, now = Date.now()): AutomationCommand | null {
  const text = plain(line);
  if (!text || text.length > 400) return null;
  const asks = /[?？]\s*$/.test(String(line).trim());
  const setup = parseSetup(text);
  if (setup) return setup;
  const ofOne = switchAllOfOne(text);
  if (ofOne) return ofOne;
  const named = HAS.test(text);
  // "aaj kya kya schedule par hai", "what is scheduled for tomorrow", "next 7 days me kya chalega": asked of all at once.
  if (!named && WHAT_IS_DUE.test(text)) return { kind: "week", day: DAY(text) };
  if (/^when (?:does|will|is) the next one(?: (?:run|start|due))?$/i.test(text))
    return { kind: "next" };
  const due =
    /^(aaj|kal|is hafte|today|tomorrow)\s+(?:kaun se|which|what|kya)\s+(?:work ?flows?|agents?|plug-?ins?)\s+(?:chalega|will run|runs?)$/i.exec(
      text,
    ) ??
    /^(?:which|what)\s+(?:work ?flows?|agents?|plug-?ins?)\s+(?:will\s+run|runs?|(?:is|are)\s+going\s+to\s+run)\s+(today|tomorrow|this\s+week)$/i.exec(
      text,
    );
  if (due) return { kind: "week", day: DAY(text) };
  // "Startup pe friday apne aap khulti hai kya" is about a switch of this PC, not about an automation.
  if (!named && /\b(?:start ?up|boot)\b.*\b(?:khul|chal|open|start|launch)\w*/i.test(text))
    return null;
  if (!named && !ALONE.test(text)) return implied(line, text, asks, now);

  if (
    new RegExp(
      `^(?:how (?:do|can|to)(?: i)? (?:make|create|set up|add|build) (?:an? |my )?${A}|(?:ek )?${A} kaise (?:bana\\w*|laga\\w*|set kar\\w*)(?: hain?)?)$`,
      "i",
    ).test(text)
  )
    return { kind: "create-ask" };

  // What ran, and what will run.
  if (
    /\b(?:what|which|kya|kaun se)\b.*\b(?:ran|did you run|did you do|has run|chala|hua|kiya)\b/i.test(
      text,
    ) &&
    !/\b(?:why|kyun)\b/i.test(text)
  )
    return { kind: "ran" };
  if (
    new RegExp(
      `^(?:(?:mera\\s+|meri\\s+)?(?:agl[aei])\\s+${A}\\s+(?:kab|kaun se|kya)\\b.*|(?:which|what)(?: is)?(?: the| my)? (?:next )?${A}(?: runs?| starts?| is)?(?: next)?|when (?:is|does|will) (?:the|my) next ${A}(?: (?:run|start))?)$`,
      "i",
    ).test(text) &&
    /\b(?:next|agl[aei])\b/i.test(text)
  )
    return { kind: "next" };
  if (
    /\b(?:will|next|upcoming|coming|going to|scheduled|chalega|chalegi|chalenge|chalengi|hoga|honge|aane wal\w+)\b/i.test(
      text,
    ) &&
    /\b(?:what|which|show|list|next|upcoming|kya|kaun se|kaunse|dikhao|batao)\b/i.test(text) &&
    !new RegExp(`\\bwhen will\\b|\\bkab\\b`, "i").test(text)
  )
    return { kind: "week", day: DAY(text) };
  if (!named) {
    if (/\b(?:what|which|show|list|kya|kaun se|dikhao|batao)\b/i.test(text))
      return { kind: "list", status: "on" };
    return implied(line, text, asks, now);
  }
  if (
    new RegExp(
      `^(?:open|go to|kholo) (?:the |my )?${A}(?: page)?$|^${A}(?: page)? (?:kholo|khol do|open karo)$`,
      "i",
    ).test(text)
  )
    return { kind: "open" };
  if (LIST.test(text) || new RegExp(`^what (?:can|do) (?:my|the|your) ${A} do$`, "i").test(text))
    return { kind: "list", status: statusIn(text) };
  // A question about one: when, why, how it went.
  const about =
    new RegExp(
      `^(?:why (?:did|does|is|has|was|didn'?t)|when (?:will|does|did|is)|how (?:did|is)|what (?:does|did|is|happened (?:to|with))|is|does|did|show|status of|details? of|about)\\s+${NAME}\\s+${A}\\b`,
      "i",
    ).exec(text) ??
    new RegExp(
      `^${NAME}\\s+(?:wala\\s+)?${A}\\s+(?:kab|kyun|kya|kaisa|ka (?:status|haal)|chal\\w* (?:kya|hai)|nahi|details?|status|fail)`,
      "i",
    ).exec(text);
  if (about) return { kind: "about", target: target(about[1]!) };
  if (REFUSAL.test(text)) return null;

  const create =
    new RegExp(
      `^(?:create|make|add|set up|setup|build|new|schedule)\\s+(?:me\\s+)?(?:an?\\s+|the\\s+|new\\s+|naya\\s+)*${A}\\b\\s*(?:that|to|which|for|:|,|-)?\\s*(.*)$`,
      "i",
    ).exec(text) ??
    new RegExp(
      `^(?:ek\\s+|naya\\s+|mere liye\\s+)*${A}\\s+(?:banao|bana do|banana|chahiye|lagao|laga do)\\b\\s*(?:jo|ki|:|,|-)?\\s*(.*)$`,
      "i",
    ).exec(text) ??
    new RegExp(
      `^(.*?)[\\s,]+(?:iska\\s+|iske liye\\s+|ka\\s+)?(?:ek\\s+|naya\\s+)*${A}\\s+(?:banao|bana do|laga do|set karo)$`,
      "i",
    ).exec(text);
  if (create) return create[1]?.trim() ? { kind: "create", line } : { kind: "create-ask" };

  const all = new RegExp(
    `^(?:pause|stop|turn off|switch off|disable|hold|resume|turn on|switch on|enable|start)\\s+(?:all|every|sab)\\s*(?:of\\s+)?(?:my|the|mere)?\\s*${A}$|^(?:sab|saare|sare)\\s+(?:mere\\s+)?${A}\\s+(?:ko\\s+)?(?:band|rok|chalu|on|off|pause)\\b.*$`,
    "i",
  ).exec(text);
  if (all) return { kind: "switch-all", on: ON.test(text) };

  const time =
    new RegExp(
      `^(?:change|move|set|shift|reschedule|update)\\s+(?:the time of\\s+)?${NAME}\\s+${A}\\s+(?:time\\s+)?(?:to|at|for)\\s+(.+)$`,
      "i",
    ).exec(text) ??
    new RegExp(
      `^${NAME}\\s+(?:wala\\s+)?${A}\\s+(?:ka\\s+)?(?:time\\s+)?(?:ko\\s+)?(.+?)\\s+(?:karo|kar do|badlo|badal do|par karo|par rakho|set karo)$`,
      "i",
    ).exec(text);
  if (
    time &&
    !/^(?:ko\s+)?(?:band|chalu|on|off|pause|resume|delete|remove|rok)$/i.test(time[2]!.trim())
  )
    return {
      kind: "time",
      target: target(time[1]!),
      words: time[2]!.replace(/^(?:time|ko|badal ?kar|badlo)\s+/i, "").trim(),
    };

  const remove =
    new RegExp(`^(?:delete|remove|cancel|get rid of)\\s+${NAME}\\s+${A}$`, "i").exec(text) ??
    new RegExp(
      `^${NAME}\\s+(?:wala\\s+)?${A}\\s+(?:ko\\s+)?(?:hatao|hata do|delete (?:karo|kar do)|remove (?:karo|kar do))$`,
      "i",
    ).exec(text);
  if (remove) return { kind: "remove", target: target(remove[1]!) };
  const run =
    new RegExp(`^(?:run|start|trigger)\\s+${NAME}\\s+${A}(?:\\s+now)?$`, "i").exec(text) ??
    new RegExp(`^${NAME}\\s+(?:wala\\s+)?${A}\\s+(?:abhi\\s+)?(?:chalao|run karo)$`, "i").exec(
      text,
    );
  if (run) return { kind: "run", target: target(run[1]!) };
  const change =
    new RegExp(
      `^(?:pause|stop|turn off|switch off|disable|hold|resume|unpause|turn on|switch on|enable|activate)\\s+${NAME}\\s+${A}$`,
      "i",
    ).exec(text) ??
    new RegExp(`^(?:turn|switch)\\s+${NAME}\\s+${A}\\s+(?:on|off)$`, "i").exec(text) ??
    new RegExp(
      `^${NAME}\\s+(?:wala\\s+)?${A}\\s+(?:ko\\s+)?(?:band|rok|chalu|on|off|pause|resume)(?:\\s+(?:karo|kar do|do))?$`,
      "i",
    ).exec(text);
  if (change) return { kind: "switch", target: target(change[1]!), on: ON.test(text) };
  return null;
}

const ON = /\b(?:resume|unpause|turn on|switch on|enable|activate|chalu|start|on)\b/i;

const STARTED_ALONE =
  "(?:scheduled|automatic|timed|schedule\\s+(?:wale|wali|kiye\\s+hue)|apne\\s+aap\\s+(?:chalne\\s+)?wale)";
const SOURCE_WORDS: [string, AutomationSource][] = [
  ["work ?flows?", "workflow"],
  ["agents?", "agent"],
  ["plug-?ins?", "plugin"],
  ["reminders?", "reminder"],
];

/** "Pause all scheduled workflows": every automation of one source. Without "scheduled" it is about the items themselves. */
function switchAllOfOne(text: string): AutomationCommand | null {
  if (REFUSAL.test(text)) return null;
  for (const [words, source] of SOURCE_WORDS) {
    const kind = `(?:${STARTED_ALONE}\\s+${words}|${words}\\s+(?:schedules?|automations?|on\\s+a\\s+schedule|that\\s+(?:run|start)\\s+(?:by\\s+themselves|on\\s+a\\s+schedule)))`;
    if (
      new RegExp(
        `^(?:pause|stop|turn off|switch off|disable|hold|resume|unpause|turn on|switch on|enable|start)\\s+(?:(?:all|every|sab|of|my|the|mere)\\s+)*${kind}$|^(?:(?:sab|saare|sare|mere)\\s+)*${kind}\\s+(?:ko\\s+)?(?:band|rok|chalu|on|off|pause|resume)(?:\\s+(?:karo|kar do|do))?$`,
        "i",
      ).test(text)
    )
      return { kind: "switch-all", on: ON.test(text), source };
  }
  return null;
}

/** "Every day at 7 tell me the weather": an automation nobody called one. Never built, only offered as a plan. */
function implied(line: string, text: string, asks: boolean, now: number): AutomationCommand | null {
  if (asks || REFUSAL.test(text)) return null;
  if (
    /^(?:what|why|when (?:is|was|did|will|do|does)|how|who|where|which|is|are|do|does|did|kya|kyun|kaise|kaun|i|we|he|she|they)\b/i.test(
      text,
    ) &&
    !/^when (?:i|the|a|an|my|friday)\b/i.test(text)
  )
    return null;
  const read = readAutomationLine(line, now);
  if (!read.trigger || !read.action) return null;
  const time = read.trigger.kind === "schedule";
  // Reminders at a time are the to-do list's, a workflow or an agent by name has its own grammar.
  if (time && (read.remind || OTHER_KIND.test(text))) return null;
  if (!read.remind && !ORDER.test(read.action)) return null;
  return { kind: "create", line };
}

/** Only what the toolkit's own phrases cannot say: the parts of a setup, and the ready ones. */
function parseSetup(text: string): AutomationCommand | null {
  if (!/\bset ?ups?\b/i.test(text)) return null;
  if (/\bready(?:-made)?\s+(?:work\s+)?set ?ups?\b/i.test(text)) {
    const add =
      /^(?:add|take|use)\s+(?:the\s+)?ready(?:-made)?\s+(?:work\s+)?set ?up\s+["']?(.{2,40}?)["']?$/i.exec(
        text,
      );
    return add ? { kind: "setup-add", name: add[1]!.trim() } : { kind: "setups-ready" };
  }
  const name = (raw: string) =>
    raw
      .replace(/^(?:(?:the|my|mere|mera|work)\s+)+/i, "")
      .replace(/\s+work$/i, "")
      .trim();
  if (
    /^(?:what (?:is|are) (?:an? )?work set ?ups?|(?:ye |yeh )?work set ?ups? (?:kya (?:hai|hain|hota hai|hote hain)|ka matlab(?: kya hai)?))$/i.test(
      text,
    )
  )
    return { kind: "setups", what: true };
  if (
    /^(?:(?:show|list|see|me|my|mere|mera|sab|all|saved|which|what|how many|kaun se|kitne|are)\s+)*(?:work\s+)?(?:set ?ups|set ?up(?=\s+(?:list|dikhao|kaun se|kitne)))(?:\s+(?:list|dikhao|batao|kaun se|kitne|are|saved|save|do i have|hai|hain))*$/i.test(
      text,
    )
  )
    return { kind: "setups" };
  const make =
    /^(?:(?:mera|mere|ek|naya|mere liye)\s+)*(.{2,40}?)\s+(?:work\s+)?set ?up\s+(?:banao|bana\s+do)\s*(?::|,|-|\bjisme\b|\bjo\b)\s*(.+?)(?:\s+(?:khole|khule|khulen|khul\s+jaye|kholo|ho|hon))?$/i.exec(
      text,
    ) ??
    /^(?:make|create|save)\s+(?:me\s+)?(?:an?\s+|my\s+|the\s+|new\s+)*(.{2,40}?)\s+(?:work\s+)?set ?up\s*(?::|with|that opens|which opens)\s*(?!these\b|my open\b)(.+)$/i.exec(
      text,
    );
  if (make) {
    const open = make[2]!
      .split(/\s*,\s*|\s+(?:and|aur|और)\s+/i)
      .map((part) => part.trim())
      .filter(Boolean);
    if (open.length) return { kind: "setup-make", name: name(make[1]!), open };
  }
  const opens =
    /^(?:open|launch|start|run)\s+(?:my\s+|the\s+)?(.{2,40}?)\s+(?:work\s+)?set ?up$/i.exec(text) ??
    /^(.{2,40}?)\s+(?:(?:ka|ki|wala)\s+)?(?:work\s+)?set ?up\s+(?:kholo|khol\s+do|chalao|chala\s+do|(?:chalu|shuru|open|launch|start)\s+(?:karo|kar\s+do))$/i.exec(
      text,
    );
  // The setup of FRIDAY herself, of Windows or of a device is none of his.
  if (
    opens &&
    !/^(?:friday|windows?|pc|computer|laptop|new|naya|printer|wi-?fi|router|python|node|phone|the|first|initial)\b/i.test(
      name(opens[1]!),
    )
  )
    return { kind: "setup-open", name: name(opens[1]!) };
  const SETUP = "(?:the\\s+|my\\s+|mere\\s+)?(.{2,40}?)\\s+(?:work\\s+)?set ?up";
  const volume =
    new RegExp(
      `^(?:set|make|put)\\s+(?:the\\s+)?(?:sound|volume)\\s+(?:of|in|for)\\s+${SETUP}\\s+(?:to|at)\\s+(\\d{1,3})\\s*%?$`,
      "i",
    ).exec(text) ??
    new RegExp(
      `^${SETUP}\\s+(?:me|ka|ki)\\s+(?:awaaz|volume|sound)\\s+(\\d{1,3})\\s*(?:%|percent)?\\s*(?:karo|kar do|rakho|par karo)?$`,
      "i",
    ).exec(text);
  if (volume) return { kind: "setup-part", setup: name(volume[1]!), volume: Number(volume[2]) };
  const quiet =
    new RegExp(`^(?:keep|stay|be)\\s+quiet\\s+(?:in|during|for|while)\\s+${SETUP}$`, "i").exec(
      text,
    ) ??
    new RegExp(`^(?:make)\\s+${SETUP}\\s+quiet$`, "i").exec(text) ??
    new RegExp(`^${SETUP}\\s+me\\s+(?:chup|quiet)\\s*(?:raho|rehna|rakho|karo)?$`, "i").exec(text);
  if (quiet) return { kind: "setup-part", setup: name(quiet[1]!), quiet: true };
  const model =
    new RegExp(
      `^use\\s+(?:the\\s+)?(.{2,60}?)(?:\\s+model)?\\s+(?:in|for|during)\\s+${SETUP}$`,
      "i",
    ).exec(text) ?? null;
  if (model) return { kind: "setup-part", setup: name(model[2]!), model: model[1]!.trim() };
  return null;
}
