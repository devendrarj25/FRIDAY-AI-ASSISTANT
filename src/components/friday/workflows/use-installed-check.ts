/** The desktop's own check of a draft: every step, detail and trigger against what is installed. It runs nothing. */
import { useEffect, useState } from "react";
import type { WorkflowDraft } from "@/lib/friday/brain/workflow-forge";
import { desktopApi, safeCall } from "@/lib/friday/desktop";

type Check = { name: string; ok: boolean; detail: string };

/** The desktop's own check runs once the typing has paused; the answer of an older draft is dropped. */
export function useInstalledCheck(draft: WorkflowDraft | null, ready: boolean) {
  const [state, setState] = useState<{ for: WorkflowDraft; failed: Check[] } | null>(null);
  useEffect(() => {
    if (!draft || !ready) return;
    let old = false;
    const timer = window.setTimeout(() => {
      const check = desktopApi()?.checkWorkflow;
      if (!check) return;
      void safeCall(`workflows:check:${draft.id ?? "draft"}`, () => check(draft), {
        fallback: null,
      }).then((answer) => {
        if (old || !answer) return;
        setState({ for: draft, failed: (answer.checks ?? []).filter((row) => !row.ok) });
      });
    }, 700);
    return () => {
      old = true;
      window.clearTimeout(timer);
    };
  }, [draft, ready]);
  const fresh = state !== null && state.for === draft;
  return { failed: fresh ? state.failed : [], checked: fresh };
}
