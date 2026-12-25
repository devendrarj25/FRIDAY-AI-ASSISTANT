/**
 * FRIDAY · tool manager
 *
 * The owner manages tools on the Tools page; this is the same management through chat and voice: "what tools do
 * you have", "show the network tools that are off", "what does the files tool do", "turn on the files tool delete
 * action", "enable all safe tools", "disable the shell tool", "run the network doctor tool dns example.com",
 * "create a tool that converts celsius to fahrenheit", "remove my csv cleaner tool". Hinglish and Hindi work the
 * same way ("network tools dikhao", "files tool band karo", "naya tool banao jo ...", "सब टूल बंद करो"). A command
 * must name the word tool (or toolkit, टूल, औज़ार), so ordinary conversation never changes anything.
 *
 * Reading is free. Switching off is direct. Switching on a safe action is direct. Switching on a write or exec
 * action, any bulk switch-on, and removing a tool go through the owner's approval gate (governance), and a request
 * still waiting is reported as filed, never as done. Creating a tool goes through the tool forge, which tests it
 * in the sandbox and installs only after the owner's approval. Running goes through the main process gate like
 * every other call. A sensitive action is never switched on or run from chat: its output never reaches a model.
 * Tools that ship with FRIDAY cannot be removed, only switched off.
 */
import { uninstallPack } from "../marketplace";
import {
  maxRisk,
  readToolHealth,
  setCapabilitiesEnabled,
  type CapabilityEnableChange,
  type ToolActionInfo,
  type ToolkitHealth,
  type ToolRisk,
} from "../capability-trees";
import { defaultHost as skillHost, gateText, type GateOutcome } from "./skill-manager";
import { forgeTool, invokeToolPack, listToolPacks, type ToolPackManifest } from "./tool-forge";
import {
  actionEntries,
  candidateTools,
  describeToolValue,
  environmentOf,
  extrasOf,
  fenceToolOutput,
  extractArgs,
  MIN_SCORE,
  scoreEntry,
  validateArgs,
  type ActionEntry,
} from "./tool-router";

export type ToolListFilter =
  "" | "on" | "off" | "asks" | "safe" | "write" | "exec" | "installed" | string;

export type ToolCommand =
  | { kind: "list"; filter: ToolListFilter }
  | { kind: "describe"; target: string }
  | { kind: "enable" | "disable"; target: string; action?: string; plural?: boolean }
  | { kind: "enable-category" | "disable-category"; category: string }
  | { kind: "enable-all"; scope: "safe" | "all" }
  | { kind: "disable-all" }
  | { kind: "run"; target: string; rest: string }
  | { kind: "create"; goal: string }
  | { kind: "remove"; target: string }
  | { kind: "can-do"; ask: string; explicit: boolean }
  | { kind: "health" }
  | { kind: "install-dep"; name: string };

export type ManagedAction = {
  name: string;
  summary: string;
  /** The effective tier (the kernel tool it runs counts). */
  risk: ToolRisk;
  default: "on" | "ask" | "off";
  sensitive: boolean;
  enabled: boolean;
  /** The switch key: `<toolkitId>#<action>`, or the pack id for a v1 pack. */
  key: string;
  params: ToolActionInfo["params"];
  /** The output is shown to the owner only: never to a model, never spoken. */
  private?: boolean;
};

export type ManagedTool = {
  id: string;
  name: string;
  category: string;
  summary: string;
  /** Ships with FRIDAY; cannot be removed. */
  shipped: boolean;
  actions: ManagedAction[];
  /** Legacy ids that resolve to one action: id → action name. */
  aliases: Record<string, string>;
  keywords: string[];
  /** The listed manifest it came from (phrases, keywords and params for scoring). */
  source?: ToolPackManifest;
};

/** A program a toolkit needs that the Install Manager installs. */
export type MissingDependency = { bin: string; catalogId: string | null; name: string };

export type ToolManagerHost = {
  list(): Promise<ManagedTool[]>;
  setEnabled(changes: CapabilityEnableChange[]): Promise<{
    ok: boolean;
    applied?: string[];
    refused?: { id: string; reason: string }[];
    error?: string;
  }>;
  run(
    id: string,
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; value?: unknown; error?: string; ms?: number }>;
  create(spec: {
    goal: string;
    category?: string;
    risk?: ToolRisk;
  }): Promise<{ ok: boolean; detail: string }>;
  remove(tool: ManagedTool): Promise<{ ok: boolean; error?: string }>;
  gate(
    title: string,
    rationale: string,
    risk: "safe" | "review" | "risky",
    evidence: string[],
    apply: () => Promise<{ ok: boolean; detail: string }>,
  ): Promise<GateOutcome>;
  /** The toolkit health map (`toolpacks:health`; `force` reads it again), or null when it cannot be read. */
  health?(force?: boolean): Promise<Record<string, ToolkitHealth> | null>;
  /**
   * Ask the Install Manager for a program, through the same consent path as saying "install <name>" in chat; the
   * reply line, or null when the catalogue has no such package.
   */
  install?(name: string): Promise<string | null>;
  /** One status line for a run result (the voice surface says this). */
  summarize?(
    label: string,
    result: Record<string, unknown> | null,
    voice: boolean,
  ): Promise<string> | string;
};

export type ToolManagementResult = {
  handled: true;
  kind: ToolCommand["kind"];
  ok: boolean;
  /** What FRIDAY answers from: plain facts, no markup. Tool output inside it is fenced as untrusted data. */
  text: string;
  /** True when `text` carries a tool's output (untrusted data for the model). */
  toolOutput?: boolean;
  /** A private action's output: shown to the owner in the chat bubble only, never in `text`, never spoken. */
  privateOutput?: string;
  /** Suggested replies the chat shows as chips ("Install qpdf"); a tap sends `prompt` as the owner's next turn. */
  chips?: { label: string; prompt: string }[];
};

/** "can you …", "kya tum … kar sakti ho", "क्या तुम … कर सकती हो": a question about what FRIDAY can do. */
const CAN_DO_EXPLICIT = [
  /^(?:do you have|have you got|is there)\s+(?:a|any)\s+(?:tool|toolkit)s?\s+(?:for|to|that|which|jo)\s+(.{3,200})$/i,
  /^(?:koi|kya koi)\s+tool\s+hai\s+(?:jo|for|ke liye)?\s*(.{3,200}?)(?:\s+kar\s*(?:sake|sakta|sakti))?$/i,
  /^kya\s+(?:tum|aap|friday)\s+(.{3,200}?)\s+kar\s+(?:sakti|sakte|sakta)\s+ho$/i,
  /^kya\s+(?:tum|aap)\s+(.{3,200}?)\s+(?:kar\s+)?(?:sakti|sakte)\s+ho$/i,
];
const CAN_DO_POLITE = /^(?:can|could)\s+you\s+(.{3,200})$/i;
const HEALTH_ASK =
  /^(?:(?:are|is)\s+(?:all\s+)?(?:my|your|the|all)?\s*(?:tools?|toolkits?)\s+(?:ok|okay|fine|working|healthy|ready|alright|all right)|(?:check|test)\s+(?:my|your|the|all)?\s*(?:tools?|toolkits?)(?:\s+health)?|(?:tools?|toolkits?)\s+(?:health|status)(?:\s+check)?|(?:my|your|sab|saare|sare)?\s*tools?\s+(?:theek|thik|sahi)\s+(?:hain|hai|chal rahe hain)|(?:kya\s+)?(?:sab|saare|sare|mere|tumhare)\s+tools?\s+(?:theek|thik|sahi|kaam kar rahe)\s*(?:hain|hai)?)$/i;
