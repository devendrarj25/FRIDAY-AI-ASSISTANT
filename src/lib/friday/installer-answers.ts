/**
 * Ask FRIDAY about her own tools in plain words, and tell her to run them.
 *
 * "What is missing?", "what needs an update?", "what is broken?", "what is
 * running?", "is git installed?", "start docker", "ollama band karo" are
 * answered from the same data the Install Manager shows, without a model call.
 * Anything else returns null and goes on to the normal brain.
 */
import type { CatalogEntry, CatalogStatus } from "./catalog";
import type { InventoryRow } from "./desktop";

export type ServiceFact = {
  id: string;
  installed?: boolean | undefined;
  running?: boolean | undefined;
  ownedByFriday?: boolean | undefined;
  needsAdmin?: boolean | undefined;
  canStart?: boolean | undefined;
  idleMinutes?: number | null | undefined;
};

export type InstallerView = {
  desktop: boolean;
  scanned: boolean;
  entries: CatalogEntry[];
  installedVersion: (pkg: string) => string | null;
  latestOf: (entry: CatalogEntry) => string;
  latestKnown: (entry: CatalogEntry) => boolean;
  statusOf: (entry: CatalogEntry) => CatalogStatus;
  probe: (
    pkg: string,
  ) =>
    | { status: string; path: string | null; manager: string; manual?: string | null | undefined }
    | undefined;
  services: ServiceFact[];
  failedJobs: { pkg: string; detail: string }[];
  match: (text: string) => CatalogEntry | undefined;
  /**
   * The root index (<root>/inventory.json, read through installer-awareness.ts): every tool, model, speech size,
   * engine and kit setup and the app installed, with where it is. Absent in the browser preview.
   */
  estate?: EstateView | undefined;
};

export type EstateView = {
  /** The rows of the last read (empty until the first read lands). */
  rows: readonly InventoryRow[];
  /** One line per row: status, version, where (home and root-relative path), engine, languages, setup's note. */
  line: (row: InventoryRow) => string;
  /** Whether a home (friday-speech, machine, ollama-store ...) lies inside the FRIDAY folder; undefined when unknown. */
  inRoot: (home: string) => boolean | undefined;
  /** Setup's record: found in this folder, written on another PC, how many items. */
  setup: { found: boolean; stale: boolean; records: number } | null;
};

export type ServiceRequest = { op: "start" | "stop" | "restart"; target: string };

const list = (items: string[], max = 10) =>
  items.length <= max
    ? items.join(", ")
    : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;

const NOT_SCANNED =
  "I have not scanned this PC yet, so I cannot say. Press Scan All in the Install Manager and ask again.";

/**
 * The one table of command verbs in English, Hinglish and Devanagari. Each row maps the words the owner uses to the
 * English verb the command handlers (Install Manager, Doctor, Models, runners) already understand.
 */
const VERBS: Array<[string, RegExp]> = [
  ["uninstall", /^(?:uninstall|अनइंस्टॉल|अनइंस्टाल)$/iu],
  ["install", /^(?:install|इंस्टॉल|इंस्टाल)$/iu],
  ["update", /^(?:update|upgrade|अपडेट|अपग्रेड)$/iu],
  ["repair", /^(?:repair|fix|theek|thik|ठीक|रिपेयर)$/iu],
  ["verify", /^(?:verify|वेरिफाई)$/iu],
  ["download", /^(?:download|pull|डाउनलोड)$/iu],
  ["restart", /^(?:restart|रीस्टार्ट)$/iu],
  ["start", /^(?:start|chalu|chaalu|shuru|चालू|शुरू|स्टार्ट)$/iu],
  ["stop", /^(?:stop|band|बंद|स्टॉप)$/iu],
  ["unload", /^(?:unload|offload|अनलोड)$/iu],
  ["load", /^(?:load|लोड)$/iu],
];

