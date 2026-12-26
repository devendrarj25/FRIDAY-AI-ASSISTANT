/**
 * FRIDAY · tool manager (for every kind)
 *
 * One manager for tools, skills, plugins, agents, workflows and modules: `manageCapabilities` reads the kind and the
 * command (tool-commands.ts) and carries it out with that kind's host. What a kind does by its own (its run, its stop,
 * its schedule) is in capability-hosts.ts; everything else is the same code with an id of another kind, and the answer
 * is said in that kind's words.
 *
 * The owner manages tools on the Tools page; this is the same management through chat and voice: "what tools do
 * you have", "why is the clipboard tool off", "turn on the files tool delete action", "enable all safe tools", "run
 * the network doctor tool dns example.com", "test / fix / pin the weather tool", "which tools failed today", "install
 * missing tools", "create a tool that converts celsius to fahrenheit", "change my csv cleaner tool to keep the
 * header", "roll back / export / duplicate / update my csv cleaner tool", "is my new tool ready". Hinglish and Hindi
 * work the same way. The grammar is tool-commands.ts; this file carries a command out and says what really happened.
 *
 * Reading is free, and a question never changes anything. Switching off is direct. Switching on a safe action is
 * direct. Switching on a write or exec action, any bulk switch-on, removing, restoring, updating and copying a tool go
 * through the owner's approval gate (governance), and a request still waiting is reported as filed, never as done.
 * Creating or changing a tool goes through the tool forge, which tests it in the sandbox and installs only after the
 * owner's approval. Running goes through the main process gate like every other call. A sensitive action is never
 * switched on or run from chat: its output never reaches a model. Tools that ship with FRIDAY cannot be removed or
 * edited, only switched off. The answers are plain sentences to the owner, so they need no model.
 */
import { undoUninstall, uninstallPack, verifyCapability } from "../marketplace";
import {
  listCapabilities,
  listToolkitJobs,
  maxRisk,
  readToolHealth,
  readToolUsage,
  resetBuiltin,
  setCapabilitiesEnabled,
  stopToolkitJob,
  type CapabilityEnableChange,
  type CapabilityItem,
  type CapabilityStatus,
  type CapabilityVerificationState,
  type ToolActionInfo,
  type ToolkitHealth,
  type ToolReliabilityStat,
  type ToolRisk,
  type ToolUsageReport,
} from "../capability-trees";
import { routeTarget } from "../notifications";
import { toolRoute } from "../tool-sections";
import { personalDesk } from "../personal-desk";
import { formerIdOf, shippedIdOf } from "../moved-ids";
import { pinnedOf, preferences, togglePinned } from "../preferences";
import { autonomy } from "../self/autonomy";
import { scrubSecrets } from "../self/run-receipt";
import type { ToolkitCondition } from "./capability-registry";
import { submitForApproval, type GateOutcome } from "./approval-gate";
import type { PluginInsight } from "../desktop";
import type { AgentAnswer, AgentWait, ItemRun, LaterLine, RunWords } from "./capability-hosts";
import { joinCapabilityRun, type CapabilityRunKind } from "./capability-results";
import {
  ABLE_ASK,
  BROKE_ASK,
  CAPABILITY_NAME_WORDS,
  CAPABILITY_TREES,
  CAPABILITY_WORDS,
  capabilityRoute,
  DAY_ASK,
  ENDS_ITSELF,
  escaped,
  helpSubject,
  isNamedBy,
  listedIn,
  NAMED_ORDER,
  OFF_ASK,
  offOrder,
  oneSpelling,
  OPENS_PAGE,
  reword,
  treeOf,
  WHERE_ACTIVITY,
  type CapabilityKindTree,
} from "./capability-words";
import {
  checkToolUpdate,
  duplicateToolPack,
  exportToolPack,
  forgeTool,
  invokeToolPack,
  listToolPacks,
  readToolPack,
  resetToolReliability,
  restoreToolPack,
  toolForgeStore,
  toolPackVersions,
  toolRuns,
  updateToolPackFromSource,
  type ToolChangeResult,
  type ToolFileResult,
  type ToolForgeRun,
  type ToolForgeSpec,
  type ToolPackManifest,
  type ToolPackVersion,
  type ToolRunRecord,
  type ToolUpdateCheck,
  type ToolUpdateResult,
} from "./tool-forge";
import {
  parseCapabilityCommand,
  parseToolCommand,
  type ToolCommand,
  type ToolListFilter,
} from "./tool-commands";
import {
  actionEntries,
  candidateTools,
  describeToolValue,
  environmentOf,
  extrasOf,
  fenceToolOutput,
  extractArgs,
  MIN_SCORE,
  proposeAction,
  scoreEntry,
  validateArgs,
  type ActionEntry,
} from "./tool-router";

import { ownerView } from "./tool-turn";
import { manageSection, type SectionResult } from "./section-managers";
import { subjectWord } from "./section-words";
import type { NamedThing } from "./talk-focus";

export {
  parseCapabilityCommand,
  parseToolCommand,
  type CapabilityCommand,
  type ToolCommand,
  type ToolListFilter,
} from "./tool-commands";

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
  /** Another kind than a tool: one switch, its id. */
  tree?: CapabilityKindTree;
  /** The listed item of another kind. */
  item?: CapabilityItem;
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

/** What the capability index knows about one toolkit beside its actions. */
export type ToolFacts = {
  verification?: CapabilityVerificationState | null;
  status?: CapabilityStatus | null;
};

/** The turn a command came from, so what finishes later is said there. */
export type ToolTurn = { runId?: string };

/** Where main keeps the copy of a removed item. */
export type RemovalUndo = { id: string; stamp: string };

export type ToolManagerHost = {
  /** The kind this host is for; tools when it is left out. */
  tree?: CapabilityKindTree;
  /** Runs one item of another kind on the owner's words (`preview`: it changes nothing). */
  runItem?(tool: ManagedTool, words: string, options?: RunWords): Promise<ItemRun>;
  /** Ends what is running of one item, or of the whole kind; how many. */
  stop?(tool: ManagedTool | null): Promise<number>;
  /** When a workflow runs by itself. */
  schedule?(tool: ManagedTool, when: string): Promise<{ ok: boolean; id?: string; error?: string }>;
  /** What the plugins noticed. */
  insights?(): Promise<PluginInsight[]>;
  /** Installs the packs of a repository. */
  installUrl?(url: string): Promise<{ ok: boolean; installed?: string[]; error?: string }>;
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
  create(
    spec: { goal: string; category?: string; risk?: ToolRisk },
    turn?: ToolTurn,
  ): Promise<{ ok: boolean; detail: string }>;
  remove(tool: ManagedTool): Promise<{ ok: boolean; error?: string; undo?: RemovalUndo }>;
  /** Brings back what `remove` took away: the item, its switch and its data. */
  bringBack?(undo: RemovalUndo): Promise<{ ok: boolean; error?: string }>;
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
  /** Usage and reliability from the run journal, or null when it cannot be read. */
  usage?(): Promise<ToolUsageReport | null>;
  /** The last runs of one toolkit, newest first. Throws with the plain reason when the journal cannot be read. */
  runs?(id: string, limit: number): Promise<ToolRunRecord[]>;
  /** Sandbox verification and layer of each toolkit. */
  facts?(): Promise<Record<string, ToolFacts>>;
  /** The toolkit's sandbox test (`capabilities:verify`). */
  verify?(tool: ManagedTool): Promise<{ ok: boolean; error?: string }>;
  /** Lets a paused action be used again. */
  resetReliability?(tool: ManagedTool): Promise<{ ok: boolean; error?: string }>;
  /** Puts the shipped version back over the owner's copy of a built-in (a backup is saved first). */
  resetBuiltin?(tool: ManagedTool): Promise<{ ok: boolean; error?: string }>;
  pinned?(): string[];
  setPinned?(id: string, on: boolean): boolean;
  /** This session's forge runs, newest first. */
  forgeRuns?(): ToolForgeRun[];
  /** Fix (no change named) or change an added tool through the forge. */
  edit?(
    tool: ManagedTool,
    change: string,
    turn?: ToolTurn,
  ): Promise<{ ok: boolean; detail: string }>;
  code?(
    tool: ManagedTool,
  ): Promise<{ ok: boolean; code?: string; version?: string; error?: string }>;
  versions?(
    tool: ManagedTool,
  ): Promise<{ ok: boolean; versions?: ToolPackVersion[]; error?: string }>;
  restore?(tool: ManagedTool, stamp: string): Promise<ToolChangeResult>;
  exportPack?(tool: ManagedTool): Promise<ToolFileResult>;
  duplicate?(tool: ManagedTool, name?: string): Promise<ToolChangeResult>;
  checkUpdate?(tool: ManagedTool): Promise<ToolUpdateCheck>;
  applyUpdate?(tool: ManagedTool): Promise<ToolUpdateResult>;
  /** Shows a page of the app; false when there is no window to show it in. */
  open?(route: string): Promise<boolean>;
  /** Stop everything is on: nothing is started. */
  halted?(): boolean;
  /** One line from the Install Manager about its own programs (missing, or broken), or "". */
  installerNote?(about: "missing" | "broken"): Promise<string>;
};

export type ToolManagementResult = {
  handled: true;
  kind: ToolCommand["kind"];
  ok: boolean;
  /** The answer to the owner: plain facts, no markup. Tool output inside it is fenced as untrusted data. */
  text: string;
  /** What the voice says instead of `text`, when that is long. */
  spoken?: string;
  /** True when `text` carries a tool's output (untrusted data for the model). */
  toolOutput?: boolean;
  /** The same answer without the fence, for the owner's own eyes when no model phrases it. */
  shown?: string;
  /** A private action's output: shown to the owner in the chat bubble only, never in `text`, never spoken. */
  privateOutput?: string;
  /** What `privateOutput` is ("CSV cleaner code"). */
  privateLabel?: string;
  /** Suggested replies the chat shows as chips ("Install qpdf"); a tap sends `prompt` as the owner's next turn. */
  chips?: { label: string; prompt: string }[];
  /** Places on the Tools page this answer is about ("Open Weather"), as in-app addresses. */
  links?: { label: string; route: string }[];
  /** What the answer named, in its order, so the next line can say "usko" or "the second one" (talk-focus.ts). */
  named?: NamedThing[];
  /** The words name no tool of FRIDAY's, so something else (an app, a program) may still be meant. */
  unknown?: boolean;
  /** The kind it was about. */
  tree?: CapabilityKindTree;
  /** An agent showed what it would change; the owner's yes on the next turn lets that run go on. */
  offer?: { runId: string; label: string };
  /** The agent's run that waits for that yes, or for the one value it asked for. */
  wait?: AgentWait;
  /** The output reads like private details: a turn that uses it stays on this PC. */
  sensitive?: boolean;
};

/**
 * Whether the Install Manager answers this list instead: it owns "installed" and the words package, program and
 * software. Toolkits that are missing something are the tool manager's answer, with the Install Manager's line added.
 */
