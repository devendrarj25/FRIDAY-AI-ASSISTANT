/**
 * FRIDAY · what the talk is about right now
 *
 * "PDF Studio kya karta hai" and then "usko band karo"; "kaunsa plugin mail ke liye hai" and then "dusra wala chalu karo";
 * "make a collection called Bills" and then "isme data folder add karo". The managers of every kind and section say what
 * their answer named; the next lines may point at it. Here the pointing words become the name, so each grammar reads the
 * line it always read. Nothing is guessed: with several named and none picked, FRIDAY asks which one.
 *
 * Kept in memory only, for the next few turns.
 */
import { NAMED_KIND } from "./owner-line";
import type { ToolManagementResult } from "./tool-manager";

/** One thing an answer named: what it is ("tool", "pack") and its name. */
export type NamedThing = {
  one: string;
  name: string;
  /** How a line says it, when "<name> <one>" is not it ("rule 5", the words of a to-do). */
  say?: string;
};

const KEEP_MS = 10 * 60_000;
/** Turns about something else that an item stays pointed at. */
const KEEP_TURNS = 2;
const MOST = 12;
let focus: { items: NamedThing[]; at: number; turns: number } | null = null;

/** One turn went by. */
export function talkGoesOn(now = Date.now()): void {
  if (!focus) return;
  focus.turns += 1;
  if (focus.turns > KEEP_TURNS || now - focus.at > KEEP_MS) focus = null;
}

export function talkAbout(items: readonly NamedThing[], now = Date.now()): void {
  if (items.length) focus = { items: items.slice(0, MOST), at: now, turns: 0 };
}

export const resetTalk = (): void => void (focus = null);

/** Addresses of one thing on a page, and what it is called there. */
const PLACES: readonly [RegExp, string][] = [
  [/^\/(tool|skill|plugin|agent|workflow|module)s\?(?:.*&)?(?:item|tool)=/, "$1"],
  [/[?&]pack=/, "pack"],
  [/[?&]prompt=/, "prompt"],
  [/^\/library\?section=collections&item=/, "collection"],
  [/^\/projects\?(?:.*&)?item=/, "project"],
  [/^\/automations\?(?:.*&)?item=/, "automation"],
];

/** What an answer named: what its manager said, else the things its buttons open. */
export function namedIn(result: Pick<ToolManagementResult, "named" | "links">): NamedThing[] {
  if (result.named) return result.named;
  return (result.links ?? []).flatMap(({ label, route }) => {
    const place = PLACES.find(([address]) => address.test(route));
    const name = /^Open (.+)$/.exec(label)?.[1];
    if (!place || !name) return [];
    const one = place[1] === "$1" ? place[0].exec(route)![1]! : place[1];
    return [{ one, name }];
  });
}

const sayOf = ({ one, name, say }: NamedThing): string =>
  say ?? (new RegExp(`(?:^|\\s)${one}$`, "i").test(name) ? name : `${name} ${one}`);

/* ------------------------------------------------------------ the pointing words */

const re = (source: string) => new RegExp(source, "iu");
/** A word ends here, in any script. */
const E = "(?![\\p{L}\\p{M}\\p{N}_])";
const B = "(?<![\\p{L}\\p{M}\\p{N}_])";
const HI_IT =
  "(?:usko|isko|unko|inko|use|ise|usse|isse|unhe|inhe|wo|woh|ye|yeh|उसको|इसको|उनको|इनको|उसे|इसे|वो|वह|ये|यह)";
/** What may be asked of a thing that was named: anything else after "ise" is about something else. */
const VERBS =
  "(?:band|chalu|shuru|on|off|start|stop|pause|resume|delete|remove|test|run|open|export|copy|duplicate|update|check|use|edit|fix|theek|thik|hata|hatao|chala|chalao|khol|kholo|dikhao|dikha|batao|bata|rok|roko|badlo|badal|roz|har|kab|kyun|kyu|kaise|kal|parso|aaj|done|cancel|pura|complete|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:som|mangal|budh|guru|shukra|shani|ravi)var|\\d{1,2}(?::\\d{2})?\\s*(?:min(?:ute)?s?|ghant[ae]|baje|am|pm)|kya\\s+kart[aie]|kis\\s+kaam|ke\\s+bare|ke\\s+baare|बंद|चालू|शुरू|डिलीट|हटा|हटाओ|चला|चलाओ|खोल|खोलो|दिखाओ|बताओ|रोको|कब|क्यों|कैसे|रोज़|रोज|हर|कल)";
