import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState, SegmentedControl, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { LiveTalkLine } from "@/components/friday/LiveTalkLine";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import {
  sanitizeCloudPrefs,
  cloudPrefsForMode,
} from "@/lib/friday/voice-engine/voice-cloud-settings";
import {
  cloudVoiceFor,
  DEFAULT_CLOUD_VOICE_BY_PROVIDER,
  ENGINE_MODE_PICKS,
  modeSummary,
  stageMode,
  type EngineMode,
  type VoiceStage,
} from "@/lib/friday/voice-engine/voice-mode";
import { sanitizeVoiceStageModes } from "@/lib/friday/preferences";
import { modeRows, type ModeRow } from "@/lib/friday/voice-engine/voice-choices";
import { waitingPaidLine } from "@/lib/friday/voice-engine/heard-answered";
import { applyVoiceSetup } from "@/lib/friday/voice-engine/voice-setup";
import type { VoiceModeState } from "@/lib/friday/use-voice-mode-status";

const MODE_LABEL: Record<EngineMode, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

const ROW_TONE: Record<
  ModeRow["state"],
  { label: string; tone: "primary" | "accent" | "warning" | "muted" }
> = {
  "in-use": { label: "In use", tone: "accent" },
  ready: { label: "Ready", tone: "primary" },
  missing: { label: "Missing", tone: "muted" },
  blocked: { label: "Blocked", tone: "warning" },
  loading: { label: "Loading", tone: "primary" },
};

/** What the voice brain's mode does, in one honest line. It only narrows: the firewalls still decide first. */
export function brainModeSummary(mode: EngineMode): string {
  return mode === "local"
    ? "Spoken turns are answered by this PC's models only. The privacy and billing firewalls still run first."
    : "Spoken turns follow the chat route (Settings, Models); the privacy and billing firewalls decide.";
}

/**
 * The Gemini stock voices offered for the cloud speaker (Google's speech generation page, read 2026-12-20; the list a
 * key reads at run time is not checked here), the ones nearest to FRIDAY's own voice by Google's description first
 * (upbeat, youthful, breezy, warm, friendly). FRIDAY's default is Laomedeia. No real person's or character's voice.
 */
export const GEMINI_VOICES = [
  "Laomedeia",
  "Leda",
  "Aoede",
  "Sulafat",
  "Achird",
  "Kore",
  "Callirrhoe",
  "Autonoe",
  "Despina",
  "Erinome",
  "Achernar",
  "Gacrux",
  "Pulcherrima",
  "Vindemiatrix",
  "Zephyr",
  "Puck",
  "Charon",
  "Fenrir",
  "Orus",
] as const;

/**
 * Settings > Voice: where speech may be heard and where it may be spoken (Auto, Local, Cloud, Hybrid, one choice for
 * each stage) and the live state of every ear and voice behind them. The modes are stored in `voice.earMode` and
 * `voice.speakerMode`; each only narrows what the cloud gates already allow, and privacy mode and sensitive lines
 * stay on this PC in every mode, with the reason shown. A row says Missing only when a file or
 * package is really not there, and Blocked carries the plain reason.
 */
