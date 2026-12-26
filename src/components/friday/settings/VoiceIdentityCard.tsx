import { useId, useState } from "react";
import { Volume2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { SELECT_CLASS, TuneRow } from "@/components/friday/settings/fields";
import {
  engineVoiceOf,
  engineVoicePatch,
  loudnessLine,
  LOUDNESS_TRIM_RANGE,
  mapEngines,
  MOOD_OPTIONS,
  offlineFallback,
  voicesForLanguage,
} from "@/components/friday/settings/voice-identity-model";
import {
  REPLY_LANGUAGES,
  replyLanguageOf,
  replyLanguagePatch,
  type ReplyLanguage,
} from "@/components/friday/settings/voice-timing-model";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { useManualEngineFacts } from "@/lib/friday/use-manual-engine-facts";
import { speakingNowWith } from "@/lib/friday/voice-library";
import { cleanMood } from "@/lib/friday/voice-engine/identity-for";
import { cleanReplyLength, REPLY_LENGTH_OPTIONS } from "@/lib/friday/voice-engine/spoken-manner";
import { speakingEngineRows } from "@/lib/friday/voice-engine/speaking-engines";
import {
  engineVoiceOptions,
  hearVoice,
  type VoiceOption,
} from "@/lib/friday/voice-engine/voice-preview";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";

type Listing =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "error"; error: string }
  | { phase: "ready"; voices: VoiceOption[]; source: string };

