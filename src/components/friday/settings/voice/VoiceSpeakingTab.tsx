/** Settings > Voice > Speaking: her language and tone, and how a line is prepared. Her voice and mood stand on Overview. */
import { Speech } from "lucide-react";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { VoiceIdentityCard } from "@/components/friday/settings/VoiceIdentityCard";
import { EditField } from "@/components/friday/settings/fields";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";

export function VoiceSpeakingTab() {
  const prefs = usePreferences();
  return (
    <>
      <VoiceIdentityCard />
      <HudPanel
        title="How she speaks"
        icon={Speech}
        hint="tone and the words before they are spoken"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label-xs text-muted-foreground">Talkativeness</span>
            <select
              value={prefs.fields["talk"] || "balanced"}
              onChange={(e) => preferences.update({ fields: { talk: e.target.value } })}
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="reserved" className="bg-background">
                Reserved
              </option>
              <option value="balanced" className="bg-background">
                Balanced
              </option>
              <option value="chatty" className="bg-background">
                Chatty
              </option>
            </select>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">Warmth</span>
            <select
              value={prefs.fields["warmth"] || "steady"}
              onChange={(e) => preferences.update({ fields: { warmth: e.target.value } })}
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="plain" className="bg-background">
                Plain
              </option>
              <option value="steady" className="bg-background">
                Steady
              </option>
              <option value="warm" className="bg-background">
                Warm
              </option>
            </select>
          </label>
          <EditField
            label="Address name"
            value={prefs.voice.addressName || ""}
            onChange={(v) => preferences.setVoice({ addressName: v })}
          />
        </div>
        <div className="mt-3 space-y-3">
          <ToggleRow
            label="Reply in natural Hindi–English mix (Hinglish)"
            on={prefs.voice.hinglish}
            onToggle={() => preferences.setVoice({ hinglish: !prefs.voice.hinglish })}
          />
          <ToggleRow
            label="Quiet voice"
            hint="FRIDAY speaks more softly. Permissions stay the same."
            on={prefs.voice.whisperMode === true}
            onToggle={() => preferences.setVoice({ whisperMode: prefs.voice.whisperMode !== true })}
          />
          <ToggleRow
            label="Expressive speech"
            hint="A question rises, an apology softens, good news brightens, with short natural pauses between clauses. Small changes on top of your own voice settings. Off keeps the pace and pitch exactly as set."
            on={prefs.voice.expressiveSpeech !== false}
            onToggle={() =>
              preferences.setVoice({ expressiveSpeech: prefs.voice.expressiveSpeech === false })
            }
          />
          <ToggleRow
            label="Speech Prep for Hindi and Hinglish"
            hint="Before she speaks, English words inside a Hindi reply and Roman Hindi (kal meeting hai) are written in Devanagari so the Hindi voice says them properly, and numbers, times and rupee amounts are said as words. English sentences, quoted names, code and links are never changed. On by default."
            on={prefs.voice.speechPrep !== false}
            onToggle={() => preferences.setVoice({ speechPrep: prefs.voice.speechPrep === false })}
          />
          <ToggleRow
            label="Use FRIDAY Voice Lite for Hindi (optional download)"
            hint="Lines written fully in Devanagari are spoken by a small Hindi voice that runs on this PC; English and mixed lines keep the usual voice. It needs the FRIDAY Voice Lite download in Models (about 91 MB); until then, and whenever it cannot speak a line, the usual local voice speaks and Voice diagnostics says why. Plays as raw samples. Off by default and not yet heard on your PC."
            on={prefs.voice.hindiLightVoice === true}
            onToggle={() =>
              preferences.setVoice({ hindiLightVoice: prefs.voice.hindiLightVoice !== true })
            }
          />
        </div>
        <SettingLinks
          lead="Also:"
          items={[
            {
              label: "Her voice, mood, speed and answer length",
              section: "voice",
              tab: "overview",
            },
            { label: "Which engine speaks", section: "voice", tab: "engines" },
          ]}
        />
      </HudPanel>
    </>
  );
}
