import { memo } from "react";
import { useRouter } from "@tanstack/react-router";
import { Loader2, Square, Volume2 } from "lucide-react";
import { PANEL_BUTTON } from "@/components/friday/ui";
import { shallowEqual, useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { pressSunao, warmSunao } from "@/lib/friday/read-aloud";
import { cn } from "@/lib/utils";

/** What the voice does with this one answer; every other answer keeps its row as it is. */
const useReading = (id: string) =>
  useAssistantSlice(
    (state) =>
      state.readAloud.id === id
        ? { phase: state.readAloud.phase, error: state.readAloud.error }
        : OFF,
    shallowEqual,
  );
const OFF = { phase: "off", error: "" } as const;

/**
 * "Sunao" on an answer: she reads it aloud on the press, in Chat too, and stops on the second one. It opens no
 * microphone. While her voice is being made the button says so.
 */
export const SunaoButton = memo(function SunaoButton({
  id,
  text,
  privateAnswer = false,
  className,
}: {
  id: string;
  text: string;
  privateAnswer?: boolean;
  className?: string;
}) {
  const { phase } = useReading(id);
  const on = phase === "preparing" || phase === "speaking";
  const Icon = phase === "preparing" ? Loader2 : phase === "speaking" ? Square : Volume2;
  return (
    <button
      type="button"
      data-sunao={phase}
      aria-label={on ? "Stop reading aloud" : "Sunao, read aloud"}
      title={on ? "Stop reading" : "Sunao: she reads this answer aloud"}
      onPointerEnter={warmSunao}
      onFocus={warmSunao}
      onClick={() => pressSunao(id, text, privateAnswer)}
      className={cn(
        "inline-flex h-4 shrink-0 items-center gap-1 rounded-ctl px-1 text-meta-sm normal-case transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary",
        on ? "bg-primary/10 text-primary" : "text-muted-foreground",
        className,
      )}
    >
      <Icon className={cn("size-3", phase === "preparing" && "animate-spin")} aria-hidden="true" />
      <span className="text-meta-sm">{on ? "Stop" : "Sunao"}</span>
    </button>
  );
});

/** Why the answer could not be read, under it, with the page that mends it. */
export const SunaoNote = memo(function SunaoNote({ id }: { id: string }) {
  const { phase, error } = useReading(id);
  const router = useRouter({ warn: false });
  if (phase !== "failed") return null;
  return (
    <p
      role="status"
      className="mt-1 flex flex-wrap items-center gap-1.5 text-meta-sm normal-case text-warning"
    >
      <span className="min-w-0 break-words">{error}</span>
      <button
        type="button"
        className={PANEL_BUTTON}
        onClick={() =>
          void router?.navigate({ to: "/settings", search: { section: "voice" } as never })
        }
      >
        Open Voice settings
      </button>
    </p>
  );
});
