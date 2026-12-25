/**
 * FRIDAY · the manager's hosts for skills, plugins, agents, workflows and modules
 *
 * tool-manager.ts carries a command out for every kind; this file is what a kind does by its own: its list from the one
 * capability index, its run, its stop, its schedule. Everything else (switch, test, versions, export, update, forge)
 * is the same call with an id of another kind. Loaded with the first command that names one of them.
 */
import {
  installAgentGit,
  installModuleGit,
  installPluginGit,
  installSkillGit,
  installWorkflowGit,
} from "../marketplace";
import {
  listCapabilities,
  type CapabilityItem,
  type ToolParamsSchema,
  type ToolkitHealth,
} from "../capability-trees";
import { pluginInsights, type PluginInsight } from "../desktop";
import { agentRuns, isOpen, type AgentRunRecord } from "../self/agent-run-store";
import type { CapabilityRunFacts } from "./capability-results";
import { CAPABILITY_WORDS, treeOf, type CapabilityKindTree } from "./capability-words";
import { invokeModulePack, listModulePacks } from "./module-forge";
import { invokeSkill, listSkills } from "./skill-forge";
import {
  duplicateToolPack,
  invokeToolPack,
  readToolPack,
  writeToolPack,
  type ToolPackManifest,
} from "./tool-forge";
import type { ManagedTool, ToolFacts, ToolManagerHost } from "./tool-manager";

export type OtherTree = Exclude<CapabilityKindTree, "tools">;
type Row = Record<string, unknown>;

/** What a run of one item came to, for the manager to say. */
export type ItemRun = CapabilityRunFacts & {
  /** What it would change was shown; a yes lets this very run go on. */
  offer?: { runId: string; label: string };
  /** It goes on by itself; `later` ends with its line. */
  later?: Promise<{ ok: boolean; text: string }>;
};
export type RunWords = { voice?: boolean; preview?: boolean };

const isRow = (value: unknown): value is Row =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
const said = (value: unknown): string => String((value as Error)?.message ?? value ?? "");

/** What an item still needs, by name, however this build lists it. */
export function needsOf(item: unknown): string[] {
  const needs = isRow(item) ? item["needs"] : null;
  return Array.isArray(needs)
    ? needs
        .map((need) =>
          typeof need === "string"
            ? need
            : isRow(need)
              ? String(need["label"] ?? need["name"] ?? need["id"] ?? need["ref"] ?? "")
              : "",
        )
        .filter(Boolean)
    : [];
}

/** One listed item as the manager reads it: one switch, and its names and phrases for the choice. */
export function managedItem(item: CapabilityItem): ManagedTool {
  const row = item as CapabilityItem & Row;
  // Its old ids, the phrases it listens to and the names of the parts inside it all lead to it.
  const aliases = [
    ...(isRow(item.aliases) ? Object.keys(item.aliases) : strings(row["aliases"])),
    ...strings(row["triggers"]),
    ...(Array.isArray(row["parts"]) ? row["parts"] : []).map((part) =>
      String((isRow(part) ? part["name"] : part) ?? ""),
    ),
  ].filter(Boolean);
  return {
    id: item.id,
    tree: item.tree as CapabilityKindTree,
    name: item.name,
    category: item.category || item.segment || "other",
    summary: item.summary || item.description || "",
    shipped: item.origin === "app",
    actions: [
      {
        name: "run",
        summary: item.summary || item.description || "",
        risk: item.risk,
        default: item.risk === "safe" ? "on" : item.risk === "write" ? "ask" : "off",
        sensitive: false,
        enabled: item.enabled,
        key: item.id,
        params: null,
      },
    ],
    aliases: Object.fromEntries(aliases.map((id) => [id, "run"])),
    keywords: [...strings(row["keywords"]), ...strings(row["triggers"])],
    source: {
      id: item.id,
      name: item.name,
      description: item.description,
      category: item.category,
      permissions: item.permissions ?? [],
      risk: item.risk,
      inputs: item.inputs ?? [],
      enabled: item.enabled,
      origin: item.origin,
      ...(isRow(row["source"]) ? { source: row["source"] } : {}),
      ...(row["changedOnDisk"] === true ? { changedOnDisk: true } : {}),
      ...(typeof row["changedReason"] === "string" ? { changedReason: row["changedReason"] } : {}),
      ...(row["draft"] === true ? { draft: true } : {}),
      ...(row["runnable"] === false ? { runnable: false } : {}),
    } as ToolPackManifest,
    item,
  };
}

