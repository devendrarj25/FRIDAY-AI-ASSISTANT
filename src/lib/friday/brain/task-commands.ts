/**
 * What the owner says about his own to-do list without calling it a task: several things at once, "call plumber done",
 * "move the site visit to Friday", "what should I do first", "aaj kya bacha hai". English, Hinglish and Hindi. Pure: the
 * open titles are handed in, and a line that names none of them is left to the rest of FRIDAY. The longer orders ("add a
 * task …", "plan my day") are the task-planner toolkit's.
 */
import { folded, plain } from "./section-words";
import { thingToKeep, thingsToNote } from "./task-keep";

export { keepsTask } from "./task-keep";

export type TaskCommand =
  | { kind: "add"; items: string[]; list: string; when: string }
  /** An empty title is "it": the one spoken of last. */
  | { kind: "done"; title: string }
  | { kind: "move"; title: string; to: string }
  /** Everything for today and overdue, or simply everything when nothing has a day. */
  | { kind: "move-all"; to: string }
  | { kind: "list"; list: string }
  | { kind: "day"; day: "tomorrow" | "week" }
  /** What waits for somebody else. */
  | { kind: "waiting" }
  | { kind: "overdue" }
  | { kind: "wait"; title: string; who: string }
  | { kind: "clear-done" }
  | { kind: "priority"; level: "high" | "low" }
  | { kind: "to-list"; title: string; list: string }
  | { kind: "note"; title: string; text: string }
  /** "Every 2 hours", with what to be reminded of. */
  | { kind: "remind"; text: string }
  /** Something only he can do, or a meeting he told of: offered as a to-do. */
  | { kind: "offer"; text: string; told?: true }
  /** Off the list. An empty title is the one added or spoken of last. */
  | { kind: "remove"; title: string }
  /** Every reminder: asked about first. */
  | { kind: "remove-reminders" }
  /** "Exam 15 january ko hai, ek din pehle yaad dilana". */
  | { kind: "before"; text: string; days: number }
  | { kind: "first" }
  | { kind: "left"; range: "today" | "all" }
  | { kind: "finished"; range: "today" | "yesterday" | "week" };

const POLITE = /^(?:(?:hey|ok|okay|please|friday|zara|फ्राइडे|ज़रा|can you|could you)[\s,]+)+/iu;
const LIST = "(?:to-?do(?:\\s+list)?|task\\s*list|tasks|list)";
/** Lists that are no to-do lists. */
const OTHER_LIST =
  /^(?:watch|play|price|block|allow|mailing|mail|contact|guest|expense|stock|rate|tool|skill|agent|prompt|model|word|check)$/i;
/** Only says how important the thing before it is. */
const ONLY_MARK = /^(?:high|low|normal)?\s*priority$|^(?:urgent|zaroori|important|ज़रूरी|जरूरी)$/iu;

/** "buy paint, call plumber and pay rent" are three; "buy milk and fruit" is one. */
export function itemsIn(text: string): string[] {
  const parts = text.split(/\s*[,;\n]\s*/u).filter(Boolean);
  const halves = (part: string) => part.split(/\s+(?:and|aur|&|और)\s+/iu).filter(Boolean);
  const last = parts.pop() ?? "";
  const ends = halves(last);
  const split =
    ends.length > 1 && (parts.length > 0 || ends.every((half) => half.trim().includes(" ")));
  const out: string[] = [];
  for (const raw of [...parts, ...(split ? ends : [last])]) {
    const part = raw
      .trim()
      .replace(/^(?:and|aur|और)\s+/iu, "")
      .replace(/[.!।]+$/u, "");
    if (!part) continue;
    if (ONLY_MARK.test(part) && out.length) out[out.length - 1] += ` ${part}`;
    else out.push(part);
  }
  return out;
}