/** "karo", "kar do", "kijiye", "करो", "कर दो", "please", "zara": the polite tail and head of a Hinglish command. */
const TAIL =
  /(?:\s+(?:kar|karo|kar\s*do|kardo|kar\s*dijiye|kar\s*den|kar\s*dena|kijiye|kijie|karna|karein|karen|करो|कर\s*दो|कीजिए|करें|करना|कर))?(?:\s+(?:please|plz|pls|na|naa|zara|jara|ना|प्लीज़?))?$/iu;
const HEAD = /^(?:please|plz|pls|zara|jara|friday|फ्राइडे|ज़रा|जरा)[,\s]+/iu;

/** Whole Hinglish and Devanagari phrases that have one English command (Doctor, Install Manager, models). */
const PHRASES: Array<[RegExp, string]> = [
  [
    /^(?:deep|poora|pura|पूरा)\s+(?:doctor|डॉक्टर)\s+(?:scan\s+)?(?:chalao|chala\s*do|run|chalaao|चलाओ|चला\s*दो)$/iu,
    "deep doctor",
  ],
  [
    /^(?:doctor|डॉक्टर)\s+(?:scan\s+)?(?:chalao|chala\s*do|chalaao|run|चलाओ|चला\s*दो|स्कैन)$/iu,
    "quick doctor",
  ],
  [/^(?:doctor|डॉक्टर)\s+(?:se\s+)?(?:check|scan|jaanch|janch|जांच|जाँच|स्कैन)$/iu, "quick doctor"],
  [/^(?:system|pc|computer|सिस्टम)\s+(?:scan|check|jaanch|janch|स्कैन|जांच|जाँच)$/iu, "scan the system"],
  [
    /^(?:sab|sabhi|sab\s*kuch|saare|सब|सब\s*कुछ)\s+(?:safe\s+)?(?:theek|thik|fix|ठीक)$/iu,
    "fix all safe",
  ],
  [
    /^(?:doctor|डॉक्टर)\s+(?:ne\s+kya\s+(?:paya|dekha|mila)|(?:ki\s+)?report\s+(?:dikhao|batao)|status\s+(?:dikhao|batao))$/iu,
    "doctor status",
  ],
  [/^(?:sab|sabhi|sab\s*kuch|saare|सब|सब\s*कुछ)\s+(?:update|upgrade|अपडेट)$/iu, "update all"],
  [
    /^(?:required|zaroori|zaruri|jaruri|ज़रूरी|जरूरी)\s+(?:tools?|packages?|cheezein|चीज़ें)?\s*(?:install|इंस्टॉल)$/iu,
    "install required",
  ],
  [/^(?:install\s+manager|installer|इंस्टॉल\s+मैनेजर)\s+(?:scan|स्कैन)$/iu, "scan the install manager"],
  [/^(?:models?|मॉडल)\s+(?:scan|refresh|rescan|स्कैन)$/iu, "scan models"],
];

/** The most words a direct question or command about FRIDAY's own tools and models may have. */
export const DIRECT_ASK_MAX_WORDS = 9;
/**
 * Words of a longer thought (a condition, a reason, a complaint): "agar ... to", "kyunki", "lekin", "mere kahne ki
 * kya jarurat", "sirf ek model ke bharose chalogi". A sentence with one is for the chat model, never a fixed answer.
 */
const LONGER_THOUGHT =
  /\b(?:agar|if|because|kyunki|kyonki|lekin|but|magar|warna|otherwise|jarurat|jarurt|zarurat|zaroorat|jaroorat|bharos\w*|bharosh\w*|sirf|chalog\w*|chaloge|should)\b|अगर|क्योंकि|लेकिन|मगर|ज़रूरत|जरूरत|भरोसे|सिर्फ/iu;

/**
 * True for a clear, short, direct question or command ("which models are installed", "kaun se model hain",
 * "ollama band karo"): at most DIRECT_ASK_MAX_WORDS words and no clause of a longer thought. The deterministic
 * answers (installed models, providers, tools, the fleet) fire only for these; a whole sentence that merely mentions
 * "model" goes to the chat model with its full context.
 */
