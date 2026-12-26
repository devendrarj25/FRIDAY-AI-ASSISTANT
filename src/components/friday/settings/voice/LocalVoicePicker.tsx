/** Which local voice speaks, with a preview of each. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Volume2 } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import {
  type LocalVoiceStyle,
  preferences,
  sanitizeLocalVoiceStyle,
} from "@/lib/friday/preferences";
import { useAssistantMode } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { type FridayVoiceStatus, readFridayVoiceStatus } from "@/lib/friday/voice-diagnostics-rows";
import {
  LOCAL_VOICE_CHOICES,
  localVoicePickerState,
  pickerValueFor,
  SYNTHETIC_VOICE_NOTE,
} from "@/lib/friday/voice-engine/friday-voice-profile";
import {
  activeVoiceSettings,
  neuralVoiceStatus,
  speakSample,
  speechBlockedReason,
} from "@/lib/friday/voice-library";

/**
 * Settings, Voice: which local voice speaks. FRIDAY (sweet and warm) is the default and needs nothing chosen; the
 * variants and the presets are the owner's explicit pick. Preview plays one without saving it, through the same
 * sample path as Test voice, so it needs Auto mode like every spoken line.
 */
export function LocalVoicePicker() {
  const prefs = usePreferences();
  const desktop = Boolean(desktopApi());
  const [loading, setLoading] = useState(desktop);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<FridayVoiceStatus | null>(null);
  const ask = () =>
    neuralVoiceStatus()
      .then((answer) => setStatus(readFridayVoiceStatus(answer.fridayVoice)))
      .catch((failure: unknown) =>
        setError(
          String((failure as Error)?.message ?? failure) || "the local voice did not answer",
        ),
      )
      .finally(() => setLoading(false));
  const retry = () => {
    setError("");
    setLoading(true);
    void ask();
  };
  useEffect(() => {
    if (desktop) void ask();
    // The status is read once when the page opens; Retry asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state = localVoicePickerState({ loading, desktop, error, status });
  const chosen = pickerValueFor(prefs.voice.localVoiceStyle);
  const chosenLabel = LOCAL_VOICE_CHOICES.find((choice) => choice.id === chosen)?.label ?? "";
  // Speech plays only in Auto mode, so the previews say so up front instead of failing after the click.
  const autoMode = useAssistantMode().mode === "auto";
  const canPreview = state.kind === "ready" && autoMode;
  const hintId = "local-voice-preview-hint";
  const preview = (style: LocalVoiceStyle) => {
    const blocked = speechBlockedReason();
    if (blocked) {
      toast.error(blocked);
      return;
    }
    const tuning = activeVoiceSettings();
    if (!speakSample("Namaste, main FRIDAY hoon.", { ...tuning, previewStyle: style })) {
      toast.error("Speech synthesis is unavailable on this machine");
    }
  };

  return (
    <div className="sm:col-span-2" data-testid="local-voice-picker">
      <span className="label-xs text-muted-foreground" id="local-voice-label">
        Local voice
      </span>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <select
          aria-labelledby="local-voice-label"
          value={chosen}
          onChange={(e) =>
            preferences.setVoice({ localVoiceStyle: sanitizeLocalVoiceStyle(e.target.value) })
          }
          className="h-8 min-w-[220px] flex-1 rounded-md border border-border bg-transparent px-2 text-meta-sm text-foreground"
        >
          {LOCAL_VOICE_CHOICES.map((choice) => (
            <option key={choice.id || "default"} value={choice.id} className="bg-background">
              {choice.label}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={!canPreview}
          aria-label={`Preview ${chosenLabel}`}
          aria-describedby={state.kind === "ready" && !autoMode ? hintId : undefined}
          onClick={() => preview(chosen)}
        >
          <Volume2 className="size-4" /> Preview
        </Button>
      </div>
      {state.kind === "ready" && !autoMode ? (
        <p id={hintId} className="mt-1 text-meta-sm text-muted-foreground">
          Previews play in Auto mode only. Switch to Auto mode to hear a voice.
        </p>
      ) : null}
      <ul className="mt-2 space-y-1">
        {LOCAL_VOICE_CHOICES.map((choice) => (
          <li key={choice.id || "default"} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
              {choice.label}: {choice.hint}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={!canPreview}
              aria-label={`Preview ${choice.label}`}
              title={`Preview ${choice.label}`}
              aria-describedby={state.kind === "ready" && !autoMode ? hintId : undefined}
              onClick={() => preview(choice.id)}
            >
              <Volume2 className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      {state.kind === "error" ? (
        <ErrorState title="The local voice did not answer" error={state.note} onRetry={retry} />
      ) : (
        <p
          className="mt-2 flex flex-wrap items-center gap-2 text-meta-sm text-muted-foreground"
          role="status"
        >
          <StatusPill
            label={
              state.kind === "ready"
                ? state.own
                  ? "own engine"
                  : "package voice"
                : state.kind === "loading"
                  ? "checking"
                  : state.kind === "empty"
                    ? "not installed"
                    : "desktop only"
            }
            tone={
              state.kind === "ready" && state.own
                ? "accent"
                : state.kind === "loading" || state.kind === "offline"
                  ? "muted"
                  : "warning"
            }
          />
          {state.note}
        </p>
      )}
      <p className="mt-1 text-meta-sm text-muted-foreground">{SYNTHETIC_VOICE_NOTE}</p>
    </div>
  );
}