const ADD: [pattern: RegExp, items: number, list: number][] = [
  [
    new RegExp(
      `^(?:add|put|write)\\s+(.+?)\\s+(?:to|on|in)\\s+(?:my|the)\\s+(?:([\\p{L}]+)\\s+)?${LIST}$`,
      "isu",
    ),
    1,
    2,
  ],
  [
    new RegExp(
      `^(?:meri|mere|apni|apne)\\s+(?:([\\p{L}]+)\\s+)?${LIST}\\s+(?:me|mein)\\s+(.+?)\\s+(?:daa?lo|daa?l\\s*do|jodo|jod\\s*do|likho|likh\\s*(?:do|lo)|add\\s+kar(?:o|\\s*do))$`,
      "isu",
    ),
    2,
    1,
  ],
  [
    new RegExp(
      `^(.+?)\\s+(?:ko\\s+)?(?:meri|mere|apni|apne)\\s+(?:([\\p{L}]+)\\s+)?${LIST}\\s+(?:me|mein)\\s+(?:daa?lo|daa?l\\s*do|jodo|jod\\s*do|likho|likh\\s*(?:do|lo)|add\\s+kar(?:o|\\s*do))$`,
      "isu",
    ),
    1,
    2,
  ],
  [
    /^(?:मेरी|अपनी)\s+(?:([\p{L}\p{M}]+)\s+)?लिस्ट\s+में\s+(.+?)\s+(?:डालो|डाल दो|जोड़ो|जोड़ो|जोड़ दो|लिखो|लिख (?:दो|लो))$/su,
    2,
    1,
  ],
];
/** "Kal tak ka kaam: cement order karna", "aaj ke kaam: …", "tasks for tomorrow: …". */
const HEADED = [
  /^((?:aaj|kal|parso|today|tomorrow|आज|कल|परसों)(?:\s+(?:tak|subah|shaam|raat|तक|सुबह|शाम|रात))?)\s+(?:ka|ke|ki|का|के|की)\s+(?:kaam|tasks?|to-?dos?|काम|टास्क)\s*[:–-]\s*(.+)$/isu,
  /^(?:my\s+)?(?:tasks?|to-?dos?)\s+(?:for|by)\s+(today|tomorrow|[a-z]+day)\s*[:–-]\s*(.+)$/is,
];

const DONE = [
  // "Mark X as done" is the planner toolkit's own phrase.
  /^(?:mark|tick)\s+(?:off\s+)?(.+?)(?<!\sas)\s+(?:done|complete|completed|finished)$/i,
  /^(.+?)\s+(?:aa\s*gay[aie]|(?:is |has )?(?:here|arrived|come))[\s,]+(?:(?:please|so)\s+)?(?:tick|mark)\s+(?:it|this|isko|ise)\s*(?:off|done)?$/i,
  /^(?:i\s+(?:have\s+|am\s+)?|i'?ve\s+|i'm\s+)?(?:done with|finished|completed)\s+(.+)$/i,
  /^(.+?)\s+(?:(?:pura|poora|khatam)\s+)?(?:ho\s*gay[aie]|kar\s*(?:diya|di|liya|li)|nipat\s*gaya|(?:le|kharid|de|bhej)\s*(?:liya|liye|li|diya|diye|di)|(?:is\s+)?done)$/i,
  /^(.+?)\s+(?:(?:पूरा|खत्म)\s+)?(?:हो गया|हो गई|हो गयी|कर दिया|कर दी|कर लिया|कर ली)$/u,
];
const MOVE_EN =
  /^(?:move|shift|postpone|push|reschedule|delay)\s+(.+?)\s+(?:to|till|until|for)\s+(.+)$/i;
const MOVE_HI =
  /^(?:ko\s+|को\s+)?(.+?)\s+(?:(?:pe|par|ko|ke liye|tak|पर|को|तक)\s+)?(?:daa?l\s*do|daa?lo|kar\s*do|karo|rakho|rakh\s*do|shift\s+kar(?:o|\s*do)|डाल दो|डालो|कर दो|करो|रखो|रख दो)$/iu;