const AGAIN =
  "(?:(?:wapas|vapas|phir\\s+se|fir\\s+se|dobara|abhi|ab|please|वापस|फिर\\s+से|अभी)\\s+)*";

const POINT_HI = re(
  `^(?:(?:aur|to|arre|ok|haan|friday)[\\s,]+)*${HI_IT}${E}(?:\\s+(?:wal[aie]|वाल[ाीे]))?(?:\\s+(${NAMED_KIND}))?(?:\\s+(?:ko|को))?\\s+${AGAIN}(${VERBS}${E}.*)$`,
);
/** "Is agent ko band karo", "kya wo agent mere files delete karega". */
const THIS_KIND = re(
  `^(kya\\s+|क्या\\s+)?(?:is|us|wo|ye|इस|उस|वो|ये)\\s+(${NAMED_KIND})(?:\\s+(ko|को|me|mein|में|ka|ki|ke|का|की|के|se|से))?\\s+(.+)$`,
);
/** "Will that agent delete my files", "is this pack safe". */
const EN_ASKS = re(
  `^((?:will|would|can|could|does|did|is|was|has)\\s+)(?:this|that)\\s+(${NAMED_KIND})\\s+(.+)$`,
);
const OF_IT = re(`^(?:iska|iski|iske|uska|uski|uske|इसका|इसकी|इसके|उसका|उसकी|उसके)\\s+(.+)$`);
const OF_WHAT = re(
  `^(?:naam|time|samay|schedule|status|haal|code|versions?|purane|history|report|bare|baare|copy|test|नाम|समय|बारे)${E}`,
);
const INSIDE =
  "(?:isme|ismein|usme|usmein|is\\s+me|is\\s+mein|us\\s+me|us\\s+mein|इसमें|इसमे|उसमें|उसमे)";
const IN_IT = re(`^${INSIDE}${E}\\s+(.+)$`);
const IN_IT_LAST = re(`^(.+?)\\s+${INSIDE}(\\s*:.*)?$`);
const EN_IT = "(?:it|this\\s+one|that\\s+one|this|that|them|these|those)";
const TURN = re(
  `^(?:please\\s+)?(?:turn|switch)\\s+${EN_IT}(?:\\s+(${NAMED_KIND}))?\\s+(on|off)(?:\\s+again|\\s+now)?$`,
);
const TURN_SHORT = re(
  `^(on|off)\\s+${EN_IT}$|^(?:put|switch|turn)\\s+(on|off)\\s+${EN_IT}(?:\\s+(${NAMED_KIND}))?(?:\\s+again|\\s+now)?$`,
);
const EN_DO = re(
  `^((?:please\\s+)?(?:enable|disable|start|stop|run|use|delete|remove|open|pause|resume|test|export|copy|duplicate|schedule|unschedule|update|fix|edit|rename|cancel|archive|preview|explain|describe|show(?:\\s+me)?|tell\\s+me\\s+(?:more\\s+)?about|what\\s+does|what\\s+is\\s+in|why\\s+is|is|when\\s+will))\\s+${EN_IT}(?:\\s+(${NAMED_KIND}))?(${E}.*)$`,
);
/** What may follow "run it", "rename it": "open this folder" is about a folder. */
const GOES_ON = re(
  `^\\s*(?:$|(?:every|daily|weekly|at|on|to|for|again|now|please|do|once|first|today|tomorrow|with|too|also|as)${E})`,
);
/** What may follow "is it", "why is it": its state, not the weather. */
const STATE = re(
  `^\\s*(?:still\\s+)?(?:on|off|enabled|disabled|running|safe|broken|run|start)${E}`,
);
const TO_IT = re(
  `^((?:add|put|save)\\s+.+?\\s+(?:to|in|into))\\s+${EN_IT}(?:\\s+(${NAMED_KIND}))?$`,
);
const OTHER_TIME = re(
  `^(?:(?:actually|nahi|no|sorry|arre|achha|accha|ise|isko|usko)[\\s,]+)*((?:(?:subah|shaam|sham|raat|dopahar|सुबह|शाम|रात)\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|baje|बजे))\\s+(?:kar\\s*(?:o|do)|rakh\\s*(?:o|do)|करो|कर\\s*दो|रखो)$`,
);
/** An order with nothing named: only right after the answer that named one thing. */
const BARE = re(
  `^${AGAIN}((?:(?:band|chalu|shuru|on|off|delete|remove|test|run|open|stop|pause|resume|बंद|चालू|शुरू|डिलीट)\\s+(?:kar\\s*(?:o|do|dena)?|karo|करो|कर\\s*दो))|hata\\s*o|hata\\s+do|chala\\s*o|chala\\s+do|khol\\s*o|khol\\s+do|rok\\s*o|rok\\s+do|हटाओ|हटा\\s*दो|चलाओ|चला\\s*दो|खोलो|रोको)(?:\\s+(?:na|yaar|wapas|please|ji|ise|isko|usko|ye|wo|इसे|इसको))*$`,
);

