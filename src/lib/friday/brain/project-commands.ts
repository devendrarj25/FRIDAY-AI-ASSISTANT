/**
 * FRIDAY · what the owner says about his projects, as one command
 *
 * English, Hinglish and Hindi. "Project" is an everyday word, so apart from making and listing, a line is a command only
 * when it names a project that exists. "Project Labour app: write the readme" is work inside a project and is not read
 * here (project-workspace-engine.ts).
 */
import { namedIn, type CollectionNamed } from "./collection-commands";
import { saysName } from "./section-managers";
import type { ProjectKind } from "../project-workspace-logic";

export type ProjectCommand =
  | { op: "list" }
  | { op: "create"; name: string; kind?: ProjectKind }
  | { op: "leave"; id?: string }
  /** The one in use gets another name. */
  | { op: "rename-active"; name: string }
  | { op: "archived" }
  /** An order about a project that does not exist. */
  | { op: "unknown"; name: string }
  | { op: "show" | "use" | "archive" | "unarchive" | "remove"; id: string }
  | { op: "hands-off"; id: string; on: boolean }
  | { op: "rename"; id: string; name: string }
  | { op: "note"; id: string; text: string };

const WORD = "(?:projects?|प्रोजेक्ट(?:्स|स|ों)?|परियोजना)";
const KINDS: [ProjectKind, RegExp][] = [
  ["website", /\b(?:website|web site|site)\b/iu],
  ["python", /\bpython\b/iu],
  ["node", /\bnode(?:\.?js)?\b/iu],
  ["android-apk", /\b(?:android|apk)\b/iu],
  ["windows-exe", /\b(?:windows|exe)\b/iu],
  ["documents", /\b(?:documents?|papers?|notes?)\b/iu],
];
const POLITE =
  /^(?:\s*(?:hey|ok(?:ay)?|friday|फ्राइडे|please|can you|could you|will you|zara|ज़रा|जरा)[\s,]+)+/iu;
const clean = (text: string) =>
  text
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .replace(/[\s.,!?।]+$/u, "")
    .trim();
const has = (text: string, ...patterns: RegExp[]) => patterns.some((pattern) => pattern.test(text));

/** A project by its whole name, however it is written. */
const resolveWhole = (said: string, items: readonly CollectionNamed[]) =>
  items.find((row) => clean(row.name).toLowerCase() === clean(said).toLowerCase());

