import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { RefreshCw, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { LiveTalkLine } from "@/components/friday/LiveTalkLine";
import { SELECT_CLASS } from "@/components/friday/settings/fields";
import {
  partLines,
  partLineText,
  type PartLine,
} from "@/components/friday/settings/voice-parts-model";
import { useVoiceBrain } from "@/components/friday/models/chat/use-chat-selection";
import { voiceBrainRouteMode } from "@/lib/friday/brain/cognitive-route";
import { StageModeControl } from "@/components/friday/models/voice/StageModeControl";
import { useVoiceFacts } from "@/components/friday/models/voice/use-voice-facts";
import { useVoiceSetup } from "@/components/friday/models/voice/use-voice-setup";
import { VoiceRunsOn } from "@/components/friday/models/voice/VoiceRunsOn";
import { earCard, voiceCard } from "@/lib/friday/models-voice";
import { preferences } from "@/lib/friday/preferences";
import { useAssistantSlice, useHearBlocked } from "@/lib/friday/use-assistant-mode";
import { useBilling } from "@/lib/friday/use-billing";
import { useNetwork } from "@/lib/friday/use-network";
import { usePreferences } from "@/lib/friday/use-preferences";
import type { VoiceModeState } from "@/lib/friday/use-voice-mode-status";
import { modeRows, type ModeRow } from "@/lib/friday/voice-engine/voice-choices";
import {
  cloudVoiceFor,
  DEFAULT_CLOUD_VOICE_BY_PROVIDER,
} from "@/lib/friday/voice-engine/voice-mode";
import { hearVoice } from "@/lib/friday/voice-engine/voice-preview";
import { applyVoiceSetup, VOICE_PARTS } from "@/lib/friday/voice-engine/voice-setup";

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

/** The cloud voice near FRIDAY's own, with a Hear button, and the Live conversation switch with its line. */
export function CloudVoiceChoice({ onChanged }: { onChanged: () => void }) {
  const prefs = usePreferences();
  const hearBlocked = useHearBlocked();
  const [hearing, setHearing] = useState(false);
  const geminiVoice = cloudVoiceFor(prefs.voice, "gemini");
  const pickGeminiVoice = (next: string) => {
    const by = { ...(prefs.voice.cloudVoiceByProvider ?? {}) };
    if (next === DEFAULT_CLOUD_VOICE_BY_PROVIDER["gemini"]) delete by["gemini"];
    else by["gemini"] = next;
    preferences.setVoice({ cloudVoiceByProvider: by });
  };
  const hear = () => {
    setHearing(true);
    void hearVoice("gemini", geminiVoice, "hi")
      .then((out) => {
        if (!out.ok) toast.error(out.reason);
      })
      .finally(() => setHearing(false));
  };
  return (
    <div className="space-y-3">
      <div>
        <span className="label-xs text-muted-foreground">Cloud voice (Gemini speech)</span>
        <div className="flex items-center gap-2">
          <select
            aria-label="Cloud voice (Gemini speech)"
            value={geminiVoice}
            onChange={(e) => pickGeminiVoice(e.target.value)}
            className={SELECT_CLASS}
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
          <Button
            size="sm"
            variant="outline"
            disabled={hearBlocked !== "" || hearing}
            title={hearBlocked || "Hear a short sample"}
            aria-label={`Hear ${geminiVoice}`}
            onClick={hear}
          >
            <Volume2 className="size-4" /> {hearing ? "Speaking…" : "Hear"}
          </Button>
        </div>
        <p className="mt-1 text-meta-sm text-muted-foreground">
          The voices nearest to FRIDAY's own stand first. This one speaks in the Live conversation
          and whenever Speaking runs in the cloud with a Google key.
        </p>
      </div>

      <ToggleRow
        label="Live conversation"
        hint="Off by default. Speech to speech through Gemini Live inside Auto mode, only with a model Google lists as free (or paid access on). Turning it on is your yes to sending microphone audio to Google for these sessions; with a free key Google may use it to improve its products. With a saved voice each sentence is checked on this PC first and goes out as words. It closes on mute, pause, Stop everything, leaving Auto or privacy mode."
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
    </div>
  );
}

/** Who hears, thinks and speaks now, and, where a part he asked the cloud for stayed here, why and one press for it. */
function PartsNow({ onChanged }: { onChanged: () => void }) {
  const { facts } = useVoiceFacts();
  const voice = usePreferences().voice;
  const billing = useBilling();
  const net = useNetwork();
  const router = useRouter({ warn: false });
  // The router's own preview: in Auto a cloud model may lead, and then his words do leave this PC.
  const brain = useVoiceBrain(voiceBrainRouteMode(voice, "voice"), !net.online);
  const lead = brain?.order[0];
  const cloudBrain = lead?.place === "Cloud";
  const liveReady = useAssistantSlice(
    (state) => state.live.phase !== "blocked" && state.live.phase !== "off",
  );
  const choose = useVoiceSetup(facts.keys, onChanged);
  const lines = partLines(
    voice,
    {
      keys: facts.keys,
      online: net.online,
      billingAllowsPaid: billing.billing.paidAccess,
      liveReady,
    },
    {
      ear: earCard(facts).name,
      brain: lead?.label ?? "the chat model",
      speaker: voiceCard(facts).name,
      brainLocal: !cloudBrain,
      noModel: brain !== null && !lead,
    },
  );
  const repair = (line: PartLine) => {
    switch (line.repair?.action) {
      case "add-key":
        void router?.navigate({ to: "/models", search: { section: "cloud" } as never });
        return;
      case "get-model":
        void router?.navigate({
          to: "/models",
          search: { section: "local", view: "get", kind: "chat" } as never,
        });
        return;
      case "turn-on":
        void choose({ mode: "custom", parts: { [line.part]: "cloud" } }, "Allow cloud voice?");
        return;
      case "privacy-off":
        void router?.navigate({
          to: "/settings",
          search: { section: "voice", tab: "privacy", find: "keep-speech-on-this-pc" } as never,
        });
        return;
      case "use-pc":
        void choose({ mode: "custom", parts: { [line.part]: "local" } }, "");
        return;
      default:
    }
  };
  return (
    <ul aria-label="Voice now" className="space-y-1">
      {lines.map((line) => (
        <li key={line.part} className="text-meta-sm" data-voice-part={line.part}>
          <span className={line.place === "cloud" ? "text-warning" : "text-foreground"}>
            {partLineText(line)}
          </span>
          {line.why ? (
            <span className="ml-2 inline-flex flex-wrap items-center gap-2 text-warning">
              Stays on this PC: {line.why}.
              {line.repair ? (
                <Button size="sm" variant="outline" onClick={() => repair(line)}>
                  {line.repair.label}
                </Button>
              ) : null}
            </span>
          ) : line.repair ? (
            <Button size="sm" variant="outline" className="ml-2" onClick={() => repair(line)}>
              {line.repair.label}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings > Voice, Overview, and the Auto window: where voice runs. One control sets hearing, the brain and speaking
 * together (`VoiceRunsOn`, the same one as in Models > Voice); Custom opens a row for each. Under it stands what really
 * hears, thinks and speaks now. Each mode only narrows what the cloud gates already allow, and privacy mode and
 * sensitive lines stay on this PC in every mode, with the reason shown. In the list of every ear and voice a row says
 * Missing only when a file or package is really not there, and Blocked carries the plain reason.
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
  const { facts, refresh } = useVoiceFacts();
  const changed = () => {
    onChanged();
    refresh();
  };
  const status = state.phase === "ready" ? state.status : null;
  const rows = status ? modeRows(status, prefs.voice) : [];
  return (
    <section aria-label="Voice mode" className="space-y-3">
      <VoiceRunsOn
        keys={facts.keys}
        onChanged={changed}
        parts={VOICE_PARTS.map((part) => (
          <StageModeControl
            key={part}
            stage={part}
            status={status}
            keys={facts.keys}
            onChanged={changed}
          />
        ))}
      />
      <PartsNow onChanged={changed} />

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

      {status ? (
        <details>
          <summary className="cursor-pointer text-meta-sm text-muted-foreground">
            Every ear and voice
          </summary>
          <div className="mt-2 space-y-2">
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
            {status.hiddenLanes > 0 ? (
              <p className="text-meta-sm text-muted-foreground">
                {status.hiddenLanes} cloud lane{status.hiddenLanes === 1 ? "" : "s"} that cost money
                or have no free-allowance proof stay hidden until paid access is on.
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
          </div>
        </details>
      ) : null}
    </section>
  );
}
