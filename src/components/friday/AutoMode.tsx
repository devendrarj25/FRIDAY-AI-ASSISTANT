import { VoiceDownloadBar } from "./VoiceDownloadBar";
import {
  Activity,
  ArrowDown,
  Check,
  Copy,
  Cpu,
  Ear,
  Eraser,
  Hand,
  ListTree,
  Keyboard,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "@tanstack/react-router";
import { Composer, type ComposerHandle } from "@/components/friday/ChatDock";
import { HudBadge } from "@/components/friday/NeuralCircuit";
import { HistoryMenu, RenameChatField } from "@/components/friday/ChatHistoryMenus";
import {
  DockBox,
  faultContext,
  remPx,
  SessionNumbers,
  TopBox,
  useDockRows,
  useFrameLevel,
  useVoicePane,
  useVoiceWindowLevel,
  voicePane,
  type CaptionPanel,
} from "@/components/friday/main-frame";
import { useFridayHud, type FridayHud } from "@/lib/friday/use-friday-live";
import { brain, type BrainState } from "@/lib/friday/brain-engine";
import type { ChatHistory } from "@/lib/friday/chat-history-controller";
import type { Session } from "@/lib/friday/chat-history";
import { useBrainSlice } from "@/lib/friday/use-brain";
import { useChatHistory } from "@/lib/friday/use-chat-history";
import { assistantMode, type AssistantModeState } from "@/lib/friday/assistant-mode";
import { shallowEqual, useAssistantMode, useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { usePreferences } from "@/lib/friday/use-preferences";
import { cn } from "@/lib/utils";
import { faultLanguage, plainFaultLine } from "@/lib/friday/mic-session";
import { healFault } from "@/lib/friday/voice-heal";
import { faultIsFixable } from "@/lib/friday/voice-readiness";
import { pttActive, subscribePtt } from "@/lib/friday/push-to-talk";
import { AutonomyDial } from "@/components/friday/AutonomyDial";
import { rememberRun, voiceAutoGraph } from "@/lib/friday/flow-modes";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import { preferences } from "@/lib/friday/preferences";
import { autonomy } from "@/lib/friday/self/autonomy";
import { chatSwitchHold } from "@/lib/friday/chat-turn";
import { copyText } from "@/lib/friday/clipboard";
import {
  isTypingTarget,
  levelForKey,
  voiceErrorChip,
  voiceLevel,
  type ChatLevel,
} from "@/lib/friday/chat-level";
import { VoiceDiagnostics } from "@/components/friday/VoiceDiagnostics";
import { VoiceEnginePanel } from "@/components/friday/VoiceEnginePanel";
import { VoiceTaskPanel } from "@/components/friday/VoiceTaskPanel";
import { VoiceNoteBanner } from "@/components/friday/VoiceNotesPanel";
import {
  BarItem,
  BarRowBox,
  HudButton,
  HudDivider,
  HudGroup,
  NoticeRow,
  VoiceLevelSwitch,
  MicFaultPanel,
  PhaseChip,
  ModeChips,
  LatencyChip,
} from "@/components/friday/VoiceControlBar";
import { interimPlaceholder, plainStateLabel } from "@/components/friday/voice-live-status-model";
import { VoiceLevelMeter } from "@/components/friday/VoiceLevelMeter";
import { voiceLatency } from "@/lib/friday/voice-engine/latency-monitor";
import { VoiceTranscript } from "@/components/friday/VoiceTranscript";
import { ListenQuickControls, SpeakQuickControls } from "@/components/friday/VoiceQuickControls";
import {
  copyStripFace,
  DELETE_CONFIRM_MS,
  deleteHeardFace,
  pauseTitle,
  resetMicBlockedReason,
  type CopyNote,
  type DeleteStep,
} from "@/components/friday/auto-bar-model";
import { pttKeyHint } from "@/lib/friday/push-to-talk-key";
import { namedEarLine, namedSpeakerLine, type EarLang } from "@/lib/friday/ear-lines";
import { useEarFacts } from "@/lib/friday/use-ear-facts";
import { LiveTalkLine } from "@/components/friday/LiveTalkLine";
import { ModelQuickPick } from "@/components/friday/ModelQuickPick";
import {
  voiceNotices,
  type VoiceNotice,
  type VoiceNoticeAction,
} from "@/components/friday/voice-notices-model";
import { desktopApi, isDesktopApp } from "@/lib/friday/desktop";
import { quickPick } from "@/lib/friday/model-quick-pick";
import { useCoreLive } from "@/lib/friday/use-kernel-status";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { PANEL_BUTTON } from "@/components/friday/ui";

/**
 * What Auto Mode puts into the main window: the voice bar over the graphic and the caption box under it.
 *
 * The graphic itself is the window's own (MainWindow.tsx), the same one Manual shows. Voice state sits in one control
 * bar (Listen, Speak, Safety, Tools) that is one row at every width, with one notice row under it, and everything
 * FRIDAY says or needs to show lands in the caption box.
 *
 * Three levels (chat-level.ts, saved under friday.voice.level.v1): Compact shows the last two caption lines, Expanded
 * the whole caption box (FRIDAY can lift Compact to Expanded for code or long text), and Transcript covers the graphic
 * with a centred conversation. The microphone chip and Stop everything are on the bar at every level.
 */

/** A caption-strip button; `pressed` marks an open panel. */
function StripButton({
  icon: Icon,
  label,
  title,
  pressed,
  stableLabel,
  tone,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  pressed?: boolean;
  /** A fixed accessible name for a toggle whose visible label flips; it goes with aria-pressed. */
  stableLabel?: string;
  tone?: "warning" | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={pressed}
      {...(stableLabel ? { "aria-label": stableLabel } : {})}
      className={cn(
        "relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-ctl px-1.5 py-0.5 transition-colors duration-150 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 active:bg-primary/15 before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
        pressed && "bg-primary/10 text-primary",
        tone === "warning" && "text-warning",
      )}
    >
      <Icon className="size-3.5" />
      {/* A narrow strip hides the words, but never one that asks or warns ("muted", "click again"). */}
      <span className={tone ? undefined : "strip-label"}>{label}</span>
    </button>
  );
}

/** Live voice pipeline trace: mic → segment → transcript → wake word. */
function VoicePipelineLog({ voice }: { voice: AssistantModeState }) {
  if (!voice.voiceLog.length) {
    return (
      <p className="text-meta-sm text-muted-foreground">
        No pipeline step yet. Speak in Auto mode and each step shows here.
      </p>
    );
  }
  return (
    <ul className="space-y-0.5">
      {voice.voiceLog
        .slice(-30)
        .reverse()
        .map((entry, index) => (
          <li key={`${entry.at}-${entry.stage}-${index}`} className="flex gap-2">
            <span
              className={cn(
                "w-20 shrink-0 text-meta-sm uppercase",
                entry.stage === "error" || entry.stage === "dropped"
                  ? "text-destructive"
                  : entry.stage === "transcript"
                    ? "text-accent"
                    : "text-muted-foreground",
              )}
            >
              {entry.stage}
            </span>
            <span className="min-w-0 break-words text-meta-sm text-muted-foreground">
              {entry.detail}
              {entry.repeat && entry.repeat > 1 ? ` x${entry.repeat}` : ""}
            </span>
          </li>
        ))}
    </ul>
  );
}

/** Words for the mic chip's accessible name: what the microphone is doing. */
function micState(
  voice: Pick<AssistantModeState, "error" | "muted" | "paused" | "listening">,
): string {
  if (voice.error) return "error";
  if (voice.muted) return "muted";
  if (voice.paused) return "paused";
  if (voice.listening) return "listening";
  return "off";
}

/**
 * Whether the talk key is held or toggled on. It follows the push-to-talk store, and while it is on it looks again
 * every second, so a hold that timed out (nothing emits then) stops saying "listening". No timer while it is off.
 */
function usePttActive(): boolean {
  const on = useSyncExternalStore(
    subscribePtt,
    () => pttActive(),
    () => false,
  );
  const [beat, tick] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    const id = setTimeout(() => tick((n) => n + 1), 1000);
    return () => clearTimeout(id);
  }, [on, beat]);
  return on && pttActive();
}