export function installerOwns(prompt: string, command: ToolCommand): boolean {
  return (
    command.kind === "list" &&
    /\b(?:installed|packages?|programs?|software|runtimes?)\b|इंस्टॉल/i.test(prompt)
  );
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[-_#/]+/g, " ")
    .replace(/\s+(?:toolkit|tools?|skills?|plugins?|agents?|workflows?|modules?)$/g, "")
    .replace(/\s+/g, " ")
    .trim();

const tailOf = (id: string) => id.split("/").filter(Boolean).pop() ?? id;

type ToolMatch =
  { tool: ManagedTool; action?: string } | { candidates: ManagedTool[] } | { none: true };

/** Names of toolkits as they are said in Hinglish, in the catalogue's own word. */
const SAID_NAMES: Record<string, string> = {
  mausam: "weather",
  khabar: "news",
  khabrein: "news",
  samachar: "news",
  hisab: "math units",
  anuvad: "language studio",
  yaad: "notes memory",
  ghadi: "timers",
};

/**
 * A tool by id, name, folder name or legacy id (which also names its action): exact first, then one partial.
 * `strict` is for a switch or a removal: words around a tool's name ("why is the clipboard") are then not that tool.
 */
export function resolveTool(target: string, tools: ManagedTool[], strict = false): ToolMatch {
  const said = norm(target);
  if (!said) return { none: true };
  const names = (t: ManagedTool) => [norm(t.id), norm(tailOf(t.id)), norm(t.name)];
  // The module Hisab is "hisab"; the everyday word stands for a toolkit only where nothing has that name.
  const want = tools.some((t) => names(t).includes(said)) ? said : (SAID_NAMES[said] ?? said);
  const exact = tools.filter((t) => names(t).includes(want));
  if (exact.length === 1) return { tool: exact[0]! };
  if (exact.length > 1) return { candidates: exact };
  // "the file tool" is Files, "the timer tool" is Timers.
  const other = want.endsWith("s") ? want.slice(0, -1) : `${want}s`;
  const number = tools.filter((t) => names(t).includes(other));
  if (number.length === 1) return { tool: number[0]! };
  // A legacy id ("base64-encode", "tools/text/base64-encode") resolves to its toolkit and action.
  const older = tools.flatMap((t) =>
    Object.entries(t.aliases)
      .filter(([id]) => norm(id) === want || norm(tailOf(id)) === want)
      .map(([id, action]) => ({ tool: t, action, whole: norm(id) === want })),
  );
  // A whole old id says which one; its last word alone may be the last word of two.
  const legacy = (older.some((row) => row.whole) ? older.filter((row) => row.whole) : older).map(
    // An item of another kind has one switch: its old id names the item, not a part of it.
    ({ tool, action }): { tool: ManagedTool; action?: string } =>
      tool.tree ? { tool } : { tool, action },
  );
  if (legacy.length === 1) return legacy[0]!;
  if (legacy.length > 1 && legacy.every((row) => row.tool.tree))
    return { candidates: [...new Set(legacy.map((row) => row.tool))].slice(0, 6) };
  // An id with a folder it never lay in ("agents/core/money-keeper") still says which item by its last word.
  if (/^\w+\/.*\//.test(target.trim())) {
    const last = norm(tailOf(target.trim()));
    const named = tools.filter((t) => norm(tailOf(t.id)) === last);
    if (named.length === 1) return { tool: named[0]! };
  }
  // A partial match reads the folder name and the display name only: every id holds its category
  // ("tools/system/…"), so a category word would otherwise match every toolkit in it.
  const partial = tools.filter((t) =>
    [norm(tailOf(t.id)), norm(t.name)].some(
      (name) => name.includes(want) || (!strict && name.length >= 4 && want.includes(name)),
    ),
  );
  if (partial.length === 1) return { tool: partial[0]! };
  if (partial.length > 1) return { candidates: partial.slice(0, 6) };
  // "ब्रेक रिमाइंडर" is Break reminder: the same consonants in the same order.
  if (/[\u0900-\u097F]/.test(target)) {
    const sound = soundOf(target);
    const alike =
      sound.length >= 3 ? tools.filter((t) => names(t).some((n) => soundOf(n) === sound)) : [];
    if (alike.length === 1) return { tool: alike[0]! };
    if (alike.length > 1) return { candidates: alike.slice(0, 6) };
  }
  return { none: true };
}

const DEVANAGARI_SOUND: Record<string, string> = Object.fromEntries(
  [
    ["कखक़ख़", "k"],
    ["गघग़", "g"],
    ["चछ", "C"],
    ["जझज़ॹ", "j"],
    ["टठतथ", "t"],
    ["डढदधड़ढ़", "d"],
    ["णनञङंँ", "n"],
    ["पफ", "p"],
    ["फ़", "p"],
    ["बभ", "b"],
    ["म", "m"],
    ["र", "r"],
    ["ल", "l"],
    ["शषस", "s"],
  ].flatMap(([letters, sound]) => [...letters!.normalize("NFC")].map((letter) => [letter, sound!])),
);

/** The consonants of a name as they are heard, in Latin or Devanagari: "break" and "ब्रेक" are both "brk". */
export function soundOf(name: string): string {
  const text = name
    .normalize("NFC")
    .toLowerCase()
    .replace(/क्स/g, "ks")
    .replace(/ज़/g, "ज")
    .replace(/[\u0900-\u097F]/g, (letter) => DEVANAGARI_SOUND[letter] ?? "")
    .replace(/tion/g, "sn")
    // "heights", "light": written, not heard.
    .replace(/gh(?=t|s|$|\s)/g, "")
    .replace(/ph|f/g, "p")
    .replace(/sh/g, "s")
    .replace(/t?ch/g, "C")
    .replace(/th/g, "t")
    .replace(/g(?=[eiy])/g, "j")
    .replace(/ck|q/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c(?![h])/g, (letter, at: number, all: string) =>
      /[a-z]/.test(all[at + 1] ?? "") || at === all.length - 1 ? "k" : letter,
    )
    .replace(/C/g, "c")
    .replace(/x/g, "ks")
    .replace(/z/g, "j");
  // "reminder" and "reminders" sound the same here.
  return text
    .replace(/[^bcdgjklmnprst]/g, "")
    .replace(/(.)\1+/g, "$1")
    .replace(/(?<=..)s$/, "");
}

/** Tools a keyword or a small slip of the pen may mean ("ocr", "wether"), for a question back; at most four. */
export function nearTools(target: string, tools: ManagedTool[]): ManagedTool[] {
  const want = norm(target);
  if (want.length < 3) return [];
  const byKeyword = tools.filter((t) =>
    [...t.keywords, ...t.actions.map((a) => a.name)].some((word) => norm(word) === want),
  );
  if (byKeyword.length) return byKeyword.slice(0, 4);
  if (want.length < 5) return [];
  return tools
    .filter((t) =>
      [norm(tailOf(t.id)), norm(t.name)].some(
        (name) => slips(name, want) <= (want.length > 8 ? 2 : 1),
      ),
    )
    .slice(0, 4);
}

/** Letters to change, add or drop to make one word the other. */
function slips(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length]!;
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

/** What came with FRIDAY: also the one module she puts into the workspace on the first start (capability-seed.ts). */
const cameWithHer = (tool: ManagedTool): boolean =>
  tool.shipped || /^modules\/[^/]+\/usage-analytics$/.test(tool.id);

/** "1 was added" */
const addedOf = (tools: ManagedTool[]): string => {
  const count = tools.filter((t) => !cameWithHer(t)).length;
  return `${count} ${count === 1 ? "was" : "were"} added`;
};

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

/** What is wrong with one toolkit, and what settles it. */
export type ToolProblem = {
  tool: ManagedTool;
  kind: "changed" | "draft" | "failed-check" | "failing" | "missing" | "python" | "platform";
  text: string;
  /** Programs to install, for `missing`. */
  programs?: string[];
};

/** What the manager knows about the condition of the tools; a part that could not be read is null. */
export type ToolCondition = {
  health: Record<string, ToolkitHealth> | null;
  usage: ToolUsageReport | null;
  facts: Record<string, ToolFacts> | null;
};

const oneLine = (value: unknown, max = 160): string => {
  const text = scrubSecrets(String(value ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

/** "count, 5 minutes ago"; an item that has one thing to do is only "5 minutes ago". */
const ranAt = (run: ToolRunRecord): string =>
  run.action && run.action !== "run" ? `${spokenName(run.action)}, ${ago(run.at)}` : ago(run.at);
/** "Weather › current", or the name alone. */
const labelOf = (tool: ManagedTool, action: ManagedAction): string =>
  tool.tree ? tool.name : `${tool.name} › ${spokenName(action.name)}`;

/** The words of a failure, or where to read them when the action's output is private or sensitive. */
const failureWords = (action: ManagedAction | undefined, error: unknown): string =>
  action?.private || action?.sensitive
    ? "the reason is on the Tools page, because its output is private"
    : oneLine(error) || "no reason was recorded";

/** The actions of a toolkit that keep failing: paused or on trial after failures. */
function failingActions(
  tool: ManagedTool,
  usage: ToolUsageReport | null,
): { action: ManagedAction; row: ToolReliabilityStat }[] {
  return tool.actions
    .map((action) => ({
      action,
      row: (usage?.reliability?.[action.key] ??
        usage?.reliability?.[`${tool.id}#${action.name}`]) as ToolReliabilityStat | undefined,
    }))
    .filter(
      (item): item is { action: ManagedAction; row: ToolReliabilityStat } =>
        item.row?.state === "cooling" || item.row?.state === "trial",
    );
}

/** Everything that needs the owner, worst first, in the order the Tools page lists it. */
export function toolProblems(tools: ManagedTool[], condition: ToolCondition): ToolProblem[] {
  const worst: ToolProblem[] = [];
  const later: ToolProblem[] = [];
  for (const tool of tools) {
    const failed = condition.facts?.[tool.id]?.verification;
    if (tool.source?.changedOnDisk)
      worst.push({
        tool,
        kind: "changed",
        // The exact reason from main: the files changed, or an earlier FRIDAY checked them without a pin.
        text: tool.source.changedReason
          ? `${tool.name}: ${oneLine(tool.source.changedReason, 200).replace(/\.$/, "")}`
          : `${tool.name}: its files changed since the sandbox test, so it stays off until they pass`,
      });
    else if (tool.source?.draft)
      worst.push({ tool, kind: "draft", text: `${tool.name} has no code yet` });
    else if (failed && failed.ok === false)
      worst.push({
        tool,
        kind: "failed-check",
        text: `${tool.name} failed its sandbox test${failed.error ? `: ${oneLine(failed.error, 120)}` : ""}`,
      });
    const failing = failingActions(tool, condition.usage);
    if (failing.length)
      later.push({
        tool,
        kind: "failing",
        text: `${tool.tree ? tool.name : `${tool.name}: ${failing.map(({ action }) => spokenName(action.name)).join(", ")}`} ${failing.length === 1 ? "keeps" : "keep"} failing (${failureWords(failing[0]!.action, failing[0]!.row.lastError)})`,
      });
    const own = condition.health?.[tool.id];
    if (!own || own.ok !== false) continue;
    if (!own.platformOk) {
      later.push({ tool, kind: "platform", text: `${tool.name} does not run on this PC` });
      continue;
    }
    const programs = [
      ...new Set((own.missing ?? []).map((dep) => dep.name || dep.catalogId || dep.bin)),
    ];
    if (programs.length)
      later.push({
        tool,
        kind: "missing",
        text: `${tool.name} needs ${programs.join(", ")}`,
        programs,
      });
    if (own.python?.length)
      later.push({
        tool,
        kind: "python",
        text: `${tool.name} needs the Python package${own.python.length === 1 ? "" : "s"} ${own.python.join(", ")}`,
      });
  }
  return [...worst, ...later];
}

const isBroken = (problem: ToolProblem) => problem.kind !== "platform";
const needsPrograms = (problem: ToolProblem) =>
  problem.kind === "missing" || problem.kind === "python" || problem.kind === "draft";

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
    `${tools.length} toolkit(s) in ${categories.size} categories with ${actions.length} action(s): ${on.filter((a) => a.risk === "safe").length} on, ${on.filter((a) => a.risk !== "safe").length} on but ask each time, ${actions.length - on.length} off${health ? `; ${setup.length} need setup` : ""}. ${tools.filter(cameWithHer).length} ship with FRIDAY, ${addedOf(tools)}.`,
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
  if (filter && !pool.length)
    lines.push(
      actionFilter || filter === "installed"
        ? `No tool is ${filter === "installed" ? "one you added" : filter === "asks" ? "set to ask first" : filter}.`
        : `No tool matches "${filter}".`,
    );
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
    `It is ${stateOf(tool)}, ${tool.shipped ? "ships with FRIDAY" : "was added by you"}${legacy ? `, and answers to ${legacy} older tool name(s)` : ""}.`,
    `Actions: ${list.map(actionLine).join("; ")}.`,
    "Safe actions run by themselves when they are on; write and exec actions ask before every run unless autonomy is Full; sensitive ones never send their output to a model.",
  ].join(" ");
}

function ambiguous(target: string, candidates: ManagedTool[]): string {
  const { one } = CAPABILITY_WORDS[candidates[0]?.tree ?? "tools"];
  return `More than one ${one} matches "${target}": ${candidates.map((t) => t.name).join(", ")}. Which one?`;
}
const namedOnes = (items: readonly ManagedTool[]): NamedThing[] =>
  items.map((item) => ({ one: CAPABILITY_WORDS[item.tree ?? "tools"].one, name: item.name }));
/** The items an answer names, in its own order, for "the second one" on the next line; none of a list too long for it. */
function namedInText(text: string, items: readonly ManagedTool[]): { named?: NamedThing[] } {
  const found = items
    .map((item) => ({ item, at: text.indexOf(item.name) }))
    .filter((row) => row.at >= 0)
    .sort((a, b) => a.at - b.at || b.item.name.length - a.item.name.length)
    .filter((row, i, rows) => row.at !== rows[i - 1]?.at);
  return found.length && found.length <= 12 ? { named: namedOnes(found.map((r) => r.item)) } : {};
}

const gateRisk = (actions: ManagedAction[]): "review" | "risky" =>
  actions.some((a) => a.risk === "exec") ? "risky" : "review";

type LastChange = {
  at: number;
  undo: () => Promise<{ ok: boolean; text: string }>;
};
/** The commands an "undo" on the next line takes back. */
export const CHANGE_KINDS: ReadonlySet<string> = new Set<ToolCommand["kind"]>([
  "enable",
  "disable",
  "enable-all",
  "disable-all",
  "enable-category",
  "disable-category",
  "remove",
  "rollback",
]);
const UNDO_MS = 10 * 60_000;
/** The last switch, version or removal the owner asked for in words, for an "undo" on his next line. */
let lastChange: LastChange | null = null;
const noteChange = (undo: LastChange["undo"]): void => {
  lastChange = { at: Date.now(), undo };
};
/** What he removed since FRIDAY started, newest first, so "bring the X skill back" finds it by name. */
let removed: { tool: ManagedTool; undo: RemovalUndo; host: ToolManagerHost }[] = [];

async function bringBack(
  tool: ManagedTool,
  undo: RemovalUndo,
  host: ToolManagerHost,
): Promise<{ ok: boolean; text: string }> {
  const back = await host.bringBack?.(undo).catch((error: unknown) => ({
    ok: false,
    error: String((error as Error)?.message ?? error),
  }));
  if (back?.ok) removed = removed.filter((row) => row.undo.stamp !== undo.stamp);
  return back?.ok
    ? { ok: true, text: `${tool.name} is back, as it was.` }
    : {
        ok: false,
        text: `${tool.name} could not be brought back: ${oneLine(back?.error || "its copy is gone", 240).replace(/\.+$/, "")}.`,
      };
}

const isExactly = (found: ReturnType<typeof resolveTool>, wanted: string): boolean =>
  "tool" in found && [found.tool.name, found.tool.id].some((name) => norm(name) === norm(wanted));
const removedAs = (wanted: string, tree: CapabilityKindTree) =>
  removed.find(
    ({ tool }) =>
      (tool.tree ?? "tools") === tree &&
      [tool.name, tool.id].some((name) => norm(name) === norm(wanted)),
  );

/** "Undo" right after a change made in words. Null when there is none, so the line means something else. */
export async function undoLastChange(): Promise<ToolManagementResult | null> {
  const change = lastChange;
  lastChange = null;
  if (!change || Date.now() - change.at > UNDO_MS) return null;
  const { ok, text } = await change.undo();
  return { handled: true, kind: "undo", ok, text };
}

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
      ...(options.explicit || a.default === "off" ? { explicit: true } : {}),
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

/** The state of a change that went to the approval gate, said to the owner. */
function gateLine(what: string, out: GateOutcome): string {
  if (out.state === "done") return `${what}: done (${out.detail}).`;
  if (out.state === "waiting")
    return `${what}: this waits for your approval in Self-management. Nothing has changed yet.`;
  if (out.state === "rejected") return `${what}: you did not approve it, so nothing changed.`;
  return `${what}: failed (${out.detail}).`;
}

/** What the voice says of a longer answer: its first sentences, up to about a breath. */
export function spokenAnswer(result: ToolManagementResult): string {
  if (result.spoken) return result.spoken;
  const flat = (result.shown ?? result.text).replace(/\s+/g, " ").trim();
  if (flat.length <= 260) return flat;
  const cut = flat.slice(0, 260);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "));
  return end > 60 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" ")).trimEnd()}…`;
}

const HALTED = "Stop everything is on, so nothing was started. Turn it off first.";
/** Commands that start work. Reading, and switching something off, still work while everything is stopped. */
const STARTS_WORK = new Set<ToolCommand["kind"]>([
  "create",
  "edit",
  "test",
  "repair",
  "repair-all",
  "install-missing",
  "install-dep",
  "run",
  "update",
  "update-all",
  "rollback",
  "duplicate",
  "preview",
  "reset",
  "schedule",
]);

type ManageOptions = { voice?: boolean; runId?: string };

/**
 * The names a line lists with commas and "and". A name that holds an "and" itself ("Bill and Renewal Radar") is found
 * first, so it is not cut in two; each is kept once.
 */
function namesIn(wanted: string, tools: ManagedTool[]): string[] {
  let rest = ` ${norm(wanted.replace(/,/g, " | "))} `;
  const whole: string[] = [];
  for (const tool of [...tools].sort((a, b) => b.name.length - a.name.length)) {
    const name = ` ${norm(tool.name)} `;
    if (!/\s(?:and|aur|और)\s/.test(name) || !rest.includes(name)) continue;
    whole.push(tool.name);
    rest = rest.replace(name, " | ");
  }
  if (!whole.length)
    return wanted.split(/\s*,\s*(?:and\s+|aur\s+)?|\s+(?:and|aur|और)\s+/).filter(Boolean);
  const others = rest
    .split(/\||\s(?:and|aur|और)\s/)
    .map((name) => name.replace(/^(?:\s*(?:and|aur|और)\s)+|(?:\s(?:and|aur|और)\s*)+$/g, "").trim())
    .filter((name) => name && !/^(?:and|aur|और)$/.test(name));
  return [...new Set([...whole, ...others])];
}

export async function manageTools(
  prompt: string,
  host: ToolManagerHost = defaultHost,
  options: ManageOptions = {},
): Promise<ToolManagementResult | null> {
  const command = parseToolCommand(prompt);
  return command ? carryOut(command, host, options) : null;
}

/** One command of one kind. The words are a tool's; `manageOther` says them in the kind's own. */
async function carryOut(
  command: ToolCommand,
  host: ToolManagerHost,
  options: ManageOptions = {},
): Promise<ToolManagementResult | null> {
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
    result(out.state === "done" || out.state === "waiting", gateLine(what, out));
  if (STARTS_WORK.has(command.kind) && host.halted?.()) return result(false, HALTED);
  const turn: ToolTurn = options.runId ? { runId: options.runId } : {};

  // Answers that need no list.
  if (command.kind === "create-ask")
    return result(
      true,
      'What should the new tool do? Say it in one line, for example "create a tool that renames photos by date".',
    );
  if (command.kind === "create-help")
    return result(
      true,
      'Say it in one line, for example "create a tool that renames photos by date": I write it, test it in the sandbox and ask you before it is installed. If you already have one, open Tools, Add & create, and import its file, zip, folder or GitHub link. Either way it stays off until its test passed, and it asks before it changes anything.',
      {
        chips: [{ label: "Create a tool", prompt: "create a tool" }],
        links: [{ label: "Open Add & create", route: "/tools?section=create" }],
      },
    );
  if (command.kind === "forge-status") return forgeStatus(host, result);
  if (command.kind === "import")
    return openPage(host, "/tools?section=create", result, {
      shown:
        "The Tools page is open at Add & create: import a file, a zip, a folder or a GitHub link there. It is tested in the sandbox before anything turns on.",
      hidden:
        "Open the Tools page and choose Add & create: it imports a file, a zip, a folder or a GitHub link.",
    });

  let tools: ManagedTool[];
  try {
    tools = await host.list();
  } catch {
    // An empty list would read as "you have no tools" and "no tool is called weather".
    return result(
      false,
      "I could not read the list of tools right now, so nothing was changed. Try again in a moment.",
    );
  }

  if (command.kind === "open" && !command.target)
    return openPage(
      host,
      command.section && command.section !== "tools"
        ? `/tools?section=${command.section}`
        : "/tools",
      result,
      { shown: "The Tools page is open.", hidden: "Open Tools in the sidebar." },
    );

  if (command.kind === "health") {
    const condition = await readCondition(host, true);
    return healthAnswer(tools, condition.health, result, toolProblems(tools, condition));
  }

  if (command.kind === "install-dep") return installDependency(command.name, tools, host, result);

  if (command.kind === "can-do") {
    const health = await readHealth(host);
    const can = canDo(command.ask, command.explicit, tools, health, result);
    return can && { ...can, ...namedInText(can.text, tools) };
  }

  if (command.kind === "list") {
    if (command.filter === "setup" || command.filter === "broken")
      return problemList(command.filter, tools, host, result);
    if (command.filter === "pinned") return pinnedList(tools, host, result);
    if (command.filter === "recommended")
      return result(
        true,
        'The safe tools are on already, and the others ask before they change something, so there is nothing you need to turn on first. Ask me "which plugins do you recommend" or the same about workflows, modules and agents.',
      );
    const text = describeTools(tools, command.filter, await readHealth(host));
    return result(true, text, namedInText(text, tools));
  }

  if (command.kind === "history" && !command.target) return usedTools(tools, host, command, result);
  if (command.kind === "failed") return failedTools(tools, host, Boolean(command.today), result);
  if (command.kind === "unused") return unusedTools(tools, host, result);
  if (command.kind === "repair-all") return repairAll(tools, host, result);
  if (command.kind === "update-all") return updateAll(tools, host, result);
  if (command.kind === "stop" && !command.target) return stopWork(null, host, result);
  if (command.kind === "install-missing" && !command.target)
    return installMissing(tools, null, host, result);

  if (command.kind === "create") {
    // What exists already is offered first: a second tool for the same job only makes the right one harder to find.
    const sources = tools.map((t) => t.source).filter((t): t is ToolPackManifest => Boolean(t));
    const match = command.force
      ? undefined
      : (await import("./tool-forge-engine"))
          .findExisting(command.goal, sources, 1)
          .find((found) => found.strong);
    if (match) {
      const label = `${match.tool.name}${match.action ? ` › ${spokenName(match.action.name)}` : ""}`;
      const onPrompt = switchPrompt(match.tool.name, match.action?.name);
      return result(
        true,
        `You already have ${label}: ${oneLine(match.action?.summary || match.tool.description, 120).replace(/[.\s]+$/, "")}. It is ${match.on ? "on" : `off; say "${onPrompt}" to use it`}. If you still want a new one, say "${createPrompt(command.goal, true)}".`,
        {
          chips: [
            ...(match.on ? [] : [{ label: `Turn on ${label}`, prompt: onPrompt }]),
            { label: "Create it anyway", prompt: createPrompt(command.goal, true) },
          ],
        },
      );
    }
    const out = await host.create({ goal: command.goal }, turn);
    return result(
      out.ok,
      out.ok
        ? `Writing a new tool for "${command.goal}". It is tested in the sandbox and installed only after you approve it in Self-management; then only its safe actions turn on. It is NOT installed yet; I will tell you here when it is done.`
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
      if (out.ok) noteSwitchedOff(host, on, [], "what was on");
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
    if (out.state === "done") noteSwitchedOn(host, pick, [], "what was off");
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
        { unknown: true },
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

  if (!("target" in command) || !command.target) return null;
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
  const wanted = command.target ?? "";
  const switching =
    command.kind === "enable" || command.kind === "disable" || command.kind === "remove";
  if ((command.kind === "enable" || command.kind === "disable") && !command.action) {
    // "Turn off the weather and shell tools": every one named, or none of them.
    const names = namesIn(wanted, tools);
    const each = names.map((name) => resolveTool(name, tools, true));
    if (names.length > 1 && "none" in resolveTool(wanted, tools, true)) {
      const named = each.flatMap((match) => ("tool" in match && !match.action ? [match.tool] : []));
      if (named.length === names.length)
        return toggleTools(
          host,
          named,
          command.kind === "enable",
          named
            .map((t) => t.name)
            .join(", ")
            .replace(/, ([^,]*)$/, " and $1"),
          false,
          result,
          done,
        );
      if (named.length) {
        const unclear = names.filter((_, i) => !("tool" in each[i]!));
        return result(
          false,
          `I know ${named.map((t) => t.name).join(", ")}, but not which tool "${unclear.join('", "')}" is. Nothing changed.`,
        );
      }
    }
  }
  const found = resolveTool(wanted, tools, switching);
  // Taken away a moment ago: "bring it back" does, and removing it again has nothing to remove.
  if ((command.kind === "rollback" || command.kind === "remove") && !isExactly(found, wanted)) {
    const gone = removedAs(wanted, host.tree ?? "tools");
    if (gone && command.kind === "rollback") {
      const back = await bringBack(gone.tool, gone.undo, gone.host);
      return result(back.ok, back.text);
    }
    if (gone)
      return result(
        true,
        `${gone.tool.name} is removed already. To have it again, say "bring the ${gone.tool.name} tool back".`,
        { chips: [{ label: "Bring it back", prompt: `bring the ${gone.tool.name} tool back` }] },
      );
  }
  if ("none" in found) {
    // A plural "network tools" may be a category.
    if ((command.kind === "enable" || command.kind === "disable") && !command.action) {
      const inCategory = tools.filter((t) => norm(t.category) === norm(wanted));
      if (inCategory.length)
        return toggleTools(
          host,
          inCategory,
          command.kind === "enable",
          `the ${wanted} tools`,
          true,
          result,
          done,
        );
    }
    // "tell me about the hammer tool", "use the right tool for the job": not about FRIDAY's tools.
    // "QR tool ke bare me batao" names what a tool does; that word stands on it.
    if (command.kind === "describe") {
      const said = norm(wanted);
      const does = tools.some((tool) =>
        tool.actions.some((row) => norm(row.name) === said || norm(spokenName(row.name)) === said),
      );
      return does ? canDo(wanted, true, tools, await readHealth(host), result) : null;
    }
    if (command.kind === "run") return null;
    if ((command.kind === "enable" || command.kind === "disable") && command.plural) return null;
    const near = nearTools(wanted, tools);
    if (!near.length && !switching) return null;
    return result(
      false,
      near.length
        ? `No tool is called "${wanted}". Did you mean ${near.map((t) => t.name).join(", ")}?`
        : `No tool is called "${wanted}". Say "what tools do you have" for the list.`,
      // A keyword of a tool ("ocr") is about FRIDAY's tools; anything else may be an app or a program.
      near.length ? {} : { unknown: true },
    );
  }
  if ("candidates" in found)
    return result(false, ambiguous(wanted, found.candidates), {
      named: namedOnes(found.candidates),
    });
  const tool = found.tool;
  const actionName = ("action" in command && command.action) || found.action;
  const action = actionName ? resolveAction(tool, actionName) : null;
  if (actionName && !action)
    return result(
      false,
      `${tool.name} has no action called "${actionName}". Its actions: ${tool.actions.map((a) => a.name).join(", ")}.`,
    );

  // An answer about one toolkit leads to it.
  const about: Answer = (ok, text, extra) => result(ok, text, { ...linkTo(tool), ...extra });
  switch (command.kind) {
    case "why":
    case "check":
      return toolState(tool, host, command.kind === "check", about);
    case "history":
      return toolHistory(tool, host, about);
    case "test":
      return testTool(tool, host, about);
    case "repair":
      return repairTool(tool, host, turn, result);
    case "install-missing":
      return installMissing(tools, tool, host, result);
    case "install-tool":
      // A shipped toolkit's name is usually a program's too ("install the git tool"): the Install Manager answers.
      return tool.shipped
        ? null
        : result(
            true,
            `${tool.name} is already installed. It is ${stateOf(tool)}.`,
            tool.actions.some((a) => a.enabled)
              ? {}
              : { chips: [{ label: `Turn on ${tool.name}`, prompt: switchPrompt(tool.name) }] },
          );
    case "pin":
    case "unpin":
      return pinTool(tool, host, command.kind === "pin", result);
    case "open":
      return openPage(host, pageRoute(tool), result, {
        shown: `${tool.name} is open on the Tools page.`,
        hidden: `Open Tools in the sidebar and choose ${tool.name}.`,
      });
    case "edit":
      return editTool(tool, command.change, host, turn, result);
    case "show-code":
      return showCode(tool, host, result);
    case "versions":
      return listVersions(tool, host, result);
    case "rollback":
      return rollBack(tool, command.version, host, result, done);
    case "export":
      return exportTool(tool, host, result);
    case "duplicate":
      return duplicateTool(tool, command.name, host, result, done);
    case "stop":
      return stopWork(tool, host, result);
    case "reset":
      return resetTool(tool, host, result, done);
    case "update":
      return updateTool(tool, Boolean(command.checkOnly), host, result, done);
  }

  if (command.kind === "describe")
    return result(true, describeTool(tool, action), linkTo(tool, action?.name));

  if (command.kind === "remove") {
    if (tool.shipped)
      return result(
        false,
        `${tool.name} ships with FRIDAY, so it cannot be removed. It can be switched off: say "disable the ${tool.name} tool".`,
      );
    const out = await host.gate(
      `Remove tool - ${tool.name}`,
      `Deletes the added tool ${tool.id} from this workspace. Tools that ship with FRIDAY are refused. A copy is kept, so it can be brought back.`,
      "risky",
      [`capability:${tool.id}`],
      async () => {
        const r = await host.remove(tool);
        if (r.ok && r.undo) {
          const { undo } = r;
          removed = [{ tool, undo, host }, ...removed].slice(0, 20);
          noteChange(() => bringBack(tool, undo, host));
        }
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
        `${tool.name} · ${chosen.name} is sensitive: its output never goes to a model, so it does not run from chat or voice. You can run it from the Test box on the Tools page.`,
        linkTo(tool, chosen.name),
      );
    if (!chosen.enabled)
      return result(
        false,
        `${tool.name} · ${chosen.name} is off. Say "${switchPrompt(tool.name, chosen.name)}" first${chosen.risk !== "safe" ? " (it asks before every run)" : ""}.`,
        {
          chips: [
            {
              label: `Turn on ${spokenName(chosen.name)}`,
              prompt: switchPrompt(tool.name, chosen.name),
            },
          ],
          ...linkTo(tool, chosen.name),
        },
      );
    const argsText = rest.replace(/^\s*(?:on|with|for|:)\s*/i, "");
    const json = /^\s*\{[\s\S]*\}\s*$/.test(argsText) ? asRecord(safeJson(argsText)) : null;
    const extracted =
      json ??
      wholeText(argsText, chosen.params) ??
      extractArgs(argsText, chosen.params, { drop: [tool.name, chosen.name] });
    const check = validateArgs(chosen.params, extracted);
    if (!check.ok)
      return result(
        false,
        `${tool.name} · ${chosen.name} needs ${[...check.missing, ...check.errors].join("; ")}. Tell me that and I will run it.`,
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
          {
            chips: [{ label: `Install ${name}`, prompt: `install ${name}` }],
            ...linkTo(tool, chosen.name),
          },
        );
      }
      return result(false, status, linkTo(tool, chosen.name));
    }
    const output = describeToolValue(out.value);
    if (chosen.private || (out as { private?: boolean }).private === true)
      // The output is for the owner's eyes: shown in the chat bubble, never in the text a model reads or the voice says.
      return result(true, `${status} Its output is private: it is shown to you only.`, {
        privateOutput: ownerView(out.value),
        privateLabel: label,
      });
    return result(
      true,
      `${status}\n${fenceToolOutput(label, options.voice ? output.slice(0, 600) : output)}`,
      {
        toolOutput: true,
        shown: `${status}\n${output.slice(0, 2000)}`,
        // The words of the output are never said when no model phrased them: only that it ran.
        spoken: status,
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

/** Words that say what to do, not what it is about: "merge" is in Git and in PDF, "pdf" is only in PDF. */
const DOING =
  /^(?:merge|split|convert|make|create|build|write|read|open|show|find|search|check|get|give|tell|list|count|sort|clean|compress|resize|rename|copy|move|delete|remove|add|change|edit|extract|run|start|stop|download|send|play|help|kar\w*|bana\w*|dikha\w*|with|from|into|some|this|that|your|please)$/;

/** The items whose name, category, words or summary hold the subject of a question, the closest first. */
function aboutSubject(ask: string, items: ManagedTool[]): ManagedTool[] {
  const stem = (word: string) => word.replace(/(?:ies|es|s)$/, "");
  const subjects = (
    ask
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}+#]{3,}/gu)
      ?.map(subjectWord) ?? []
  )
    .filter((word) => !DOING.test(word) && !FILLER.test(word))
    .map(stem);
  if (!subjects.length) return [];
  const words = (text: string) =>
    new Set((text.toLowerCase().match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? []).map(stem));
  const phrasesOf = (item: ManagedTool) =>
    ((item.item ?? item.source) as { phrases?: string[] } | undefined)?.phrases?.join(" ") ?? "";
  return items
    .map((item) => {
      const name = words(`${item.name} ${item.category}`);
      const rest = words(`${item.keywords.join(" ")} ${item.summary} ${phrasesOf(item)}`);
      const points = subjects.map((word) => (name.has(word) ? 2 : rest.has(word) ? 1 : 0));
      return {
        item,
        score: points.some((n) => !n) ? 0 : points.reduce<number>((sum, n) => sum + n, 0),
      };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .map((row) => row.item);
}
/** Words around a subject in Hinglish and English that say nothing of it. */
const FILLER =
  /^(?:kaam|काम|jo|mere|mera|meri|mujhe|liye|sake|kare|karta|karti|dhoond\w*|dhund\w*|khoj\w*|nikal\w*|bata\w*|banaye|dekh\w*|gin\w*|bhej\w*|padh\w*|chhot\w*|small|little|prep|preparation|taiyari|tayyari|tayari|तैयारी|देख\S*|कर\S*|वाल\S*|बता\S*|लिए|the|for|and|any|all|can|how|what|which|you|are|is|have|help|helps|does|work|works|related|about)$/;

/** Does the toolkit know the subject of the request (its nouns), beyond the verb? */
function knowsSubject(ask: string, tool: ManagedTool, action: ManagedAction): number {
  const subjects = (ask.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []).filter(
    (word) => !DOING.test(word),
  );
  if (!subjects.length) return 0;
  const said =
    ` ${tool.name} ${tool.keywords.join(" ")} ${tool.summary} ${action.name} ${action.summary} `.toLowerCase();
  return subjects.some((word) => said.includes(word)) ? 0.2 : -0.2;
}

/** The toolkits with actions on a subject of one or two words, a line each; none when it is no subject they share. */
function toolsAbout(
  ask: string,
  tools: ManagedTool[],
  health: Record<string, ToolkitHealth> | null,
): string[] {
  const words = ask.trim().toLowerCase().split(/\s+/);
  if (words.length > 2 || words.some((word) => DOING.test(word))) return [];
  const says = new RegExp(
    words
      .map(
        (word) =>
          `(?=[\\s\\S]*(?<![\\p{L}\\p{M}\\p{N}])${escaped(word)}s?(?![\\p{L}\\p{M}\\p{N}]))`,
      )
      .join(""),
    "iu",
  );
  const found = tools.flatMap((tool) => {
    const own = tool.actions.filter(
      (action) => !action.sensitive && says.test(`${spokenName(action.name)} ${action.summary}`),
    );
    return own.length ? [{ tool, own }] : [];
  });
  if (found.reduce((sum, row) => sum + row.own.length, 0) < 3) return [];
  return found
    .sort((a, b) => b.own.length - a.own.length || a.tool.name.localeCompare(b.tool.name))
    .slice(0, 6)
    .map(({ tool, own }) => {
      const need = own.flatMap((action) => actionNeeds(tool, action, health).missing)[0];
      const state = own.some((action) => action.enabled) ? "" : " (off)";
      return `${tool.name}${state}: ${own
        .slice(0, 8)
        .map((action) => spokenName(action.name))
        .join(
          ", ",
        )}${own.length > 8 ? ` and ${own.length - 8} more` : ""}${need ? `. Some of it needs ${need.name || need.catalogId || need.bin}` : ""}`;
    });
}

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
  const find = (words: string) =>
    candidateTools(words, sources)
      .flatMap((source) => {
        const tool = byId.get(source.id);
        return tool
          ? entriesOf(tool).map((entry) => ({
              tool,
              action: tool.actions.find((a) => a.name === entry.action!.name)!,
              score: scoreEntry(words, entry),
            }))
          : [];
      })
      .filter((hit) => hit.action && hit.score >= MIN_SCORE)
      .map((hit) => ({ ...hit, score: hit.score + knowsSubject(words, hit.tool, hit.action) }))
      .sort(
        (a, b) =>
          b.score - a.score || Number(a.action.sensitive ?? false) - Number(b.action.sensitive),
      )
      .slice(0, 3);
  // "What tools do you have for pdf" names a subject, not a deed: everything that knows it, not the nearest three.
  const known = explicit ? toolsAbout(ask, tools, health) : [];
  if (known.length)
    return result(
      true,
      [`For ${ask.trim()} I have:`, ...known, "Say what you need in one line and I do it."].join(
        "\n",
      ),
    );
  let hits = find(ask);
  if (!hits.length)
    hits =
      plainForms(ask)
        .map(find)
        .sort((x, y) => (y[0]?.score ?? 0) - (x[0]?.score ?? 0))[0] ?? [];
  if (!hits.length) {
    // "can you write me a poem" is a request, not a question about tools: the conversation answers it.
    if (!explicit) return null;
    return result(
      true,
      `No tool for that yet. I can write one: say "${createPrompt(ask)}" (it is tested in the sandbox and waits for your OK, like Create and test on the Tools page).`,
      { chips: [{ label: "Create this tool", prompt: createPrompt(ask) }] },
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
      return `${label} can, but it's off. Say "${switchPrompt(tool.name, action.name)}".`;
    return `Yes, ${label}${action.risk !== "safe" ? " (asks first)" : ""}: ${action.summary.replace(/[.\s]+$/, "")}.`;
  });
  // "Can you merge a.pdf and b.pdf" is an order with everything in it: the router carries it out and main asks him.
  if (!explicit) {
    const order = proposeAction(ask, sources);
    if (order && !order.off && !order.missing.length) return null;
  }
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
  problems: ToolProblem[] = [],
): ToolManagementResult {
  // What the run history and the sandbox say, beside the missing programs counted below.
  const more = problems.filter((p) => !needsPrograms(p) && p.kind !== "platform");
  const history = more.length
    ? `Needs a look: ${more
        .slice(0, 6)
        .map((p) => p.text)
        .join("; ")}. Say "fix the ${more[0]!.tool.name} tool" and I will try.`
    : "";
  if (!health)
    return result(
      false,
      [
        `I could not read the tools' health right now. ${describeTools(tools).split("\n")[0]}`,
        history,
      ]
        .filter(Boolean)
        .join("\n"),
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
  if (history) lines.push(history);
  const chips = [
    ...(more.length
      ? [
          {
            label: `Fix ${more[0]!.tool.name}`,
            prompt: `fix the ${more[0]!.tool.name} tool`,
          },
        ]
      : []),
    ...[...needs.values()]
      .filter((row) => !row.name.startsWith("Python "))
      .map((row) => ({ label: `Install ${row.name}`, prompt: `install ${row.name}` })),
  ].slice(0, 3);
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

/**
 * "run the text tool slug Hello World": an action that takes one text gets every word behind its name as it was typed.
 * Null when it takes anything else, or when the words name a parameter themselves ("text: Hello, words 5").
 */
function wholeText(text: string, params: ToolActionInfo["params"]): Record<string, unknown> | null {
  const names = Object.keys(params?.properties ?? {});
  const [only, more] = params?.required ?? [];
  const schema = only ? params?.properties?.[only] : undefined;
  if (
    !only ||
    more ||
    schema?.type !== "string" ||
    schema.enum ||
    !/^(?:text|value|html|content)$/.test(only)
  )
    return null;
  if (names.some((name) => new RegExp(`\\b${name}\\s*[:=]`, "i").test(text))) return null;
  const said = text.trim().replace(/^(["'“])([\s\S]*)["'”]$/, "$2");
  // Anything that names a file, or a number the other parameters may want, is read by the router's own reader.
  if (!said || /[\\/]|\.\w{1,5}\b|\d/.test(said)) return null;
  return { [only]: said };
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

const spokenName = (name: string) => name.replace(/_/g, " ");

/** The words that switch a tool, or one action of it, on; a chip sends exactly this. */
const switchPrompt = (tool: string, action?: string) =>
  `turn on the ${tool} tool${action ? ` ${spokenName(action)} action` : ""}`;

/** "rename photos" → "create a tool to rename photos"; "ringtone making" → "create a tool for ringtone making". */
function createPrompt(ask: string, anyway = false): string {
  const goal = ask.trim();
  const lead = `create a tool ${anyway ? "anyway " : ""}`;
  if (/^(?:that|which|jo)\s/i.test(goal)) return `${lead}${goal}`;
  const naming = /^\S+ing\b/i.test(goal) || /ing$/i.test(goal) || /^(?:a|an|the|my)\s/i.test(goal);
  return `${lead}${naming ? "for" : /^\S+[^s\W]s\s/i.test(goal) ? "that" : "to"} ${goal}`;
}

/** "merging pdfs" also as "merge pdf", "merg pdf": the catalogue's words are plain verbs and singular nouns. */
function plainForms(ask: string): string[] {
  const roots: ((root: string) => string)[] = [
    (root) => root,
    (root) => `${root}e`,
    (root) => root.replace(/([a-z])\1$/i, "$1"),
  ];
  const forms = roots.map((verb) =>
    ask
      .split(/\s+/)
      .map((word) =>
        word
          .replace(/^(\w{3,})ing$/i, (_all, root: string) => verb(root))
          .replace(/^(\w{2,}[^s\W])s$/i, "$1"),
      )
      .join(" "),
  );
  return [...new Set(forms)].filter((form) => form !== ask);
}

/** The page of one item of any kind. */
const pageOf = (id: string, action?: string) =>
  treeOf(id) === "tools" ? toolRoute(id, action) : capabilityRoute(id);
const pageRoute = (tool: ManagedTool, action?: string) => pageOf(tool.id, action);
/** The button that opens one toolkit, or one action of it, on the Tools page. */
const linkTo = (tool: ManagedTool, action?: string) => ({
  links: [{ label: `Open ${tool.name}`, route: pageRoute(tool, action) }],
});

async function readCondition(host: ToolManagerHost, force = false): Promise<ToolCondition> {
  const [health, usage, facts] = await Promise.all([
    readHealth(host, force),
    Promise.resolve(host.usage?.() ?? null).catch(() => null),
    Promise.resolve(host.facts?.() ?? null).catch(() => null),
  ]);
  return { health, usage, facts };
}

function ago(at: number | null | undefined, now = Date.now()): string {
  if (!at) return "at an unknown time";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const midnight = (now = Date.now()): number => {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

async function openPage(
  host: ToolManagerHost,
  route: string,
  result: Answer,
  say: { shown: string; hidden: string },
): Promise<ToolManagementResult> {
  const opened = host.open ? await host.open(route).catch(() => false) : false;
  return result(opened, opened ? say.shown : say.hidden);
}

/** "is my new tool ready": the newest tool FRIDAY wrote or changed in this session. */
function forgeStatus(host: ToolManagerHost, result: Answer): ToolManagementResult {
  const run = host.forgeRuns?.().find((item) => (item.tree ?? "tools") === (host.tree ?? "tools"));
  if (!run)
    return result(
      true,
      "No new tool is being written, and none was written since FRIDAY started. Your added tools are on the Tools page.",
    );
  const what = run.repairOf
    ? `The new version of ${run.repairOf.name}`
    : `The new tool for "${oneLine(run.goal, 80)}"`;
  if (run.stage === "done") return result(true, run.summary || `${what} is installed.`);
  if (run.stage === "failed")
    return result(
      false,
      `${what} was not installed: ${oneLine(run.error, 200) || "no reason given"}.`,
    );
  if (run.awaitingApproval)
    return result(
      true,
      `${what} passed its sandbox test and waits for your approval in Self-management. It is not installed yet.`,
    );
  const stage = {
    planning: "being planned",
    writing: `being written (attempt ${Math.max(1, run.attempts)})`,
    verifying: "being tested in the sandbox",
    installing: "being installed",
  }[run.stage];
  return result(true, `${what} is still ${stage}. It is not ready yet.`);
}

/** "which tools are broken", "which tools need setup": the toolkits first, then the Install Manager's own line. */
async function problemList(
  filter: "setup" | "broken",
  tools: ManagedTool[],
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const condition = await readCondition(host);
  const all = toolProblems(tools, condition);
  const pick = all.filter(filter === "setup" ? needsPrograms : isBroken);
  const read = condition.health || condition.usage || condition.facts;
  const lines = pick.length
    ? [
        `${pick.length} thing${pick.length === 1 ? "" : "s"} to look at in ${new Set(pick.map((p) => p.tool.id)).size} toolkit(s):`,
        ...pick.slice(0, 10).map((p) => `${p.text}.`),
        ...(pick.length > 10 ? [`And ${pick.length - 10} more on the Tools page.`] : []),
      ]
    : [
        !read
          ? "I could not read the tools' condition right now."
          : filter === "setup"
            ? "No toolkit is missing anything."
            : "No toolkit is broken or failing.",
      ];
  const note = await Promise.resolve(
    host.installerNote?.(filter === "setup" ? "missing" : "broken") ?? "",
  ).catch(() => "");
  if (note) lines.push(`Install Manager: ${note}`);
  const programs = [...new Set(pick.flatMap((p) => p.programs ?? []))];
  const repair = pick.find((p) => !needsPrograms(p));
  const chips = [
    ...(repair
      ? [{ label: `Fix ${repair.tool.name}`, prompt: `fix the ${repair.tool.name} tool` }]
      : []),
    ...(programs.length > 1
      ? [{ label: "Install all missing", prompt: "install missing tools" }]
      : []),
    ...programs.map((name) => ({ label: `Install ${name}`, prompt: `install ${name}` })),
  ].slice(0, 3);
  return result(Boolean(read), lines.join("\n"), {
    spoken: pick.length
      ? `${pick
          .slice(0, 3)
          .map((p) => p.text)
          .join(". ")}.${pick.length > 3 ? ` And ${pick.length - 3} more.` : ""}`
      : lines[0]!,
    ...(chips.length ? { chips } : {}),
    ...(pick.length
      ? {
          links: [
            {
              label: "Open the list",
              route: `/tools?status=${filter === "setup" ? "setup" : "attention"}`,
            },
          ],
        }
      : {}),
  });
}

function pinnedList(tools: ManagedTool[], host: ToolManagerHost, result: Answer) {
  const ids = host.pinned?.() ?? [];
  const pinned = ids
    .map((id) => tools.find((t) => t.id === id))
    .filter((t): t is ManagedTool => Boolean(t));
  return result(
    true,
    pinned.length
      ? `Pinned: ${pinned.map((t) => `${t.name} (${stateOf(t)})`).join(", ")}.`
      : 'No tool is pinned. Say "pin the weather tool" to pin one.',
  );
}

function pinTool(
  tool: ManagedTool,
  host: ToolManagerHost,
  on: boolean,
  result: Answer,
): ToolManagementResult {
  const pinned = host.pinned?.().includes(tool.id) ?? false;
  if (pinned === on)
    return result(
      true,
      `${tool.name} is ${on ? "already pinned" : "not pinned"}. Nothing changed.`,
    );
  const ok = host.setPinned?.(tool.id, on) ?? false;
  return result(
    ok,
    ok
      ? `${tool.name} is ${on ? "pinned at the top of the Tools page" : "no longer pinned"}.`
      : `I could not ${on ? "pin" : "unpin"} ${tool.name}.`,
  );
}

const NO_HISTORY = "I could not read the run history right now.";

/** "what tools did you use today", "most used tools". */
async function usedTools(
  tools: ManagedTool[],
  host: ToolManagerHost,
  ask: { today?: boolean; most?: boolean },
  result: Answer,
): Promise<ToolManagementResult> {
  const { usage } = await readCondition({ usage: host.usage } as ToolManagerHost);
  if (!usage) return result(false, NO_HISTORY);
  const from = ask.today ? midnight() : 0;
  const names = new Map(tools.map((t) => [t.id, t.name] as const));
  // The one run log holds every kind; this answer is about one.
  const tree = tools[0]?.tree ?? "tools";
  const own = Object.entries(usage.toolkits ?? {}).filter(([id]) => treeOf(id) === tree);
  const mixed = own.length < Object.keys(usage.toolkits ?? {}).length;
  const total = mixed ? own.reduce((sum, [, row]) => sum + row.runs, 0) : usage.total;
  const rows = own
    .map(([id, row]) => ({ ...row, name: names.get(id) ?? tailOf(id) }))
    .filter((row) => (row.lastAt ?? 0) >= from && row.runs > 0)
    .sort((a, b) => (ask.most ? b.runs - a.runs : (b.lastAt ?? 0) - (a.lastAt ?? 0)));
  if (!rows.length)
    return result(true, ask.today ? "No tool has run today." : "No tool run is recorded yet.");
  const lines = rows.slice(0, 8).map((row) => {
    const asked = row.asked ?? 0;
    const failed = row.runs - row.ok;
    return `${row.name}: last ${ago(row.lastAt)}, ${row.runs} run${row.runs === 1 ? "" : "s"} in all${failed ? `, ${failed} failed` : ""}${asked ? `, ${asked} needed more to go on` : ""}`;
  });
  return result(
    true,
    [
      ask.today
        ? mixed
          ? `${rows.length} toolkit(s) ran today.`
          : `${usage.today} tool run${usage.today === 1 ? "" : "s"} today, in ${rows.length} toolkit(s).`
        : `${ask.most ? "Most used" : "Last used"} tools (${total} run${total === 1 ? "" : "s"} recorded):`,
      ...lines,
    ].join("\n"),
    {
      spoken: `${ask.today ? "Today" : ask.most ? "Most used" : "Last used"}: ${rows
        .slice(0, 4)
        .map((row) => row.name)
        .join(", ")}.`,
      chips: [{ label: "Open activity", prompt: "open tools activity" }],
    },
  );
}

/** "which tool failed last", "which tools are failing": from the run journal, with the recorded reason. */
async function failedTools(
  tools: ManagedTool[],
  host: ToolManagerHost,
  today: boolean,
  result: Answer,
): Promise<ToolManagementResult> {
  const { usage } = await readCondition({ usage: host.usage } as ToolManagerHost);
  if (!usage) return result(false, NO_HISTORY);
  const from = today ? midnight() : 0;
  const rows = tools
    .flatMap((tool) =>
      tool.actions.map((action) => {
        const key = usage.reliability?.[action.key] ? action.key : `${tool.id}#${action.name}`;
        return { tool, action, row: usage.reliability?.[key], used: usage.actions?.[key] };
      }),
    )
    .filter(({ row, used }) =>
      row
        ? Boolean(row.lastFailAt) && (row.lastFailAt ?? 0) >= from
        : // An older run journal has only the counts, and cannot say when a run failed.
          !today && Boolean(used && used.ok < used.runs),
    )
    .sort((a, b) => (b.row?.lastFailAt ?? 0) - (a.row?.lastFailAt ?? 0));
  if (!rows.length)
    return result(true, `No tool run failed${today ? " today" : " in the recorded history"}.`);
  const lines = rows.slice(0, 6).map(({ tool, action, row, used }) => {
    const label = labelOf(tool, action);
    if (!row) return `${label}: ${used!.runs - used!.ok} of ${used!.runs} runs failed.`;
    const paused = row.state === "cooling" ? " It is paused for automatic use for now." : "";
    return `${label}, ${ago(row.lastFailAt)}: ${failureWords(action, row.lastError).replace(/\.+$/, "")}.${paused}`;
  });
  const first = rows[0]!.tool.name;
  return result(true, lines.join("\n"), {
    spoken: lines.slice(0, 2).join(" "),
    chips: [{ label: `Fix ${first}`, prompt: `fix the ${first} tool` }],
    ...linkTo(rows[0]!.tool, rows[0]!.action.name),
  });
}

/** Added tools that nobody used, that keep failing, or that do what another added tool does. Suggestions only. */
export function staleTools(
  tools: ManagedTool[],
  usage: ToolUsageReport | null,
): { tool: ManagedTool; why: string }[] {
  const added = tools.filter((t) => !t.shipped);
  const plain = (t: ManagedTool) => norm(t.name).replace(/\s+\d+$/, "");
  const out: { tool: ManagedTool; why: string }[] = [];
  added.forEach((tool, i) => {
    const twin = added.slice(0, i).find((other) => plain(other) === plain(tool));
    const used = usage?.toolkits?.[tool.id];
    if (twin) out.push({ tool, why: `has the same name as ${twin.name}` });
    else if (usage && !used?.runs) out.push({ tool, why: "has no recorded run" });
    else if (used && used.runs >= 3 && used.ok === 0)
      out.push({ tool, why: `failed all ${used.runs} recorded runs` });
  });
  return out;
}

async function unusedTools(
  tools: ManagedTool[],
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const { usage } = await readCondition({ usage: host.usage } as ToolManagerHost);
  if (!usage) return result(false, NO_HISTORY);
  const stale = staleTools(tools, usage);
  const shipped = tools.filter((t) => t.shipped && !usage.toolkits?.[t.id]?.runs);
  const lines = [
    stale.length
      ? `Added tools you may not need: ${stale.map((s) => `${s.tool.name} (${s.why})`).join("; ")}. Nothing is removed unless you say "remove the ${stale[0]!.tool.name} tool".`
      : "Every tool you added has been used.",
    shipped.length
      ? `${shipped.length} toolkit(s) that ship with FRIDAY have no recorded run: ${shipped
          .slice(0, 10)
          .map((t) => t.name)
          .join(", ")}${shipped.length > 10 ? ", …" : ""}. They cost nothing while unused.`
      : "",
  ];
  return result(true, lines.filter(Boolean).join("\n"));
}

/** "why is the clipboard tool off", "is the weather tool working", "check the ocr tool": read only. */
async function toolState(
  tool: ManagedTool,
  host: ToolManagerHost,
  full: boolean,
  result: Answer,
): Promise<ToolManagementResult> {
  const [condition, runs] = await Promise.all([
    readCondition(host, full),
    Promise.resolve(host.runs?.(tool.id, 10) ?? []).catch(() => null),
  ]);
  const chips: { label: string; prompt: string }[] = [];
  const on = tool.actions.filter((a) => a.enabled);
  const off = tool.actions.filter((a) => !a.enabled);
  const lines = [
    on.length === tool.actions.length
      ? `${tool.name} is on${on.some((a) => a.risk !== "safe") ? "; it asks before each write or exec action" : ""}.`
      : on.length
        ? `${tool.name} is partly on: ${on.length} of ${tool.actions.length} actions.`
        : `${tool.name} is off.`,
  ];
  const problems = toolProblems([tool], condition);
  const blocked = problems.some((p) => ["changed", "draft", "failed-check"].includes(p.kind));
  if (off.length && !blocked) {
    const sensitive = off.filter((a) => a.sensitive);
    // Workflows and modules ship switched off, each until the owner wants it.
    const waits = (a: ManagedAction) =>
      a.default === "off" ||
      (tool.shipped && (tool.tree === "workflows" || tool.tree === "modules"));
    const byDefault = off.filter((a) => !a.sensitive && waits(a));
    const switched = off.filter((a) => !a.sensitive && !waits(a));
    const named = (list: ManagedAction[]) =>
      `${list
        .slice(0, 6)
        .map((a) => (tool.tree ? "It" : spokenName(a.name)))
        .join(", ")}${list.length > 6 ? ` and ${list.length - 6} more` : ""}`;
    if (switched.length)
      lines.push(
        `${named(switched)} ${switched.length === 1 ? "is" : "are"} on or asking by default, so ${switched.length === 1 ? "it was" : "they were"} switched off on this PC or ${switched.length === 1 ? "waits" : "wait"} for your switch.`,
      );
    if (byDefault.length)
      lines.push(
        `${named(byDefault)} ${byDefault.length === 1 ? "stays" : "stay"} off by default until you switch ${byDefault.length === 1 ? "it" : "each one"} on.`,
      );
    if (sensitive.length)
      lines.push(
        `${named(sensitive)} ${sensitive.length === 1 ? "is" : "are"} sensitive: only you switch ${sensitive.length === 1 ? "it" : "them"} on, on the Tools page.`,
      );
    if (!on.length && (switched.length || (tool.tree && byDefault.length)))
      chips.push({ label: `Turn on ${tool.name}`, prompt: switchPrompt(tool.name) });
  }
  for (const problem of problems) {
    lines.push(`${problem.text}.`);
    for (const name of problem.programs ?? [])
      chips.push({ label: `Install ${name}`, prompt: `install ${name}` });
  }
  if (problems.some((p) => !needsPrograms(p) && p.kind !== "platform"))
    chips.unshift({ label: `Fix ${tool.name}`, prompt: `fix the ${tool.name} tool` });
  const last = runs?.[0];
  const actionOf = (name: string) => tool.actions.find((a) => a.name === name);
  if (last) {
    lines.push(
      last.ok
        ? `Its last run (${ranAt(last)}) worked.`
        : `Its last run (${ranAt(last)}) ${howItEnded(last)}: ${failureWords(actionOf(last.action), last.error).replace(/\.+$/, "")}.`,
    );
    const failed = last.ok ? runs?.find((run) => !run.ok) : undefined;
    if (failed)
      lines.push(
        `The last failure was ${ranAt(failed)}: ${failureWords(actionOf(failed.action), failed.error).replace(/\.+$/, "")}.`,
      );
  } else if (runs === null) lines.push("Its run history could not be read.");
  else if (full || tool.tree) lines.push("It has no recorded run yet.");
  if (full) {
    const check = condition.facts?.[tool.id]?.verification;
    if (check?.ok) lines.push(`It passed its sandbox test${check.at ? ` ${ago(check.at)}` : ""}.`);
    if (!condition.health) lines.push("Its programs could not be checked right now.");
    else if (!problems.some((p) => ["missing", "python", "platform"].includes(p.kind)))
      lines.push("Nothing it needs is missing.");
  }
  const seen = new Set<string>();
  const unique = chips
    .filter((chip) => !seen.has(chip.prompt) && seen.add(chip.prompt))
    .slice(0, 3);
  return result(true, lines.join("\n"), unique.length ? { chips: unique } : {});
}

/** A run that lacked something the owner had to say is no fault of the item. */
const howItEnded = (run: ToolRunRecord): string =>
  run.failure === "input" ? "needed more to go on" : "failed";

async function toolHistory(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  let runs: ToolRunRecord[];
  try {
    runs = (await host.runs?.(tool.id, 10)) ?? [];
  } catch (error) {
    return result(false, oneLine((error as Error)?.message) || NO_HISTORY);
  }
  if (!runs.length) return result(true, `${tool.name} has no recorded run yet.`);
  const lines = runs.map((run) => {
    const action = tool.actions.find((a) => a.name === run.action);
    return `${ranAt(run)}: ${run.ok ? "worked" : `${howItEnded(run)}, ${failureWords(action, run.error).replace(/\.+$/, "")}`}`;
  });
  const failed = runs.filter((run) => !run.ok && run.failure !== "input").length;
  return result(true, [`The last ${runs.length} run(s) of ${tool.name}:`, ...lines].join("\n"), {
    spoken: `${tool.name} ran ${runs.length === 10 ? "at least 10" : runs.length} time${runs.length === 1 ? "" : "s"}, ${failed ? `${failed} failed` : "all worked"}. The last was ${lines[0]}.`,
  });
}

async function testTool(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  if (!host.verify) return result(false, "Testing a tool needs the FRIDAY desktop app.");
  if (tool.shipped) {
    // The sandbox test is for tools that were added. One that ships is ready when what it needs is on this PC.
    const problem = toolProblems([tool], await readCondition(host, true))[0];
    return problem
      ? result(false, `It is part of FRIDAY and not ready yet: ${problem.text}.`, {
          chips: (problem.programs ?? [])
            .slice(0, 3)
            .map((name) => ({ label: `Install ${name}`, prompt: `install ${name}` })),
          ...linkTo(tool),
        })
      : result(
          true,
          `${tool.name} is part of FRIDAY and ready on this PC. Its Test box on the Tools page runs one action with your own values.`,
          linkTo(tool),
        );
  }
  const out = await host.verify(tool).catch((error: unknown) => ({
    ok: false,
    error: String((error as Error)?.message ?? error),
  }));
  if (out.ok) return result(true, `${tool.name} passed its sandbox test.`);
  return result(
    false,
    `${tool.name} did not pass its sandbox test: ${oneLine(out.error, 240).replace(/\.+$/, "") || "no reason given"}.`,
    { chips: [{ label: `Fix ${tool.name}`, prompt: `fix the ${tool.name} tool` }] },
  );
}

/** Queues what a toolkit (or every toolkit) is missing through the Install Manager's own consent path. */
async function installMissing(
  tools: ManagedTool[],
  only: ManagedTool | null,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const health = await readHealth(host, true);
  if (!health) return result(false, "I could not read what the tools need right now.");
  const problems = toolProblems(only ? [only] : tools, { health, usage: null, facts: null });
  const programs = [...new Set(problems.flatMap((p) => p.programs ?? []))];
  const python = problems.filter((p) => p.kind === "python");
  const wrongPc = problems.filter((p) => p.kind === "platform");
  const what = only ? only.name : "Your tools";
  const lines: string[] = [];
  let ok = true;
  for (const name of programs.slice(0, 12)) {
    const said = host.install ? await host.install(name).catch(() => null) : null;
    if (!said) ok = false;
    lines.push(said ?? `${name}: the Install Manager has no such package, so install it by hand.`);
  }
  if (programs.length > 12)
    lines.push(`${programs.length - 12} more: ask again when these are done.`);
  if (python.length)
    lines.push(
      `${python.map((p) => p.text).join("; ")}. Setup & Doctor repairs Python packages: press Repair there.`,
    );
  if (wrongPc.length && only)
    lines.push(`${wrongPc[0]!.text}, so nothing can be installed for it.`);
  if (!lines.length)
    return result(
      true,
      `${what} ${only ? "is" : "are"} not missing anything. Nothing was installed.`,
    );
  return result(ok, lines.join("\n"));
}

/** One step that settles what is wrong with a tool: install, re-test, put the built-in back, or rewrite it. */
async function repairTool(
  tool: ManagedTool,
  host: ToolManagerHost,
  turn: ToolTurn,
  result: Answer,
): Promise<ToolManagementResult> {
  const condition = await readCondition(host, true);
  const problems = toolProblems([tool], condition);
  const has = (kind: ToolProblem["kind"]) => problems.some((p) => p.kind === kind);
  if (has("platform"))
    return result(false, `${tool.name} does not run on this PC, so there is nothing to fix here.`);
  if (has("missing") || has("python")) return installMissing([tool], tool, host, result);
  if (has("draft"))
    return result(
      false,
      `${tool.name} has no code yet. Say what it should do: "change my ${tool.name} tool to ...".`,
    );
  if (!host.verify) return result(false, "Fixing a tool needs the FRIDAY desktop app.");
  const check = await host.verify(tool).catch((error: unknown) => ({
    ok: false,
    error: String((error as Error)?.message ?? error),
  }));
  const failing = has("failing");
  const runs = await Promise.resolve(host.runs?.(tool.id, 3) ?? []).catch(
    () => [] as ToolRunRecord[],
  );
  const lastFailed = runs.length > 0 && !runs[0]!.ok;
  if (check.ok && !failing && !lastFailed)
    return result(
      true,
      `${tool.name} passed its sandbox test and its last run worked. Nothing to fix.`,
    );
  if (tool.shipped) {
    const status = condition.facts?.[tool.id]?.status;
    if (!check.ok && (status === "overridden" || status === "forked-stale") && host.resetBuiltin) {
      const out = await host.gate(
        `Reset tool - ${tool.name}`,
        "Your copy of this built-in tool fails its sandbox test. A backup of it is saved, then the version that ships with FRIDAY is used again.",
        "risky",
        [`capability:${tool.id}`],
        async () => {
          const reset = await host.resetBuiltin!(tool);
          return {
            ok: reset.ok,
            detail: reset.ok ? "the built-in version is back" : (reset.error ?? "reset failed"),
          };
        },
      );
      return result(
        out.state === "done" || out.state === "waiting",
        gateLine(`Putting back the built-in ${tool.name}`, out),
      );
    }
    if (!check.ok)
      return result(
        false,
        `${tool.name} ships with FRIDAY and did not pass its sandbox test: ${oneLine(check.error, 200).replace(/\.+$/, "") || "no reason given"}. I cannot rewrite a built-in tool; a FRIDAY update brings the fix.`,
      );
    const cleared = failing ? ((await host.resetReliability?.(tool))?.ok ?? false) : false;
    return result(
      true,
      `${tool.name} passed its sandbox test.${cleared ? " I cleared its pause, so it can be used again." : ""}${
        lastFailed
          ? ` Its last run failed with: ${failureWords(
              tool.actions.find((a) => a.name === runs[0]!.action),
              runs[0]!.error,
            ).replace(/\.+$/, "")}. That came from the request or from outside the tool.`
          : ""
      }`,
    );
  }
  if (check.ok && has("changed"))
    return result(true, `${tool.name} passed the sandbox test with its changed files.`);
  if (!host.edit) return result(false, "Fixing a tool needs the FRIDAY desktop app.");
  const out = await host.edit(tool, "", turn);
  return result(
    out.ok,
    out.ok
      ? `Writing a fixed version of ${tool.name}. It is tested in the sandbox and replaces the current one only after you approve it in Self-management. Nothing has changed yet; I will tell you here when it is done.`
      : `Could not start fixing ${tool.name}: ${out.detail}.`,
  );
}

/** "fix my tools": installs what is missing and tests again what failed; a rewrite is offered, never started in bulk. */
async function repairAll(
  tools: ManagedTool[],
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const condition = await readCondition(host, true);
  const problems = toolProblems(tools, condition).filter(isBroken);
  if (!condition.health && !condition.usage && !condition.facts)
    return result(false, "I could not read the tools' condition right now.");
  if (!problems.length) return result(true, "No tool needs fixing.");
  const lines: string[] = [];
  const chips: { label: string; prompt: string }[] = [];
  if (problems.some((p) => p.kind === "missing" || p.kind === "python"))
    lines.push((await installMissing(tools, null, host, result)).text);
  const again = [
    ...new Map(
      problems
        .filter((p) => ["changed", "failed-check", "failing"].includes(p.kind))
        .map((p) => [p.tool.id, p.tool] as const),
    ).values(),
  ];
  for (const tool of again.slice(0, 5)) {
    const check = (await host.verify?.(tool).catch(() => null)) ?? null;
    if (check?.ok) {
      const paused = problems.some((p) => p.tool.id === tool.id && p.kind === "failing");
      if (paused) await host.resetReliability?.(tool);
      lines.push(
        `${tool.name} passed its sandbox test${paused ? " and its pause is cleared" : ""}.`,
      );
    } else {
      lines.push(
        `${tool.name} still fails: ${oneLine(check?.error, 160).replace(/\.+$/, "") || "it could not be tested"}.`,
      );
      chips.push({ label: `Fix ${tool.name}`, prompt: `fix the ${tool.name} tool` });
    }
  }
  if (again.length > 5) lines.push(`${again.length - 5} more to test: say "fix my tools" again.`);
  for (const p of problems.filter((row) => row.kind === "draft")) lines.push(`${p.text}.`);
  return result(
    chips.length === 0,
    lines.join("\n"),
    chips.length ? { chips: chips.slice(0, 3) } : {},
  );
}

/** "stop the video tool": ends its jobs. Always allowed. */
async function stopWork(
  tool: ManagedTool | null,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const what = tool ? tool.name : "Every running tool";
  if (!host.stop) return result(false, "Stopping one needs the FRIDAY desktop app.");
  const count = await host.stop(tool).catch(() => -1);
  if (count < 0) return result(false, `I could not stop ${tool ? tool.name : "them"}.`);
  return result(
    true,
    count
      ? `${what} is stopped (${count} run${count === 1 ? "" : "s"}).`
      : tool
        ? `${tool.name} is not running, so there was nothing to stop.`
        : "No tool is running, so there was nothing to stop.",
  );
}

/** Forgets its failures; over a changed copy of a built-in the shipped version comes back, after a yes. */
async function resetTool(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
  done: DoneFn,
): Promise<ToolManagementResult> {
  const status = (await readCondition(host)).facts?.[tool.id]?.status;
  if ((status === "overridden" || status === "forked-stale") && host.resetBuiltin) {
    const out = await host.gate(
      `Reset tool - ${tool.name}`,
      "A backup of your own copy is saved, then the version that ships with FRIDAY is used again.",
      "risky",
      [`capability:${tool.id}`],
      async () => {
        const reset = await host.resetBuiltin!(tool);
        return {
          ok: reset.ok,
          detail: reset.ok ? "the built-in version is back" : (reset.error ?? "reset failed"),
        };
      },
    );
    return done(`Resetting ${tool.name}`, out);
  }
  const cleared = await host.resetReliability?.(tool);
  return result(
    Boolean(cleared?.ok),
    cleared?.ok
      ? `The failures of ${tool.name} are forgotten, so it can be picked again.${tool.shipped ? "" : ` To go back to an earlier version, say "roll back the ${tool.name} tool".`}`
      : `I could not reset ${tool.name}: ${oneLine(cleared?.error) || "this needs the FRIDAY desktop app"}.`,
  );
}

/** "update my tools": looks for something newer for every added one; each update stays its own yes. */
async function updateAll(
  tools: ManagedTool[],
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const from = tools.filter((t) => !t.shipped && t.source?.source?.url);
  if (!from.length)
    return result(
      true,
      "None of your added tools has a place it can be updated from. The ones that ship with FRIDAY are updated with the app itself.",
    );
  const newer: string[] = [];
  const failed: string[] = [];
  const names: string[] = [];
  for (const tool of from.slice(0, 12)) {
    const check = await host.checkUpdate?.(tool);
    if (!check?.ok) failed.push(tool.name);
    else if (check.available) {
      names.push(tool.name);
      newer.push(`${tool.name}: ${check.current || "?"} → ${check.latest || "newer"}`);
    }
  }
  const lines = [
    newer.length
      ? `${newer.length} can be updated: ${newer.join("; ")}.`
      : "Nothing newer was found.",
    failed.length ? `I could not check ${failed.join(", ")}.` : "",
    from.length > 12 ? `${from.length - 12} more were not checked: ask for one by its name.` : "",
  ].filter(Boolean);
  return result(true, lines.join("\n"), {
    ...(names.length
      ? {
          chips: names
            .slice(0, 3)
            .map((name) => ({ label: `Update ${name}`, prompt: `update the ${name} tool` })),
        }
      : {}),
  });
}

const notEditable = (tool: ManagedTool) =>
  `${tool.name} ships with FRIDAY, so it cannot be edited. I can write you a new one: say "create a tool that ...".`;

async function editTool(
  tool: ManagedTool,
  change: string,
  host: ToolManagerHost,
  turn: ToolTurn,
  result: Answer,
): Promise<ToolManagementResult> {
  if (tool.shipped) return result(false, notEditable(tool));
  if (change.trim().length < 3)
    return result(
      true,
      `What should change in ${tool.name}? For example "change my ${tool.name} tool to keep the first line".`,
    );
  if (!host.edit) return result(false, "Changing a tool needs the FRIDAY desktop app.");
  const out = await host.edit(tool, change, turn);
  return result(
    out.ok,
    out.ok
      ? `Writing a new version of ${tool.name}: ${change}. It is tested in the sandbox and replaces the current one only after you approve it in Self-management; the old version is kept. Nothing has changed yet; I will tell you here when it is done.`
      : `Could not start changing ${tool.name}: ${out.detail}.`,
  );
}

async function showCode(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const read = (await host.code?.(tool)) ?? {
    ok: false,
    error: "Reading a tool's code needs the FRIDAY desktop app.",
  };
  if (!read.ok)
    return result(false, `I could not read the code of ${tool.name}: ${oneLine(read.error)}`);
  const code = read.code ?? "";
  if (!code.trim()) return result(true, `${tool.name} has no code yet.`);
  const lines = code.split(/\r?\n/).length;
  return result(
    true,
    `The code of ${tool.name}${read.version ? ` (version ${read.version})` : ""} is ${lines} line${lines === 1 ? "" : "s"}${code.length > 4000 ? "; its first part is below, and all of it is on the Tools page" : ""}.`,
    {
      privateOutput: code.slice(0, 4000),
      privateLabel: `${tool.name} code`,
      chips: [{ label: "Open on the Tools page", prompt: `open the ${tool.name} tool` }],
    },
  );
}

const versionLine = (row: ToolPackVersion) =>
  `version ${row.version || "?"}, saved ${ago(row.at)}${row.reason ? ` (${oneLine(row.reason, 60)})` : ""}`;

async function readVersions(tool: ManagedTool, host: ToolManagerHost) {
  return (
    (await host.versions?.(tool)) ?? {
      ok: false,
      versions: [],
      error: "Tool versions need the FRIDAY desktop app.",
    }
  );
}

async function listVersions(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  if (tool.shipped)
    return result(true, `${tool.name} ships with FRIDAY and follows the app's own version.`);
  const read = await readVersions(tool, host);
  if (!read.ok)
    return result(false, `I could not read the versions of ${tool.name}: ${oneLine(read.error)}`);
  const versions = read.versions ?? [];
  if (!versions.length) return result(true, `No earlier version of ${tool.name} is kept.`);
  return result(
    true,
    [`Kept versions of ${tool.name}:`, ...versions.map((row) => `${versionLine(row)}`)].join("\n"),
    { chips: [{ label: "Roll back", prompt: `roll back the ${tool.name} tool` }] },
  );
}

async function rollBack(
  tool: ManagedTool,
  version: string | undefined,
  host: ToolManagerHost,
  result: Answer,
  done: DoneFn,
): Promise<ToolManagementResult> {
  if (tool.shipped)
    return result(false, `${tool.name} ships with FRIDAY and has no versions of its own.`);
  const read = await readVersions(tool, host);
  if (!read.ok)
    return result(false, `I could not read the versions of ${tool.name}: ${oneLine(read.error)}`);
  const versions = read.versions ?? [];
  const pick = version ? versions.find((row) => row.version === version) : versions[0];
  if (!pick)
    return result(
      false,
      version && versions.length
        ? `${tool.name} has no kept version ${version}. Kept: ${versions.map((row) => row.version).join(", ")}.`
        : `No earlier version of ${tool.name} is kept, so there is nothing to go back to.`,
    );
  const out = await host.gate(
    `Roll back tool - ${tool.name}`,
    `Puts back ${versionLine(pick)}. It is tested in the sandbox, and the current version is kept so this can be undone.`,
    "risky",
    [`capability:${tool.id}`, `version:${pick.stamp}`],
    async () => {
      const back = await host.restore!(tool, pick.stamp);
      if (back.ok)
        noteChange(async () => {
          // The version this one replaced is now the newest that is kept.
          const newest = (await readVersions(tool, host)).versions?.[0];
          const again = newest ? await host.restore!(tool, newest.stamp) : null;
          return again?.ok
            ? {
                ok: true,
                text: `${tool.name} is at version ${again.version || newest!.version} again.`,
              }
            : {
                ok: false,
                text: `${tool.name} stays as it is: ${oneLine(again?.error || "the other version is gone", 200).replace(/\.+$/, "")}.`,
              };
        });
      return {
        ok: back.ok,
        detail: back.ok
          ? `version ${back.version || pick.version} is back${back.verification && back.verification.ok === false ? ", but it failed its sandbox test, so it stays off" : ""}`
          : (back.error ?? "restore failed"),
      };
    },
  );
  return done(`Rolling back ${tool.name}`, out);
}

async function exportTool(
  tool: ManagedTool,
  host: ToolManagerHost,
  result: Answer,
): Promise<ToolManagementResult> {
  const out = (await host.exportPack?.(tool)) ?? {
    ok: false,
    error: "Exporting a tool needs the FRIDAY desktop app.",
  };
  if (out.cancelled)
    return result(true, `${tool.name} was not exported: the save window was closed.`);
  // Only the file's name: the folder can hold the account's name, and the chat goes to a model later.
  const file = out.path?.split(/[\\/]/).pop();
  return result(
    out.ok,
    out.ok
      ? `${tool.name} is exported${file ? ` as ${file}` : ""}.`
      : `I could not export ${tool.name}: ${oneLine(out.error) || "no reason given"}`,
  );
}

async function duplicateTool(
  tool: ManagedTool,
  name: string | undefined,
  host: ToolManagerHost,
  result: Answer,
  done: DoneFn,
): Promise<ToolManagementResult> {
  if (!host.duplicate) return result(false, "Copying a tool needs the FRIDAY desktop app.");
  const out = await host.gate(
    `Copy tool - ${tool.name}`,
    `Makes a copy${name ? ` called ${name}` : ""} of ${tool.id} that you can edit. Every switch of the copy starts off, and it is tested in the sandbox.`,
    "review",
    [`capability:${tool.id}`],
    async () => {
      const made = await host.duplicate!(tool, name);
      return {
        ok: made.ok,
        detail: made.ok
          ? `the copy is ${made.id ?? "in your tools"}`
          : (made.error ?? "copy failed"),
      };
    },
  );
  return done(`Copying ${tool.name}`, out);
}

async function updateTool(
  tool: ManagedTool,
  checkOnly: boolean,
  host: ToolManagerHost,
  result: Answer,
  done: DoneFn,
): Promise<ToolManagementResult> {
  if (tool.shipped)
    return result(true, `${tool.name} ships with FRIDAY and is updated with the app itself.`);
  const check = (await host.checkUpdate?.(tool)) ?? {
    ok: false,
    error: "Updating a tool needs the FRIDAY desktop app.",
  };
  if (!check.ok)
    return result(
      false,
      `I could not check ${tool.name} for an update: ${oneLine(check.error) || "no reason given"}`,
    );
  if (!check.available)
    return result(
      true,
      `${tool.name} is up to date${check.current ? ` (version ${check.current})` : ""}.`,
    );
  const diff = check.diff;
  const changes = [
    diff?.addedActions?.length ? `adds ${diff.addedActions.join(", ")}` : "",
    diff?.removedActions?.length ? `removes ${diff.removedActions.join(", ")}` : "",
    diff?.raisedTiers?.length ? `raises the tier of ${diff.raisedTiers.length} action(s)` : "",
    diff?.newPermissions?.length ? `asks for ${diff.newPermissions.join(", ")}` : "",
  ].filter(Boolean);
  const what = `${check.current || "the current version"} → ${check.latest || "a newer version"}${changes.length ? `; it ${changes.join(", ")}` : ""}`;
  if (checkOnly || !host.applyUpdate)
    return result(true, `An update of ${tool.name} is available: ${what}.`, {
      chips: [{ label: `Update ${tool.name}`, prompt: `update the ${tool.name} tool` }],
    });
  const out = await host.gate(
    `Update tool - ${tool.name}`,
    `${what}. Every switch is written off, it is tested in the sandbox, and the previous version comes back if the test fails.`,
    diff?.raisedTiers?.length || diff?.newPermissions?.length ? "risky" : "review",
    [`capability:${tool.id}`],
    async () => {
      const updated = await host.applyUpdate!(tool);
      return {
        ok: updated.ok,
        detail: updated.ok
          ? `now version ${updated.version ?? check.latest ?? "new"}`
          : `${updated.error ?? "the update failed"}${updated.restored ? "; the previous version is back" : ""}`,
      };
    },
  );
  return done(`Updating ${tool.name}`, out);
}

/**
 * What to offer when a request matched nothing that could run: switch on an action that does it, install the program
 * it waits for, or write a tool for it. An offer only, one at most: nothing is switched, installed or written here.
 */
export async function toolOffer(
  prompt: string,
  tools: ManagedTool[],
  /** Read only when an action matches: most requests match none. */
  health: () => Promise<Record<string, ToolkitHealth> | null>,
): Promise<{ note: string; chip: { label: string; prompt: string } } | null> {
  if (!tools.length) return null;
  const sources = tools.map((t) => t.source).filter((t): t is ToolPackManifest => Boolean(t));
  const byId = new Map(tools.map((t) => [t.id, t] as const));
  const best = candidateTools(prompt, sources)
    .flatMap((source) => {
      const tool = byId.get(source.id)!;
      return entriesOf(tool).map((entry) => {
        const action = tool.actions.find((a) => a.name === entry.action!.name)!;
        return {
          tool,
          action,
          score: scoreEntry(prompt, entry) + knowsSubject(prompt, tool, action),
        };
      });
    })
    .filter((hit) => hit.score >= OFFER_SCORE)
    .sort((a, b) => b.score - a.score)[0];
  if (best) {
    const { tool, action } = best;
    const label = `${tool.name} › ${spokenName(action.name)}`;
    // Only a safe, non-sensitive action is offered; the rest is the owner's own choice on the Tools page.
    if (action.sensitive || action.risk !== "safe" || tool.source?.runnable === false) return null;
    const needs = actionNeeds(tool, action, await health().catch(() => null));
    if (!needs.platformOk) return null;
    if (needs.missing.length) {
      const name = needs.missing[0]!.name || needs.missing[0]!.catalogId || needs.missing[0]!.bin;
      return {
        note: `the "${label}" tool could do this but needs ${name}, which is not installed — say so in one short line; only the owner installs it`,
        chip: { label: `Install ${name}`, prompt: `install ${name}` },
      };
    }
    if (!action.enabled)
      return {
        note: `the "${label}" tool is installed but switched off and could do this — offer it in one short line and do not turn it on yourself; only the owner enables it`,
        chip: {
          label: `Turn on ${label}`,
          prompt: switchPrompt(tool.name, action.name),
        },
      };
    return null;
  }
  const goal = repeatableJob(prompt);
  if (!goal) return null;
  return {
    note: "no tool does this yet — say so, and that a new tool can be written for it if the owner wants one; do not claim one was made",
    chip: { label: "Create this tool", prompt: `create a tool to ${goal}` },
  };
}

/** A match this sure is worth an offer; a single everyday word is not. */
const OFFER_SCORE = 0.8;
const JOB_VERB =
  /^(?:convert|rename|merge|extract|parse|clean(?:\s+up)?|sort|split|combine|resize|compress|format|validate|decode|encode|deduplicate|dedupe|compare|transform|reformat|normali[sz]e|batch|number)\b/i;
const JOB_THING =
  /\b(?:files?|folders?|csv|tsv|json|xml|yaml|html|pdfs?|images?|photos?|pictures?|videos?|audio|logs?|spreadsheets?|sheets?|tables?|rows?|columns?|names?|dates?|lists?|subtitles?|invoices?)\b/i;

/** "convert these xml files to csv" → the job itself, when it is a repeatable operation on data; else "". */
function repeatableJob(prompt: string): string {
  const goal = prompt
    .trim()
    .replace(/^(?:please|friday)[\s,]+/i, "")
    .replace(/^(?:can|could|will)\s+you\s+(?:please\s+)?/i, "")
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ");
  const count = goal.split(" ").length;
  return count >= 3 &&
    count <= 24 &&
    goal.length <= 160 &&
    JOB_VERB.test(goal) &&
    JOB_THING.test(goal)
    ? goal
    : "";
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
        `${action ? `${tools[0]!.name} · ${action.name}` : label} ${tools.length > 1 && !bulk ? "are" : "is"} already off. Nothing changed.`,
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
    if (out.ok)
      noteSwitchedOff(
        host,
        off,
        changes.filter((c) => !off.some((a) => a.key === c.id)),
        label,
      );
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
        `${tool.name} · ${action.name} is sensitive, so only you switch it on, on the Tools page. Its output never goes to a model.`,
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
    if (out.state === "done") noteSwitchedOn(host, [action], [], `${tool.name} · ${action.name}`);
    return done(`Turning on ${tool.name} · ${action.name}`, out);
  }

  // A whole toolkit (or category): every action that defaults on or ask; those that default off stay off. A tool the
  // owner added is written with every action off and its safe ones on after the test: named by itself, those come back.
  const comesOn = (t: ManagedTool, a: ManagedAction) =>
    // An item of another kind has one switch: named by itself, that is the one that is meant.
    !a.sensitive &&
    (a.default !== "off" || (!bulk && (Boolean(t.tree) || (!t.shipped && a.risk === "safe"))));
  const wanted = tools.flatMap((t) => t.actions.filter((a) => !a.enabled && comesOn(t, a)));
  const stayOff = tools.flatMap((t) => t.actions.filter((a) => !a.enabled && !comesOn(t, a)));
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
    return result(
      true,
      stayOff.length
        ? `${label} has nothing more to switch on in one go.${note}`
        : `${label} ${tools.length > 1 && !bulk ? "are" : "is"} already on. Nothing changed.`,
    );
  const out = await enableActions(
    host,
    `Turn on ${bulk ? "tools" : "tool"} - ${label}`,
    wanted,
    toolkitOn,
    { bulk },
  );
  if (out.state === "done") noteSwitchedOn(host, wanted, toolkitOn, label);
  const reply = done(`Turning on ${label}`, out);
  return { ...reply, text: `${reply.text}${note}` };
}

/** After a switch-off: "undo" turns exactly those on again; what can change something asks as ever. */
function noteSwitchedOff(
  host: ToolManagerHost,
  actions: ManagedAction[],
  toolkits: CapabilityEnableChange[],
  label: string,
): void {
  noteChange(async () => {
    const back = await enableActions(
      host,
      `Turn on again - ${label}`,
      actions,
      toolkits.map((c) => ({ ...c, enabled: true })),
    );
    return {
      ok: back.state === "done" || back.state === "waiting",
      text: gateLine(`Turning on ${label} again`, back),
    };
  });
}

/** After a switch-on: "undo" turns exactly those off again. */
function noteSwitchedOn(
  host: ToolManagerHost,
  actions: ManagedAction[],
  extra: CapabilityEnableChange[],
  label: string,
): void {
  noteChange(async () => {
    const out = await applyChanges(host, [
      ...extra.map(({ id }) => ({ id, enabled: false })),
      ...actions.map((a) => ({ id: a.key, enabled: false })),
    ]);
    return {
      ok: out.ok,
      text: `Turning off ${label} again: ${out.ok ? "done" : "failed"} (${out.detail}).`,
    };
  });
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

/**
 * The listed catalogue with the condition of each toolkit, as the capability registry keeps it: what it waits for, why
 * it is held back and when it changed. Null when there is no catalogue to read. `items` is the capability index.
 */
export async function readToolConditions(
  items: readonly CapabilityItem[],
): Promise<{ tools: ToolPackManifest[]; condition: Record<string, ToolkitCondition> } | null> {
  const [tools, health] = await Promise.all([listToolPacks(), readToolHealth()]);
  if (!tools.length) return null;
  const byId = new Map(items.map((item) => [item.id, item] as const));
  const facts = Object.fromEntries(
    items.map((item) => [item.id, { verification: item.verification ?? null }]),
  );
  const condition: Record<string, ToolkitCondition> = {};
  for (const problem of toolProblems(tools.map(managedFrom), { health, usage: null, facts })) {
    const row = (condition[problem.tool.id] ??= {});
    if (problem.kind === "missing") row.needs = [...(row.needs ?? []), ...(problem.programs ?? [])];
    else if (problem.kind === "python") row.needs = [...(row.needs ?? []), "Python packages"];
    else
      row.blocked = {
        changed: "its files changed since the sandbox test",
        draft: "it has no code yet",
        "failed-check": "it failed its sandbox test",
        platform: "it does not run on this PC",
        failing: "it keeps failing",
      }[problem.kind];
  }
  for (const tool of tools) {
    const at = tool.origin === "workspace" ? byId.get(tool.id)?.updatedAt : 0;
    if (at) condition[tool.id] = { ...condition[tool.id], updatedAt: at };
  }
  return { tools, condition };
}

/** Counted failures of one action before it is worth a proposal. */
const TOOL_FAILURES = 3;
const DAY_MS = 86_400_000;

export type ToolFailureFinding = { key: string; title: string; detail: string; evidence: string };

/**
 * The actions that keep failing (three or more counted failures, paused or on trial, the last one within a day), each
 * with the step that fits: install the program it waits for, rewrite a tool the owner added, or test a built-in again.
 * The words of the error are left out for a private or sensitive action. Pure.
 */
export function repeatedToolFailures(
  tools: ToolPackManifest[],
  reliability: Record<string, ToolReliabilityStat> | null,
  health: Record<string, ToolkitHealth> | null,
  now: number,
): ToolFailureFinding[] {
  const out: ToolFailureFinding[] = [];
  for (const tool of tools) {
    for (const action of tool.actions ?? []) {
      const key = `${tool.id}#${action.name}`;
      const row = reliability?.[key];
      if (!row || (row.state !== "cooling" && row.state !== "trial")) continue;
      if (row.failures < TOOL_FAILURES || !row.lastFailAt || now - row.lastFailAt > DAY_MS)
        continue;
      const own = health?.[tool.id];
      const missing = (own?.actions?.[action.name]?.missing ?? own?.missing ?? [])[0];
      const label = `${tool.name} › ${spokenName(action.name)}`;
      const step = missing
        ? `It needs ${missing.name || missing.bin}: say "install ${missing.name || missing.bin}".`
        : tool.origin === "workspace"
          ? `Say "fix the ${tool.name} tool" and FRIDAY writes a corrected version for your approval.`
          : `Say "fix the ${tool.name} tool": it is tested again, and your own copy of it can be put back to the built-in one.`;
      const error =
        action.private || action.sensitive
          ? "the reason is on the Tools page, because its output is private"
          : scrubSecrets(String(row.lastError ?? ""))
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 200) || "no reason was recorded";
      out.push({
        key,
        title: `${label} keeps failing`,
        detail: `It failed ${row.failures} times lately. ${step} Nothing is changed until you say so.`,
        evidence: error,
      });
    }
  }
  return out;
}

/** A run was started and has not shown up in the forge store yet: a second one in that moment is refused too. */
let starting = false;

/**
 * Starts the forge and answers at once; it takes minutes and then waits for the owner's approval. When the run ends,
 * its summary or its plain error is said once, in the chat the request came from.
 */
function startForge(
  spec: ToolForgeSpec,
  what: string,
  turn: ToolTurn,
): { ok: boolean; detail: string } {
  if (starting || toolForgeStore.running())
    return {
      ok: false,
      detail: `another ${CAPABILITY_WORDS[toolForgeStore.get()?.tree ?? "tools"].one} is still being written; ask "is my new ${CAPABILITY_WORDS[toolForgeStore.get()?.tree ?? "tools"].one} ready" to see how far it is`,
    };
  starting = true;
  const page = CAPABILITY_WORDS[spec.tree ?? "tools"].route;
  const off = toolForgeStore.subscribe(() => {
    starting = false;
  });
  void forgeTool({ ...spec, origin: turn.runId ? `chat:${turn.runId}` : "chat" })
    .then(
      (run) =>
        run.stage === "done"
          ? {
              ok: true,
              text: run.summary || `${what} is installed.`,
              route: run.toolId ? pageOf(run.toolId) : page,
            }
          : {
              ok: false,
              text: `${what} was not installed: ${oneLine(run.error, 240)}`,
              // Its log and its last draft are there.
              route: run.repairOf ? pageOf(run.repairOf.id) : `${page}?section=create`,
            },
      (error: unknown) => ({
        ok: false,
        route: `${page}?section=create`,
        text: `${what} was not installed: ${oneLine((error as Error)?.message ?? error, 240)}`,
      }),
    )
    .finally(() => {
      starting = false;
      off();
    })
    .then(async (out) => {
      // Loaded on use: brain-engine loads the chat brain, which loads this file.
      const { brain } = await import("../brain-engine");
      brain.followUp(out.text, {
        label: what,
        ok: out.ok,
        route: out.route,
        ...(turn.runId ? { runId: turn.runId } : {}),
      });
    })
    .catch(() => undefined);
  return { ok: true, detail: "started" };
}

/** The real host: the same catalogue, batch switch, gate, forge and uninstall the Tools page uses. */
/** The pinned items of one kind, in the preferences field its page reads. */
const pinsOf = (tree: CapabilityKindTree) => {
  const field = `${tree}Pinned`;
  const pinned = () => pinnedOf(preferences.getSnapshot().fields[field], tree);
  return {
    pinned,
    setPinned(id: string, on: boolean) {
      // An older pin may stand under the other id of a shipped item that moved; off takes both away.
      const other = shippedIdOf(id) || formerIdOf(id);
      for (const one of on ? [id] : [id, other])
        if (one && pinned().includes(one) !== on)
          preferences.setField(
            field,
            togglePinned(preferences.getSnapshot().fields[field], tree, one),
          );
      return pinned().includes(id) === on;
    },
  };
};

export const defaultHost: ToolManagerHost = {
  async list() {
    const tools = await listToolPacks();
    return tools.map(managedFrom).sort((a, b) => a.name.localeCompare(b.name));
  },
  async setEnabled(changes) {
    return setCapabilitiesEnabled(changes);
  },
  async run(id, input) {
    const out = await invokeToolPack(id, input);
    return out ?? { ok: false, error: "no answer" };
  },
  async create(spec, turn = {}) {
    return startForge(
      {
        tree: "tools",
        goal: spec.goal,
        ...(spec.category ? { category: spec.category } : {}),
        ...(spec.risk ? { risk: spec.risk } : {}),
      },
      `The new tool for "${oneLine(spec.goal, 80)}"`,
      turn,
    );
  },
  async remove(tool) {
    const r = await uninstallPack(tool.id);
    return r?.ok
      ? { ok: true, ...(r.undo ? { undo: r.undo } : {}) }
      : { ok: false, error: (r as { error?: string })?.error || "Uninstall failed." };
  },
  async bringBack(undo) {
    const back = await undoUninstall(undo);
    return { ok: Boolean(back.ok), ...(back.error ? { error: back.error } : {}) };
  },
  gate: submitForApproval,
  async stop(tool) {
    const jobs = (await listToolkitJobs()).filter((job) => !tool || job.toolkitId === tool.id);
    let count = 0;
    for (const job of jobs) if (await stopToolkitJob(job.id)) count += 1;
    return count;
  },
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
  usage: () => readToolUsage(),
  runs: (id, limit) => toolRuns(id, limit),
  async facts() {
    const index = await listCapabilities();
    if (!index) throw new Error("the capability list could not be read");
    return Object.fromEntries(
      index.items
        .filter((item) => item.tree === "tools")
        .map((item) => [
          item.id,
          { verification: item.verification ?? null, status: item.status ?? null },
        ]),
    );
  },
  async verify(tool) {
    const out = await verifyCapability(tool.id);
    return { ok: Boolean(out.ok), ...(out.error ? { error: String(out.error) } : {}) };
  },
  resetReliability: (tool) => resetToolReliability(tool.id),
  resetBuiltin: (tool) => resetBuiltin(tool.id),
  ...pinsOf("tools"),
  forgeRuns: () => toolForgeStore.list(),
  async edit(tool, change, turn = {}) {
    return startForge(
      {
        tree: treeOf(tool.id),
        goal: change || `Fix ${tool.name}`,
        repairOf: { id: tool.id },
        ...(change ? { change } : {}),
      },
      `The new version of ${tool.name}`,
      turn,
    );
  },
  async code(tool) {
    const read = await readToolPack(tool.id);
    return read.ok
      ? { ok: true, code: read.code, version: read.version }
      : { ok: false, error: read.error };
  },
  versions: (tool) => toolPackVersions(tool.id),
  restore: (tool, stamp) => restoreToolPack(tool.id, stamp),
  exportPack: (tool) => exportToolPack(tool.id),
  duplicate: (tool, name) => duplicateToolPack(tool.id, name),
  checkUpdate: (tool) => checkToolUpdate(tool.id),
  applyUpdate: (tool) => updateToolPackFromSource(tool.id),
  async open(route) {
    if (typeof window === "undefined") return false;
    // The desktop shell navigates through an in-memory history, not the address bar.
    const { router } = await import("../../../renderer/App");
    await router.navigate(routeTarget(route) as never);
    return true;
  },
  halted: () => autonomy.getSnapshot().halted,
  async installerNote(about) {
    const { handleInstallerCommand } = await import("../installer-engine");
    return handleInstallerCommand(`which packages are ${about}`) ?? "";
  },
};

/* ------------------------------------------------------------- the other kinds */

type OtherKind = Exclude<CapabilityKindTree, "tools">;

/** The host of one kind: the shared calls, and what that kind does by its own. */
export async function capabilityHost(tree: CapabilityKindTree): Promise<ToolManagerHost> {
  if (tree === "tools") return defaultHost;
  const { otherHost } = await import("./capability-hosts");
  return {
    ...defaultHost,
    ...pinsOf(tree),
    async create(spec, turn = {}) {
      return startForge(
        { tree, goal: spec.goal, ...(spec.category ? { category: spec.category } : {}) },
        `The new ${CAPABILITY_WORDS[tree].one} for "${oneLine(spec.goal, 80)}"`,
        turn,
      );
    },
    ...otherHost(tree),
  };
}

/** The list of one kind: how many, how many are on, and the names by category. */
export function describeItems(
  tree: OtherKind,
  all: ManagedTool[],
  filter: ToolListFilter,
): string | null {
  // One that only works for other items (the Checker) is no entry of a list; by its own name it still answers.
  const items = all.filter((t) => !t.item?.hidden);
  const { one, many } = CAPABILITY_WORDS[tree];
  const on = items.filter((t) => t.actions[0]!.enabled);
  const asks = on.filter((t) => t.actions[0]!.risk !== "safe");
  const lines = [
    `${items.length} ${items.length === 1 ? one : many}: ${on.length} on${asks.length ? ` (${asks.length} ask before they change something)` : ""}, ${items.length - on.length} off. ${items.filter(cameWithHer).length} ship with FRIDAY, ${addedOf(items)}.`,
  ];
  const state = ["on", "off", "asks", "safe", "write", "exec"].includes(filter);
  const needle = norm(filter);
  if (filter === "recommended") {
    const best = items.filter((t) => t.item?.recommended);
    if (!best.length) return `I recommend no ${one} before the others: ask me what you need done.`;
    const off = best.find((t) => !t.actions[0]!.enabled);
    return [
      `I would start with ${best.length === 1 ? "this one" : `these ${best.length}`}:`,
      ...best.map(
        (t) =>
          `${t.name} (${t.actions[0]!.enabled ? "on" : "off"}): ${oneLine(t.summary, 120).replace(/[.\s]+$/, "")}.`,
      ),
      ...(off ? [`Say "turn on the ${off.name} ${one}" to use one.`] : []),
    ].join("\n");
  }
  const pool =
    filter === "installed"
      ? items.filter((t) => !cameWithHer(t))
      : state
        ? items.filter((t) => actionMatches(t.actions[0]!, filter))
        : filter
          ? items.filter((t) =>
              `${t.name} ${t.category} ${t.summary} ${t.keywords.join(" ")}`
                .toLowerCase()
                .includes(needle),
            )
          : items;
  if (filter && !pool.length) {
    // "show me python modules" with none about python is talk about something else.
    if (!state && filter !== "installed") return null;
    lines.push(
      `No ${one} is ${filter === "installed" ? "one you added" : filter === "asks" ? "set to ask first" : filter}.`,
    );
  }
  const by = new Map<string, ManagedTool[]>();
  for (const t of pool) by.set(t.category, [...(by.get(t.category) ?? []), t]);
  for (const [category, list] of [...by.entries()].sort((x, y) => x[0].localeCompare(y[0])))
    lines.push(
      `${category} (${list.length}): ${list
        .slice(0, 12)
        .map((t) => `${t.name}${state || t.actions[0]!.enabled ? "" : " (off)"}`)
        .join(", ")}${list.length > 12 ? `, and ${list.length - 12} more` : ""}`,
    );
  if (!filter)
    lines.push(
      `Say "what does the <name> ${one} do", "run the <name> ${one}" or "turn on the <name> ${one}".`,
    );
  return lines.join("\n").slice(0, 3000);
}

const listed = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((item) =>
          typeof item === "string"
            ? item
            : String(
                (item as Record<string, unknown> | null)?.["title"] ??
                  (item as Record<string, unknown> | null)?.["label"] ??
                  (item as Record<string, unknown> | null)?.["name"] ??
                  (item as Record<string, unknown> | null)?.["hook"] ??
                  "",
              ),
        )
        .filter(Boolean)
    : [];

/** What one item is, what it may do and how it stands. */
export function describeItem(tool: ManagedTool): string {
  const tree = (tool.tree ?? "tools") as OtherKind;
  const { one } = CAPABILITY_WORDS[tree];
  const item = (tool.item ?? {}) as unknown as Record<string, unknown>;
  const action = tool.actions[0]!;
  const phrases = listed(item["phrases"]).slice(0, 3);
  const part = (label: string, names: string[], max = 8) =>
    names.length
      ? `${label}: ${names.slice(0, max).join(", ")}${names.length > max ? ` and ${names.length - max} more` : ""}.`
      : "";
  return [
    `${tool.name}: ${(tool.summary || "no summary").replace(/[.\s]+$/, "")}.`,
    `It is ${action.enabled ? "on" : "off"}, ${cameWithHer(tool) ? "ships with FRIDAY" : "was added by you"}${action.risk === "safe" ? " and changes nothing by itself" : ", and asks before it changes something"}.`,
    tree === "plugins" ? part("It works by itself on", listed(item["hooks"])) : "",
    tree === "workflows"
      ? `${part("Its steps", listed(item["steps"]))}${item["schedule"] && item["schedule"] !== "on demand" ? ` It runs ${String(item["schedule"])}.` : ""}`.trim()
      : "",
    tree === "agents" && item["role"] ? `Its work: ${oneLine(item["role"], 200)}.` : "",
    part("It can", listed(item["actions"])),
    part("It may use", listed(item["permissions"])),
    part(
      "It takes",
      listed(item["inputs"]).map((name) => name.replace(/[_-]+/g, " ")),
    ),
    phrases.length ? `You can say "${phrases.join('", "')}".` : "",
    tree === "plugins" ? "" : `Say "run the ${tool.name} ${one}" to use it.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Words of the command that must stay as the owner said them. */
const ownWords = (command: ToolCommand): string[] =>
  Object.entries(command)
    .filter(([key, value]) => key !== "kind" && typeof value === "string")
    .map(([, value]) => value as string);

/** One command about a skill, plugin, agent, workflow or module. */
async function manageOther(
  tree: OtherKind,
  command: ToolCommand,
  host: ToolManagerHost,
  options: ManageOptions,
  hostOf: HostOf = capabilityHost,
): Promise<ToolManagementResult | null> {
  const { one, a, many, page, route } = CAPABILITY_WORDS[tree];
  let items: ManagedTool[] | null = null;
  const list = async () => (items ??= await host.list());
  const say = (
    ok: boolean,
    text: string,
    extra: Partial<ToolManagementResult> = {},
  ): ToolManagementResult => ({ handled: true, kind: command.kind, ok, text, ...extra });
  const settle = (what: string, out: GateOutcome) =>
    say(out.state === "done" || out.state === "waiting", gateLine(what, out));
  const turn: ToolTurn = options.runId ? { runId: options.runId } : {};
  if (STARTS_WORK.has(command.kind) && host.halted?.()) return say(false, HALTED);

  if (command.kind === "create-ask")
    return say(
      true,
      `What should the new ${one} do? Say it in one line, for example "${EXAMPLE_ORDER[tree]}".`,
    );
  if (command.kind === "create-help")
    return say(
      true,
      `Say it in one line, for example "${EXAMPLE_ORDER[tree]}": I write it, try it in a throwaway folder and ask you before it is installed. If you already have one, open the ${page}, Add & create, and import its file, zip, folder or link.`,
      {
        chips: [{ label: `Create ${a}`, prompt: `create ${a}` }],
        links: [{ label: "Open Add & create", route: `${route}?section=create` }],
      },
    );
  if (command.kind === "insights") {
    const rows = await Promise.resolve(host.insights?.() ?? []).catch(() => []);
    if (!rows.length)
      return say(true, "No plugin has anything to report yet.", {
        links: [{ label: "Open Plugins", route }],
      });
    const lines = rows
      .slice(0, 10)
      .map(
        (row) => `${row.level === "warn" ? "Warning: " : ""}${row.name}: ${row.title}. ${row.text}`,
      );
    return say(true, [`${rows.length} plugin(s) have something to say:`, ...lines].join("\n"), {
      spoken: lines.slice(0, 2).join(" "),
      links: [{ label: "Open Plugins", route }],
    });
  }
  if (command.kind === "import" && command.url) {
    if (!host.installUrl) return say(false, `Installing ${a} needs the FRIDAY desktop app.`);
    const url = command.url;
    const out = await host.gate(
      `Install ${many} from ${url}`,
      `Reads ${url} and installs the ${many} found in it. Each one is tested and stays off until it passes.`,
      "review",
      [`url:${url}`],
      async () => {
        const done = await host.installUrl!(url);
        return {
          ok: done.ok,
          detail: done.ok
            ? `installed ${(done.installed ?? []).join(", ") || "what was found"}`
            : (done.error ?? "install failed"),
        };
      },
    );
    return settle(`Installing ${many} from ${url}`, out);
  }
  if (command.kind === "create") {
    const existing = command.force ? null : await existingItem(command.goal, await list(), tree);
    if (existing) {
      const on = existing.actions[0]!.enabled;
      const order = `turn on the ${existing.name} ${one}`;
      return say(
        true,
        `You already have ${existing.name}: ${oneLine(existing.summary, 140).replace(/[.\s]+$/, "")}. It is ${on ? "on" : `off; say "${order}" to use it`}. If you still want a new one, say "create ${a} anyway that ${command.goal}".`,
        {
          chips: [
            ...(on ? [] : [{ label: `Turn on ${existing.name}`, prompt: order }]),
            { label: "Create it anyway", prompt: `create ${a} anyway that ${command.goal}` },
          ],
        },
      );
    }
    const out = await host.create({ goal: command.goal }, turn);
    return say(
      out.ok,
      out.ok
        ? `Writing a new ${one} for "${command.goal}". It is tried in a throwaway folder and installed only after your yes. It is NOT installed yet; I will tell you here when it is done.`
        : `Could not start a new ${one} for "${command.goal}": ${out.detail}.`,
    );
  }

  try {
    await list();
  } catch {
    return say(
      false,
      `I could not read the list of ${many} right now, so nothing was changed. Try again in a moment.`,
    );
  }
  const all = items!;
  if (command.kind === "list" && !["setup", "broken", "pinned"].includes(command.filter)) {
    const text = describeItems(tree, all, command.filter);
    return text
      ? say(true, text, { links: [{ label: `Open ${page}`, route }], ...namedInText(text, all) })
      : null;
  }
  if (command.kind === "can-do") {
    const { chooseCapability } = await import("./capability-choice");
    const hits = chooseCapability(command.ask, all.map(choosable)).slice(0, 3);
    const near = hits.length ? [] : aboutSubject(command.ask, all);
    if (near.length)
      return say(
        true,
        [
          `${near.length === 1 ? `1 ${one} is` : `${near.length} ${many} are`} about that:`,
          ...near
            .slice(0, 5)
            .map(
              (item) =>
                `${item.name}${item.actions[0]!.enabled ? "" : " (off)"}: ${oneLine(item.summary, 120).replace(/[.\s]+$/, "")}.`,
            ),
          ...(near.length > 5 ? [`and ${near.length - 5} more on the ${page}`] : []),
        ].join("\n"),
        { links: [{ label: `Open ${page}`, route }], named: namedOnes(near.slice(0, 5)) },
      );
    if (!hits.length) {
      // "Find a plugin for pdf" names a subject, not a deed.
      const deed = /\s\S+\s/.test(command.ask) ? command.ask : `works with ${command.ask}`;
      const other = await whatHelps(command.ask, hostOf);
      if (other)
        return say(
          true,
          `No ${one} is made for that, but other parts of mine are.\n${other.text}`,
          {
            links: other.links ?? [],
            named: other.named ?? [],
          },
        );
      if (command.soft) return null;
      return say(true, `No ${one} for that yet. I can write one: say "create ${a} that ${deed}".`, {
        chips: [{ label: `Create this ${one}`, prompt: `create ${a} that ${deed}` }],
      });
    }
    return say(
      true,
      hits
        .map((hit) => {
          const item = all.find((t) => t.id === hit.id)!;
          return `Yes, ${item.name}${item.actions[0]!.risk === "safe" ? "" : " (asks first)"}: ${oneLine(item.summary, 140).replace(/[.\s]+$/, "")}.`;
        })
        .join("\n"),
      { named: namedOnes(hits.map((hit) => all.find((t) => t.id === hit.id)!)) },
    );
  }

  if (["run", "preview", "schedule", "describe"].includes(command.kind) && "target" in command) {
    const target = command.target ?? "";
    let found = resolveTool(target, all, true);
    let words = "rest" in command ? command.rest : "";
    if ("none" in found && command.kind === "run") {
      // "run the disk usage of D:\\Work module": the name may stand first in a longer one.
      const start = all
        .filter((t) => norm(target).startsWith(`${norm(t.name)} `))
        .sort((x, y) => y.name.length - x.name.length)[0];
      if (start) {
        words = `${target.slice(start.name.length)} ${words}`.trim();
        found = { tool: start };
      }
    }
    if ("none" in found && command.kind !== "describe") {
      // "मासिक बिल वर्कफ़्लो चलाओ": not its name, but the words it is asked for with.
      const { chooseCapability } = await import("./capability-choice");
      const meant = chooseCapability(target, all.map(choosable))[0];
      const tool = meant && meant.score >= 0.8 ? all.find((t) => t.id === meant.id) : undefined;
      if (tool) found = { tool };
    }
    // "Run the login module", "tell me about the travel agent": not one of FRIDAY's, so it is conversation.
    if ("none" in found) return null;
    if ("candidates" in found)
      return norm(target).length < 4
        ? null
        : say(false, ambiguous(target, found.candidates), { named: namedOnes(found.candidates) });
    const tool = found.tool;
    const link = linkTo(tool);
    if (command.kind === "describe") return say(true, describeItem(tool), link);
    if (command.kind === "schedule")
      return scheduleItem(tool, tree, command.when, host, say, settle);
    if (!host.runItem) return say(false, `Running ${a} needs the FRIDAY desktop app.`);
    const preview = command.kind === "preview";
    const action = tool.actions[0]!;
    // A look changes nothing, so it needs no switch; a workflow that is off is only not run by itself.
    if (!action.enabled && !preview && tree !== "workflows")
      return say(false, `${tool.name} is off. Say "turn on the ${tool.name} ${one}" first.`, {
        chips: [{ label: `Turn on ${tool.name}`, prompt: `turn on the ${tool.name} ${one}` }],
        ...link,
      });
    const run = await host.runItem(tool, words, {
      ...(options.voice ? { voice: true } : {}),
      ...(preview ? { preview: true } : {}),
    });
    if (run.later) {
      tellLater(run.later, tool, turn);
      return say(
        true,
        `${tool.name} is still working. I will tell you here when it is done.`,
        link,
      );
    }
    return sayRun(run, { say, tree, preview, link });
  }

  const keep = [
    ...all.flatMap((t) => [t.name, t.id]),
    ...ownWords(command),
    ...all.map((t) => t.summary),
  ];
  const own = (text: string) => reword(text, tree, keep);
  const out = await carryOut(
    command,
    {
      ...host,
      list: async () => all,
      gate: (title, rationale, risk, evidence, apply) =>
        host.gate(
          own(title),
          own(
            rationale.startsWith("Switches on ")
              ? `Turns it on. ${risk === "review" && !/\((?:write|exec)\)/.test(rationale) ? "It only reads." : "It still asks before it changes something, unless autonomy is Full."}`
              : rationale,
          ),
          risk,
          evidence,
          apply,
        ),
    },
    options,
  );
  if (!out) return null;
  return {
    ...out,
    text: own(out.text),
    ...(out.shown ? { shown: own(out.shown) } : {}),
    ...(out.spoken ? { spoken: own(out.spoken) } : {}),
    ...(out.chips
      ? { chips: out.chips.map((chip) => ({ label: own(chip.label), prompt: own(chip.prompt) })) }
      : {}),
    ...(out.links
      ? {
          links: out.links.map((link) => ({
            label: own(link.label),
            route: link.route.replace(/^\/tools(?=$|\?)/, route),
          })),
        }
      : {}),
  };
}

/** What a run of one item came to, as the answer. */
function sayRun(
  run: ItemRun,
  about: {
    say: Answer;
    tree: CapabilityKindTree;
    preview: boolean;
    link: Partial<ToolManagementResult>;
  },
): ToolManagementResult {
  const { say, tree, preview, link } = about;
  if (run.asks)
    return say(Boolean(run.offer), run.offer ? `${run.asks}\nSay yes and I do it.` : run.asks, {
      ...(run.offer
        ? { offer: run.offer, chips: [{ label: run.offer.label, prompt: "yes, do it" }] }
        : {}),
      ...(run.wait ? { wait: run.wait } : {}),
      ...link,
    });
  if (!run.ok)
    return say(
      false,
      run.skipped
        ? `${run.detail.replace(/[.\s]+$/, "")}.`
        : `I couldn't run ${run.name}: ${oneLine(run.detail, 300).replace(/[.\s]+$/, "")}.`,
      link,
    );
  const joined = joinCapabilityRun(CAPABILITY_WORDS[tree].one as CapabilityRunKind, run);
  const status = preview ? `A look only, nothing was changed: ${run.name}.` : `Done: ${run.name}.`;
  if (joined.ownerOnly)
    return say(true, `${status} Its output is private: it is shown to you only.`, {
      privateOutput: joined.ownerOnly.text,
      privateLabel: joined.ownerOnly.label,
      ...link,
    });
  return say(true, `${status}\n${joined.evidence}`, {
    toolOutput: true,
    ...(joined.sensitive ? { sensitive: true } : {}),
    shown: `${status}\n${ownerView(run.value).slice(0, 2000)}`,
    spoken: joined.sensitive ? `${status} Its answer is on the screen.` : status,
    ...link,
  });
}

/** The owner's next line to an agent that waits for him: carried out when it answers, null when it is something else. */
export async function answerWait(
  wait: AgentWait,
  text: string,
  options: ManageOptions = {},
): Promise<ToolManagementResult | null> {
  if (parseCapabilityCommand(text)) return null;
  const { agentAnswerOf } = await import("./capability-hosts");
  const answer = agentAnswerOf(wait, text);
  return answer ? acceptOffer(wait.runId, options, answer) : null;
}

/** The owner's answer to what an agent showed or asked (a yes by itself). Null when that run no longer waits for it. */
export async function acceptOffer(
  runId: string,
  options: ManageOptions = {},
  answer: AgentAnswer = "yes",
): Promise<ToolManagementResult | null> {
  const { acceptAgentOffer } = await import("./capability-hosts");
  const run = await acceptAgentOffer(runId, Boolean(options.voice), answer);
  if (!run) return null;
  const link = { links: [{ label: `Open ${run.name}`, route: pageOf(run.id) }] };
  const say: Answer = (ok, text, extra) => ({
    handled: true,
    kind: "run",
    ok,
    text,
    tree: "agents",
    ...extra,
  });
  if (run.later) {
    tellLater(run.later, run, options.runId ? { runId: options.runId } : {});
    return say(
      true,
      answer === "no"
        ? `${run.name} leaves it. Its report follows here.`
        : `${run.name} is doing it. I will tell you here when it is done.`,
      link,
    );
  }
  return sayRun(run, { say, tree: "agents", preview: false, link });
}

const EXAMPLE_ORDER: Record<OtherKind, string> = {
  skills: "create a skill that turns acres into gunta",
  plugins: "create a plugin that tells me when a download is ready",
  agents: "create an agent that finds my bills and lists what is due",
  workflows: "create a workflow that lists my downloads every evening",
  modules: "create a module that counts the words of a text",
};

/** An item of the manager as the one choice reads it. */
const choosable = (tool: ManagedTool) => ({
  ...(tool.item as CapabilityItem),
  enabled: true,
});

/** The item of this kind that already does what a new one is asked for. */
async function existingItem(
  goal: string,
  items: ManagedTool[],
  tree: OtherKind,
): Promise<ManagedTool | null> {
  const { chooseCapability } = await import("./capability-choice");
  const best = chooseCapability(goal, items.map(choosable)).find((hit) => hit.tree === tree);
  return best && best.score >= 0.87 ? (items.find((t) => t.id === best.id) ?? null) : null;
}

async function scheduleItem(
  tool: ManagedTool,
  tree: OtherKind,
  when: string,
  host: ToolManagerHost,
  say: Answer,
  settle: DoneFn,
): Promise<ToolManagementResult> {
  if (!host.schedule)
    return say(
      false,
      `${tool.name} runs when you ask for it. To run it at a time, put it in a workflow: say "create a workflow that runs the ${tool.name} agent ${when}".`,
      {
        chips: [
          {
            label: "Create this workflow",
            prompt: `create a workflow that runs the ${tool.name} agent ${when}`,
          },
        ],
        ...linkTo(tool),
      },
    );
  const { describeSchedule } = await import("../self/workflow-schedule");
  const { one } = CAPABILITY_WORDS[tree];
  const off = /^on demand$/i.test(when);
  // The plain form for the scheduler ("daily 8:00"), his own words where only they can be read.
  const plain = plainTime(when);
  const time = off ? "on demand" : describeSchedule(plain).ok ? plain : when.trim();
  const rule = off ? null : describeSchedule(time);
  if (rule && !rule.ok)
    return say(
      false,
      `I could not read "${when}" as a time. Say it like "every day at 8 am", "every monday" or "every 2 hours".`,
    );
  const out = await host.gate(
    `${off ? "Stop the schedule of" : "Schedule"} ${one} - ${tool.name}`,
    `${off ? "It runs only when you ask for it." : `When it is on, it runs ${rule!.meaning}.`}${tree === "agents" ? " A run at its time only looks: what it would change waits for your yes." : tool.shipped ? " It ships with FRIDAY, so this is saved in your own copy." : " The version before this is kept."}`,
    "review",
    [`capability:${tool.id}`, `schedule:${time}`],
    async () => {
      const saved = await host.schedule!(tool, time);
      if (!saved.ok) return { ok: false, detail: saved.error ?? "it could not be saved" };
      if (!off) {
        // The schedule is what he asked for, so the item is switched on with it.
        const on = await host.setEnabled([
          { id: saved.id ?? tool.id, enabled: true, explicit: true },
        ]);
        if (!on.ok)
          return {
            ok: false,
            detail: `the schedule is saved, but it could not be switched on: ${on.refused?.[0]?.reason ?? on.error ?? "no reason given"}`,
          };
      }
      return { ok: true, detail: off ? "it no longer runs by itself" : `it runs ${rule!.meaning}` };
    },
  );
  return settle(off ? `Ending the schedule of ${tool.name}` : `Scheduling ${tool.name}`, out);
}

/** "roz subah 8 baje", "every day at 8 am": in the words the scheduler reads. */
export function plainTime(when: string): string {
  let text = ` ${when.toLowerCase().trim()} `
    .replace(/\b(?:har\s+roz|rozana|roz|har\s+din|every\s+day|each\s+day)\b/g, "daily")
    .replace(/\bhar\s+(?:hafte|week)\b/g, "weekly")
    .replace(/\bhar\s+(?:ghante|ghanta)\b/g, "every hour")
    .replace(/\bhar\s+(\d+)\s+(?:minute|min)\w*/g, "every $1 minutes")
    .replace(/\bhar\b/g, "every")
    // "every morning at 7", "each evening 6"
    .replace(
      /\b(?:every|each)\s+(morning|evening|night|afternoon)(?:\s+(?:at\s+)?(\d{1,2})(:\d{2})?(?!\s*(?:am|pm|:|\d)))?/g,
      (_all, part: string, hour?: string, minute = ":00") => {
        const usual = { morning: 8, afternoon: 14, evening: 18, night: 21 }[part]!;
        const at = hour ? Number(hour) : usual;
        return `daily ${part !== "morning" && at < 12 ? at + 12 : at}${hour ? minute : ":00"}`;
      },
    );
  const days: [RegExp, string][] = [
    [/\b(?:somvar|somwar)\b/g, "monday"],
    [/\b(?:mangalvar|mangalwar)\b/g, "tuesday"],
    [/\b(?:budhvar|budhwar)\b/g, "wednesday"],
    [/\b(?:guruvar|guruwar|brihaspativar)\b/g, "thursday"],
    [/\b(?:shukravar|shukrawar)\b/g, "friday"],
    [/\b(?:shanivar|shaniwar)\b/g, "saturday"],
    [/\b(?:ravivar|raviwar|itwar)\b/g, "sunday"],
  ];
  for (const [from, to] of days) text = text.replace(from, to);
  const late = /\b(?:shaam|sham|raat|dopahar|evening|night|afternoon)\b/.test(text);
  text = text
    .replace(
      /\b(\d{1,2})(?::(\d{2}))?\s*(?:baje|o'?clock)\b/g,
      (_all, hour: string, minute = "00") => {
        const at = Number(hour);
        return `${late && at < 12 ? at + 12 : at}:${minute}`;
      },
    )
    .replace(
      /\b(?:subah|shaam|sham|raat|dopahar|ko|in the (?:morning|evening|afternoon)|at night)\b/g,
      " ",
    )
    .replace(/\bat\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // "8 am" alone is every day at 8.
  return /^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/.test(text) ? `daily ${text}` : text;
}

/** A run that goes on after the turn is answered: its line is said once, in the chat it was asked in. */
function tellLater(
  work: Promise<LaterLine>,
  tool: Pick<ManagedTool, "id" | "name">,
  turn: ToolTurn,
): void {
  void work
    .then(async (out) => {
      const { brain } = await import("../brain-engine");
      brain.followUp(out.text, {
        label: tool.name,
        ok: out.ok,
        route: pageOf(tool.id),
        ...(turn.runId ? { runId: turn.runId } : {}),
        ...(out.wait ? { wait: out.wait } : {}),
        ...(out.ownerOnly ? { ownerOnly: out.ownerOnly } : {}),
      });
    })
    .catch(() => undefined);
}

/** A line about any of the six kinds, carried out by the host of its kind; null when it is about none of them. */
export async function manageCapabilities(
  prompt: string,
  options: ManageOptions = {},
  hostOf: (tree: CapabilityKindTree) => ToolManagerHost | Promise<ToolManagerHost> = capabilityHost,
): Promise<ToolManagementResult | null> {
  const found = parseCapabilityCommand(prompt);
  if (!found) return null;
  const host = await hostOf(found.tree);
  // An undo is about this change now, also when it comes to nothing.
  if (CHANGE_KINDS.has(found.command.kind)) lastChange = null;
  const out =
    found.tree === "tools"
      ? await carryOut(found.command, host, options)
      : await manageOther(found.tree, found.command, host, options, hostOf);
  if (!out) return null;
  // "Turning off GST and invoice: done" and then "usko wapas on karo": what was changed is what the talk is about.
  const named =
    out.named || out.links || !CHANGE_KINDS.has(found.command.kind)
      ? {}
      : namedInText(out.text, await host.list().catch(() => []));
  return { ...out, ...named, tree: found.tree };
}

/** What a line about an item named without its kind may ask for. A look at a subject of the world is none of these. */
const NAMED_KINDS = new Set<ToolCommand["kind"]>([
  "enable",
  "disable",
  "describe",
  "why",
  "test",
  "run",
  "history",
  "versions",
  "rollback",
  "remove",
  "schedule",
  "open",
]);

const OPENS_ONE =
  /^\s*(?:(?:please|friday)[\s,]+)*open\s+(?:the\s+|my\s+|mera\s+)?\S+[\s.!]*$|^\s*(?:mera\s+)?\S+\s+(?:kholo|khol\s+do|खोलो)[\s.!।]*$/iu;

/**
 * An order to switch off, stop or remove one of her parts by its bare id, name or folder name, old ones too, without
 * the word of its kind: "disable meal-week-plan", "Focus Block band karo". Exactly what is named is switched; nothing
 * runs. Null when the line is another one, or names something that is no part of hers ("turn off the wifi").
 */
export async function orderedOff(
  line: string,
  options: ManageOptions = {},
  list: () => Promise<{ items: CapabilityItem[] } | null> = listCapabilities,
  hostOf: HostOf = capabilityHost,
): Promise<ToolManagementResult | null> {
  const order = offOrder(line);
  if (!order) return null;
  const items = ((await list())?.items ?? []).filter((item) =>
    CAPABILITY_TREES.includes(treeOf(item.id)),
  );
  // What is called exactly so stands before a near name ("Text tools", "Text Toolkit"), and before what was once.
  const hitsOf = (object: string) => {
    const said = oneSpelling(object);
    const exact = items.filter((item) =>
      [item.name, item.id].some((name) => oneSpelling(name) === said),
    );
    if (exact.length) return exact;
    const now = items.filter((item) => isNamedBy(object, { id: item.id, name: item.name }));
    return now.length ? now : items.filter((item) => isNamedBy(object, item));
  };
  const parts = hitsOf(order.object).length ? [order.object] : listedIn(order.object).slice(1);
  const found = parts.map((object) => ({ object, hits: hitsOf(object) }));
  if (!found.length || found.some(({ hits }) => !hits.length)) return null;
  const word = { disable: "turn off", stop: "stop", remove: "remove" }[order.does];
  const ask = (text: string, hits: readonly CapabilityItem[]): ToolManagementResult => ({
    handled: true,
    kind: order.does,
    ok: false,
    text,
    chips: hits.slice(0, 4).map((item) => ({
      label: `${item.name} (${CAPABILITY_WORDS[treeOf(item.id)].one})`,
      prompt: `${word} ${item.id}`,
    })),
  });
  const answers: ToolManagementResult[] = [];
  for (const { object, hits } of found) {
    if (hits.length > 1)
      return ask(
        `More than one part of mine is called "${object}": ${hits.map((item) => `${item.name} (${CAPABILITY_WORDS[treeOf(item.id)].one})`).join(", ")}. Which one? Nothing was changed or started.`,
        hits,
      );
    const item = hits[0]!;
    if (treeOf(item.id) !== "tools" || object.includes("/")) continue;
    // A toolkit that ends something itself is told to by its name; and one word ("files", "devices") is an everyday
    // word, so what it means here is asked.
    const ends = Object.values((item as { actions?: { name?: string }[] }).actions ?? {}).some(
      (action) => ENDS_ITSELF.test(action.name ?? ""),
    );
    if (order.does === "stop" && ends) return null;
    if (/^\S+$/.test(object)) {
      if (ends || order.does === "remove") return null;
      return ask(
        `Do you mean my ${item.name} tool? Say "${word} the ${item.name} tool". Nothing was changed or started.`,
        hits,
      );
    }
  }
  for (const { hits } of found) {
    const out = await manageCapabilities(`${word} ${hits[0]!.id}`, options, hostOf);
    if (out) answers.push(out);
  }
  if (answers.length < 2) return answers[0] ?? null;
  return {
    ...answers[0]!,
    ok: answers.every((answer) => answer.ok),
    text: answers.map((answer) => answer.text).join("\n"),
    named: found.map(({ hits }) => ({
      one: CAPABILITY_WORDS[treeOf(hits[0]!.id)].one,
      name: hits[0]!.name,
    })),
  };
}

const RUNS_NAMED =
  /^\s*(?:(?:please|friday)[\s,]+)*(?:run|start)\s+(?:the\s+|my\s+)?(\S+(?:\s+\S+){1,4}?)[\s.!]*$|^\s*(\S+(?:\s+\S+){1,4}?)\s+(?:chalao|chala\s+do|चलाओ|चला\s+दो)[\s.!।]*$/iu;
const ASKS_WHAT =
  /\bkya\s+kart[aei]\b|\bke\s+(?:bare|baare)\s+me(?:in)?\b|^\s*what\s+does\b|क्या\s+करत[ाी]/iu;

/**
 * "Disable Folder look" with the word it lacks: "disable Folder look workflow". Only for the full name of an item (more
 * than one word) that no item of another kind has, and only for an order that can be about it; otherwise null, and the line
 * means what it always did. A toolkit is not read this way: its name is an everyday word ("disk usage").
 */
export async function withKindWord(
  line: string,
  list: () => Promise<{ items: CapabilityItem[] } | null> = listCapabilities,
): Promise<string | null> {
  if (!NAMED_ORDER.test(line) || CAPABILITY_NAME_WORDS.test(line)) return null;
  const items = (await list())?.items ?? [];
  // "open hisab": an app of hers with a name of one word is opened, and only that; "chrome kholo" stays a program.
  const opens = OPENS_ONE.test(line);
  const found: { item: CapabilityItem; from: number; to: number }[] = [];
  const known = items
    .filter(
      (item) =>
        (/\S[\s-]+\S/.test(item.name) || (opens && item.tree === "modules")) &&
        CAPABILITY_TREES.includes(treeOf(item.id)),
    )
    .sort((a, b) => b.name.length - a.name.length);
  for (const item of known) {
    const at = new RegExp(
      `(?<![\\p{L}\\p{N}])${item.name
        .trim()
        .split(/[\s-]+/)
        .map(escaped)
        .join("[\\s-]+")}(?![\\p{L}\\p{N}])`,
      "iu",
    ).exec(line);
    if (!at) continue;
    const from = at.index;
    const to = from + at[0].length;
    const same = found.find((hit) => hit.from < to && from < hit.to);
    if (!same) found.push({ item, from, to });
    // The same name in two kinds: which one is meant is not for FRIDAY to guess.
    else if (same.from === from && same.to === to && treeOf(same.item.id) !== treeOf(item.id))
      return null;
  }
  if (!found.length) {
    // "Run morning brief" is Morning briefing: the start of one name, two words of it at least.
    const said = RUNS_NAMED.exec(line);
    const part = norm(said?.[1] ?? said?.[2] ?? "");
    const near = part.includes(" ")
      ? items.filter(
          (item) =>
            CAPABILITY_TREES.includes(treeOf(item.id)) &&
            treeOf(item.id) !== "tools" &&
            norm(item.name).startsWith(part),
        )
      : [];
    const from = line.indexOf(said?.[1] ?? said?.[2] ?? "\0");
    if (near.length === 1 && from >= 0)
      found.push({ item: near[0]!, from, to: from + (said![1] ?? said![2])!.length });
  }
  const tree = found[0] ? treeOf(found[0].item.id) : "tools";
  // "PDF Studio kya karta hai" is about the toolkit; an order with its name keeps its everyday meaning.
  if (
    (tree === "tools" && !(found[0] && ASKS_WHAT.test(line))) ||
    found.some((hit) => treeOf(hit.item.id) !== tree)
  )
    return null;
  const end = Math.max(...found.map((hit) => hit.to));
  const { one, many } = CAPABILITY_WORDS[tree];
  const said = `${line.slice(0, end)} ${found.length > 1 ? many : one}${line.slice(end)}`;
  const command = parseCapabilityCommand(said);
  if (!command || command.tree !== tree || !NAMED_KINDS.has(command.command.kind)) return null;
  // "What is a trade-off table" asks about the thing, not about the skill of that name.
  if (/^\s*what(?:'s|\s+is)\s/i.test(line) && (tree === "skills" || tree === "modules"))
    return null;
  // What is off answers a run with its switch only when it was asked for as an item; here the request goes on.
  if (command.command.kind === "run" && tree !== "workflows" && !found[0]!.item.enabled)
    return null;
  return said;
}

/** A section (section-managers.ts) changed something: the owner's "undo" on his next line takes it back. */
export const noteUndo = (undo: () => Promise<{ ok: boolean; text: string }>): void =>
  noteChange(undo);

const answered = (
  text: string,
  extra: Partial<ToolManagementResult> = {},
): ToolManagementResult => ({
  handled: true,
  kind: "list",
  ok: true,
  text,
  ...extra,
});

const TREE_ORDER: readonly CapabilityKindTree[] = [
  "skills",
  "tools",
  "agents",
  "modules",
  "workflows",
  "plugins",
];

/** "What can you do for my gst work": the parts of every kind that know the subject. Null when none does. */
export async function whatHelps(
  subject: string,
  hostOf: (tree: CapabilityKindTree) => ToolManagerHost | Promise<ToolManagerHost> = capabilityHost,
): Promise<ToolManagementResult | null> {
  const found = await Promise.all(
    TREE_ORDER.map(async (tree) => {
      const host = await hostOf(tree);
      const items = await host.list().catch(() => [] as ManagedTool[]);
      return {
        tree,
        near: aboutSubject(
          subject,
          items.filter((t) => !t.item?.hidden),
        ).slice(0, 3),
      };
    }),
  );
  const rows = found.filter((row) => row.near.length);
  if (!rows.length) return null;
  const title = (word: string) => word[0]!.toUpperCase() + word.slice(1);
  const lines = rows.map(({ tree, near }) => {
    const { one, many } = CAPABILITY_WORDS[tree];
    return `${title(near.length === 1 ? one : many)}: ${near
      .map(
        (item) =>
          `${item.name}${item.actions.some((a) => a.enabled) ? "" : " (off)"} (${oneLine(item.summary, 90).replace(/[.\s]+$/, "")})`,
      )
      .join("; ")}`;
  });
  // One sentence that works as it stands, from a part that is on; one that says the subject before any other.
  const ready = rows
    .flatMap((row) => row.near)
    .filter((item) => item.actions.some((a) => a.enabled))
    .flatMap((item) => (item.item as { phrases?: string[] } | undefined)?.phrases ?? [])
    .filter((phrase) => !/[{}]/.test(phrase));
  const topic = subject.toLowerCase().split(/\s+/)[0]!;
  const said = ready.find((phrase) => phrase.toLowerCase().includes(topic)) ?? ready[0];
  const some = rows.flatMap((row) => row.near);
  return answered(
    [
      `For ${subject} I have:`,
      ...lines,
      `Say what you need in one line${said ? `, for example "${said}"` : ""}.`,
    ].join("\n"),
    {
      named: namedOnes(some),
      links: rows.slice(0, 3).map(({ tree }) => ({
        label: `Open ${CAPABILITY_WORDS[tree].page}`,
        route: CAPABILITY_WORDS[tree].route,
      })),
    },
  );
}

/** "What did you do today": what really ran today, of every kind, from the one run log. */
export async function dayReport(
  runs: () => Promise<ToolRunRecord[]> = () => toolRuns("", 500),
  names: () => Promise<{ items: CapabilityItem[] } | null> = listCapabilities,
): Promise<ToolManagementResult> {
  const from = midnight();
  const rows = (await runs().catch(() => [])).filter((row) => row.at >= from);
  const nameOf = new Map(((await names())?.items ?? []).map((item) => [item.id, item.name]));
  const desk = personalDesk.summarise("day").trim();
  const by = new Map<string, { count: number; failed: number; tree: CapabilityKindTree }>();
  // What plugins note on every turn is not work done for him.
  for (const row of rows.filter((one) => treeOf(one.id) !== "plugins")) {
    const seen = by.get(row.id) ?? { count: 0, failed: 0, tree: treeOf(row.id) };
    seen.count += 1;
    if (!row.ok) seen.failed += 1;
    by.set(row.id, seen);
  }
  const list = [...by].sort((a, b) => b[1].count - a[1].count);
  const lines = list
    .slice(0, 10)
    .map(
      ([id, row]) =>
        `${nameOf.get(id) ?? tailOf(id)} (${id.startsWith("connectors/") ? "service" : CAPABILITY_WORDS[row.tree].one}): ${row.count} time${row.count === 1 ? "" : "s"}${row.failed ? `, ${row.failed} did not work` : ""}`,
    );
  return answered(
    [
      list.length
        ? `Today I used ${list.length} of my parts:`
        : "I have run nothing of my own today.",
      ...lines,
      ...(list.length > 10 ? [`and ${list.length - 10} more`] : []),
      ...(desk ? [desk] : []),
    ].join("\n"),
    {
      spoken: list.length
        ? `Today I used ${list
            .slice(0, 4)
            .map(([id]) => nameOf.get(id) ?? tailOf(id))
            .join(", ")}.`
        : "I have run nothing of my own today.",
      links: [{ label: "Open Tasks", route: "/tasks" }],
    },
  );
}

type HostOf = (tree: CapabilityKindTree) => ToolManagerHost | Promise<ToolManagerHost>;
/** Every kind with its items, those on no list left out. */
const everyKind = (hostOf: HostOf) =>
  Promise.all(
    TREE_ORDER.map(async (tree) => ({
      tree,
      items: (
        await Promise.resolve(hostOf(tree))
          .then((host) => host.list())
          .catch(() => [] as ManagedTool[])
      ).filter((item) => !item.item?.hidden),
    })),
  );
const isOn = (item: ManagedTool) => item.actions.some((action) => action.enabled);

/** "What can you do", "kitni capabilities hai": how many parts she has of every kind right now, and how to ask for more. */
export async function whatIsHere(hostOf: HostOf = capabilityHost): Promise<ToolManagementResult> {
  const rows = (await everyKind(hostOf)).filter((row) => row.items.length);
  const said = rows.map(({ tree, items }) => {
    const { one, many } = CAPABILITY_WORDS[tree];
    return `${items.length} ${items.length === 1 ? one : many} (${items.filter(isOn).length} on)`;
  });
  const total = rows.reduce((sum, row) => sum + row.items.length, 0);
  return answered(
    [
      `I work on this PC with ${total} parts: ${said.join(", ")}.`,
      "I look things up, calculate, read and write documents and tables, keep your tasks, reminders and money papers, take care of files and this PC, and run work by itself at a time you set. What changes something asks you first, unless you set autonomy to Full.",
      'Ask for one subject, for example "what can you do for my business", or say in one line what you need.',
    ].join("\n"),
    {
      spoken: `I have ${total} parts on this PC. Say what you need, or ask what I can do for one subject.`,
      links: rows.slice(0, 3).map(({ tree }) => ({
        label: `Open ${CAPABILITY_WORDS[tree].page}`,
        route: CAPABILITY_WORDS[tree].route,
      })),
    },
  );
}

/** "Kuch bhi band hai kya": what is switched off, of every kind. */
export async function whatIsOff(hostOf: HostOf = capabilityHost): Promise<ToolManagementResult> {
  const rows = (await everyKind(hostOf))
    .map(({ tree, items }) => ({ tree, off: items.filter((item) => !isOn(item)) }))
    .filter((row) => row.off.length);
  return answered(
    rows.length
      ? [
          "Switched off now:",
          ...rows.map(({ tree, off }) => {
            const { one, many } = CAPABILITY_WORDS[tree];
            return `${off.length} ${off.length === 1 ? one : many}: ${off
              .slice(0, 4)
              .map((item) => item.name)
              .join(", ")}${off.length > 4 ? ` and ${off.length - 4} more` : ""}`;
          }),
          "Say the name to turn one on.",
        ].join("\n")
      : "None of my parts is switched off.",
    {
      links: rows.slice(0, 3).map(({ tree }) => ({
        label: `Open ${CAPABILITY_WORDS[tree].page}`,
        route: CAPABILITY_WORDS[tree].route,
      })),
    },
  );
}

/** "What broke today": every run of today that did not work, with its reason, from the one run log. */
export async function failedToday(
  runs: () => Promise<ToolRunRecord[]> = () => toolRuns("", 500),
  hostOf: HostOf = capabilityHost,
): Promise<ToolManagementResult> {
  const from = midnight();
  // What he refused or stopped himself did not break.
  const rows = (await runs().catch(() => [])).filter(
    (row) => row.at >= from && !row.ok && !/^(?:denied|cancelled)$/.test(row.failure ?? ""),
  );
  const known = new Map(
    rows.length
      ? (await everyKind(hostOf)).flatMap(({ items }) =>
          items.map((item) => [item.id, item] as const),
        )
      : [],
  );
  const by = new Map<string, { count: number; why: string }>();
  for (const row of [...rows].sort((a, b) => b.at - a.at)) {
    const seen = by.get(row.id);
    if (seen) seen.count += 1;
    else
      by.set(row.id, {
        count: 1,
        why: failureWords(
          known.get(row.id)?.actions.find((action) => action.name === row.action),
          row.error,
        ),
      });
  }
  const list = [...by];
  return answered(
    list.length
      ? [
          `${list.length} of my parts did not work today:`,
          ...list
            .slice(0, 8)
            .map(
              ([id, row]) =>
                `${known.get(id)?.name ?? tailOf(id)}${row.count > 1 ? ` (${row.count} times)` : ""}: ${row.why.replace(/[.\s]+$/, "")}.`,
            ),
          ...(list.length > 8 ? [`and ${list.length - 8} more`] : []),
        ].join("\n")
      : "Nothing of mine failed today.",
    { links: [{ label: "Open All activity", route: "/tasks?section=activity" }] },
  );
}

/** "Rule book kholo": an answer of a section that a place is open is true only when it is. */
export async function openWhatIsNamed(line: string, result: SectionResult | null): Promise<void> {
  // "How do I connect Telegram" is answered where it was asked.
  const route =
    OPENS_PAGE.test(line) && result?.kind === "open" && result.ok
      ? result.links?.[0]?.route
      : undefined;
  if (route) await defaultHost.open?.(route).catch(() => false);
}

/** The chat and voice turn's entry: a handled command answers from `text`; anything else goes to the routers. */
export async function manageCapabilitiesFromPrompt(
  prompt: string,
  options: ManageOptions = {},
): Promise<ToolManagementResult | null> {
  try {
    const section = await manageSection([prompt], options);
    if (section?.undo) noteChange(section.undo);
    await openWhatIsNamed(prompt, section);
    // A section that wants the turn to go on with a request of its own is for the turn itself, not for an answer here.
    if (section && !section.turn) return section;
    if (OPENS_PAGE.test(prompt)) {
      const page = (await import("./page-order")).pageOrder(prompt);
      if (page)
        return await openPage(
          await capabilityHost("tools"),
          page.route,
          (ok, text) => ({ ...answered(text), kind: "open", ok }),
          {
            shown: `${page.label} is open.${page.route === "/settings" ? ' For the settings of this PC say "open Windows settings".' : ""}`,
            hidden: `Open ${page.label} in the sidebar.`,
          },
        );
    }
    if (DAY_ASK.test(prompt)) return await dayReport();
    if (WHERE_ACTIVITY.test(prompt))
      return await openPage(
        await capabilityHost("tools"),
        "/tasks?section=activity",
        (ok, text) => ({
          ...answered(text, {
            links: [{ label: "Open All activity", route: "/tasks?section=activity" }],
          }),
          kind: "open",
          ok,
        }),
        {
          shown: "All activity is open: what I did, when, and how it ended.",
          hidden: "It is on the Tasks page, in the tab All activity.",
        },
      );
    if (BROKE_ASK.test(prompt)) return await failedToday();
    if (OFF_ASK.test(prompt)) return await whatIsOff();
    if (ABLE_ASK.test(prompt)) return await whatIsHere();
    const subject = helpSubject(prompt);
    if (subject) return await whatHelps(subject);
    return (await manageCapabilities(prompt, options)) ?? (await orderedOff(prompt, options));
  } catch (error) {
    return {
      handled: true,
      kind: "list",
      ok: false,
      text: `That did not work: ${oneLine((error as Error)?.message ?? error, 240)}`,
    };
  }
}
