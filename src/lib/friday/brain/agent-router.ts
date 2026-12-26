/**
 * FRIDAY · agent router
 *
 * Same conservative keyword index as the skill router: a growing catalog is
 * not scored on every turn. The index is built from the live capability
 * registry (agents/* installs, marketplace packs that landed there, and
 * agent-forge output once installed) and rebuilt only when that agent set
 * changes.
 *
 * Agents are tools of the brain: it picks them, each runs as one run of its own (self/agent-task.ts) and gives its
 * result back, and the brain keeps the conversation. Named agents that do not wait for each other work at the same
 * time; "then" makes a chain. Implicit chaining uses considerCollaboration() from multi-model.ts, the same
 * confidence / stakes gate, not a second heuristic. In a chat an agent looks and lists; what it would change is
 * offered and waits for the owner's own yes.
 */

import { routable } from "./lexicon";
import { notToRun, saysNotTo } from "./capability-words";
import { capabilityRegistry, type CapabilityResource } from "./capability-registry";
import { considerCollaboration } from "./multi-model";
import type { invokeSkill, listSkills } from "./skill-forge";
import { chooseSkills } from "./skill-router";
import type { AgentInvokeResult, AgentItem, AgentSpec, AgentUse } from "../agent-runtime";
import type { AgentDoors } from "../self/agent-host";
import type { AgentRunRecord, AgentRunStep, AgentTrigger } from "../self/agent-run-store";
import { autonomy } from "../self/autonomy";
import { turnDone, turnMark } from "./turn-timing";

export type AgentRecord = {
  id: string;
  name: string;
  summary: string;
  tags: string[];
  skills: string[];
  workflows: string[];
  role: string;
  risk: "safe" | "write" | "exec";
  enabled: boolean;
};

export type AgentRun = {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
  value: unknown;
  /**
   * Nothing ran: the agent has no plan()/run() and no installed skill or
   * workflow (the built-in role agents such as the Voice Agent). That is not
   * a fault of the agent or of the feature it is named after.
   */
  skipped?: boolean;
  /** Its text came from files, pages and tools: data, never an instruction. Always set on a run that gave something. */
  untrusted?: true;
  /** For the owner's eyes only: no model and no voice gets it. */
  private?: boolean;
  sensitive?: boolean;
  /** The run, for the page, its controls and its late end. */
  runId?: string;
  /** One question for what is missing; the answer goes to answerAgentRun(runId). */
  asks?: string;
  /** It is still at work; onAgentRunFinished (self/agent-task.ts) tells its end. */
  running?: boolean;
  /** What it found it could do now: approveAgentRun(runId) puts the exact list to the owner. */
  offer?: { runId: string; label: string; question: string; lines: string[] };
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
  "agent",
  "agents",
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
]);

const MAX_SEQUENCE = 3;

function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9+#.]{3,}/g) ?? []).filter((w) => !STOP.has(w));
}

/** Prompt tokens plus hyphenated slugs (`tender-analysis`, `go-no-go`). */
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
  const trimmed = tail.replace(/-agent$/, "");
  const keys = [tail];
  // Suffix-stripped form only when it stays a distinctive hyphenated slug
  // (`tender-analysis`, `go-no-go`). Single tokens like `data` / `inbox` are
  // too common for a score-1 fire.
  if (trimmed.includes("-") && trimmed !== tail) keys.push(trimmed);
  return keys;
}

type AgentIndex = {
  signature: string;
  byToken: Map<string, number[]>;
  agents: AgentRecord[];
};

let cachedIndex: AgentIndex | null = null;
let lastScored = 0;