/*
 * What each part of the screen draws, as a slice of the voice state. A slice compares shallowly, so a caption, an
 * interim line or a pipeline row re-renders only the part that shows it, and the bar, the stage and the circuit
 * stay as they were. The numbers on the HUD strip come from `useFridayHud` for the same reason.
 */
const selectBar = (state: AssistantModeState) => ({
  mic: state.mic,
  error: state.error,
  status: state.status,
  muted: state.muted,
  paused: state.paused,
  listening: state.listening,
  speaking: state.speaking,
  awake: state.awake,
  handsFree: state.handsFree,
  dictating: state.dictating,
  voiceState: state.voiceState,
  phase: state.phase,
  pending: state.pending,
  download: state.download,
  repair: state.repair,
  // What the quick controls read: the stop flag and the mode. Replay reads its own flag (see SpeakQuickControls), so
  // a caption never re-renders the bar.
  stopped: state.stopped,
  mode: state.mode,
  // The engine that spoke the last line, named on the bar (primitives, so the shallow compare holds).
  ttsEngine: state.tts.engine,
  ttsVoice: state.tts.voice,
});

const selectCaptions = (state: AssistantModeState) => ({
  captions: state.captions,
  interim: state.interim,
  display: state.display,
  pending: state.pending,
  voiceState: state.voiceState,
  voiceLogCount: state.voiceLog.length,
  handsFree: state.handsFree,
  muted: state.muted,
  paused: state.paused,
  error: state.error,
  speaking: state.speaking,
  mic: state.mic,
});

const selectRunLabel = (hud: FridayHud) => hud.runLabel;
/** An answer of the owner's own turn is being made (a background task is not one). */
const selectAnswering = (state: BrainState) => {
  const run = state.runs.find((row) => row.id === state.activeRunId);
  return Boolean(run && run.owner?.kind !== "task");
};

/** The owner's pick is saved; Compact and Expanded also drive `expanded`. */
function selectLevel(next: ChatLevel) {
  voiceLevel.set(next);
  if (next !== 3) assistantMode.setExpanded(next === 2);
}

const RunChip = memo(function RunChip() {
  const label = useFridayHud(selectRunLabel);
  if (label === null) return null;
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-ctl border border-primary/30 bg-primary/5 px-2 text-primary">
      <Loader2 className="size-3 animate-spin" />
      {label}
    </span>
  );
});

/** The owner's language for the named ear line: Hinglish when the fault language is Hinglish, else English or Hindi. */
function earLangOf(faultLang: string): EarLang {
  return faultLang === "hinglish" || faultLang === "hi" ? (faultLang as EarLang) : "en";
}

/**
 * The named speech-to-text line (engine, model, device, stage and seconds; on the CPU the reason and the day of the
 * card block) and, while the card is blocked, the Retry on GPU control. Read on the shared poller only while Auto is on.
 */
const EarNamedChip = memo(function EarNamedChip({ on, lang }: { on: boolean; lang: EarLang }) {
  const { facts, retryGpu } = useEarFacts(on);
  const [retrying, setRetrying] = useState(false);
  const line = on ? namedEarLine(facts, lang) : null;
  if (!line) return null;
  const blocked = Boolean(facts?.cudaBlock) && facts?.device !== "cuda";
  return (
    <>
      <span
        role="status"
        aria-live="polite"
        aria-label={line}
        data-ear-stage={facts?.stage || ""}
        title={facts?.reason ? `${line}\n${facts.reason}` : line}
        className="voice-ear-chip inline-flex h-6 max-w-full items-center gap-1.5 truncate rounded-ctl border border-primary/25 bg-primary/5 px-2 text-muted-foreground"
      >
        <Ear className="size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{line}</span>
      </span>
      {blocked ? (
        <HudButton
          icon={Cpu}
          label={retrying ? "Retrying on GPU" : "Retry on GPU"}
          title="Clear the speech card block and load the speech model on the GPU again"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void retryGpu().finally(() => setRetrying(false));
          }}
        />
      ) : null}
    </>
  );
});

