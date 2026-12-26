/**
 * FRIDAY · her folder, in words
 *
 * "Whose is this file", "meri chats kahan hai", "where do I put a skill", "update ke baad kya badla", "is anything
 * missing", "repair your files", "tidy your folder": answered from the one table of the folder (electron/friday-contract.cjs)
 * and the last look at the disk (electron/folder-report.cjs), without a model, in the owner's language. Nothing is moved
 * or written here: a tidying and a repair become one request that waits for his yes, and a tidying can be taken back.
 */
import { listCapabilities } from "./capability-trees";
import { isDesktopApp } from "./desktop";
import { ageText } from "./self-atlas";
import { CAPABILITY_TREES, CAPABILITY_WORDS, isNamedBy } from "./brain/capability-words";
import { placeIn, WHERE_IS, WHERE_TO_PUT } from "./brain/folder-questions";
import { governance } from "./self/governance";

export type FolderRowState =
  "missing" | "changed" | "misplaced" | "stale" | "duplicate" | "stray" | "unknown";
export type FolderFinding = {
  path: string;
  /** "app": a file of the installed program. "root": in the FRIDAY folder. */
  where: "app" | "root";
  kind: string;
  state: FolderRowState;
  why: string;
  fix: "repair" | "tidy" | "name";
  same?: string;
  to?: string;
  bytes?: number;
};
type Named = { id: string; name: string };
export type FolderReport = {
  ok: boolean;
  at: number;
  version: string;
  /** "none": FRIDAY runs from source, so there is no installed app to check. */
  how: "files" | "items" | "none";
  counts: Record<FolderRowState | "checked" | "his", number>;
  rows: FolderFinding[];
  more?: number;
  update?: {
    from: string;
    to: string;
    at: number;
    added: Named[];
    updated: Named[];
    removed: Named[];
  };
  /** What the last update of the FRIDAY folder (the CMD update) changed there. */
  folderUpdate?: {
    at: number;
    from: string;
    to: string;
    files: { added?: number; changed?: number; removed?: number };
    added: string[];
    updated: string[];
    removed: string[];
    edits: number;
    replacedEdits: string[];
  };
  notes?: string[];
  lastTidy?: { id: string; at: number; moved: number } | null;
};
export type Whose = {
  ok: boolean;
  inside: boolean;
  path: string;
  exists?: boolean;
  root?: boolean;
  kind?: string;
  hers?: boolean;
  label?: string;
  about?: string;
  update?: string;
  uninstallKeep?: string;
  backup?: boolean;
  /** A folder that holds both: the places of each in it. */
  both?: { hers: string[]; his: string[] };
  note?: string;
};
export type FolderMapRow = {
  path: string;
  label: string;
  title: string;
  about: string;
  here: boolean;
};
type Left = { path: string; why: string };
type Done = {
  ok: boolean;
  error?: string;
  id?: string;
  moved?: { from: string; to: string }[];
  back?: string[];
  repaired?: string[];
  left?: Left[];
  setup?: string;
  report?: FolderReport;
};

type Bridge = { selfFolder?: (op: string, value?: unknown) => Promise<unknown> };
const bridge = (): Bridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: Bridge }).friday ?? null);
const ask = async <T>(op: string, value?: unknown): Promise<T | null> =>
  ((await bridge()?.selfFolder?.(op, value)) as T | null | undefined) ?? null;

/** The desktop app is here, so there is a folder to look at. */
export const folderReachable = (): boolean => isDesktopApp() && Boolean(bridge()?.selfFolder);
const isReport = (value: unknown): value is FolderReport =>
  Boolean(value && typeof value === "object" && "counts" in value && "rows" in value);

/** The last look; `fresh` looks again now, `deep` reads every file of the installed app. */
export async function folderReport(
  options: { fresh?: boolean; deep?: boolean } = {},
): Promise<FolderReport | null> {
  const last = options.fresh || options.deep ? null : await ask("last");
  const seen = isReport(last) ? last : await ask("look", options.deep === true);
  return isReport(seen) ? seen : null;
}
export const folderMap = () => ask<{ ok: boolean; root: string; rows: FolderMapRow[] }>("map");
export const whoseIs = (path: string) => ask<Whose>("whose", path);

/* ------------------------------------------------------------------ the language of the answer */

const HINDI = /\p{Script=Devanagari}/u;
const HINGLISH =
  /\b(?:hai|hain|kya|kaun\w*|kahan|kidhar|mer[aei]|maine|tumhar[aei]|apn[aei]|kiya|karo|kar\s*do|dikhao|batao|rakh\w*|daal\w*|saaf|theek|thik|badla|wapas|kisk[aei])\b/i;