/** The listed health of one item in the shape of a toolkit's: what it needs, and whether it runs on this PC. */
function healthOf(item: CapabilityItem): ToolkitHealth {
  const row = item as CapabilityItem & Row;
  const health: Row = isRow(row["health"]) ? row["health"] : {};
  const names = needsOf(item);
  return {
    ok: names.length === 0 && health["ok"] !== false,
    missing: names.map((name) => ({ bin: name, catalogId: null, name })),
    python: [],
    platformOk: health["platformOk"] !== false,
    network: false,
  };
}

const listItems = async (tree: OtherTree): Promise<CapabilityItem[]> => {
  const index = await listCapabilities();
  if (!index) throw new Error("the capability list could not be read");
  return index.items.filter((item) => item.tree === tree);
};

/* ---------------------------------------------------------------- one run of each kind */

const facts = (tool: ManagedTool, rest: Partial<ItemRun>): ItemRun => ({
  id: tool.id,
  name: tool.name,
  ok: false,
  detail: "",
  value: null,
  ...rest,
});
const slugOf = (id: string) => id.split("/").pop() ?? id;

type Answer = {
  ok?: boolean;
  value?: unknown;
  error?: string;
  needsInput?: unknown;
  private?: boolean;
  sensitive?: boolean;
  kind?: string;
} | null;

/** "I need the folder first." */
const asks = (names: string[]): string =>
  `What is the ${names.join(" and the ").replace(/[_-]+/g, " ")}?`;

function answered(tool: ManagedTool, out: Answer): ItemRun {
  const missing = strings(out?.needsInput);
  return facts(tool, {
    ok: Boolean(out?.ok),
    value: out?.value ?? null,
    detail: out?.ok ? "ran" : out?.error || "it gave no answer",
    ...(missing.length ? { asks: asks(missing) } : {}),
    ...(out?.private ? { private: true } : {}),
    ...(out?.sensitive ? { sensitive: true } : {}),
    ...(out?.kind ? { kind: out.kind } : {}),
  });
}

async function runSkill(tool: ManagedTool, words: string): Promise<ItemRun> {
  const { skillArgs } = await import("./skill-match");
  const id = slugOf(tool.id);
  const row = (await listSkills()).find((skill) => skill.id === id);
  const args = row ? skillArgs(row, words).args : {};
  return answered(tool, (await invokeSkill(id, { ...args, prompt: words })) as Answer);
}

type ListedAction = {
  name: string;
  title?: string;
  label?: string;
  params?: ToolParamsSchema | null;
  phrases?: string[];
  risk?: string;
};
const actionsOf = (value: unknown): ListedAction[] =>
  (Array.isArray(value)
    ? value.filter(isRow)
    : isRow(value)
      ? Object.entries(value).map(([name, row]) => ({ name, ...(isRow(row) ? row : {}) }))
      : []) as ListedAction[];

/** The action the words say, or the only one, or the first. */
function pickAction(actions: ListedAction[], words: string): ListedAction | undefined {
  const line = ` ${words.toLowerCase().replace(/[-_]+/g, " ")} `;
  const names = (row: ListedAction) =>
    [row.name, row.title, row.label]
      .filter(Boolean)
      .map((name) => ` ${String(name).toLowerCase().replace(/[-_]+/g, " ")} `);
  return actions.find((row) => names(row).some((name) => line.includes(name))) ?? actions[0];
}

async function argsFrom(
  words: string,
  params: ToolParamsSchema | null | undefined,
  drop: string[],
): Promise<Row> {
  if (!params || !words.trim()) return {};
  const { extractArgs, validateArgs } = await import("./tool-router");
  return validateArgs(params, extractArgs(words, params, { drop })).args;
}

