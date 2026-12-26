/**
 * FRIDAY · a change that waits for the owner's yes, asked from chat
 *
 * Submitted without waiting for the owner: a chat turn must not hang on a prompt. A request that settles at once (Full
 * autonomy, or a safe change) is reported as done; one that is still waiting is reported as filed, never as done.
 */
import { governance } from "../self/governance";

export type GateOutcome = { state: "done" | "waiting" | "rejected" | "failed"; detail: string };

const SETTLE_MS = 2500;

export async function submitForApproval(
  title: string,
  rationale: string,
  risk: "safe" | "review" | "risky",
  evidence: string[],
  apply: () => Promise<{ ok: boolean; detail: string }>,
): Promise<GateOutcome> {
  const submitted = governance.submit({
    kind: "install",
    title,
    rationale,
    risk,
    evidence,
    apply,
  });
  submitted.catch(() => undefined);
  const settled = await Promise.race([
    submitted,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), SETTLE_MS)),
  ]);
  if (!settled) return { state: "waiting", detail: "it applies when approved" };
  if (settled.stage === "rejected") return { state: "rejected", detail: "not approved" };
  if (settled.stage !== "completed")
    return { state: "failed", detail: settled.error || "the change did not complete" };
  return { state: "done", detail: "applied" };
}
