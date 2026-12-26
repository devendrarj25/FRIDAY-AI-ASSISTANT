import { useEffect } from "react";
import { desktopApi } from "./desktop";
import { kernelApi } from "./kernel-api";
import { preferences } from "./preferences";
import { experiences } from "./self/task-ledger";

type Bridge = { onFinetuneDue?: (listener: () => void) => () => void };
const bridge = () => desktopApi() as unknown as Bridge | null;

/**
 * Non-visual: the night schedule opened (the main process sent `finetune:due`), so the page proposes a training run
 * through governance, from the owner's stored settings. It starts nothing itself. Mount once, in the app shell.
 */
export function useFinetuneDue() {
  useEffect(
    () =>
      bridge()?.onFinetuneDue?.(() => {
        void import("./learn-from-me").then(({ answerFinetuneDue }) =>
          answerFinetuneDue({
            prefs: preferences.getSnapshot(),
            governor: async () => (await desktopApi()?.governorStatus?.()) ?? null,
            experiences: () => experiences.successes(300),
            classify: async (text) => {
              const verdict = await kernelApi.privacy.classify(text);
              if (!verdict) throw new Error("the privacy classifier is offline");
              return verdict;
            },
          }),
        );
      }),
    [],
  );
}
