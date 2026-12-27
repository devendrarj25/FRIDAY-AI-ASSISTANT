import { useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Mic, RotateCcw, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, SegmentedControl } from "@/components/friday/ui";
import { SELECT_CLASS, TuneRow } from "@/components/friday/settings/fields";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { MOOD_OPTIONS } from "@/components/friday/settings/voice-identity-model";
import {
  HER_VOICE_GROUPS,
  hearHerVoice,
  herVoiceRows,
  herVoiceValue,
  ownVoiceList,
  pickHerVoice,
  type HerVoiceGroup,
} from "@/lib/friday/her-voice";
import { preferences } from "@/lib/friday/preferences";
import { useHearBlocked } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { SYNTHETIC_VOICE_NOTE } from "@/lib/friday/voice-engine/friday-voice-profile";
import { cleanMood } from "@/lib/friday/voice-engine/identity-prefs";
import { cleanReplyLength, REPLY_LENGTH_OPTIONS } from "@/lib/friday/voice-engine/spoken-manner";
import {
  applyVoicePreset,
  oldVoiceFileNote,
  resetToBestVoice,
  setVoiceDelivery,
} from "@/lib/friday/voice-library";
import {
  PITCH_LIMIT_ST,
  pitchFactor,
  pitchLine,
  pitchSemitones,
  PREVIEW_LINES,
} from "@/lib/friday/voice-presets";
import { MakeVoiceDialog } from "./voice/MakeVoiceDialog";
import { UploadVoiceDialog } from "./voice/UploadVoiceDialog";

const GROUPS: readonly HerVoiceGroup[] = ["friday", "mine", "other"];

/** The range that sounds right with FRIDAY's own voice; a pace stored beyond it stays, and the slider shows its end. */
const PACE = { min: 0.8, max: 1.25 };

/**
 * Settings > Voice > FRIDAY's voice: the one place for how she sounds. Which voice speaks (her own, her sisters, his own
 * voices, then the other engines), her mood, pace, pitch and volume, how long she answers, and the way back to her own
 * voice. Every Hear button speaks with the voice that a real reply would use now.
 */
