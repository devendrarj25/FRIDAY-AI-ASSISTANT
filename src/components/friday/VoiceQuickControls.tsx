import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Gauge,
  Hand,
  Headphones,
  History,
  Languages,
  Mic,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { BarItem, HudButton } from "@/components/friday/VoiceControlBar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { assistantMode, type AssistantModeState } from "@/lib/friday/assistant-mode";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { PTT_KEY_CHOICES, sanitizePttKey } from "@/lib/friday/push-to-talk-key";
import { listAudioDevices, type AudioDeviceInfo } from "@/lib/friday/voice-audio";
import { applySpeakerChoice, setVoiceDelivery } from "@/lib/friday/voice-library";
import { deviceOptions } from "@/lib/friday/voice-engine/audio-devices";
import { sanitizeEngineMode } from "@/lib/friday/voice-engine/voice-mode";
import {
  languageRows,
  lastReplyText,
  QUICK_MODE_OPTIONS,
  quickVoiceMode,
  quickVoiceModePatch,
  quickVoiceModeTitle,
  replayBlockedReason,
} from "@/lib/friday/voice-quick";
import { cn } from "@/lib/utils";

/**
 * Quick voice controls of the Auto bar. They live in the existing Listen and Speak groups, are built from the bar's own
 * tokens, and each writes the stored key its Settings > Voice row writes (so the two always agree). They change nothing
 * about permissions: the voice mode only narrows what the privacy and billing gates already allow, a device pick
 * reopens the same pipeline Settings reopens, and Replay uses the normal speech path (Auto only, never under Mute).
 * Each one is a BarItem: what does not fit the one row of the bar stands in its More panel.
 */

const QUICK_SELECT =
  "voice-select h-6 max-w-[11rem] truncate rounded-ctl border border-primary/20 bg-transparent px-1.5 text-meta-sm text-muted-foreground transition-colors hover:border-primary/35 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-50";

type DeviceRead =
  | { phase: "loading" }
  | { phase: "unsupported" }
  | { phase: "error" }
  | { phase: "ready"; inputs: AudioDeviceInfo[]; outputs: AudioDeviceInfo[] };

const enumerateSupported = () =>
  typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.enumerateDevices);

async function readDevices(): Promise<DeviceRead> {
  if (!enumerateSupported()) return { phase: "unsupported" };
  try {
    const listed = await listAudioDevices();
    if (!listed.enumerated) return { phase: "error" };
    return { phase: "ready", inputs: listed.inputs, outputs: listed.outputs };
  } catch {
    return { phase: "error" };
  }
}

/** The plugged-in microphones and speakers, read once and again on the system's own devicechange (no timer). */
function useDeviceRead(): { read: DeviceRead; retry: () => void } {
  const [read, setRead] = useState<DeviceRead>({ phase: "loading" });
  const retry = useCallback(() => {
    setRead({ phase: "loading" });
    void readDevices().then(setRead);
  }, []);
  useEffect(() => {
    let live = true;
    const show = () =>
      void readDevices().then((next) => {
        if (live) setRead(next);
      });
    show();
    const md = typeof navigator === "undefined" ? null : navigator.mediaDevices;
    md?.addEventListener?.("devicechange", show);
    return () => {
      live = false;
      md?.removeEventListener?.("devicechange", show);
    };
  }, []);
  return { read, retry };
}