const selectStop = (state: AssistantModeState) =>
  state.speaking ? "speaking" : state.phase === "thinking" ? "thinking" : "";

/** One place ends what she does now: what she says, or the answer she is still thinking about. */
const StopControl = memo(function StopControl() {
  const doing = useAssistantSlice(selectStop);
  const answering = useBrainSlice(selectAnswering);
  if (doing === "speaking") {
    return (
      <BarItem id="stop" rank={0}>
        <HudButton
          icon={Square}
          onClick={() => assistantMode.stopSpeaking()}
          title="Stop speaking: silences this reply and keeps listening"
          label="Stop speaking"
        />
      </BarItem>
    );
  }
  if (!doing && !answering) return null;
  return (
    <BarItem id="stop" rank={0}>
      <HudButton
        icon={Square}
        onClick={stopAnswer}
        title="Stop answer: ends the answer she is thinking about and keeps listening"
        label="Stop answer"
      />
    </BarItem>
  );
});

/** The control bar. The microphone state and Stop everything are on it at every level. */
const ControlBar = memo(function ControlBar({
  level,
  panel,
  sessions,
  history,
  onSwitchChat,
}: {
  level: ChatLevel;
  panel: CaptionPanel;
  sessions: Session[];
  history: ChatHistory;
  onSwitchChat: (id: string) => void;
}) {
  const voice = useAssistantSlice(selectBar, shallowEqual);
  const talkHeld = usePttActive();
  const prefs = usePreferences();
  const faultLang = faultLanguage(prefs.voice);
  const wakeWord = prefs.voice.wakeWord.trim();
  const sayWake = `say “${wakeWord} …”`;
  // No router in a static render; Voice settings then simply does nothing.
  const router = useRouter({ warn: false });
  const full = level === 3;
  const resetBlocked = resetMicBlockedReason({
    muted: voice.muted,
    paused: voice.paused,
    stopped: voice.stopped === true,
  });
  // The last finished turn's time to first sound, read from the one latency record (null until a turn ran).
  // The monitor has no subscribe, so this refreshes on the voice-state re-render that follows each turn.
  const lastTurn = voiceLatency.summary("budget.firstSound");
  const micLine = plainFaultLine(voice.status, faultLang, faultContext(voice));

  const openVoiceFlow = () => {
    const prefsNow = preferences.getSnapshot();
    const dial = autonomy.getSnapshot();
    const heard = assistantMode.getSnapshot();
    const graph = rememberRun(
      voiceAutoGraph({
        voiceState: heard.voiceState,
        error: heard.error,
        paused: heard.paused,
        wakeWord: prefsNow.voice.wakeWord,
        lastWake: heard.lastWake?.detail || "",
        approvalLevel: dial.approvalLevel,
        halted: dial.halted,
        attentionWindow: prefsNow.fields["attentionWindow"] || "",
        stt: heard.stt,
        tts: heard.tts,
      }),
    );
    // A speech model that is still loading is a live session getting ready (no error line), so it opens the watch.
    const live =
      heard.mode === "auto" &&
      heard.voiceState !== "OFF" &&
      !(heard.voiceState === "ERROR" && heard.error) &&
      heard.voiceState !== "PAUSED";
    flowStudio.openBoard(graph, live ? "watch" : "chart");
  };

  const openVoiceSettings = () => {
    void router?.navigate({ to: "/settings", search: { section: "voice" } as never });
  };

  const speakerLine = namedSpeakerLine({ engine: voice.ttsEngine, voice: voice.ttsVoice });
  return (
    // The place of Stop is kept free while there is nothing to stop, so no control jumps when she starts to answer.
    <BarRowBox
      keep="stop"
      className="flex max-w-full shrink-0 flex-nowrap items-center gap-1.5 overflow-x-clip px-3 py-2.5 text-meta-sm"
    >
      <HudGroup label="Listen">
        <BarItem id="mic" rank={0} wish={10}>
          {/* What the microphone is doing right now. Never hidden, never moved
            into More. */}
          <span
            role="status"
            aria-live="polite"
            aria-label={`Microphone ${micState(voice)}: ${micLine}`}
            title={micLine}
            data-mic={micState(voice)}
            className={cn(
              "voice-mic-chip inline-flex h-6 w-40 min-w-0 items-center gap-1.5 rounded-ctl border px-2",
              voice.error
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : voice.listening
                  ? "border-accent/40 bg-accent/10 text-accent"
                  : "border-primary/25 bg-primary/5 text-muted-foreground",
            )}
          >
            {voice.listening ? (
              <Mic className="size-3 shrink-0 pulse-dot" />
            ) : (
              <MicOff className="size-3 shrink-0" />
            )}
            <span className="min-w-0 truncate">
              {voice.muted ? "muted · " : ""}
              {micLine}
            </span>
          </span>
        </BarItem>
        <BarItem id="meter" rank={9}>
          <VoiceLevelMeter active={voice.listening && !voice.muted && !voice.paused} />
        </BarItem>
        <BarItem id="phase" rank={0}>
          <PhaseChip
            phase={voice.phase}
            voiceState={voice.voiceState}
            pending={voice.pending !== null}
          />
        </BarItem>
        <BarItem id="pause" rank={0}>
          <HudButton
            icon={voice.paused ? Play : Pause}
            onClick={() => assistantMode.setPaused(!voice.paused)}
            active={voice.paused}
            flips
            title={pauseTitle({ paused: voice.paused })}
            label={voice.paused ? "Resume listening" : "Pause listening"}
          />
        </BarItem>
        {assistantMode.listenStyle() === "push-to-talk" ? (
          <BarItem id="ptt" rank={1}>
            <HudButton
              icon={Hand}
              // Keyboard activation (Enter or Space on the focused button) toggles.
              onClick={(event) => {
                if (event.detail === 0) assistantMode.togglePushToTalk();
              }}
              onPointerDown={() => assistantMode.holdToTalk(true)}
              onPointerUp={() => assistantMode.holdToTalk(false)}
              onPointerLeave={() => assistantMode.holdToTalk(false)}
              title={
                prefs.voice.pttKey === "ctrl-space"
                  ? "Hold to talk. Ctrl+Space in this window, Ctrl+Alt+Space toggles from anywhere."
                  : pttKeyHint(prefs.voice.pttKey)
              }
              active={talkHeld}
              flips
              label={talkHeld ? "listening · release to send" : "hold to talk"}
            />
          </BarItem>
        ) : null}
        <BarItem id="hands-free" rank={2}>
          <HudButton
            icon={Ear}
            onClick={() => assistantMode.toggleHandsFree()}
            // The label says the switch's state; how to talk now goes to the tooltip.
            title={`Hands-free: speak without repeating the wake word. Now: ${
              voice.handsFree && !voice.error
                ? "hands-free · just talk"
                : voice.awake && !voice.error
                  ? "awake · go ahead"
                  : wakeWord
                    ? sayWake
                    : "say your wake word …"
            }`}
            active={voice.handsFree}
            stableLabel="Hands-free"
            label={voice.handsFree ? "Hands-free on" : "Hands-free off"}
          />
        </BarItem>
        <ListenQuickControls />
        <BarItem id="reset" rank={17}>
          <HudButton
            icon={RotateCcw}
            onClick={() => assistantMode.resetMicrophone()}
            disabled={Boolean(resetBlocked)}
            title={resetBlocked || "Close and reopen the microphone"}
            label="Reset microphone"
          />
        </BarItem>
        <BarItem id="ear" rank={22}>
          <EarNamedChip on={voice.mode === "auto"} lang={earLangOf(faultLang)} />
        </BarItem>
      </HudGroup>

      <HudDivider />
      <HudGroup label="Speak">
        <StopControl />
        <BarItem id="mute" rank={0}>
          <HudButton
            icon={voice.muted ? VolumeX : Volume2}
            onClick={() => assistantMode.toggleMuted()}
            active={voice.muted}
            flips
            title={
              voice.muted
                ? "Unmute: brings her voice and the microphone back"
                : "Mute: stops her voice and the microphone"
            }
            label={voice.muted ? "Unmute voice" : "Mute voice"}
          />
        </BarItem>
        <SpeakQuickControls voice={voice} model={!full} />
        {speakerLine ? (
          <BarItem id="speaker" rank={23}>
            <span
              role="status"
              className="voice-speaker-chip inline-flex h-6 max-w-full items-center gap-1.5 truncate rounded-ctl border border-primary/25 bg-primary/5 px-2 text-muted-foreground"
            >
              <Volume2 className="size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{speakerLine}</span>
            </span>
          </BarItem>
        ) : null}
      </HudGroup>

      <HudDivider />
      {/* How much FRIDAY may do without asking, and the kill switch */}
      <HudGroup label="Safety">
        <BarItem id="safety" rank={0}>
          <AutonomyDial compact />
        </BarItem>
      </HudGroup>

      <HudDivider />
      <HudGroup label="Tools">
        <BarItem id="new-chat" rank={6}>
          <HudButton
            icon={MessageSquarePlus}
            title="New chat: this one is saved first"
            label="New chat"
            flips
            onClick={() => history.newChat()}
          />
        </BarItem>
        <BarItem id="history" rank={7}>
          <HistoryMenu
            sessions={sessions}
            history={history}
            onSwitch={onSwitchChat}
            variant="outline"
          />
        </BarItem>
        <BarItem id="settings" rank={14}>
          <HudButton
            icon={Settings2}
            title="Open Settings, Voice"
            label="Voice settings"
            onClick={openVoiceSettings}
          />
        </BarItem>
        <BarItem id="flow" rank={15}>
          <HudButton
            icon={Workflow}
            title="Open this voice session as a live flow"
            label="Voice flow"
            onClick={openVoiceFlow}
          />
        </BarItem>
        {/* At the other levels these three are on the strip over the captions. */}
        {full ? (
          <>
            <BarItem id="diagnostics" rank={18}>
              <HudButton
                icon={Activity}
                label="Diagnostics"
                title={
                  panel === "diagnostics" ? "Close voice diagnostics" : "Open voice diagnostics"
                }
                active={panel === "diagnostics"}
                onClick={() => voicePane.toggle("diagnostics")}
              />
            </BarItem>
            <BarItem id="pipeline" rank={19}>
              <HudButton
                icon={ListTree}
                label="Pipeline"
                title={
                  panel === "pipeline" ? "Close the voice pipeline" : "Open the voice pipeline"
                }
                active={panel === "pipeline"}
                onClick={() => voicePane.toggle("pipeline")}
              />
            </BarItem>
            <BarItem id="engine" rank={20}>
              <HudButton
                icon={SlidersHorizontal}
                label="Voice engine"
                title={panel === "engine" ? "Close the voice engine" : "Open the voice engine"}
                active={panel === "engine"}
                onClick={() => voicePane.toggle("engine")}
              />
            </BarItem>
          </>
        ) : null}
      </HudGroup>

      {voice.handsFree || voice.dictating ? (
        <BarItem id="modes" rank={21}>
          <ModeChips handsFree={voice.handsFree} dictating={voice.dictating} />
        </BarItem>
      ) : null}
      <BarItem id="latency" rank={24}>
        <LatencyChip summary={lastTurn} />
      </BarItem>
      <BarItem id="run" rank={25}>
        <RunChip />
      </BarItem>
      {full ? (
        <BarItem id="size" rank={0}>
          <VoiceLevelSwitch level={level} onSelect={selectLevel} />
        </BarItem>
      ) : null}
    </BarRowBox>
  );
});

