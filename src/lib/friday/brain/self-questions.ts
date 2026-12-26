/**
 * FRIDAY · questions about herself
 *
 * "Which EXE are you?", "meri pc slow kyun hai?", "kya tum khush ho?", "apni problem khud fix karo",
 * "tumne ye kyun kiya?" — in English and Hinglish. This is only the front door: every topic hands off to the
 * answerer that already owns the facts (Self Atlas, PC awareness, self-diagnosis, affect, identity, the decision
 * trace, the experience store). Nothing is invented here, and nothing is changed: a fix is filed as a proposal
 * that waits for the owner's approval, exactly as the background self-check does.
 */

import { APP_VERSION } from "../version";
import { affect } from "./affect";
import { describePcHealth, describeSelfAtlas } from "./atlas-observe";
import { explainDecision, learningSummary } from "./decision-trace";
import { prefersHinglish } from "./error-intelligence";
import { describeUserMood } from "./comfort";
import { describeIntentMemory } from "./intent-memory";
import { describeFridayBehaviour, identity } from "./identity";
import { describeDisks } from "./pc-awareness";
import { describeSelfReport, inspectSelfComplete, proposeSourceFix } from "./self-diagnosis";
import { governance } from "../self/governance";
import { coveringTests, parseReadRootAsk, readRootAction } from "../self/own-work";
import { folderTopic, type FolderTopic } from "./folder-questions";
import { searchSource } from "../self/maintenance-bridge";

export type SelfTopic =
  | "fix-self"
  | "self-check"
  | "atlas"
  | "pc-health"
  | "disk"
  | "feeling"
  | "user-mood"
  | "learning"
  | "shortcuts"
  | "decision"
  | "purpose"
  | "about"
  | "components"
  | "root-map"
  | "last-actions"
  | "unverified"
  | "where-is"
  | "how-works"
  | "read-root"
  | FolderTopic;

export type SelfAnswer = { text: string } | { resolve: () => Promise<string> };

