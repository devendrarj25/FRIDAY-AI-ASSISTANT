/**
 * A question a page asks for the owner ("Ask FRIDAY about this check"): it goes to the one chat with the page's live
 * facts, stands in the page's own Ask panel, and that panel opens and comes into view: `<AskFridayPanel key={asked} open={asked > 0} />` in `place`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { brain } from "@/lib/friday/brain-engine";
import { pageChat } from "@/lib/friday/page-chat";

export function usePageAsk(page: string, extra: () => string) {
  const [asked, setAsked] = useState(0);
  const place = useRef<HTMLDivElement>(null);
  const ask = useCallback(
    (prompt: string) => {
      const result = brain.send(prompt, { extra: extra(), promptOrigin: "typed" });
      if (!result.accepted) {
        toast.error(result.message || "FRIDAY is busy.");
        return;
      }
      if (result.runId) pageChat.addTurn(page, result.runId);
      setAsked((count) => count + 1);
    },
    [page, extra],
  );
  useEffect(() => {
    if (!asked) return;
    // A details sheet the question was asked from closes first and hands the focus back; the panel comes after that.
    const timer = setTimeout(() => place.current?.scrollIntoView({ block: "nearest" }), 350);
    return () => clearTimeout(timer);
  }, [asked]);
  return { ask, place, asked };
}
