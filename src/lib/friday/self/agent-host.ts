/**
 * FRIDAY · what an agent's run stands on in the app
 *
 * The allow-list of a manifest as real tools, skills, modules, workflows and agents, and the calls that run them. Every
 * call takes the way any other tool call takes (the main process, its gate, the run log); an agent has no door of its
 * own. What cannot run says why, so a plan never holds it.
 */
import { listWorkflowPacks, runWorkflowPack } from "../brain/workflow-forge";
import { invokeModulePack, listModulePacks } from "../brain/module-forge";
import { invokeSkill, listSkills, type SkillManifest } from "../brain/skill-forge";
import { pickAgentSkills } from "../brain/agent-router";
import { invokeToolPack, listToolPacks, type ToolPackManifest } from "../brain/tool-forge";
import {
  argsFor,
  chooseActions,
  environmentOf,
  needsNetwork,
  proposeAction,
  validateArgs,
  type ActionEntry,
} from "../brain/tool-router";
import { agentItems, planAgent, runAgent, type AgentItem, type AgentUse } from "../agent-runtime";
import { desktopApi } from "../desktop";
import { agentMemory } from "./agent-memory";
import { autonomy } from "./autonomy";
import type { AgentRunRecord } from "./agent-run-store";
import type { AgentCallResult, AgentRunHost, AgentSuggestion, AgentTool } from "./agent-run";

/** The doors of the app, one by one, so a test or another surface can put its own in. */
export type AgentDoors = {
  agents: () => Promise<AgentItem[]>;
  plan: typeof planAgent;
  run: typeof runAgent;
  listTools: () => Promise<ToolPackManifest[]>;
  invokeTool: typeof invokeToolPack;
  listSkills: () => Promise<SkillManifest[]>;
  invokeSkill: (id: string, input?: Record<string, unknown>) => Promise<unknown>;
  listModules: typeof listModulePacks;
  invokeModule: typeof invokeModulePack;
  listWorkflows: typeof listWorkflowPacks;
  runWorkflow: (
    id: string,
    options: { dryRun: boolean; prompt: string },
  ) => Promise<{ ok: boolean; steps?: unknown; error?: string; private?: boolean }>;
  approve?: AgentRunHost["approve"];
  model?: AgentRunHost["model"];
  /** Runs another agent for this one and gives its finished record. */
  child?: (
    agentId: string,
    goal: string,
    parent: AgentRunRecord,
    signal: AbortSignal,
  ) => Promise<AgentRunRecord>;
};

type PlanBridge = {
  approveWorkflowPlan?: (plan: unknown) => Promise<{
    ok: boolean;
    granted?: boolean;
    timedOut?: boolean;
    error?: string;
  }>;
};

const kindOfUse = (use: string) => {
  const tree = use.split("/")[0]!;
  return tree === "tools" || tree === "modules" || tree === "workflows"
    ? tree.slice(0, -1)
    : "skill";
};

/** One question by the main process for these exact changes; it then lets only them pass, once each. */
function appApproval(): AgentRunHost["approve"] {
  const bridge = desktopApi() as unknown as PlanBridge | null;
  const ask = bridge?.approveWorkflowPlan;
  if (!ask) return undefined;
  return async (run, steps) => {
    const answer = await ask({
      runId: run.id,
      id: run.agentId,
      name: run.agentName,
      changes: steps.map((step) => {
        const [id = "", action] = step.use.split("#");
        return {
          key: step.id,
          step: step.id,
          label: step.title,
          kind: kindOfUse(step.use),
          id,
          ...(action ? { action } : {}),
          risk: step.risk,
          args: step.sent ?? step.args,
          open: [],
        };
      }),
    });
    return {
      allowed: answer?.granted === true,
      ...(answer?.timedOut ? { timedOut: true } : {}),
      ...(answer?.error ? { reason: answer.error } : {}),
      ...(autonomy.getSnapshot().halted ? { halted: true } : {}),
    };
  };
}