/** The answer in English, Hinglish or Hindi, as he asked. */
const say = (text: string, en: string, hinglish: string, hi: string): string =>
  HINDI.test(text) ? hi : HINGLISH.test(text) ? hinglish : en;

const NO_DESKTOP = (text: string) =>
  say(
    text,
    "I can look into my folder only in the desktop app, and I will not guess.",
    "Apna folder main sirf desktop app me dekh sakti hoon, andaza nahi lagaungi.",
    "अपना फ़ोल्डर मैं सिर्फ़ डेस्कटॉप ऐप में देख सकती हूँ, अंदाज़ा नहीं लगाऊँगी।",
  );

/** "a, b, c and 4 more" */
const listed = (names: string[], max = 5): string =>
  `${names.slice(0, max).join(", ")}${names.length > max ? ` (+${names.length - max})` : ""}`;

/* ------------------------------------------------------------------ is all well */

const STATE_LINE: Record<FolderRowState, [string, string, string]> = {
  missing: ["Missing from the installed app", "Installed app se gayab", "इंस्टॉल किए ऐप से ग़ायब"],
  changed: [
    "Changed or damaged in the installed app",
    "Installed app me badli ya kharab",
    "इंस्टॉल किए ऐप में बदली या ख़राब",
  ],
  misplaced: [
    "Yours, but between my own files",
    "Tumhari hai, par meri files ke beech rakhi hai",
    "आपकी है, पर मेरी फ़ाइलों के बीच रखी है",
  ],
  stale: ["Left over", "Bacha hua purana", "पुराना बचा हुआ"],
  duplicate: ["There twice", "Do baar rakhi hai", "दो बार रखी है"],
  stray: ["Waits for you", "Tumhara intezar kar rahi hai", "आपका इंतज़ार कर रही है"],
  unknown: [
    "Not mine, so yours; I never touch it",
    "Meri nahi, isliye tumhari; main ise kabhi nahi chhuti",
    "मेरी नहीं, इसलिए आपकी; मैं इसे कभी नहीं छूती",
  ],
};
const shownPath = (row: FolderFinding): string =>
  `${row.where === "app" ? "App/resources/" : ""}${row.path}${row.same ? ` = ${row.same}` : ""}${row.to ? ` → ${row.to}` : ""}`;

function findings(text: string, seen: FolderReport, states: FolderRowState[]): string[] {
  return states.flatMap((state) => {
    const rows = seen.rows.filter((row) => row.state === state);
    return rows.length
      ? [
          `${say(text, ...STATE_LINE[state])} (${seen.counts[state]}): ${listed(rows.map(shownPath))}`,
        ]
      : [];
  });
}

const allThere = (text: string, seen: FolderReport): string =>
  seen.how === "none"
    ? say(
        text,
        "I run from the source folder here, so there is no installed app to check.",
        "Yahan main source folder se chal rahi hoon, isliye check karne ko koi installed app nahi hai.",
        "यहाँ मैं सोर्स फ़ोल्डर से चल रही हूँ, इसलिए जाँचने को कोई इंस्टॉल किया ऐप नहीं है।",
      )
    : seen.counts.missing + seen.counts.changed
      ? ""
      : say(
          text,
          `All ${seen.counts.checked} ${seen.how === "files" ? "files" : "parts"} of my program are there, as version ${seen.version} brought them.`,
          `Mere program ki saari ${seen.counts.checked} ${seen.how === "files" ? "files" : "cheezein"} maujood hain, jaisi version ${seen.version} laya tha.`,
          `मेरे प्रोग्राम की सभी ${seen.counts.checked} ${seen.how === "files" ? "फ़ाइलें" : "चीज़ें"} मौजूद हैं, जैसी वर्शन ${seen.version} लाया था।`,
        );