async function runModule(tool: ManagedTool, words: string): Promise<ItemRun> {
  const row = (await listModulePacks()).find((pack) => pack.id === tool.id);
  const action = pickAction(actionsOf(row?.actions), words);
  const args = await argsFrom(words, action?.params, [tool.name]);
  return answered(
    tool,
    (await invokeModulePack(tool.id, {
      ...(action ? { action: action.name, args } : {}),
      prompt: words,
    })) as Answer,
  );
}

async function runPlugin(tool: ManagedTool, words: string): Promise<ItemRun> {
  const row = (tool.item ?? {}) as Row;
  const own = actionsOf(row["actions"] ?? row["toolInfo"]);
  const buttons = actionsOf(row["commands"] ?? row["commandInfo"]).map((button) => ({
    ...button,
    name: button.name || String((button as Row)["id"] ?? ""),
  }));
  const pick = pickAction([...own, ...buttons], words);
  if (!pick) {
    const hooks = strings(row["hooks"]);
    return facts(tool, {
      skipped: true,
      detail: hooks.length
        ? `${tool.name} is not run by hand: it works by itself on ${hooks.join(", ")}`
        : `${tool.name} has nothing to run by hand`,
    });
  }
  const args = await argsFrom(words, pick.params, [tool.name, pick.name]);
  const run = answered(tool, (await invokeToolPack(`${tool.id}#${pick.name}`, args)) as Answer);
  return { ...run, name: `${tool.name} · ${pick.title ?? pick.label ?? pick.name}` };
}

/** A look at what an agent finds takes a moment; a longer piece of work goes on by itself. */
const AGENT_WAIT_MS = { voice: 4_000, chat: 20_000 };
/** Long enough for any run of an agent (its budget ends it before). */
const AGENT_END_MS = 2 * 60 * 60 * 1000;

/** What a run of an agent came to. One that waits for a yes carries the offer. */
function agentLine(tool: Pick<ManagedTool, "id" | "name">, run: AgentRunRecord): ItemRun {
  const ok = run.status === "done" || run.status === "partial";
  return {
    id: tool.id,
    name: tool.name,
    ok,
    value: run.report || run.progress.line,
    detail: ok ? run.progress.line || "ran" : run.error || run.report || run.status,
    ...(run.waiting
      ? {
          asks: [run.waiting.question, ...run.waiting.lines.slice(0, 8)].join("\n"),
          ...(run.waiting.reason === "approval"
            ? { offer: { runId: run.id, label: "Do it" } }
            : {}),
        }
      : {}),
    ...(run.private ? { private: true } : {}),
    ...(run.sensitive ? { sensitive: true } : {}),
  };
}

/** The same, said later in the chat. */
function laterLine(run: ItemRun): { ok: boolean; text: string } {
  if (run.private || run.sensitive)
    return {
      ok: run.ok,
      text: `${run.name} is done. Its report is private: open it on the Agents page.`,
    };
  if (run.asks) return { ok: true, text: `${run.name} needs you: ${run.asks}` };
  return {
    ok: run.ok,
    text: `${run.name} ${run.ok ? "is done" : "did not finish"}: ${String(run.ok ? run.value : run.detail).slice(0, 1200)}`,
  };
}

/** Waits a moment for a run that was started, and hands on what follows. */
async function followAgent(
  tool: Pick<ManagedTool, "id" | "name">,
  runId: string,
  voice: boolean,
): Promise<ItemRun> {
  const { waitForAgentRun } = await import("../self/agent-task");
  const settled = (run: AgentRunRecord) => !isOpen(run) || run.status === "waiting";
  const first = await waitForAgentRun(runId, voice ? AGENT_WAIT_MS.voice : AGENT_WAIT_MS.chat);
  if (settled(first)) return agentLine(tool, first);
  return {
    id: tool.id,
    name: tool.name,
    ok: true,
    value: null,
    detail: "it is still working",
    later: waitForAgentRun(runId, AGENT_END_MS).then((run) => laterLine(agentLine(tool, run))),
  };
}

async function runAgent(tool: ManagedTool, words: string, options: RunWords): Promise<ItemRun> {
  const { startAgentRun } = await import("../self/agent-task");
  const started = await startAgentRun({
    agentId: tool.id,
    goal: words.trim() || tool.summary || tool.name,
    trigger: options.voice ? "voice" : "chat",
    mode: options.preview ? "look" : "act",
  });
  return started.ok
    ? followAgent(tool, started.runId, Boolean(options.voice))
    : facts(tool, { detail: started.error });
}

