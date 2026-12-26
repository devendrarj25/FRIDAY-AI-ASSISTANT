/**
 * The agents of FRIDAY at work, without her window: the shipped manifests, the real run (plan, act, check, report) and
 * the real toolkits and skills on a throwaway workspace. The to-do list and the books are the real desk service with a
 * fixed clock. Only what a test must not or cannot reach is given: a Windows answer or a web page, one by one, in
 * `answers`; without one it is the honest answer of this machine.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { vi } from "vitest";
import type { AgentItem } from "../../../src/lib/friday/agent-runtime";
import type { ToolPackManifest } from "../../../src/lib/friday/brain/tool-forge";
import type { SkillManifest } from "../../../src/lib/friday/brain/skill-forge";
import { createDeskServices } from "../../../src/lib/friday/desk-services";
import { hisab } from "../../../src/lib/friday/hisab-kitab";
import { personalDesk } from "../../../src/lib/friday/personal-desk";
import type { AgentDoors } from "../../../src/lib/friday/self/agent-host";
import { resetAgentMemory } from "../../../src/lib/friday/self/agent-memory";
import { resetAgentRuns, type AgentRunRecord } from "../../../src/lib/friday/self/agent-run-store";
import {
  resetAgentTasks,
  runAgentAsTool,
  setAgentDoors,
} from "../../../src/lib/friday/self/agent-task";
import { removeReleased } from "./released";
import { makeTemp } from "./temp-dir";

// The electron side answers loose JSON; each test pins the fields it reads.
type Json = Record<string, any>;
const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const agents = require_("../../../electron/agents.cjs") as {
  list: (roots: object) => { agents: AgentItem[] };
  plan: (roots: object, id: string, input: object, ctx: object) => Promise<object>;
  run: (roots: object, id: string, input: object, ctx: object) => Promise<object>;
};
const agentFiles = require_("../../../electron/agent-files.cjs") as {
  undo: (root: string, id: string) => Promise<{ ok: boolean; restored: number }>;
};
const tools = require_("../../../electron/tools.cjs") as {
  list: (roots: object) => { tools: ToolPackManifest[] };
  invoke: (roots: object, id: string, input: object, ctx: object) => Promise<Json>;
};
const skills = require_("../../../electron/skills.cjs") as {
  list: (roots: object) => SkillManifest[] | { skills: SkillManifest[] };
  invoke: (roots: object, id: string, input: object, ctx: object) => Promise<Json>;
};

/** Toolkits that read the owner's list and books through the desk service of the app. */
const DESK = new Set(["tools/productivity/task-planner", "tools/productivity/money-desk"]);

export type Answer = Json | ((args: Json) => Json);
export type AgentBench = {
  root: string;
  file: (name: string, body: string | Buffer) => string;
  /** What a use answers instead of its toolkit: "browser/web#research". An `ok: false` is a failure of the tool. */
  answers: Record<string, Answer>;
  /** Every tool and skill that was called, in order. */
  calls: { use: string; args: Json }[];
  /** The lists of changes the owner was asked about, and his answer. */
  asked: string[][];
  yes: boolean;
  /** The model's answers in turn; none means no model is there. */
  model: ((prompt: string, system: string) => string | null) | null;
  /** One run to its end or to its first question. */
  run: (agent: string, said: string, mode?: "look" | "act") => Promise<AgentRunRecord>;
  tool: (use: string, args?: Json) => Promise<Json>;
  undo: (id: string) => Promise<{ ok: boolean; restored: number }>;
  close: () => Promise<void>;
};

export function openAgentBench(now: number): AgentBench {
  const root = fs.realpathSync(makeTemp("friday-agent-bench-"));
  const roots = { appRoot: ROOT, workspaceRoot: root };
  const services = createDeskServices({ now: () => now });
  const service = (name: string) => {
    const out: Json = {};
    for (const op of services.ops[name]!) {
      const [group, method] = op.includes(".") ? op.split(".") : ["", op];
      const at = group ? (out[group!] ??= {}) : out;
      at[method!] = (...args: unknown[]) => services.handle(name, op, args);
    }
    return out;
  };
  const deps = () => ({ now: () => now, tasks: service("tasks"), ledger: service("ledger") });
  const bench: AgentBench = {
    root,
    answers: {},
    calls: [],
    asked: [],
    yes: true,
    model: null,
    file: (name, body) => {
      const at = path.join(root, name);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, body);
      return at;
    },
    tool: async (use, args = {}) => {
      const [id = "", action = ""] = use.split("#");
      const given = bench.answers[use.replace(/^tools\//, "")];
      if (given) {
        const value = typeof given === "function" ? given(args) : given;
        return value["ok"] === false
          ? { ok: false, error: value["error"], value }
          : { ok: true, value };
      }
      if (DESK.has(id)) {
        const kit = require_(path.join(ROOT, id, "index.cjs")) as {
          run: (input: Json, ctx: Json) => Promise<Json>;
        };
        const value = await kit.run({ action, ...args, root }, { deps: deps() });
        const isPrivate = id.endsWith("money-desk") ? { private: true } : {};
        return value["ok"] === false
          ? { ok: false, error: value["error"], value, ...isPrivate }
          : { ok: true, value, ...isPrivate };
      }
      return tools.invoke(roots, id, { action, ...args }, {});
    },
    run: (agent, said, mode = "look") =>
      runAgentAsTool(agent.includes("/") ? agent : `agents/system/${agent}`, said, {
        trigger: "page",
        named: true,
        mode,
        waitMs: 90_000,
      }),
    undo: (id) => agentFiles.undo(root, id),
    close: async () => {
      setAgentDoors(null);
      vi.unstubAllGlobals();
      await removeReleased(root);
    },
  };
  personalDesk.reset();
  hisab.reset();
  resetAgentRuns();
  resetAgentTasks();
  resetAgentMemory();
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    friday: {
      isDesktop: true,
      recordAgentRun: async () => ({ ok: true }),
      listToolPacks: async () => tools.list(roots),
    },
  });
  const listed = tools.list(roots).tools;
  const skillList = () => {
    const got = skills.list(roots);
    return Array.isArray(got) ? got : got.skills;
  };
  setAgentDoors(
    () =>
      ({
        agents: async () => agents.list(roots).agents,
        plan: (id: string, input: object) => agents.plan(roots, id, input, { allowDisabled: true }),
        run: (id: string, input: object) =>
          agents.run(roots, id, input, {
            allowDisabled: true,
            approve: async ({ targets }: { targets: { path: string }[] }) => {
              bench.asked.push(targets.map((row) => row.path));
              return { allowed: bench.yes };
            },
          }),
        listTools: async () => listed,
        invokeTool: async (id: string, input: Json) => {
          const { action, ...args } = input;
          const use = `${id}#${String(action)}`;
          bench.calls.push({ use: use.replace(/^tools\//, ""), args });
          return bench.tool(use, args);
        },
        listSkills: async () => skillList(),
        invokeSkill: async (id: string, input: Json) => {
          bench.calls.push({ use: `skills/${id}`, args: input });
          return skills.invoke(roots, id, input, {});
        },
        listModules: async () => [],
        listWorkflows: async () => [],
        approve: async (_run: AgentRunRecord, steps: AgentRunRecord["steps"]) => {
          bench.asked.push(steps.map((step) => `${step.use} ${JSON.stringify(step.sent)}`));
          return { allowed: bench.yes };
        },
        model: async (prompt: string, { system }: { system: string }) =>
          bench.model ? bench.model(prompt, system) : null,
      }) as unknown as AgentDoors,
  );
  return bench;
}
