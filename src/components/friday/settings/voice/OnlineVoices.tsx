/** Settings > Voice > Cloud voice: the free online voices for Hindi and English, each with its own Hear button. */
import { useState } from "react";
import { Volume2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SELECT_CLASS } from "@/components/friday/settings/fields";
import { engineVoiceOf, engineVoicePatch } from "@/components/friday/settings/voice-identity-model";
import { preferences } from "@/lib/friday/preferences";
import { useHearBlocked } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { hearVoice } from "@/lib/friday/voice-engine/voice-preview";
import {
  DEFAULT_ENGLISH_VOICE,
  DEFAULT_HINDI_VOICE,
  INDIAN_FEMALE_VOICES,
} from "@/lib/friday/voice-presets";

export function OnlineVoices() {
  const voice = usePreferences().voice;
  const hearBlocked = useHearBlocked();
  const [hearing, setHearing] = useState("");
  const picked = {
    // The order the speak path reads them in (identity-for.ts).
    hi: engineVoiceOf(voice.engineVoices, "edge", "hi") || voice.hindiVoice || DEFAULT_HINDI_VOICE,
    en:
      engineVoiceOf(voice.engineVoices, "edge", "en") ||
      voice.englishVoice ||
      DEFAULT_ENGLISH_VOICE,
  };
  const pick = (language: "hi" | "en", id: string) => {
    preferences.setVoice(engineVoicePatch(voice, "edge", language, id));
    // An online library voice picked earlier would still win for its own language; he just chose a different one.
    const active = (voice.models ?? []).find((model) => model.id === voice.activeId);
    if (active?.kind === "neural" && active.voiceName !== id && active.lang.startsWith(language))
      preferences.setVoice({ activeId: "" });
  };
  const hear = (language: "hi" | "en") => {
    setHearing(language);
    void hearVoice("edge", picked[language], language)
      .then((out) => {
        if (!out.ok) toast.error(out.reason);
      })
      .finally(() => setHearing(""));
  };
  const one = (language: "hi" | "en", label: string) => (
    <div>
      <span className="label-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <select
          value={picked[language]}
          onChange={(event) => pick(language, event.target.value)}
          className={SELECT_CLASS}
          aria-label={label}
        >
          {/* A voice picked from the full online list (Voices & words) stays named here. */}
          {INDIAN_FEMALE_VOICES.some((row) => row.id === picked[language]) ? null : (
            <option value={picked[language]} className="bg-background">
              {picked[language]}
            </option>
          )}
          {INDIAN_FEMALE_VOICES.filter((row) => row.lang.startsWith(language)).map((row) => (
            <option key={row.id} value={row.id} className="bg-background">
              {row.label}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={hearBlocked !== "" || hearing !== ""}
          title={hearBlocked || "Hear this online voice"}
          aria-label={`Hear the online ${label}`}
          onClick={() => hear(language)}
        >
          <Volume2 className="size-4" /> Hear
        </Button>
      </div>
      <p className="mt-1 text-meta-sm text-muted-foreground">
        {INDIAN_FEMALE_VOICES.find((row) => row.id === picked[language])?.note}
      </p>
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        {one("hi", "Hindi voice")}
        {one("en", "English voice")}
      </div>
      <p className="text-meta-sm text-muted-foreground">
        Free online voices, no key needed. They speak only when the voice of this PC cannot, or when
        you pick one in Voices &amp; words. They need the network and Privacy mode off.
      </p>
    </div>
  );
}