/** The page a brain without a model is mended on. */
const MODEL_PAGE = {
  "get-model": { section: "local", open: "get" },
  "connect-model": { section: "cloud" },
  "choose-model": { section: "voice" },
} as const;

/** Why she cannot hear, think or speak now, one line each, with the press that mends it. */
function ReasonRows({
  rows,
  onPress,
}: {
  rows: VoiceNotice[];
  onPress: (id: VoiceNoticeAction) => void;
}) {
  return rows.map((row) => (
    <span
      key={row.id}
      role="status"
      data-voice-reason={row.id}
      className={cn(
        "inline-flex min-h-6 max-w-full flex-wrap items-center gap-1.5 rounded-ctl border px-2 py-0.5",
        row.chosen
          ? "border-primary/25 bg-primary/5 text-muted-foreground"
          : "border-warning/40 bg-warning/10 text-warning",
      )}
    >
      <span className="min-w-0 break-words">{row.line}</span>
      <button type="button" className={PANEL_BUTTON} onClick={() => onPress(row.id)}>
        {row.label}
      </button>
    </span>
  ));
}

/** A Live talk he asked for that is not up, for a reason nothing else on the bar shows. */
const selectLiveTrouble = (state: AssistantModeState) =>
  (state.live.phase === "blocked" || state.live.phase === "fallback") &&
  !["off", "muted", "paused", "halted"].includes(state.live.code);
