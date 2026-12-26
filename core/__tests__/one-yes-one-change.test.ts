// @vitest-environment jsdom
/** The yes the owner gives to one change opens that change alone, never another one that carries the same title. */
import { beforeEach, expect, it, vi } from "vitest";
import { submitWithYes } from "../../src/lib/friday/automations-host";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";

beforeEach(() => {
  governance.resetForTests();
  autonomy.update({ approvalLevel: "balanced" });
});

const change = (done: () => void) => ({
  kind: "skill" as const,
  title: "Save the workflow “Bills”",
  rationale: "why",
  risk: "review" as const,
  apply: async () => (done(), { ok: true, detail: "ok" }),
});

it("a change somebody else filed under the same title keeps waiting", async () => {
  const other = vi.fn();
  const mine = vi.fn();
  void governance.submit(change(other));
  await vi.waitFor(() => expect(governance.pending()[0]?.stage).toBe("waiting-approval"));
  const first = governance.pending()[0]!.id;
  expect((await submitWithYes(change(mine))).stage).toBe("completed");
  expect(mine).toHaveBeenCalledTimes(1);
  expect(other).not.toHaveBeenCalled();
  expect(governance.get(first)?.stage).toBe("waiting-approval");
});
