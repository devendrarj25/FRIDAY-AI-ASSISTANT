/** The voices that come with FRIDAY, each with Preview and Use. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Volume2 } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import {
  hearHerVoice,
  herVoiceRows,
  herVoiceValue,
  pickHerVoice,
  type HerVoice,
} from "@/lib/friday/her-voice";
import { useAssistantMode, useHearBlocked } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { type FridayVoiceStatus, readFridayVoiceStatus } from "@/lib/friday/voice-diagnostics-rows";
import {
  localVoicePickerState,
  SYNTHETIC_VOICE_NOTE,
} from "@/lib/friday/voice-engine/friday-voice-profile";
import { neuralVoiceStatus } from "@/lib/friday/voice-library";

/**
 * Settings, Voice, Voices & words: the voices that come with her. FRIDAY (sweet and warm) is the default and needs
 * nothing chosen; her sisters and the presets are the owner's explicit pick. It is a list of the one choice that stands
 * on the Overview page. Preview plays one without saving it, through the same sample path as Test voice, so it needs Auto
 * mode like every spoken line.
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
  const chosen = herVoiceValue(prefs.voice);
  const rows = herVoiceRows([], []);
  // Speech plays only in Auto mode, so the previews say so up front instead of failing after the click.
  const autoMode = useAssistantMode().mode === "auto";
  const hearBlocked = useHearBlocked();
  const canPreview = state.kind === "ready" && hearBlocked === "";
  const hintId = "local-voice-preview-hint";
  const preview = (row: HerVoice) => {
    const why = hearHerVoice(row, "Namaste, main FRIDAY hoon.", "hi-IN");
    if (why) toast.error(why);
  };

  return (
    <div className="sm:col-span-2" data-testid="local-voice-picker">
      {state.kind === "ready" && hearBlocked ? (
        <p id={hintId} className="mt-1 text-meta-sm text-muted-foreground">
          {autoMode
            ? `${hearBlocked}.`
            : "Previews play in Auto mode only. Switch to Auto mode to hear a voice."}
        </p>
      ) : null}
      <ul className="mt-2 space-y-1" aria-label="Voices that come with FRIDAY">
        {rows.map((row) => (
          <li key={row.value || "default"} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-meta-sm text-muted-foreground">
              <span className="text-foreground">{row.label}</span>: {row.hint}
            </span>
            {row.value === chosen ? <StatusPill label="In use" tone="accent" /> : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={!canPreview}
              aria-label={`Preview ${row.label}`}
              title={`Preview ${row.label}`}
              aria-describedby={state.kind === "ready" && hearBlocked ? hintId : undefined}
              onClick={() => preview(row)}
            >
              <Volume2 className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={row.value === chosen}
              title={row.value === chosen ? "This voice speaks now" : undefined}
              aria-label={`Use ${row.label}`}
              onClick={() => pickHerVoice(row)}
            >
              Use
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