const INSTALL_DEP =
  /^(?:install|set up|setup)\s+(?:the\s+)?([\w.+-]{2,40})\s+(?:for|so)\s+(?:my|your|the)\s+tools?(?:\s+can run)?$|^(?:tools?\s+ke\s+liye\s+)([\w.+-]{2,40})\s+install\s+kar(?:o|do)$/i;

const TOOL_WORD = /\b(?:tools?|toolkits?)\b/i;

/** Hindi words of a tool command, said in Roman letters so one grammar reads all three ways of speaking. */
const DEVANAGARI: [RegExp, string][] = [
  [/टूल्स|टूलों/g, "tools"],
  [/टूल|औज़ार|औजार/g, "tool"],
  [/कौन\s*कौन\s*से/g, "kaun kaun se"],
  [/कौन\s*से|कौनसे/g, "kaun se"],
  [/चालू/g, "chalu"],
  [/शुरू/g, "shuru"],
  [/बंद|बन्द/g, "band"],
  [/हटा\s*दो/g, "hata do"],
  [/हटाओ/g, "hatao"],
  [/कर\s*दो/g, "kar do"],
  [/करो/g, "karo"],
  [/दिखाओ/g, "dikhao"],
  [/बताओ/g, "batao"],
  [/बनाओ/g, "banao"],
  [/नया/g, "naya"],
  [/सारे|सभी|सब/g, "sab"],
  [/चलाओ/g, "chalao"],
  [/हैं/g, "hain"],
  [/है/g, "hai"],
  [/को/g, "ko"],
  [/जो/g, "jo"],
  [/के\s*लिए/g, "ke liye"],
  [/सुरक्षित/g, "safe"],
  [/एक/g, "ek"],
  [/क्या\s*करता\s*है/g, "kya karta hai"],
];

function normalize(prompt: string): string {
  let text = String(prompt ?? "");
  for (const [from, to] of DEVANAGARI) text = text.replace(from, to);
  return text
    .replace(/[।]/g, ".")
    .replace(/\b(?:please|friday|can you|could you|kindly|zara|na|plz|pls)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+/, "")
    .trim();
}

/** A capability question in Roman letters: Hindi words mapped, "please"/"friday" dropped, "can you" kept. */
function normalizeQuestion(prompt: string): string {
  let text = String(prompt ?? "");
  text = text
    .replace(/क्या/g, "kya")
    .replace(/तुम/g, "tum")
    .replace(/आप/g, "aap")
    .replace(/सकती/g, "sakti")
    .replace(/सकते/g, "sakte")
    .replace(/कर/g, "kar")
    .replace(/हो/g, "ho");
  for (const [from, to] of DEVANAGARI) text = text.replace(from, to);
  return text
    .replace(/\b(?:please|friday|kindly|zara|plz|pls)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+/, "")
    .trim();
}

const ON_WORDS = /^(?:enable|activate|turn on|switch on|on|chalu|shuru)$/;
const OFF_WORDS = /^(?:disable|deactivate|turn off|switch off|off|band|hatao)$/;

