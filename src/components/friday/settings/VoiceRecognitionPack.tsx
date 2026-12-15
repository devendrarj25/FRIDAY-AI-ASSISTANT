import { StatusPill } from "@/components/friday/ui";
import { voicePacks } from "@/lib/friday/model-catalog";
import { useModels } from "@/lib/friday/use-models";
import { usePreferences } from "@/lib/friday/use-preferences";
import { languageLabel, packCardModel } from "@/lib/friday/voice-pack-view";

/**
 * The language pack of the chosen recognition language, shown next to the picker: its status from what is really
 * installed (the same model the Models page draws) and, for Auto, one status per pack. The download buttons stay on the
 * Models page; this line only tells the truth so the picker never promises an ear that is not on disk.
 */
export function VoiceRecognitionPack() {
  const prefs = usePreferences();
  const state = useModels();
  const lang = prefs.voice.recognitionLang;
  const chosen = voicePacks.filter((pack) => pack.recognitionLang === lang);
  const shown = chosen.length > 0 ? chosen : voicePacks;
  if (state.bridge !== "desktop") {
    return (
      <p role="status" className="text-meta-sm text-muted-foreground sm:col-span-2">
        Open the FRIDAY desktop app to see which language packs are installed.
      </p>
    );
  }
  if (state.scanning && state.lastScanAt == null) {
    return (
      <p role="status" className="text-meta-sm text-muted-foreground sm:col-span-2">
        Checking the language packs on this PC…
      </p>
    );
  }
  return (
    <ul className="flex flex-wrap items-center gap-2 text-meta-sm text-muted-foreground sm:col-span-2">
      <li>
        {chosen.length > 0
          ? "Language pack for this choice:"
          : "Auto uses whichever pack is installed:"}
      </li>
      {shown.map((pack) => {
        const model = packCardModel(pack, {
          installed: state.installed,
          jobs: state.jobs,
          packRuns: state.packRuns,
          damaged: [],
          sttSize: prefs.voice.sttSize,
        });
        return (
          <li key={pack.id} className="flex items-center gap-1">
            <span>{languageLabel(pack.recognitionLang)}</span>
            <StatusPill label={model.badge.label} tone={model.badge.tone} />
          </li>
        );
      })}
    </ul>
  );
}
