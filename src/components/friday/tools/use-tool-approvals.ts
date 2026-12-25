/** The approvals about tools that wait for the owner, whoever asked for them: this page, chat or voice. */
import { useSyncExternalStore } from "react";
import { governance, type GovItem, type GovState } from "@/lib/friday/self/governance";

const NOTHING: GovState = { items: [], pending: [], lastChangeAt: 0 };

/** The approvals about tools that wait for the owner now. Pure. */
export const waitingForTools = (pending: readonly GovItem[]): GovItem[] =>
  pending.filter(
    (item) =>
      item.stage === "waiting-approval" &&
      item.kind === "install" &&
      item.evidence.some((e) => /^(?:capability:tools\/|tool:|forge:)/.test(e)),
  );

export const useToolApprovals = (): GovItem[] =>
  waitingForTools(
    useSyncExternalStore(governance.subscribe, governance.getSnapshot, () => NOTHING).pending,
  );
