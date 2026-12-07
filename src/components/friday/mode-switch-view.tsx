import { Mic, MicOff } from "lucide-react";
import { cn } from "@/lib/utils";

export type ModeSwitchViewProps = {
  auto: boolean;
  listening: boolean;
  error: string;
  status: string;
  heard: string;
  /** True until the voice engine has loaded: the switch is drawn, but shows no state yet. */
  pending?: boolean;
  onToggle: () => void;
};

/**
 * The Manual / Auto switch of the title strip. The drawing is its own light module so the strip can show it on the
 * first paint, while the voice engine that drives it loads right after (TitleModeSwitch.tsx).
 */
export function ModeSwitchView({
  auto,
  listening,
  error,
  status,
  heard,
  pending = false,
  onToggle,
}: ModeSwitchViewProps) {
  const mode = { error, status, heard, listening };
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-busy={pending || undefined}
      role="switch"
      aria-checked={auto}
      aria-label={auto ? "Auto mode — switch to manual" : "Manual mode — switch to auto"}
      title={
        mode.error
          ? `Auto mode: ${mode.error}`
          : auto
            ? `${mode.status}${mode.heard ? ` · heard: ${mode.heard}` : ""}`
            : "Manual mode — FRIDAY only acts on what you type"
      }
      className={cn(
        "relative flex h-6 items-center rounded-full border px-0.5 transition-colors duration-300",
        auto
          ? "border-accent/60 bg-accent/10 shadow-[0_0_14px_-4px_var(--color-accent)]"
          : "border-primary/30 bg-primary/5 hover:border-primary/60",
      )}
    >
      {/* sliding neon pill */}
      <span
        className={cn(
          "absolute left-0.5 top-0.5 h-5 w-[4.6rem] rounded-full transition-[transform,background-color,box-shadow] duration-300 ease-out",
          auto
            ? "translate-x-[4.4rem] bg-accent/25 shadow-[0_0_12px_-2px_var(--color-accent)]"
            : "translate-x-0 bg-primary/20 shadow-[0_0_12px_-2px_var(--color-primary)]",
        )}
      />
      <span
        className={cn(
          "relative z-10 flex w-[4.6rem] items-center justify-center gap-1 text-note-sm tracking-[0.12em] transition-colors duration-300",
          auto ? "text-muted-foreground" : "text-primary",
        )}
      >
        <MicOff className="size-3" />
        MANUAL
      </span>
      <span
        className={cn(
          "relative z-10 flex w-[4.6rem] items-center justify-center gap-1 text-note-sm tracking-[0.12em] transition-colors duration-300",
          auto ? "text-accent" : "text-muted-foreground",
        )}
      >
        <Mic className={auto && mode.listening ? "size-3 pulse-dot" : "size-3"} />
        AUTO
      </span>
    </button>
  );
}
