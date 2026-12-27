import { lazy, Suspense } from "react";
import { useRouter } from "@tanstack/react-router";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/friday/ui";

/** The rows are Settings pages: they load when this panel opens, not with the main window. */
const VoiceAudioPickers = lazy(() =>
  import("@/components/friday/settings/VoiceAudioPickers").then((page) => ({
    default: page.VoiceAudioPickers,
  })),
);

/**
 * The Voice engine panel of the Auto window: the same live rows as Settings > Voice (mode Auto, Local, Cloud or
 * Hybrid, the ear and voice behind it, the microphone, the speaker, the speech model and the voice engine), opened
 * beside the captions. It reads and writes the same stored keys as the settings page, so there is one source of
 * truth, and it never opens the microphone or speaks: the session owner stays Auto mode. Fine-tune (speed, pitch,
 * wake word, noise, sensitivity) lives one click away on the settings page.
 */
export function VoiceEnginePanel() {
  const router = useRouter({ warn: false });
  return (
    <section aria-label="Voice engine" className="space-y-3 py-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="label-xs text-primary/60">Voice engine</p>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-accent"
          title="Open Settings, Voice for speed, pitch, wake word, noise and sensitivity"
          onClick={() =>
            router?.navigate({ to: "/settings", search: { section: "voice" } as never })
          }
        >
          <Settings2 className="size-3" aria-hidden="true" />
          Fine-tune in Settings
        </Button>
      </div>
      <Suspense fallback={<LoadingState label="Reading the voice settings…" rows={2} />}>
        <VoiceAudioPickers />
      </Suspense>
    </section>
  );
}