export function VoiceModePicker({
  state,
  onRetry,
  onChanged,
}: {
  state: VoiceModeState;
  /** Reads the status again; true when it was read. */
  onRetry: () => void | Promise<boolean>;
  onChanged: () => void;
}) {
  const prefs = usePreferences();
  const earMode = stageMode(prefs.voice, "ear");
  const speakerMode = stageMode(prefs.voice, "speaker");
  const rows = state.phase === "ready" ? modeRows(state.status, prefs.voice) : [];

  const brainMode = sanitizeVoiceStageModes(prefs.voice.stageModes).brain;
  const geminiVoice = cloudVoiceFor(prefs.voice, "gemini");
  const pickBrain = (next: EngineMode) => {
    preferences.setVoice({
      stageModes: { ...sanitizeVoiceStageModes(prefs.voice.stageModes), brain: next },
    });
    onChanged();
  };
  const pickGeminiVoice = (next: string) => {
    const by = { ...(prefs.voice.cloudVoiceByProvider ?? {}) };
    if (next === DEFAULT_CLOUD_VOICE_BY_PROVIDER["gemini"]) delete by["gemini"];
    else by["gemini"] = next;
    preferences.setVoice({ cloudVoiceByProvider: by });
  };

  const pick = (stage: VoiceStage, next: EngineMode) => {
    preferences.setVoice({
      ...(stage === "ear" ? { earMode: next } : { speakerMode: next }),
      cloudVoice: cloudPrefsForMode(sanitizeCloudPrefs(prefs.voice.cloudVoice), next),
    });
    onChanged();
  };

  const stayed = state.phase === "ready" ? state.status.stayedLocal : undefined;

  return (
    <section aria-label="Voice mode" className="space-y-2">
      {(
        [
          ["ear", "Listening", earMode],
          ["speaker", "Speaking", speakerMode],
        ] as const
      ).map(([stage, title, value]) => (
        <div key={stage} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="label-xs text-muted-foreground">{title} mode</p>
            <p className="text-meta-sm text-muted-foreground">{modeSummary(value)}</p>
            {stayed?.[stage] ? (
              <p role="status" className="text-meta-sm text-warning">
                {stayed[stage]}
              </p>
            ) : null}
            {state.phase === "ready" && waitingPaidLine(state.status, stage) ? (
              <p role="status" className="text-meta-sm text-muted-foreground">
                {waitingPaidLine(state.status, stage)}
              </p>
            ) : null}
          </div>
          <SegmentedControl
            label={`${title} mode`}
            value={value}
            options={ENGINE_MODE_PICKS.map((id) => ({ id, label: MODE_LABEL[id] }))}
            onChange={(next) => pick(stage, next)}
          />
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="label-xs text-muted-foreground">Brain for voice mode</p>
          <p className="text-meta-sm text-muted-foreground">{brainModeSummary(brainMode)}</p>
        </div>
        <SegmentedControl
          label="Brain for voice mode"
          value={brainMode}
          options={ENGINE_MODE_PICKS.map((id) => ({ id, label: MODE_LABEL[id] }))}
          onChange={(next) => pickBrain(next)}
        />
      </div>

      <label className="block">
        <span className="label-xs text-muted-foreground">Cloud voice (Gemini speech)</span>
        <select
          aria-label="Cloud voice (Gemini speech)"
          value={geminiVoice}
          onChange={(e) => pickGeminiVoice(e.target.value)}
          className="hud-tile mt-1 w-full rounded-ctl border border-primary/25 bg-transparent px-2.5 py-1.5 font-mono text-xs text-foreground"
        >
          {(GEMINI_VOICES as readonly string[]).includes(geminiVoice) ? null : (
            <option value={geminiVoice} className="bg-background">
              {geminiVoice}
            </option>
          )}
          {GEMINI_VOICES.map((id) => (
            <option key={id} value={id} className="bg-background">
              {id === DEFAULT_CLOUD_VOICE_BY_PROVIDER["gemini"] ? `${id} (FRIDAY default)` : id}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-meta-sm text-muted-foreground">
          Used only when the speaking mode lets a cloud lane speak and Gemini passes its gates.
          Hindi and English share this one voice.
        </span>
      </label>

      <ToggleRow
        label="Live conversation"
        hint="Off by default. Speech to speech through Gemini Live inside Auto mode, only with a model Google lists as free (or paid access on). Turning it on is your yes to sending microphone audio to Google for these sessions; with a free key Google may use it to improve its products. It closes on mute, pause, Stop everything, leaving Auto or privacy mode."
        on={prefs.voice.liveConversation === true}
        onToggle={() => {
          // The words beside this switch are what he says yes to; the press opens every gate the talk needs.
          const setup = applyVoiceSetup(
            prefs.voice,
            { live: prefs.voice.liveConversation !== true },
            { consent: true },
          );
          if (setup.ok) preferences.setVoice(setup.patch);
          onChanged();
        }}
      />
      {prefs.voice.liveConversation === true ? <LiveTalkLine /> : null}

      {state.phase === "loading" ? (
        <LoadingState label="Reading the ears and voices…" rows={2} />
      ) : null}
      {state.phase === "error" ? (
        <ErrorState
          title="The voice status could not be read"
          error={state.error}
          onRetry={onRetry}
        />
      ) : null}
      {state.phase === "offline" ? (
        <p role="status" className="text-meta-sm text-muted-foreground">
          The live state of each ear and voice is read by the FRIDAY desktop app. The mode you pick
          is saved here and applies when it runs.
        </p>
      ) : null}

      {state.phase === "ready" ? (
        <>
          {state.status.privacyMode ? (
            <p role="status" className="text-meta-sm text-warning">
              Privacy mode is on: speech stays on this PC in every mode.
            </p>
          ) : null}
          <ul className="grid gap-1 sm:grid-cols-2" aria-label="Ears and voices">
            {rows.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-2.5 py-1.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs text-foreground">{row.label}</span>
                  <span className="block truncate text-meta-sm text-muted-foreground">
                    {row.detail}
                  </span>
                </span>
                <StatusPill label={ROW_TONE[row.state].label} tone={ROW_TONE[row.state].tone} />
              </li>
            ))}
          </ul>
          {state.status.hiddenLanes > 0 ? (
            <p className="text-meta-sm text-muted-foreground">
              {state.status.hiddenLanes} cloud lane{state.status.hiddenLanes === 1 ? "" : "s"} that
              cost money or have no free-allowance proof stay hidden until paid access is on.
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              Promise.resolve(onRetry()).then((read) => {
                if (read) toast.success("Every ear and voice was read again");
              })
            }
            title="Read the ears and voices again"
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            Refresh status
          </Button>
        </>
      ) : null}
    </section>
  );
}