export function FridayVoice() {
  const voice = usePreferences().voice;
  const own = useSyncExternalStore(
    ownVoiceList.subscribe,
    ownVoiceList.getSnapshot,
    ownVoiceList.getSnapshot,
  );
  const hearBlocked = useHearBlocked();
  const [hearing, setHearing] = useState("");
  const rows = useMemo(() => herVoiceRows(voice.models ?? [], own), [voice.models, own]);
  const value = herVoiceValue(voice);
  const row = rows.find((one) => one.value === value) ?? rows[0]!;
  const mood = cleanMood(voice.voiceMood);
  const oldFile = oldVoiceFileNote();

  const hear = (line: string, lang: "hi-IN" | "en-IN", id: string) => {
    const why = hearHerVoice(row, line, lang);
    if (why) toast.error(why);
    else {
      setHearing(id);
      window.setTimeout(() => setHearing(""), 1500);
    }
  };
  const hearTitle = hearBlocked || undefined;
  const hearButton = (label: string, line: string, lang: "hi-IN" | "en-IN") => (
    <Button
      size="sm"
      variant="outline"
      disabled={hearBlocked !== "" || hearing === label}
      title={hearTitle}
      onClick={() => hear(line, lang, label)}
    >
      <Mic className="size-4" /> {label}
    </Button>
  );

  return (
    <HudPanel title="FRIDAY's voice" hint="how she sounds and how much she says">
      <div className="space-y-3" data-testid="her-voice">
        <div>
          <label className="block">
            <span className="label-xs text-muted-foreground">Local voice</span>
            <select
              value={row.value}
              onChange={(event) => {
                const next = rows.find((one) => one.value === event.target.value);
                if (next) pickHerVoice(next);
              }}
              className={SELECT_CLASS}
            >
              {GROUPS.map((group) => {
                const inside = rows.filter((one) => one.group === group);
                return inside.length ? (
                  <optgroup key={group} label={HER_VOICE_GROUPS[group]}>
                    {inside.map((one) => (
                      <option
                        key={one.value || "friday"}
                        value={one.value}
                        className="bg-background"
                      >
                        {one.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </select>
          </label>
          <p className="mt-1 text-meta-sm text-muted-foreground">
            {row.label}: {row.hint}. {SYNTHETIC_VOICE_NOTE}
          </p>
          {oldFile ? (
            <p role="status" className="mt-1 text-meta-sm text-warning">
              {oldFile}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={hearBlocked !== "" || hearing === "voice"}
            title={hearTitle}
            onClick={() => hear(PREVIEW_LINES.hinglish, "hi-IN", "voice")}
          >
            <Volume2 className="size-4" /> Hear Hinglish
          </Button>
          {hearButton("Hear Hindi", PREVIEW_LINES.hi, "hi-IN")}
          {hearButton("Hear English", PREVIEW_LINES.en, "en-IN")}
          <MakeVoiceDialog onMade={() => void ownVoiceList.refresh()} />
          <UploadVoiceDialog onMade={() => void ownVoiceList.refresh()} />
        </div>

        <div>
          <p className="label-xs text-muted-foreground">How she sounds (mood)</p>
          <SegmentedControl
            label="How she sounds (mood)"
            value={mood || "auto"}
            options={MOOD_OPTIONS.map((one) => ({ id: one.id || "auto", label: one.label }))}
            onChange={(next) => applyVoicePreset(next === "auto" ? "" : cleanMood(next))}
            className="mt-1 flex-wrap"
          />
          <p className="mt-1 text-meta-sm text-muted-foreground">
            {MOOD_OPTIONS.find((one) => one.id === mood)?.hint}{" "}
            {row.group === "friday" && row.value === ""
              ? ""
              : "This voice has one clip, so the mood changes her pace, pitch and words."}
            {voice.voicePreset === "custom" ? " Your sliders come on top." : ""}
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <TuneRow
            label="Speaking rate"
            value={Math.min(PACE.max, Math.max(PACE.min, voice.rate))}
            min={PACE.min}
            max={PACE.max}
            detail={`${voice.rate.toFixed(2)}x`}
            onChange={(rate) => setVoiceDelivery({ rate })}
          />
          <TuneRow
            label="Pitch"
            value={pitchSemitones(voice.pitch)}
            min={-PITCH_LIMIT_ST}
            max={PITCH_LIMIT_ST}
            step={0.25}
            detail={pitchLine(voice.pitch)}
            onChange={(semitones) => setVoiceDelivery({ pitch: pitchFactor(semitones) })}
          />
          <TuneRow
            label="Volume"
            value={voice.volume}
            min={0}
            max={1}
            detail={`${Math.round(voice.volume * 100)}%`}
            onChange={(volume) => setVoiceDelivery({ volume })}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="label-xs text-muted-foreground">Spoken answers</p>
            <p className="text-meta-sm text-muted-foreground">
              {
                REPLY_LENGTH_OPTIONS.find((one) => one.id === cleanReplyLength(voice.replyLength))
                  ?.hint
              }{" "}
              The whole answer is always on the screen.
            </p>
          </div>
          <SegmentedControl
            label="Spoken answers"
            value={cleanReplyLength(voice.replyLength)}
            options={REPLY_LENGTH_OPTIONS}
            onChange={(replyLength) => preferences.setVoice({ replyLength })}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              resetToBestVoice();
              void preferences.flush();
              toast.success("FRIDAY's voice is back to her own, on Auto mood");
            }}
          >
            <RotateCcw className="size-4" /> Reset to the best voice
          </Button>
        </div>
        <SettingLinks
          lead="Rename, export or remove a voice, and how words are said:"
          items={[{ label: "Voices & words", section: "voice", tab: "library" }]}
        />
      </div>
    </HudPanel>
  );
}
