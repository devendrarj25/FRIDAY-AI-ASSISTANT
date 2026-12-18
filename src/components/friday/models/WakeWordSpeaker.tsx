import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { roleEngines, wakeSpeakerView } from "@/lib/friday/models-voice";
import { ModelChipPill } from "./ModelChipPill";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { useVoiceprint } from "./voice/use-voiceprint";

/**
 * Voice > Manage > Wake word and speaker: what is listening for the wake word and whether a voiceprint is saved,
 * read-only. The wake word, the voiceprint and the speaker match switch are Settings > Voice's. A speaker match only
 * adds care and never approves an action.
 */
export function WakeWordSpeaker() {
  const { facts, refresh } = useVoiceFacts();
  const voice = usePreferences().voice;
  const wake = useAssistantSlice((s) => s.wakeEngine);
  const print = useVoiceprint();
  const openSettings = useOpenVoiceSettings();
  const view = wakeSpeakerView({
    wakeWord: voice.wakeWord,
    wake,
    enrolled: print.enrolled,
    recogniseMyVoice: voice.recogniseMyVoice,
    otherVoice: "",
  });
  const groups = [
    { label: "Wake word engines", engines: roleEngines("wake", facts) },
    { label: "Speaker match engines", engines: roleEngines("speaker", facts) },
  ];
  return (
    <ModelPanel
      title="Wake word and speaker"
      hint="Read-only. The wake word and the voiceprint are set in Settings > Voice"
    >
      <div className="space-y-3" data-voice-wake="">
        <ul className="space-y-1 text-sm" aria-label="Wake word and speaker match">
          <li className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <span className="text-muted-foreground">Wake word: </span>
              {view.wake.line}
            </span>
            <StatusPill
              label={view.wake.ready ? "Model listening" : "Transcript matcher"}
              tone={view.wake.ready ? "accent" : "muted"}
            />
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <span className="text-muted-foreground">Speaker match: </span>
              {view.speaker.line}
            </span>
            <StatusPill
              label={
                view.speaker.enrolled === null
                  ? "Not read yet"
                  : view.speaker.enrolled
                    ? "Enrolled"
                    : "No voiceprint"
              }
              tone={view.speaker.enrolled ? "accent" : "muted"}
            />
          </li>
        </ul>
        {groups.map((group) => (
          <section key={group.label} aria-label={group.label} className="space-y-1">
            <p className="label-xs text-muted-foreground">{group.label}</p>
            <ul className="space-y-1">
              {group.engines.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <span className="min-w-0">
                    {item.label}
                    {item.note ? (
                      <span className="block text-meta-sm text-muted-foreground">{item.note}</span>
                    ) : null}
                  </span>
                  <ModelChipPill chip={item.state} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        <p className="text-meta-sm text-muted-foreground">
          A speaker match never approves an action. The microphone is opened only in the title bar's
          Auto mode.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={openSettings}>
            Open Settings &gt; Voice
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Re-read the voiceprint"
            onClick={() => {
              print.refresh();
              refresh();
            }}
          >
            Re-read
          </Button>
        </div>
      </div>
    </ModelPanel>
  );
}
