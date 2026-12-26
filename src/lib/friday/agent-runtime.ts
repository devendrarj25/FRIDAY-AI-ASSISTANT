/**
 * Renderer bridge for agents (list, look, run, undo).
 *
 * plan() only looks. run() defaults to `dryRun: true`. With `dryRun: false` the main process looks again, shows the
 * owner the exact list, and acts on that list alone; nothing the page says stands for his yes.
 */
import { desktopApi, isDesktopApp, safeCall, type AgentCallOptions } from "./desktop";

export type AgentUse = {
  use: string;
  tree: "tools" | "skills" | "modules" | "workflows" | "agents";
  id: string;
  action: string;
};

export type AgentPlanStep = {
  id: string;
  use: string;
  title: string;
  args: Record<string, unknown>;
  after: string[];
  if?: Record<string, unknown>;
  /** Words of the request that call for this step, or rule it out; none means always. */
  when: string[];
  unless: string[];
  optional?: boolean;
};

export type AgentDoneCheck =
  | { type: "ok"; step: string }
  | { type: "has"; step: string; path?: string; min: number }
  | { type: "max"; step: string; path?: string; max: number }
  | { type: "says"; text: string };

export type AgentEval = {
  name: string;
  prompt: string;
  /** What each thing the agent uses answers in this example: "<use>" or "<use>@<step id>". */
  answers: Record<string, { ok?: boolean; value?: unknown; error?: string }>;
  expect: { status?: string; uses: string[]; never: string[]; says: string[] };
};

/** An agent's manifest as electron/agent-spec.cjs reads it. */
export type AgentSpec = {
  kind: "goal" | "code" | "skills";
  goal: string;
  instructions: string;
  uses: AgentUse[];
  plan: AgentPlanStep[];
  done: AgentDoneCheck[];
  budget: { steps: number; minutes: number; modelCalls: number };
  memory: { namespace: string; keep: number } | null;
  folder: { default: string; ask: boolean };
  schedule: string;
  check: "rules" | "model";
  phrases: string[];
  aliases: string[];
  evals: AgentEval[];
};

export type AgentItem = {
  id: string;
  name: string;
  summary?: string;
  category?: string;
  risk: "safe" | "write" | "exec";
  enabled: boolean;
  origin?: string;
  approvalPrompt?: string;
  inputs?: string[];
  kind?: AgentSpec["kind"];
  spec?: AgentSpec;
  specErrors?: string[];
  runnable?: boolean;
};

export type AgentInvokeResult = {
  ok: boolean;
  id?: string;
  value?: unknown;
  error?: string;
  ms?: number;
  /** What a plan found, as one hash: a run bound to it refuses when the list is another one. */
  planHash?: string;
  changed?: boolean;
  denied?: boolean;
  timedOut?: boolean;
  halted?: boolean;
  nothing?: boolean;
  partial?: boolean;
};

type Api = {
  listAgents?: () => Promise<{ ok?: boolean; agents?: unknown[] }>;
  planAgent?: AgentCall;
  runAgent?: AgentCall;
  recordAgentRun?: (row: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  undoAgentRun?: (id: string) => Promise<{ ok: boolean; restored?: number; error?: string }>;
};
type AgentCall = (
  id: string,
  input?: Record<string, unknown>,
  options?: AgentCallOptions,
) => Promise<AgentInvokeResult>;

const api = () => desktopApi() as unknown as Api | null;

const DESKTOP_ONLY = "This change needs the FRIDAY desktop app.";
const NO_ANSWER = "The agent did not answer in time.";
/** A look at a large folder reads every byte of files that may be the same. */
const PLAN_WAIT_MS = 70_000;

export async function listAgents(): Promise<{ ok: boolean; agents: unknown[] }> {
  if (!isDesktopApp()) return { ok: false, agents: [] };
  const result = await safeCall<{ ok?: boolean; agents?: unknown[] } | null>(
    "agents:list",
    () => api()?.listAgents?.() ?? null,
    { fallback: null },
  );
  return { ok: Boolean(result?.ok), agents: result?.agents ?? [] };
}

/** Every agent on this PC with its spec, the ones that are off included. */
export async function agentItems(): Promise<AgentItem[]> {
  return (await listAgents()).agents as AgentItem[];
}

let calls = 0;

async function call(
  method: "planAgent" | "runAgent",
  id: string,
  input: Record<string, unknown>,
  options: AgentCallOptions,
  timeoutMs: number,
): Promise<AgentInvokeResult> {
  if (!isDesktopApp()) return { ok: false, error: DESKTOP_ONLY };
  const bridge = api()?.[method];
  if (!bridge) return { ok: false, error: DESKTOP_ONLY };
  calls += 1;
  // Each call has a key of its own: two looks of one agent at two folders are two calls.
  const result = await safeCall<AgentInvokeResult | null>(
    `agents:${method === "planAgent" ? "plan" : "run"}:${id}:${calls}`,
    () => bridge(id, input, options),
    { fallback: null, timeoutMs },
  );
  return result ?? { ok: false, error: NO_ANSWER, timedOut: true };
}

export const planAgent = (
  id: string,
  input: Record<string, unknown> = {},
  options: AgentCallOptions = {},
): Promise<AgentInvokeResult> => call("planAgent", id, input, options, PLAN_WAIT_MS);

export const runAgent = (
  id: string,
  input: Record<string, unknown> = {},
  options: AgentCallOptions = {},
): Promise<AgentInvokeResult> => call("runAgent", id, { dryRun: true, ...input }, options, 0);

export async function recordAgentRun(row: Record<string, unknown>): Promise<void> {
  if (!isDesktopApp()) return;
  await safeCall("agents:record", () => api()?.recordAgentRun?.(row), { fallback: null });
}

export async function undoAgentRun(
  undoId: string,
): Promise<{ ok: boolean; restored?: number; error?: string }> {
  if (!isDesktopApp()) return { ok: false, error: DESKTOP_ONLY };
  return (
    (await safeCall("agents:undo", () => api()?.undoAgentRun?.(undoId), {
      fallback: null,
      timeoutMs: 0,
    })) ?? { ok: false, error: NO_ANSWER }
  );
}
