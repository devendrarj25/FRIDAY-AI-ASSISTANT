/** What this window asked and still waits for (an install, an upgrade, a built EXE): the page can answer it in place. */
import { useSyncExternalStore } from "react";
import { governance } from "@/lib/friday/self/governance";
import { isGateLive } from "@/lib/friday/self/submit-gate";

export function useInstallApprovals() {
  const state = useSyncExternalStore(
    governance.subscribe,
    governance.getSnapshot,
    governance.getSnapshot,
  );
  return state.items.filter((item) => item.stage === "waiting-approval" && isGateLive(item.id));
}