/** The owner's yes to what an agent showed him: bound to that run and its exact list. */
export async function acceptAgentOffer(runId: string, voice = false): Promise<ItemRun | null> {
  const { approveAgentRun } = await import("../self/agent-task");
  const run = agentRuns.get(runId);
  if (!run || run.waiting?.reason !== "approval") return null;
  const tool = { id: run.agentId, name: run.agentName };
  const went = await approveAgentRun(runId);
  return went.ok
    ? followAgent(tool, runId, voice)
    : { ...tool, ok: false, value: null, detail: went.error };
}

const WORKFLOW_WAIT_MS = { voice: 4_000, chat: 30_000 };

async function runWorkflow(tool: ManagedTool, words: string, options: RunWords): Promise<ItemRun> {
  const engine = await import("./workflow-engine");
  const answer = (out: Awaited<ReturnType<typeof engine.runWorkflow>>): ItemRun =>
    facts(tool, {
      ok: out.ok,
      value: {
        summary: out.summary,
        steps: out.steps
          .filter((step) => step.value !== undefined && step.ok)
          .slice(-4)
          .map((step) => ({ step: step.label, result: step.value })),
        ...(out.changes.length ? { changes: out.changes } : {}),
      },
      detail: out.ok ? out.summary : out.error || out.summary,
      ...(out.private ? { private: true } : {}),
      ...(out.needsInput?.length
        ? { asks: asks(out.needsInput.map((input) => input.label || input.name)) }
        : {}),
    });
  const work = engine.runWorkflow(tool.id, {
    dryRun: options.preview === true,
    allowDisabled: options.preview === true || tool.actions[0]?.risk === "safe",
    ...(options.preview ? {} : { trigger: { kind: "chat" } }),
    ...(words.trim() ? { prompt: words } : {}),
  });
  const first = await Promise.race([
    work,
    new Promise<null>((resolve) =>
      setTimeout(
        () => resolve(null),
        options.voice ? WORKFLOW_WAIT_MS.voice : WORKFLOW_WAIT_MS.chat,
      ),
    ),
  ]);
  if (first) return answer(first);
  return facts(tool, {
    ok: true,
    detail: "it is still running",
    later: work.then((out) => ({
      ok: out.ok,
      text: out.private
        ? `${tool.name} is done. Its result is private: open it on the Workflows page.`
        : out.summary || out.error || `${tool.name} ended.`,
    })),
  });
}

/* ----------------------------------------------------------- stop, schedule, import */

async function stopRuns(tree: OtherTree, tool: ManagedTool | null): Promise<number> {
  if (tree === "agents") {
    const { cancelAgentRun } = await import("../self/agent-task");
    const open = agentRuns
      .list()
      .filter((run) => isOpen(run) && (!tool || run.agentId === tool.id));
    for (const run of open) await cancelAgentRun(run.id);
    return open.length;
  }
  if (tree === "workflows") {
    const { stopWorkflowRun, workflowRunStore } = await import("./workflow-engine");
    const { running, waiting } = workflowRunStore.get();
    const open = [...running, ...waiting].filter((run) => !tool || run.id === tool.id);
    let count = 0;
    for (const run of open) if (await stopWorkflowRun(run.runId)) count += 1;
    return count;
  }
  return 0;
}

/** Writes when a workflow runs into the owner's own copy; one that ships with FRIDAY gets a copy of its own first. */
async function setSchedule(
  tool: ManagedTool,
  when: string,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  let id = tool.id;
  if (tool.shipped) {
    const copy = await duplicateToolPack(tool.id, tool.name);
    if (!copy.ok || !copy.id)
      return { ok: false, error: copy.error || "your own copy could not be made" };
    id = copy.id;
  }
  const read = await readToolPack(id);
  if (!read.ok) return { ok: false, error: read.error };
  const triggers = Array.isArray(read.manifest["triggers"])
    ? (read.manifest["triggers"] as unknown[]).filter(
        (row) => !(isRow(row) && row["kind"] === "schedule"),
      )
    : [];
  const parts = id.split("/");
  const written = await writeToolPack(
    {
      ...read.manifest,
      tree: "workflows",
      segment: parts[1],
      id: parts[parts.length - 1],
      slug: parts[parts.length - 1],
      files: read.files
        .filter((file) => typeof file.text === "string" && !/^workflow\.json$/i.test(file.path))
        .map((file) => ({ path: file.path, content: file.text })),
      schedule: when,
      triggers,
    },
    { replace: true, reason: `schedule: ${when}` },
  );
  return written.ok
    ? { ok: true, id: written.id ?? id }
    : { ok: false, error: written.error ?? "it could not be saved" };
}