const selectHeldByCall = () => assistantMode.heldByCall();
const selectVoiceFailed = (state: AssistantModeState) =>
  state.tts.engine === "none" ? (state.tts.lastError ?? "") : "";

/**
 * What is wrong or under way, the most important first, in the one notice row: the microphone, a fault with its Fix
 * control, the speech model, a download.
 */
const VoiceNotices = memo(function VoiceNotices() {
  const voice = useAssistantSlice(selectBar, shallowEqual);
  const prefs = usePreferences();
  const faultLang = faultLanguage(prefs.voice);
  const registry = useModelRegistry();
  const serviceUp = useCoreLive();
  const heldByCall = useAssistantSlice(selectHeldByCall);
  const voiceFailed = useAssistantSlice(selectVoiceFailed);
  const liveTrouble = useAssistantSlice(selectLiveTrouble);
  const router = useRouter({ warn: false });
  const errorLine = voice.error
    ? plainFaultLine(voice.error, faultLang, faultContext(voice))
    : null;
  // One owner per status on the bar. The mic chip already says a fault in the same words, so the error chip then
  // carries only its Fix control; a running download bar owns its repair (percent and Cancel), so the chip steps
  // back; and a running repair shows what it is fixing, not the stale fault it is fixing.
  const micLine = plainFaultLine(voice.status, faultLang, faultContext(voice));
  const downloadShown = Boolean(
    voice.download && voice.download.stage !== "ready" && voice.download.stage !== "failed",
  );
  // The class of the error line: a line no fault class names (a notice, a warm-up) is shown neutral, never red.
  const errorFault = voice.error ? healFault(voice.error) : "none";
  const fixable = voice.error ? voice.repair.fixable || faultIsFixable(errorFault) : false;
  const errorChip = voiceErrorChip({
    error: errorLine,
    micLine,
    repairRunning: voice.repair.running,
    downloadShown,
    fixable,
  });
  const reasons = voiceNotices({
    stopped: voice.stopped === true,
    paused: voice.paused,
    muted: voice.muted,
    heldByCall,
    serviceUp: isDesktopApp() ? serviceUp : null,
    model: quickPick(registry, "voice", { stage: prefs.voice.stageModes.brain }).fault,
    speakReplies: prefs.voice.speakReplies !== false,
    voiceFailed,
    fixShown: voice.repair.running || (errorChip.show && fixable),
  });
  const mend = (id: VoiceNoticeAction) => {
    switch (id) {
      case "resume-all":
        autonomy.resume();
        return;
      case "resume":
        assistantMode.setPaused(false);
        return;
      case "unmute":
        assistantMode.setMuted(false);
        return;
      case "listen-in-call":
        assistantMode.listenDuringCall();
        return;
      case "restart-service":
        void desktopApi()?.restartKernel?.("owner asked");
        return;
      case "speak-replies":
        preferences.setVoice({ speakReplies: true });
        return;
      case "fix-voice":
        assistantMode.fixVoice();
        return;
      default:
        void router?.navigate({ to: "/models", search: MODEL_PAGE[id] as never });
    }
  };
  // The voice that failed is one fault: with a row of its own the chip does not say it a second time.
  const saidBelow = reasons.some((row) => row.id === "fix-voice");
  return (
    <NoticeRow>
      <MicFaultPanel onRetry={() => assistantMode.fixVoice()} />
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2 text-meta-sm not-first:pt-1.5 empty:hidden">
        <ReasonRows rows={reasons} onPress={mend} />
        {liveTrouble && prefs.voice.liveConversation === true ? <LiveTalkLine /> : null}
        {errorChip.show &&
        !(saidBelow && /voice output failed/i.test(voice.error ?? "")) &&
        voice.error ? (
          <span
            data-voice-error-fault={errorFault}
            className={cn(
              "inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-ctl border px-2 py-0.5",
              errorFault === "none"
                ? "border-primary/30 bg-primary/5 text-primary"
                : "border-destructive/40 bg-destructive/10 text-destructive",
            )}
          >
            {errorChip.text ? <span className="min-w-0 break-words">{errorChip.text}</span> : null}
            {/* The Fix control shows only for a defect FRIDAY can repair, and not while a repair is already running. */}
            {voice.repair.running ? (
              <span
                role="status"
                className="inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5"
                aria-label={`Fixing voice: ${voice.repair.step || "working"}`}
              >
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                Fixing {voice.repair.step}
              </span>
            ) : fixable ? (
              <button
                type="button"
                title="Fix voice"
                className="inline-flex shrink-0 items-center gap-1 rounded-ctl border border-destructive/40 px-1.5 py-0.5 transition-colors hover:bg-destructive/15 active:bg-destructive/25"
                onClick={() => assistantMode.fixVoice()}
              >
                <Wrench className="size-3" />
                Fix voice
              </button>
            ) : null}
          </span>
        ) : null}
        <VoiceDownloadBar download={voice.download} />
      </div>
    </NoticeRow>
  );
});

