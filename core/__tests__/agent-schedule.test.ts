/** Agents at their time: a first look only sets a mark, a gap is one run, Stop holds all, a change waits in the list. */
import { afterEach, describe, expect, it } from "vitest";
import type { AgentItem } from "../../src/lib/friday/agent-runtime";
import type { AgentRunRecord } from "../../src/lib/friday/self/agent-run-store";
import {
  reviewEnabledAgents,
  runDueAgents,
  type AgentSchedulerHost,
  type DueAgentHost,
} from "../../src/lib/friday/self/agent-scheduler";
import { agentMemory, resetAgentMemory } from "../../src/lib/friday/self/agent-memory";

const DAY = 86_400_000;
const nine = new Date(2026, 4, 11, 9, 30).getTime();
const agent = (extra: Partial<AgentItem> = {}): AgentItem =>
  ({
    id: "agents/system/guard",
    name: "Guard",
    risk: "safe",
    enabled: true,
    spec: { schedule: "daily 9am", goal: "look" },
    ...extra,
  }) as AgentItem;

function host(agents: AgentItem[], waiting = false, halted = false) {
  let handled: Record<string, number> = {};
  const started: string[] = [];
  const filed: { title: string; evidence?: string[] }[] = [];
  const due: DueAgentHost = {
    agents: async () => agents,
    start: async (item) => {
      started.push(item.id);
      return {
        id: "r",
        agentName: item.name,
        steps: [],
        progress: { line: "" },
        ...(waiting
          ? { waiting: { reason: "approval", question: "Let Guard do this?", lines: ["/x/a"] } }
          : {}),
      } as unknown as AgentRunRecord;
    },
    submit: async (action) => void filed.push(action as never),
    read: () => handled,
    write: (next) => void (handled = next),
    halted: () => halted,
  };
  return { due, started, filed };
}

afterEach(() => resetAgentMemory());

describe("agents at their time", () => {
  it("starts nothing on the first look, then once a day, and once after a long gap", async () => {
    const { due, started } = host([agent()]);
    await runDueAgents(nine, due);
    await runDueAgents(nine + 60_000, due);
    expect(started).toEqual([]);
    await runDueAgents(nine + DAY, due);
    await runDueAgents(nine + DAY + 60_000, due);
    expect(started).toHaveLength(1);
    await runDueAgents(nine + 9 * DAY, due);
    expect(started).toHaveLength(2);
  });

  it("an agent that is off or stopped never starts", async () => {
    const off = host([agent({ enabled: false })]);
    await runDueAgents(nine, off.due);
    await runDueAgents(nine + DAY, off.due);
    const stopped = host([agent()], false, true);
    await runDueAgents(nine, stopped.due);
    await runDueAgents(nine + DAY, stopped.due);
    expect([...off.started, ...stopped.started]).toEqual([]);
  });

  it("the owner's own time wins over the manifest's", async () => {
    agentMemory.choose("agents/system/guard", { schedule: "every monday" });
    const { due, started } = host([agent()]);
    await runDueAgents(nine, due); // a Monday
    await runDueAgents(nine + DAY, due);
    expect(started).toEqual([]);
    await runDueAgents(nine + 7 * DAY, due);
    expect(started).toHaveLength(1);
  });

  it("puts what it would change into the approval list", async () => {
    const { due, filed } = host([agent()], true);
    await runDueAgents(nine, due);
    await runDueAgents(nine + DAY, due);
    expect(filed).toEqual([
      expect.objectContaining({ title: "Agent — Guard", evidence: ["/x/a"], kind: "system" }),
    ]);
  });
});

describe("Stop everything and the idle pass", () => {
  it("no agent looks and nothing is filed, also when it is pressed in the middle", async () => {
    let halted = true;
    const looked: string[] = [];
    const filed: unknown[] = [];
    const idle: AgentSchedulerHost = {
      listEnabledAgents: async () =>
        ["a", "b"].map((id) => ({
          id,
          name: id,
          category: "",
          risk: "safe" as const,
          enabled: true,
        })),
      planAgent: async (id) => {
        looked.push(id);
        halted = true;
        return { ok: true, value: { actionable: true } };
      },
      runAgent: async () => ({ ok: true }),
      getItem: () => undefined,
      discover: (item) => (filed.push(item), item as never),
      submit: async (item) => item as never,
      halted: () => halted,
    };
    expect(await reviewEnabledAgents(idle)).toBe(0);
    expect(looked).toEqual([]);
    halted = false;
    expect(await reviewEnabledAgents(idle)).toBe(0);
    expect(looked).toEqual(["a"]);
    expect(filed).toEqual([]);
  });
});
