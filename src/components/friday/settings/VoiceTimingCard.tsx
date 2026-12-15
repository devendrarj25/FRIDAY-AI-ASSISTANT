import { useState } from "react";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { EditField, SELECT_CLASS, TuneRow } from "@/components/friday/settings/fields";
import {
  clampPttTail,
  clampSpokenYesSec,
  END_OF_SPEECH_OPTIONS,
  endOfSpeechOf,
  endOfSpeechPatch,
  FOLLOW_UP_OPTIONS,
  followUpOptionOf,
  followUpSecOf,
  IDLE_AUTO_END_OPTIONS,
  otherAudioBlocked,
  otherAudioOf,
  otherAudioPatch,
  OTHER_AUDIO_OPTIONS,
  PTT_TAIL_RANGE,
  quietHoursAt,
  SPOKEN_YES_MAX_SEC,
  SPOKEN_YES_MIN_SEC,
  testWakeLine,
  WAKE_SENSITIVITIES,
  wakeSensitivityOf,
  wakeSensitivityPatch,
  type EndOfSpeech,
  type FollowUpOption,
  type OtherAudio,
  type WakeSensitivity,
} from "@/components/friday/settings/voice-timing-model";
import { desktopApi } from "@/lib/friday/desktop";
import { preferences, sanitizeIdleAutoEndSec } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { VOICE_LEXICON_FIX_PICKS } from "@/lib/friday/preferences";

const LEXICON_LABEL: Record<(typeof VOICE_LEXICON_FIX_PICKS)[number], string> = {
  off: "Off: heard words are left as they are",
  hints: "Hints: the brain is told what a word probably was (default)",
  apply: "Apply: the words are rewritten",
};

/**
 * Settings > Voice > Timing and listening. Every row writes a key that already exists or one declared for this page;
 * Off is a real choice for the follow-up window, the idle end and quiet hours. Nothing here opens the microphone.
 */