const CaptionTools = memo(function CaptionTools({
  follow,
  copied,
  deleteStep,
  onToggleFollow,
  onCopy,
  onDeleteHeard,
}: {
  follow: boolean;
  copied: CopyNote;
  deleteStep: DeleteStep;
  onToggleFollow: () => void;
  onCopy: () => void;
  onDeleteHeard: () => void;
}) {
  return (
    <>
      <StripButton
        icon={follow ? Pause : Play}
        label={follow ? "follow" : "paused"}
        title={follow ? "Pause auto-scroll" : "Resume auto-scroll"}
        stableLabel="Follow latest captions"
        pressed={follow}
        onClick={onToggleFollow}
      />
      <StripButton
        icon={copied === "copied" ? Check : Copy}
        label={
          copied === "idle" ? "copy" : copied === "copied" ? "copied" : copyStripFace(copied).label
        }
        title={copied === "idle" ? "Copy transcript" : copyStripFace(copied).title}
        tone={copied === "failed" ? "warning" : undefined}
        onClick={onCopy}
      />
      <StripButton
        icon={Eraser}
        label="clear"
        title="Clear captions"
        onClick={() => assistantMode.clearCaptions()}
      />
      <StripButton
        icon={Trash2}
        label={deleteStep === "idle" ? "delete heard" : deleteHeardFace(deleteStep).label}
        title={
          deleteStep === "idle"
            ? "Delete the heard log on this PC"
            : deleteHeardFace(deleteStep).title
        }
        tone={deleteStep === "confirm" ? "warning" : undefined}
        onClick={onDeleteHeard}
      />
    </>
  );
});

/** The strip over the captions. It takes strings and flags only, so a caption never re-renders it. */
const CaptionStrip = memo(function CaptionStrip({
  showing,
  stateLabel,
  pipelineCount,
  muted,
  level,
  panel,
  onType,
  follow,
  copied,
  deleteStep,
  onToggleFollow,
  onCopy,
  onDeleteHeard,
}: {
  showing: boolean;
  stateLabel: string;
  pipelineCount: number;
  muted: boolean;
  level: ChatLevel;
  panel: CaptionPanel;
  /** Compact has no box to write in: this opens it. */
  onType: (() => void) | null;
  follow: boolean;
  copied: CopyNote;
  deleteStep: DeleteStep;
  onToggleFollow: () => void;
  onCopy: () => void;
  onDeleteHeard: () => void;
}) {
  return (
    <div className="voice-strip flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-primary/15 px-3 py-1">
      <p className="label-xs text-primary/60">Live captions{showing ? " · showing" : ""}</p>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-meta-sm text-muted-foreground">
        <StripButton
          icon={Activity}
          label={`diagnostics · ${stateLabel}`}
          title={panel === "diagnostics" ? "Close voice diagnostics" : "Open voice diagnostics"}
          pressed={panel === "diagnostics"}
          onClick={() => voicePane.toggle("diagnostics")}
        />
        <StripButton
          icon={ListTree}
          label={`pipeline · ${pipelineCount}`}
          title={panel === "pipeline" ? "Close the voice pipeline" : "Open the voice pipeline"}
          pressed={panel === "pipeline"}
          onClick={() => voicePane.toggle("pipeline")}
        />
        <StripButton
          icon={SlidersHorizontal}
          label="engine"
          title={panel === "engine" ? "Close the voice engine" : "Open the voice engine"}
          pressed={panel === "engine"}
          onClick={() => voicePane.toggle("engine")}
        />
        <span aria-hidden className="h-3.5 w-px bg-primary/15" />
        {onType ? (
          <StripButton
            icon={Keyboard}
            label="type"
            title="Type to her instead of speaking"
            onClick={onType}
          />
        ) : null}
        <StripButton
          icon={muted ? VolumeX : Volume2}
          label={muted ? "muted" : "voice"}
          title={
            muted
              ? "Unmute: brings her voice and the microphone back"
              : "Mute: stops her voice and the microphone"
          }
          stableLabel="Mute voice and microphone"
          pressed={muted}
          tone={muted ? "warning" : undefined}
          onClick={() => assistantMode.toggleMuted()}
        />
        <CaptionTools
          follow={follow}
          copied={copied}
          deleteStep={deleteStep}
          onToggleFollow={onToggleFollow}
          onCopy={onCopy}
          onDeleteHeard={onDeleteHeard}
        />
        <VoiceLevelSwitch level={level} onSelect={selectLevel} />
      </div>
    </div>
  );
});

