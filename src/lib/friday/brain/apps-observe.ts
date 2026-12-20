/**
 * FRIDAY · read-only PC awareness observation
 *
 * Which question about this PC (hardware, Windows, installed software, running apps, ports, devices) is the owner
 * asking, and the answer from the live read. No model is called, nothing is written, and no second probe is opened:
 * the readers live in `electron/pc-inventory.cjs` and `electron/hardware.cjs`, reached through the desktop bridge.
 * English, Hinglish and Devanagari phrasings reach the same answers from chat, voice and Auto.
 */

import {
  PC_FACTS_HEADER,
  describeApps,
  describeGpuUse,
  describeHardware,
  describeOs,
  describePeripherals,
  describePorts,
  describeSoftware,
} from "./pc-awareness";

export type PcAwarenessKind =
  "gpu" | "hardware" | "os" | "software" | "apps" | "ports" | "peripherals";

/* Devanagari has no \b: a lead/end guard on letters and marks stands in for it. */
const L = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const R = String.raw`(?![\p{L}\p{M}\p{N}])`;
/** A word edge that also works next to Devanagari, where the plain word edge does not. */
const BND = String.raw`(?:(?<=[\p{L}\p{M}\p{N}])(?![\p{L}\p{M}\p{N}])|(?<![\p{L}\p{M}\p{N}])(?=[\p{L}\p{M}\p{N}]))`;
const word = (body: string) => new RegExp(`${L}(?:${body})${R}`, "iu");

const HW_NOUN = String.raw`gpu|graphics card|video card|vram|cpu|processor|ram|memory|npu|specs?|specifications?|hardware config(?:uration)?|configuration|ग्राफ़िक्स|ग्राफिक्स|जीपीयू|सीपीयू|प्रोसेसर|रैम|कॉन्फ़िग`;
const HW_ASK = new RegExp(
  `${L}(?:(?:what|which|kaun\\s*sa|kaunsa|kya|कौन\\s*सा|क्या)${BND}.*${BND}(?:${HW_NOUN})${BND}.*${BND}(?:have|has|hai|है|use|using|installed|lagi|laga|mera|meri|my|your|tumhara)|(?:my|mera|meri|mere|मेरा|मेरी)${BND}.*${BND}(?:${HW_NOUN})|(?:${HW_NOUN})${BND}.*${BND}(?:kitni|kitna|कितनी|कितना)\\s*(?:hai|है)${BND}|(?:how much|kitni|kitna)\\s+(?:ram|vram|memory)${BND}.*${BND}(?:do i have|have|total|hai|installed)|(?:pc|computer|laptop|machine|system)\\s+(?:specs?|specifications?|config(?:uration)?)|(?:specs?)\\s+(?:of|for)\\s+(?:my|this)\\s+(?:pc|computer|laptop|machine))`,
  "iu",
);
const OS_ASK = word(
  String.raw`(?:which|what|kaun\s*sa|kaunsa|kya|कौन\s*सा)\b.*\b(?:windows|os|operating system)\b.*\b(?:version|build|edition|hai|है|running|using)|(?:windows|os)\s+(?:version|build|edition)|(?:meri|mera|my)\s+(?:windows|os)\b|विंडोज़?\s*(?:वर्ज़न|वर्जन|संस्करण)`,
);
const SOFTWARE_ASK = new RegExp(
  `${L}(?:(?:is|are)\\s+.+?\\s+installed|do i have\\s+.+?\\s+(?:installed|on (?:my|this) (?:pc|computer|laptop))|(?:installed|install)\\s+(?:software|programs?|apps?|applications?)|(?:software|programs?|apps?|applications?)\\s+(?:installed|list)|(?:what|which)\\s+(?:programs?|apps?|software|applications?)\\s+(?:(?:are|is)\\s+|do i have\\s+)?installed|what(?:'s| is| do i have)?\\s+installed|.+?\\s+install\\s+(?:hai|h)${BND}|(?:kya|kaun\\s*sa)\\s+.+?\\s+install\\s+(?:hai|h)${BND}|(?:which|what)\\s+version\\s+of\\s+.+?\\s+(?:do i have|is installed|am i using)|इंस्टॉल|इंस्टाल)${R}`,
  "iu",
);
const APPS_ASK = new RegExp(
  `${L}(?:(?:what|which)\\s+(?:apps?|programs?|applications?)\\s+(?:are\\s+)?(?:running|open)|(?:running|open)\\s+(?:apps?|programs?|applications?)|(?:what(?:'s| is)|kya)\\s+(?:running|chal\\s*raha)|(?:kaun\\s*(?:se|si|sa)|kaunse|kaunsi|kya)\\s+(?:apps?|programs?)\\s+(?:chal|open|khule)|(?:what|which)\\s+(?:is|are)\\s+using\\s+(?:my\\s+)?(?:ram|memory|cpu)|(?:is|kya)\\s+.+?\\s+(?:running|chal\\s*raha\\s*hai)${BND}|चल\\s*रहे\\s*(?:ऐप|एप|प्रोग्राम)|कौन\\s*से\\s*(?:ऐप|एप|प्रोग्राम))${R}`,
  "iu",
);
const PORTS_ASK = word(
  String.raw`(?:listening|open|used|kaun\s*se|kaunse)\s+ports?|ports?\s+(?:are\s+)?(?:listening|open|in use)|what(?:'s| is)\s+(?:listening|on port)|what\s+is\s+using\s+port|पोर्ट`,
);
const PERIPH_ASK = word(
  String.raw`(?:what|which|list|show)\b.*\b(?:displays?|monitors?|screens?|usb|peripherals?|audio devices?|speakers?|microphones?|webcams?|cameras?|network adapters?|drivers?)\b|(?:driver|drivers)\s+(?:problems?|errors?|issues?)|(?:connected|plugged)\s+(?:devices?|hardware)|peripherals?|मॉनिटर|डिस्प्ले`,
);