/** "Is anything missing or misplaced", "tumhari koi file gayab hai": a fresh look, every file read. */
export async function describeFolderHealth(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const seen = await folderReport({ deep: true });
  if (!seen)
    return say(
      text,
      "I could not look into my folder just now. Try again in a moment.",
      "Abhi apna folder nahi dekh payi. Thodi der me phir poochho.",
      "अभी अपना फ़ोल्डर नहीं देख पाई। थोड़ी देर में फिर पूछिए।",
    );
  const { missing, changed, misplaced, stale, duplicate } = seen.counts;
  const lines = findings(text, seen, [
    "missing",
    "changed",
    "misplaced",
    "stale",
    "duplicate",
    "stray",
    "unknown",
  ]);
  return [
    allThere(text, seen),
    ...lines,
    ...(missing + changed + misplaced + stale + duplicate === 0
      ? [
          say(
            text,
            "Nothing is misplaced, left over or there twice.",
            "Kuch bhi galat jagah, bacha hua ya do baar nahi hai.",
            "कुछ भी ग़लत जगह, बचा हुआ या दो बार नहीं है।",
          ),
        ]
      : []),
    ...(missing + changed
      ? [
          say(
            text,
            'Say "repair your files" and I put them back from a copy with the right checksum.',
            '"Apni files theek karo" bolo, main sahi checksum wali copy se wapas rakh dungi.',
            '"अपनी फ़ाइलें ठीक करो" कहिए, मैं सही चेकसम वाली कॉपी से वापस रख दूँगी।',
          ),
        ]
      : []),
    ...(misplaced + stale + duplicate
      ? [
          say(
            text,
            'Say "tidy your folder" and I ask you once, move them, and can take it back.',
            '"Apna folder saaf karo" bolo, main ek baar poochh kar hataungi aur wapas bhi la sakti hoon.',
            '"अपना फ़ोल्डर साफ़ करो" कहिए, मैं एक बार पूछकर हटाऊँगी और वापस भी ला सकती हूँ।',
          ),
        ]
      : []),
    ...(seen.notes ?? []),
  ]
    .filter(Boolean)
    .join("\n");
}

/* ------------------------------------------------------------------ what an update changed */

/** The CMD update of the folder, when it is newer than what the app itself last saw. */
function folderUpdateLines(text: string, seen: FolderReport): string[] {
  const last = seen.folderUpdate;
  if (!last || (seen.update && seen.update.at > last.at)) return [];
  const { added = 0, changed = 0, removed = 0 } = last.files;
  const step = last.from && last.from !== last.to ? `${last.from} → ${last.to}` : last.to;
  const row = (name: string, names: string[]) =>
    names.length ? [`${name} ${names.length}: ${listed(names)}`] : [];
  return [
    say(
      text,
      `The last update of the FRIDAY folder (${ageText(last.at)}, version ${step}): ${added} files new, ${changed} replaced, ${removed} not needed any more.`,
      `FRIDAY folder ka pichhla update (${ageText(last.at)}, version ${step}): ${added} files nayi, ${changed} badli, ${removed} ab nahi chahiye.`,
      `FRIDAY फ़ोल्डर का पिछला अपडेट (${ageText(last.at)}, वर्शन ${step}): ${added} फ़ाइलें नई, ${changed} बदलीं, ${removed} अब नहीं चाहिए।`,
    ),
    ...row(say(text, "New", "Naye", "नए"), last.added),
    ...row(say(text, "Updated", "Badle hue", "बदले हुए"), last.updated),
    ...row(say(text, "Not part of it any more", "Ab isme nahi", "अब इसमें नहीं"), last.removed),
    ...(last.edits
      ? [
          say(
            text,
            `${last.edits} edits of yours in my own files stayed.`,
            `Meri files me tumhare ${last.edits} badlav wahin rahe.`,
            `मेरी फ़ाइलों में आपके ${last.edits} बदलाव वहीं रहे।`,
          ),
        ]
      : []),
    ...(last.replacedEdits.length
      ? [
          say(
            text,
            `Replaced, and your version is kept in backup: ${listed(last.replacedEdits)}`,
            `Badli gayi, tumhari wali backup me hai: ${listed(last.replacedEdits)}`,
            `बदली गईं, आपकी वाली बैकअप में है: ${listed(last.replacedEdits)}`,
          ),
        ]
      : []),
    ...(seen.how === "none"
      ? []
      : [
          say(
            text,
            "The app has it once the EXE is built and installed.",
            "App me ye EXE banane aur install karne ke baad aata hai.",
            "ऐप में यह EXE बनाने और इंस्टॉल करने के बाद आता है।",
          ),
        ]),
  ];
}

