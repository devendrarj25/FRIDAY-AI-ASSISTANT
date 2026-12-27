import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { preferences, sanitizeSttSize } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { models } from "@/lib/friday/models-engine";
import { STT_SIZE_MODEL, jobEffectLabel, jobsInGroup } from "@/lib/friday/model-jobs";
import { sttChoices } from "@/lib/friday/voice-engine/voice-choices";
import { speakingPickOf } from "@/components/friday/settings/voice-engines-model";
import { autoVoice, voicePickOptions, voicePickPatch, earOrder } from "@/lib/friday/models-voice";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";

const SELECT =
  "friday-select h-8 w-full min-w-0 rounded-ctl border border-border bg-surface px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @md:w-80";

/**
 * The one model pick at the head of each voice list. Ears: the speech size voice mode loads (the stored
 * `voice.sttSize`, written through the model store). Voices: the speaking voice (the same manual pick as `Use` in the
 * list under it). Which ear hears each language is chosen in the list.
 */
export function VoiceJobs({ section }: { section: "ears" | "voices" }) {
  const { facts, budget, refresh } = useVoiceFacts();
  const prefs = usePreferences();
  const openSettings = useOpenVoiceSettings(section === "ears" ? "hearing" : "overview");
  const jobs = jobsInGroup("voice").filter(
    (job) => job.id === (section === "ears" ? "speech" : "voice"),
  );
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
    <HudPanel
      title={section === "ears" ? "Speech to text" : "Text to speech"}
      hint={section === "ears" ? "how large her ear is" : "which voice speaks"}
    >
      <div className="space-y-3" data-voice-jobs={section}>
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
                        Which ear listens for each language is chosen in the list below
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
                        Use in the list below sets the same choice.
                      </p>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={openSettings}>
            {section === "ears" ? "Open Settings > Voice" : "Make or upload a voice"}
          </Button>
        </div>
      </div>
    </HudPanel>
  );
}
