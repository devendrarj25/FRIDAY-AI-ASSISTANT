import { lazy, Suspense } from "react";
import { Cloud, Cpu } from "lucide-react";
import { LiveTalkLine } from "@/components/friday/LiveTalkLine";
import { LoadingState } from "@/components/friday/ui";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { preferences } from "@/lib/friday/preferences";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { voiceModeOf } from "@/lib/friday/voice-engine/voice-setup";
import { VOICE_MODE_LABEL, voiceModeTitle } from "@/lib/friday/voice-quick";
import { cn } from "@/lib/utils";

/** The control of Settings, Voice. It loads with the first press, not with the window. */
const VoiceModePicker = lazy(() =>
  import("@/components/friday/settings/VoiceModePicker").then((m) => ({
    default: m.VoiceModePicker,
  })),
);

function VoiceModePanel() {
  const { state, refresh } = useSharedVoiceStatus();
  const liveWanted = usePreferences().voice.liveConversation === true;
  return (
    <div className="max-h-[60vh] space-y-3 overflow-y-auto">
      <Suspense fallback={<LoadingState label="Reading the voice settings…" rows={2} />}>
        <VoiceModePicker
          state={state}
          onRetry={refresh}
          onChanged={() => void preferences.flush().then(refresh)}
        />
      </Suspense>
      {liveWanted ? <LiveTalkLine /> : null}
    </div>
  );
}

/**
 * Where voice runs, on the bar: Auto, Local, Cloud, Hybrid or Custom. The word is read from hearing, the brain and
 * speaking together, and a press opens the one control that sets all three (and asks before his voice leaves this PC).
 */
export function VoiceModeChip() {
  const mode = voiceModeOf(usePreferences().voice);
  const phase = useAssistantSlice((state) => state.live.phase);
  const live = phase === "live";
  const talk = live ? "live" : phase === "starting" ? "connecting" : "";
  const Icon = live || mode === "cloud" ? Cloud : Cpu;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-voice-mode={mode}
          aria-label={`Voice mode: ${VOICE_MODE_LABEL[mode]}${talk ? `, ${talk}` : ""}`}
          title={talk ? `${voiceModeTitle(mode)} Live talk: ${talk}.` : voiceModeTitle(mode)}
          className={cn(
            "friday-btn inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ctl border px-2 text-meta-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
            mode === "local"
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-primary/25 bg-primary/5 text-primary hover:border-primary/40",
          )}
        >
          <Icon className="size-3 shrink-0" aria-hidden="true" />
          <span className="text-meta-sm">
            Voice: {VOICE_MODE_LABEL[mode]}
            {/* Connecting takes a moment: a short sign, so the model chip beside it keeps its place. */}
            {live ? " · live" : talk ? " · …" : ""}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="voice-glass-menu w-[min(30rem,92vw)] p-3">
        <VoiceModePanel />
      </PopoverContent>
    </Popover>
  );
}
