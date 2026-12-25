import { useCallback, useState } from "react";
import { desktopApi } from "./desktop";
import type { EarNamedFacts } from "./ear-lines";
import { useLivePoll } from "./use-live-poll";

/** How often the named ear line reads the main process's facts while it is on screen. */
export const EAR_FACTS_EVERY_MS = 2_000;

export type EarFactsView = EarNamedFacts & { ready?: boolean; reason?: string | null };

/**
 * The ear's named facts (engine, model, device, stage and seconds, the card block, a stand-in size) for the Auto strip
 * and the diagnostics, read on the shared poller (`voice:ear-facts`: no probe, no ping, no load). Null until the first
 * answer and in the browser preview; `retryGpu` clears the speech card block and warms the ear on the card again.
 */
export function useEarFacts(enabled = true): {
  facts: EarFactsView | null;
  error: string | null;
  retryGpu: () => Promise<boolean>;
} {
  const [facts, setFacts] = useState<EarFactsView | null>(null);
  const read = useCallback(async () => {
    const call = desktopApi()?.earFacts;
    if (!call) return;
    const next = await call();
    setFacts(next && typeof next === "object" ? (next as EarFactsView) : null);
  }, []);
  const poll = useLivePoll("voice:ear-facts", read, EAR_FACTS_EVERY_MS, enabled);
  const retryGpu = useCallback(async () => {
    const call = desktopApi()?.retrySpeechGpu;
    if (!call) return false;
    const out = await call().catch(() => null);
    await poll.refresh().catch(() => undefined);
    return out?.ok === true;
  }, [poll]);
  return { facts, error: poll.error, retryGpu };
}