/** A device the quick switch cannot list says why, with a Retry when reading it failed (never a blank select). */
function DeviceNote({ kind, read, retry }: { kind: string; read: DeviceRead; retry: () => void }) {
  if (read.phase === "loading") {
    return (
      <span
        role="status"
        className="inline-flex h-6 items-center rounded-ctl border border-primary/20 px-1.5 text-meta-sm text-muted-foreground"
      >
        Reading {kind}s…
      </span>
    );
  }
  if (read.phase === "unsupported") {
    return (
      <span
        title={`This window cannot list ${kind}s. Settings, Voice still picks one.`}
        className="inline-flex h-6 items-center rounded-ctl border border-primary/20 px-1.5 text-meta-sm text-muted-foreground"
      >
        {kind} list unavailable
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={retry}
      title={`The ${kind} list could not be read. Try again.`}
      aria-label={`Retry reading ${kind}s`}
      className="inline-flex h-6 items-center gap-1 rounded-ctl border border-destructive/40 px-1.5 text-meta-sm text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
    >
      <RefreshCw className="size-3" aria-hidden="true" />
      Retry {kind}s
    </button>
  );
}

function DeviceSelect({
  kind,
  label,
  saved,
  list,
  onPick,
}: {
  kind: "microphone" | "speaker";
  label: string;
  saved: string;
  list: AudioDeviceInfo[];
  onPick: (id: string) => void;
}) {
  const rows = useMemo(() => deviceOptions(kind, saved, list), [kind, saved, list]);
  return (
    <select
      aria-label={label}
      title={`${label}. Changes apply at once; Settings, Voice shows the same choice.`}
      value={saved}
      onChange={(event) => onPick(event.target.value)}
      className={QUICK_SELECT}
    >
      {rows.map((row) => (
        <option key={row.value || "default"} value={row.value} className="bg-background">
          {row.label}
        </option>
      ))}
    </select>
  );
}

/** The microphone and the speaker in use. It reads the devices only while it is open. */
export function DevicePickers() {
  const prefs = usePreferences();
  const { read, retry } = useDeviceRead();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Mic className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {read.phase === "ready" ? (
          <DeviceSelect
            kind="microphone"
            label="Microphone"
            saved={prefs.voice.inputDeviceId}
            list={read.inputs}
            onPick={(id) => {
              preferences.setVoice({ inputDeviceId: id });
              void assistantMode.applyInputChoice();
            }}
          />
        ) : (
          <DeviceNote kind="microphone" read={read} retry={retry} />
        )}
      </div>
      <div className="flex items-center gap-2">
        <Volume2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {read.phase === "ready" ? (
          <DeviceSelect
            kind="speaker"
            label="Speaker"
            saved={prefs.voice.outputDeviceId}
            list={read.outputs}
            onPick={(id) => {
              preferences.setVoice({ outputDeviceId: id });
              void applySpeakerChoice().catch(() => undefined);
            }}
          />
        ) : (
          <DeviceNote kind="speaker" read={read} retry={retry} />
        )}
      </div>
    </div>
  );
}

function DevicesButton() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <HudButton icon={Headphones} label="Devices" title="Microphone and speaker" flips />
      </PopoverTrigger>
      <PopoverContent align="start" className="voice-glass-menu w-72 p-3">
        <DevicePickers />
      </PopoverContent>
    </Popover>
  );
}

