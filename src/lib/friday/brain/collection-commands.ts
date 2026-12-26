/**
 * FRIDAY · what the owner says about his collections, as one command
 *
 * English, Hinglish and Hindi, in chat and by voice. Pure: it reads the line and the names that exist, nothing else. The
 * word collection is an everyday word ("tax collection", "a collection of jokes"), so a line is only read as a command
 * when it names a collection of his, or orders one to be made, listed or explained.
 */
import { saysName } from "./section-managers";
import { soundOf } from "./tool-manager";

export type CollectionNamed = { id: string; name: string };
export type CollectionTargetWord = {
  kind: "chat" | "agent" | "skill" | "workflow" | "project";
  /** As he said it; "" for the chat and for "this project". */
  name: string;
};
export type CollectionCommand =
  | { op: "list" | "help" | "starters" | "refresh-all" }
  | { op: "create"; name: string; sources: string[]; private?: boolean }
  | { op: "restore"; name: string }
  /** He named one that does not exist. */
  | { op: "unknown"; name: string }
  | { op: "ask"; id: string; question: string }
  /** Asked of all of them. */
  | { op: "ask-all"; question: string }
  | { op: "show" | "refresh" | "remove" | "find" | "open"; id: string }
  | { op: "rename"; id: string; name: string }
  | { op: "add" | "drop"; id: string; what: string[] }
  | { op: "mark"; id: string; private: boolean; what?: string }
  | { op: "give" | "take"; id: string; to: CollectionTargetWord };

const WORD = "(?:collections?|कलेक्शन(?:्स|स|ों)?|कलेक्शंस|संग्रह(?:ों)?)";
/** The word itself: the first look before anything is loaded. */
export const COLLECTION_WORDS = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}_])${WORD}(?![\\p{L}\\p{M}\\p{N}_])`,
  "iu",
);

const POLITE =
  /^(?:\s*(?:hey|ok(?:ay)?|friday|फ्राइडे|please|plz|can you|could you|would you|will you|zara|ज़रा|जरा)[\s,]+)+/iu;
const ARTICLE = /^(?:the|my|our|this|that|a|an|mer[aei]|apn[aei]|is|us|मेर[ाेी]|अपन[ाेी]|इस|उस)$/iu;
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFC")
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const FILLER = new Set(["and", "aur", "और", "n", "of", "the"]);
const unquote = (text: string) =>
  text
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .replace(/[\s.,!?।]+$/u, "")
    .trim();

/** The one collection a few words stand for: its whole name, or words only its name has. */
export function resolveCollection<T extends CollectionNamed>(
  said: string,
  items: readonly T[],
): T | null {
  const want = wordsOf(said).filter((word) => !ARTICLE.test(word));
  if (!want.length) return null;
  const key = want.join(" ");
  const exact = items.find((row) => wordsOf(row.name).join(" ") === key);
  if (exact) return exact;
  const meaning = want.filter((word) => !FILLER.has(word));
  if (!meaning.length) return null;
  const alike = (a: string, b: string) =>
    a === b || (a.length > 3 && b.length > 3 && (`${a}s` === b || `${b}s` === a));
  const holds = items.filter((row) => {
    const own = wordsOf(row.name);
    return meaning.every((word) => own.some((mine) => alike(mine, word)));
  });
  if (holds.length === 1) return holds[0]!;
  if (/[\u0900-\u097F]/.test(said)) {
    const sound = soundOf(said);
    const heard = sound.length >= 3 ? items.filter((row) => soundOf(row.name) === sound) : [];
    if (heard.length === 1) return heard[0]!;
  }
  return null;
}

/** Where the name stood in what `namedIn` gives back. */
const HERE = "⟦⟧";
type Found<T> = { item: T | null; said: string; rest: string };

/**
 * The item a line names beside a word ("the Home papers collection", "project Labour app"), and the line with that name
 * cut out and marked.
 */
export function namedIn<T extends CollectionNamed>(
  line: string,
  items: readonly T[],
  said = WORD,
): Found<T> | null {
  const word = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${said}(?![\\p{L}\\p{M}\\p{N}_])`, "giu");
  let miss: Found<T> | null = null;
  for (const hit of line.matchAll(word)) {
    const before = line.slice(0, hit.index);
    const after = line.slice(hit.index + hit[0].length);
    const back = [...before.matchAll(/\S+/gu)].slice(-7);
    for (let at = 0; at < back.length; at += 1) {
      const from = back[at]!.index;
      const item = resolveCollection(before.slice(from), items);
      if (item)
        return {
          item,
          said: item.name,
          rest: `${cutArticle(before.slice(0, from))} ${HERE} ${after}`,
        };
    }
    const next = after.match(/^\s+(?:(?:called|named|naam|नाम)\s+)?/iu)?.[0].length ?? 0;
    const ahead = [...after.slice(next).matchAll(/\S+/gu)].slice(0, 7);
    for (let at = ahead.length - 1; at >= 0; at -= 1) {
      const to = next + ahead[at]!.index + ahead[at]![0].length;
      const said = after.slice(next, to);
      const item = resolveCollection(said, items);
      // After the word only a whole name counts: "collection of bills" is not the name of one.
      if (item && wordsOf(said).join(" ") === wordsOf(item.name).join(" "))
        return { item, said: item.name, rest: `${cutArticle(before)} ${HERE} ${after.slice(to)}` };
    }
    const near = back.slice(-3).filter((row) => !ARTICLE.test(row[0]));
    miss ??= {
      item: null,
      said: near.map((row) => row[0]).join(" "),
      rest: `${before} ${HERE} ${after}`,
    };
  }
  return miss;
}
const cutArticle = (text: string) =>
  text.replace(/(?:^|\s)(?:the|my|our|mer[aei]|apn[aei]|मेर[ाेी]|अपन[ाेी])\s*$/iu, "");