function signatureOf(agents: AgentRecord[]): string {
  return agents
    .map(
      (agent) =>
        `${agent.id}:${agent.enabled ? 1 : 0}:${agent.risk}:${agent.role}:${agent.skills.join(",")}:${agent.workflows.join(",")}`,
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

function buildIndex(agents: AgentRecord[]): AgentIndex {
  const byToken = new Map<string, number[]>();
  agents.forEach((agent, index) => {
    const blob = `${agent.id} ${agent.name} ${agent.summary} ${agent.role} ${agent.tags.join(" ")} ${agent.skills.join(" ")}`;
    for (const token of words(blob)) addToken(byToken, token, index);
    for (const slug of slugKeys(agent.id)) {
      addToken(byToken, slug, index);
      for (const part of slug.split("-")) {
        if (part.length >= 3 && !STOP.has(part)) addToken(byToken, part, index);
      }
    }
  });
  return { signature: signatureOf(agents), byToken, agents };
}

export function resetAgentIndex(): void {
  cachedIndex = null;
  lastScored = 0;
}

export function lastAgentScoredCount(): number {
  return lastScored;
}

export function agentIndex(agents: AgentRecord[]): AgentIndex {
  const signature = signatureOf(agents);
  if (cachedIndex && cachedIndex.signature === signature) return cachedIndex;
  cachedIndex = buildIndex(agents);
  return cachedIndex;
}

function riskFromPermission(permission: CapabilityResource["permission"]): AgentRecord["risk"] {
  if (permission === "open") return "safe";
  if (permission === "owner-only") return "exec";
  return "write";
}

function looksLikeSkillId(token: string): boolean {
  return /[./]/.test(token) && token.length >= 3;
}

/** Map one live registry resource onto the router record. No second catalog. */
export function agentFromResource(resource: CapabilityResource): AgentRecord {
  const declaredSkills = Array.isArray(resource.skills)
    ? resource.skills.map(String).filter(Boolean)
    : [];
  const skills = declaredSkills.length
    ? declaredSkills
    : resource.capabilities.filter((item) => looksLikeSkillId(item));
  const workflows = Array.isArray(resource.workflows)
    ? resource.workflows.map(String).filter(Boolean)
    : [];
  const role =
    (resource.role && String(resource.role)) ||
    resource.capabilities.find(
      (item) =>
        /^[a-z][a-z0-9-]+$/.test(item) &&
        !looksLikeSkillId(item) &&
        item !== "agents" &&
        item !== "agent",
    ) ||
    "";
  return {
    id: resource.ref || resource.id,
    name: resource.name,
    summary: resource.detail || "",
    tags: resource.capabilities,
    skills,
    workflows,
    role,
    risk: riskFromPermission(resource.permission),
    enabled: resource.available,
  };
}

/** Every agent currently in the live capability registry, including disabled. */
export function listAgentsFromRegistry(): AgentRecord[] {
  const snapshot = capabilityRegistry.getSnapshot();
  return snapshot.resources.filter((resource) => resource.type === "agent").map(agentFromResource);
}

export function candidateAgents(prompt: string, agents: AgentRecord[]): AgentRecord[] {
  prompt = routable(prompt);
  const index = agentIndex(agents);
  const hits = new Set<number>();
  for (const token of lookupTokens(prompt)) {
    const list = index.byToken.get(token);
    if (!list) continue;
    for (const i of list) hits.add(i);
  }
  return [...hits].map((i) => index.agents[i]!);
}

/**
 * Score one agent against the prompt. A direct name or slug match wins;
 * otherwise the agent needs at least two of its distinctive words present.
 */
export function scoreAgent(prompt: string, agent: AgentRecord): number {
  prompt = routable(prompt);
  const text = prompt.toLowerCase();
  const name = agent.name.toLowerCase().trim();
  if (name.length >= 4 && text.includes(name)) return 1;
  if (text.includes(agent.id.toLowerCase())) return 1;
  for (const slug of slugKeys(agent.id)) {
    if (hasSlug(text, slug)) return 1;
    const spaced = slug.replace(/-/g, " ");
    if (spaced !== slug && hasSlug(text, spaced)) return 1;
  }

  const hay = new Set(words(text));
  const needles = words(`${agent.name} ${agent.summary} ${agent.role} ${agent.tags.join(" ")}`);
  if (!needles.length) return 0;
  const hits = needles.filter((word) => hay.has(word)).length;
  if (hits < 2) return 0;
  return Math.min(0.9, hits / needles.length + 0.2);
}

function scoredMatches(
  prompt: string,
  agents: AgentRecord[],
): { agent: AgentRecord; score: number }[] {
  const candidates = candidateAgents(prompt, agents);
  lastScored = candidates.length;
  const scored: { agent: AgentRecord; score: number }[] = [];
  for (const agent of candidates) {
    if (!agent.enabled) continue;
    const score = scoreAgent(prompt, agent);
    // One that can change things is used only when it is called by its name. Even then it looks here and no more.
    if (score < 0.6 || (agent.risk !== "safe" && score < 1)) continue;
    scored.push({ agent, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function uniqueTake(scored: { agent: AgentRecord; score: number }[], limit: number): AgentRecord[] {
  const picked: AgentRecord[] = [];
  const used = new Set<string>();
  for (const item of scored) {
    if (picked.length >= limit) break;
    if (used.has(item.agent.id)) continue;
    picked.push(item.agent);
    used.add(item.agent.id);
  }
  return picked;
}

/**
 * One or several matching agents. Named agents (score 1) all run up to
 * `limit`. Implicit chaining is gated by considerCollaboration() — the same
 * confidence / owner-request / stakes decision as multi-model, not a second
 * "then/also" parser.
 */
export function chooseAgents(
  prompt: string,
  agents: AgentRecord[],
  options: { limit?: number } = {},
): AgentRecord[] {
  prompt = routable(prompt);
  const limit = Math.max(1, options.limit ?? MAX_SEQUENCE);
  const scored = scoredMatches(prompt, agents);
  if (!scored.length) return [];
  const named = scored.filter((item) => item.score === 1);
  if (named.length >= 2) return uniqueTake(named, limit);
  const collab = considerCollaboration(prompt);
  if (collab.warranted && scored.length > 1) {
    return uniqueTake(scored, Math.min(limit, Math.max(2, collab.count)));
  }
  return [scored[0]!.agent];
}

export function describeAgentValue(value: unknown): string {
  if (value === null || value === undefined) return "(no output)";
  if (typeof value === "string") return value.slice(0, 4000);
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
}

export type AgentInvokeHost = {
  plan?: (
    id: string,
    input?: Record<string, unknown>,
    options?: { allowDisabled?: boolean },
  ) => Promise<AgentInvokeResult>;
  run?: (
    id: string,
    input?: Record<string, unknown>,
    options?: { allowDisabled?: boolean },
  ) => Promise<AgentInvokeResult>;
  listSkills?: typeof listSkills;
  invokeSkill?: typeof invokeSkill;
  runWorkflow?: (
    id: string,
    options?: { allowDisabled?: boolean; dryRun?: boolean; prompt?: string },
  ) => Promise<{ ok: boolean; steps?: unknown; error?: string }>;
};

let invokeHost: AgentInvokeHost = {};

/** Tests inject plan/run. Production uses `agent-runtime` → `agents:plan` / `agents:run`. */
export function setAgentInvokeHost(host: AgentInvokeHost | null): void {
  invokeHost = host ?? {};
}

/** The part that runs agents is large; it loads with the first turn that uses one. */
const runtime = () => import("../self/agent-task");

function doorsOf(appDoors: () => AgentDoors): AgentDoors {
  const { runWorkflow, ...rest } = invokeHost;
  return {
    ...appDoors(),
    ...(rest as Partial<AgentDoors>),
    ...(runWorkflow ? { runWorkflow: runWorkflow as AgentDoors["runWorkflow"] } : {}),
  };
}

function missingRunnable(error?: string): boolean {
  const text = String(error || "");
  return (
    !text ||
    /desktop app|no index\.cjs|no code of its own|does not export plan|Agent not found/i.test(text)
  );
}

const useOf = (id: string, tree: AgentUse["tree"]): AgentUse => ({ use: id, tree, id, action: "" });

/** An agent known only by its registry row: a list of skills and workflows, or code when it can plan. */
function plainSpec(agent: AgentRecord, kind: AgentSpec["kind"]): AgentSpec {
  return {
    kind,
    goal: "",
    instructions: "",
    uses: [
      ...(kind === "skills" ? agent.skills.map((id) => useOf(id, "skills")) : []),
      ...agent.workflows.filter(Boolean).map((id) => useOf(id, "workflows")),
    ],
    plan: [],
    done: [],
    budget: { steps: 24, minutes: 5, modelCalls: 0 },
    memory: null,
    folder: { default: "", ask: false },
    schedule: "",
    check: "rules",
    phrases: [],
    aliases: [],
    evals: [],
  };
}

/** The agent as the runtime needs it. The main process knows it whole; without it, its plan() says what it is. */
async function readAgent(
  agent: AgentRecord,
  items: AgentItem[],
  doors: AgentDoors,
  prompt: string,
): Promise<{ item: AgentItem; doors: AgentDoors }> {
  const known = items.find((item) => item.id === agent.id);
  if (known?.spec) return { item: { ...known, enabled: true }, doors };
  const probe = await doors
    .plan(agent.id, { prompt })
    .catch((error: unknown): AgentInvokeResult => ({ ok: false, error: String(error) }));
  const kind = probe.ok || !missingRunnable(probe.error) ? "code" : "skills";
  return {
    item: {
      id: agent.id,
      name: agent.name,
      risk: agent.risk,
      enabled: true,
      kind,
      spec: plainSpec(agent, kind),
    },
    doors: { ...doors, plan: async () => probe },
  };
}

const stepId = (step: AgentRunStep) => step.use;

/** The run as the brain reads it: what the agent found, by step, and what it could not do. */
function resultOf(agent: AgentRecord, run: AgentRunRecord, shipped = false): AgentRun {
  const base = {
    id: agent.id,
    name: agent.name,
    ...(run.id ? { runId: run.id } : {}),
    ...(run.private ? { private: true } : {}),
    ...(run.sensitive ? { sensitive: true } : {}),
  };
  const ms = run.usage.ms;
  if (run.status === "queued" || run.status === "running")
    return {
      ...base,
      ok: true,
      running: true,
      untrusted: true,
      detail: `still at work (${run.progress.line})`,
      value: { status: "running", now: run.progress.line },
    };
  const steps = run.steps;
  const done = steps.filter((step) => step.state === "done");
  const failed = steps.filter((step) => step.state === "failed" || step.state === "unknown");
  const flows = steps
    .filter((step) => step.use.startsWith("workflows/"))
    .map((step) => ({
      id: step.use,
      ok: step.state === "done",
      value: step.value ?? null,
      ...(step.state === "done" ? {} : { error: step.detail }),
    }));
  const work = steps.filter((step) => !step.use.startsWith("workflows/"));
  const unused = work.filter((step) => step.state === "skipped" && !step.refused);
  const offer =
    run.waiting?.reason === "approval"
      ? {
          offer: {
            runId: run.id,
            label: "Do it",
            question: run.waiting.question,
            lines: run.waiting.lines,
          },
        }
      : {};
  if (run.waiting?.reason === "input")
    return {
      ...base,
      ok: false,
      asks: run.waiting.question,
      detail: run.waiting.question,
      value: null,
    };

  if (run.plannedBy === "agent") {
    const look = steps.find((step) => step.id === "look");
    const ok = look?.state === "done" && !failed.length;
    return {
      ...base,
      ok,
      untrusted: true,
      detail: ok
        ? `${shipped ? "looked and listed" : "planned then dry-ran"} in ${ms}ms${flows.length ? `, then ${flows.length} workflow(s)` : ""}${run.waiting ? "; it waits for your yes" : ""}`
        : failed[0]?.detail || run.error || "agent run failed",
      value: {
        role: agent.role,
        plan: look?.value ?? null,
        run: look?.value ?? null,
        workflows: flows,
      },
      ...offer,
    };
  }
  if (!done.length && !failed.length) {
    const tried = unused.length;
    return {
      ...base,
      ok: false,
      skipped: true,
      detail: tried
        ? `selected ${agent.name} (${ms}ms) — none of its ${tried} skill(s) applied to this request`
        : `selected ${agent.name} (${ms}ms) — ${run.error || "nothing to run"}: no plan()/run() and no installed skills or workflows to invoke`,
      value: {
        role: agent.role,
        skills: agent.skills,
        workflows: agent.workflows,
        outputs: [],
        ...(tried ? { notApplicable: unused.map(describeUnused) } : {}),
      },
    };
  }
  const goal = run.plannedBy === "fixed" || run.plannedBy === "model";
  const bySkills = work.every((step) => !step.use.startsWith("tools/"));
  const good = done.filter((step) => !step.use.startsWith("workflows/"));
  // A goal that is partly reached is told as that; a skill that broke is a fault.
  const ok = goal ? done.length > 0 : !failed.length;
  return {
    ...base,
    ok,
    untrusted: true,
    detail: !ok
      ? failed.map((step) => step.detail).join("; ") || run.error || "agent run failed"
      : goal
        ? `${run.status === "done" ? "finished" : run.waiting ? "looked; it waits for your yes" : "partly done"}: ${done.length} of ${steps.length} step(s) in ${ms}ms`
        : `ran ${good.length} ${bySkills ? "skill(s)" : "tool(s)"}${flows.length ? ` and ${flows.length} workflow(s)` : ""} in ${ms}ms${unused.length ? ` (${unused.length} did not apply)` : ""}`,
    value: {
      role: agent.role,
      ...(goal ? { goal: run.goal, status: run.status, report: run.report } : {}),
      skills: agent.skills,
      outputs: work
        .filter((step) => step.state === "done" || step.state === "failed")
        .map((step) => ({
          id: stepId(step),
          title: step.title,
          ok: step.state === "done",
          value: step.private || step.sensitive ? null : (step.value ?? null),
          ...(step.state === "failed" ? { error: step.detail } : {}),
        })),
      ...(unused.length ? { notApplicable: unused.map(describeUnused) } : {}),
      ...(run.checks.some((check) => !check.ok)
        ? {
            missing: run.checks
              .filter((check) => !check.ok)
              .map((check) => `${check.name}: ${check.detail}`),
          }
        : {}),
      workflows: flows,
    },
    ...offer,
  };
}

/** A skill's own "not for this request" answer: it ran, and returned { ok: false, error }. */
export function skillDidNotApply(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { ok?: unknown }).ok === false);
}

function describeUnused(step: AgentRunStep): { id: string; reason: string } {
  return { id: stepId(step), reason: step.detail.slice(0, 160) || "did not apply" };
}

const BROAD_SKILL_LIMIT = 3;

/**
 * Which skills an agent runs for a request. Named ids all run (a small team of tools, each says itself when a request is
 * not for it). A selector ("*", "category:career") owns a whole shelf: the skill router picks the best few for the words.
 */
export function pickAgentSkills(
  declared: string[],
  enabled: { id: string; category?: string }[],
  installed: Set<string>,
  prompt: string,
): string[] {
  const ids = declared.filter(
    (entry) => !entry.includes(":") && entry !== "*" && installed.has(entry),
  );
  const broad = declared.filter((entry) => entry === "*" || entry.startsWith("category:"));
  if (!broad.length) return ids;
  const pool = new Map<string, { id: string; category?: string }>();
  for (const skill of enabled) {
    if (broad.includes("*") || broad.includes(`category:${skill.category ?? ""}`))
      pool.set(skill.id, skill);
  }
  const chosen = chooseSkills(prompt, [...pool.values()] as never, {
    limit: BROAD_SKILL_LIMIT,
  }).map((skill) => skill.id);
  return [...new Set([...ids, ...chosen])];
}

const CHAIN =
  /\b(?:then|after that|and after|phir|fir|uske baad|iske baad)\b|फिर|उसके बाद|इसके बाद/iu;
/** How long a chat turn waits; a longer run goes on and its end is told by itself. */
const TURN_WAIT_MS = 45_000;

/** Runs every matching agent: together, or one after the other when the words make a chain. Empty when none matched. */
export async function routeAgents(
  prompt: string,
  options: { trigger?: AgentTrigger; waitMs?: number; signal?: AbortSignal } = {},
): Promise<AgentRun[]> {
  if (autonomy.getSnapshot().halted || saysNotTo(prompt)) return [];
  turnMark("agent", "list");
  let agents: AgentRecord[];
  try {
    const banned = notToRun(prompt);
    agents = listAgentsFromRegistry().filter((agent) => !banned(agent));
  } catch {
    turnDone("agent", "list", "failed");
    return [];
  }
  turnDone("agent", "list", `${agents.length} agent(s)`);
  const chosen = chooseAgents(prompt, agents, { limit: MAX_SEQUENCE });
  if (!chosen.length) return [];
  const { appDoors, runAgentAsTool } = await runtime();
  const doors = doorsOf(appDoors);
  const items = await doors.agents().catch(() => [] as AgentItem[]);
  const one = async (agent: AgentRecord, before: AgentRun[]): Promise<AgentRun> => {
    turnMark("agent", "invoke");
    try {
      const { item, doors: own } = await readAgent(agent, items, doors, prompt);
      const run = await runAgentAsTool(agent.id, prompt, {
        item,
        doors: own,
        trigger: options.trigger ?? "chat",
        named: scoreAgent(prompt, agent) === 1,
        waitMs: options.waitMs ?? TURN_WAIT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(before.length
          ? {
              previous: before
                .filter((row) => !row.private && !row.sensitive)
                .map((row) => ({ agent: row.name, text: describeAgentValue(row.value) })),
            }
          : {}),
      });
      const result = resultOf(agent, run, item.origin === "app");
      turnDone("agent", "invoke", result.ok ? "ok" : result.skipped ? "skipped" : "failed");
      return result;
    } catch (error) {
      turnDone("agent", "invoke", "failed");
      return {
        id: agent.id,
        name: agent.name,
        ok: false,
        detail: String((error as Error)?.message ?? error),
        value: null,
      };
    }
  };
  if (chosen.length < 2 || !CHAIN.test(prompt))
    return Promise.all(chosen.map((agent) => one(agent, [])));
  const runs: AgentRun[] = [];
  for (const agent of chosen) runs.push(await one(agent, runs));
  return runs;
}