/** "the files tool" → "files". */
function cleanTarget(raw: string): string {
  return raw
    .replace(/^(?:the|my|a|an|ye|woh|wo|custom)\s+/i, "")
    .replace(/\s+(?:tools?|toolkits?)$/i, "")
    .replace(/["'`.!?,]+$/g, "")
    .replace(/^["'`]+/g, "")
    .trim();
}

function cleanAction(raw: string | undefined): string | undefined {
  const value = String(raw ?? "")
    .replace(/\s+action$/i, "")
    .replace(/^(?:the\s+)/i, "")
    .trim();
  return value ? value : undefined;
}

function cleanGoal(raw: string): string {
  return raw
    .replace(/^["'“`]+|["'”`.!?]+$/g, "")
    .replace(/\s+kare$/i, "")
    .trim();
}

function filterFrom(lower: string, word?: string): ToolListFilter {
  if (/\b(?:on|enabled|active|chalu)\b/.test(lower) && !/\bturn on\b/.test(lower)) return "on";
  if (/\b(?:off|disabled|band)\b/.test(lower)) return "off";
  if (/\b(?:asks?|ask first|need approval)\b/.test(lower)) return "asks";
  if (/\bsafe\b/.test(lower)) return "safe";
  if (/\bwrite\b/.test(lower)) return "write";
  if (/\bexec\b/.test(lower)) return "exec";
  if (/\b(?:installed|custom|my own)\b/.test(lower)) return "installed";
  const fluff =
    /^(?:all|my|your|the|available|built|builtin|these|those|other|kaun|se|kaun se|which|what|many|tools?|toolkits?)$/;
  if (word && !fluff.test(word)) return word;
  return "";
}

/**
 * Phrase → command, or null. English, Hinglish and Hindi. Every command needs the word tool; a list needs a showing
 * or asking word next to it; anything that names no real tool is left to the conversation by `manageTools`.
 */
export function parseToolCommand(prompt: string): ToolCommand | null {
  const raw = String(prompt ?? "")
    .replace(/[?.!।]+\s*$/, "")
    .trim();
  const romanRaw = normalizeQuestion(raw);
  // "are my tools OK?", "tools theek hain?"
  if (HEALTH_ASK.test(romanRaw)) return { kind: "health" };
  const dep = INSTALL_DEP.exec(romanRaw);
  if (dep) return { kind: "install-dep", name: (dep[1] ?? dep[2] ?? "").toLowerCase() };
  for (const re of CAN_DO_EXPLICIT) {
    const m = re.exec(romanRaw);
    if (m && m[1]) return { kind: "can-do", ask: m[1].trim(), explicit: true };
  }
  const polite = CAN_DO_POLITE.exec(romanRaw);
  if (
    polite &&
    polite[1] &&
    !/^(?:please\s+)?(?:turn|switch|enable|disable|run|list|show|tell)\b/i.test(polite[1])
  )
    return { kind: "can-do", ask: polite[1].trim(), explicit: false };
  const text = normalize(prompt);
  if (!text || text.length > 400) return null;
  if (!TOOL_WORD.test(text)) return null;
  const lower = text
    .toLowerCase()
    .replace(/[?!]+$/, "")
    .trim();
  let m: RegExpMatchArray | null;

  // create
  m =
    lower.match(
      /^(?:create|make|build|write|forge)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?(?:custom\s+)?tool(?:kit)?\s+(?:that|to|which)\s+(.{3,300})$/,
    ) ??
    lower.match(
      /^(?:create|make|build|write|forge)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new|custom)\s+tool(?:kit)?\s+(?:for|that|to|which)\s+(.{3,300})$/,
    ) ??
    lower.match(
      /^(?:create|make|build|write|forge)\s+(?:a\s+)?(?:new\s+)?tool(?:kit)?\s*:?\s*"(.{3,300})"$/,
    ) ??
    lower.match(/^(?:ek\s+)?(?:naya\s+)?tool\s+banao\s+(?:jo|ke liye)\s+(.{3,300})$/) ??
    lower.match(/^(.{3,300}?)\s+(?:ke liye|ka|wala)\s+(?:ek\s+)?(?:naya\s+)?tool\s+banao$/) ??
    lower.match(/^(?:ek\s+)?naya\s+tool\s+banao\s+(.{3,300})$/);
  if (m) {
    const goal = cleanGoal(m[1]!);
    return goal.length >= 3 ? { kind: "create", goal } : null;
  }

  // bulk
  if (
    /^(?:enable|turn on|switch on|activate)\s+(?:all|every)\s+(?:the\s+)?safe\s+tools?$/.test(lower)
  )
    return { kind: "enable-all", scope: "safe" };
  if (
    /^(?:sab|saare|sare|all)\s+safe\s+tools?\s+(?:on|chalu|shuru)(?:\s+kar(?:o|do|en)?)?$/.test(
      lower,
    )
  )
    return { kind: "enable-all", scope: "safe" };
  if (
    /^(?:enable|turn on|switch on|activate)\s+(?:all|every)\s+(?:the\s+|my\s+)?tools?$/.test(lower)
  )
    return { kind: "enable-all", scope: "all" };
  if (/^(?:sab|saare|sare|all)\s+tools?\s+(?:on|chalu|shuru)(?:\s+kar(?:o|do|en)?)?$/.test(lower))
    return { kind: "enable-all", scope: "all" };
  if (
    /^(?:disable|turn off|switch off|deactivate)\s+(?:all|every)\s+(?:the\s+|my\s+)?tools?$/.test(
      lower,
    )
  )
    return { kind: "disable-all" };
  if (/^(?:sab|saare|sare|all)\s+tools?\s+(?:off|band)(?:\s+kar(?:o|do|en)?)?$/.test(lower))
    return { kind: "disable-all" };

  const VERB = "(enable|disable|activate|deactivate|turn on|turn off|switch on|switch off)";
  // category
  m =
    lower.match(
      new RegExp(
        `^${VERB}\\s+(?:the\\s+)?(?:tools?\\s+)?category\\s+([\\w-]{2,30})(?:\\s+tools?)?$`,
      ),
    ) ??
    lower.match(new RegExp(`^${VERB}\\s+(?:the\\s+)?([\\w-]{2,30})\\s+category(?:\\s+tools?)?$`)) ??
    lower.match(new RegExp(`^${VERB}\\s+(?:the\\s+)?([\\w-]{2,30})\\s+tools?\\s+category$`)) ??
    lower.match(new RegExp(`^${VERB}\\s+(?:all|every)\\s+(?:the\\s+)?([\\w-]{2,30})\\s+tools$`));
  if (m) {
    const on = ON_WORDS.test(m[1]!);
    return { kind: on ? "enable-category" : "disable-category", category: m[2]! };
  }
  m = lower.match(
    /^(?:sab|saare|sare|all)\s+([\w-]{2,30})\s+tools\s+(on|off|chalu|band|shuru)(?:\s+kar(?:o|do|en)?)?$/,
  );
  if (m)
    return { kind: ON_WORDS.test(m[2]!) ? "enable-category" : "disable-category", category: m[1]! };

  // enable / disable, English
  m = lower.match(
    new RegExp(
      `^${VERB}\\s+(?:the\\s+)?([a-z0-9_ ]{2,40}?)\\s+action\\s+(?:of|in|from|on)\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+(tools?|toolkits?)$`,
    ),
  );
  if (m) {
    const target = cleanTarget(m[3]!);
    const action = cleanAction(m[2]);
    return target
      ? { kind: ON_WORDS.test(m[1]!) ? "enable" : "disable", target, ...(action ? { action } : {}) }
      : null;
  }
  m = lower.match(
    new RegExp(
      `^${VERB}\\s+(?:the\\s+|my\\s+)?(.{2,60}?)\\s+(tools?|toolkits?)(?:'s)?(?:\\s+([a-z0-9_ ]{2,40}?))?(?:\\s+action)?$`,
    ),
  );
  if (m) {
    const target = cleanTarget(m[2]!);
    const action = cleanAction(m[4]);
    if (!target) return null;
    return {
      kind: ON_WORDS.test(m[1]!) ? "enable" : "disable",
      target,
      ...(action ? { action } : {}),
      ...(/s$/.test(m[3]!) && !action ? { plural: true } : {}),
    };
  }
  m = lower.match(
    new RegExp(`^${VERB}\\s+(?:the\\s+)?(?:tool|toolkit)\\s+(?:called\\s+|named\\s+)?(.{2,60})$`),
  );
  if (m) {
    const target = cleanTarget(m[2]!);
    return target ? { kind: ON_WORDS.test(m[1]!) ? "enable" : "disable", target } : null;
  }

  // remove, English
  m =
    lower.match(
      /^(?:remove|uninstall|delete)\s+(?:the\s+|my\s+)?(?:custom\s+)?(.{2,60}?)\s+(?:tool|toolkit)$/,
    ) ??
    lower.match(
      /^(?:remove|uninstall|delete)\s+(?:the\s+)?(?:custom\s+)?(?:tool|toolkit)\s+(?:called\s+|named\s+)?(.{2,60})$/,
    );
  if (m) {
    const target = cleanTarget(m[1]!);
    return target ? { kind: "remove", target } : null;
  }

  // Hinglish / Hindi: "files tool band karo", "files tool ka delete action on karo", "csv tool hata do"
  m = lower.match(
    /^(.{2,60}?)\s+(tools?|toolkits?)(?:\s+(?:ka|ki|ke)\s+([a-z0-9_ ]{2,40}?)(?:\s+action)?)?\s+(?:ko\s+)?(on|off|chalu|band|shuru|hata do|hatao|delete|remove)(?:\s+kar(?:o|do|na|en)?)?$/,
  );
  if (m) {
    const target = cleanTarget(m[1]!);
    const action = cleanAction(m[3]);
    const word = m[4]!;
    if (!target) return null;
    if (/^(?:hata do|delete|remove)$/.test(word)) return { kind: "remove", target };
    return {
      kind: ON_WORDS.test(word) ? "enable" : "disable",
      target,
      ...(action ? { action } : {}),
      ...(/s$/.test(m[2]!) && !action ? { plural: true } : {}),
    };
  }

  // run
  m = lower.match(
    /^(?:run|use|execute)\s+(?:the\s+|my\s+)?(.{2,60}?)\s+(?:tool|toolkit)(?:'s)?(?:\s+([\s\S]*))?$/,
  );
  if (m) {
    const target = cleanTarget(m[1]!);
    // Keep the request's own letters for the arguments (paths and quoted text are case-sensitive).
    const restStart = m[2] ? text.toLowerCase().lastIndexOf(m[2]) : -1;
    const rest = restStart >= 0 ? text.slice(restStart, restStart + m[2]!.length) : "";
    return target ? { kind: "run", target, rest: rest.trim() } : null;
  }
  m = lower.match(
    /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:se\s+|ka\s+)?([\s\S]*?)\s*(?:chalao|chala do|use karo|run karo)$/,
  );
  if (m) {
    const target = cleanTarget(m[1]!);
    const restStart = m[2] ? text.toLowerCase().indexOf(m[2], m[1]!.length) : -1;
    const rest = m[2] && restStart >= 0 ? text.slice(restStart, restStart + m[2].length) : "";
    return target ? { kind: "run", target, rest: rest.trim() } : null;
  }

  // describe
  m =
    lower.match(
      /^(?:what does|what is|tell me about|explain|describe|details of|info on)\s+(?:the\s+|your\s+)?(.{2,60}?)\s+(?:tool|toolkit)(?:\s+do)?$/,
    ) ??
    lower.match(
      /^(.{2,60}?)\s+(?:tool|toolkit)\s+(?:kya karta hai|kya hai|ke bare mein batao|ke baare mein batao|batao)$/,
    );
  if (m) {
    const target = cleanTarget(m[1]!);
    return target ? { kind: "describe", target } : null;
  }

  // list
  m = lower.match(
    /^(?:list|show|display|give me|show me|tell me)\s+(?:me\s+)?(?:all\s+|my\s+|your\s+|the\s+|installed\s+|available\s+)*(?:([\w-]+)\s+)?(?:tools|toolkits)((?:\s+(?:that|which|jo)\s+(?:are|is|hain)|\s+you\s+(?:have|can use))?(?:\s+(?:on|off|enabled|disabled|active|installed|available|asking|ask first|list|hain))*)$/,
  );
  if (m) return { kind: "list", filter: filterFrom(`${m[1] ?? ""} ${m[2] ?? ""}`, m[1]) };
  m = lower.match(
    /\b(?:what|which)\s+(?:([\w-]+)\s+)?(?:tools|toolkits)\s+(?:do you have|are (?:installed|on|off|enabled|disabled|available|active)|can you use|have you got|you have)\b/,
  );
  if (m) return { kind: "list", filter: filterFrom(lower.replace(/^.*?tools/, ""), m[1]) };
  m = lower.match(/\bhow many (?:([\w-]+)\s+)?(?:tools|toolkits)\b/);
  if (m) return { kind: "list", filter: filterFrom(lower.replace(/^.*?tools/, ""), m[1]) };
  m = lower.match(/\b(?:kaun|kon)\s+(?:kaun\s+)?se\s+(?:([\w-]+)\s+)?tools?\b(.*)$/);
  if (m) return { kind: "list", filter: filterFrom(m[2] ?? "", m[1]) };
  m = lower.match(/^(?:([\w-]+)\s+)?tools?\s+(?:list\s+)?(?:dikhao|batao|dikha do|bata do)$/);
  if (m) return { kind: "list", filter: filterFrom("", m[1]) };
  if (/^(?:your|my)\s+tools(?:\s+list)?$/.test(lower)) return { kind: "list", filter: "" };
  return null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[-_#/]+/g, " ")
    .replace(/\s+toolkit$|\s+tools?$/g, "")
    .replace(/\s+/g, " ")
    .trim();

const tailOf = (id: string) => id.split("/").filter(Boolean).pop() ?? id;

type ToolMatch =
  { tool: ManagedTool; action?: string } | { candidates: ManagedTool[] } | { none: true };

/** A tool by id, name, folder name or legacy id (which also names its action): exact first, then one partial. */
export function resolveTool(target: string, tools: ManagedTool[]): ToolMatch {
  const want = norm(target);
  if (!want) return { none: true };
  const names = (t: ManagedTool) => [norm(t.id), norm(tailOf(t.id)), norm(t.name)];
  const exact = tools.filter((t) => names(t).includes(want));
  if (exact.length === 1) return { tool: exact[0]! };
  if (exact.length > 1) return { candidates: exact };
  // A legacy id ("base64-encode", "tools/text/base64-encode") resolves to its toolkit and action.
  const legacy = tools.flatMap((t) =>
    Object.entries(t.aliases)
      .filter(([id]) => norm(id) === want || norm(tailOf(id)) === want)
      .map(([, action]) => ({ tool: t, action })),
  );
  if (legacy.length === 1) return legacy[0]!;
  // A partial match reads the folder name and the display name only: every id holds its category
  // ("tools/system/…"), so a category word would otherwise match every toolkit in it.
  const partial = tools.filter((t) =>
    [norm(tailOf(t.id)), norm(t.name)].some(
      (name) => name.includes(want) || (name.length >= 4 && want.includes(name)),
    ),
  );
  if (partial.length === 1) return { tool: partial[0]! };
  if (partial.length > 1) return { candidates: partial.slice(0, 6) };
  return { none: true };
}

/** One action of a tool by its name, a unique partial, or a legacy alias of it. */
export function resolveAction(tool: ManagedTool, name: string): ManagedAction | null {
  const want = norm(name).replace(/ /g, "_");
  const flat = (s: string) => norm(s).replace(/ /g, "_");
  const exact = tool.actions.find((a) => flat(a.name) === want);
  if (exact) return exact;
  const alias = Object.entries(tool.aliases).find(([id]) => flat(tailOf(id)) === want);
  if (alias) return tool.actions.find((a) => a.name === alias[1]) ?? null;
  const partial = tool.actions.filter(
    (a) => flat(a.name).includes(want) || want.includes(flat(a.name)),
  );
  return partial.length === 1 ? partial[0]! : null;
}

const stateOf = (tool: ManagedTool) => {
  const on = tool.actions.filter((a) => a.enabled);
  if (!on.length) return "off";
  if (on.length < tool.actions.length) return "partly on";
  return on.some((a) => a.risk !== "safe") ? "on, some ask each time" : "on";
};

const actionLine = (a: ManagedAction) =>
  `${a.name} (${a.risk}${a.sensitive ? ", sensitive" : ""}, ${a.enabled ? (a.risk === "safe" ? "on" : "on, asks each time") : "off"})`;

function actionMatches(a: ManagedAction, filter: ToolListFilter): boolean {
  if (filter === "on") return a.enabled;
  if (filter === "off") return !a.enabled;
  if (filter === "asks") return a.enabled && a.risk !== "safe";
  if (filter === "safe" || filter === "write" || filter === "exec") return a.risk === filter;
  return true;
}

/** Toolkits whose health check found something missing (a program, a Python module, the wrong OS). */
export function needSetup(
  tools: ManagedTool[],
  health: Record<string, ToolkitHealth> | null | undefined,
): ManagedTool[] {
  if (!health) return [];
  return tools.filter((t) => health[t.id] && health[t.id]!.ok === false);
}

/**
 * The catalogue answer: counts (toolkits, actions, on, need setup), then toolkits by category with a count each,
 * narrowed by a state, tier, category or word. It never lists every action unless one toolkit is asked about.
 */
export function describeTools(
  tools: ManagedTool[],
  filter: ToolListFilter = "",
  health: Record<string, ToolkitHealth> | null = null,
): string {
  const actions = tools.flatMap((t) => t.actions);
  const on = actions.filter((a) => a.enabled);
  const setup = needSetup(tools, health);
  const categories = new Set(tools.map((t) => t.category || "other"));
  const lines = [
    `${tools.length} toolkit(s) in ${categories.size} categories with ${actions.length} action(s): ${on.filter((a) => a.risk === "safe").length} on, ${on.filter((a) => a.risk !== "safe").length} on but ask each time, ${actions.length - on.length} off${health ? `; ${setup.length} need setup` : ""}. ${tools.filter((t) => t.shipped).length} ship with FRIDAY, ${tools.filter((t) => !t.shipped).length} were added.`,
  ];
  const actionFilter = ["on", "off", "asks", "safe", "write", "exec"].includes(filter);
  let pool = tools;
  if (filter === "installed") pool = tools.filter((t) => !t.shipped);
  else if (actionFilter)
    pool = tools.filter((t) => t.actions.some((a) => actionMatches(a, filter)));
  else if (filter) {
    const needle = norm(filter);
    pool = tools.filter(
      (t) =>
        norm(t.category) === needle ||
        `${t.name} ${t.id} ${t.category} ${t.summary} ${t.keywords.join(" ")}`
          .toLowerCase()
          .includes(needle),
    );
  }
  if (filter && !pool.length) lines.push(`No tool matches "${filter}".`);
  if (filter && pool.length) lines.push(`Matching "${filter}": ${pool.length} toolkit(s).`);
  const byCategory = new Map<string, ManagedTool[]>();
  for (const t of pool)
    byCategory.set(t.category || "other", [...(byCategory.get(t.category || "other") ?? []), t]);
  for (const [category, list] of [...byCategory.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const parts = list.slice(0, 12).map((t) => {
      if (actionFilter) {
        const hit = t.actions.filter((a) => actionMatches(a, filter)).map((a) => a.name);
        return `${t.name} (${hit.slice(0, 10).join(", ")}${hit.length > 10 ? ", ..." : ""})`;
      }
      return `${t.name} (${t.actions.length} action(s), ${stateOf(t)})`;
    });
    lines.push(
      `${category} (${list.length}): ${parts.join("; ")}${list.length > 12 ? `; and ${list.length - 12} more` : ""}`,
    );
  }
  if (!filter)
    lines.push(
      'Say "what does the <name> tool do" for its actions, or "turn on the <name> tool" to switch one on.',
    );
  return lines.join("\n").slice(0, 3000);
}

function describeTool(tool: ManagedTool, only?: ManagedAction | null): string {
  const list = only ? [only] : tool.actions;
  const legacy = Object.keys(tool.aliases).length;
  return [
    `${tool.name} (id ${tool.id}, category ${tool.category || "none"}): ${(tool.summary || "no summary").replace(/[.\s]+$/, "")}.`,
    `It is ${stateOf(tool)}, ${tool.shipped ? "ships with FRIDAY" : "was added by the owner"}${legacy ? `, and answers to ${legacy} older tool name(s)` : ""}.`,
    `Actions: ${list.map(actionLine).join("; ")}.`,
    "Safe actions run by themselves when they are on; write and exec actions ask before every run unless autonomy is Full; sensitive ones never send their output to a model.",
  ].join(" ");
}

function ambiguous(target: string, candidates: ManagedTool[]): string {
  return `More than one tool matches "${target}": ${candidates.map((t) => `${t.name} (${t.id})`).join("; ")}. Ask the owner which one.`;
}

const gateRisk = (actions: ManagedAction[]): "review" | "risky" =>
  actions.some((a) => a.risk === "exec") ? "risky" : "review";

async function applyChanges(
  host: ToolManagerHost,
  changes: CapabilityEnableChange[],
): Promise<{ ok: boolean; detail: string }> {
  if (!changes.length) return { ok: true, detail: "nothing to change" };
  const result = await host.setEnabled(changes);
  const refused = result.refused ?? [];
  const applied = result.applied?.length ?? (result.ok ? changes.length - refused.length : 0);
  const refusedText = refused.length
    ? `; refused: ${refused.map((r) => `${r.id} (${r.reason})`).join(", ")}`
    : "";
  // Some switches written and some refused is a partial change, said as such.
  if (!result.ok && !applied)
    return { ok: false, detail: result.error || refused[0]?.reason || "could not change it" };
  return { ok: true, detail: `${applied} switch(es) changed${refusedText}` };
}

/**
 * Switch some actions on. Safe ones change directly; if any write or exec action is among them the whole change goes
 * through the gate. `explicit` marks the owner asking for exactly this action (needed for one that defaults off).
 */
async function enableActions(
  host: ToolManagerHost,
  title: string,
  actions: ManagedAction[],
  extra: CapabilityEnableChange[],
  options: { explicit?: boolean; bulk?: boolean } = {},
): Promise<GateOutcome> {
  const changes: CapabilityEnableChange[] = [
    ...extra,
    ...actions.map((a) => ({
      id: a.key,
      enabled: true,
      ...(options.explicit ? { explicit: true } : {}),
    })),
  ];
  const risky = actions.filter((a) => a.risk !== "safe");
  if (!risky.length && !options.bulk) {
    const out = await applyChanges(host, changes);
    return out.ok ? { state: "done", detail: out.detail } : { state: "failed", detail: out.detail };
  }
  return host.gate(
    title,
    `Switches on ${actions.length} action(s): ${actions.map((a) => `${a.name} (${a.risk})`).join(", ")}. ${risky.length ? "Write and exec actions still ask before every run unless autonomy is Full." : "Safe actions run by themselves when a request names them."}`,
    options.bulk ? (risky.length ? gateRisk(risky) : "review") : gateRisk(risky),
    actions.map((a) => `tool-action:${a.key}`).slice(0, 40),
    () => applyChanges(host, changes),
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function manageTools(
  prompt: string,
  host: ToolManagerHost = defaultHost,
  options: { voice?: boolean } = {},
): Promise<ToolManagementResult | null> {
  const command = parseToolCommand(prompt);
  if (!command) return null;
  const result = (
    ok: boolean,
    text: string,
    extra: Partial<ToolManagementResult> = {},
  ): ToolManagementResult => ({
    handled: true,
    kind: command.kind,
    ok,
    text,
    ...extra,
  });
  const done = (what: string, out: GateOutcome) =>
    result(out.state === "done" || out.state === "waiting", gateText(what, out));
  const tools = await host.list();

  if (command.kind === "health") {
    const health = await readHealth(host, true);
    return healthAnswer(tools, health, result);
  }

  if (command.kind === "install-dep") return installDependency(command.name, tools, host, result);

  if (command.kind === "can-do") {
    const health = await readHealth(host);
    return canDo(command.ask, command.explicit, tools, health, result);
  }

  if (command.kind === "list")
    return result(true, describeTools(tools, command.filter, await readHealth(host)));

  if (command.kind === "create") {
    const out = await host.create({ goal: command.goal });
    return result(
      out.ok,
      out.ok
        ? `Writing a new tool for "${command.goal}": ${out.detail}. It is tested in the sandbox and installed only after the owner approves it in Self-management; then only its safe actions turn on, and write or exec actions wait for the owner's switch. It is NOT installed yet; do not say it is.`
        : `Could not start a new tool for "${command.goal}": ${out.detail}.`,
    );
  }

  if (command.kind === "enable-all" || command.kind === "disable-all") {
    if (command.kind === "disable-all") {
      const on = tools.flatMap((t) => t.actions.filter((a) => a.enabled));
      if (!on.length) return result(true, "Every tool is already off. Nothing changed.");
      const out = await applyChanges(
        host,
        on.map((a) => ({ id: a.key, enabled: false })),
      );
      return result(
        out.ok,
        out.ok
          ? `Turning off every tool: done (${out.detail}).`
          : `Turning off every tool: failed (${out.detail}).`,
      );
    }
    // Bulk never switches on an action whose default is off, nor a sensitive one.
    const pick = tools.flatMap((t) =>
      t.actions.filter(
        (a) =>
          !a.enabled &&
          !a.sensitive &&
          a.default !== "off" &&
          (command.scope === "all" || a.risk === "safe"),
      ),
    );
    if (!pick.length)
      return result(
        true,
        `Every ${command.scope === "safe" ? "safe " : ""}tool that can be switched on in bulk is already on. Nothing changed.`,
      );
    const out = await enableActions(
      host,
      `Turn on ${command.scope === "safe" ? "all safe" : "all"} tools`,
      pick,
      [],
      { bulk: true },
    );
    return done(
      `Turning on ${pick.length} ${command.scope === "safe" ? "safe " : ""}tool action(s)`,
      out,
    );
  }

  if (command.kind === "enable-category" || command.kind === "disable-category") {
    const want = norm(command.category);
    const inCategory = tools.filter((t) => norm(t.category) === want);
    if (!inCategory.length)
      return result(
        false,
        `No tool category is called "${command.category}". Categories: ${[...new Set(tools.map((t) => t.category))].sort().join(", ")}.`,
      );
    return toggleTools(
      host,
      inCategory,
      command.kind === "enable-category",
      `the ${command.category} tools`,
      true,
      result,
      done,
    );
  }

  if (!("target" in command)) return null;
  // "turn on the developer tools": a plural that is exactly a category name switches the category.
  if (
    (command.kind === "enable" || command.kind === "disable") &&
    command.plural &&
    !command.action
  ) {
    const inCategory = tools.filter((t) => norm(t.category) === norm(command.target));
    if (inCategory.length > 1)
      return toggleTools(
        host,
        inCategory,
        command.kind === "enable",
        `the ${command.target} tools`,
        true,
        result,
        done,
      );
  }
  const found = resolveTool(command.target, tools);
  if ("none" in found) {
    // A plural "network tools" may be a category.
    if ((command.kind === "enable" || command.kind === "disable") && !command.action) {
      const inCategory = tools.filter((t) => norm(t.category) === norm(command.target));
      if (inCategory.length)
        return toggleTools(
          host,
          inCategory,
          command.kind === "enable",
          `the ${command.target} tools`,
          true,
          result,
          done,
        );
    }
    // "tell me about the hammer tool", "use the right tool for the job": not about FRIDAY's tools.
    if (command.kind === "describe" || command.kind === "run") return null;
    if ((command.kind === "enable" || command.kind === "disable") && command.plural) return null;
    return result(
      false,
      `No tool is called "${command.target}". ${describeTools(tools).split("\n")[0]}`,
    );
  }
  if ("candidates" in found) return result(false, ambiguous(command.target, found.candidates));
  const tool = found.tool;
  const actionName = ("action" in command && command.action) || found.action;
  const action = actionName ? resolveAction(tool, actionName) : null;
  if (actionName && !action)
    return result(
      false,
      `${tool.name} has no action called "${actionName}". Its actions: ${tool.actions.map((a) => a.name).join(", ")}.`,
    );

  if (command.kind === "describe") return result(true, describeTool(tool, action));

  if (command.kind === "remove") {
    if (tool.shipped)
      return result(
        false,
        `${tool.name} ships with FRIDAY, so it cannot be removed. It can be switched off: say "disable the ${tool.name} tool".`,
      );
    const out = await host.gate(
      `Remove tool - ${tool.name}`,
      `Deletes the added tool ${tool.id} from this workspace. Tools that ship with FRIDAY are refused. This cannot be undone from chat.`,
      "risky",
      [`capability:${tool.id}`],
      async () => {
        const r = await host.remove(tool);
        return { ok: r.ok, detail: r.ok ? `removed ${tool.id}` : (r.error ?? "remove failed") };
      },
    );
    return done(`Removing ${tool.name}`, out);
  }

  if (command.kind === "run") {
    let rest = command.rest;
    let chosen = action;
    if (!chosen) {
      const first = rest.split(/\s+/)[0] ?? "";
      const byWord = first ? resolveActionExact(tool, first) : null;
      if (byWord) {
        chosen = byWord;
        rest = rest.slice(first.length).replace(/^\s*(?:on|with|for|:)?\s*/i, "");
      } else if (tool.actions.length === 1) {
        chosen = tool.actions[0]!;
      } else {
        // "run the weather tool will it rain in Pune": the action of that toolkit the words fit best (G6).
        const best = bestAction(tool, rest);
        if (best.ask)
          return result(
            false,
            `Which one: ${tool.name} › ${best.ask[0]!.name.replace(/_/g, " ")} or ${best.ask[1]!.name.replace(/_/g, " ")}? Say "run the ${tool.name} tool <action> ...".`,
          );
        if (best.action) chosen = best.action;
      }
    } else {
      rest = rest.replace(/^\s*(?:on|with|for|:)?\s*/i, "");
    }
    if (!chosen)
      return result(
        false,
        `Which action of ${tool.name}? It has: ${tool.actions.map((a) => a.name).join(", ")}. Say "run the ${tool.name} tool <action> ...".`,
      );
    if (chosen.sensitive)
      return result(
        false,
        `${tool.name} · ${chosen.name} is sensitive: its output never goes to a model, so it does not run from chat or voice. The owner can run it from the Test box on the Tools page.`,
      );
    if (!chosen.enabled)
      return result(
        false,
        `${tool.name} · ${chosen.name} is off. Say "turn on the ${tool.name} tool ${chosen.name} action" first${chosen.risk !== "safe" ? " (it asks before every run)" : ""}.`,
      );
    const argsText = rest.replace(/^\s*(?:on|with|for|:)\s*/i, "");
    const json = /^\s*\{[\s\S]*\}\s*$/.test(argsText) ? asRecord(safeJson(argsText)) : null;
    const extracted =
      json ?? extractArgs(argsText, chosen.params, { drop: [tool.name, chosen.name] });
    const check = validateArgs(chosen.params, extracted);
    if (!check.ok)
      return result(
        false,
        `${tool.name} · ${chosen.name} needs ${[...check.missing, ...check.errors].join("; ")}. Ask the owner for it.`,
      );
    const label = `${tool.name} · ${chosen.name}`;
    const input = chosen.key.includes("#")
      ? { action: chosen.name, ...check.args }
      : { ...check.args };
    const out = await host.run(tool.id, input);
    const full = (asRecord(out) ?? { ok: false, error: "no answer" }) as Record<string, unknown>;
    // A private output never reaches the status line either (the voice says that line): only whether it ran.
    const record =
      chosen.private || full["private"] === true
        ? { ok: full["ok"] === true, ...(full["ok"] === true ? {} : { error: full["error"] }) }
        : full;
    const status = host.summarize
      ? await host.summarize(`run ${label}`, record, Boolean(options.voice))
      : out.ok
        ? `Done — ${label}.`
        : `I couldn't run ${label} — ${String(out.error ?? "it failed")}.`;
    if (!out.ok) {
      const env = environmentOf(out);
      if (env.needsInstall) {
        const name = env.needsInstall.name || env.needsInstall.catalogId;
        return result(
          false,
          `${status} ${label} needs ${name}: say "install ${name}" or press Install in the Install Manager.`,
          { chips: [{ label: `Install ${name}`, prompt: `install ${name}` }] },
        );
      }
      return result(false, status);
    }
    const output = describeToolValue(out.value);
    if (chosen.private || (out as { private?: boolean }).private === true)
      // The output is for the owner's eyes: shown in the chat bubble, never in the text a model reads or the voice says.
      return result(true, `${status} Its output is private: it is shown to the owner only.`, {
        privateOutput: output.slice(0, 4000),
      });
    return result(
      true,
      `${status}\n${fenceToolOutput(label, options.voice ? output.slice(0, 600) : output)}`,
      {
        toolOutput: true,
      },
    );
  }

  return toggleTools(
    host,
    [tool],
    command.kind === "enable",
    tool.name,
    false,
    result,
    done,
    action,
  );
}

type Answer = (
  ok: boolean,
  text: string,
  extra?: Partial<ToolManagementResult>,
) => ToolManagementResult;

async function readHealth(
  host: ToolManagerHost,
  force = false,
): Promise<Record<string, ToolkitHealth> | null> {
  if (!host.health) return null;
  try {
    return await host.health(force);
  } catch {
    return null;
  }
}

/** The entries of a managed toolkit as the router scores them (its listed manifest), or none for a bare one. */
const entriesOf = (tool: ManagedTool): ActionEntry[] =>
  tool.source ? actionEntries(tool.source).filter((entry) => !entry.alias && entry.action) : [];

/**
 * The action of one toolkit that the words fit best, among those that are on (G6). Two within 0.1 of each other is a
 * question ("Which one: A or B?"); nothing that fits leaves the caller's own question.
 */
export function bestAction(
  tool: ManagedTool,
  words: string,
): { action?: ManagedAction; ask?: [ManagedAction, ManagedAction] } {
  const text = String(words ?? "").trim();
  if (!text) return {};
  const scored = entriesOf(tool)
    .map((entry) => ({
      action: tool.actions.find((a) => a.name === entry.action!.name),
      score: scoreEntry(text, entry),
    }))
    .filter(
      (row): row is { action: ManagedAction; score: number } =>
        Boolean(row.action?.enabled) && row.score >= MIN_SCORE,
    )
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return {};
  const [first, second] = scored;
  if (second && first!.score - second.score < 0.1 && first!.action.name !== second.action.name)
    return { ask: [first!.action, second.action] };
  return { action: first!.action };
}

/** What one action's health says: the programs it is missing, or that it does not run on this PC. */
function actionNeeds(
  tool: ManagedTool,
  action: ManagedAction,
  health: Record<string, ToolkitHealth> | null,
): { missing: MissingDependency[]; platformOk: boolean } {
  const entry = health?.[tool.id];
  const own = entry?.actions?.[action.name];
  const missing = (own?.missing ?? (own ? [] : (entry?.missing ?? []))).filter(Boolean);
  return { missing, platformOk: (own?.platformOk ?? entry?.platformOk) !== false };
}

const spokenName = (name: string) => name.replace(/_/g, " ");

/** "can you …", "do you have a tool for …": the top three actions for it, in a dry run (nothing runs). */
export function canDo(
  ask: string,
  explicit: boolean,
  tools: ManagedTool[],
  health: Record<string, ToolkitHealth> | null,
  result: Answer,
): ToolManagementResult | null {
  const sources = tools.map((t) => t.source).filter((t): t is ToolPackManifest => Boolean(t));
  const byId = new Map(tools.map((t) => [t.id, t] as const));
  const hits = candidateTools(ask, sources)
    .flatMap((source) => {
      const tool = byId.get(source.id);
      return tool
        ? entriesOf(tool).map((entry) => ({
            tool,
            action: tool.actions.find((a) => a.name === entry.action!.name)!,
            score: scoreEntry(ask, entry),
          }))
        : [];
    })
    .filter((hit) => hit.action && hit.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!hits.length) {
    // "can you write me a poem" is a request, not a question about tools: the conversation answers it.
    if (!explicit) return null;
    return result(
      true,
      `No tool for that yet. I can write one: say "create a tool that ${ask}" (it is tested in the sandbox and waits for your OK, like Create and test on the Tools page).`,
    );
  }
  const chips: { label: string; prompt: string }[] = [];
  const lines = hits.map(({ tool, action }) => {
    const label = `${tool.name} › ${spokenName(action.name)}`;
    const needs = actionNeeds(tool, action, health);
    if (!needs.platformOk) return `${label} exists, but it does not run on this PC.`;
    if (needs.missing.length) {
      const dep = needs.missing[0]!;
      const name = dep.name || dep.catalogId || dep.bin;
      if (!chips.some((chip) => chip.prompt === `install ${name}`))
        chips.push({ label: `Install ${name}`, prompt: `install ${name}` });
      return `Yes, ${label}${action.risk !== "safe" ? " (asks first)" : ""}. It needs ${name}: say "install ${name}" or Install it from the Install Manager.`;
    }
    if (action.sensitive)
      return `${label} exists; it is sensitive, so only you run it, from the Tools page.`;
    if (!action.enabled)
      return `${label} can, but it's off. Say "turn on the ${tool.name} tool ${spokenName(action.name)} action".`;
    return `Yes, ${label}${action.risk !== "safe" ? " (asks first)" : ""}: ${action.summary.replace(/[.\s]+$/, "")}.`;
  });
  const top = hits[0]!;
  const topNeeds = actionNeeds(top.tool, top.action, health);
  // "can you convert 5 km to miles" with a ready, safe action that is on: the router just does it.
  if (
    !explicit &&
    top.action.enabled &&
    top.action.risk === "safe" &&
    !top.action.sensitive &&
    !topNeeds.missing.length &&
    topNeeds.platformOk
  )
    return null;
  return result(true, lines.join("\n"), chips.length ? { chips: chips.slice(0, 3) } : {});
}

/** "are my tools OK?": the health of every toolkit, said briefly, with what to install. */
export function healthAnswer(
  tools: ManagedTool[],
  health: Record<string, ToolkitHealth> | null,
  result: Answer,
): ToolManagementResult {
  if (!health)
    return result(
      false,
      `I could not read the tools' health right now. ${describeTools(tools).split("\n")[0]}`,
    );
  const known = tools.filter((t) => health[t.id]);
  const broken = known.filter((t) => health[t.id]!.ok === false);
  const wrongOs = broken.filter((t) => health[t.id]!.platformOk === false);
  const needs = new Map<string, { name: string; tools: string[] }>();
  for (const tool of broken) {
    for (const dep of health[tool.id]!.missing ?? []) {
      const name = dep.name || dep.catalogId || dep.bin;
      const row = needs.get(name) ?? { name, tools: [] };
      row.tools.push(tool.name);
      needs.set(name, row);
    }
    for (const mod of health[tool.id]!.python ?? []) {
      const name = `Python ${mod}`;
      const row = needs.get(name) ?? { name, tools: [] };
      row.tools.push(tool.name);
      needs.set(name, row);
    }
  }
  const partly = known.filter((t) => health[t.id]!.ok && health[t.id]!.partly).length;
  const lines = [
    broken.length
      ? `${known.length - broken.length} of ${known.length} toolkits are ready; ${broken.length} need setup${partly ? `, ${partly} partly ready` : ""}.`
      : `All ${known.length} toolkits are ready${partly ? ` (${partly} partly: an optional program is missing)` : ""}.`,
  ];
  if (needs.size)
    lines.push(
      `Missing: ${[...needs.values()]
        .slice(0, 8)
        .map((row) => `${row.name} (for ${row.tools.slice(0, 3).join(", ")})`)
        .join("; ")}.`,
    );
  if (wrongOs.length)
    lines.push(
      `Not for this PC: ${wrongOs
        .map((t) => t.name)
        .slice(0, 6)
        .join(", ")}.`,
    );
  if (needs.size) lines.push(`Say "install <name>", or press Install on the Tools page.`);
  const chips = [...needs.values()]
    .filter((row) => !row.name.startsWith("Python "))
    .slice(0, 3)
    .map((row) => ({ label: `Install ${row.name}`, prompt: `install ${row.name}` }));
  return result(true, lines.join("\n"), chips.length ? { chips } : {});
}

/** "install qpdf for my tools": the same Install Manager consent path as "install qpdf" (G10). */
async function installDependency(
  name: string,
  tools: ManagedTool[],
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const health = await readHealth(host);
  const want = name.toLowerCase();
  const dep = Object.values(health ?? {})
    .flatMap((row) => row.missing ?? [])
    .find((row) =>
      [row.bin, row.name, row.catalogId].some((v) => String(v ?? "").toLowerCase() === want),
    );
  const label = dep?.name || name;
  if (!host.install)
    return result(false, `Install ${label} from the Install Manager; I cannot queue it from here.`);
  const out = await host.install(label);
  if (!out)
    return result(
      false,
      `The Install Manager has no package called ${label}. ${describeTools(tools).split("\n")[0]}`,
    );
  return result(true, out);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function resolveActionExact(tool: ManagedTool, word: string): ManagedAction | null {
  const want = word.toLowerCase().replace(/[-\s]+/g, "_");
  return tool.actions.find((a) => a.name.toLowerCase() === want) ?? null;
}

type ResultFn = (ok: boolean, text: string) => ToolManagementResult;
type DoneFn = (what: string, out: GateOutcome) => ToolManagementResult;

async function toggleTools(
  host: ToolManagerHost,
  tools: ManagedTool[],
  enable: boolean,
  label: string,
  bulk: boolean,
  result: ResultFn,
  done: DoneFn,
  action?: ManagedAction | null,
): Promise<ToolManagementResult> {
  if (!enable) {
    const off = action
      ? action.enabled
        ? [action]
        : []
      : tools.flatMap((t) => t.actions.filter((a) => a.enabled));
    if (!off.length)
      return result(
        true,
        `${action ? `${tools[0]!.name} · ${action.name}` : label} is already off. Nothing changed.`,
      );
    // Off is direct: the toolkit switch too, so the toolkit stays off as a whole.
    const changes: CapabilityEnableChange[] = [
      ...(action
        ? []
        : tools
            .filter((t) => t.actions.some((a) => a.key.includes("#")))
            .map((t) => ({ id: t.id, enabled: false }))),
      ...off.map((a) => ({ id: a.key, enabled: false })),
    ];
    const out = await applyChanges(host, changes);
    return result(
      out.ok,
      `Turning off ${action ? `${tools[0]!.name} · ${action.name}` : label}: ${out.ok ? "done" : "failed"} (${out.detail}).`,
    );
  }

  if (action) {
    const tool = tools[0]!;
    if (action.enabled)
      return result(true, `${tool.name} · ${action.name} is already on. Nothing changed.`);
    if (action.sensitive)
      return result(
        false,
        `${tool.name} · ${action.name} is sensitive, so only the owner switches it on, on the Tools page. Its output never goes to a model.`,
      );
    const out = await enableActions(
      host,
      `Turn on tool action - ${tool.name} · ${action.name}`,
      [action],
      [],
      {
        explicit: action.default === "off",
      },
    );
    return done(`Turning on ${tool.name} · ${action.name}`, out);
  }

  // A whole toolkit (or category): every action that defaults on or ask; those that default off stay off.
  const wanted = tools.flatMap((t) =>
    t.actions.filter((a) => !a.enabled && !a.sensitive && a.default !== "off"),
  );
  const stayOff = tools.flatMap((t) =>
    t.actions.filter((a) => !a.enabled && (a.sensitive || a.default === "off")),
  );
  const note = stayOff.length
    ? ` ${stayOff.length} action(s) that default off stay off (${stayOff
        .slice(0, 8)
        .map((a) => a.name)
        .join(", ")}${stayOff.length > 8 ? ", ..." : ""}); each is switched on by itself.`
    : "";
  const toolkitOn = tools
    .filter((t) => t.actions.some((a) => a.key.includes("#")))
    .map((t) => ({ id: t.id, enabled: true }));
  if (!wanted.length)
    return result(true, `${label} has nothing more to switch on in one go.${note}`);
  const out = await enableActions(
    host,
    `Turn on ${bulk ? "tools" : "tool"} - ${label}`,
    wanted,
    toolkitOn,
    { bulk },
  );
  const reply = done(`Turning on ${label}`, out);
  return { ...reply, text: `${reply.text}${note}` };
}

/** A listed toolkit as the manager reads it; a v1 pack becomes one action whose switch is the pack itself. */
export function managedFrom(tool: ToolPackManifest): ManagedTool {
  const actions: ManagedAction[] = tool.actions?.length
    ? tool.actions.map((a) => ({
        name: a.name,
        summary: a.summary,
        risk: maxRisk(a.risk, a.effectiveRisk),
        default: a.default,
        sensitive: a.sensitive,
        enabled: a.enabled,
        key: `${tool.id}#${a.name}`,
        params: a.params,
        ...(extrasOf(a).private === true ? { private: true } : {}),
      }))
    : [
        {
          name: "run",
          summary: tool.description,
          risk: tool.risk,
          default: tool.risk === "safe" ? "on" : tool.risk === "write" ? "ask" : "off",
          sensitive: false,
          enabled: tool.enabled,
          key: tool.id,
          params: null,
        },
      ];
  return {
    id: tool.id,
    name: tool.name,
    category: tool.category,
    summary: tool.summary || tool.description,
    shipped: tool.origin === "app",
    actions,
    aliases: Object.fromEntries(
      Object.entries(tool.aliases ?? {}).map(([id, target]) => [id, target.action]),
    ),
    keywords: tool.keywords ?? [],
    source: tool,
  };
}

let forging = false;

/** The real host: the same catalogue, batch switch, gate, forge and uninstall the Tools page uses. */
export const defaultHost: ToolManagerHost = {
  async list() {
    const tools = await listToolPacks().catch(() => [] as ToolPackManifest[]);
    return tools.map(managedFrom).sort((a, b) => a.name.localeCompare(b.name));
  },
  async setEnabled(changes) {
    return setCapabilitiesEnabled(changes);
  },
  async run(id, input) {
    const out = await invokeToolPack(id, input);
    return out ?? { ok: false, error: "no answer" };
  },
  async create(spec) {
    if (forging)
      return {
        ok: false,
        detail: "another new tool is still being written; try again when it is done",
      };
    forging = true;
    // The forge takes minutes and waits for the owner's approval: it runs on after this turn answers.
    void forgeTool({
      goal: spec.goal,
      ...(spec.category ? { category: spec.category } : {}),
      ...(spec.risk ? { risk: spec.risk } : {}),
    })
      .catch(() => undefined)
      .finally(() => {
        forging = false;
      });
    return { ok: true, detail: "started" };
  },
  async remove(tool) {
    const r = await uninstallPack(tool.id);
    return r?.ok
      ? { ok: true }
      : { ok: false, error: (r as { error?: string })?.error || "Uninstall failed." };
  },
  gate: (title, rationale, risk, evidence, apply) =>
    skillHost.gate(title, rationale, risk, evidence, apply),
  health: (force) => readToolHealth(Boolean(force)),
  async install(name) {
    // The chat's own install command: the Install Manager queues it and the autonomy dial decides about consent.
    const { handleInstallerCommand } = await import("../installer-engine");
    const reply = handleInstallerCommand(`install ${name}`);
    return reply && !/does not know/i.test(reply) ? reply : null;
  },
  async summarize(label, result, voice) {
    // Loaded on use: brain-engine loads the chat brain, which loads this file.
    const { describeToolResult } = await import("../brain-engine");
    return describeToolResult(label, result, { voice });
  },
};

/** The chat and voice turn's entry: a handled command answers from `text`; anything else goes to the routers. */
export async function manageToolsFromPrompt(
  prompt: string,
  options: { voice?: boolean } = {},
): Promise<ToolManagementResult | null> {
  try {
    return await manageTools(prompt, defaultHost, options);
  } catch (error) {
    return {
      handled: true,
      kind: "list",
      ok: false,
      text: `Tool management failed: ${String((error as Error)?.message ?? error)}`,
    };
  }
}
