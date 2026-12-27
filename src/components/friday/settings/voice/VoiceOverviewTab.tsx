/** Settings > Voice > Overview, the simple first page: is it working, where it runs, how she sounds, whose voice, the Test. */
import { useState } from "react";
import { toast } from "sonner";
import { Gauge, MessageSquare, Mic, Save } from "lucide-react";
import { FridayVoice } from "@/components/friday/settings/FridayVoice";
import { VoiceAudioPickers } from "@/components/friday/settings/VoiceAudioPickers";
import { VoiceHealthRow } from "@/components/friday/settings/VoiceHealthRow";
import {
  resetVoiceConfirmText,
  resetVoicePatch,
} from "@/components/friday/settings/voice-settings-model";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { DEFAULT_PREFERENCES, preferences, sanitizeConfirmLevel } from "@/lib/friday/preferences";
import { useAssistantMode } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { resetToBestVoice } from "@/lib/friday/voice-library";
import { MyVoiceLine } from "./MyVoiceLine";
import { TurnTestCard } from "./TurnTestCard";

export function VoiceOverviewTab() {
  const prefs = usePreferences();
  const voice = useAssistantMode();
  const [busy, setBusy] = useState(false);
  /** The settings that were on the disk at the last press; a change after it brings the button back. */
  const [saved, setSaved] = useState<unknown>(null);
  const [testing, setTesting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  return (
    <>
      <VoiceHealthRow />
      <HudPanel title="Where speech runs" hint="on this PC, online, or both">
        <VoiceAudioPickers part="mode" />
      </HudPanel>
      <FridayVoice />
      <MyVoiceLine />
      <HudPanel title="Voice now" hint="the switches used most">
        <div className="space-y-3">
          <ToggleRow
            label="Speak FRIDAY's replies out loud in auto mode"
            on={prefs.voice.speakReplies}
            onToggle={() => preferences.setVoice({ speakReplies: !prefs.voice.speakReplies })}
          />
          <ToggleRow
            label="Hands-free (talk without the wake word)"
            on={voice.handsFree}
            onToggle={() => assistantMode.setHandsFree(!voice.handsFree)}
          />
          <ToggleRow
            label="Mute voice and microphone"
            hint="Stops her voice and closes the microphone until you unmute."
            on={voice.muted}
            onToggle={() => assistantMode.toggleMuted()}
          />
          <ToggleRow
            label="Pause listening"
            hint="The same pause as the tray: she stops listening until you resume."
            on={voice.paused}
            onToggle={() => assistantMode.setPaused(!voice.paused)}
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={testing || voice.mode !== "auto" || voice.muted}
            aria-describedby="test-voice-hint"
            onClick={() => {
              setTesting(true);
              void assistantMode
                .speakTest()
                .then((report) => {
                  if (report.ok) toast.success(`Spoke with ${report.engine}`);
                  else toast.error(report.detail);
                })
                .catch((error: unknown) =>
                  toast.error(
                    `The voice test failed: ${String((error as Error)?.message ?? error)}`,
                  ),
                )
                .finally(() => setTesting(false));
            }}
          >
            <Mic className="size-4" /> Test voice
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={confirmReset}
            onClick={() => setConfirmReset((open) => !open)}
          >
            Reset voice defaults
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || saved === prefs.voice}
            title="Every change is saved by itself; this writes it to the disk now"
            onClick={() => {
              setBusy(true);
              void preferences
                .flush()
                .then(() => setSaved(preferences.getSnapshot().voice))
                .catch((error) =>
                  toast.error(
                    `Could not save voice settings — ${String((error as Error).message ?? error)}`,
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            <Save className="size-4" /> {saved === prefs.voice ? "Saved" : "Save voice settings"}
          </Button>
        </div>
        <p id="test-voice-hint" role="status" className="mt-2 text-meta-sm text-muted-foreground">
          {voice.mode === "auto" && voice.muted
            ? "Voice is muted. Unmute it above to hear the test."
            : voice.mode === "auto"
              ? "Test voice speaks three short lines and names the engine that really spoke each one."
              : "Test voice runs in Auto mode only. Manual and chat stay silent."}
        </p>
        {confirmReset ? (
          <div
            role="alertdialog"
            aria-label="Reset voice defaults"
            className="mt-2 space-y-2 rounded-ctl border border-warning/40 p-2"
          >
            <p className="text-meta-sm text-foreground">{resetVoiceConfirmText()}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  preferences.setVoice(resetVoicePatch(DEFAULT_PREFERENCES.voice));
                  resetToBestVoice();
                  assistantMode.setHandsFree(false);
                  assistantMode.setMuted(false);
                  assistantMode.setPaused(false);
                  void preferences.flush();
                  setConfirmReset(false);
                  toast.success("Voice defaults restored (library kept)");
                }}
              >
                Reset now
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmReset(false)}>
                Keep my settings
              </Button>
            </div>
          </div>
        ) : null}
      </HudPanel>
      <HudPanel title="Test" icon={Gauge} hint="hearing, thinking and speaking, with their times">
        <TurnTestCard />
      </HudPanel>
      <HudPanel
        title="Talking with her"
        icon={MessageSquare}
        hint="when she answers and when she asks"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="label-xs text-muted-foreground">When FRIDAY answers</span>
            <select
              value={prefs.voice.addressMode || "conversation"}
              onChange={(e) =>
                preferences.setVoice({
                  addressMode: e.target.value as "name-only" | "conversation" | "meant-for-me",
                })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="name-only" className="bg-background">
                Only when I say FRIDAY
              </option>
              <option value="conversation" className="bg-background">
                Conversation (name + follow-ups)
              </option>
              <option value="meant-for-me" className="bg-background">
                Respond to anything meant for me
              </option>
            </select>
          </label>
          <label className="block sm:col-span-2">
            <span className="label-xs text-muted-foreground">How Auto mode listens</span>
            <select
              value={prefs.voice.listenStyle || "always"}
              onChange={(e) =>
                preferences.setVoice({
                  listenStyle: e.target.value === "push-to-talk" ? "push-to-talk" : "always",
                })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="always" className="bg-background">
                Always listening (wake word and follow-ups)
              </option>
              <option value="push-to-talk" className="bg-background">
                Push to talk (hold Ctrl+Space, or Ctrl+Alt+Space to toggle)
              </option>
            </select>
          </label>
          <label className="block sm:col-span-2">
            <span className="label-xs text-muted-foreground">How often she asks yes or no</span>
            <select
              value={sanitizeConfirmLevel(prefs.voice.confirmLevel)}
              onChange={(e) =>
                preferences.setVoice({ confirmLevel: sanitizeConfirmLevel(e.target.value) })
              }
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="rare" className="bg-background">
                Rare: only for things that cannot be undone, or when she clearly did not understand
              </option>
              <option value="normal" className="bg-background">
                Normal: also for cautious things like install or rename
              </option>
              <option value="always" className="bg-background">
                Always: asks like Ask every time
              </option>
            </select>
            <span className="mt-1 block text-meta-sm text-muted-foreground">
              Default is rare. Dangerous actions (delete, send, pay, shutdown, uninstall) always
              ask, in every position.
            </span>
          </label>
        </div>
      </HudPanel>
    </>
  );
}
