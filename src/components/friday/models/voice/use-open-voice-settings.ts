import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";
import type { VoiceTab } from "@/lib/friday/settings-sections";

/**
 * The shortcut to Settings > Voice, on the tab that holds what the button beside it is about (the keys and limits of a
 * cloud voice, the wake word, privacy). Without one it opens on the first page. It only navigates.
 */
export function useOpenVoiceSettings(tab?: VoiceTab): () => void {
  const router = useRouter({ warn: false });
  return useCallback(() => {
    void router.navigate({
      to: "/settings",
      search: { section: "voice", ...(tab ? { tab } : {}) } as never,
    });
  }, [router, tab]);
}