/** Whether FRIDAY computes on the GPU, why not, and which model sits on it (the GPU manager's verdict, not the card's name). */
const GPU_NOUN = String.raw`(?:gpu|graphics card|vram|video memory)`;
const GPU_USE_ASK = new RegExp(
  [
    String.raw`\b(?:are|r)\s+(?:you|u)\s+(?:using|running on|on|computing on)\s+(?:the\s+|my\s+|a\s+)?${GPU_NOUN}\b`,
    String.raw`\b(?:is|does)\s+friday\s+(?:using|use|run(?:ning)? on|on)\s+(?:the\s+|my\s+)?${GPU_NOUN}\b`,
    String.raw`\b(?:tum|aap|friday)\s+${GPU_NOUN}\s+(?:use|istemal|istemaal|par|pe|pr)\s+(?:kar|chal)\w*`,
    String.raw`\b${GPU_NOUN}\s+(?:use|istemal|istemaal)\s+(?:ho|kar)\s*(?:raha|rahi|rha|rhi|rahe)\b`,
    String.raw`\bwhy\b.*\b(?:not|n't)\s+(?:using|use|on|running on)\s+(?:the\s+|my\s+)?${GPU_NOUN}\b`,
    String.raw`\bwhy\b.*\b${GPU_NOUN}\b.*\b(?:not|n't|unused|idle)\b`,
    String.raw`\b${GPU_NOUN}\b.*\b(?:kyu|kyun|kyon|kiyu)\b`,
    String.raw`\b(?:kyu|kyun|kyon|kiyu)\b.*\b${GPU_NOUN}\b`,
    String.raw`\b(?:which|what|kaun\s*sa|kaunsa|kon\s*sa)\s+models?\s+(?:is\s+|are\s+)?(?:on|loaded on|using|in|uses)\s+(?:the\s+|my\s+)?${GPU_NOUN}\b`,
    String.raw`\bwhat(?:'s|\s+is)\s+(?:on|using|filling|holding)\s+(?:the\s+|my\s+)?${GPU_NOUN}\b`,
    String.raw`\b(?:who|kisne|kaun)\b.*\b${GPU_NOUN}\b.*\b(?:using|use|li|le|liya|rakhi|bhari)\b`,
    String.raw`\b${GPU_NOUN}\s+(?:kisne|kaun)\b`,
    String.raw`जीपीयू.*(?:इस्तेमाल|यूज़|यूज|उपयोग).*(?:कर|हो)`,
    String.raw`जीपीयू.*क्यों|क्यों.*जीपीयू`,
  ].join("|"),
  "iu",
);

/** The kind of PC question this line asks, or null. More specific questions are tried first. */
export function pcAwarenessKind(text: string): PcAwarenessKind | null {
  const line = String(text || "").trim();
  if (!line || line.length > 400) return null;
  if (GPU_USE_ASK.test(line)) return "gpu";
  if (PORTS_ASK.test(line)) return "ports";
  if (APPS_ASK.test(line)) return "apps";
  if (SOFTWARE_ASK.test(line)) return "software";
  if (OS_ASK.test(line)) return "os";
  if (PERIPH_ASK.test(line)) return "peripherals";
  if (HW_ASK.test(line)) return "hardware";
  return null;
}

const SOFTWARE_NAME = [
  /\b(?:is|are)\s+(.+?)\s+installed\b/i,
  /\bdo i have\s+(.+?)\s+(?:installed|on (?:my|this) (?:pc|computer|laptop))/i,
  /\bversion of\s+(.+?)\s+(?:do i have|is installed|am i using)/i,
  /\b(?:kya\s+)?(.+?)\s+install\s+(?:hai|h)\b/i,
];

/** The program a "is X installed" question names, or null for a general list request. */
export function softwareQuery(text: string): string | null {
  const line = String(text || "").trim();
  for (const pattern of SOFTWARE_NAME) {
    const hit = pattern.exec(line);
    if (!hit) continue;
    const name = (hit[1] ?? "")
      .replace(/^(?:the|my|a|any|kya|kaun\s*sa)\s+/i, "")
      .replace(/\b(?:software|program|app|application)s?\b/gi, "")
      .replace(/[?.!]+$/g, "")
      .trim();
    if (name && name.length <= 60 && !/^(?:what|which|any|anything|everything|all)$/i.test(name))
      return name;
  }
  return null;
}

/** The live answer for one kind of PC question. Reads through the bridge; never throws. */
export async function describePcAwareness(kind: PcAwarenessKind, text = ""): Promise<string> {
  try {
    switch (kind) {
      case "gpu":
        return await describeGpuUse();
      case "hardware":
        return await describeHardware();
      case "os":
        return await describeOs();
      case "software":
        return await describeSoftware(softwareQuery(text) ?? undefined);
      case "apps":
        return await describeApps();
      case "ports":
        return await describePorts();
      default:
        return await describePeripherals();
    }
  } catch {
    return "I couldn't read that from this PC right now.";
  }
}

/** The facts as a block for a model prompt: tagged SENSITIVE and marked as data. */
export async function pcFactsBlock(text: string): Promise<string> {
  const kind = pcAwarenessKind(text);
  if (!kind) return "";
  return `${PC_FACTS_HEADER}\n${await describePcAwareness(kind, text)}`;
}