const NUMBERS: readonly [string, number][] = [
  ["first|1st|pehla|pehli|pehle|pahla|pahli|पहला|पहली|पहले", 0],
  ["second|2nd|dusra|dusri|dusre|doosra|doosri|दूसरा|दूसरी|दूसरे", 1],
  ["third|3rd|teesra|teesri|tisra|tisri|तीसरा|तीसरी", 2],
  ["fourth|4th|chautha|chauthi|चौथा|चौथी", 3],
  ["last|aakhri|akhri|akhiri|आखिरी|आख़िरी", -1],
];
const ORDINALS = NUMBERS.map(
  ([words, at]) =>
    [
      re(
        `(?:${B}the\\s+)?${B}(?:${words})\\s+(?:one|wal[aie](?:\\s+${NAMED_KIND})?|वाल[ाीे](?:\\s+${NAMED_KIND})?|${NAMED_KIND})${E}(?:\\s+(?:ko|को)${E})?`,
      ),
      at,
    ] as const,
);
/** "Dusra chalu karo", "second", "दूसरा": the number alone. */
const ALONE = NUMBERS.map(
  ([words, at]) => [re(`^(?:the\\s+)?(?:${words})(?:\\s+${AGAIN}(${VERBS}${E}.*))?$`), at] as const,
);

const singular = (word: string): string => {
  const plain = word.toLowerCase().replace(/\s+/g, "");
  const HINDI: Record<string, string> = {
    टूल: "tool",
    स्किल: "skill",
    प्लगइन: "plugin",
    एजेंट: "agent",
    वर्कफ़्लो: "workflow",
    वर्कफ्लो: "workflow",
    मॉड्यूल: "module",
    ऑटोमेशन: "automation",
    प्रॉम्प्ट: "prompt",
    पैक: "pack",
    कलेक्शन: "collection",
    प्रोजेक्ट: "project",
    नियम: "rule",
    रूल: "rule",
    रिमाइंडर: "reminder",
  };
  return HINDI[plain.normalize("NFC")] ?? plain.replace(/s$/, "");
};
/** "That reminder" is the to-do with a time, "this connector" the channel. */
const SAME: Record<string, string> = { reminder: "task", connector: "channel" };
const kindOf = (word: string) => SAME[singular(word)] ?? singular(word);

/** The name with its kind, once: "the FRIDAY agent", "Downloads cleanup agent". */
const withKind = (name: string, word: string): string =>
  new RegExp(`(?:^|\\s)${singular(word)}(?=\\s|$)`, "iu").test(name)
    ? name
    : `${name} ${singular(word)}`;

export type Meant = { line: string } | { ask: string };

const CHANGES = re(
  `^(?:band|chalu|shuru|on|off|start|stop|pause|resume|delete|remove|hata|hatao|rok|roko|cancel|chala|chalao|बंद|चालू|डिलीट|हटा|हटाओ)${E}`,
);

