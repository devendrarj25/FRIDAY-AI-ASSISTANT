/** Settings > Voice > Overview: whether she knows his voice. The recorder and its switches stand on the Privacy tab. */
import { UserRound } from "lucide-react";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useVoiceProfile } from "@/lib/friday/use-voice-profile";
import { ownerOnlyState } from "@/lib/friday/voice-profile";

export function MyVoiceLine() {
  const onlyMe = usePreferences().voice.ownerVoiceOnly === true;
  const profile = useVoiceProfile();
  const state = ownerOnlyState(profile);
  return (
    <HudPanel title="My voice" icon={UserRound} hint="so she can tell it is you">
      <div className="flex flex-wrap items-center justify-between gap-2" data-testid="my-voice">
        <p className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
          {state.ready
            ? onlyMe
              ? state.line
              : "She knows your voice. She answers other people too, but they get nothing of your memory, chats or files."
            : "Not set up. Eleven short sentences, about a minute, and she knows your voice."}
        </p>
        <StatusPill
          label={
            !state.ready ? "Not set up" : state.check === "neural" ? "Ready" : "Basic check only"
          }
          tone={!state.ready ? "muted" : state.check === "neural" ? "accent" : "warning"}
        />
      </div>
      <SettingLinks
        lead={onlyMe ? "Only answer my voice is on." : "Only answer my voice is off."}
        items={[
          {
            label: state.ready ? "Change it" : "Set up my voice",
            section: "voice",
            tab: "privacy",
            setting: state.ready ? "Only answer my voice" : "My voice",
          },
        ]}
      />
    </HudPanel>
  );
}
