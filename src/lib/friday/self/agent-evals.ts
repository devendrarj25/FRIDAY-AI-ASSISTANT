/**
 * FRIDAY · an agent against its own examples
 *
 * A manifest may carry examples: a request, what each tool answers in that case, and how the run should end. They run
 * through the real run (plan, act, check, report) with those answers in place of the tools, so nothing on the PC is read
 * or changed and no model is needed. An agent that lets a model plan is held to the uses its example expects, which
 * still tries its allow-list, its limits, its checks and its report.
 */
import type { AgentEval, AgentSpec } from "../agent-runtime";
import {
  actPhase,
  checkPhase,
  planPhase,
  reportPhase,
  type AgentRunContext,
  type AgentRunHost,
  type AgentTool,
} from "./agent-run";
import type { AgentRunRecord } from "./agent-run-store";
import { readRequest } from "./agent-words";

export type AgentEvalResult = { name: string; ok: boolean; detail: string; status: string };

function exampleHost(spec: AgentSpec, example: AgentEval, used: string[]): AgentRunHost {
  const answered = Object.keys(example.answers).map((key) => key.split("@")[0]!);
  const tools = (): AgentTool[] => {
    const names = new Set<string>();
    for (const use of spec.uses) {
      if (use.action || use.tree !== "tools") names.add(use.use);
      else for (const key of answered) if (key.startsWith(`${use.id}#`)) names.add(key);
    }
    return [...names].map((use) => {
      const risk = (example.answers[use] as { risk?: unknown } | undefined)?.risk;
      return {
        use,
        name: use.split("/").pop()!.replace("#", " "),
        summary: "",
        risk: risk === "write" || risk === "exec" ? risk : "safe",
        problem: "",
      };
    });
  };
  return {
    tools: async () => tools(),
    checkArgs: (_tool, args) => ({ ok: true, args, missing: [], errors: [] }),
    call: async (step) => {
      used.push(step.use);
      const answer = example.answers[`${step.use}@${step.id}`] ?? example.answers[step.use];
      if (!answer) return { ok: false, error: `the example has no answer for ${step.use}` };
      return {
        ok: answer.ok !== false,
        value: answer.value,
        ...(answer.error ? { error: answer.error } : {}),
      };
    },
    approve: async () => ({ allowed: true }),
    suggest: async () => example.expect.uses.map((use) => ({ use, args: {} })),
    recall: () => [],
    halted: () => false,
    now: Date.now,
  };
}

/** Runs one example and says what is not as expected. */
export async function runAgentEval(
  spec: AgentSpec,
  example: AgentEval,
  agent: { id: string; name: string },
): Promise<AgentEvalResult> {
  const request = readRequest(example.prompt, [agent.name]);
  const used: string[] = [];
  const run: AgentRunRecord = {
    id: "eval",
    graphId: "",
    agentId: agent.id,
    agentName: agent.name,
    goal: request.text,
    trigger: "page",
    // An example that expects to wait stops at the owner's yes; every other one has it.
    mode: example.expect.status === "waiting" ? "look" : "act",
    status: "running",
    phase: "plan",
    input: { ...(spec.folder.default ? { folder: spec.folder.default } : {}), ...request.input },
    steps: [],
    plannedBy: "",
    rounds: 0,
    progress: { done: 0, total: 0, line: "" },
    checks: [],
    report: "",
    evidence: [],
    files: [],
    usage: { steps: 0, modelCalls: 0, ms: 0 },
    startedAt: Date.now(),
  };
  const context: AgentRunContext = {
    run,
    spec,
    space: agent.id,
    risk: "safe",
    host: exampleHost(spec, example, used),
    signal: new AbortController().signal,
    save: () => undefined,
  };
  await planPhase(context);
  if (!run.waiting && (await actPhase(context)) && (await checkPhase(context)))
    await reportPhase(context);
  if (run.waiting) run.status = "waiting";
  const wrong: string[] = [];
  const { status, uses, never, says } = example.expect;
  if (status && run.status !== status)
    wrong.push(`it ended ${run.status}, not ${status}${run.error ? ` (${run.error})` : ""}`);
  for (const use of uses) if (!used.includes(use)) wrong.push(`it did not use ${use}`);
  for (const use of never) if (used.includes(use)) wrong.push(`it used ${use}`);
  const told = `${run.report}\n${run.waiting?.lines.join("\n") ?? ""}`.toLowerCase();
  for (const word of says)
    if (!told.includes(word.toLowerCase())) wrong.push(`it does not say "${word}"`);
  return {
    name: example.name,
    ok: !wrong.length,
    detail: wrong.join("; ") || "as expected",
    status: run.status,
  };
}

/** Every example of an agent. An agent with code of its own is tried by its check in the main process instead. */
export async function runAgentEvals(
  spec: AgentSpec,
  agent: { id: string; name: string },
): Promise<{ ok: boolean; results: AgentEvalResult[] }> {
  const results: AgentEvalResult[] = [];
  if (spec.kind === "goal")
    for (const example of spec.evals) results.push(await runAgentEval(spec, example, agent));
  return { ok: results.every((result) => result.ok), results };
}