export function isDirectAsk(text: string, maxWords = DIRECT_ASK_MAX_WORDS): boolean {
  const t = String(text ?? "")
    .trim()
    .replace(/[?.!।]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  if (t.split(" ").length > maxWords) return false;
  return !LONGER_THOUGHT.test(t);
}

/**
 * The English form of a Hinglish or Devanagari command, so every handler reads one shape: "git update karo" is
 * "update git", "ollama band karo" is "stop ollama", "doctor chalao" is "quick doctor", "सब ठीक करो" is "fix all
 * safe". An English command, and anything that is not a command, comes back as it was.
 */
export function canonicalCommand(text: string): string {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 200) return raw;
  const t = raw
    .replace(/[.!?।]+$/u, "")
    .replace(HEAD, "")
    .replace(/\s+/g, " ")
    .trim();
  const bare = t.replace(TAIL, "").trim();
  for (const [re, english] of PHRASES) if (re.test(bare)) return english;
  // "<target> (ko) <verb> (karo)": the verb last, as Hindi puts it.
  const words = bare.split(" ");
  if (words.length >= 2 && words.length <= 8 && bare !== t) {
    const last = words[words.length - 1]!;
    const verb = VERBS.find(([, re]) => re.test(last))?.[0];
    if (verb) {
      const target = words
        .slice(0, -1)
        .join(" ")
        .replace(/\s+(?:ko|को)$/iu, "")
        .trim();
      if (target) return `${verb} ${target}`;
    }
  }
  // "<target> <verb>" with no "karo" only for the unambiguous service words ("docker band", "ollama chalu").
  if (words.length >= 2 && words.length <= 6) {
    const last = words[words.length - 1]!;
    if (/^(?:band|chalu|chaalu|shuru|बंद|चालू|शुरू)$/iu.test(last)) {
      const verb = VERBS.find(([, re]) => re.test(last))?.[0];
      const target = words
        .slice(0, -1)
        .join(" ")
        .replace(/\s+(?:ko|को)$/iu, "")
        .trim();
      if (verb && target) return `${verb} ${target}`;
    }
  }
  return raw;
}

/** "start docker", "restart ollama", "docker band karo", "ollama chalu karo". */
export function parseServiceRequest(text: string): ServiceRequest | null {
  const t = canonicalCommand(text)
    .trim()
    .replace(/[.!?]+$/, "");
  const en = /^(start|stop|restart)\s+(?:the\s+)?(.+)$/i.exec(t);
  if (en) return { op: en[1]!.toLowerCase() as ServiceRequest["op"], target: en[2]!.trim() };
  const hi =
    /^(.+?)\s+(start|chalu|shuru|band|stop|restart)\s*(?:kar|karo|kar do|kardo|kijiye)?$/i.exec(t);
  if (hi) {
    const word = hi[2]!.toLowerCase();
    const op =
      word === "band" || word === "stop" ? "stop" : word === "restart" ? "restart" : "start";
    return { op, target: hi[1]!.trim() };
  }
  return null;
}

function describe(view: InstallerView, entry: CatalogEntry): string {
  const installed = view.installedVersion(entry.pkg);
  const status = view.statusOf(entry);
  const probe = view.probe(entry.pkg);
  const service = view.services.find((s) => s.id === entry.pkg);
  const parts: string[] = [];
  if (!installed) {
    parts.push(`${entry.pkg} is not installed (${entry.requirement}).`);
    parts.push(
      probe?.manual
        ? `It is installed by hand: ${probe.manual}`
        : `FRIDAY installs it with ${entry.method === "winget" ? "winget" : entry.method}${view.latestKnown(entry) ? `, newest ${view.latestOf(entry)}` : ""}.`,
    );
  } else {
    parts.push(
      `${entry.pkg} ${installed === "installed" ? "is installed" : `is at ${installed}`}${probe?.path ? ` (${probe.path})` : ""}.`,
    );
    if (status === "Update available")
      parts.push(`Newest is ${view.latestOf(entry)}, so an update is available.`);
    else if (view.latestKnown(entry)) parts.push("It is up to date.");
    else parts.push("No source names a newer version.");
    if (probe && !["Ready", "Running"].includes(probe.status))
      parts.push(`Health check: ${probe.status}.`);
  }
  if (service) {
    parts.push(
      service.running
        ? `Its service is running${service.ownedByFriday ? " (I started it)" : ""}.`
        : service.installed
          ? "Its service is stopped."
          : "",
    );
  }
  return parts.filter(Boolean).join(" ");
}

