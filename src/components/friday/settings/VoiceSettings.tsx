/** Settings > Voice: one tab per job. No tab opens the microphone by itself; only Auto mode does. */
import type { ComponentType } from "react";
import { Button } from "@/components/ui/button";
import { assistantMode } from "@/lib/friday/assistant-mode";
import type { VoiceTab } from "@/lib/friday/settings-sections";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { VoiceCleanupTab } from "./voice/VoiceCleanupTab";
import { VoiceCloudTab } from "./voice/VoiceCloudTab";
import { VoiceEnginesTab } from "./voice/VoiceEnginesTab";
import { VoiceHearingTab } from "./voice/VoiceHearingTab";
import { VoiceLibraryTab } from "./voice/VoiceLibraryTab";
import { VoiceMicrophoneTab } from "./voice/VoiceMicrophoneTab";
import { VoiceOverviewTab } from "./voice/VoiceOverviewTab";
import { VoicePrivacyTab } from "./voice/VoicePrivacyTab";
import { VoiceSpeakingTab } from "./voice/VoiceSpeakingTab";
import { VoiceTurnsTab } from "./voice/VoiceTurnsTab";

const TABS: Record<VoiceTab, ComponentType> = {
  overview: VoiceOverviewTab,
  hearing: VoiceHearingTab,
  speaking: VoiceSpeakingTab,
  library: VoiceLibraryTab,
  microphone: VoiceMicrophoneTab,
  cleanup: VoiceCleanupTab,
  turns: VoiceTurnsTab,
  engines: VoiceEnginesTab,
  cloud: VoiceCloudTab,
  privacy: VoicePrivacyTab,
};

/** The tabs with Hear, Preview and Test buttons: she speaks there only in Auto mode, so the switch stands above them. */
const HEARS_HER = new Set<VoiceTab>(["overview", "speaking", "library", "cloud"]);

function HearHerInAuto() {
  const auto = useAssistantSlice((state) => state.mode === "auto");
  const muted = useAssistantSlice((state) => state.muted);
  if (auto && !muted) return null;
  if (auto)
    return (
      <div className="hud-tile flex flex-wrap items-center justify-between gap-2 rounded-ctl px-3 py-2">
        <span className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
          Voice is muted, so the Hear and Test buttons stay silent.
        </span>
        <Button size="sm" variant="outline" onClick={() => assistantMode.setMuted(false)}>
          Unmute to hear her
        </Button>
      </div>
    );
  return (
    <div className="hud-tile flex flex-wrap items-center justify-between gap-2 rounded-ctl px-3 py-2">
      <span className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
        The Hear and Test buttons work in Auto mode, because FRIDAY does not speak in Chat. Auto
        also opens the microphone.
      </span>
      <Button size="sm" variant="outline" onClick={() => assistantMode.setMode("auto")}>
        Turn on Auto to hear her
      </Button>
    </div>
  );
}

export function VoiceSettings({ tab }: { tab: VoiceTab }) {
  const Tab = TABS[tab];
  return (
    <>
      {HEARS_HER.has(tab) ? <HearHerInAuto /> : null}
      <Tab />
    </>
  );
}