const MOVE_ALL = [
  /^(?:move|shift|postpone|push|reschedule)\s+(?:all|everything|all (?:of )?my (?:tasks|to-?dos|work)|all (?:the |my )?(?:tasks|to-?dos))\s+(?:to|till|until)\s+(.+)$/i,
  /^(?:mere\s+)?(?:saare|sab|sare)\s+(?:kaam|tasks?)\s+(?:ko\s+)?(.+?)\s+(?:pe|par|ko|tak)\s+(?:daa?l\s*do|daa?lo|kar\s*do|karo|shift\s+kar(?:o|\s*do))$/i,
  /^(?:मेरे\s+)?(?:सारे|सब)\s+(?:काम|टास्क)\s+(?:को\s+)?(.+?)\s+(?:पर|को|तक)\s+(?:डाल दो|डालो|कर दो|करो)$/u,
];
const DAY_LIST =
  /^(?:(?:what(?:'s| is| are)|show(?: me)?|list)\s+)?(?:my\s+)?(?:tasks|to-?dos|work)\s+(?:for|of)\s+(today|tomorrow)$|^(aaj|kal|आज|कल)\s+(?:ka|ke|का|के)\s+(?:kaam|tasks?|काम|टास्क)\s+(?:kya(?:\s+kya)?\s+(?:hai|hain)|batao|sunao|dikhao|क्या(?:\s+क्या)?\s+(?:है|हैं)|बताओ|सुनाओ)$/iu;
const WEEK =
  /^(?:(?:what(?:'s| is| are)|show(?: me)?|list)\s+)?(?:my\s+)?(?:tasks|to-?dos|work)\s+(?:for\s+)?this week$|^(?:is|इस)\s+(?:hafte|हफ़्ते|हफ्ते)\s+(?:ka|ke|के|का)\s+(?:kaam|tasks?|काम|टास्क)(?:\s+(?:kya(?:\s+kya)?\s+(?:hai|hain)|batao|sunao|dikhao|बताओ|दिखाओ|क्या\s+हैं))?$/iu;
const NAMED_LIST =
  /^(?:show|read|open|what(?:'s| is)(?: left)? on)\s+(?:me\s+)?(?:my\s+|the\s+)?([\p{L}\p{M}\p{N} _-]{2,30}?)\s+list$|^(?:meri\s+|मेरी\s+)?([\p{L}\p{M}\p{N}_-]{2,30})\s+(?:ki\s+|की\s+)?(?:list|लिस्ट)\s+(?:dikhao|batao|sunao|dikha\s*do|me\s+kya\s+hai|दिखाओ|बताओ|सुनाओ|में\s+क्या\s+है)$/iu;
/** What only he can do himself, said with a time: a to-do of his, not an order to a program. */
const HIS_OWN = /^(?:call|phone|ring|visit|meet|buy|pay|collect|pick up)\s+\S.*\s\S/i;
const ONLY_HIS =
  /^(?:(?:call|phone|ring|pay|buy|meet)\s+\S|remind\s+(?!me\b|us\b|yourself\b)[\p{L}\p{M}]+\s+(?:to|about)\s+\S)/iu;
const NOT_HIS =
  /[?/]|\.\w{2,}\b|^(?:call|ring|phone)\s+(?:me|myself|it|this|that|him|her|yourself|par|pe|ko|se|ka)\b|^pay (?:attention|heed)\b|\b(?:list|tasks?|to-?do|function|api|method|endpoint|script|tool|agent|workflow|skill|plugin|module|class|webhook|or)\b/i;
const TIMED =
  /\b(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|at \d{1,2}(?::\d{2})?\s*(?:am|pm)|by \d|next week|kal|parso)\b/i;

const WAITS = [
  /^(.+?)\s+(?:is\s+)?(?:waiting|waits)\s+(?:for|on)\s+(.{2,40})$/i,
  /^(.+?)\s+(\S+(?:\s\S+)?)\s+(?:ke liye|par|pe|के लिए|पर)\s+(?:ruk[aei]|atk[aei]|रुक[ाेी]|अटक[ाेी])(?:\s+(?:hua\s+)?(?:hai|है))?$/iu,
];
const WAITING =
  /^(?:(?:which|what)\s+(?:tasks?|to-?dos?|of my tasks)\s+(?:waits?|(?:is|are)\s+waiting)\s+(?:for|on)\s+(?:somebody|someone|others|other people|anyone)(?:\s+else)?|who\s+am\s+i\s+waiting\s+(?:for|on)|what\s+am\s+i\s+waiting\s+for|kaunse\s+(?:kaam|tasks?)\s+(?:kisi|dusron|doosron)\s+(?:ke liye|par|pe|ki wajah se)\s+(?:ruke|atke)(?:\s+hai)?|कौन से काम (?:किसी|दूसरों) (?:के लिए|पर) (?:रुके|अटके) हैं)$/iu;
const OVERDUE =
  /^(?:what(?:'s| is| all is)|which(?: tasks)?(?: are)?|show(?: me)?|list)\s+(?:my\s+)?overdue(?:\s+(?:tasks|to-?dos))?$|^(?:mere\s+)?(?:overdue|late)\s+(?:kaam\s+|tasks?\s+)?(?:kya(?:\s+kya)?|kaun\s*s[aei]|kitne)\s+(?:hai|hain)$|^(?:kya(?:\s+kya)?|kaun\s*s[aei]\s+(?:kaam|tasks?))\s+(?:overdue|late)\s+(?:hai|hain)$/i;
const CLEAR_DONE =
  /^(?:clear|clean up|tidy(?: up)?)\s+my\s+(?:to-?do\s+|task\s+)?list$|^(?:meri|mere|apni)\s+(?:to-?do\s+|task\s+)?list\s+(?:ko\s+)?(?:saaf|clean|clear)\s+(?:karo|kar\s*do)$|^मेरी\s+लिस्ट\s+(?:को\s+)?साफ़?\s+(?:करो|कर दो)$|^(?:delete|clear|remove|clean up)\s+(?:all\s+)?(?:(?:of\s+)?(?:the|my)\s+)?(?:done|finished|completed)\s+(?:tasks|to-?dos)$|^(?:mere\s+)?(?:sab\s+|saare\s+)?(?:done|pure|poore|khatam)\s+(?:hue\s+|ho chuke\s+)?(?:tasks?|kaam)\s+(?:hatao|hata\s*do|delete\s+kar(?:o|\s*do)|saaf\s+kar(?:o|\s*do))$|^(?:सब\s+|सारे\s+)?पूरे\s+(?:हुए\s+|हो चुके\s+)?काम\s+(?:हटाओ|हटा दो)$/iu;

const EVERY_FEW =
  /(?:\b(?:har|every)|हर)\s+(?:[\d०-९]{1,4}\s*)?(?:min(?:ute)?s?|ghant[ae]|hours?|hrs?|मिनट|घंटे|घंटा)(?![\p{L}\p{M}])/iu;
const REMINDS = /\b(?:yaad\s+dila\w*|remind me)\b|याद\s+दिला/iu;
/** "Har ghante pani pine ko bolo" asks for the same. */
const TELLS =
  /(\p{L}*n[ae]|[\p{L}\p{M}]+ने)\s+(?:ko\s+(?:bolo|bolna|bol\s+dena|kehna|kaho)|को\s+(?:बोलो|बोलना|कहो|कहना))$/iu;
const PRIORITY =
  /^(?:mere\s+)?(high|low|zaroori|sabse zaroori|urgent)\s*(?:priority\s+)?(?:wale\s+)?(?:kaam|tasks?)\s+(?:pehle\s+)?(?:dikhao|batao|sunao|kya\s+(?:hai|hain)|kaunse\s+hai)$/i;
const NOTE = [
  /^(?:task|kaam)\s+(.+?)\s+(?:me|mein|par|pe)\s+note\s+(?:likho|karo|add karo|daalo|jodo)\s*[:,-]?\s*(?:ki\s+)?(.+)$/i,
  /^add\s+(?:a\s+|the\s+)?note\s+to\s+(?:the\s+)?(?:task\s+)?(.+?)\s*(?:task\s*)?[:,-]\s*(.+)$/i,
];
/** "Kal 11 baje client call hai": told, not ordered. */
const TOLD =
  /^(?=.*(?:\b(?:aaj|kal|parso|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar)\b|आज|कल|परसों))(?=.*(?:\d|baje|बजे)).*(?:meeting|call|appointment|interview|exam|flight|train|visit|मीटिंग|कॉल|अपॉइंटमेंट|इंटरव्यू|परीक्षा)\s+(?:hai|है)$/iu;

/** "Doodh wale ko 1200 dena hai parso", "रविवार को मम्मी को डॉक्टर के पास ले जाना है": a thing of his, with its day. */
const TO_DO_OF_HIS =
  /^(?=.*(?:\b(?:aaj|kal|parso|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|itwar)\b|आज|कल|परसों|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|इतवार))(.+\s(?:\p{L}*n[aie]|[\p{L}\p{M}]*(?:ना|नी|ने)))\s+(?:hai|है)((?:\s+(?:aaj|kal|parso|subah|shaam|raat|ko|tak|आज|कल|परसों|को|तक))*)$/iu;
const BEFORE =
  /^(.+?)\s+(?:ko\s+)?hai[\s,]+(?:(?:yaad\s+dila\s*(?:na|dena|do)|remind\s+me)\s+(ek|do|teen|\d)\s+din\s+pehle(?:\s+se)?|(ek|do|teen|\d)\s+din\s+pehle\s+(?:yaad\s+dila\s*(?:na|dena|do)|remind\s+(?:me|karna)))$/iu;
/** The word that says an order to take something away is about his list, not about files or programs. */
const OF_LIST = "(?:reminders?|tasks?|to-?dos?|alarms?|kaam|रिमाइंडर|टास्क|काम|अलार्म)";
const REMOVE = [
  new RegExp(
    `^(?:cancel|delete|remove|drop)\\s+(?:the\\s+|my\\s+)?(.+?)\\s+${OF_LIST}$|^(?:cancel|delete|remove|drop)\\s+(?:the\\s+|my\\s+)?(?:${OF_LIST}\\s+)?(?:for\\s+|to\\s+|about\\s+)?(.+)$`,
    "iu",
  ),
  new RegExp(
    `^(.+?)\\s+(?:wal[aie]\\s+|वाल[ाीे]\\s+|ka\\s+|का\\s+)?(?:${OF_LIST}\\s+)?(?:ko\\s+|को\\s+)?(?:hata\\s*(?:o|do)|cancel\\s+kar(?:o|\\s*do)|delete\\s+kar(?:o|\\s*do)|हटाओ|हटा\\s*दो|कैंसल\\s+(?:करो|कर\\s*दो))$`,
    "iu",
  ),
];
/** "Cancel that reminder", "wo reminder hata do": the last one. */
const REMOVE_LAST = new RegExp(
  `^(?:cancel|delete|remove)\\s+(?:that|this|the\\s+last|the)\\s+${OF_LIST}$|^(?:wo|ye|is|us|last|pichhla|वो|ये)\\s+${OF_LIST}\\s+(?:ko\\s+)?(?:hata\\s*(?:o|do)|cancel\\s+kar(?:o|\\s*do)|delete\\s+kar(?:o|\\s*do)|हटाओ|हटा\\s*दो)$`,
  "iu",
);
const REMOVE_ALL =
  /^(?:(?:mere|मेरे)\s+)?(?:sab|saare|sare|sabhi|सब|सारे|सभी)\s+(?:reminders?|alarms?|रिमाइंडर)\s+(?:ko\s+|को\s+)?(?:hata\s*(?:o|do)|cancel\s+kar(?:o|\s*do)|delete\s+kar(?:o|\s*do)|हटाओ|हटा\s*दो)$|^(?:cancel|delete|remove|clear)\s+(?:all\s+)(?:of\s+)?(?:my\s+|the\s+)?(?:reminders|alarms)$/iu;
const WHOLE_LIST =
  /^(?:(?:meri|mere|apni)\s+)?(?:to-?do\s+)?list\s+(?:me|mein)\s+(?:abhi\s+)?kya(?:\s+kya)?\s+(?:bach[ae]\s+)?hai$|^(?:मेरी\s+)?लिस्ट\s+में\s+क्या(?:\s+क्या)?\s+(?:बचा\s+)?है$/iu;

const FIRST =
  /^(?:aaj\s+)?(?:ka\s+)?(?:sabse\s+)?(?:pehl[ae]|zaroori)\s+(?:kaam|task)(?:\s+(?:kya|kaunse)\s+hai)?$|^(?:(?:mera|mere|मेरा)\s+)?(?:sabse|सबसे)\s+(?:zaroori|jaruri|important|ज़रूरी|जरूरी)\s+(?:kaam|task|काम)(?:\s+(?:kya|kaunse|कौन सा|क्या)\s+(?:hai|है))?$|^what(?:'s| is) my most (?:important|urgent) (?:task|work|to-?do)$|^(?:what|which(?: task| one)?)\s+(?:should|do|must)\s+i\s+(?:do|start|finish|take up|begin with)\s+(?:first|next)(?:\s+(?:today|now|this morning))?$|^what(?:'s| is)\s+(?:next|first)\s+(?:on my (?:list|to-?do(?: list)?)|for me)(?: today)?$|^(?:aaj\s+)?(?:mujhe\s+)?(?:sabse\s+)?pehle\s+(?:kya|kaunse\s+(?:kaam|task))\s+(?:karu+n?|karna(?:\s+(?:hai|chahiye))?|karo)$|^(?:आज\s+)?(?:मुझे\s+)?(?:सबसे\s+)?पहले\s+(?:क्या|कौन सा काम|kya|kaunse काम)\s+(?:करूँ|करूं|करना(?:\s+(?:है|चाहिए|hai))?)$/iu;
const LEFT =
  /^(?:(?:mere|मेरे)\s+(?:paas|पास)\s+)?(?:aaj|आज)\s+(?:kitn[ae]|kya kya|कितना|कितने)\s+(?:kaam|tasks?|काम)\s+(?:hai|hain|है|हैं)$|^(?:(?:aaj|आज|shaam|sham|शाम|raat|रात)(?:\s+(?:ko|tak|ka|ke|को|तक|का|के))?\s+)?(?:mera\s+|mere\s+|mujhe\s+)?(?:(?:kya|kitn[ae]|kaunse|क्या|कितना|कितने)\s+)+(?:(?:kaam|काम|tasks?)\s+)?(?:aur\s+)?(?:bach[ae]|baa?ki|reh\s*gay[ae]|बचा|बचे|बाकी|बाक़ी)(?:\s+(?:hai|hain|है|हैं))?(?:\s+(?:aaj|आज))?$|^what(?:'s| is| all is)\s+(?:still\s+)?(?:left|pending|remaining)(?:\s+(?:to do|on my (?:list|to-?do(?: list)?)))?(?:\s+(?:for\s+)?(?:today|tonight|this evening))?$/iu;
const FINISHED = [
  /^how many (?:tasks|things|to-?dos) (?:did|have) i (?:finish|finished|complete|completed|do|done)\b(.*)$/i,
  /^(.*?)(?:maine\s+|mere\s+)?kitne (?:kaam|tasks?) (?:pure|poore|khatam|complete|finish)(?:\s+(?:hue|kiye|ho gaye|kar liye|hai|karo))*(.*)$/i,
  /^what (?:all )?(?:did|have) i (?:finish|finished|complete|completed|get done|got done)((?: today| yesterday| so far)*)$/i,
  /^what (?:all )?did i do( yesterday)$/i,
  /^(.*?)(?:मैंने\s+|mere\s+)?(?:कितने|kitne) (?:काम|टास्क) (?:पूरे|खत्म)(?:\s+(?:हुए|किए|हो गए))*(.*)$/u,
];

/** The one open title a few words mean: the same words, else the only one that has them all. */
export function titleSaid(said: string, titles: readonly string[]): string | null {
  const want = plain(
    said.replace(/^(?:the|my|mera|meri|mere)\s+/i, "").replace(/\s+(?:task|kaam|wala kaam)$/i, ""),
  );
  if (!want) return null;
  const same = titles.filter((title) => plain(title) === want);
  if (same.length) return same[0]!;
  const words = want.split(" ");
  const near = titles.filter((title) => {
    const own = plain(title).split(" ");
    return words.every((word) => own.includes(word));
  });
  return near.length === 1 ? near[0]! : null;
}

export function parseTaskCommand(
  raw: string,
  titles: readonly string[],
  lists: readonly string[] = [],
): TaskCommand | null {
  const line = String(raw ?? "")
    .normalize("NFC")
    .trim()
    .replace(POLITE, "")
    .replace(/[\s?.!।]+$/u, "");
  if (!line || line.length > 600) return null;
  const said = folded(line);

  if (FIRST.test(line) || FIRST.test(said)) return { kind: "first" };
  if (LEFT.test(line) || LEFT.test(said))
    return {
      kind: "left",
      range: /\b(?:aaj|today|tonight|evening|shaam|sham|raat)\b|आज|शाम|रात/iu.test(line)
        ? "today"
        : "all",
    };
  for (const text of [line, said])
    for (const pattern of FINISHED) {
      const hit = pattern.exec(text);
      if (!hit) continue;
      const when = `${hit[1] ?? ""} ${hit[2] ?? ""}`;
      return {
        kind: "finished",
        range: /\b(?:yesterday|kal)\b|कल/iu.test(when)
          ? "yesterday"
          : /week|hafte|haft[ae]|हफ़्ते|हफ्ते/iu.test(when)
            ? "week"
            : "today",
      };
    }

  const early = BEFORE.exec(line);
  if (early) {
    const said = (early[2] ?? early[3])!.toLowerCase();
    return {
      kind: "before",
      text: early[1]!,
      days: ({ ek: 1, do: 2, teen: 3 } as Record<string, number>)[said] ?? Number(said),
    };
  }
  if (EVERY_FEW.test(line) && (REMINDS.test(line) || TELLS.test(line)))
    return { kind: "remind", text: line.replace(TELLS, "$1 yaad dilana") };
  if (TOLD.test(line) && !/\?\s*$/.test(raw) && !/\b(?:kya|kab|kaun)\b/i.test(line))
    return { kind: "offer", text: line.replace(/\s+(?:hai|है)$/iu, ""), told: true };
  const asks =
    /\?\s*$/.test(raw) ||
    /\b(?:kya|kab|kaun\w*|kaise|kitn[ae]|kahan|kyu\w*)\b|क्या|कैसे|कब/iu.test(line);
  const things = thingsToNote(line);
  if (things)
    return {
      kind: "add",
      items: things.split(/\s*(?:,|\s(?:and|aur|और)\s)\s*/iu).filter(Boolean),
      list: "",
      when: "",
    };
  const kept = asks ? undefined : thingToKeep(line);
  if (kept) return { kind: "add", items: [kept], list: "", when: "" };
  const his = asks || line.split(/\s+/).length > 14 ? null : TO_DO_OF_HIS.exec(line);
  if (his) return { kind: "offer", text: `${his[1]} ${his[2]!.trim()}`.trim(), told: true };
  if (WHOLE_LIST.test(line)) return { kind: "left", range: "all" };
  if (REMOVE_ALL.test(line)) return { kind: "remove-reminders" };
  if (REMOVE_LAST.test(line)) return { kind: "remove", title: "" };
  for (const pattern of REMOVE) {
    const hit = pattern.exec(line);
    const name = hit?.[1] ?? hit?.[2];
    // Without a word of the list only its whole title counts: "delete old photos" is work, not a to-do.
    const task =
      name &&
      (new RegExp(`(?<![\\p{L}\\p{M}])${OF_LIST}(?![\\p{L}\\p{M}])`, "iu").test(line)
        ? titleSaid(name, titles)
        : titles.find((title) => plain(title) === plain(name)));
    if (task) return { kind: "remove", title: task };
  }
  const level = PRIORITY.exec(said)?.[1];
  if (level) return { kind: "priority", level: /^low$/i.test(level) ? "low" : "high" };
  for (const pattern of NOTE) {
    const hit = pattern.exec(line);
    const task = hit && titleSaid(hit[1]!, titles);
    if (task) return { kind: "note", title: task, text: hit[2]!.trim() };
  }
  if (WAITING.test(line) || WAITING.test(said)) return { kind: "waiting" };
  if (OVERDUE.test(line)) return { kind: "overdue" };
  if (CLEAR_DONE.test(line) || CLEAR_DONE.test(said)) return { kind: "clear-done" };
  for (const pattern of WAITS) {
    const hit = pattern.exec(line);
    const task = hit && titleSaid(hit[1]!, titles);
    if (task) return { kind: "wait", title: task, who: hit[2]!.trim() };
  }
  const day = DAY_LIST.exec(line);
  // Today's list is the planner's own, with its plan of the day.
  if (day && /tomorrow|kal|कल/iu.test(day[1] ?? day[2]!)) return { kind: "day", day: "tomorrow" };
  if (WEEK.test(line)) return { kind: "day", day: "week" };
  const shown = NAMED_LIST.exec(line);
  const own = shown && lists.find((one) => plain(one) === plain(shown[1] ?? shown[2]!));
  if (own) return { kind: "list", list: own };
  for (const pattern of MOVE_ALL) {
    const to = pattern.exec(line)?.[1];
    if (to) return { kind: "move-all", to };
  }
  if (
    ONLY_HIS.test(line) &&
    !TIMED.test(line) &&
    !NOT_HIS.test(raw) &&
    line.split(/\s+/).length <= 10
  )
    return { kind: "offer", text: line };
  if (HIS_OWN.test(line) && TIMED.test(line) && !NOT_HIS.test(raw))
    return { kind: "add", items: [line], list: "", when: "" };

  for (const [pattern, items, list] of ADD) {
    const hit = pattern.exec(line);
    if (!hit) continue;
    const name = (hit[list] ?? "").trim();
    if (OTHER_LIST.test(name)) return null;
    const found = itemsIn(hit[items]!);
    if (!found.length || /^(?:a|the|an)?\s*(?:task|to-?do)\b/i.test(found[0]!)) return null;
    return {
      kind: "add",
      items: found,
      list: /^(?:own|to-?do|task|whole|daily|मेरी)?$/i.test(name) ? "" : name,
      when: "",
    };
  }
  // "Doodh aur bread list me daal do": his one list, when no other is named.
  const put =
    /^(.+?)\s+(?:ko\s+)?list\s+(?:me|mein)\s+(?:daa?lo|daa?l\s*do|jodo|jod\s*do|likho|likh\s*(?:do|lo)|add\s+kar(?:o|\s*do))$/iu.exec(
      line,
    )?.[1];
  if (put && !OTHER_LIST.test(put.split(/\s+/).at(-1)!))
    return { kind: "add", items: itemsIn(put), list: "", when: "" };
  for (const pattern of HEADED) {
    const hit = pattern.exec(line);
    if (hit) return { kind: "add", items: itemsIn(hit[2]!), list: "", when: hit[1]! };
  }

  if (
    /^(?:mark|tick)\s+(?:off\s+)?(?:it|this one|that one|that)\s*(?:as\s+)?(?:done|off|complete|completed|finished)?$/i.test(
      line,
    ) ||
    /^(?:isko|ise|usko)\s+(?:done|complete|pura|tick)\s+(?:karo|kar do|mark karo)$/i.test(line)
  )
    return { kind: "done", title: "" };

  for (const pattern of DONE) {
    const title = pattern.exec(line)?.[1];
    const task = title ? titleSaid(title, titles) : null;
    if (task) return { kind: "done", title: task };
  }
  const other =
    /^(?:move|put|shift)\s+(.+?)\s+(?:to|on|in|into)\s+(?:my\s+|the\s+)?([\p{L}\p{M}\p{N} _-]{2,30}?)\s+list$/iu.exec(
      line,
    );
  const goes = other && titleSaid(other[1]!, titles);
  if (goes) return { kind: "to-list", title: goes, list: other![2]!.trim() };
  const moved = MOVE_EN.exec(line);
  if (moved) {
    const task = titleSaid(moved[1]!, titles);
    if (task) return { kind: "move", title: task, to: moved[2]! };
  }
  // "bill bharna friday ko kar do": the title stands first, in the words it was written with.
  const low = line.toLowerCase();
  for (const title of [...titles].sort((a, b) => b.length - a.length)) {
    if (title.length < 3 || !low.startsWith(`${title.toLowerCase()} `)) continue;
    const to = MOVE_HI.exec(line.slice(title.length).trim())?.[1];
    if (to) return { kind: "move", title, to };
  }
  return null;
}