export async function describeUpdateChanges(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const seen = await folderReport({ fresh: true });
  if (!seen) return describeFolderHealth(text);
  const { update } = seen;
  const names = (rows: Named[]) =>
    `${rows.length}${rows.length ? `: ${listed(rows.map((row) => row.name))}` : ""}`;
  const inFolder = folderUpdateLines(text, seen);
  return [
    ...inFolder,
    update
      ? say(
          text,
          `The last update brought ${update.from && update.from !== update.to ? `version ${update.from} to ${update.to}` : `a new build of version ${update.to}`} (${ageText(update.at)}).`,
          `Pichhla update ${update.from && update.from !== update.to ? `version ${update.from} se ${update.to}` : `version ${update.to} ka naya build`} laya (${ageText(update.at)}).`,
          `पिछला अपडेट ${update.from && update.from !== update.to ? `वर्शन ${update.from} से ${update.to}` : `वर्शन ${update.to} का नया बिल्ड`} लाया (${ageText(update.at)})।`,
        )
      : inFolder.length
        ? ""
        : say(
            text,
            `This is version ${seen.version}. I have kept no record of a version before it on this PC, so I cannot compare; What's New lists what the version brings.`,
            `Ye version ${seen.version} hai. Is PC par isse pehle ke version ka mere paas record nahi hai, isliye compare nahi kar sakti; What's New me likha hai ki version kya laya.`,
            `यह वर्शन ${seen.version} है। इस PC पर इससे पहले के वर्शन का मेरे पास रिकॉर्ड नहीं है, इसलिए तुलना नहीं कर सकती; What's New में लिखा है कि वर्शन क्या लाया।`,
          ),
    ...(update
      ? [
          `${say(text, "New", "Naye", "नए")} ${names(update.added)}`,
          `${say(text, "Updated", "Badle hue", "बदले हुए")} ${names(update.updated)}`,
          `${say(text, "Not part of it any more", "Ab isme nahi", "अब इसमें नहीं")} ${names(update.removed)}`,
        ]
      : []),
    allThere(text, seen),
    ...findings(text, seen, ["missing", "changed"]),
    say(
      text,
      "Your settings, chats, memory, projects and own items were not touched.",
      "Tumhari settings, chats, memory, projects aur apni cheezein nahi chhui gayi.",
      "आपकी सेटिंग्स, चैट, मेमोरी, प्रोजेक्ट और अपनी चीज़ें नहीं छुई गईं।",
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

/* ------------------------------------------------------------------ whose is it */

/** A path in the line: quoted, with a slash, or a drive. */
const PATH_SAID =
  /["'`“]([^"'`”]{1,400})["'`”]|((?:[a-z]:)?(?:[\w.\-\p{Script=Devanagari}]+)?[\\/][\w.\-\\/()&\p{Script=Devanagari}]+[\\/]?|[\w.\-\p{Script=Devanagari}]+[\\/](?=[\s?.!]|$))/iu;
/** "Is the X folder yours", "config folder kiska hai", "whose is state". */
const NAME_SAID = [
  /(?:whose|who\s+owns)\s+(?:is\s+|are\s+)?(?:the\s+|this\s+)?(?:(?:file|folder|plugin|skill|tool|agent|workflow|module)\s+(?:is\s+)?)?["'`“]?([\w.\- ]{2,80}?)["'`”]?(?:\s+(?:file|folder))?\s*[?.!]*$/iu,
  /(?:^|\b(?:is|kya)\s+)(?:the\s+|ye\s+|yeh\s+)?([\w.\-\p{Script=Devanagari} ]{2,80}?)\s+(?:file|folder|फ़ाइल|फाइल|फ़ोल्डर|फोल्डर|plugin|skill|tool|agent|workflow|module)?\s*(?:kisk[aei]|kis\s+k[aei]|किसक[ाीे]|yours\s+or\s+mine|mine\s+or\s+yours|tumhar[aei]\s+hai\s+ya\s+mer[aei]|mer[aei]\s+hai\s+ya\s+tumhar[aei])/iu,
];
const POINTS =
  /^(?:file|folder|plugin|skill|tool|agent|workflow|module)$|^(?:this|that|it|ye|yeh|wo|woh|यह|ये|वह)(?:\s+(?:file|folder|plugin|one))?$/i;

/** What the line asks about: a path, or a name; "" when it only points or asks in general. */
export function thingAsked(text: string): string {
  const at = PATH_SAID.exec(text);
  const path = (at?.[1] ?? at?.[2] ?? "").trim();
  if (path) return path;
  for (const pattern of NAME_SAID) {
    const name = pattern.exec(text)?.[1]?.trim();
    if (name && !POINTS.test(name))
      return name.replace(/\s+(?:file|folder|plugin|skill|tool|agent|workflow|module)$/i, "");
  }
  return "";
}

const shipsOrHis = (text: string, name: string, one: string, hers: boolean, more = ""): string =>
  hers
    ? say(
        text,
        `${name} is mine: a ${one} that comes with FRIDAY. An update may replace it.${more}`,
        `${name} meri hai: FRIDAY ke saath aane wala ${one}. Update ise badal sakta hai.${more}`,
        `${name} मेरा है: FRIDAY के साथ आने वाला ${one}। अपडेट इसे बदल सकता है।${more}`,
      )
    : say(
        text,
        `${name} is yours: a ${one} you added. No update touches it.${more}`,
        `${name} tumhari hai: tumhara joda hua ${one}. Koi update ise nahi chhuta.${more}`,
        `${name} आपका है: आपका जोड़ा हुआ ${one}। कोई अपडेट इसे नहीं छूता।${more}`,
      );

export async function describeWhose(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const thing = thingAsked(text);
  if (!thing) return describeOwners(text);
  if (!/[\\/]/.test(thing)) {
    const items = (await listCapabilities())?.items ?? [];
    const item = items.find(
      (one) => !one.hidden && isNamedBy(thing, { id: one.id, name: one.name }),
    );
    if (item) {
      const { one } = CAPABILITY_WORDS[item.tree as keyof typeof CAPABILITY_WORDS];
      return shipsOrHis(
        text,
        item.name,
        one,
        item.origin === "app",
        item.status === "overridden" || item.status === "forked-stale"
          ? say(
              text,
              " It is your copy of one of mine.",
              " Ye meri ek cheez ki tumhari copy hai.",
              " यह मेरी एक चीज़ की आपकी कॉपी है।",
            )
          : "",
      );
    }
  }
  const found = await whoseIs(thing);
  if (!found?.ok) return NO_DESKTOP(text);
  if (!found.inside)
    return say(
      text,
      `${thing} is outside my FRIDAY folder, so it is yours. I made nothing of it mine, and no update or uninstall touches it.`,
      `${thing} mere FRIDAY folder ke bahar hai, isliye tumhara hai. Koi update ya uninstall ise nahi chhuta.`,
      `${thing} मेरे FRIDAY फ़ोल्डर के बाहर है, इसलिए आपका है। कोई अपडेट या अनइंस्टॉल इसे नहीं छूता।`,
    );
  if (found.root) return describeOwners(text);
  if (found.both) {
    const { hers, his } = found.both;
    return say(
      text,
      `${found.path} holds both. Mine: ${listed(hers, 6)}; an update replaces them. Yours: ${listed([...his, "every other name there"], 6)}; no update writes there.`,
      `${found.path} me dono hain. Meri: ${listed(hers, 6)}; update inhe badalta hai. Tumhari: ${listed([...his, "wahan ka har doosra naam"], 6)}; koi update wahan nahi likhta.`,
      `${found.path} में दोनों हैं। मेरी: ${listed(hers, 6)}; अपडेट इन्हें बदलता है। आपकी: ${listed([...his, "वहाँ का हर दूसरा नाम"], 6)}; कोई अपडेट वहाँ नहीं लिखता।`,
    );
  }
  const about = `${found.label}: ${found.about}`;
  const where = found.exists
    ? ""
    : say(text, " It is not there now.", " Abhi wahan nahi hai.", " अभी वहाँ नहीं है।");
  const note = found.note?.startsWith("misplaced:")
    ? say(
        text,
        ` It lies between my own; its right place is ${found.note.slice(10)}. Say "tidy your folder" and I move it.`,
        ` Ye meri cheezon ke beech rakhi hai; sahi jagah ${found.note.slice(10)} hai. "Apna folder saaf karo" bolo, main hata dungi.`,
        ` यह मेरी चीज़ों के बीच रखी है; सही जगह ${found.note.slice(10)} है। "अपना फ़ोल्डर साफ़ करो" कहिए, मैं हटा दूँगी।`,
      )
    : found.note === "left-behind"
      ? say(
          text,
          " An older FRIDAY left it here; it can be tidied away.",
          " Purani FRIDAY ise yahan chhod gayi; ise hataya ja sakta hai.",
          " पुरानी FRIDAY इसे यहाँ छोड़ गई; इसे हटाया जा सकता है।",
        )
      : "";
  const hers = found.hers || found.kind === "program" || found.kind === "generated";
  return (
    (hers
      ? say(
          text,
          `${found.path} is mine. ${about}. With an update it ${found.update}. When you uninstall and keep your data, it ${found.uninstallKeep}.`,
          `${found.path} meri hai. ${about}. Update me: ${found.update}. Data rakh kar uninstall me: ${found.uninstallKeep}.`,
          `${found.path} मेरा है। ${about}. अपडेट में: ${found.update}. डेटा रखकर अनइंस्टॉल में: ${found.uninstallKeep}.`,
        )
      : say(
          text,
          `${found.path} is yours. ${about}. No update writes there, and it stays when you uninstall and keep your data.`,
          `${found.path} tumhari hai. ${about}. Koi update wahan nahi likhta, aur data rakh kar uninstall karne par wahin rehti hai.`,
          `${found.path} आपका है। ${about}. कोई अपडेट वहाँ नहीं लिखता, और डेटा रखकर अनइंस्टॉल करने पर वहीं रहता है।`,
        )) +
    where +
    note
  );
}

/** "Which files are yours and which are mine": the map, in groups. */
async function describeOwners(text: string): Promise<string> {
  const map = await folderMap();
  if (!map?.rows) return NO_DESKTOP(text);
  const groups = new Map<string, string[]>();
  for (const row of map.rows)
    if (!row.path.slice(0, -1).includes("/"))
      groups.set(row.title, [...(groups.get(row.title) ?? []), row.path]);
  return [
    say(
      text,
      `My folder is ${map.root}. Its map stands in FRIDAY-FOLDERS.txt there; in short:`,
      `Mera folder ${map.root} hai. Uska naksha wahin FRIDAY-FOLDERS.txt me hai; chhote me:`,
      `मेरा फ़ोल्डर ${map.root} है। उसका नक्शा वहीं FRIDAY-FOLDERS.txt में है; संक्षेप में:`,
    ),
    ...[...groups].map(([title, paths]) => `${title}: ${listed(paths, 14)}`),
    say(
      text,
      'What I do not know there is yours. Ask about one: "whose is skills/custom".',
      'Jise main nahi jaanti wo tumhara hai. Ek ke baare me poochho: "skills/custom kiska hai".',
      'जिसे मैं नहीं जानती वह आपका है। एक के बारे में पूछिए: "skills/custom किसका है"।',
    ),
  ].join("\n");
}

/** "What did I add", "maine kya kya install kiya hai". */
export async function describeAdded(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const [index, seen, map] = await Promise.all([listCapabilities(), folderReport(), folderMap()]);
  // What FRIDAY placed for him at the first start is his to change, but he did not add it.
  const starters = new Set(
    (map?.rows ?? []).filter((row) => /^starter item/.test(row.about)).map((row) => row.path),
  );
  const mine = (index?.items ?? []).filter(
    (item) => item.origin === "workspace" && !item.hidden && !starters.has(`${item.id}/`),
  );
  const lines = CAPABILITY_TREES.flatMap((tree) => {
    const names = mine.filter((item) => item.tree === tree).map((item) => item.name);
    const { one, many } = CAPABILITY_WORDS[tree];
    return names.length
      ? [`${names.length} ${names.length === 1 ? one : many}: ${listed(names, 8)}`]
      : [];
  });
  const loose = (seen?.rows ?? []).filter((row) => row.state === "unknown").map((row) => row.path);
  return [
    lines.length
      ? say(text, "You added these parts:", "Tumne ye cheezein jodi hain:", "आपने ये चीज़ें जोड़ी हैं:")
      : say(
          text,
          "You have added no skill, plugin, tool, agent, workflow or module; all there are came with me.",
          "Tumne koi skill, plugin, tool, agent, workflow ya module nahi joda; sab mere saath aaye hain.",
          "आपने कोई स्किल, प्लगइन, टूल, एजेंट, वर्कफ़्लो या मॉड्यूल नहीं जोड़ा; सब मेरे साथ आए हैं।",
        ),
    ...lines,
    ...(loose.length
      ? [
          `${say(text, "Files and folders of yours in the FRIDAY folder", "FRIDAY folder me tumhari files aur folder", "FRIDAY फ़ोल्डर में आपकी फ़ाइलें और फ़ोल्डर")}: ${listed(loose, 8)}`,
        ]
      : []),
    say(
      text,
      "Programs, engines and models that were installed or downloaded are on the page Install Manager, with their place.",
      "Install ya download kiye program, engine aur model Install Manager page par hain, unki jagah ke saath.",
      "इंस्टॉल या डाउनलोड किए प्रोग्राम, इंजन और मॉडल Install Manager पेज पर हैं, उनकी जगह के साथ।",
    ),
  ].join("\n");
}

/* ------------------------------------------------------------------ where is my, where do I put */

const fullPath = (root: string, rel: string): string => {
  const sep = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}${rel.replace(/\/$/, "").split("/").join(sep)}`;
};

export async function describeWhereMine(text: string): Promise<string> {
  const found = placeIn(WHERE_IS, text);
  const map = folderReachable() ? await folderMap() : null;
  if (!found || !map?.rows) return NO_DESKTOP(text);
  const places = found.place.at.map((at) => {
    const row = map.rows.find((one) => one.path === at);
    return `${fullPath(map.root, at)}${row ? ` (${row.about})` : ""}`;
  });
  return say(
    text,
    `Your ${found.word}: ${places.join("; ")}. You see them on the page ${found.place.page}. No update writes there.`,
    `Tumhari ${found.word}: ${places.join("; ")}. Dekhne ke liye page ${found.place.page}. Koi update wahan nahi likhta.`,
    `आपकी ${found.word}: ${places.join("; ")}. देखने के लिए पेज ${found.place.page}। कोई अपडेट वहाँ नहीं लिखता।`,
  );
}

export async function describeWhereToPut(text: string): Promise<string> {
  const found = placeIn(WHERE_TO_PUT, text);
  const map = folderReachable() ? await folderMap() : null;
  if (!found || !map?.rows) return NO_DESKTOP(text);
  const { page, put } = found.place;
  const byPage = say(
    text,
    `Best on the page ${page}: it is checked there and put in its place.`,
    `Sabse achha page ${page} se: wahan check hokar sahi jagah rakhi jati hai.`,
    `सबसे अच्छा पेज ${page} से: वहाँ जाँच होकर सही जगह रखी जाती है।`,
  );
  return put
    ? `${byPage} ${say(
        text,
        `By hand it goes into ${fullPath(map.root, put)}; that folder is yours and no update touches it.`,
        `Haath se rakhna ho to ${fullPath(map.root, put)} me; wo folder tumhara hai, koi update use nahi chhuta.`,
        `हाथ से रखना हो तो ${fullPath(map.root, put)} में; वह फ़ोल्डर आपका है, कोई अपडेट उसे नहीं छूता।`,
      )}`
    : `${byPage} ${say(
        text,
        "Please do not copy it into the folder by hand: I keep a list of what is there.",
        "Ise haath se folder me mat rakho: wahan kya hai, uski main list rakhti hoon.",
        "इसे हाथ से फ़ोल्डर में मत रखिए: वहाँ क्या है, उसकी मैं सूची रखती हूँ।",
      )}`;
}

/* ------------------------------------------------------------------ tidy and repair */

const leftLine = (left: Left[] = []): string =>
  left.length ? `; stayed: ${left.map((row) => `${row.path} (${row.why})`).join("; ")}` : "";

/** What one press or one yes does; the page and the chat use the same three. */
export async function tidyNow(
  rows: FolderFinding[],
): Promise<{ ok: boolean; detail: string; id: string }> {
  const done = await ask<Done>(
    "tidy",
    rows.map((row) => row.path),
  );
  const moved = done?.moved?.length ?? 0;
  return {
    ok: moved > 0,
    id: done?.id ?? "",
    detail: moved
      ? `moved ${moved}, kept in backup/${done!.id}${leftLine(done!.left)}`
      : (done?.error ?? `nothing was moved${leftLine(done?.left)}`),
  };
}
export async function undoTidyNow(id = ""): Promise<{ ok: boolean; detail: string }> {
  const done = await ask<Done>("undo", id);
  return {
    ok: Boolean(done?.ok),
    detail: `put back ${done?.back?.length ?? 0}${leftLine(done?.left)}`,
  };
}
export async function repairNow(): Promise<{ ok: boolean; detail: string }> {
  const done = await ask<Done>("repair");
  const setup = done?.setup ? `. Run ${done.setup} for the rest: it keeps your data` : "";
  return {
    ok: Boolean(done?.ok),
    detail: done?.error ?? `put back ${done?.repaired?.length ?? 0}${leftLine(done?.left)}${setup}`,
  };
}

/** Files one request with exactly these rows; the desktop looks at each again before it moves it. */
export function requestTidy(rows: FolderFinding[]) {
  const paths = rows.map((row) => row.path);
  return governance.submit({
    kind: "repair",
    title: `Tidy the FRIDAY folder: ${paths.length} thing${paths.length === 1 ? "" : "s"}`,
    rationale: `Moves only these, and one Undo takes all of it back. Nothing is deleted: ${rows
      .map((row) => `${shownPath(row)} (${row.why})`)
      .join("; ")}`,
    risk: "review",
    evidence: paths.slice(0, 40),
    apply: async () => {
      const { ok, detail, id } = await tidyNow(rows);
      return { ok, detail, ...(id ? { checkpoint: id } : {}) };
    },
    rollback: (checkpoint) => undoTidyNow(checkpoint ?? ""),
  });
}

/** Said to the owner while his request waits, or done at once when his autonomy dial is on Full. */
const asked = (text: string): string =>
  say(
    text,
    "It waits for your yes in Self-management → Approvals (with Full autonomy it is done at once). Nothing is deleted.",
    "Tumhari haan ka intezar hai: Self-management → Approvals (Full autonomy par turant ho jata hai). Kuch delete nahi hota.",
    "आपकी हाँ का इंतज़ार है: Self-management → Approvals (Full autonomy पर तुरंत हो जाता है)। कुछ डिलीट नहीं होता।",
  );

export async function describeTidy(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const seen = await folderReport({ fresh: true });
  const rows = (seen?.rows ?? []).filter((row) => row.fix === "tidy");
  if (!seen) return describeFolderHealth(text);
  if (!rows.length)
    return [
      say(
        text,
        "There is nothing to tidy: nothing is misplaced, left over or there twice.",
        "Saaf karne ko kuch nahi: kuch bhi galat jagah, bacha hua ya do baar nahi hai.",
        "साफ़ करने को कुछ नहीं: कुछ भी ग़लत जगह, बचा हुआ या दो बार नहीं है।",
      ),
      ...findings(text, seen, ["stray", "unknown"]),
    ].join("\n");
  void requestTidy(rows).catch(() => undefined);
  return [
    say(
      text,
      `I would move ${rows.length}:`,
      `Main ye ${rows.length} hataungi:`,
      `मैं ये ${rows.length} हटाऊँगी:`,
    ),
    ...findings(text, { ...seen, rows }, ["misplaced", "stale", "duplicate"]),
    asked(text),
    say(
      text,
      'To take it back: "undo the tidying".',
      'Wapas lane ke liye: "safai wapas karo".',
      'वापस लाने के लिए: "सफ़ाई वापस करो"।',
    ),
  ].join("\n");
}

export async function undoTidying(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const done = await ask<Done>("undo", "");
  if (!done?.back?.length)
    return say(
      text,
      `There was nothing to take back${leftLine(done?.left)}.`,
      `Wapas lane ko kuch nahi tha${leftLine(done?.left)}.`,
      `वापस लाने को कुछ नहीं था${leftLine(done?.left)}।`,
    );
  return say(
    text,
    `Everything of the last tidying is back in its place: ${listed(done.back)}${leftLine(done.left)}.`,
    `Pichhli safai ki cheezein wapas apni jagah par hain: ${listed(done.back)}${leftLine(done.left)}.`,
    `पिछली सफ़ाई की चीज़ें वापस अपनी जगह पर हैं: ${listed(done.back)}${leftLine(done.left)}।`,
  );
}

export function requestRepair(rows: FolderFinding[]) {
  return governance.submit({
    kind: "repair",
    title: `Repair FRIDAY's own files: ${rows.length}`,
    rationale: `Puts back only files of the installed app, only from a copy whose checksum is the one of this version. A changed file is kept in backup first: ${listed(
      rows.map(shownPath),
      12,
    )}`,
    risk: "review",
    evidence: rows.map((row) => row.path).slice(0, 40),
    apply: repairNow,
  });
}

