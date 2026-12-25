/** The approvals about one kind of item that wait for the owner, whoever asked for them: this page, chat or voice. */
import { useMemo, useSyncExternalStore } from "react";
import { governance, type GovItem, type GovState } from "@/lib/friday/self/governance";
import type { CapabilityKind } from "./capability-model";

const NOTHING: GovState = { items: [], pending: [], lastChangeAt: 0 };

/**
 * The approvals of one kind that wait now. One asked with an id names its kind; `tool:` and a bare `forge:` are the
 * tools' own. Pure.
 */
export const waitingFor = (kind: CapabilityKind, pending: readonly GovItem[]): GovItem[] => {
  const one = kind.slice(0, -1);
  const marks = [
    `capability:${kind}/`,
    `${one}:`,
    `forge:${one}-forge-`,
    ...(kind === "tools" ? ["forge:"] : []),
  ];
  const others = /^forge:(?:plugin|skill|agent|workflow|module)-forge-/;
  return pending.filter(
    (item) =>
      item.stage === "waiting-approval" &&
      item.kind === "install" &&
      item.evidence.some(
        (e) => marks.some((mark) => e.startsWith(mark)) && !(kind === "tools" && others.test(e)),
      ),
  );
};

export function useApprovals(kind: CapabilityKind): GovItem[] {
  const { pending } = useSyncExternalStore(
    governance.subscribe,
    governance.getSnapshot,
    () => NOTHING,
  );
  return useMemo(() => waitingFor(kind, pending), [kind, pending]);
}
