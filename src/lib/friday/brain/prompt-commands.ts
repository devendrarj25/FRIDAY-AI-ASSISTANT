/**
 * What the owner asks of his prompts, read from one line in English, Hinglish or Hindi. Pure: which prompt a name means
 * is prompt-manager.ts's to find. A line about another kind of prompt (the command prompt, a prompt for a picture
 * generator) is none of these.
 */
import { ordered } from "./section-words";

export type PromptCommand =
  | { kind: "slash"; word: string; rest: string }
  | { kind: "list"; filter: string }
  | { kind: "find"; about: string }
  | { kind: "describe"; target: string }
  | { kind: "use"; target: string; rest: string }
  | { kind: "save"; name: string; text: string }
  | { kind: "create"; goal: string }
  | { kind: "edit"; target: string; change: string; whole: boolean }
  | { kind: "rename"; target: string; to: string }
  | { kind: "reset" | "remove" | "pin" | "unpin" | "hide" | "show"; target: string }
  /** Its words go to the clipboard. */
  | { kind: "copy"; target: string }
  | { kind: "skill"; target: string }
  /** What a prompt is, and how it differs from a skill. */
  | { kind: "explain" }
  | { kind: "export" }
  | { kind: "import"; path: string };

const OTHER_PROMPTS =
  /\b(?:command|cmd|dos|system|shell|power ?shell|terminal|sudo|login|uac) prompt|prompt (?:injection|engineer\w*)|prompts? (?:for|ke liye) (?:an? )?(?:ai )?(?:image|picture|photo|video) (?:generat\w+|models?)|\b(?:stable diffusion|midjourney|comfyui)\b/i;
const P = "prompts?";
const MY = "(?:(?:the|my|mere|a|an|ek|naya|new|saved)\\s+)*";
const re = (source: string) => new RegExp(source, "is");

