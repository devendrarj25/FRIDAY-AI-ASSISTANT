/**
 * FRIDAY · what the owner says about his projects, as one command
 *
 * English, Hinglish and Hindi. "Project" is an everyday word, so apart from making and listing, a line is a command only
 * when it names a project that exists. "Project Labour app: write the readme" is work inside a project and is not read
 * here (project-workspace-engine.ts).
 */
import { namedIn, type CollectionNamed } from "./collection-commands";
import type { ProjectKind } from "../project-workspace-logic";

export type ProjectCommand =
  | { op: "list" }
  | { op: "create"; name: string; kind?: ProjectKind }
  | { op: "leave" }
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
  if (!line || line.length > 1200 || !new RegExp(WORD, "iu").test(line)) return null;
  const plain = line.replace(/[?.!।]+$/u, "").trim();

  if (
    has(
      plain,
      /^(?:(?:what|which|show(?: me)?|list|see|how many)\s+)?(?:all\s+)?(?:are\s+)?(?:the |my |mere |sab(?:hi)? |मेरे |सभी )*(?:projects|प्रोजेक्ट(?:्स|स)?)(?:\s+(?:do i have|are there|i have|dikhao|batao|dikha do|kya hain|kaun ?se hain|kitne hain|दिखाओ|बताओ|कौन से हैं|कितने हैं))*$/iu,
      /^(?:kitne|kaun ?se|कितने|कौन से)\s+(?:projects?|प्रोजेक्ट)(?:\s+(?:hain|hai|हैं|है))?$/iu,
    )
  )
    return { op: "list" };

  const made =
    plain.match(
      /^(?:create|make|start|set up|add)\s+(?:me\s+)?(?:a|an|the)?\s*(?:new\s+)?(.*?)\s*projects?\s+(?:called|named|with the name)\s+(.+)$/iu,
    ) ??
    plain.match(
      /^()(.+?)\s+(?:naam|name)\s+(?:ka|se)\s+(?:ek\s+)?(?:naya\s+)?project\s+(?:banao|bana do|shuru karo)$/iu,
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

  const found = namedIn(line, items, WORD);
  if (!found?.item) return null;
  const { id } = found.item;
  const rest = found.rest.replace(/\s+/g, " ").trim();
  const bare = rest.replace(/[?.!।]+$/u, "").trim();

  const renamed =
    bare.match(/^rename\s+⟦⟧\s+(?:to|as)\s+(.+)$/iu) ??
    bare.match(/^⟦⟧\s+(?:ka|का)\s+(?:naam|नाम)\s+(.+?)\s+(?:rakho|rakh do|karo|रखो|रख दो|करो)$/iu);
  if (renamed) return { op: "rename", id, name: clean(renamed[1]!) };
  const note =
    rest.match(
      /^(?:note|remember|save|add(?: a)? (?:note|fact))\s+(?:in|to|for)\s+⟦⟧\s*(?:that\s+|[:,-]\s*)(.+)$/iu,
    ) ??
    rest.match(
      /^⟦⟧\s+(?:me|mein|में)\s+(?:note karo|yaad rakho|likh lo|नोट करो|याद रखो|लिख लो)\s*(?:ki|कि)?\s*[:,-]?\s*(.+)$/iu,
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
      /^(?:what(?:'s| is)? (?:in|the status of|happening in)|show(?: me)?|describe|tell me about|status of)?\s*⟦⟧(?:\s+(?:status|details))?$/iu,
      /^⟦⟧\s+(?:me kya hai|mein kya hai|ka status(?: batao)?|dikhao|ke bare me batao|ke baare mein batao)$/iu,
      /^⟦⟧\s+(?:में क्या है|का स्टेटस(?: बताओ)?|दिखाओ|के बारे में बताओ)$/u,
    )
  )
    return { op: "show", id };
  return null;
}