/** Places in a line: paths with a drive or from the root, addresses, and quoted names. */
export function placesIn(text: string): { places: string[]; rest: string } {
  const places: string[] = [];
  const rest = text.replace(
    /"([^"]+)"|“([^”]+)”|'([^']{3,})'|(https?:\/\/[^\s"'<>]+)|(?<![\p{L}\p{M}\p{N}_.-])((?:[a-z]:[\\/]|~[\\/]|\\\\|\/(?=[^\s/]+\/?))[^\s,;"“”]*(?: (?![^\s]*[\\/]?(?:to|ko|in|me|mein|se|from|and|aur|में|को|से|और)(?:\s|$))[^\s,;"“”]*[\\/.][^\s,;"“”]*)*)/giu,
    (_all, a?: string, b?: string, c?: string, url?: string, path?: string) => {
      const found = (a ?? b ?? c ?? url ?? path ?? "").replace(/[.,;!?।)]+$/u, "").trim();
      if (found) places.push(found);
      return " ";
    },
  );
  return { places, rest: rest.replace(/\s+/g, " ").trim() };
}

const TO_KIND: [CollectionTargetWord["kind"], RegExp][] = [
  ["agent", /\bagents?\b|एजेंट|एजेन्ट/iu],
  ["skill", /\bskills?\b|स्किल/iu],
  ["workflow", /\bwork ?flows?\b|वर्कफ़्लो|वर्कफ्लो/iu],
  ["project", /\bprojects?\b|प्रोजेक्ट/iu],
  [
    "chat",
    /\b(?:chats?|conversations?|yourself|every (?:question|chat)|auto(?: mode)?|voice)\b|चैट/iu,
  ],
];
/** "the Research agent", "chat", "Labour app project ko". */
export function targetIn(text: string): CollectionTargetWord | null {
  for (const [kind, word] of TO_KIND) {
    const hit = text.match(word);
    if (!hit) continue;
    if (kind === "chat") return { kind, name: "" };
    const before = unquote(
      text
        .slice(0, hit.index)
        .replace(/^.*;/u, "")
        .replace(/^\s*(?:wapas|vapas|वापस)\s+(?:le\s+lo|lo|ले\s+लो|लो)\s+/iu, " ")
        .replace(/^.*(?:^|\s)(?:to|for|from|in|with|se|ko|में|को|से)\s+(?=\S)/iu, "")
        .replace(/(?:^|\s)(?:the|my|this|active|current|is|apne|इस|मेरे)(?=\s|$)/giu, " "),
    );
    const after = unquote(
      text
        .slice(hit.index! + hit[0].length)
        .replace(/^\s*(?:called|named)\s+/iu, "")
        .replace(
          /(?:^|\s)(?:ko|se|ke liye|do|de do|dena|hatao|wapas|lo|le lo|को|से|दो|दे दो|हटाओ|वापस|लो).*$/iu,
          "",
        ),
    );
    return { kind, name: before || after };
  }
  return null;
}

