/**
 * FRIDAY · workflow router
 *
 * Which installed workflow a request means. A workflow the owner names, or one of its own phrases, runs; a line that only
 * shares a word with one does not. A keyword index picks the candidates first, so the catalogue is not read on every
 * turn. Without a name the one ranking of every kind decides (capability-choice.ts), and only a workflow that just reads
 * is taken that way. "then" / "also" runs named ones one after one, "at once" / "together" side by side.
 *
 * A workflow that changes something runs only when it is named; it then puts its exact changes to the owner in one
 * question. A missing input comes back as one question instead of a run.
 */

import { foldScript, opensWithQuestion, routable } from "./lexicon";
import { notToRun, saysNotTo } from "./capability-words";
import { considerCollaboration } from "./multi-model";
import {
  listWorkflowPacks,
  runWorkflowPack,
  type WorkflowPackManifest,
  type WorkflowRunResult,
} from "./workflow-forge";
import { flattenSteps } from "./workflow-model";
import { turnDone, turnMark } from "./turn-timing";

export type WorkflowChatRun = {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
  value: unknown;
  /** The answer is the owner's alone. */
  private?: boolean;
  /** Everything a workflow answers is data. */
  untrusted?: true;
  /** One question for the value it still needs. */
  asks?: string;
};

const STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "for",
  "with",
  "from",
  "into",
  "to",
  "of",
  "in",
  "on",
  "my",
  "me",
  "you",
  "friday",
  "please",
  "run",
  "use",
  "get",
  "make",
  "do",
  "that",
  "this",
  "it",
  "is",
  "are",
  "workflow",
  "workflows",
  "automation",
]);

const SEQUENCE = /\b(then|after that|and then|also|plus|followed by|next)\b/i;
const PARALLEL =
  /\b(at once|together|in parallel|both|all at once|simultaneously|at the same time)\b/i;
const MAX_SEQUENCE = 3;

function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9+#.]{3,}/g) ?? []).filter((w) => !STOP.has(w));
}

/** Prompt tokens plus hyphenated slugs (`morning-briefing`, `self-health`). */
function lookupTokens(text: string): string[] {
  const hyphenated = text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) ?? [];
  return [...words(text), ...hyphenated];
}

function idTail(id: string): string {
  return (id.split("/").pop() || id).toLowerCase();
}