export async function describeRepair(text: string): Promise<string> {
  if (!folderReachable()) return NO_DESKTOP(text);
  const seen = await folderReport({ deep: true });
  if (!seen) return describeFolderHealth(text);
  const rows = seen.rows.filter((row) => row.fix === "repair");
  if (!rows.length)
    return [
      allThere(text, seen),
      say(
        text,
        "There is nothing to repair.",
        "Theek karne ko kuch nahi hai.",
        "ठीक करने को कुछ नहीं है।",
      ),
    ].join("\n");
  if (seen.how !== "files")
    return [
      ...findings(text, seen, ["missing", "changed"]),
      say(
        text,
        "This build has no checksum of each file, so I repair nothing from a copy I cannot prove. Run Setup of this version again: it keeps your data.",
        "Is build me har file ka checksum nahi hai, isliye bina saboot ki copy se kuch theek nahi karungi. Isi version ka Setup phir chalao: data wahin rehta hai.",
        "इस बिल्ड में हर फ़ाइल का चेकसम नहीं है, इसलिए बिना सबूत की कॉपी से कुछ ठीक नहीं करूँगी। इसी वर्शन का Setup फिर चलाइए: डेटा वहीं रहता है।",
      ),
    ].join("\n");
  void requestRepair(rows).catch(() => undefined);
  return [...findings(text, seen, ["missing", "changed"]), asked(text)].join("\n");
}
