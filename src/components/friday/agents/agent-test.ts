/**
 * "Test selected" under Create and test, for an agent: with a request it runs the agent the way chat does and gives its
 * report; without one it plays the agent's own check, so an agent nobody gave work is not said to have failed
 * (shipped code cannot be copied out for one: it takes its usual look instead).
 */
import type { InvokeItem } from "@/components/friday/capability/use-test-box";
import { checkItem, checkText } from "@/components/friday/capability/check-item";
import { agentItems } from "@/lib/friday/agent-runtime";
import { mayBeCopied, reportText } from "./agent-view";
import { pageDoors } from "./page-doors";

/** A look that takes longer goes on in Work; the box says so. */
const WAIT_MS = 5 * 60_000;

export const runAgentForTest: InvokeItem = async (id, input) => {
  const words = [input["prompt"], input["goal"], input["text"]].find(
    (value): value is string => typeof value === "string" && Boolean(value.trim()),
  );
  const folder = typeof input["folder"] === "string" ? input["folder"].trim() : "";
  if (!words && !folder) {
    const item = (await agentItems()).find((one) => one.id === id);
    if (mayBeCopied(item)) {
      const checked = await checkItem(id, "agents");
      return checked.ok
        ? { ok: true, value: checkText(checked), ms: checked.ms }
        : { ok: false, error: checkText(checked), ms: checked.ms };
    }
    if (item?.kind === "skills")
      return { ok: false, error: `Write in "prompt" what ${item.name} should do.` };
  }
  const api = await import("@/lib/friday/self/agent-task");
  const run = await api.runAgentAsTool(id, words?.trim() ?? "", {
    trigger: "page",
    named: true,
    allowDisabled: true,
    doors: pageDoors(api, id),
    waitMs: WAIT_MS,
    ...(folder ? { input: { folder } } : {}),
  });
  if (run.status === "failed" || run.status === "cancelled")
    return { ok: false, error: run.error || run.report || "It was not done.", ms: run.usage.ms };
  const waits =
    run.status === "waiting"
      ? `\n\nIt waits for you in Work: ${run.waiting?.question ?? ""}`
      : run.status === "running" || run.status === "queued" || run.status === "paused"
        ? "\n\nIt goes on in Work."
        : "";
  return { ok: true, value: reportText(run) + waits, ms: run.usage.ms };
};