/** The owner's line with the name in place of the word that points at it, a question back, or null: it points at nothing. */
export function meant(text: string, now = Date.now()): Meant | null {
  const line = String(text ?? "")
    .trim()
    .replace(/[\s.!?।]+$/u, "");
  if (!line || line.length > 200) return null;
  const live = focus && now - focus.at <= KEEP_MS ? focus : null;
  const items = live?.items ?? [];

  // "Dusra wala", "the second one": out of the ones just named.
  if (items.length) {
    const pick = (at: number) => items.at(at);
    for (const [pattern, at] of ORDINALS) {
      const found = pattern.exec(line);
      const item = found && pick(at);
      if (!found || !item) continue;
      const rest = `${line.slice(0, found.index)}${sayOf(item)}${line.slice(found.index + found[0].length)}`;
      return { line: rest === sayOf(item) ? `${rest} kya karta hai` : rest };
    }
    for (const [pattern, at] of items.length > 1 ? ALONE : []) {
      const found = pattern.exec(line);
      const item = found && pick(at);
      if (found && item) return { line: `${sayOf(item)} ${found[1] ?? "kya karta hai"}` };
    }
  }

  /** The one that is meant, a question when it could be several, or null when nothing of that kind was named. */
  const one = (kind?: string): NamedThing | Meant | null => {
    const fits = kind ? items.filter((item) => kindOf(item.one) === kindOf(kind)) : items;
    if (fits.length === 1) return fits[0]!;
    if (!fits.length) return null;
    return {
      ask: `Which one do you mean: ${fits
        .slice(0, 5)
        .map((item) => item.name)
        .join(", ")}${fits.length > 5 ? " or another one" : ""}? Say its name.`,
    };
  };
  const put = (
    kind: string | undefined,
    build: (name: string) => string,
    order = "",
  ): Meant | null => {
    const item = one(kind);
    if (item && "name" in item) return { line: build(sayOf(item)).replace(/\s+/g, " ").trim() };
    if (item) return item;
    // "Wo automation band karo" with none talked about: a name is asked for, never a near one taken. The to-do list
    // knows itself which one was added last.
    return kind && kindOf(kind) !== "task" && CHANGES.test(order)
      ? { ask: `Which ${singular(kind)} do you mean? Say its name.` }
      : null;
  };

  let m = TURN.exec(line);
  if (m) return put(m[1], (name) => `turn ${m![2]} the ${name}`, m[2]);
  m = TURN_SHORT.exec(line);
  if (m) return put(m[3], (name) => `turn ${m![1] ?? m![2]} the ${name}`, "on");
  m = TO_IT.exec(line);
  if (m) return put(m[2], (name) => `${m![1]} ${name}`);
  m = EN_DO.exec(line);
  if (m && (/(?:^|\s)(?:is|will)$/i.test(m[1]!) ? STATE : GOES_ON).test(m[3]!))
    return put(m[2], (name) => `${m![1]} the ${name}${m![3]}`, m[1]!.replace(/^please\s+/i, ""));
  m = IN_IT.exec(line);
  if (m) return put(undefined, (name) => `${name} me ${m![1]}`);
  m = EN_ASKS.exec(line);
  if (m) return put(m[2], (name) => `${m![1]}the ${withKind(name, m![2]!)} ${m![3]}`);
  m = THIS_KIND.exec(line);
  if (m)
    return put(
      m[2],
      (name) => `${m![1] ?? ""}${withKind(name, m![2]!)} ${m![3] ?? ""} ${m![4]}`,
      m[1] ? "" : m[4],
    );
  m = OF_IT.exec(line);
  if (m && OF_WHAT.test(m[1]!)) return put(undefined, (name) => `${name} ka ${m![1]}`);
  m = POINT_HI.exec(line);
  if (m) return put(m[1], (name) => `${name} ${m![2]}`, m[2]);
  m = IN_IT_LAST.exec(line);
  if (m) return put(undefined, (name) => `${name} me ${m![1]}${m![2] ?? ""}`);
  // "Actually 8 baje kar do": another hour for what was just put on a time.
  m = OTHER_TIME.exec(line);
  if (m) {
    const item = one();
    return item && "name" in item && /^(?:agent|workflow)$/.test(item.one)
      ? { line: `${sayOf(item)} ko roz ${m[1]} chalao` }
      : null;
  }
  m = BARE.exec(line);
  if (m && live && live.turns <= 1) return put(undefined, (name) => `${name} ${m![1]}`, m[1]);
  return null;
}