const HAS = (re: RegExp, text: string) => re.test(text);

/* ------------------------------------------------------------------ the root index: where, what setup put, the folder
 * "X kahan install hai", "where is X installed", "X कहाँ है"; "setup ne kya install kiya", "what did setup install",
 * "सेटअप ने क्या इंस्टॉल किया"; "root folder me kya hai", "what is in the FRIDAY folder", "रूट फ़ोल्डर में क्या है".
 * Answered from the root index (and the Install Manager's own probe for a tool the index has not listed), never guessed.
 */

const WHERE: RegExp[] = [
  /^where (?:is|are) (?:the |my )?(.+?) (?:installed|kept|stored|located|saved|on (?:this|my) (?:pc|computer|disk))$/,
  /^where did (?:the )?setup (?:put|install) (?:the |my )?(.+)$/,
  /^(.+?) (?:kahan|kahaan|kaha|kahan pe|kidhar) (?:par |pe |me |mein )?(?:install(?:ed)?|rakha|rakhi|rakhe|pada|padi|save|saved)?\s*(?:hua |kiya )?(?:hai|hain|he|h)?(?: kya)?$/u,
  /^(.+?) (?:कहाँ|कहां|किधर) (?:पर |पे |में )?(?:इंस्टॉल|इंस्टाल|रखा|रखी|रखे|पड़ा|पड़ी|सेव)?\s*(?:हुआ |किया |है|हैं)?\s*(?:है|हैं)?$/u,
];

const SETUP_ASK: RegExp[] = [
  /\bwhat (?:did|has) (?:the )?setup (?:install(?:ed)?|put|set up|download(?:ed)?)\b/,
  /\bwhat (?:was|got) installed by (?:the )?setup\b/,
  /\bsetup ne kya(?: kya)? (?:install|dala|daala|lagaya|download|set ?up)/,
  /सेटअप ने क्या(?: क्या)? (?:इंस्टॉल|इंस्टाल|डाला|लगाया|डाउनलोड)/u,
];

const ROOT_ASK: RegExp[] = [
  /\bwhat(?:'s| is) (?:in|inside) (?:the |my )?(?:friday |root )+folder\b/,
  /\b(?:list|show) (?:the |my )?(?:friday |root )+folder\b/,
  /\b(?:root|friday) folder (?:me|mein|main|ke andar) kya(?: kya)? (?:hai|hain|rakha|pada|install)/,
  /(?:रूट|फ्राइडे) (?:फ़ोल्डर|फोल्डर) (?:में|के अंदर) क्या/u,
];

/** Words of a name worth matching (two letters or more; "the", "model", Hindi particles left out). */
const nameWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/\b(?:the|my|a|an|model|models|tool|ka|ki|ke|wala|wali)\b/g, " ")
    .split(/[^\p{L}\p{N}.+-]+/u)
    .filter((word) => word.length >= 2);

function rowsNamed(name: string, rows: readonly InventoryRow[]): InventoryRow[] {
  const wanted = nameWords(name);
  if (!wanted.length) return [];
  return rows.filter((row) => {
    // A speech size answers to the words the owner uses for it (whisper, speech, voice, awaaz, the ear).
    const speech = row.home === "friday-speech" ? " whisper speech voice stt awaaz awaz ear" : "";
    const hay =
      `${row.id} ${row.fridayName || ""} ${row.name || ""} ${row.category} ${row.path || ""}${speech}`.toLowerCase();
    return wanted.every((word) => hay.includes(word));
  });
}

