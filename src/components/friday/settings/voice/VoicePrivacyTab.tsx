/** Settings > Voice > Privacy and your voice: what stays on this PC and who she answers. */
import { toast } from "sonner";
import { ShieldCheck, Trash2 } from "lucide-react";
import { VoiceNotesList } from "@/components/friday/VoiceNotesPanel";
import { VoiceEnrollment } from "@/components/friday/settings/VoiceEnrollment";
import { EditField } from "@/components/friday/settings/fields";
import {
  deleteVoiceDataFailure,
  deleteVoiceDataOutcome,
  type DeleteVoiceDataOutcome,
} from "@/components/friday/settings/voice-settings-model";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { desktopApi } from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";

export function VoicePrivacyTab() {
  const prefs = usePreferences();

  /** Asks, deletes the voiceprint and the audio caches, and tells the truth; a failure offers Retry. */
  const deleteVoiceData = async (confirmed = false): Promise<void> => {
    if (
      !confirmed &&
      !(await askConfirm({
        title: "Delete your voice data?",
        lines: [
          "Your voiceprint and every saved voice sample on this PC are deleted. FRIDAY no longer knows your voice.",
        ],
        confirmLabel: "Delete",
        destructive: true,
      }))
    ) {
      return;
    }
    const api = desktopApi();
    let outcome: DeleteVoiceDataOutcome;
    try {
      outcome = deleteVoiceDataOutcome(api?.clearVoiceprint ? await api.clearVoiceprint() : null);
    } catch (error) {
      outcome = deleteVoiceDataFailure(error);
    }
    if (outcome.kind === "failed") {
      toast.error(outcome.message, {
        action: { label: "Retry", onClick: () => void deleteVoiceData(true) },
      });
      return;
    }
    toast.success(outcome.message);
  };
  return (
    <>
      <HudPanel title="Privacy" icon={ShieldCheck} hint="what is kept and what may leave this PC">
        <div className="space-y-3">
          <ToggleRow
            label="Keep speech on this PC"
            hint="A Neural voice stays unused. Local speech or the system voice speaks."
            on={prefs.voice.privacyMode === true}
            onToggle={() => preferences.setVoice({ privacyMode: prefs.voice.privacyMode !== true })}
          />
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label-xs text-muted-foreground">Heard lines kept on this PC</span>
            <select
              value={String(prefs.voice.heardKeepMin ?? 10)}
              onChange={(e) => preferences.setVoice({ heardKeepMin: Number(e.target.value) })}
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="0" className="bg-background">
                Off
              </option>
              <option value="10" className="bg-background">
                10 minutes
              </option>
              <option value="30" className="bg-background">
                30 minutes
              </option>
              <option value="60" className="bg-background">
                1 hour
              </option>
            </select>
          </label>
          <label className="block">
            <span className="label-xs text-muted-foreground">Heard rows kept on this PC</span>
            <select
              value={String(prefs.voice.heardKeepRows ?? 40)}
              onChange={(e) => preferences.setVoice({ heardKeepRows: Number(e.target.value) })}
              className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              <option value="0" className="bg-background">
                Off
              </option>
              <option value="20" className="bg-background">
                20 rows
              </option>
              <option value="40" className="bg-background">
                40 rows
              </option>
              <option value="80" className="bg-background">
                80 rows
              </option>
            </select>
          </label>
        </div>
        <div className="mt-3">
          <Button size="sm" variant="outline" onClick={() => deleteVoiceData()}>
            <Trash2 className="size-4" />
            Delete voice data
          </Button>
        </div>
      </HudPanel>
      <HudPanel title="Your voice" hint="so she can tell it is you">
        <div className="space-y-3">
          <VoiceEnrollment />
          <EditField
            label="Speaker match bar (0.30 to 0.99; 0.75 is what your saved voice was measured at)"
            value={prefs.fields["speakerThreshold"] ?? "0.75"}
            onChange={(value) => preferences.setField("speakerThreshold", value)}
          />
        </div>
      </HudPanel>
      <HudPanel title="Voice notes">
        <div className="space-y-3">
          <VoiceNotesList />
        </div>
      </HudPanel>
    </>
  );
}
