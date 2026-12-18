import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";

/** The shortcut to the page that owns the microphone, speaker, speech size and cloud voice switches. It only navigates. */
export function useOpenVoiceSettings(): () => void {
  const router = useRouter({ warn: false });
  return useCallback(() => {
    void router.navigate({ to: "/settings", search: { section: "voice" } as never });
  }, [router]);
}
