import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";

/** A shortcut to Settings > AI, where the quality target and the cost policy live. It only navigates (Voice has its own, in voice/). */
export function useOpenSettings(section: "ai"): () => void {
  const router = useRouter({ warn: false });
  return useCallback(() => {
    void router.navigate({ to: "/settings", search: { section } as never });
  }, [router, section]);
}