function whereAnswer(name: string, view: InstallerView): string | null {
  const estate = view.estate;
  const hits = estate ? rowsNamed(name, estate.rows) : [];
  if (hits.length && estate) {
    const shown = hits.slice(0, 4).map((row) => estate.line(row));
    const more = hits.length > 4 ? ` And ${hits.length - 4} more.` : "";
    return `From the root index: ${shown.join("; ")}.${more}`;
  }
  // A tool the index has not listed yet: the Install Manager's own probe says where it is.
  const entry = view.match(name);
  if (entry) return view.scanned || !view.desktop ? describe(view, entry) : NOT_SCANNED;
  return null;
}

function setupAnswer(view: InstallerView): string {
  const estate = view.estate;
  if (!estate) return "What setup installed is in the root index, which needs the desktop app.";
  if (!estate.rows.length) return "I have not read the root index yet. Ask again in a moment.";
  if (!estate.setup?.found)
    return "No setup record is in this FRIDAY folder, so I cannot say what setup did here.";
  if (estate.setup.stale)
    return "The setup record in this folder was written on another PC, so I do not trust it for this one.";
  const recorded = estate.rows.filter((row) => row.setup);
  const ready = recorded
    .filter((row) => row.installed === true)
    .map((row) => row.fridayName || row.id);
  const noted = recorded
    .filter((row) => row.installed !== true || row.setup?.note)
    .map((row) => `${row.fridayName || row.id} (${row.setup?.note || row.status})`);
  return [
    `Setup recorded ${estate.setup.records} item(s).`,
    ready.length
      ? `Ready and in use: ${list(ready, 12)}.`
      : "None of them reads Ready on disk now.",
    noted.length ? `Not ready: ${list(noted, 6)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function rootAnswer(view: InstallerView): string {
  const estate = view.estate;
  if (!estate) return "The root index needs the desktop app.";
  if (!estate.rows.length) return "I have not read the root index yet. Ask again in a moment.";
  const byHome = new Map<string, { ready: number; total: number }>();
  for (const row of estate.rows) {
    const at = byHome.get(row.home) ?? { ready: 0, total: 0 };
    at.total += 1;
    if (row.installed === true) at.ready += 1;
    byHome.set(row.home, at);
  }
  const inside = [...byHome].filter(([home]) => estate.inRoot(home) !== false);
  const outside = [...byHome].filter(([home]) => estate.inRoot(home) === false);
  const fmt = (rows: [string, { ready: number; total: number }][]) =>
    list(
      rows.map(([home, n]) => `${home} ${n.ready}/${n.total} ready`),
      10,
    );
  const ready = estate.rows.filter((row) => row.installed === true).length;
  return [
    `The root index lists ${estate.rows.length} item(s), ${ready} ready.`,
    inside.length ? `In the FRIDAY folder: ${fmt(inside)}.` : "",
    outside.length ? `Elsewhere on this PC: ${fmt(outside)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function answerInstallerQuestion(text: string, view: InstallerView): string | null {
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[?.!।]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length < 6 || t.length > 160) return null;
  // Only a clear, short, direct question gets a fixed answer; a whole sentence goes to the chat model.
  if (!isDirectAsk(t)) return null;

  if (SETUP_ASK.some((re) => re.test(t))) return setupAnswer(view);
  if (ROOT_ASK.some((re) => re.test(t))) return rootAnswer(view);
  for (const re of WHERE) {
    const hit = re.exec(t);
    if (!hit?.[1]) continue;
    const answer = whereAnswer(hit[1], view);
    if (answer) return answer;
    break;
  }

  // One tool: "is git installed", "version of node", "tell me about ffmpeg", "node ka version".
  const single =
    /^(?:is|are)\s+(.+?)\s+installed\??$/.exec(t) ||
    /^(?:what\s+)?version\s+of\s+(.+?)(?:\s+do\s+i\s+have)?\??$/.exec(t) ||
    /^(?:tell me about|details of|info on|status of)\s+(.+)$/.exec(t) ||
    /^(.+?)\s+(?:installed hai(?: kya)?|ka version|ki details|kaisa hai)\??$/.exec(t);
  if (single) {
    const entry = view.match(single[1]!);
    if (!entry) return null;
    return view.scanned || !view.desktop ? describe(view, entry) : NOT_SCANNED;
  }

  const scope = HAS(
    /\b(tools?|packages?|software|runtimes?|install manager|installs?|setup|programs?|dependencies)\b/,
    t,
  );
  const asks = HAS(
    /\b(which|what|kaun|kya|koi|any|list|show|dikha\w*|batao|bata\w*|kitne|how many)\b/,
    t,
  );

  if (
    HAS(/\b(services?|running|chal rah\w*|background)\b/, t) &&
    (scope || HAS(/\bservices?\b/, t)) &&
    asks
  ) {
    if (!view.services.length)
      return view.desktop ? "I have not read the services yet." : "Services need the desktop app.";
    const on = view.services
      .filter((s) => s.running)
      .map((s) => `${s.id}${s.ownedByFriday ? " (mine)" : ""}`);
    const off = view.services.filter((s) => s.installed && !s.running).map((s) => s.id);
    return [
      on.length ? `Running: ${list(on)}.` : "No tool service is running.",
      off.length ? `Installed but stopped: ${list(off)}. Say "start <name>" to run one.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (!scope || !asks) return null;
  if (view.desktop && !view.scanned) return NOT_SCANNED;

  if (HAS(/\b(broken|not working|failed|errors?|problems?|kharab|issues?|wrong)\b/, t)) {
    const bad = view.entries
      .filter((e) => {
        const probe = view.probe(e.pkg);
        return (
          view.installedVersion(e.pkg) && probe && !["Ready", "Running"].includes(probe.status)
        );
      })
      .map((e) => `${e.pkg} (${view.probe(e.pkg)!.status})`);
    const missing = view.entries
      .filter((e) => e.requirement === "required" && !view.installedVersion(e.pkg))
      .map((e) => e.pkg);
    const failed = view.failedJobs.map((j) => `${j.pkg}: ${j.detail}`);
    const out = [
      bad.length ? `Installed but not healthy: ${list(bad)}.` : "",
      missing.length ? `Required and missing: ${list(missing)}.` : "",
      failed.length ? `Last install problems: ${list(failed, 4)}.` : "",
    ].filter(Boolean);
    return out.length
      ? out.join(" ")
      : "Nothing is broken that I can see: every installed tool answers and the required set is present.";
  }
  if (HAS(/\b(updates?|outdated|old versions?|purane|upgrades?)\b/, t)) {
    const rows = view.entries
      .filter((e) => view.statusOf(e) === "Update available")
      .map((e) => `${e.pkg} ${view.installedVersion(e.pkg)} → ${view.latestOf(e)}`);
    return rows.length
      ? `${rows.length} update(s) available: ${list(rows)}. Say "update all" to apply them.`
      : "Everything installed is up to date.";
  }
  if (HAS(/\b(missing|not installed|nahi hai|need to install|should i install|chahiye)\b/, t)) {
    const gone = view.entries.filter(
      (e) => !view.installedVersion(e.pkg) && e.method !== "api-key",
    );
    const required = gone.filter((e) => e.requirement === "required").map((e) => e.pkg);
    const recommended = gone.filter((e) => e.requirement === "recommended").map((e) => e.pkg);
    if (!required.length && !recommended.length)
      return "Every required and recommended tool is installed.";
    return [
      required.length
        ? `Required and missing: ${list(required)}. Say "install required".`
        : "Every required tool is installed.",
      recommended.length ? `Recommended: ${list(recommended)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (HAS(/\b(installed|detected|have|hain)\b/, t)) {
    const have = view.entries.filter((e) => view.installedVersion(e.pkg));
    return `${have.length} of ${view.entries.length} tools are installed: ${list(
      have.map((e) => e.pkg),
      12,
    )}.`;
  }
  return null;
}