export function parseProjectCommand(
  prompt: string,
  items: readonly CollectionNamed[],
): ProjectCommand | null {
  const line = String(prompt ?? "")
    .replace(/\s+/g, " ")
    .trim()
    // The Ask box of a page names the page in front of the line.
    .replace(/^(?:library|folders)\s*:\s*/iu, "")
    .replace(POLITE, "");
  // "Add a note to Green Heights: …": the name of a project of his is enough.
  const aside =
    /^(?:(?:add|write|save)\s+)?(?:a\s+)?note\s+(?:to|in|for)\s+(.{2,80}?)\s*[:,-]\s*(.+)$/iu.exec(
      line,
    );
  const noted =
    aside && !new RegExp(WORD, "iu").test(aside[1]!) ? resolveWhole(aside[1]!, items) : null;
  if (noted) return { op: "note", id: noted.id, text: aside![2]!.trim() };
  if (!line || line.length > 1200) return null;
  if (!new RegExp(WORD, "iu").test(line)) {
    // "Switch to Green Heights": as if the word stood beside the name.
    const row = items.find((item) => saysName(line, item.name));
    const at = row ? line.toLowerCase().indexOf(row.name.toLowerCase()) : -1;
    if (!row || at < 0) return null;
    const end = at + row.name.length;
    const read = parseProjectCommand(`${line.slice(0, end)} project${line.slice(end)}`, items);
    return read && "id" in read ? read : null;
  }
  const plain = line.replace(/[?.!।]+$/u, "").trim();

  if (
    has(
      plain,
      /^(?:(?:what|which|show(?: me)?|list|see|how many)\s+)?(?:all\s+)?(?:are\s+)?(?:the |my |mere |sab(?:hi)? |मेरे |सभी )*(?:projects|प्रोजेक्ट(?:्स|स)?)(?:\s+(?:do i have|are there|i have|dikhao|batao|dikha do|kya hain|kaun ?se hain|kitne hain|दिखाओ|बताओ|कौन से हैं|कितने हैं))*$/iu,
      /^(?:mere |apne )?(?:sab(?:hi)?|saare|sare|सब|सारे)\s+(?:projects?|प्रोजेक्ट)\s+(?:dikhao|dikha do|batao|kaun ?se hain|दिखाओ|बताओ)$/iu,
      /^(?:kitne|kaun ?se|कितने|कौन से)\s+(?:projects?|प्रोजेक्ट)(?:\s+(?:hain|hai|हैं|है))?$/iu,
    )
  )
    return { op: "list" };

  if (
    has(
      plain,
      /^(?:which|what) project (?:is (?:active|in use|open|running)|am i (?:in|on|using))(?: now)?$/iu,
      /^(?:abhi )?(?:kaunsa|kaun sa|konsa|kaun ?se) projects? (?:chal raha hai|chalu hai|khula hai|active hai|on hai)$/iu,
      /^(?:अभी )?कौन सा प्रोजेक्ट (?:चल रहा है|चालू है|खुला है)$/u,
    )
  )
    return { op: "list" };
  if (
    has(
      plain,
      /^(?:show(?: me)?|list|which|what)(?: are)?(?: my| the)? archived projects(?: are there)?$/iu,
      /^(?:mere )?archived? (?:kiye hue )?projects? (?:dikhao|batao|kaun ?se hain)$/iu,
    )
  )
    return { op: "archived" };

  const made =
    plain.match(
      /^(?:create|make|start|set up|add)\s+(?:me\s+)?(?:a|an|the)?\s*(?:new\s+)?(.*?)\s*projects?\s+(?:called|named|with the name)\s+(.+)$/iu,
    ) ??
    plain.match(
      /^()(.+?)\s+(?:naam|name)\s+(?:ka|se)\s+(?:ek\s+)?(?:naya\s+)?project\s+(?:banao|bana do|shuru karo)$/iu,
    ) ??
    // "Project banao Dukaan renovation"
    plain.match(
      /^()(?:ek\s+)?(?:naya\s+)?(?:project|प्रोजेक्ट)\s+(?:banao|bana do|shuru karo|बनाओ|बना दो)\s*:?\s+(?!(?:jo|jisme|ke|ki|जो|जिसमें)(?!\p{L}))(\S+(?:\s+\S+){0,4})$/iu,
    ) ??
    // "Naya project Ram Nagar ghar"
    plain.match(
      /^()(?:(?:ek|mera|मेरा|एक)\s+)?(?:naya|new|नया)\s+(?:project|प्रोजेक्ट)\s*:?\s+(?!(?:banao|bana|shuru|chahiye|kaise|kya|for|to|ideas?|idea|me|mein|ke|ka|ki|ko|बनाओ|बना|कैसे|क्या)(?!\p{L}))(\S+(?:\s+\S+){0,4})$/iu,
    ) ??
    plain.match(
      /^()(.+?)\s+नाम\s+(?:का|से)\s+(?:एक\s+)?(?:नया\s+)?प्रोजेक्ट\s+(?:बनाओ|बना दो|शुरू करो)$/u,
    );
  if (made && clean(made[2] ?? "")) {
    const kind = KINDS.find(([, word]) => word.test(made[1] ?? ""))?.[0];
    return { op: "create", name: clean(made[2]!).slice(0, 80), ...(kind ? { kind } : {}) };
  }
  if (
    has(
      plain,
      /^(?:stop using|leave|close|exit)\s+(?:the |this |my |active |current )*project$/iu,
      /^(?:is |ye |yeh )?project\s+(?:band karo|chhodo|chhod do|use mat karo)$/iu,
      /^(?:इस |यह )?प्रोजेक्ट\s+(?:बंद करो|छोड़ो|छोड़ो|छोड़ दो)$/u,
    )
  )
    return { op: "leave" };

  const active =
    /^(?:(?:is|mere|mera|इस|मेरे)\s+)?(?:project|प्रोजेक्ट)\s+(?:ka|का)\s+(?:naam|नाम)\s+(?:(?:badlo|badal\s*(?:do|ke|kar)|change\s+kar(?:o|\s*do|ke)|बदलो|बदल\s*(?:दो|के|कर))\s+)?(.{2,80}?)(?:\s+(?:rakho|rakh\s*do|karo|kar\s*do|रखो|करो))?$/iu.exec(
      plain,
    );
  if (active && !/^(?:kya|badlo|badal|change|क्या|बदलो)/iu.test(active[1]!))
    return { op: "rename-active", name: clean(active[1]!) };

  const found = namedIn(line, items, WORD);
  if (!found?.item) {
    const said =
      /^(?:open|archive|delete|remove|rename|use|switch to|work on|show(?: me)?|status of)\s+(?:the\s+|my\s+)?(.{2,60}?)\s+project$/iu.exec(
        plain,
      ) ??
      new RegExp(
        `^(.{2,60}?)\\s+${WORD}\\s+(?:(?:ko|को)\\s+)?(?:kholo|khol do|dikhao|hatao|hata do|delete (?:karo|kar do)|archive (?:karo|kar do)|use karo|par kaam karo|(?:ka|का) (?:status|haal|स्टेटस|हाल)(?: (?:batao|kya hai|बताओ|क्या है))?|खोलो|खोल दो|दिखाओ|हटाओ|हटा दो|आर्काइव (?:करो|कर दो))$`,
        "iu",
      ).exec(plain);
    const name = clean(said?.[1] ?? "");
    return name && !/^(?:the|my|this|a|an|new|is|ye|mera|mere|मेरा|इस|नया)$/iu.test(name)
      ? { op: "unknown", name }
      : null;
  }
  const { id } = found.item;
  const rest = found.rest.replace(/\s+/g, " ").trim();
  const bare = rest.replace(/[?.!।]+$/u, "").trim();

  const renamed =
    bare.match(/^rename\s+⟦⟧\s+(?:to|as)\s+(.+)$/iu) ??
    bare.match(
      /^⟦⟧\s+(?:ka|का)\s+(?:naam|नाम)\s+(?:(?:badal|change)\s*(?:ke|kar|kar ke|karke)\s+|बदल\s*(?:के|कर)\s+)?(.+?)\s+(?:rakho|rakh do|karo|रखो|रख दो|करो)$/iu,
    );
  if (renamed) return { op: "rename", id, name: clean(renamed[1]!) };
  const note =
    rest.match(
      /^(?:note|remember|save|add(?: a)? (?:note|fact))\s+(?:in|to|for)\s+⟦⟧\s*(?:that\s+|[:,-]\s*)(.+)$/iu,
    ) ??
    rest.match(
      /^⟦⟧\s+(?:me|mein|में)\s+(?:likho|likh do|लिखो|लिख दो|note add (?:karo|kar do|kar lo)|note jodo|नोट जोड़ो|note karo|yaad rakho|likh lo|नोट करो|याद रखो|लिख लो)\s*(?:ki|कि)?\s*[:,-]?\s*(.+)$/iu,
    );
  if (note) return { op: "note", id, text: note[1]!.trim() };

  if (
    has(
      bare,
      /^(?:keep (?:your )?hands off|don'?t touch|do not touch|hands[- ]?off(?: on)?(?: for| in)?|turn on hands[- ]?off (?:for|in))\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:ko\s+)?(?:haath mat lagao|mat chhedo|hands[- ]?off (?:on )?(?:karo|kar do|rakho))$/iu,
      /^⟦⟧\s+(?:को\s+)?(?:हाथ मत लगाओ|मत छेड़ो|मत छेड़ो)$/u,
    )
  )
    return { op: "hands-off", id, on: true };
  if (
    has(
      bare,
      /^(?:turn off hands[- ]?off (?:for|in)|hands[- ]?off off (?:for|in)|you may (?:work|help) (?:in|on)|allow auto (?:mode )?(?:in|for))\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:me\s+|mein\s+)?(?:hands[- ]?off (?:off|band|hatao)(?:\s+(?:karo|kar do))?|kaam kar sakti ho)$/iu,
    )
  )
    return { op: "hands-off", id, on: false };
  if (
    has(
      bare,
      /^(?:unarchive|bring back|restore)\s+⟦⟧(?:\s+back)?$/iu,
      /^⟦⟧\s+(?:ko\s+)?(?:unarchive karo|wapas lao|वापस लाओ)$/iu,
    )
  )
    return { op: "unarchive", id };
  if (
    has(
      bare,
      /^(?:close|leave|stop using|exit|stop)\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:ko\s+|को\s+)?(?:band karo|band kar do|chhodo|chhod do|close karo|बंद करो|बंद कर दो|छोड़ो|छोड़ दो)$/iu,
    )
  )
    return { op: "leave", id };
  if (
    has(
      bare,
      /^(?:archive|hide)\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:ko\s+|को\s+)?(?:archive|आर्काइव)\s+(?:karo|kar do|करो|कर दो)$/iu,
    )
  )
    return { op: "archive", id };
  if (
    has(
      bare,
      /^(?:delete|remove|erase)\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:ko\s+)?(?:delete karo|delete kar do|hatao|hata do|mita do)$/iu,
      /^⟦⟧\s+(?:को\s+)?(?:हटाओ|हटा दो|मिटाओ|मिटा दो|डिलीट करो)$/u,
    )
  )
    return { op: "remove", id };
  if (
    has(
      bare,
      /^(?:use|switch to|work on|work in|activate|open|start using|let'?s work on)\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:use karo|kholo|khol do|chalu karo|par kaam karo|pe kaam karo|shuru karo)$/iu,
      /^⟦⟧\s+(?:खोलो|खोल दो|चालू करो|पर काम करो|शुरू करो)$/u,
    )
  )
    return { op: "use", id };
  if (
    has(
      bare,
      /^(?:what(?:'s| is)? (?:in|the status of|happening in)|show(?: me)?|describe|tell me about|status of|what do you know about|how is)?\s*⟦⟧(?:\s+(?:status|details))?$/iu,
      /^⟦⟧\s+(?:ka|ke|का|के)\s+(?:kaam|काम)\s+(?:kya(?:\s+kya)?\s+|क्या\s+)?(?:bach[ae]|baa?ki|बचा|बाकी)\s+(?:hai|hain|है|हैं)$/iu,
      /^what(?:'s| is) left in\s+⟦⟧$/iu,
      /^⟦⟧\s+(?:me|mein|में)\s+(?:kya(?:\s+kya)?|क्या(?:\s+क्या)?)\s+(?:(?:likha|rakha|note)\s+)?(?:hai|hain|है|हैं)$/iu,
      /^⟦⟧\s+(?:me kya hai|mein kya hai|ka (?:status|haal)(?: (?:batao|kya hai))?|dikhao|ke bare me batao|ke baare mein batao)$/iu,
      /^⟦⟧\s+(?:में क्या है|का स्टेटस(?: बताओ)?|दिखाओ|के बारे में बताओ)$/u,
    )
  )
    return { op: "show", id };
  return null;
}