/** One plain call: no tool, no chat row. It ends with the run's own stop. */
const appModel: AgentRunHost["model"] = async (prompt, { system, signal }) => {
  const { askFriday, canAsk } = await import("../ask");
  if (!canAsk() || signal.aborted) return null;
  const stopped = new Promise<null>((resolve) =>
    signal.addEventListener("abort", () => resolve(null), { once: true }),
  );
  return Promise.race([
    askFriday(prompt, { system, ephemeral: true, timeoutMs: 60_000 }).catch(() => null),
    stopped,
  ]);
};

/** The doors of the running app. */
export function appDoors(): AgentDoors {
  const approve = appApproval();
  return {
    agents: agentItems,
    plan: planAgent,
    run: runAgent,
    listTools: listToolPacks,
    invokeTool: invokeToolPack,
    listSkills,
    invokeSkill,
    listModules: listModulePacks,
    invokeModule: invokeModulePack,
    listWorkflows: listWorkflowPacks,
    runWorkflow: runWorkflowPack,
    ...(approve ? { approve } : {}),
    ...(appModel ? { model: appModel } : {}),
  };
}

/* -------------------------------------------------------------------- skills */

const isShelf = (entry: string) => entry === "*" || entry.startsWith("category:");
const tail = (id: string) => id.split("/").pop() ?? id;

const NOISE = new Set(
  "the and for with from this that what how can you please make give mera meri ka ki ke hai".split(
    " ",
  ),
);
const wordsOf = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []).filter((word) => !NOISE.has(word)),
  );

/** The skill of a shelf that shares the most words with the request, for an agent the owner named himself. */
function nearestSkill(prompt: string, skills: readonly SkillManifest[]): string | null {
  const said = wordsOf(prompt);
  let best: { id: string; hits: number } | null = null;
  for (const skill of skills) {
    const words = wordsOf(`${skill.name} ${skill.id} ${skill.summary}`);
    const hits = [...said].filter((word) => words.has(word)).length;
    if (hits > (best?.hits ?? 0)) best = { id: skill.id, hits };
  }
  return best?.id ?? null;
}

/* ---------------------------------------------------------------------- host */

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const riskOf = (value: unknown): AgentTool["risk"] =>
  value === "safe" || value === "write" ? value : "exec";

/** A skill or module that asks for the internet can send away what it is given. */
const online = (row: unknown): boolean => {
  const { permissions, network } = record(row);
  return (
    network === true ||
    (Array.isArray(permissions) &&
      permissions.some((name) => /^(?:network|net|internet|web|https?)\b/i.test(String(name))))
  );
};

/** A tool answer as a step's result; the honest "not on this PC" parts are kept. */
function readAnswer(raw: unknown): AgentCallResult {
  const answer = record(raw);
  if (!raw) return { ok: false, error: "it did not answer" };
  const env = environmentOf(raw);
  return {
    ok: answer["ok"] === true,
    value: answer["value"],
    ...(answer["error"] ? { error: String(answer["error"]) } : {}),
    ...(answer["private"] === true ? { private: true } : {}),
    ...(answer["sensitive"] === true ? { sensitive: true } : {}),
    ...(answer["timedOut"] === true ? { timedOut: true } : {}),
    ...(answer["denied"] === true ? { denied: true } : {}),
    ...(answer["halted"] === true ? { halted: true } : {}),
    ...(answer["changed"] === true ? { changed: true } : {}),
    ...(typeof answer["planHash"] === "string" ? { planHash: answer["planHash"] } : {}),
    ...(env.needsInstall ? { needsInstall: env.needsInstall } : {}),
    ...(env.offline ? { offline: true } : {}),
  };
}

export type AgentHostOptions = {
  item: AgentItem;
  doors: AgentDoors;
  /** The owner named this agent, so its nearest skill is tried where the router alone would pass. */
  named?: boolean;
};