/** The side pane for diagnostics, the pipeline or the engine. It reads the whole voice state, so it exists only while open. */
function VoicePanePanel({ panel }: { panel: Exclude<CaptionPanel, null> }) {
  const voice = useAssistantMode();
  return (
    <aside
      aria-label={
        panel === "diagnostics"
          ? "Voice diagnostics"
          : panel === "engine"
            ? "Voice engine"
            : "Voice pipeline"
      }
      className="min-h-0 select-text overflow-y-auto border-t border-primary/15 px-3 py-1.5 max-md:max-h-[55%] md:w-[min(52%,640px)] md:border-l md:border-t-0"
    >
      {/* The real values behind the pipeline: mic, VAD, wake engine,
          STT, TTS and session — plus the real runtime self-test.
          Mounted only while open, so its live meters cost nothing
          while FRIDAY is just listening. */}
      {panel === "diagnostics" ? (
        <VoiceDiagnostics voice={voice} />
      ) : panel === "engine" ? (
        <VoiceEnginePanel />
      ) : (
        <VoicePipelineLog voice={voice} />
      )}
    </aside>
  );
}

/**
 * FRIDAY's own box: captions + anything she needs to show. Diagnostics and the pipeline open in their own pane
 * beside the captions, so the captions never move.
 */
const CaptionBox = memo(function CaptionBox({
  level,
  panel,
}: {
  level: ChatLevel;
  panel: CaptionPanel;
}) {
  const voice = useAssistantSlice(selectCaptions, shallowEqual);
  const prefs = usePreferences();
  const faultLang = faultLanguage(prefs.voice);
  const wakeWord = prefs.voice.wakeWord.trim();
  const full = level === 3;
  const scroller = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState<CopyNote>("idle");
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "delete heard" asks once more before it deletes, and cancels itself.
  const [deleteStep, setDeleteStep] = useState<DeleteStep>("idle");
  const deleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Only the last couple of exchanges at Compact; full history otherwise.
  const tall = level >= 2 || panel !== null;
  // The conversation holds what was said to FRIDAY and what she said back.
  // Room talk she overheard (tag "ambient") stays in the heard log and the
  // pipeline panel, where it can be checked, not in the conversation.
  const conversation = voice.captions.filter(
    // A line of hers that has not sounded yet takes no place.
    (caption) => caption.tag !== "ambient" && !(caption.live && !caption.text),
  );
  const visible = tall ? conversation : conversation.slice(-2);
  // One plain-words fault line for the empty transcript.
  const errorLine = voice.error
    ? plainFaultLine(voice.error, faultLang, faultContext(voice))
    : null;
  // The live "you" line, with a placeholder while speech is picked up; nothing is invented once it ends.
  const interimShown = interimPlaceholder(voice.interim, voice.voiceState);

  const stripRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  /** "type" was pressed at Compact: the box takes the focus as soon as it stands. */
  const wantsBox = useRef(false);
  // The strip over the captions (none in the transcript), and from Expanded on the box with one line and its padding.
  const strip = useRef(0);
  const fixedRows = useCallback((at: ChatLevel, box = at > 1): number => {
    strip.current = stripRef.current?.offsetHeight || strip.current || remPx() * 2.5;
    return Math.ceil((at < 3 ? strip.current : 0) + (box ? remPx() * 3.875 + 5 : 0) + 2);
  }, []);
  useDockRows(
    [stripRef, footRef],
    () => fixedRows(level, tall),
    `${tall}:${full}`,
    () => [fixedRows(1), fixedRows(2)],
  );
  useEffect(() => {
    if (!tall || !wantsBox.current) return;
    wantsBox.current = false;
    composerRef.current?.focus();
  }, [tall]);
  const openBox = useCallback(() => {
    wantsBox.current = true;
    selectLevel(2);
  }, []);

  // The browser stops at the end by itself: asking for the height first would lay the page out again.
  useLayoutEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = 1e9;
  }, [voice.captions, voice.interim, voice.display, voice.pending, level, tall, follow]);
  // The box got another height: stay at the newest line, or keep the line he is reading where it is.
  const following = useRef(follow);
  useEffect(() => {
    following.current = follow;
  }, [follow]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const next = el.clientHeight;
      if (following.current) el.scrollTop = 1e9;
      else if (next !== height) el.scrollTop += height - next;
      height = next;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      if (deleteTimer.current) clearTimeout(deleteTimer.current);
    },
    [],
  );

  const toggleFollow = useCallback(() => setFollow((f) => !f), [setFollow]);
  const copyTranscript = useCallback(() => {
    const text = assistantMode.transcript();
    if (!text) return;
    const show = (note: CopyNote, ms: number) => {
      setCopied(note);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied("idle"), ms);
    };
    // A copy that is refused (no clipboard access) says so for a few seconds instead of doing nothing.
    void copyText(text)
      .then((ok) => show(ok ? "copied" : "failed", ok ? 1200 : 4000))
      .catch(() => show("failed", 4000));
  }, [setCopied]);
  // The armed flag lives in a ref so the handler stays one stable function and the caption tools never re-render for it.
  const deleteArmed = useRef(false);
  const deleteHeard = useCallback(() => {
    if (deleteTimer.current) clearTimeout(deleteTimer.current);
    if (!deleteArmed.current) {
      deleteArmed.current = true;
      setDeleteStep("confirm");
      deleteTimer.current = setTimeout(() => {
        deleteArmed.current = false;
        setDeleteStep("idle");
      }, DELETE_CONFIRM_MS);
      return;
    }
    deleteArmed.current = false;
    setDeleteStep("idle");
    assistantMode.clearHeardLog();
  }, [setDeleteStep]);

  return (
    <div
      className={cn(
        "hud-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg",
        full && "voice-glass",
      )}
    >
      <div ref={stripRef} className="shrink-0">
        {full ? null : (
          <CaptionStrip
            showing={Boolean(voice.display)}
            stateLabel={voice.muted ? "muted" : plainStateLabel(voice.voiceState).toLowerCase()}
            pipelineCount={voice.voiceLogCount}
            muted={voice.muted}
            level={level}
            panel={panel}
            onType={tall ? null : openBox}
            follow={follow}
            copied={copied}
            deleteStep={deleteStep}
            onToggleFollow={toggleFollow}
            onCopy={copyTranscript}
            onDeleteHeard={deleteHeard}
          />
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div data-glide-text className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={scroller}
            role="log"
            aria-label="Live captions"
            aria-live="polite"
            aria-busy={Boolean(interimShown)}
            onScroll={(event) => {
              // Scrolling up to read stops following, as the follow button does.
              if (!tall || !follow) return;
              const el = event.currentTarget;
              if (el.scrollHeight - el.scrollTop - el.clientHeight > 24) setFollow(false);
            }}
            className={cn(
              "voice-captions min-h-0 flex-1 select-text space-y-1 overflow-y-auto px-3 py-1.5",
              full && "px-4 py-3",
            )}
          >
            <VoiceNoteBanner />
            <VoiceTaskPanel />
            <VoiceTranscript
              captions={visible}
              interim={interimShown}
              display={voice.display}
              pending={voice.pending}
              layout={full ? "bubble" : "line"}
              showTime={full && prefs.toggles["chatTimestamps"] === true}
              wakeWord={wakeWord}
              handsFree={voice.handsFree}
              muted={voice.muted}
              paused={voice.paused}
              error={errorLine}
            />
          </div>
          {tall && !follow ? (
            <button
              type="button"
              onClick={() => setFollow(true)}
              className="absolute bottom-2 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-primary/30 bg-card px-2.5 py-0.5 text-meta-sm text-primary shadow-sm transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
            >
              <ArrowDown className="size-3" /> Jump to latest
            </button>
          ) : null}
        </div>

        {panel ? <VoicePanePanel panel={panel} /> : null}
      </div>

      <div ref={footRef} data-glide-hold className="shrink-0">
        {tall ? (
          <div className="border-t border-primary/15 p-2">
            <div className={cn(full && "mx-auto w-full max-w-[96rem]")}>
              {/* Written to her in the voice window: answered aloud, as a spoken line is. */}
              <Composer
                ref={composerRef}
                surface="voice"
                room={composerRoom}
                onSend={endReply}
                onSent={typedTurn}
                onStop={stopAnswer}
              />
            </div>
          </div>
        ) : null}
        {full ? (
          <div className="voice-strip flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-primary/15 px-3 py-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta-sm text-muted-foreground">
              <CaptionTools
                follow={follow}
                copied={copied}
                deleteStep={deleteStep}
                onToggleFollow={toggleFollow}
                onCopy={copyTranscript}
                onDeleteHeard={deleteHeard}
              />
              <ModelQuickPick surface="voice" />
            </div>
            <div className="flex min-w-0 items-center gap-3">
              <SessionNumbers />
              <HudBadge />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
});

/** A line he writes takes the place of what she is saying, as one he speaks does. */
const endReply = () => {
  if (assistantMode.getSnapshot().speaking) assistantMode.stopSpeaking();
};
const typedTurn = (text: string) => assistantMode.noteTypedTurn(text);
const stopAnswer = () => {
  if (!assistantMode.stopAnswer()) brain.stop("foreground");
};
/** The box in the voice window grows to three lines, then scrolls: the captions keep the rest. */
const composerRoom = () => remPx() * 5.25;

const selectMessages = (state: BrainState) => state.messages;
const selectBusy = (state: BrainState) => state.activeRunId !== null;

export function AutoMode() {
  const framed = useFrameLevel();
  const own = useVoiceWindowLevel();
  const level = framed ?? own;
  const panel = useVoicePane();
  // The conversation is the same one Chat shows, so it is saved, renamed and switched here too.
  const { history, view } = useChatHistory(
    useBrainSlice(selectMessages),
    useBrainSlice(selectBusy),
  );
  // One rule with Chat: the open chat is saved first, and a running reply holds the switch.
  const [held, setHeld] = useState<string | null>(null);
  const switchChat = useCallback(
    (id: string) => {
      const idle = !brain.getSnapshot().activeRunId;
      if (idle) history.switchTo(id);
      setHeld(chatSwitchHold(idle).notice);
    },
    [history],
  );
  const notice = view.notice ?? held;
  const renaming = view.renamingId
    ? (view.sessions.find((row) => row.id === view.renamingId) ?? null)
    : null;
  // A pane that is open belongs to this window: it is closed when he leaves it.
  useEffect(() => () => voicePane.set(null), []);

  return (
    // Alt+1/2/3 size the voice window only while focus is inside it and not
    // in a text field; Esc closes an open side pane. No global shortcut, and
    // Ctrl+Space / Ctrl+Alt+Space (push-to-talk) are never touched here.
    <div
      className="friday-voice contents"
      onKeyDown={(event) => {
        if (event.key === "Escape" && panel) {
          voicePane.set(null);
          return;
        }
        if (isTypingTarget(event.target)) return;
        const next = levelForKey(event);
        if (next) {
          event.preventDefault();
          selectLevel(next);
        }
      }}
    >
      {/* The bar is chrome: a stray Ctrl+A or drag must not grey every
          label. Captions and the diagnostic panels stay selectable. */}
      <TopBox>
        <div className="select-none">
          <ControlBar
            level={level}
            panel={panel}
            sessions={view.sessions}
            history={history}
            onSwitchChat={switchChat}
          />
          <VoiceNotices />
          {renaming ? (
            <RenameChatField key={renaming.id} session={renaming} history={history} />
          ) : null}
          {notice ? (
            <p className="px-3 pb-2 text-meta-sm text-warning" role="status">
              {notice}{" "}
              <button
                type="button"
                className="underline hover:text-primary"
                onClick={() => {
                  setHeld(null);
                  history.dismissNotice();
                }}
              >
                Dismiss
              </button>
            </p>
          ) : null}
        </div>
      </TopBox>
      <DockBox>
        <div className="flex min-h-0 flex-1 select-none flex-col">
          <CaptionBox level={level} panel={panel} />
        </div>
      </DockBox>
    </div>
  );
}