const has = (text: string, ...patterns: RegExp[]) => patterns.some((pattern) => pattern.test(text));
const NOT = /\b(?:don'?t|do not|never|mat|nahi|nahin)\b|(?:^|\s)(?:मत|नहीं)(?=\s|$)/iu;
const HOW = /^(?:how (?:do|can|to|does)|kaise|कैसे)\b|\bkaise\s+(?:kar|bana|dal|dete|hot)|कैसे/iu;

/** The owner's line as one command about his collections, or null when it is not about them. */
export function parseCollectionCommand(
  prompt: string,
  items: readonly CollectionNamed[],
  removed: readonly CollectionNamed[] = [],
): CollectionCommand | null {
  const line = String(prompt ?? "")
    .replace(/\s+/g, " ")
    .trim()
    // The Ask box of a page names the page in front of the line.
    .replace(/^(?:library|folders)\s*:\s*/iu, "")
    .replace(POLITE, "")
    .trim();
  if (!line || line.length > 1200) return null;
  if (!COLLECTION_WORDS.test(line)) return namedOnly(line, items);
  const plain = line.replace(/[?.!।]+$/u, "").trim();

  // Made, brought back, listed, explained: no existing one has to be named.
  if (
    has(
      plain,
      /^(?:what (?:is|are)|explain|how do|how does|tell me about)\s+(?:a |an |the |my |library )?(?:collections?|collections? work)(?: (?:work|for|in (?:friday|the library|library)))?$/iu,
      /^collections?\s+(?:kya|kaise)\s+(?:hai|hain|hot[aei](?: hai| hain)?|kaam (?:kart[aei]|karte) (?:hai|hain))$/iu,
      new RegExp(`^${WORD}\\s+(?:क्या|कैसे)\\s+(?:है|हैं|होत[ाेी]|काम करत[ाेी]).*$`, "iu"),
      /^how (?:do|can) i (?:make|create|use|give|share) (?:a |my |the )?collections?.*$/iu,
      /^collection (?:kaise|कैसे) (?:bana|de|use).*$/iu,
    )
  )
    return { op: "help" };
  if (
    has(
      plain,
      /\b(?:ready|ready-made|starter|built-?in|template|suggested)\b.*\bcollections?\b|\bcollections? (?:templates?|starters?|ideas?)\b|\b(?:taiyar|bane banaye) collections?\b|(?:तैयार|बने बनाए) (?:कलेक्शन|संग्रह)/iu,
    ) &&
    !/\bcalled|named|naam\b/iu.test(plain)
  )
    return { op: "starters" };

  const back = plain.match(
    new RegExp(
      `^(?:bring|get|give me|restore|undelete)\\s+(?:back\\s+)?(?:the |my )?(.+?)\\s+${WORD}(?:\\s+back)?$|^(.+?)\\s+${WORD}\\s+(?:ko\\s+|को\\s+)?(?:wapas|vapas|वापस)\\s+(?:lao|la do|le aao|chahiye|लाओ|ला दो|ले आओ|चाहिए)$`,
      "iu",
    ),
  );
  if (back && (/\b(?:back|restore|undelete)\b/iu.test(plain) || back[2])) {
    const name = unquote(back[1] ?? back[2] ?? "");
    const gone = resolveCollection(name, removed);
    if (gone) return { op: "restore", name: gone.id };
    if (!resolveCollection(name, items)) return { op: "restore", name };
  }

  const made = createIn(plain);
  if (made) return made;

  const found = namedIn(line, items);
  if (!found?.item) {
    if (
      has(
        plain,
        new RegExp(
          `^(?:(?:what|which|show(?: me)?|list|see|tell me|open|how many|all)\\s+)?(?:all\\s+)?(?:are\\s+)?(?:the |my |your |of my |me |mere |meri |sab(?:hi)? |मेरे |सभी |सारे )*${WORD}(?:\\s+(?:do i have|do you have|have i got|are there|i have|i made|dikhao|batao|dikha do|kya hain|kya kya hain|kaun ?se hain|kitne hain|hain|list|दिखाओ|बताओ|दिखा दो|कौन से हैं|कितने हैं|हैं|क्या हैं))*$`,
          "iu",
        ),
        new RegExp(
          `^(?:kitne|kaun ?se|kaun kaun se|कितने|कौन से|कौन कौन से)\\s+${WORD}(?:\\s+(?:hain|hai|mere paas hain|हैं|है))?$`,
          "iu",
        ),
        new RegExp(`^(?:mere paas|मेरे पास)\\s+.*${WORD}.*(?:hain|hai|हैं|है)$`, "iu"),
      )
    )
      return { op: "list" };
    if (
      has(
        plain,
        /^(?:refresh|update|reload|re-?read)\s+(?:all\s+)?(?:the |my )*collections$/iu,
        /^(?:sab(?:hi)?|saare)\s+collections?\s+(?:refresh|update|dobara).*$/iu,
      )
    )
      return { op: "refresh-all" };
    const wide =
      plain.match(
        /^(?:search|look (?:in|through)|check|ask|go through)\s+(?:in\s+)?(?:all\s+)?(?:of\s+)?(?:my|the)\s+collections\s*[,:]?\s+(?:for\s+|about\s+)?(?:the\s+)?(.+)$/iu,
      ) ??
      plain.match(
        /^(?:mere|sab(?:hi)?|saare|मेरे|सभी|सारे)\s+(?:collections?|कलेक्शन(?:्स|स|ों)?|संग्रह)\s+(?:me|mein|se|में|से)\s+(?:batao\s+|dekho\s+|बताओ\s+)?(.+?)(?:\s+(?:dhundo|dhoondo|khojo|dekho|batao|ढूंढो|ढूँढो|खोजो|देखो|बताओ))?$/iu,
      );
    if (wide && !/^(?:kya|क्या)\s+(?:hai|hain|है|हैं)$/iu.test(wide[1]!))
      return { op: "ask-all", question: unquote(wide[1]!) };
    const said = unquote(found?.said ?? "");
    // An order with the word right after a name he gave: say that there is no such collection, do not guess.
    if (
      said &&
      !HOW.test(plain) &&
      /^(?:ask|add|delete|remove|rename|give|open|refresh|search|show|make|mark|take|use)\b/iu.test(
        plain,
      ) &&
      /(?:^|\s)(?:my|the|to|from|in|mere|meri)\s/iu.test(plain) &&
      new RegExp(`(?:my|the|mere|meri|to|from|in)\\s+(?:\\S+\\s+){1,3}${WORD}`, "iu").test(plain) &&
      !/\b(?:of|garbage|tax|debt|stamp|coin|music|art|data|toll|waste|photo)\s+collections?\b|collections?\s+of\b/iu.test(
        plain,
      )
    )
      return {
        op: "unknown",
        name: said.replace(
          /^(?:.*\s)?(?:to|from|in|the|my|ask|add|open|show|delete|remove|rename|give)\s+/iu,
          "",
        ),
      };
    // "Mere kagaz wale collection me …": a name of his, and a question or an order after it.
    const hindi = new RegExp(
      `^(?:mere|meri|apne|मेरे|मेरी|अपने)\\s+(.{2,40}?)\\s+(?:wal[aei]\\s+|वाल[ाेी]\\s+)?${WORD}\\s+(?:me|mein|se|ko|में|से|को)\\s+\\S`,
      "iu",
    ).exec(plain);
    if (hindi && !/^(?:sab|sabhi|saare|सभी|सारे|सब)$/iu.test(hindi[1]!))
      return { op: "unknown", name: unquote(hindi[1]!) };
    return null;
  }

  const { id } = found.item;
  const rest = found.rest.replace(/\s+/g, " ").trim();
  const bare = rest
    .replace(HERE, " ")
    .replace(/[?.!।]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    NOT.test(bare) &&
    !/\bnot (?:private|local)\b|private (?:mat|nahi)/iu.test(bare) &&
    !/\?$/.test(line)
  ) {
    // "Don't use it in chat" is taking it back; any other refusal changes nothing.
    const to = /\b(?:use|give|do|dena|istemal)\b/iu.test(bare) ? targetIn(bare) : null;
    return to ? { op: "take", id, to } : { op: "ask", id, question: bare };
  }

  const renamed =
    rest.match(/^rename\s+⟦⟧\s+(?:to|as|into)\s+(.+)$/iu) ??
    rest.match(/^(?:change|set)\s+(?:the )?name of\s+⟦⟧\s+to\s+(.+)$/iu) ??
    rest.match(/^⟦⟧\s+ka\s+(?:naya\s+)?naam\s+(.+?)\s+(?:rakho|rakh do|kar do|karo|badlo)$/iu) ??
    rest.match(/^⟦⟧\s+का\s+(?:नया\s+)?नाम\s+(.+?)\s+(?:रखो|रख दो|कर दो|करो)$/u);
  if (renamed) return { op: "rename", id, name: unquote(renamed[1]!) };

  const mark = rest.match(
    /\b(?:not private|public|unprivate|not local)\b|\bprivate\b|\bon this pc only\b|\blocal only\b|(?:^|\s)(?:प्राइवेट|निजी)(?=\s|$)|\bsirf is pc\b/iu,
  );
  if (
    mark &&
    has(
      rest,
      /\b(?:make|mark|keep|set|karo|kar do|rakho|rakh do|banao|hatao)\b|(?:करो|कर दो|रखो|रख दो|बनाओ|हटाओ)/iu,
    )
  ) {
    const off = /not private|public|unprivate|not local|\bhatao\b|हटाओ|\bmat\b/iu.test(rest);
    const what = rest.match(/^(?:make|mark|keep|set)\s+(.+?)\s+(?:in|of|from)\s+⟦⟧/iu)?.[1];
    return { op: "mark", id, private: !off, ...(what ? { what: unquote(what) } : {}) };
  }

  if (
    has(
      rest,
      /^(?:refresh|update|reload|re-?read|re-?index|sync)\s+⟦⟧$/iu,
      /^read\s+⟦⟧\s+again$/iu,
      /^⟦⟧\s+(?:ko\s+)?(?:refresh|update|reload|dobara padho|phir se padho|fir se padho|taaza karo)(?:\s+(?:karo|kar do|kar))?$/iu,
      /^⟦⟧\s+(?:को\s+)?(?:रिफ्रेश|अपडेट|दोबारा पढ़ो|दोबारा पढ़ो|फिर से पढ़ो|फिर से पढ़ो)(?:\s+(?:करो|कर दो))?$/u,
    )
  )
    return { op: "refresh", id };

  if (
    has(
      rest,
      /^(?:find|look for|search|suggest)\s+(?:me\s+)?(?:some\s+|more\s+|the\s+)?(?:files?|papers?|documents?)\s+(?:for|that fit|that belong (?:in|to))\s+⟦⟧$/iu,
      /^⟦⟧\s+ke liye\s+(?:files?|kagaz|papers?|documents?)\s+(?:dhundo|dhoondo|khojo|dhund do)$/iu,
      /^⟦⟧\s+के लिए\s+(?:फ़ाइलें|फाइलें|फ़ाइल|फाइल|कागज़|कागज)\s+(?:ढूंढो|ढूँढो|खोजो)$/u,
    )
  )
    return { op: "find", id };

  // Given and taken back.
  const to = targetIn(
    rest
      .replace(HERE, " ; ")
      .replace(/^.*\b(?:from|to)\b(?=.*(?:chat|agent|skill|workflow|project))/iu, ""),
  );
  if (to) {
    const takes = has(
      rest,
      /^(?:take|stop|remove|detach|disconnect|unlink)\b.*⟦⟧.*\b(?:back|from|to|in|for|with)\b/iu,
      /⟦⟧.*\b(?:se\s+(?:hatao|hata do|wapas|le lo)|wapas\s+(?:lo|le lo))\b/iu,
      /⟦⟧.*(?:से\s+(?:हटाओ|हटा दो|वापस)|वापस\s+(?:लो|ले लो))/u,
    );
    if (takes) return { op: "take", id, to };
    if (
      has(
        rest,
        /^(?:give|attach|connect|assign|link|share|hand|use|let)\b.*⟦⟧/iu,
        /⟦⟧.*\b(?:ko\s+(?:de do|do|dedo|dena)|me(?:in)?\s+(?:use|istemal)(?:\s+karo)?|ke saath jodo|se jodo)\b/iu,
        /⟦⟧.*(?:को\s+(?:दे दो|दो|देना)|में\s+(?:इस्तेमाल|यूज़)(?:\s+करो)?|से\s+जोड़ो)/u,
        /^let\b.*\buse\s+⟦⟧/iu,
      )
    )
      return { op: "give", id, to };
  }

  // Something put in or taken out.
  const put =
    rest.match(/^(?:add|put|save|include|drop|insert)\s+(.+?)\s+(?:to|in|into|inside)\s+⟦⟧$/iu) ??
    rest.match(
      /^(.+?)\s+ko\s+⟦⟧\s+(?:me|mein|main|mai)\s+(?:daalo|dalo|daal do|dal do|add|add karo|jodo|jod do|rakho|rakh do)$/iu,
    ) ??
    rest.match(
      /^⟦⟧\s+(?:me|mein|main|mai)\s+(.+?)\s+(?:daalo|dalo|daal do|dal do|add karo|add kar do|jodo|jod do|rakho|rakh do)$/iu,
    ) ??
    rest.match(/^(.+?)\s+को\s+⟦⟧\s+में\s+(?:डालो|डाल दो|जोड़ो|जोड़ो|जोड़ दो|रखो|रख दो|ऐड करो)$/u) ??
    rest.match(/^⟦⟧\s+में\s+(.+?)\s+(?:डालो|डाल दो|जोड़ो|जोड़ो|जोड़ दो|रखो|रख दो|ऐड करो)$/u);
  if (put) return { op: "add", id, what: listed(put[1]!) };
  const out =
    rest.match(/^(?:remove|delete|drop|take)\s+(.+?)\s+(?:from|out of)\s+⟦⟧$/iu) ??
    rest.match(/^⟦⟧\s+se\s+(.+?)\s+(?:hatao|hata do|nikalo|nikal do)$/iu) ??
    rest.match(/^(.+?)\s+ko\s+⟦⟧\s+se\s+(?:hatao|hata do|nikalo|nikal do)$/iu) ??
    rest.match(/^⟦⟧\s+से\s+(.+?)\s+(?:हटाओ|हटा दो|निकालो|निकाल दो)$/u);
  if (out) return { op: "drop", id, what: listed(out[1]!) };

  if (
    has(
      rest,
      /^(?:delete|remove|discard|erase|get rid of)\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:ko\s+)?(?:delete|remove|hatao|hata do|mita do|mitao)(?:\s+(?:karo|kar do))?$/iu,
      /^⟦⟧\s+(?:को\s+)?(?:हटाओ|हटा दो|मिटाओ|मिटा दो|डिलीट(?:\s+(?:करो|कर दो))?)$/u,
    )
  )
    return { op: "remove", id };
  if (has(rest, /^(?:open|go to)\s+⟦⟧$/iu, /^⟦⟧\s+(?:kholo|khol do|खोलो|खोल दो)$/iu))
    return { op: "open", id };
  if (
    !bare ||
    has(
      rest,
      /^(?:what(?:'s| is| are| all is| do you have)?(?: there)? (?:in|inside)|show(?: me)?(?: what is in)?|describe|list|tell me about|what does|who (?:has|uses|can use))\s+⟦⟧(?:\s+(?:hold|contain|have|has|about))?[\s?]*$/iu,
      /^(?:what|which)\s+(?:files?|papers?|documents?)\s+(?:are in|(?:does|do)(?:\s+the)?)\s+⟦⟧(?:\s+(?:have|hold|contain))?[\s?]*$/iu,
      /^⟦⟧\s+(?:me|mein|main|mai)\s+(?:kya|kya kya|kaun ?si files?|kitni files?)\s+(?:hai|hain|rakha hai)[\s?]*$/iu,
      /^⟦⟧\s+(?:dikhao|dikha do|ke bare me batao|ke baare mein batao)$/iu,
      /^⟦⟧\s+(?:में\s+(?:क्या|क्या क्या|कौन सी फ़ाइलें|कौन सी फाइलें)\s+(?:है|हैं)|दिखाओ|दिखा दो|के बारे में बताओ)[\s?]*$/u,
    )
  )
    return { op: "show", id };

  const question = questionIn(rest);
  return question ? { op: "ask", id, question } : { op: "show", id };
}

/**
 * "What does House papers say about the warranty", "House papers me bijli ka bill kitna hai", "add bill.pdf to House
 * papers": the whole name of one of his collections, without the word.
 */
function namedOnly(line: string, items: readonly CollectionNamed[]): CollectionCommand | null {
  const plain = line.replace(/[?.!।\s]+$/u, "");
  const whole = (said: string) => {
    const key = wordsOf(said)
      .filter((word) => !ARTICLE.test(word))
      .join(" ");
    return key ? items.find((row) => wordsOf(row.name).join(" ") === key) : undefined;
  };
  const says =
    /^what (?:do|does) (.{2,80}?) (?:say|says|tell(?: me| us)?) (?:about|on|of) (.+)$/iu.exec(
      plain,
    );
  const said = says && whole(says[1]!);
  if (said) return { op: "ask", id: said.id, question: says[2]! };
  const put = /^(?:add|put) (.+) (?:to|in|into) (.{2,80})$/iu.exec(plain);
  const into = put && whole(put[2]!);
  if (into) return { op: "add", id: into.id, what: listed(put[1]!) };
  // "House papers ko refresh karo", "use House papers in chat": as if the word stood beside the name.
  for (const row of items) {
    if (!saysName(plain, row.name)) continue;
    const at = plain.toLowerCase().indexOf(row.name.toLowerCase());
    if (at < 0) continue;
    const end = at + row.name.length;
    const read = parseCollectionCommand(
      `${plain.slice(0, end)} collection${plain.slice(end)}`,
      items,
    );
    if (read && !["ask", "show", "unknown", "create", "list"].includes(read.op)) return read;
    if (
      read?.op === "show" &&
      /^(?:what(?:'s| is| are)?(?: there)? (?:in|inside)|show(?: me)?|open)\s|(?:me|mein|में)\s+(?:kya|क्या)|(?:dikhao|kholo|दिखाओ|खोलो)$/iu.test(
        plain,
      )
    )
      return read;
  }
  const low = plain.toLowerCase();
  for (const row of items) {
    const name = row.name.toLowerCase();
    const lead = /^(?:according to|as per|mere|meri|मेरे|मेरी)\s+/iu.exec(low)?.[0].length ?? 0;
    if (name.length < 3 || !low.startsWith(name, lead)) continue;
    const rest = plain.slice(lead + name.length);
    const asks = /^(?:\s*,)?\s+(?:(?:me|mein|se|ke his[ae]+b se|में|से|के हिसाब से)\s+)?(.{3,})$/iu.exec(
      rest,
    );
    // "Bills kab bharna hai" is about bills; "Bills me …" and "according to Bills …" look into it.
    if (
      asks &&
      (/^(?:according|as per)/iu.test(low) ||
        /^\s+(?:me|mein|में|ke his)/iu.test(rest) ||
        (saysName(row.name, row.name) &&
          /^\s+(?:se|से)\s.*(?:batao|poocho|pucho|dhundo|बताओ|पूछो|ढूंढो)$/iu.test(rest)))
    )
      return { op: "ask", id: row.id, question: asks[1]! };
  }
  return null;
}

/** "D:\a and D:\b", "bill.pdf, note.txt". */
function listed(text: string): string[] {
  const { places, rest } = placesIn(text);
  if (places.length) return places;
  return rest
    .replace(/^(?:the |my )?(?:files?|folders?|page|website)\s+/iu, "")
    .replace(/^(?:the|my|mere|mera)\s+(?=\S+(?:\s\S+)?\s+(?:folder|directory)$)/iu, "")
    .replace(/\s+(?:folder|directory)$/iu, "")
    .split(/\s*,\s*|\s+(?:and|aur|और)\s+/iu)
    .map(unquote)
    .filter(Boolean);
}

/** What is asked of it, without the words that only say where to look. */
function questionIn(rest: string): string {
  return unquoteQuestion(
    rest
      .replace(
        /^(?:ask|search|check|look in|look into|look up in|use|query|from|in|using|with|according to|based on|as per)\s+⟦⟧(?:\s*[,:-])?\s*(?:and\s+(?:tell me|find|answer)\s+)?(?:(?:for|about|to find)\s+)?/iu,
        "",
      )
      .replace(
        /^⟦⟧\s+(?:se|me|mein|main|mai|ke hisab se|ke hisaab se|से|में|के हिसाब से)\s+(?:(?:poocho|pucho|puchho|batao|dekho|dekh ke batao|dekhkar batao|dhundo|dhoondo|khojo|पूछो|बताओ|देखो|देखकर बताओ|ढूंढो|खोजो)\s*(?:ki|कि)?\s*)?/iu,
        "",
      )
      .replace(/\s+(?:in|from|using|inside|with|according to|based on)\s+⟦⟧(?=[\s?.!]*$)/iu, " ")
      .replace(/⟦⟧\s*(?:se|me|mein|से|में)?/giu, " ")
      .replace(/^\s*(?:find|search(?: for)?|look for)\s+(?=\S)/iu, ""),
  );
}
const unquoteQuestion = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["“”]+|["“”]+$/g, "")
    .replace(/^[,:-]\s*/, "")
    .trim();

function createIn(plain: string): CollectionCommand | null {
  const filled = plain.match(
    new RegExp(
      `^(?:create|make|start|set up|build)\\s+(?:me\\s+)?(?:a|an|one|the)?\\s*(?:new\\s+)?(private\\s+)?(?:library\\s+)?${WORD}\\s+(?:of|from|out of|with)\\s+(.+?)\\s+(?:called|named|and (?:call|name) it)\\s+(.+)$`,
      "iu",
    ),
  );
  if (filled)
    return {
      op: "create",
      name: unquote(filled[3]!).slice(0, 80),
      sources: listed(filled[2]!),
      ...(filled[1] ? { private: true } : {}),
    };
  const order = plain.match(
    new RegExp(
      `^(?:create|make|start|set up|add|build|i want)\\s+(?:me\\s+)?(?:a|an|one|the)?\\s*(new\\s+)?(private\\s+)?(?:library\\s+)?${WORD}\\s+(called|named|with the name|for|about)\\s+(.+)$`,
      "iu",
    ),
  );
  if (order) return createdAs(order[4]!, Boolean(order[2]));
  const quoted = plain.match(
    new RegExp(
      `^(?:create|make|start|set up)\\s+(?:me\\s+)?(?:a|an|the)?\\s*(?:new\\s+)?(private\\s+)?["“'](.+?)["”']\\s+${WORD}(.*)$`,
      "iu",
    ),
  );
  if (quoted) return createdAs(`${quoted[2]}${quoted[3]}`, Boolean(quoted[1]));
  const said =
    plain.match(
      new RegExp(
        `^(.+?)\\s+(?:naam|name)\\s+(?:ka|se)\\s+(?:ek\\s+)?(?:naya\\s+|nayi\\s+)?(private\\s+)?${WORD}\\s+(?:banao|bana do|bana|shuru karo)$`,
        "iu",
      ),
    ) ??
    plain.match(
      new RegExp(
        `^(?:ek\\s+)?(?:naya|nayi|new)\\s+(private\\s+)?${WORD}\\s+(?:banao|bana do|bana)\\s+(.+?)(?:\\s+(?:naam|name)\\s+(?:ka|se))?$`,
        "iu",
      ),
    ) ??
    plain.match(
      new RegExp(
        `^(.+?)\\s+नाम\\s+(?:का|से)\\s+(?:एक\\s+)?(?:नया\\s+)?(प्राइवेट\\s+)?${WORD}\\s+(?:बनाओ|बना दो|बनाएं)$`,
        "u",
      ),
    ) ??
    plain.match(
      new RegExp(
        `^(.+?)\\s+(?:ka|ke liye|का|के लिए)\\s+(?:ek\\s+|एक\\s+)?(?:naya\\s+|नया\\s+)?(private\\s+)?${WORD}\\s+(?:banao|bana do|बनाओ|बना दो)$`,
        "iu",
      ),
    );
  if (!said) return null;
  const [first, second] = [said[1] ?? "", said[2] ?? ""];
  const name = /^(?:private|प्राइवेट)?\s*$/iu.test(first) ? second : first;
  return createdAs(name, /private|प्राइवेट/iu.test(`${first} ${second}`) && name !== "private");
}

/** "Bills with D:\Bills and https://…" is a name and what goes in. */
function createdAs(text: string, mark: boolean): CollectionCommand | null {
  const { places, rest } = placesIn(text.replace(/^["“'](.+?)["”']/u, "$1"));
  const from =
    rest.match(
      /^(.+?)\s+(?:with|from|using|and (?:add|put)|containing|jisme|jismein|जिसमें)\b/iu,
    )?.[1] ?? rest;
  const filled =
    /\s(?:with|from)\s+((?:(?:my|the)\s+)?.+?\s+(?:folder|directory)|\S+\.\w{1,6})$/iu.exec(
      rest,
    )?.[1];
  if (filled && !places.length) places.push(...listed(filled));
  const name = unquote(from.replace(/\s+(?:with|from|and|aur|jisme|in it)$/iu, "")).slice(0, 80);
  return name ? { op: "create", name, sources: places, ...(mark ? { private: true } : {}) } : null;
}