/** One engine's voices: listed from where they really come from (never typed here), one pick per language, and Hear. */
function EngineVoicePicker({
  engine,
  label,
  available,
  reason,
  autoMode,
}: {
  engine: SpeakingEngineId;
  label: string;
  available: boolean;
  reason: string;
  autoMode: boolean;
}) {
  const id = useId();
  const prefs = usePreferences();
  const [listing, setListing] = useState<Listing>({ phase: "idle" });
  const [hearing, setHearing] = useState("");
  const voice = prefs.voice;

  const load = () => {
    setListing({ phase: "loading" });
    void engineVoiceOptions(engine)
      .then((out) =>
        setListing(
          out.ok
            ? { phase: "ready", voices: out.voices, source: out.source }
            : { phase: "error", error: out.error },
        ),
      )
      .catch((error: unknown) =>
        setListing({ phase: "error", error: String((error as Error)?.message || error) }),
      );
  };

  const choose = (language: "hi" | "en", voiceId: string) => {
    preferences.setVoice(engineVoicePatch(voice, engine, language, voiceId));
  };

  const hear = (language: "hi" | "en") => {
    setHearing(language);
    void hearVoice(engine, engineVoiceOf(voice.engineVoices, engine, language), language)
      .then((out) => {
        if (!out.ok) toast.error(out.reason);
      })
      .catch((error: unknown) => toast.error(String((error as Error)?.message || error)))
      .finally(() => setHearing(""));
  };

  const single = listing.phase === "error" && /single voice/i.test(listing.error);
  return (
    <li
      className="space-y-1.5 rounded-ctl border border-border p-2"
      data-testid={`voice-map-${engine}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-xs text-foreground">{label}</span>
        <div className="flex items-center gap-2">
          <StatusPill
            label={available ? "Can speak now" : "Not now"}
            tone={available ? "accent" : "muted"}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={listing.phase === "loading"}
            aria-label={`Choose the voices of ${label}`}
            onClick={load}
          >
            {listing.phase === "ready" ? "Reload voices" : "Choose voices"}
          </Button>
        </div>
      </div>
      {!available ? (
        <p className="text-meta-sm text-muted-foreground">
          {reason}. You can still choose its voices.
        </p>
      ) : null}
      {listing.phase === "loading" ? <LoadingState label="Reading the voices…" rows={0} /> : null}
      {single ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          This engine has a single voice.
        </p>
      ) : listing.phase === "error" ? (
        <ErrorState
          title={`The voices of ${label} did not load`}
          error={listing.error}
          onRetry={load}
          className="py-2"
        />
      ) : null}
      {listing.phase === "ready" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {(["hi", "en"] as const).map((language) => {
            const options = voicesForLanguage(listing.voices, language);
            const current = engineVoiceOf(voice.engineVoices, engine, language);
            const known = options.some((option) => option.id === current);
            return (
              <div key={language}>
                <label htmlFor={`${id}-${language}`} className="label-xs text-muted-foreground">
                  {language === "hi" ? "Hindi voice" : "English voice"} ({label})
                </label>
                <div className="flex items-center gap-1">
                  <select
                    id={`${id}-${language}`}
                    value={known ? current : ""}
                    onChange={(event) => choose(language, event.target.value)}
                    className={SELECT_CLASS}
                  >
                    <option value="" className="bg-background">
                      The engine's own default
                    </option>
                    {options.map((option) => (
                      <option key={option.id} value={option.id} className="bg-background">
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!autoMode || hearing !== ""}
                    aria-label={`Hear ${language === "hi" ? "Hindi" : "English"} ${label}`}
                    title={
                      autoMode ? "Hear a short sample" : "Hearing a voice works in Auto mode only"
                    }
                    onClick={() => hear(language)}
                  >
                    <Volume2 className="size-4" />
                  </Button>
                </div>
                {current && !known ? (
                  <p className="mt-1 text-meta-sm text-warning">
                    The saved voice ({current}) is not in this list now, so the engine's default
                    speaks.
                  </p>
                ) : null}
              </div>
            );
          })}
          <p className="text-meta-sm text-muted-foreground sm:col-span-2">
            Listed from {listing.source}. A voice picked here is the one FRIDAY uses on this engine.
          </p>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Settings > Voice > FRIDAY voice card. One identity on every engine: the live "Speaking now with" line (the engine
 * that really spoke last, and why another did when a better one could not), the engine that would speak offline, the
 * reply language, how she sounds (mood and loudness trim) and one voice per engine and language. A paid or
 * unknown-cost voice stays hidden until paid access is on, and an online voice is never offered under Privacy mode.
 */
export function VoiceIdentityCard() {
  const prefs = usePreferences();
  const voice = prefs.voice;
  const { facts } = useManualEngineFacts();
  // Re-read the route line whenever a reply was spoken; the route itself is remembered by the speak path.
  useAssistantSlice(
    (state) => `${state.tts.engine ?? ""}|${state.tts.voice}|${state.tts.lastSpokenAt ?? 0}`,
  );
  const autoMode = useAssistantSlice((state) => state.mode === "auto");
  const now = speakingNowWith();
  const offline = offlineFallback(facts.speaking);
  const rows = mapEngines(speakingEngineRows(facts.speaking));
  const language = replyLanguageOf(voice);

  return (
    <HudPanel title="FRIDAY voice" hint="one identity on every engine">
      <div className="space-y-3" data-testid="voice-identity-card">
        <div className="space-y-1" role="status" aria-live="polite">
          <p className="text-sm text-foreground">{now.line}</p>
          {now.note ? <p className="text-meta-sm text-warning">{now.note}</p> : null}
          <p className="text-meta-sm text-muted-foreground">{offline.line}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label-xs text-muted-foreground">Reply language</span>
            <select
              value={language}
              onChange={(event) =>
                preferences.setVoice(replyLanguagePatch(event.target.value as ReplyLanguage, voice))
              }
              className={SELECT_CLASS}
            >
              {REPLY_LANGUAGES.map((row) => (
                <option key={row.id} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Auto follows the language of each turn; Hinglish mixes Hindi and English in one reply.
            </span>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">How she sounds (mood)</span>
            <select
              value={cleanMood(voice.voiceMood)}
              onChange={(event) =>
                preferences.setVoice({ voiceMood: cleanMood(event.target.value) })
              }
              className={SELECT_CLASS}
            >
              {MOOD_OPTIONS.map((row) => (
                <option key={row.id || "auto"} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              {MOOD_OPTIONS.find((row) => row.id === voice.voiceMood)?.hint} The same mood is asked
              of every engine that can follow it, and she words her answers to match.
            </span>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">Spoken answers</span>
            <select
              value={cleanReplyLength(voice.replyLength)}
              onChange={(event) =>
                preferences.setVoice({ replyLength: cleanReplyLength(event.target.value) })
              }
              className={SELECT_CLASS}
            >
              {REPLY_LENGTH_OPTIONS.map((row) => (
                <option key={row.id} value={row.id} className="bg-background">
                  {row.label}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              {
                REPLY_LENGTH_OPTIONS.find((row) => row.id === cleanReplyLength(voice.replyLength))
                  ?.hint
              }{" "}
              The whole answer is always on the screen.
            </span>
          </label>
          <TuneRow
            label="Loudness trim"
            value={voice.loudnessTrimDb}
            min={LOUDNESS_TRIM_RANGE.min}
            max={LOUDNESS_TRIM_RANGE.max}
            step={LOUDNESS_TRIM_RANGE.step}
            detail={loudnessLine(voice.loudnessTrimDb)}
            onChange={(loudnessTrimDb) => preferences.setVoice({ loudnessTrimDb })}
          />
        </div>

        <div className="space-y-1.5">
          <p className="label-xs text-muted-foreground">Voice of each engine</p>
          {rows.length === 0 ? (
            <p role="status" className="text-meta-sm text-muted-foreground">
              No speaking engine is listed on this window.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {rows.map((row) => (
                <EngineVoicePicker
                  key={row.id}
                  engine={row.id}
                  label={row.label}
                  available={row.available}
                  reason={row.reason}
                  autoMode={autoMode}
                />
              ))}
            </ul>
          )}
          <p className="text-meta-sm text-muted-foreground">
            The list of each engine comes from the engine itself; nothing is typed here. The voices
            are synthetic: FRIDAY is an assistant, not a person.
          </p>
        </div>
      </div>
    </HudPanel>
  );
}
