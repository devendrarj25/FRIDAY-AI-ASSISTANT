import { useEffect } from "react";
import { desktopApi } from "./desktop";
import { kernelApi } from "./kernel-api";
import { answerFinetuneDue } from "./learn-from-me";
import { preferences } from "./preferences";
import { experiences } from "./self/task-ledger";
import { onFinetuneDue } from "./self/finetune";

/**
 * Non-visual: the night schedule opened (the main process sent `finetune:due`), so the page proposes a training run
 * through governance, from the owner's stored settings. It starts nothing itself. Mount once, in the app shell.
 */
export function useFinetuneDue() {
  useEffect(
    () =>
      onFinetuneDue(() => {
        void answerFinetuneDue({
          prefs: preferences.getSnapshot(),
          governor: async () => (await desktopApi()?.governorStatus?.()) ?? null,
          experiences: () => experiences.successes(300),
          classify: async (text) => {
            const verdict = await kernelApi.privacy.classify(text);
            if (!verdict) throw new Error("the privacy classifier is offline");
            return verdict;
          },
        });
      }),
    [],
  );
}
