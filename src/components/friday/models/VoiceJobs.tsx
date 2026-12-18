import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { preferences, sanitizeSttSize } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { models } from "@/lib/friday/models-engine";
import { STT_SIZE_MODEL, jobEffectLabel, jobsInGroup } from "@/lib/friday/model-jobs";
import { sttChoices } from "@/lib/friday/voice-engine/voice-choices";
import { speakingPickOf } from "@/components/friday/settings/voice-engines-model";
import { autoVoice, voicePickOptions, voicePickPatch, earOrder } from "@/lib/friday/models-voice";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";
import { ModelPanel } from "./ModelPanel";
import { useModelsJump } from "./use-models-jump";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";

const SELECT =
  "friday-select h-8 w-full min-w-0 rounded-ctl border border-border bg-surface px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @md:w-80";

/**
 * Voice > Manage > Voice jobs: the two voice jobs. Speech to text picks the speech size voice mode loads (the stored
 * `voice.sttSize`, the same value as Settings > Voice, written through the model store exactly as the old task list
 * did); Text to speech picks the speaking voice (the same manual pick as Voices (speak)). Which ear or voice is used
 * for each language is chosen in the Ears and Voices lists above.
 */
export function VoiceJobs() {
  const { facts, budget, refresh } = useVoiceFacts();
  const prefs = usePreferences();
  const jump = useModelsJump();
  const openSettings = useOpenVoiceSettings();
  const jobs = jobsInGroup("voice");
  const choices = useMemo(
    () => sttChoices({ budget, installed: facts.installed }),
    [budget, facts.installed],
  );
  const size = sanitizeSttSize(prefs.voice.sttSize);
  const speaking = speakingPickOf(prefs.voice);
  const options = useMemo(() => voicePickOptions(facts), [facts]);
  const auto = autoVoice(facts);
  const ears = earOrder(facts, "any");
  const ready = (label: string) => label === "Ready";

  return (
    <ModelPanel
      title="Voice jobs"
      hint="Speech to text and text to speech: the same choices as Settings > Voice"
    >
      <div className="space-y-3" data-voice-jobs="">
        <ul aria-label="Voice jobs" className="divide-y divide-border/60">
          {jobs.map((job) => {
            const effect = jobEffectLabel(job);
            return (
              <li
                key={job.id}
                data-voice-job={job.id}
                className="@container grid gap-2 px-1 py-2.5 @md:grid-cols-[12rem_minmax(0,1fr)] @md:items-start"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium">{job.label}</p>
                  <StatusPill label={effect.label} tone={effect.tone} />
                </div>
                <div className="min-w-0 space-y-1">
                  {job.id === "speech" ? (
                    <>
                      <select
                        aria-label={`Model for ${job.label}`}
                        className={SELECT}
                        value={size}
                        onChange={(event) => {
                          const next = sanitizeSttSize(event.target.value);
                          models.assign(
                            "speech",
                            next === "auto" ? null : (STT_SIZE_MODEL[next] ?? null),
                          );
                          refresh();
                        }}
                      >
                        {choices.map((choice) => (
                          <option key={choice.value} value={choice.value}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-meta-sm text-muted-foreground">
                        {size === "auto"
                          ? "Auto uses the size measured for this PC. "
                          : "A fixed size: it loads even when Auto would pick another. "}
                        Which ear listens for each language is chosen in Ears (hear you)
                        {ears.length ? `; today's order is ${ears.join(" > ")}` : ""}.
                      </p>
                    </>
                  ) : (
                    <>
                      <select
                        aria-label={`Model for ${job.label}`}
                        className={SELECT}
                        value={options.some((o) => o.value === speaking) ? speaking : "auto"}
                        onChange={(event) => {
                          preferences.setVoice(
                            voicePickPatch(
                              prefs.voice,
                              event.target.value as SpeakingEngineId | "auto",
                            ),
                          );
                          refresh();
                        }}
                      >
                        {options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                            {ready(option.stateLabel) ? "" : ` (${option.stateLabel})`}
                          </option>
                        ))}
                      </select>
                      <p className="text-meta-sm text-muted-foreground">
                        {speaking === "auto"
                          ? `Auto uses: ${auto ? auto.label.replace(/\s*\(.*$/, "") : "FRIDAY's own voice first, then the others"}. `
                          : "A pinned voice: it speaks first when it can. "}
                        Same choice as Voices (speak).
                      </p>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Go to Ears (hear you)"
            onClick={() => jump({ section: "voice", open: "ears" })}
          >
            Go to Ears
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Go to Voices (speak)"
            onClick={() => jump({ section: "voice", open: "voices" })}
          >
            Go to Voices
          </Button>
          <Button size="sm" variant="ghost" onClick={openSettings}>
            Open Settings &gt; Voice
          </Button>
        </div>
      </div>
    </ModelPanel>
  );
}
