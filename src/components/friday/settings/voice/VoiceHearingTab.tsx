/** Settings > Voice > Hearing: the wake word, the languages, the words shown and the ears. */
import { Captions, Ear, Languages } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { WakeWordRows } from "@/components/friday/settings/VoiceTimingCard";
import { useVoiceFacts } from "@/components/friday/models/voice/use-voice-facts";
import { VoiceRecognitionPack } from "@/components/friday/settings/VoiceRecognitionPack";
import { EditField } from "@/components/friday/settings/fields";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import {
  preferences,
  sanitizeHinglishScript,
  sanitizeStreamEngine,
} from "@/lib/friday/preferences";
import { earCard } from "@/lib/friday/models-voice";
import { usePreferences } from "@/lib/friday/use-preferences";
import { cleanCaptionScript } from "@/lib/friday/voice-engine/roman-caption";
import { SpeechModelCheck } from "./SpeechModelCheck";
import { StreamEarStatus } from "./StreamEarStatus";
import { RECOGNITION_LANGS } from "./recognition-langs";

export function VoiceHearingTab() {
  const prefs = usePreferences();
  const router = useRouter({ warn: false });
  const { facts } = useVoiceFacts();
  return (
    <>
      <HudPanel title="Voice & Wake Word" hint="used by auto mode in the title bar">
        <div className="space-y-3">
          <EditField
            label="Wake word"
            value={prefs.voice.wakeWord}
            onChange={(v) => preferences.setVoice({ wakeWord: v })}
          />
          <WakeWordRows />
          <ToggleRow
            label="Listen for the wake word live (needs a wake model)"
            hint="Auto mode, wake word required. Scores the microphone on this PC as you talk; nothing is sent anywhere. It needs a wake model for your wake word in the wake folder; without one it says so in Voice diagnostics and the normal wake matching carries on. Off by default and not yet tried on a real microphone."
            on={prefs.voice.liveWake === true}
            onToggle={() => preferences.setVoice({ liveWake: prefs.voice.liveWake !== true })}
          />
        </div>
      </HudPanel>
      <HudPanel
        title="Languages"
        icon={Languages}
        hint="what she listens for and how it is written"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label-xs text-muted-foreground">Recognition language</span>
            <select
              value={prefs.voice.recognitionLang}
              onChange={(e) => preferences.setVoice({ recognitionLang: e.target.value })}
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              {RECOGNITION_LANGS.map((lang) => (
                <option key={lang.value} value={lang.value} className="bg-background">
                  {lang.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">Hinglish script</span>
            <select
              value={sanitizeHinglishScript(prefs.voice.hinglishScript)}
              onChange={(e) =>
                preferences.setVoice({ hinglishScript: sanitizeHinglishScript(e.target.value) })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="devanagari" className="bg-background">
                Devanagari (default)
              </option>
              <option value="roman" className="bg-background">
                Roman letters (mixed speech never goes to the Hindi ear)
              </option>
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              How a mixed Hindi-English line is written when heard. Clear English stays English.
            </span>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">Caption letters</span>
            <select
              value={cleanCaptionScript(prefs.voice.captionScript)}
              onChange={(e) =>
                preferences.setVoice({ captionScript: cleanCaptionScript(e.target.value) })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="roman" className="bg-background">
                Roman, as you type (default)
              </option>
              <option value="devanagari" className="bg-background">
                Devanagari
              </option>
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              How her spoken Hindi is written on the screen. Her voice does not change.
            </span>
          </label>
          <VoiceRecognitionPack />
          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
            <p className="min-w-0 text-xs text-muted-foreground">
              Voice language packs: install Hindi, English or Hinglish in one click
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                router?.navigate({
                  to: "/models",
                  search: { section: "voice", open: "packs" } as never,
                })
              }
            >
              Open voice language packs
            </Button>
          </div>
        </div>
        <div className="mt-3 space-y-3">
          <ToggleRow
            label="Check the language on every phrase (experimental)"
            hint="FRIDAY Ear listens for the language again in each phrase, so a sentence that switches between Hindi and English is read in both. Works with the Hindi and English choices above, where FRIDAY detects the language itself. Uses a little more CPU. Off by default."
            on={prefs.voice.sttMultilingual === true}
            onToggle={() =>
              preferences.setVoice({ sttMultilingual: prefs.voice.sttMultilingual !== true })
            }
          />
          <ToggleRow
            label="Tidy the words shown for what I say"
            hint="Auto mode. Drops um and uh, turns spoken punctuation (comma, full stop, purn viram, new line) into symbols, and lets a spoken correction (two, actually three) replace what it corrects, in Hindi, English and Hinglish. It runs on this PC and never changes what FRIDAY acts on or the script you spoke. On by default."
            on={prefs.voice.tidyDictation !== false}
            onToggle={() =>
              preferences.setVoice({ tidyDictation: prefs.voice.tidyDictation === false })
            }
          />
          <ToggleRow
            label="Write spoken numbers, times and money as digits"
            hint="Hindi, English and Hinglish: spoken numbers, times, money and web addresses are written as digits in the words shown, only where the reading is sure. It runs on this PC after the tidy step and never changes the script you spoke. On by default."
            on={prefs.voice.itn !== false}
            onToggle={() => preferences.setVoice({ itn: prefs.voice.itn === false })}
          />
        </div>
      </HudPanel>
      <HudPanel title="Words while you speak" icon={Captions} hint="experimental">
        <div className="space-y-3">
          <ToggleRow
            label="Show words while I speak (experimental)"
            hint="Auto mode only. Reads what you have said so far about once a second and shows the words two readings agree on. Uses more CPU while you talk; the answer still waits for the normal final reading. On by default."
            on={prefs.voice.liveWords === true}
            onToggle={() => preferences.setVoice({ liveWords: prefs.voice.liveWords !== true })}
          />
          <label className="block">
            <span className="label-xs text-muted-foreground">
              FRIDAY's own streaming ear (experimental)
            </span>
            <select
              value={sanitizeStreamEngine(prefs.voice.streamEngine)}
              onChange={(e) =>
                preferences.setVoice({ streamEngine: sanitizeStreamEngine(e.target.value) })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="off" className="bg-background">
                Off: the normal listening path
              </option>
              <option value="auto" className="bg-background">
                Auto: on when this PC is fast enough (default)
              </option>
              <option value="nemotron" className="bg-background">
                FRIDAY Ear Live
              </option>
              <option value="stream-ear-nemotron" className="bg-background">
                FRIDAY Ear Live, int8 (the pinned download)
              </option>
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Auto mode only. Words appear while you speak, in Hindi, English and Hinglish, on this
              PC only; nothing is sent anywhere. It needs the streaming model (Models page); without
              it, or when anything fails, the normal listening path carries on. Not yet tried on a
              real microphone.
            </span>
          </label>
          <StreamEarStatus choice={sanitizeStreamEngine(prefs.voice.streamEngine)} />
        </div>
      </HudPanel>
      <HudPanel title="Ears" icon={Ear} hint="which speech model hears you">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-meta-sm text-muted-foreground">
              Ear in use: <span className="text-foreground">{earCard(facts).name}</span>. The speech
              models, their size and their downloads are in Models.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                router?.navigate({
                  to: "/models",
                  search: { section: "voice", open: "ears" } as never,
                })
              }
            >
              Change in Models
            </Button>
          </div>
          <SpeechModelCheck />
        </div>
      </HudPanel>
    </>
  );
}