export function agentHost({ item, doors, named }: AgentHostOptions): AgentRunHost {
  const packs = async () => doors.listTools().catch(() => [] as ToolPackManifest[]);
  const skillsNow = async () =>
    (await doors.listSkills().catch(() => [] as SkillManifest[])).filter(
      (skill) => skill.enabled !== false,
    );

  const toolRows = (pack: ToolPackManifest, use: AgentUse): AgentTool[] =>
    (pack.actions ?? [])
      .filter((action) => !use.action || action.name === use.action)
      // A whole toolkit means what is on in it; one action named outright is listed with why it cannot run.
      .filter((action) => use.action || (action.enabled && !action.sensitive))
      .map((action) => ({
        use: `${pack.id}#${action.name}`,
        name: `${pack.name} · ${action.name.replace(/_/g, " ")}`,
        summary: action.summary ?? pack.description,
        risk: riskOf(action.effectiveRisk ?? action.risk),
        params: action.params ?? null,
        problem: pack.changedOnDisk
          ? "was changed since its check"
          : pack.runnable === false
            ? "cannot run"
            : action.enabled
              ? ""
              : "is switched off in Tools",
        ...(action.sensitive ? { sensitive: true } : {}),
        ...((action as { private?: boolean }).private ? { private: true } : {}),
        ...(needsNetwork(action) ? { leaves: true } : {}),
      }));

  const tools: AgentRunHost["tools"] = async (uses) => {
    const has = (tree: AgentUse["tree"]) => uses.some((use) => use.tree === tree);
    const [toolPacks, skills, modules, workflows, agents] = await Promise.all([
      has("tools") ? packs() : [],
      has("skills") ? doors.listSkills().catch(() => [] as SkillManifest[]) : [],
      has("modules") ? doors.listModules().catch(() => []) : [],
      has("workflows") ? doors.listWorkflows().catch(() => []) : [],
      has("agents") ? doors.agents().catch(() => []) : [],
    ]);
    const out: AgentTool[] = [];
    const missing = (use: AgentUse) =>
      out.push({
        use: use.use,
        name: tail(use.id),
        summary: "",
        risk: "exec",
        problem: "is not on this PC",
      });
    const off = (enabled: boolean | undefined) => (enabled === false ? "is switched off" : "");
    for (const use of uses) {
      if (use.tree === "tools") {
        const pack = toolPacks.find((row) => row.id === use.id);
        const alias = pack ? null : toolPacks.find((row) => row.aliases && use.id in row.aliases);
        const target = alias?.aliases?.[use.id];
        const rows = pack
          ? toolRows(pack, use)
          : alias
            ? toolRows(alias, { ...use, action: target?.action ?? use.action }).map((row) => ({
                ...row,
                use: use.use,
              }))
            : [];
        if (rows.length) out.push(...rows);
        else missing(use);
      } else if (use.tree === "skills") {
        const rows = isShelf(use.id)
          ? skills.filter(
              (skill) =>
                skill.enabled !== false &&
                (use.id === "*" || use.id === `category:${skill.category}`),
            )
          : skills.filter((skill) => tail(skill.id) === tail(use.id));
        if (!rows.length && !isShelf(use.id)) missing(use);
        for (const skill of rows)
          out.push({
            use: isShelf(use.id) ? skill.id : use.use,
            name: skill.name,
            summary: skill.summary,
            risk: riskOf(skill.risk),
            problem: off(skill.enabled),
            ...(online(skill) ? { leaves: true } : {}),
          });
      } else if (use.tree === "modules") {
        const pack = modules.find((row) => row.id === use.id);
        const actions = (
          pack as
            | {
                actions?: {
                  name: string;
                  title?: string;
                  risk?: string;
                  params?: unknown;
                  enabled?: boolean;
                }[];
              }
            | undefined
        )?.actions;
        if (!pack) missing(use);
        else if (actions?.length)
          for (const action of actions.filter((row) => !use.action || row.name === use.action))
            out.push({
              use: `${pack.id}#${action.name}`,
              name: `${pack.name} · ${action.title ?? action.name}`,
              summary: pack.description,
              risk: riskOf(action.risk),
              params: (action.params ?? null) as AgentTool["params"],
              problem: off(pack.enabled) || off(action.enabled),
              ...(online(pack) || online(action) ? { leaves: true } : {}),
            });
        else
          out.push({
            use: use.use,
            name: pack.name,
            summary: pack.description,
            risk: riskOf(pack.risk),
            problem: off(pack.enabled),
            ...(online(pack) ? { leaves: true } : {}),
          });
      } else if (use.tree === "workflows") {
        const pack = workflows.find((row) => row.id === use.id || tail(row.id) === tail(use.id));
        out.push({
          use: use.use,
          name: pack?.name ?? tail(use.id),
          summary: "",
          // What a missing one would do is not known; running it says that it is not installed.
          risk: pack ? riskOf(pack.risk) : "safe",
          problem: pack ? off(pack.enabled) : "",
        });
      } else {
        const other = agents.find((row) => row.id === use.id);
        if (!other || other.id === item.id) missing(use);
        else
          out.push({
            use: use.use,
            name: other.name,
            summary: other.spec?.goal || other.summary || "",
            // Another agent only looks for this one: what it would change stays its proposal.
            risk: "safe",
            params: {
              required: ["goal"],
              properties: { goal: { type: "string", description: "What it should find out" } },
            },
            problem: off(other.enabled),
            // It would plan with the words it is given, and that can be a cloud model.
            leaves: true,
          });
      }
    }
    return out;
  };

  const suggest: AgentRunHost["suggest"] = async (goal, allowed) => {
    const known = new Set(allowed.map((tool) => tool.use));
    const found: AgentSuggestion[] = [];
    if (allowed.some((tool) => tool.use.startsWith("tools/"))) {
      const mine = (await packs()).flatMap((pack) => {
        const actions = (pack.actions ?? []).filter((action) =>
          known.has(`${pack.id}#${action.name}`),
        );
        return actions.length ? [{ ...pack, actions }] : [];
      });
      const picks: (ActionEntry & { step?: string })[] = chooseActions(goal, mine);
      const change = picks.length ? null : proposeAction(goal, mine);
      if (change && !change.off && !change.missing.length) picks.push(change.entry);
      for (const pick of picks) {
        const check = argsFor(pick, goal);
        if (pick.action && check.ok)
          found.push({ use: `${pick.tool.id}#${pick.action.name}`, args: check.args });
      }
    }
    // A tool that has everything it needs answers exactly; the skills are for what no tool takes.
    if (found.length) return found;
    const skillRows = allowed.filter(
      (tool) => !tool.use.includes("/") || tool.use.startsWith("skills/"),
    );
    if (skillRows.length) {
      const enabled = await skillsNow();
      const byTail = new Map(skillRows.map((tool) => [tail(tool.use), tool.use]));
      const mine = enabled.filter((skill) => byTail.has(tail(skill.id)));
      const declared = (item.spec?.uses ?? [])
        .filter((use) => use.tree === "skills")
        .map((use) => use.id);
      const named_ = declared.filter((id) => !isShelf(id)).map(tail);
      const shelves = declared.filter(isShelf);
      const picked = pickAgentSkills(
        [
          ...mine.filter((skill) => named_.includes(tail(skill.id))).map((skill) => skill.id),
          ...shelves,
        ],
        mine,
        new Set(mine.map((skill) => skill.id)),
        goal,
      );
      if (!picked.length && named && goal) {
        const near = nearestSkill(goal, mine);
        if (near) picked.push(near);
      }
      for (const id of picked) {
        const use = byTail.get(tail(id));
        if (use) found.push({ use, args: {} });
      }
    }
    for (const tool of allowed)
      if (tool.use.startsWith("workflows/")) found.push({ use: tool.use, args: {} });
    return found;
  };

  const call: AgentRunHost["call"] = async (step, { run, signal }) => {
    const args = step.sent ?? step.args;
    const [id = "", action = ""] = step.use.split("#");
    const options = { trigger: run.trigger, partOf: run.id };
    if (id === run.agentId && action === "look") {
      const seen = await doors.plan(id, args, options);
      // Code the owner added may say more in its own dry run than in its plan.
      if (!seen.ok || item.origin === "app") return readAnswer(seen);
      const dry = await doors.run(id, { ...args, plan: seen.value, dryRun: true }, options);
      return readAnswer({ ...dry, value: dry.value ?? seen.value, planHash: seen.planHash });
    }
    if (id === run.agentId && action === "do")
      return readAnswer(
        await doors.run(
          id,
          { ...args, dryRun: false },
          {
            ...options,
            ...(step.planHash ? { planHash: step.planHash } : {}),
            ...(step.only ? { only: step.only } : {}),
          },
        ),
      );
    const door = { trigger: "agent" } as { allowDisabled?: boolean };
    if (id.startsWith("tools/"))
      return readAnswer(await doors.invokeTool(id, action ? { action, ...args } : args, door));
    if (id.startsWith("modules/"))
      return readAnswer(
        await doors.invokeModule(
          id,
          action ? { action, args } : { prompt: run.goal, ...args },
          door,
        ),
      );
    if (id.startsWith("workflows/")) {
      const done = await doors.runWorkflow(id, {
        // A pack that only reads runs whole in a dry run; one that changes something was just approved.
        dryRun: step.risk === "safe",
        prompt: run.goal,
      });
      return {
        ok: Boolean(done?.ok),
        value: done?.ok ? { steps: done.steps } : null,
        ...(done?.ok ? {} : { error: String(done?.error || `workflow ${id} failed`) }),
        ...(done?.private ? { private: true } : {}),
      };
    }
    if (id.startsWith("agents/")) {
      if (!doors.child)
        return { ok: false, error: "an agent that works for another one starts no third" };
      const child = await doors.child(id, String(args["goal"] ?? run.goal), run, signal);
      return {
        ok: child.status === "done" || child.status === "partial" || child.status === "waiting",
        value: {
          report: child.report || child.progress.line,
          status: child.status,
          files: child.files,
        },
        ...(child.error ? { error: child.error } : {}),
        ...(child.private ? { private: true } : {}),
        ...(child.sensitive ? { sensitive: true } : {}),
      };
    }
    const answer = record(
      await doors.invokeSkill(id.startsWith("skills/") ? tail(id) : id, {
        prompt: run.goal,
        agent: run.agentId,
        ...(run.previous ? { previous: run.previous } : {}),
        ...args,
      }),
    );
    const value = answer["value"];
    // A skill that ran and says "this request is not for me" is no fault of the agent.
    if (record(value)["ok"] === false && !answer["denied"])
      return {
        ok: false,
        skipped: true,
        error: String(record(value)["error"] ?? answer["error"] ?? "did not apply"),
      };
    return {
      ...readAnswer(answer),
      ...(answer["ok"] ? {} : { error: String(answer["error"] ?? "skill failed") }),
    };
  };

  return {
    tools,
    suggest,
    call,
    checkArgs: (tool, args) => validateArgs(tool.params as never, args),
    ...(doors.approve ? { approve: doors.approve } : {}),
    ...(doors.model ? { model: doors.model } : {}),
    recall: agentMemory.recall,
    given: async (run) =>
      (await import("../brain/collection-evidence")).givenRows(
        { kind: "agent", id: run.agentId },
        run.goal,
      ),
    halted: () => autonomy.getSnapshot().halted,
    now: Date.now,
  };
}
