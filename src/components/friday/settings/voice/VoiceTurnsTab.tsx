/** Settings > Voice > Turn taking: waiting, interrupting, first sound and tasks. */
import { ListTodo, Timer } from "lucide-react";
import { VoiceTimingCard } from "@/components/friday/settings/VoiceTimingCard";
import { ON_BY_DEFAULT_HINT } from "@/components/friday/settings/voice-settings-model";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Slider } from "@/components/ui/slider";
import { attentionWindowSeconds, clampAttentionSeconds } from "@/lib/friday/attention-window";
import { preferences, sanitizeVoiceEars } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { eagerTurnPatch } from "@/lib/friday/voice-duplicates";
import { VoiceTasksCard } from "./VoiceTasksCard";

export function VoiceTurnsTab() {
  const prefs = usePreferences();
  return (
    <>
      <VoiceTimingCard />
      <HudPanel
        title="Interrupting and speed"
        icon={Timer}
        hint="who talks when, and how soon she starts"
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <p className="label-xs text-muted-foreground">Attention window after wake</p>
              <span className="text-meta text-primary">{attentionWindowSeconds()} s</span>
            </div>
            <Slider
              aria-label="Attention window after wake"
              min={10}
              max={300}
              step={5}
              value={[attentionWindowSeconds()]}
              onValueChange={(next) =>
                preferences.setField(
                  "attentionWindow",
                  String(clampAttentionSeconds(Number(next[0] ?? 45))),
                )
              }
              onValueCommit={() => void preferences.flush()}
            />
          </div>
          <ToggleRow
            label="Ignore nods while she talks"
            hint="Auto mode. While she speaks, a short sound like 'hmm', 'haan' or 'theek hai' only lowers her volume for a moment; she stops for real words, 'wait', 'ruko', or your answer to her question. Off means any voice stops her at once. Unverified on your PC until you try it."
            on={prefs.voice.interruptGate.enabled !== false}
            onToggle={() =>
              preferences.setVoice({
                interruptGate: {
                  ...prefs.voice.interruptGate,
                  enabled: prefs.voice.interruptGate.enabled === false,
                },
              })
            }
          />
          <ToggleRow
            label="Start thinking before I finish speaking (experimental)"
            hint="Auto mode. She begins a draft answer while you are still finishing the sentence, and throws it away if you say more. It never acts on a draft and uses more CPU. Off by default and unverified on your PC until you try it."
            on={prefs.voice.eagerTurn === true}
            onToggle={() => {
              const patch = eagerTurnPatch(prefs.voice.eagerTurn !== true, prefs.voice.ears);
              preferences.setVoice({
                eagerTurn: patch.eagerTurn,
                ears: sanitizeVoiceEars(patch.ears),
              });
            }}
          />
          <ToggleRow
            label="Say a short acknowledgement while I work"
            hint="Auto mode. When a task takes a while, she says one short line (like 'On it') so you know she heard you. It only adds a spoken line; nothing leaves this PC. Off by default and unverified on your PC until you try it."
            on={prefs.voice.instantAck === true}
            onToggle={() => preferences.setVoice({ instantAck: prefs.voice.instantAck !== true })}
          />
          <ToggleRow
            label="Remember only what I heard when I cut her off"
            hint="When you interrupt a spoken reply, the conversation keeps the part you heard and notes that she was cut off, so the next answer does not assume you heard the rest. The whole reply stays in the saved conversation on this PC. On by default."
            on={prefs.voice.trimHistoryToPlayed !== false}
            onToggle={() =>
              preferences.setVoice({
                trimHistoryToPlayed: prefs.voice.trimHistoryToPlayed === false,
              })
            }
          />
          <ToggleRow
            label="Fast first clause (experimental)"
            hint={`Auto mode only. FRIDAY starts speaking after the first four to eight words, at a comma or a dash, instead of waiting for the end of the first sentence. Numbers, names like Dr. Sharma, links, code and quotations are never cut. Nothing leaves this PC; it only moves timing. ${ON_BY_DEFAULT_HINT}`}
            on={prefs.voice.fastFirstClause === true}
            onToggle={() =>
              preferences.setVoice({ fastFirstClause: prefs.voice.fastFirstClause !== true })
            }
          />
          <ToggleRow
            label="Realtime voice (experimental)"
            hint="Auto mode only. Closes a pause sooner and starts speaking at the first clause. Nothing leaves this PC; it only moves timing."
            on={prefs.voice.realtimeExperiment === true}
            onToggle={() =>
              preferences.setVoice({ realtimeExperiment: prefs.voice.realtimeExperiment !== true })
            }
          />
          <ToggleRow
            label="Warm up the voice when Auto mode starts"
            hint="Once the microphone is open, FRIDAY loads and tries her speech, voice, turn and kernel engines so your first question is not slow. Nothing is played, no microphone is added and nothing leaves this PC. It is skipped on the Lite profile and on battery, and a failure shows in Voice Doctor, not as an error. On by default."
            on={prefs.voice.prewarm !== false}
            onToggle={() => preferences.setVoice({ prewarm: prefs.voice.prewarm === false })}
          />
          <ToggleRow
            label="Play the local voice as raw samples (experimental)"
            hint={`Only for the local FRIDAY Voice. Skips the audio file and plays each clause through the gapless scheduler. If anything fails, that clause and the rest of the session play the old way, and Voice diagnostics says why. ${ON_BY_DEFAULT_HINT}`}
            on={prefs.voice.pcmPlayback === true}
            onToggle={() => preferences.setVoice({ pcmPlayback: prefs.voice.pcmPlayback !== true })}
          />
          <ToggleRow
            label="Pause listening during calls"
            hint="Teams, Zoom, Webex, and Skype. FRIDAY does not speak over the call."
            on={prefs.voice.pauseDuringCalls !== false}
            onToggle={() =>
              preferences.setVoice({ pauseDuringCalls: prefs.voice.pauseDuringCalls === false })
            }
          />
        </div>
      </HudPanel>
      <HudPanel title="Tasks while talking" icon={ListTodo}>
        <div className="space-y-3">
          <VoiceTasksCard />
        </div>
      </HudPanel>
    </>
  );
}
