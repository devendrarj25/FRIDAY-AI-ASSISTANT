/** Settings > Voice: one tab per job. No tab opens the microphone; only Auto mode does. */
import type { ComponentType } from "react";
import type { VoiceTab } from "@/lib/friday/settings-sections";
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

export function VoiceSettings({ tab }: { tab: VoiceTab }) {
  const Tab = TABS[tab];
  return <Tab />;
}
