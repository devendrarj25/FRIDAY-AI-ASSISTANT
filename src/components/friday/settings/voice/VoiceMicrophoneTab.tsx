/** Settings > Voice > Microphone: devices, clean-up and what is measured. It never opens the microphone. */
import { Mic, Settings2, ShieldCheck } from "lucide-react";
import { PermissionPrompt } from "@/components/friday/PermissionsPanel";
import { VoiceAudioPickers } from "@/components/friday/settings/VoiceAudioPickers";
import { VoiceAudioPlanCard } from "@/components/friday/settings/VoiceAudioPlanCard";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { desktopApi } from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  ownerAcceptanceSteps,
  voiceReadinessNote,
  voiceSelfTestPlan,
} from "@/lib/friday/voice-doctor";

/** Opens a page of Windows Settings; only the desktop app can. */
const openWindows = (page: string) => {
  const open = desktopApi()?.openExternalUrl;
  if (open) void open(`ms-settings:${page}`);
  else toast.info("Windows Settings opens from the FRIDAY desktop app");
};

export function VoiceMicrophoneTab() {
  const prefs = usePreferences();
  return (
    <>
      <HudPanel title="Microphone and speaker" icon={Mic} hint="used by Auto mode">
        <div className="space-y-3">
          <VoiceAudioPickers part="devices" />
          <ToggleRow
            label="Cancel her own voice from the microphone (experimental)"
            hint="Auto mode. Her own voice is subtracted from what the microphone hears, so you can interrupt her without a headset. Runs on this PC and plays nothing extra. Off by default and unverified on your PC until you try it."
            on={prefs.voice.echoReference === true}
            onToggle={() =>
              preferences.setVoice({ echoReference: prefs.voice.echoReference !== true })
            }
          />
        </div>
      </HudPanel>
      <VoiceAudioPlanCard />
      <HudPanel title="Voice check" hint="Windows permissions and the live check">
        <div>
          <PermissionPrompt id="microphone" />
          <p className="mt-1 text-meta text-muted-foreground">
            {voiceSelfTestPlan().join(" → ")}. This page does not open the microphone. The live
            check runs in Auto mode.
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-meta text-muted-foreground">
            {ownerAcceptanceSteps().map((step) => (
              <li key={step}>{step.replace(/^\d+\.\s*/, "")}</li>
            ))}
          </ol>
          <p className="mt-2 text-meta text-muted-foreground">
            {voiceReadinessNote("").includes("Flow resume")
              ? "A simulated clean PC reaches listening again. This page still does not open the microphone."
              : "The simulated voice flow did not finish. Doctor has the detail."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => openWindows("privacy-microphone")}>
              <ShieldCheck className="size-4" />
              Windows microphone privacy
            </Button>
            <Button size="sm" variant="outline" onClick={() => openWindows("sound")}>
              <Settings2 className="size-4" />
              Sound input settings
            </Button>
          </div>
        </div>
      </HudPanel>
    </>
  );
}