const trimmed = (text: string | undefined) =>
  String(text ?? "")
    .replace(/^[\s"'“”‘’:,\-–]+|[\s"'“”‘’]+$/g, "")
    .trim();
const name = (text: string | undefined) =>
  trimmed(text)
    .replace(/^(?:(?:the|my|mere|a|an|ek|ye|this|naya|new|saved|called|named)\s+)+/i, "")
    .replace(/\s+(?:wala|wali|ka|ki|ko|naam)$/i, "")
    .replace(/[?!.,]+$/, "")
    .trim();

/** Words of a list request that name no category. */
const FLUFF = new Set(
  (
    "show list display give tell open see me my mere all sab the your you have do can i use are there what which how many kitne kaunse kya " +
    "of saved any built in ready made available prompts prompt please ki ke ka liye list dikhao batao hai aur for about par ko friday mujhe tumhare paas " +
    "abhi now wale wala library sunao kholo in is"
  ).split(" "),
);
const leftOver = (line: string) =>
  (line.toLowerCase().match(/[\p{L}\p{M}\p{N}-]+/gu) ?? []).filter((w) => !FLUFF.has(w)).join(" ");

/** The path in a line: quoted, or from a drive or a slash to an ending. */
export const pathIn = (line: string): string =>
  /["“']([^"”']+\.[a-z0-9]{1,6})["”']/i.exec(line)?.[1] ??
  /(?:[a-z]:[\\/]|~[\\/]|\/)[^\n"'“”]*?\.[a-z0-9]{1,6}(?=$|[\s,;)])/i.exec(line)?.[0] ??
  "";

export function parsePromptCommand(prompt: string): PromptCommand | null {
  const typed = String(prompt ?? "").trim();
  const slash = /^\/([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}_-]{0,39})(?:[\s:,]+([\s\S]*))?$/u.exec(
    typed,
  );
  if (slash) return { kind: "slash", word: slash[1]!, rest: (slash[2] ?? "").trim() };

  const line = ordered(typed);
  if (OTHER_PROMPTS.test(line) || !re(`\\b${P}\\b`).test(line)) return null;
  // Only the first line is the order; a pasted text below it is what the order is about.
  const said = line.replace(/[?.!।\s]+$/u, "");
  let m: RegExpExecArray | null;

  // ---- a prompt with its text: the text is kept as it was written
  m =
    re(
      `^(?:save|add|create|make|new|keep|banao|write)\\b[^:\\n]*?\\b${P}\\s+(?:called|named|as|with the name)\\s+([^:\\n]{1,80}?)\\s*(?::|\\n)\\s*(.+)$`,
    ).exec(line) ??
    re(`^(?:new|naya)\\s+${P}\\s+([^:\\n]{1,80}?)\\s*(?::|\\n)\\s*(.+)$`).exec(line) ??
    re(
      `^(.{1,80}?)\\s+naam\\s+(?:ka|se|ke)\\s+(?:ek\\s+)?(?:naya\\s+)?${P}\\s*(?:banao|save karo|save|jodo|add karo)?\\s*(?::|\\n)\\s*(.+)$`,
    ).exec(line);
  if (m && name(m[1])) return { kind: "save", name: name(m[1]), text: trimmed(m[2]) };
  m =
    re(
      `^(?:save|add|keep)\\s+(?:this\\s+|ye\\s+)?(?:as\\s+)?(?:a\\s+|my\\s+)?(?:new\\s+)?${P}\\s*(?::|\\n)\\s*(.+)$`,
    ).exec(line) ??
    re(`^(?:ye\\s+)?${P}\\s+(?:save karo|save|jodo)\\s*(?::|\\n)\\s*(.+)$`).exec(line);
  if (m) return { kind: "save", name: "", text: trimmed(m[1]) };
  // "New prompt: write a Diwali offer for my customers"
  m = re(`^${MY}(?:new|naya)\\s+${P}\\s*(?::|\\n)\\s*(.{3,})$`).exec(line);
  if (m) return { kind: "save", name: "", text: trimmed(m[1]) };
  m = re(
    `^(?:save|keep|add)\\s+(?:this|it|that)\\s+as\\s+(?:a\\s+|my\\s+)?${P}\\s+(?:called|named)\\s+(.{1,80})$`,
  ).exec(said);
  if (m) return { kind: "save", name: name(m[1]), text: "" };

  // ---- changing one
  m =
    re(
      `^(?:change|edit|update|replace|rewrite)\\s+${MY}(.{1,80}?)\\s+${P}\\s*(?:to\\s*)?:\\s*(.+)$`,
    ).exec(line) ??
    re(
      `^${MY}(.{1,80}?)\\s+${P}\\s+(?:ko\\s+)?(?:badlo|change karo|edit karo|update karo)\\s*:\\s*(.+)$`,
    ).exec(line);
  if (m) return { kind: "edit", target: name(m[1]), change: trimmed(m[2]), whole: true };
  m =
    re(`^rename\\s+${MY}(.{1,80}?)\\s+${P}\\s+(?:to|as)\\s+(.{1,80})$`).exec(said) ??
    re(`^${MY}(.{1,80}?)\\s+${P}\\s+ka\\s+naam\\s+(.{1,80}?)\\s+(?:karo|rakho|badlo)$`).exec(said);
  if (m) return { kind: "rename", target: name(m[1]), to: name(m[2]) };
  m =
    re(
      `^(?:make|create|turn|build)\\s+${MY}(.{1,80}?)\\s+${P}\\s+(?:into|to|as)\\s+(?:a\\s+)?skill$`,
    ).exec(said) ??
    re(
      `^(?:make|create|build)\\s+(?:me\\s+)?(?:a\\s+)?skill\\s+(?:from|out of|of|with)\\s+${MY}(.{1,80}?)\\s+${P}$`,
    ).exec(said) ??
    re(`^${MY}(.{1,80}?)\\s+${P}\\s+(?:se|ko|ka)\\s+(?:ek\\s+)?skill\\s+(?:banao|me badlo)$`).exec(
      said,
    );
  if (m) return { kind: "skill", target: name(m[1]) };
  m =
    re(
      `^(?:change|edit|update|rewrite|improve|fix)\\s+${MY}(.{1,80}?)\\s+${P}\\s+(?:so that|so|to|and make it)\\s+(.{3,})$`,
    ).exec(said) ??
    re(
      `^${MY}(.{1,80}?)\\s+${P}\\s+(?:me|ko)\\s+(.{3,}?)\\s*(?:jodo|add karo|badlo|change karo)$`,
    ).exec(said);
  if (m) return { kind: "edit", target: name(m[1]), change: trimmed(m[2]), whole: false };

  // ---- one word on one prompt
  const oneWord: [string, string, "remove" | "pin" | "unpin" | "hide" | "show" | "reset"][] = [
    ["(?:delete|remove|throw away)", "(?:delete|hatao|remove)(?:\\s+karo)?", "remove"],
    ["(?:unpin)", "(?:unpin)(?:\\s+karo)?", "unpin"],
    ["(?:pin)", "(?:pin)(?:\\s+karo)?", "pin"],
    ["(?:hide|turn off|switch off)", "(?:chupao|hide karo|off karo|band karo)", "hide"],
    ["(?:unhide|bring back|turn on|switch on)", "(?:wapas lao|on karo|chalu karo)", "show"],
    ["(?:reset|restore)", "(?:reset karo|pehle jaisa karo)", "reset"],
  ];
  for (const [first, last, kind] of oneWord) {
    m =
      re(`^${first}\\s+${MY}(.{1,80}?)\\s+${P}$`).exec(said) ??
      re(`^${MY}(.{1,80}?)\\s+${P}\\s+(?:ko\\s+)?${last}$`).exec(said);
    if (m && name(m[1])) return { kind, target: name(m[1]) };
  }

  m =
    re(`^copy\\s+${MY}(.{1,80}?)\\s+${P}(?:\\s+(?:to (?:the |my )?clipboard|text))?$`).exec(said) ??
    re(`^${MY}(.{1,80}?)\\s+${P}\\s+(?:ko\\s+)?copy\\s+karo$`).exec(said);
  if (m && name(m[1])) return { kind: "copy", target: name(m[1]) };

  if (
    /^(?:what (?:is|are) (?:a |the )?(?:saved )?prompts?(?: for)?|prompts? (?:kya|kis liye) (?:hai|hota hai|hote hai)|(?:what(?:'s| is) the )?(?:difference|farak) between .*\bprompts?\b.*|.*\bprompts?\b.*\b(?:farak|fark|antar)\b.*|how (?:is|are) (?:a )?prompts? different from (?:a )?skills?)$/i.test(
      said,
    ) &&
    /^what (?:is|are)|kya|kis liye|difference|farak|fark|antar|different/i.test(said) &&
    said.length < 90
  )
    return { kind: "explain" };

  // ---- which are used, which are his
  if (
    /^(?:which|what|kaunse)\s+(?:of my\s+)?prompts?\b.*\b(?:most|zyada|often|sabse)\b/i.test(
      said,
    ) ||
    /^(?:show |list )?(?:me )?(?:my )?(?:most used|top|favou?rite) prompts$/i.test(said)
  )
    return { kind: "list", filter: "most used" };
  if (
    /^(?:mere\s+)?(?:khud ke\s+|apne\s+)?(?:likhe|banaye|save)\s*(?:hue\s+|kiye\s+)*prompts?\s+(?:dikhao|batao|sunao|kaunse hai)$/i.test(
      said,
    ) ||
    /^(?:show|list|what are)\s+(?:me\s+)?(?:the\s+)?prompts\s+(?:i|that i)\s+(?:wrote|made|saved|created)$/i.test(
      said,
    )
  )
    return { kind: "list", filter: "mine" };

  // ---- files
  if (
    /^(?:export|save|back ?up)\b.*\bprompts\b|\bprompts\s+(?:ko\s+)?(?:export|backup)\b/i.test(
      said,
    ) &&
    !/\bas\b/i.test(said)
  )
    return { kind: "export" };
  if (/^(?:import|bring in|load)\b.*\bprompts?\b|\bprompts?\s+(?:import|lao)\b/i.test(said))
    return { kind: "import", path: pathIn(typed) };

  // ---- looking
  m =
    re(
      `^(?:find|search|look for|is there|do you have|have you got|any)\\s+(?:me\\s+)?(?:a|an|any)?\\s*(?:saved\\s+)?${P}\\s+(?:for|about|to|that|on)\\s+(.+)$`,
    ).exec(said) ??
    re(
      `^(.{2,80}?)\\s+(?:ke liye|ka|ke)\\s+(?:koi|kaunse|ek)?\\s*${P}\\s+(?:hai(?:\\s+kya)?|dhundo|batao|dikhao|do|chahiye|hai batao)$`,
    ).exec(said);
  m ??= re(`^(.{2,80}?)\\s+ke liye\\s+(?:koi\\s+|ek\\s+)?${P}$`).exec(said);
  if (m) return { kind: "find", about: trimmed(m[1]) };
  m =
    re(
      `^what\\s+(?:does|do)\\s+${MY}(.{1,80}?)\\s+${P}\\s+(?:do|say|give|need|ask(?:\\s+for)?)$`,
    ).exec(said) ??
    re(
      `^(?:explain|describe|read|show|open)\\s+(?:me\\s+)?(?:the|my)\\s+(.{1,80}?)\\s+prompt$`,
    ).exec(said) ??
    re(`^what\\s+is\\s+(?:in\\s+)?(?:the|my)\\s+(.{1,80}?)\\s+prompt$`).exec(said) ??
    re(
      `^${MY}(.{1,80}?)\\s+prompt\\s+(?:kya\\s+(?:karta|hai)(?:\\s+hai)?|me\\s+kya\\s+hai|dikhao|padho|samjhao|kholo|khol\\s*do|open\\s+karo)$`,
    ).exec(said);
  if (m && leftOver(m[1]!)) return { kind: "describe", target: name(m[1]) };

  // ---- a new one from what it should do
  m =
    re(
      `^(?:create|make|build|add|write|draft)\\s+(?:me\\s+)?${MY}${P}\\s+(?:that|which|to|for|jo)\\s+(.{3,})$`,
    ).exec(said) ??
    re(`^(?:mujhe\\s+)?${MY}${P}\\s+banao\\s+(?:jo|jisse|jisme|that|for)\\s+(.{3,})$`).exec(said) ??
    re(`^(.{3,}?)\\s+(?:ke liye|wala)\\s+${MY}${P}\\s+banao$`).exec(said);
  if (m) return { kind: "create", goal: trimmed(m[1]) };
  if (
    re(
      `^(?:(?:create|make|build|add|write)\\s+(?:me\\s+)?${MY}${P}|(?:mujhe\\s+)?${MY}${P}\\s+banao)$`,
    ).test(said)
  )
    return { kind: "create", goal: "" };

  // ---- the list
  // "Study wale prompts", "GST ke prompts dikhao"
  m = re(`^(.{2,40}?)\\s+(?:wale|wala|ke)\\s+prompts(?:\\s+(?:dikhao|batao|sunao))?$`).exec(said);
  if (m && leftOver(m[1]!)) return { kind: "list", filter: leftOver(m[1]!) };
  if (
    /^(?:show|list|display|give|tell|what|which|how many|see|open)\b.*\bprompts\b/i.test(said) ||
    /\bprompts?\s+(?:dikhao|batao|sunao|ki\s+list(?:\s+(?:dikhao|batao))?|kaunse(?:\s+kaunse)?\s+hai|kitne\s+hai)$/i.test(
      said,
    ) ||
    /^(?:mere\s+)?(?:paas\s+)?(?:kaunse|kitne)\s+prompts?\s+(?:hai|use karo)/i.test(said) ||
    /^(?:(?:my|mere|all|sab)\s+)*prompts?(?:\s+(?:ki\s+)?list(?:\s+(?:dikhao|batao))?)$|^(?:(?:my|mere|all|sab)\s+)*prompts$/i.test(
      said,
    ) ||
    /^(?:(?:my|mere|the|show|open|see|what is in|what'?s in)\s+)*prompts?\s+library(?:\s+(?:me\s+)?(?:kya(?:\s+kya)?(?:\s+hai)?|dikhao|kholo|batao|sunao|me|hai))*$/i.test(
      said,
    )
  )
    return { kind: "list", filter: leftOver(said) };

  // ---- using one
  m = re(`^(.+?)\\s+(?:par|pe)\\s+${MY}(.{1,80}?)\\s+${P}\\s+(?:chalao|lagao|use karo|use)$`).exec(
    said,
  );
  if (m && name(m[2])) return { kind: "use", target: name(m[2]), rest: trimmed(m[1]) };
  m =
    re(
      `^(?:use|run|apply|start|fill|try)\\s+${MY}(.{1,80}?)\\s+${P}(?:\\s*(?::|\\n)\\s*|\\s+(?:on|for|with|to|about|and)\\b[\\s:]*|$)(.*)$`,
    ).exec(line) ??
    re(
      `^${MY}(.{1,80}?)\\s+${P}\\s+(?:chalao|lagao|use karo|use|chalu karo)(?:\\s*(?::|\\n|,)\\s*|\\s+|$)(.*)$`,
    ).exec(line);
  if (m && name(m[1])) return { kind: "use", target: name(m[1]), rest: trimmed(m[2]) };
  return null;
}