/** True when `slug` appears as its own token, not a prefix of a longer slug. */
function hasSlug(text: string, slug: string): boolean {
  if (slug.length < 4) return false;
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:[^a-z0-9-]|$)`, "i").test(text);
}

function slugKeys(id: string): string[] {
  const tail = idTail(id);
  const trimmed = tail.replace(/-workflow$/, "").replace(/-chain$/, "");
  const keys = [tail];
  if (trimmed.includes("-") && trimmed !== tail) keys.push(trimmed);
  return keys;
}

type WorkflowIndex = {
  signature: string;
  byToken: Map<string, number[]>;
  workflows: WorkflowPackManifest[];
};

let cachedIndex: WorkflowIndex | null = null;
let lastScored = 0;
let listHost: (() => Promise<WorkflowPackManifest[]>) | null = null;
let runHost: ((id: string, prompt: string) => Promise<WorkflowRunResult>) | null = null;

export function setWorkflowRouteHost(
  host: {
    list?: () => Promise<WorkflowPackManifest[]>;
    run?: (id: string, prompt: string) => Promise<WorkflowRunResult>;
  } | null,
): void {
  listHost = host?.list ?? null;
  runHost = host?.run ?? null;
}

function signatureOf(workflows: WorkflowPackManifest[]): string {
  return workflows
    .map(
      (item) =>
        `${item.id}:${item.enabled ? 1 : 0}:${item.risk}:${item.name}:${phrasesOf(item).join(";")}`,
    )
    .join("|");
}

function addToken(byToken: Map<string, number[]>, token: string, index: number) {
  const list = byToken.get(token);
  if (list) {
    if (list[list.length - 1] !== index) list.push(index);
  } else {
    byToken.set(token, [index]);
  }
}

function buildIndex(workflows: WorkflowPackManifest[]): WorkflowIndex {
  const byToken = new Map<string, number[]>();
  workflows.forEach((item, index) => {
    const tokens = words(
      routable(
        `${item.id} ${item.name} ${item.description} ${item.category} ${item.schedule} ${phrasesOf(item).join(" ")} ${(item.keywords ?? []).join(" ")} ${flattenSteps(
          item.steps,
        )
          .map((step) => step.label)
          .join(" ")}`,
      ),
    );
    for (const token of tokens) addToken(byToken, token, index);
    for (const slug of [item.id, ...(item.aliases ?? [])].flatMap(slugKeys)) {
      addToken(byToken, slug, index);
      for (const part of slug.split("-")) {
        if (part.length >= 3 && !STOP.has(part)) addToken(byToken, part, index);
      }
    }
  });
  return { signature: signatureOf(workflows), byToken, workflows };
}

export function resetWorkflowIndex(): void {
  cachedIndex = null;
  lastScored = 0;
}

export function lastWorkflowScoredCount(): number {
  return lastScored;
}

export function workflowIndex(workflows: WorkflowPackManifest[]): WorkflowIndex {
  const signature = signatureOf(workflows);
  if (cachedIndex && cachedIndex.signature === signature) return cachedIndex;
  cachedIndex = buildIndex(workflows);
  return cachedIndex;
}

export function candidateWorkflows(
  prompt: string,
  workflows: WorkflowPackManifest[],
): WorkflowPackManifest[] {
  prompt = routable(prompt);
  const index = workflowIndex(workflows);
  const hits = new Set<number>();
  for (const token of lookupTokens(prompt)) {
    const list = index.byToken.get(token);
    if (!list) continue;
    for (const i of list) hits.add(i);
  }
  return [...hits].map((i) => index.workflows[i]!);
}

const RUN_WORD =
  /\b(?:run|start|do|launch|begin|execute|trigger|chala|chalao|chalado|chalaao|shuru|karo|kar do|kardo)\b/i;
const POLITE =
  /\b(?:please|pls|plz|friday|hey|hi|ok|okay|now|abhi|zara|jara|the|my|mera|meri|mere|run|start|do|chala|chalao|shuru|karo|kar|de|dena|dijiye|workflow|wala|wali)\b/gi;

const flat = (text: string) =>
  foldScript(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}+#. ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
/** What is left of a line without the words that only ask nicely. */
const bare = (text: string) => flat(text).replace(POLITE, " ").replace(/\s+/g, " ").trim();

/** The words the owner gave a workflow: its phrases, and the ones of its phrase triggers. */
function phrasesOf(item: WorkflowPackManifest): string[] {
  const said = (item.triggers ?? [])
    .filter((trigger) => trigger.kind === "phrase" && trigger.enabled !== false)
    .flatMap((trigger) => trigger.say ?? []);
  return [...said, ...(item.phrases ?? [])];
}

/**
 * 1 when the request names the workflow or says one of its own phrases, otherwise 0. A name inside another sentence ("my
 * weekly review went well") is no order: it needs a word like "run", the word "workflow", or to be the whole line.
 */
export function scoreWorkflow(prompt: string, item: WorkflowPackManifest): number {
  const text = flat(prompt);
  if (!text) return 0;
  const short = bare(prompt);
  for (const phrase of phrasesOf(item)) {
    if (phrase.includes("{")) continue;
    const own = flat(phrase);
    if (own.length >= 4 && (own === text || (short.length >= 4 && bare(phrase) === short)))
      return 1;
  }
  const lower = routable(prompt).toLowerCase();
  if (opensWithQuestion(prompt)) return 0;
  if (lower.includes(item.id.toLowerCase())) return 1;
  const order = RUN_WORD.test(text) || /\bworkflows?\b/.test(text);
  const slugs = [item.id, ...(item.aliases ?? [])].flatMap(slugKeys);
  for (const slug of slugs) if (slug.includes("-") && hasSlug(lower, slug)) return 1;
  const names = [flat(item.name), ...slugs.map((slug) => slug.replace(/[-_]+/g, " "))].filter(
    (name) => name.length >= 4,
  );
  for (const name of names) {
    if (short === bare(name) && short.length >= 4) return 1;
    if (order && hasSlug(text, name)) return 1;
  }
  return 0;
}

function scoredMatches(
  prompt: string,
  workflows: WorkflowPackManifest[],
): { item: WorkflowPackManifest; score: number }[] {
  const candidates = candidateWorkflows(prompt, workflows);
  lastScored = candidates.length;
  const scored: { item: WorkflowPackManifest; score: number }[] = [];
  for (const item of candidates) {
    if (!item.enabled) continue;
    const score = scoreWorkflow(prompt, item);
    if (!score) continue;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function firstMention(prompt: string, item: WorkflowPackManifest): number {
  const text = prompt.toLowerCase();
  const keys = [item.name.toLowerCase(), idTail(item.id), ...slugKeys(item.id)];
  let best = Number.POSITIVE_INFINITY;
  for (const key of keys) {
    if (key.length < 4) continue;
    const index = text.indexOf(key);
    if (index >= 0 && index < best) best = index;
  }
  return best;
}

function uniqueTake(
  scored: { item: WorkflowPackManifest; score: number }[],
  limit: number,
  prompt: string,
): WorkflowPackManifest[] {
  const ordered = [...scored].sort((a, b) => {
    if (a.score !== b.score && (a.score === 1 || b.score === 1)) return b.score - a.score;
    return firstMention(prompt, a.item) - firstMention(prompt, b.item);
  });
  const picked: WorkflowPackManifest[] = [];
  const used = new Set<string>();
  for (const entry of ordered) {
    if (picked.length >= limit) break;
    if (used.has(entry.item.id)) continue;
    picked.push(entry.item);
    used.add(entry.item.id);
  }
  return picked;
}

export function wantsParallelWorkflows(prompt: string): boolean {
  prompt = routable(prompt);
  return PARALLEL.test(prompt);
}

/**
 * One, sequential, or several matching workflows. Named packs (score 1) all
 * run up to `limit`. A chained prompt ("then" / "also") or an explicit
 * parallel ask ("at once") takes complementary matches. Implicit multi uses
 * considerCollaboration(). Ordinary chat still returns [].
 */
export function chooseWorkflows(
  prompt: string,
  workflows: WorkflowPackManifest[],
  options: { limit?: number } = {},
): WorkflowPackManifest[] {
  const limit = Math.max(1, options.limit ?? MAX_SEQUENCE);
  // The owner's own words are compared with a name or a phrase; the English words added for the chaining come after.
  const scored = scoredMatches(prompt, workflows);
  prompt = routable(prompt);
  if (!scored.length) return [];
  const named = scored.filter((entry) => entry.score === 1);
  if (named.length >= 2) return uniqueTake(named, limit, prompt);
  if (SEQUENCE.test(prompt) || PARALLEL.test(prompt)) {
    return uniqueTake(scored, limit, prompt);
  }
  const collab = considerCollaboration(prompt);
  if (collab.warranted && scored.length > 1) {
    return uniqueTake(scored, Math.min(limit, Math.max(2, collab.count)), prompt);
  }
  return [scored[0]!.item];
}

export function describeWorkflowValue(value: unknown): string {
  if (value === null || value === undefined) return "(no output)";
  if (typeof value === "string") return value.slice(0, 4000);
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
}

const readsOnly = (item: WorkflowPackManifest): boolean =>
  item.risk === "safe" && flattenSteps(item.steps).every((step) => step.risk === "safe");

/** What the turn is told: each step with what it really did, never a step that did nothing as one that ran. */
function chatValue(result: WorkflowRunResult): unknown {
  return {
    summary: result.summary,
    steps: (result.steps ?? [])
      .filter((step) => step.kind !== "note" && step.kind !== "stop")
      .map((step) => ({
        step: step.label,
        state: step.state,
        ...(step.value !== undefined ? { result: step.value } : { detail: step.detail }),
      })),
  };
}

async function invokeOne(item: WorkflowPackManifest, prompt: string): Promise<WorkflowChatRun> {
  turnMark("workflow", "invoke");
  const base = { id: item.id, name: item.name, untrusted: true as const };
  try {
    const result = runHost
      ? await runHost(item.id, prompt)
      : await runWorkflowPack(item.id, {
          dryRun: readsOnly(item),
          prompt,
          trigger: { kind: "chat" },
        });
    const ok = Boolean(result?.ok);
    turnDone("workflow", "invoke", ok ? "ok" : "failed");
    if (result.needsInput?.length)
      return {
        ...base,
        ok: false,
        detail: String(result.error ?? "it needs more to start"),
        value: null,
        asks: `For ${item.name}, what is the ${result.needsInput.map((input) => input.label.toLowerCase()).join(" and the ")}?`,
      };
    const failed = result.steps?.find((step) => !step.ok);
    return {
      ...base,
      ok,
      detail: ok
        ? result.summary || `${result.steps.length} step(s)`
        : String(result.error || failed?.detail || "workflow failed"),
      value: chatValue(result),
      ...(result.private ? { private: true } : {}),
    };
  } catch (error) {
    turnDone("workflow", "invoke", "threw");
    return {
      ...base,
      ok: false,
      detail: String((error as Error)?.message ?? error),
      value: null,
    };
  }
}

/** The reading workflow a request without a name means, by the one ranking of every kind. */
async function nearestWorkflow(
  prompt: string,
  workflows: WorkflowPackManifest[],
): Promise<WorkflowPackManifest | null> {
  const pool = workflows.filter((item) => item.enabled && readsOnly(item));
  if (!pool.length || !candidateWorkflows(prompt, pool).length) return null;
  const { chooseCapability } = await import("./capability-choice");
  const best = chooseCapability(
    prompt,
    pool.map(({ inputs: _inputs, steps: _steps, triggers: _triggers, ...item }) => ({
      ...item,
      tree: "workflows" as const,
    })),
  )[0];
  return pool.find((item) => item.id === best?.id) ?? null;
}

/** `readOnly`: the words are not the owner's (a message, a page), so a workflow that changes something is not looked at. */
export async function routeWorkflows(
  prompt: string,
  { readOnly = false }: { readOnly?: boolean } = {},
): Promise<WorkflowChatRun[]> {
  if (saysNotTo(prompt)) return [];
  turnMark("workflow", "list");
  let workflows: WorkflowPackManifest[];
  try {
    workflows = listHost ? await listHost() : await listWorkflowPacks();
    if (readOnly) workflows = workflows.filter(readsOnly);
    const banned = notToRun(prompt);
    workflows = workflows.filter((item) => !banned(item));
  } catch {
    turnDone("workflow", "list", "failed");
    return [];
  }
  turnDone("workflow", "list", `${workflows.length} workflow(s)`);
  let chosen = chooseWorkflows(prompt, workflows, { limit: MAX_SEQUENCE });
  if (!chosen.length) {
    const near = await nearestWorkflow(prompt, workflows).catch(() => null);
    if (near) chosen = [near];
  }
  if (!chosen.length) return [];
  if (wantsParallelWorkflows(prompt) && chosen.length > 1) {
    return Promise.all(chosen.map((item) => invokeOne(item, prompt)));
  }
  const runs: WorkflowChatRun[] = [];
  for (const item of chosen) {
    const last = runs[runs.length - 1];
    const chained =
      last && !last.private
        ? `${prompt}\n\nPrevious workflow output:\n${describeWorkflowValue(last.value)}`
        : prompt;
    runs.push(await invokeOne(item, chained));
  }
  return runs;
}