export function VoiceTimingCard() {
  const prefs = usePreferences();
  const voice = prefs.voice;
  const [wakeLine, setWakeLine] = useState("");
  // The quiet-hours line is read when the page opens; changing the schedule re-reads it.
  const [openedAt] = useState(() => Date.now());
  const sensitivity = wakeSensitivityOf(voice.wake);
  const testSensitivity: WakeSensitivity = sensitivity === "custom" ? "normal" : sensitivity;
  const wakeResult = wakeLine.trim()
    ? testWakeLine(wakeLine, voice.wakeWord, testSensitivity)
    : null;
  const quietOn = prefs.toggles["quietHours"] === true;
  const quiet = quietHoursAt(
    {
      enabled: quietOn,
      start: prefs.fields["quietStart"] || "22:00",
      end: prefs.fields["quietEnd"] || "07:00",
    },
    openedAt,
  );
  const api = desktopApi();
  const capability = { duck: Boolean(api?.duckAudio), pause: false };
  const otherAudio = otherAudioOf(voice);
  const idle = sanitizeIdleAutoEndSec(voice.idleAutoEndSec);
  const idleKnown = IDLE_AUTO_END_OPTIONS.some((row) => row.sec === idle);

  return (
    <HudPanel title="Listening and timing" hint="wake, follow-ups, pauses, quiet hours">
      <div className="space-y-3" data-testid="voice-timing-card">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label-xs text-muted-foreground">Wake sensitivity</span>
            <select
              value={sensitivity === "custom" ? "normal" : sensitivity}
              onChange={(event) =>
                preferences.setVoice({
                  wake: wakeSensitivityPatch(event.target.value as WakeSensitivity, voice.wake),
                })
              }
              className={SELECT_CLASS}
            >
              {WAKE_SENSITIVITIES.map((row) => (
                <option key={row.id} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              {sensitivity === "custom"
                ? "The wake gates were tuned by hand; picking one here replaces them."
                : WAKE_SENSITIVITIES.find((row) => row.id === sensitivity)?.hint}
            </span>
          </label>
          <div>
            <EditField
              label="Try the wake word (what the ear might write)"
              value={wakeLine}
              onChange={setWakeLine}
            />
            <p role="status" className="mt-1 text-meta-sm text-muted-foreground">
              {wakeResult
                ? wakeResult.line
                : "This tests the transcript matcher only. It does not open the microphone."}
            </p>
          </div>
          <label className="block">
            <span className="label-xs text-muted-foreground">
              Follow-up window after she answers
            </span>
            <select
              value={followUpOptionOf(voice.addressWindowSec)}
              onChange={(event) =>
                preferences.setVoice({
                  addressWindowSec: followUpSecOf(event.target.value as FollowUpOption),
                })
              }
              className={SELECT_CLASS}
            >
              {FOLLOW_UP_OPTIONS.map((row) => (
                <option key={row.id} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Off means every request needs the wake word again.
            </span>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">
              How long she waits after you stop
            </span>
            <select
              value={endOfSpeechOf(voice.ears)}
              onChange={(event) => {
                const patch = endOfSpeechPatch(event.target.value as EndOfSpeech);
                preferences.setVoice({
                  ears: { ...voice.ears, eagerness: patch.eagerness },
                  turn: { ...voice.turn, maxWaitMs: patch.maxWaitMs },
                });
              }}
              className={SELECT_CLASS}
            >
              {END_OF_SPEECH_OPTIONS.map((row) => (
                <option key={row.id} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Quick answers sooner but may cut a slow speaker; Patient waits for a long pause.
            </span>
          </label>
          <TuneRow
            label="Spoken yes lasts"
            value={clampSpokenYesSec(voice.approvalTtlSec)}
            min={SPOKEN_YES_MIN_SEC}
            max={SPOKEN_YES_MAX_SEC}
            step={5}
            detail={`${clampSpokenYesSec(voice.approvalTtlSec)} s`}
            onChange={(approvalTtlSec) =>
              preferences.setVoice({ approvalTtlSec: clampSpokenYesSec(approvalTtlSec) })
            }
          />
          <TuneRow
            label="Push-to-talk tail"
            value={clampPttTail(voice.pttTailMs)}
            min={PTT_TAIL_RANGE.min}
            max={PTT_TAIL_RANGE.max}
            step={PTT_TAIL_RANGE.step}
            detail={`${clampPttTail(voice.pttTailMs)} ms`}
            onChange={(pttTailMs) => preferences.setVoice({ pttTailMs: clampPttTail(pttTailMs) })}
          />
          <label className="block">
            <span className="label-xs text-muted-foreground">
              End Auto mode when nothing happens
            </span>
            <select
              value={String(idle)}
              onChange={(event) =>
                preferences.setVoice({
                  idleAutoEndSec: sanitizeIdleAutoEndSec(Number(event.target.value)),
                })
              }
              className={SELECT_CLASS}
            >
              {IDLE_AUTO_END_OPTIONS.map((row) => (
                <option key={row.sec} value={String(row.sec)} className="bg-background">
                  {row.label}
                </option>
              ))}
              {idleKnown ? null : (
                <option value={String(idle)} className="bg-background">
                  {Math.round(idle / 60)} minutes
                </option>
              )}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Warns 30 seconds before it ends, then closes only this Auto session (the app stays
              open). Speech, a running task or a spoken reply keeps it going. It never opens the
              microphone.
            </span>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">
              Lower other audio while FRIDAY speaks
            </span>
            <select
              aria-label="Lower other audio while FRIDAY speaks"
              value={otherAudio}
              onChange={(event) =>
                preferences.setVoice(otherAudioPatch(event.target.value as OtherAudio))
              }
              className={SELECT_CLASS}
            >
              {OTHER_AUDIO_OPTIONS.map((row) => {
                const blocked = otherAudioBlocked(row.id, capability);
                return (
                  <option
                    key={row.id}
                    value={row.id}
                    disabled={blocked !== "" && row.id !== otherAudio}
                    className="bg-background"
                  >
                    {row.label}
                    {blocked ? " (not available)" : ""}
                  </option>
                );
              })}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              {otherAudioBlocked(otherAudio, capability) ||
                "Lower it turns other apps down while she speaks. Pause media is saved but unverified on Windows. Quiet hours leave other apps alone."}
            </span>
          </label>
        </div>

        <div className="space-y-2">
          <ToggleRow
            label="Quiet hours"
            hint={quiet.line}
            on={quietOn}
            onToggle={() => preferences.setToggle("quietHours", !quietOn)}
          />
          {quietOn ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <EditField
                label="Quiet from (24-hour, for example 22:00)"
                value={prefs.fields["quietStart"] || "22:00"}
                onChange={(value) => preferences.setField("quietStart", value)}
              />
              <EditField
                label="Quiet until (for example 07:00)"
                value={prefs.fields["quietEnd"] || "07:00"}
                onChange={(value) => preferences.setField("quietEnd", value)}
              />
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <ToggleRow
            label="Fix a restarted phrase"
            hint="'No, I mean...' keeps only the last version of what you said. On by default."
            on={voice.understanding.selfRepair}
            onToggle={() =>
              preferences.setVoice({
                understanding: {
                  ...voice.understanding,
                  selfRepair: !voice.understanding.selfRepair,
                },
              })
            }
          />
          <ToggleRow
            label="Quick lane for short commands"
            hint="A short known command skips the full thinking turn. On by default."
            on={voice.understanding.commandLane}
            onToggle={() =>
              preferences.setVoice({
                understanding: {
                  ...voice.understanding,
                  commandLane: !voice.understanding.commandLane,
                },
              })
            }
          />
          <label className="block">
            <span className="label-xs text-muted-foreground">
              Correct heard words from my lexicon
            </span>
            <select
              value={voice.understanding.lexiconFix}
              onChange={(event) =>
                preferences.setVoice({
                  understanding: {
                    ...voice.understanding,
                    lexiconFix: event.target.value as (typeof VOICE_LEXICON_FIX_PICKS)[number],
                  },
                })
              }
              className={SELECT_CLASS}
            >
              {VOICE_LEXICON_FIX_PICKS.map((id) => (
                <option key={id} value={id} className="bg-background">
                  {LEXICON_LABEL[id]}
                </option>
              ))}
            </select>
          </label>
          <ToggleRow
            label="Let her use what she overheard in a cloud prompt"
            hint="Off by default. Even when on, Privacy mode keeps overheard lines on this PC."
            on={voice.allowAmbientCloud === true}
            onToggle={() =>
              preferences.setVoice({ allowAmbientCloud: voice.allowAmbientCloud !== true })
            }
          />
        </div>
      </div>
    </HudPanel>
  );
}