/** Listen group: the recognition language, the devices and (push-to-talk only) the hold key. */
export function ListenQuickControls() {
  const prefs = usePreferences();
  const pttOn = prefs.voice.listenStyle === "push-to-talk";
  const languages = languageRows(prefs.voice.recognitionLang);
  return (
    <>
      <BarItem id="language" rank={11}>
        <label className="inline-flex items-center gap-1">
          <Languages className="size-3 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="Recognition language"
            title="Recognition language: what she listens for. Auto hears Hindi, English or mixed."
            value={prefs.voice.recognitionLang}
            onChange={(event) => preferences.setVoice({ recognitionLang: event.target.value })}
            className={QUICK_SELECT}
          >
            {languages.map((row) => (
              <option key={row.value} value={row.value} className="bg-background">
                {row.label}
              </option>
            ))}
          </select>
        </label>
      </BarItem>
      <BarItem id="devices" rank={12}>
        <DevicesButton />
      </BarItem>
      {pttOn ? (
        <BarItem id="ptt-key" rank={16}>
          <label className="inline-flex items-center gap-1">
            <Hand className="size-3 text-muted-foreground" aria-hidden="true" />
            <select
              aria-label="Push-to-talk key"
              title="The key you hold to talk in this window. Auto mode only; Chat and Manual never read it."
              value={sanitizePttKey(prefs.voice.pttKey)}
              onChange={(event) =>
                preferences.setVoice({ pttKey: sanitizePttKey(event.target.value) })
              }
              className={QUICK_SELECT}
            >
              {PTT_KEY_CHOICES.map((choice) => (
                <option key={choice.id} value={choice.id} className="bg-background">
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        </BarItem>
      ) : null}
    </>
  );
}

const selectHasReply = (state: AssistantModeState) => Boolean(lastReplyText(state.captions));

/** The speeds of the bar; Settings, Voice has the slider for everything between. */
const SPEEDS = [0.8, 1, 1.2, 1.5] as const;

/** Speak group: Replay, speak replies on or off, the voice mode and how fast she speaks. */
export function SpeakQuickControls({
  voice,
}: {
  // The Auto bar passes the stop flag and the mode only: Replay reads its own flag from the voice state, so a caption
  // re-renders this group and never the whole bar. A caller with the whole voice state may pass `captions` instead.
  voice: Pick<AssistantModeState, "stopped" | "mode" | "muted"> & {
    captions?: AssistantModeState["captions"];
  };
}) {
  const prefs = usePreferences();
  const [note, setNote] = useState("");
  // The "nothing was replayed" line fades after a few seconds; no timer runs while there is no line.
  useEffect(() => {
    if (!note) return undefined;
    const id = setTimeout(() => setNote(""), 4000);
    return () => clearTimeout(id);
  }, [note]);
  const speakOn = prefs.voice.speakReplies !== false;
  const mode = quickVoiceMode(prefs.voice);
  const rate = prefs.voice.rate;
  const speeds = SPEEDS.some((speed) => speed === rate) ? SPEEDS : [rate, ...SPEEDS];
  const stopped = voice.stopped === true;
  const liveHasReply = useAssistantSlice(selectHasReply);
  const hasReply = voice.captions ? Boolean(lastReplyText(voice.captions)) : liveHasReply;
  const blocked = replayBlockedReason({
    auto: voice.mode === "auto",
    muted: voice.muted,
    stopped,
    hasReply,
  });
  return (
    <>
      <BarItem id="replay" rank={3}>
        <HudButton
          icon={History}
          label="Replay"
          stableLabel="Replay last reply"
          title={blocked || "Replay last reply: say her last answer again"}
          disabled={Boolean(blocked)}
          onClick={() => {
            setNote(assistantMode.replayLastReply() ? "" : "Nothing was replayed.");
          }}
        />
        {note ? (
          <span role="status" className="text-meta-sm text-muted-foreground">
            {note}
          </span>
        ) : null}
      </BarItem>
      <BarItem id="voice-mode" rank={4}>
        <label className="inline-flex items-center gap-1">
          <Cpu className="size-3 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="Voice mode"
            title={quickVoiceModeTitle(mode.value)}
            value={mode.value}
            onChange={(event) => {
              const picked = event.target.value;
              if (picked === "mixed") return;
              preferences.setVoice(quickVoiceModePatch(sanitizeEngineMode(picked)));
            }}
            className={cn(QUICK_SELECT, mode.value === "local" && "text-accent")}
          >
            {mode.value === "mixed" ? (
              <option value="mixed" disabled className="bg-background">
                Mixed
              </option>
            ) : null}
            {QUICK_MODE_OPTIONS.map((row) => (
              <option key={row.value} value={row.value} className="bg-background">
                {row.label}
              </option>
            ))}
          </select>
        </label>
      </BarItem>
      <BarItem id="speak-replies" rank={8}>
        <HudButton
          icon={speakOn ? Volume2 : VolumeX}
          label={speakOn ? "Speak replies" : "Replies silent"}
          stableLabel="Speak replies"
          active={speakOn}
          title={
            speakOn
              ? "Speak replies is on: she says her answers in Auto mode. Click to keep them on screen only."
              : "Speak replies is off: answers stay on screen. Click to hear them again."
          }
          onClick={() => preferences.setVoice({ speakReplies: !speakOn })}
        />
      </BarItem>
      <BarItem id="speed" rank={13}>
        <label className="inline-flex items-center gap-1">
          <Gauge className="size-3 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="Speaking speed"
            title="How fast she speaks. Settings, Voice has the same value on a slider."
            value={String(rate)}
            onChange={(event) => setVoiceDelivery({ rate: Number(event.target.value) })}
            className={QUICK_SELECT}
          >
            {speeds.map((speed) => (
              <option key={speed} value={String(speed)} className="bg-background">
                {speed}x
              </option>
            ))}
          </select>
        </label>
      </BarItem>
    </>
  );
}
