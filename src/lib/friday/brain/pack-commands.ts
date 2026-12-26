/**
 * What the owner asks of his packs (sets of capabilities behind one switch), read from one line in English, Hinglish or
 * Hindi. Pure. A line about another kind of pack (a battery pack, an npm package, packing a bag) names none of FRIDAY's
 * and is left alone by pack-manager.ts.
 */
import { ordered } from "./section-words";

export type PackCommand =
  | { kind: "list" }
  | { kind: "on" | "off" | "what" | "remove" | "copy" | "export"; target: string }
  | { kind: "create"; name: string; items: string[] }
  | { kind: "add" | "take"; target: string; items: string[] }
  | { kind: "rename"; target: string; to: string }
  /** "Which pack is good for studying": the words after "for". */
  | { kind: "suggest"; about: string }
  | { kind: "import" };

const P = "packs?";
const MY = "(?:(?:the|my|mere|a|an|ek|naya|new)\\s+)*";
const re = (source: string) => new RegExp(source, "is");
const OTHER =
  /\b(?:battery|ice|sticker|icon|texture|resource|language|service|face|gift|six|back|value) packs?\b|\bpack (?:my|the|your|up|a bag|kar(?:na|ke|lo))\b/i;

const named = (text: string | undefined) =>
  String(text ?? "")
    .replace(/["“”'‘’]/g, "")
    .replace(/^(?:(?:the|my|mere|a|an|ek|ye|this|naya|new|called|named)\s+)+/i, "")
    .replace(/\s+(?:wala|wali|ka|ki|ko|naam)$/i, "")
    .replace(/[?!.,:]+$/, "")
    .trim();
/** A new name as he said it ("My code"), without quotes. */
const title = (text: string | undefined) =>
  String(text ?? "")
    .replace(/["“”‘’]/g, "")
    .replace(/[?!.,:\s]+$/, "")
    .trim();
/** "Bug hunter, Code review and the GitHub tool" -> its names. */
const names = (text: string | undefined): string[] =>
  String(text ?? "")
    .split(/\s*,\s*(?:and\s+|aur\s+)?|\s+(?:and|aur)\s+/i)
    .map(named)
    .filter(Boolean);

export function parsePackCommand(prompt: string): PackCommand | null {
  const line = ordered(prompt).replace(/[?.!।\s]+$/u, "");
  if (OTHER.test(line) || !re(`\\b${P}\\b`).test(line)) return null;
  let m: RegExpExecArray | null;

  // "Is the developer pack on" only asks.
  m =
    re(
      `^(?:is|are)\\s+${MY}(.{1,60}?)\\s+${P}\\s+(?:on|off|active|running|enabled|chalu|band)(?:\\s+now)?$`,
    ).exec(line) ??
    re(
      `^(?:kya\\s+)?${MY}(.{1,60}?)\\s+${P}\\s+(?:on|off|chalu|band|active)\\s+hai(?:\\s+(?:kya|na))?$`,
    ).exec(line);
  if (m && !/^(?:kaunse|kitne|which|any|sab|mere|all|koi)$/i.test(named(m[1])))
    return { kind: "what", target: named(m[1]) };
  m = re(
    `^what\\s+(?:will|does|would)\\s+${MY}(.{1,60}?)\\s+${P}\\s+(?:turn on|switch on|change|install|add)$`,
  ).exec(line);
  if (m) return { kind: "what", target: named(m[1]) };

  m =
    re(
      `^(?:create|make|build|save|new)\\s+(?:me\\s+)?${MY}${P}\\s+(?:called|named)\\s+(.{1,60}?)\\s*(?::|\\bwith\\b|\\bfrom\\b|\\bof\\b)\\s*(.+)$`,
    ).exec(line) ??
    re(
      `^(.{1,60}?)\\s+naam\\s+(?:ka|se|ke)\\s+(?:ek\\s+)?(?:naya\\s+)?${P}\\s+banao\\s*(?::|jisme|,)\\s*(.+?)(?:\\s+(?:ho|rakho|jodo))?$`,
    ).exec(line);
  if (m && named(m[1])) return { kind: "create", name: title(m[1]), items: names(m[2]) };
  m =
    re(`^(?:create|make|build)\\s+(?:me\\s+)?${MY}${P}\\s+(?:called|named)\\s+(.{1,60})$`).exec(
      line,
    ) ??
    re(`^(.{1,60}?)\\s+naam\\s+(?:ka|se)\\s+(?:ek\\s+)?(?:naya\\s+)?${P}\\s+banao$`).exec(line);
  if (m && named(m[1])) return { kind: "create", name: title(m[1]), items: [] };

  m = re(`^(?:add|put)\\s+(.+?)\\s+(?:to|in|into)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(line) ?? null;
  if (m) return { kind: "add", target: named(m[2]), items: names(m[1]) };
  m = re(`^${MY}(.{1,60}?)\\s+${P}\\s+me\\s+(.+?)\\s+(?:jodo|add karo|rakho)$`).exec(line);
  if (m) return { kind: "add", target: named(m[1]), items: names(m[2]) };
  m = re(`^(?:remove|take|drop)\\s+(.+?)\\s+(?:from|out of)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(
    line,
  );
  if (m) return { kind: "take", target: named(m[2]), items: names(m[1]) };
  m = re(`^${MY}(.{1,60}?)\\s+${P}\\s+se\\s+(.+?)\\s+(?:hatao|nikalo|remove karo)$`).exec(line);
  if (m) return { kind: "take", target: named(m[1]), items: names(m[2]) };

  m =
    re(`^rename\\s+${MY}(.{1,60}?)\\s+${P}\\s+(?:to|as)\\s+(.{1,60})$`).exec(line) ??
    re(
      `^${MY}(.{1,60}?)\\s+${P}\\s+ka\\s+naam\\s+(.{1,60}?)\\s+(?:karo|rakho|rakh do|badlo)$`,
    ).exec(line);
  if (m) return { kind: "rename", target: named(m[1]), to: named(m[2]) };

  m =
    re(`^(?:turn on|switch on|enable|activate|start|use)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(line) ??
    re(`^(?:turn|switch)\\s+${MY}(.{1,60}?)\\s+${P}\\s+on$`).exec(line) ??
    re(
      `^${MY}(.{1,60}?)\\s+${P}\\s+(?:ko\\s+)?(?:on|chalu|enable|activate|start|lagao)(?:\\s+karo)?$`,
    ).exec(line);
  if (m) return { kind: "on", target: named(m[1]) };
  m =
    re(`^(?:turn off|switch off|disable|deactivate|stop)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(line) ??
    re(`^(?:turn|switch)\\s+${MY}(.{1,60}?)\\s+${P}\\s+off$`).exec(line) ??
    re(`^${MY}(.{1,60}?)\\s+${P}\\s+(?:ko\\s+)?(?:off|band|disable|stop)(?:\\s+karo)?$`).exec(line);
  if (m) return { kind: "off", target: named(m[1]) };
  m =
    re(`^(?:delete|remove)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(line) ??
    re(`^${MY}(.{1,60}?)\\s+${P}\\s+(?:ko\\s+)?(?:delete|hatao)(?:\\s+karo)?$`).exec(line);
  if (m) return { kind: "remove", target: named(m[1]) };
  m =
    re(`^(?:copy|duplicate)\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(line) ??
    re(`^(?:make|create)\\s+(?:my own\\s+|a\\s+)?copy\\s+of\\s+${MY}(.{1,60}?)\\s+${P}$`).exec(
      line,
    ) ??
    re(`^${MY}(.{1,60}?)\\s+${P}\\s+(?:ki\\s+)?copy\\s+(?:banao|karo)$`).exec(line);
  if (m) return { kind: "copy", target: named(m[1]) };
  m =
    re(`^(?:export|share|save)\\s+${MY}(.{1,60}?)\\s+${P}(?:\\s+(?:to|as)\\s+a\\s+file)?$`).exec(
      line,
    ) ?? re(`^${MY}(.{1,60}?)\\s+${P}\\s+export(?:\\s+karo)?$`).exec(line);
  if (m) return { kind: "export", target: named(m[1]) };
  if (
    re(
      `^(?:import|bring in|load)\\s+${MY}${P}(?:\\s+(?:file|from a file))?$|^${P}\\s+import(?:\\s+karo)?$`,
    ).test(line)
  )
    return { kind: "import" };

  m =
    re(
      `^(?:which|what|any)\\s+${P}\\s+(?:(?:is|are|would be|should i use|do i need|can i use)\\s+)?(?:(?:the\\s+)?(?:good|best|right|useful|helpful|made|meant)\\s+)?(?:for|to|when)\\s+(.{2,60})$`,
    ).exec(line) ??
    re(
      `^(?:suggest|recommend|is there|find)\\s+(?:me\\s+)?(?:a|an|any|some)?\\s*${P}\\s+(?:for|to)\\s+(.{2,60})$`,
    ).exec(line) ??
    re(
      `^(.{2,60}?)\\s+ke\\s+liye\\s+(?:koi\\s+|kaunse\\s+|kya\\s+|achha\\s+|accha\\s+)*${P}(?:\\s+(?:hai|achha|accha|sahi|theek|lagao|batao|chahiye|rahega|kaunse))*$`,
    ).exec(line) ??
    // "Kaunsa pack dukan ke liye sahi rahega"
    re(
      `^(?:kaunse|koi)\\s+${P}\\s+(?:hai\\s+)?(.{2,60}?)\\s+ke\\s+liye(?:\\s+(?:hai|achha|accha|sahi|theek|best|lagao|batao|chahiye|rahega|kya))*$`,
    ).exec(line);
  if (m) return { kind: "suggest", about: m[1]!.trim() };

  if (
    re(`^(?:show|list|tell|give|what|which|how many|see|open)\\b.*\\bpacks\\b`).test(line) ||
    re(
      `^(?:mere\\s+|sab\\s+)*(?:kaunse|kitne)?\\s*${P}\\s+(?:dikhao|batao|hai|on hai|ki list(?:\\s+(?:dikhao|batao))?)$`,
    ).test(line) ||
    re(`^(?:my\\s+|mere\\s+|all\\s+)?packs$`).test(line)
  )
    return { kind: "list" };
  m =
    re(
      `^what(?:'s| is| does)\\s+(?:in\\s+|inside\\s+)?${MY}(.{1,60}?)\\s+pack(?:\\s+(?:do|have|hold|contain|ask(?:\\s+for)?|turn on))?$`,
    ).exec(line) ??
    re(
      `^(?:show|explain|describe|open)\\s+(?:me\\s+)?(?:what is in\\s+)?${MY}(.{1,60}?)\\s+pack$`,
    ).exec(line) ??
    re(
      `^${MY}(.{1,60}?)\\s+pack\\s+(?:me\\s+kya(?:\\s+kya)?(?:\\s+(?:hai|aata hai|milega))?|kya\\s+(?:karta\\s+)?hai|kya\\s+karta|dikhao|batao)$`,
    ).exec(line);
  if (m) return { kind: "what", target: named(m[1]) };
  return null;
}