const RULES: [SelfTopic, RegExp][] = [
  [
    "fix-self",
    /\b(fix|repair|heal|sudhar|theek|thik|sahi)\b.*\b(yourself|khud|apne aap|apni)\b|\b(apni|apne|khud)\b.*\b(problem|dikkat|bug|error|issue|galti)\b.*\b(fix|theek|thik|sahi|solve|sudhar)|\bself[- ]?(repair|fix|heal)\b|\bkhud ko\b.*\b(theek|thik|fix|sudhar)/i,
  ],
  [
    "self-check",
    /\bkya tum (theek|thik|sahi)\b|\b(tumhari|apni|aapki)\s+(health|haalat|halat|condition|status)\b|\b(khud|apne aap)\b.*\b(check|scan|jaanch)\b|\bhow healthy are you\b/i,
  ],
  [
    "atlas",
    /\b(kaun\s*si|kis|which)\s+(exe|version|build)\b|\b(tumhara|tumhari|aapka|aapki|friday\s+ka|friday\s+ki|your|friday'?s)\s+(version|build|exe|root|folder|install|installation|database|logs?|backups?|config)\b|\bwhat version (are you|is this)\b|^\s*(?:friday\s+)?(?:ka\s+|ki\s+)?(?:kaun\s*s[aei]|kya|which)\s+version\s+(?:hai|chal\s+rah[ai]\s+hai|use\s+ho\s+rah[ai]\s+hai)\b|(?:तुम्हारा|आपका)\s*(?:फ़ोल्डर|फोल्डर)\s*(?:कहाँ|कहां|किधर)/iu,
  ],
  [
    "disk",
    /\b(disk|storage|space|drive)\b.*\b(full|bhar|khatam|kam|low)\b|\b(full|bhar|khatam)\b.*\b(disk|storage|space|drive)\b/i,
  ],
  [
    "pc-health",
    /\b(meri|mere|is|my|this)\s+(pc|computer|laptop)\b.*\b(slow|hang|hangs|crash|problem|dikkat|kharab|garam|heat|lag)\b|\b(pc|computer|laptop)\s+(slow|hang|crash|kharab|lag)\b/i,
  ],
  [
    "user-mood",
    /\b(mera|meri|mere)\s+(mood|haal|halat|state)\b|\bmain kaisa (lag|dikh|sound)|\bhow do i (sound|seem)\b|\bwhat(?:'s| is) my mood\b|\bhow am i (doing|feeling)\b|\bmujhe kya hua hai\b|\bmeri feeling\b/i,
  ],
  [
    "feeling",
    /\b(do|can|kya)\b.*\b(you|tum|tumhe)\b.*\b(feel|feelings?|emotions?|mehsoos)\b|\b(tumhara|tumhari|your)\s+(mood|feelings?|emotions?)\b|\b(tum|aap)\s+(khush|udaas|dukhi|thak\w*|naraz)\b|\bhow (are|do) you feel\b|\bkya tum khush\b/i,
  ],
  [
    "shortcuts",
    /\b(?:meri|mere)\s+(?:shortcuts?|aadat\w*)\b|\bshortcuts?\b.*\b(?:kaun|kya|list|dikhao|batao|sikhaye|sikhai)\b|\bwhat shortcuts\b|\bwhat have i taught you\b/i,
  ],
  [
    "learning",
    /\btum(ne)?\s+(kya\s+)?(seekha|sikha|seekh)\b|\baaj kya (seekha|sikha)\b|\bimprove ho rah[ie]\b|\bkitna (seekha|sikha)\b/i,
  ],
  [
    "decision",
    /\btumne\s+(aisa|ye|yeh|wo|woh|isse)\b.*\bkyun\b|\bkyun (kiya|chuna|use kiya)\b|\bkaun\s*sa\s+(model|ai)\b|\bkis (model|ai)\s+se\b|\bwhy did you (do|say|answer|choose)\b|\bmera intent\b|\bwhat did you (understand|think i meant)\b/i,
  ],
  [
    "purpose",
    /\btumhara\s+(intent|maqsad|lakshya|kaam kya)\b|\btum kya chahti\b|\bwhat is your (goal|intent|purpose)\b|\bwhat do you want\b/i,
  ],
  [
    "about",
    /\bapne (baare|bare) (me|mein)\b|\btum kaisi ho\b|\btell me about yourself\b|\bapna (parichay|introduction)\b|\bkaisa (swabhav|andaz)\b/i,
  ],
];

/* Questions about her own parts, folders, last actions and documents. Each reads the self-model, or her own documents. */
const SELF_ANCHOR = String.raw`(?:friday|you|your|yours|tum|tumhare|tumhari|tumhara|aapke|aapki|apne|apni|तुम्हारे|तुम्हारी|तुम्हारा|आपके|आपकी)`;
const MODEL_RULES: [SelfTopic, RegExp][] = [
  [
    "components",
    new RegExp(
      String.raw`\b(?:what|which|list|show|batao|dikhao)\b.*\b(?:components?|subsystems?|parts|engines?|modules?)\b.*\b${SELF_ANCHOR}|\b${SELF_ANCHOR}\b.*\b(?:components?|subsystems?|parts)\b|\bwhat are you (?:made|built) (?:of|from)\b|\btum kin cheezon se bani\b|कौन\s*से\s*(?:घटक|हिस्से)`,
      "iu",
    ),
  ],
  [
    "root-map",
    new RegExp(
      String.raw`\b(?:folder|directory)\s+(?:map|structure|layout)\b|\bproject\s+(?:structure|layout)\b|\bwhat(?:'s| is) in ${SELF_ANCHOR}\s+(?:root|folders?|directories)\b|\b${SELF_ANCHOR}\s+folders?\s+(?:me\s+|mein\s+)?(?:kaun|kya|list|map)\b|(?:तुम्हारे|आपके)\s*(?:फ़ोल्डर|फोल्डर)\s*में\s*क्या`,
      "iu",
    ),
  ],
  [
    "last-actions",
    new RegExp(
      String.raw`(?!.*\b(?:learn\w*|seekh\w*|sikh\w*)\b)\b(?:what|kya)\b.*\b(?:did|have|ne|kiya)\b.*\b(?:you|tumne)\b.*\b(?:last|just|abhi|recently|pichhle|kiya)\b|\b(?:last|recent|latest|pichhle)\s+(?:actions?|tasks?|work|kaam)\b|\btumne abhi kya kiya\b|\bwhat have you been doing\b`,
      "iu",
    ),
  ],
  [
    "unverified",
    new RegExp(
      String.raw`\bwhat(?:'s| is| are)?\s+(?:still\s+)?(?:unverified|not verified|unproven|untested)\b|\b(?:known|open)\s+gaps?\b|\bkya\s+verify\s+nahi\b|\b${SELF_ANCHOR}\b.*\b(?:gaps?|limitations?|unverified)\b`,
      "iu",
    ),
  ],
  [
    "where-is",
    new RegExp(
      String.raw`\bwhere\b.+\b(?:in|inside|within)\b.*\b${SELF_ANCHOR}\s*(?:code|source|app|project|repo|folders?)?\b|\b${SELF_ANCHOR}\s+(?:code|source|project|repo)\b.*\b(?:where|kahan|kidhar)\b|\bwhich file\b.*\b(?:handles?|does|has|implements?|owns?)\b|\b(?:code|source|file)\s+(?:me|mein)\b.*\b(?:kahan|kidhar)\b`,
      "iu",
    ),
  ],
  [
    "how-works",
    new RegExp(
      String.raw`\bhow (?:does|do|is)\b.+\b(?:work|decided|chosen|routed|stored|remembered|verified)\b.*\b${SELF_ANCHOR}\b|\bhow do you (?:work|decide|route|remember|learn|choose)\b(?!.*\bmodels?\b)|\btum\s+(?:kaise|kese)\s+(?:kaam|decide|yaad)\b|\b${SELF_ANCHOR}\b.+\bkaise\s+(?:kaam|chalta|chalti)\b`,
      "iu",
    ),
  ],
];

/** A question about herself is a sentence. The newer topics allow a longer one; a pasted document is still never scanned. */
/** The topics read from the self-model or her documents: their text names this PC, so it is private. */
export const SELF_MODEL_TOPICS: ReadonlySet<SelfTopic> = new Set<SelfTopic>([
  "components",
  "root-map",
  "last-actions",
  "unverified",
  "where-is",
  "how-works",
  "folder-health",
  "whose-is",
  "what-i-added",
  "update-changes",
  "folder-tidy",
  "folder-undo",
  "folder-repair",
  "where-mine",
  "where-to-put",
]);

const SELF_QUESTION_MAX = 300;
const SELF_MODEL_QUESTION_MAX = 500;

/** Which question about herself this is, or null when it is not one. */
export function selfTopic(text: string): SelfTopic | null {
  const value = String(text || "");
  // A question about herself is a sentence. A pasted document is not one, and the patterns below should never scan it.
  if (value.length > SELF_MODEL_QUESTION_MAX) return null;
  // "let me read the folder D:\Notes": a request for read access, answered by filing one governance item.
  if (parseReadRootAsk(value)) return "read-root";
  // Whose a file is, what is missing, what an update changed: before "your folder" is read as a question about the version.
  const folder = value.length <= SELF_QUESTION_MAX ? folderTopic(value) : null;
  if (folder) return folder;
  // The new, narrower topics go first so the older broad patterns ("your folder", "your version") do not take their questions.
  for (const [topic, pattern] of MODEL_RULES) if (pattern.test(value)) return topic;
  if (value.length > SELF_QUESTION_MAX) return null;
  for (const [topic, pattern] of RULES) if (pattern.test(value)) return topic;
  return null;
}

const pick = (text: string, hinglish: string, english: string) =>
  prefersHinglish(text) ? hinglish : english;

export function describeInnerState(text = ""): string {
  const state = affect.getSnapshot();
  const parts = [`mood: ${state.mood}`, `stance: ${state.interaction}`];
  if (state.failures) parts.push(`${state.failures} failure(s) in a row`);
  if (state.streak) parts.push(`${state.streak} success(es) in a row`);
  return pick(
    text,
    `Mere andar ek simulated state hai (${parts.join(", ")}). Wo tumhare messages, failures aur successes se banti hai aur mere jawab ka lehja badalti hai. Main insaan nahi hoon aur sach me feel karne ka daava nahi karti.`,
    `I keep a simulated internal state (${parts.join(", ")}). It is built from your messages and from my failures and successes, and it shapes how I reply. I am not human and I do not claim to truly feel.`,
  );
}

function describePurpose(text: string): string {
  return pick(
    text,
    "Mera kaam tumhara personal assistant banna hai is PC par: tumhari baat samajhna, kaam karna, aur jo kuch badalta hai wo tumhari marzi (approval) aur undo ke andar rakhna. Models mere auzaar hain, main nahi.",
    "My job is to be your personal assistant on this PC: understand what you mean, do the work, and keep anything that changes inside your approval and undo. Models are tools I use, not who I am.",
  );
}

function describeAbout(text: string): string {
  const { profile } = identity.getSnapshot();
  return [
    pick(
      text,
      `Main ${profile.name} hoon, is PC par tumhari personal assistant (version ${APP_VERSION}).`,
      `I'm ${profile.name}, your personal assistant on this PC (version ${APP_VERSION}).`,
    ),
    describePurpose(text),
    describeFridayBehaviour(),
    describeInnerState(text),
  ].join("\n\n");
}

/** Files "add this folder to the read roots" as one governance item (always asked below Full). Nothing is read here. */
async function askReadRoot(text: string): Promise<string> {
  const ask = parseReadRootAsk(text);
  if (!ask)
    return pick(text, "Kaunsa folder, poora path batao.", "Which folder? Give me the full path.");
  const action = readRootAction(ask.folder, {
    get: async () => {
      const { kernelApi } = await import("../kernel-api");
      const answer = await kernelApi.settings.get();
      const roots = answer?.settings?.["read_roots"];
      return Array.isArray(roots) ? roots.map(String) : [];
    },
    set: async (folders) => {
      const { kernelApi } = await import("../kernel-api");
      const done = await kernelApi.settings.set("read_roots", folders);
      return {
        ok: done?.["ok"] !== false,
        ...(done?.["error"] ? { error: String(done["error"]) } : {}),
      };
    },
  });
  if ("refused" in action) {
    return pick(
      text,
      `Ye folder main nahi khol sakti: ${action.refused}. Koi project ya documents folder batao.`,
      `I cannot take that folder: ${action.refused}. Name a project or documents folder instead.`,
    );
  }
  void governance.submit(action).catch(() => undefined);
  return pick(
    text,
    "Maine ye request Approvals me daal di hai. Tumhari haan ke baad hi folder padhne ki list me judega (sirf padhna, likhna nahi), aur undo rahega.",
    "I filed it in Approvals. The folder joins my read list only after you say yes (read only, never written), and it stays undoable.",
  );
}

async function fixSelf(text: string): Promise<string> {
  const report = await inspectSelfComplete();
  const lines = [describeSelfReport(report)];
  const fixable = report.problems.filter((p) => p.severity !== "info").slice(0, 5);
  if (!fixable.length) return lines.join("\n\n");
  const filed = fixable.map((problem) => proposeSourceFix(problem));
  const fresh = filed.filter((row) => row.queued).length;
  // The tests that would cover the files named in the findings, found by the read-only source search.
  const files = fixable.flatMap(
    (problem) => problem.detail.match(/[\w./-]+\.(?:ts|tsx|cjs|py)\b/g) ?? [],
  );
  if (files.length) {
    const covered = await coveringTests(files.slice(0, 6), async (query, under) => {
      const found = await searchSource(query, { limit: 20, under });
      return found.ok ? found.matches.map((match) => match.path) : [];
    }).catch(() => null);
    if (covered?.tests.length) {
      lines.push(
        pick(
          text,
          `Badlav se pehle ye tests chalenge: ${covered.tests.slice(0, 4).join(", ")}.`,
          `Before any change I would run these covering tests: ${covered.tests.slice(0, 4).join(", ")}.`,
        ),
      );
    }
  }
  lines.push(
    pick(
      text,
      `Maine ${filed.length} fix proposal ${fresh ? `(${fresh} naye)` : "(pehle se maujood)"} tayyar rakhe hain. Source me koi badlav tumhari approval ke baad hi hoga, pehle dev check chalega, aur undo rahega. Approvals Self-management me hain.`,
      `I have ${filed.length} fix proposal${filed.length === 1 ? "" : "s"} ready${fresh ? ` (${fresh} new)` : " (already filed)"}. Nothing in my source changes until you approve; a dev check runs first, and it stays undoable. They are in Self-management → Approvals.`,
    ),
  );
  return lines.join("\n\n");
}

/** The picture of herself is large; it loads with the first question that needs it. */
const selfModel = () => import("./self-model");

async function describeWhere(text: string): Promise<string> {
  const rows = await (await selfModel()).whereIs(text);
  if (!rows.length) {
    return pick(
      text,
      "Mujhe apne source ya documents me iska pata nahi mila, aur main andaza nahi lagaungi. Desktop app me mai apna source padh sakti hoon.",
      "I found no match in my own folders, pages, documents or source, and I will not guess. I can search my source only from the desktop app.",
    );
  }
  return ["Found in my own project (read-only):", ...rows.map((row) => `• ${row}`)].join("\n");
}

type FolderAnswers = typeof import("../folder-health");
const FOLDER_ANSWERS: Record<FolderTopic, (from: FolderAnswers, text: string) => Promise<string>> =
  {
    "folder-health": (from, text) => from.describeFolderHealth(text),
    "whose-is": (from, text) => from.describeWhose(text),
    "what-i-added": (from, text) => from.describeAdded(text),
    "update-changes": (from, text) => from.describeUpdateChanges(text),
    "folder-tidy": (from, text) => from.describeTidy(text),
    "folder-undo": (from, text) => from.undoTidying(text),
    "folder-repair": (from, text) => from.describeRepair(text),
    "where-mine": (from, text) => from.describeWhereMine(text),
    "where-to-put": (from, text) => from.describeWhereToPut(text),
  };

/** The answer for a topic: plain text, or one live read that resolves to text. */
export function answerSelf(topic: SelfTopic, text: string): SelfAnswer {
  switch (topic) {
    case "fix-self":
      return { resolve: () => fixSelf(text) };
    case "self-check":
      return { resolve: async () => describeSelfReport(await inspectSelfComplete()) };
    case "atlas":
      return { resolve: () => describeSelfAtlas(text) };
    case "disk":
      return { resolve: () => describeDisks() };
    case "pc-health":
      return { resolve: () => describePcHealth() };
    case "feeling":
      return { text: describeInnerState(text) };
    case "user-mood":
      return { text: describeUserMood(text) };
    case "shortcuts":
      return { text: describeIntentMemory() };
    case "learning":
      return { text: learningSummary() };
    case "decision":
      return { text: explainDecision(text) };
    case "purpose":
      return { text: describePurpose(text) };
    case "about":
      return { text: describeAbout(text) };
    case "components":
      return {
        resolve: async () => (await selfModel()).describeSelfModel("components capabilities"),
      };
    case "root-map":
      return { resolve: async () => (await selfModel()).describeSelfModel("folders structure") };
    case "last-actions":
      return { resolve: async () => (await selfModel()).describeSelfModel("last actions") };
    case "unverified":
      return {
        resolve: async () =>
          (await selfModel()).describeFromDocs("unverified known gaps next priorities"),
      };
    case "where-is":
      return { resolve: () => describeWhere(text) };
    case "how-works":
      return { resolve: async () => (await selfModel()).describeFromDocs(text) };
    case "read-root":
      return { resolve: () => askReadRoot(text) };
    default:
      return { resolve: async () => FOLDER_ANSWERS[topic](await import("../folder-health"), text) };
  }
}