const GIT: Record<OtherTree, (url: string) => Promise<unknown>> = {
  skills: installSkillGit,
  plugins: installPluginGit,
  agents: installAgentGit,
  modules: installModuleGit,
  workflows: installWorkflowGit,
};

/* ------------------------------------------------------------------------- the host */

/** The parts of the manager's host that are not the same for every kind. */
export function otherHost(
  tree: OtherTree,
): Partial<ToolManagerHost> & Pick<ToolManagerHost, "list"> {
  return {
    tree,
    async list() {
      return (await listItems(tree)).map(managedItem).sort((a, b) => a.name.localeCompare(b.name));
    },
    async health() {
      return Object.fromEntries((await listItems(tree)).map((item) => [item.id, healthOf(item)]));
    },
    async facts() {
      return Object.fromEntries(
        (await listItems(tree)).map((item): [string, ToolFacts] => [
          item.id,
          { verification: item.verification ?? null, status: item.status ?? null },
        ]),
      );
    },
    async runItem(tool, words, options = {}) {
      try {
        switch (treeOf(tool.id)) {
          case "skills":
            return await runSkill(tool, words);
          case "modules":
            return await runModule(tool, words);
          case "plugins":
            return await runPlugin(tool, words);
          case "agents":
            return await runAgent(tool, words, options);
          case "workflows":
            return await runWorkflow(tool, words, options);
          default:
            return facts(tool, { detail: "it cannot be run from here" });
        }
      } catch (error) {
        return facts(tool, { detail: said(error) || "it failed" });
      }
    },
    stop: (tool) => stopRuns(tree, tool),
    ...(tree === "workflows" ? { schedule: setSchedule } : {}),
    ...(tree === "plugins"
      ? { insights: (): Promise<PluginInsight[]> => pluginInsights().catch(() => []) }
      : {}),
    async installUrl(url) {
      const out = (await GIT[tree](url)) as {
        ok?: boolean;
        error?: string;
        verification?: { id?: string }[];
        installed?: unknown[];
      } | null;
      if (!out?.ok) return { ok: false, error: out?.error || "Install failed." };
      const ids = (out.verification ?? []).map((row) => String(row?.id ?? "")).filter(Boolean);
      return { ok: true, installed: ids };
    },
  };
}

/**
 * Runs the item a line clearly means, named or not. One that is off is not run; one that can change something looks
 * first and offers it. Work that goes on after the turn is left to its own page and notice.
 */
export async function runChosen(
  tree: OtherTree,
  id: string,
  words: string,
  voice: boolean,
): Promise<(ItemRun & { off?: boolean }) | null> {
  const item = (await listItems(tree)).find((row) => row.id === id);
  if (!item) return null;
  const tool = managedItem(item);
  if (!item.enabled && tree !== "workflows")
    return { ...facts(tool, { skipped: true, detail: "it is switched off" }), off: true };
  const run = await otherHost(tree).runItem!(tool, words, {
    ...(voice ? { voice } : {}),
    // Nobody said "run": what would change something is shown first.
    ...(item.risk === "safe" ? {} : { preview: true }),
  });
  if (!run.later) return run;
  run.later.catch(() => undefined);
  return {
    ...run,
    value: `${tool.name} is still working; its result is on its page when it is done.`,
  };
}

/** "3 skills" */
export const countOf = (tree: CapabilityKindTree, count: number): string =>
  `${count} ${count === 1 ? CAPABILITY_WORDS[tree].one : CAPABILITY_WORDS[tree].many}`;
