import {
  ClipboardCopy,
  Download,
  Loader2,
  Mic,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Volume2,
  Wrench,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { assistantMode, voiceBudgetLine } from "@/lib/friday/assistant-mode";
import { heardQualityLine, speechModelHint } from "@/lib/friday/asr-bias";
import { wakeEngineDoctorRow } from "@/lib/friday/wake-engine";
import { preferences } from "@/lib/friday/preferences";
import { models } from "@/lib/friday/models-engine";
import { healFault } from "@/lib/friday/voice-heal";
import { faultIsFixable } from "@/lib/friday/voice-readiness";
import { sttDiagnosticsValue, ttsDiagnosticsValue } from "@/lib/friday/voice-selfcheck";
import { hearingCounters, hearingCountersLine } from "@/lib/friday/voice-hearing";
import {
  figureLine,
  unstampedStagesLine,
  voiceLatency,
} from "@/lib/friday/voice-engine/latency-monitor";
import { echoDiagnostics } from "@/lib/friday/voice-engine/echo-live";
import {
  earlyStartRows,
  echoReferenceRows,
  hearingTruthRows,
  liveConversationRow,
  resourceRows,
  speechWorkerRows,
  thisPcRows,
  wakeGuardRows,
  type PcFactsView,
  type ResourceView,
  type SpeechWorkerView,
} from "@/lib/friday/voice-diagnostics-rows";
import { captureCounters, captureTapCount } from "@/lib/friday/pcm-capture";
import { desktopApi } from "@/lib/friday/desktop";
import { copyText } from "@/lib/friday/clipboard";
import { usePreferences } from "@/lib/friday/use-preferences";
import { ErrorState } from "@/components/friday/PageStates";
import { plainStateLabel } from "@/components/friday/voice-live-status-model";
import { resetMicBlockedReason } from "@/components/friday/auto-bar-model";
import {
  copyDiagnosticsNote,
  IDLE_NOTE,
  recheckWake,
  runSelfTest,
  type Note,
} from "@/lib/friday/voice-diagnostics-actions";
import { useVoiceProfile } from "@/lib/friday/use-voice-profile";
import { turnTraceLine, voiceTurn, whereItStopped } from "@/lib/friday/voice-turn-trace";
import {
  formatVoiceProbeReport,
  liveVoiceRuntimeLine,
  redactDiagnostics,
  selfTestSummary,
  voiceDoctorMarks,
  voiceSelfTestMatrix,
} from "@/lib/friday/voice-doctor";
import type { AssistantModeState } from "@/lib/friday/assistant-mode";
import { gateSpeechKey, voiceGate } from "@/lib/friday/voice-audio";
import { captureClockNote, setKeepUtteranceWavs } from "@/lib/friday/voice-hearing";

/** The Test of Settings > Voice, loaded with this panel and not with the main window. */
const TurnTestCard = lazy(() =>
  import("@/components/friday/settings/voice/TurnTestCard").then((page) => ({
    default: page.TurnTestCard,
  })),
);

/**
 * Voice Diagnostics — the real values behind Auto Mode, in the Auto Mode
 * style. Nothing here is decorative: every row is read from the live voice
 * state (microphone, VAD, wake engine, STT, TTS, session), and the two buttons
 * run the REAL probes in the main process.
 */
export function VoiceDiagnostics({ voice }: { voice: AssistantModeState }) {
  const myVoice = useVoiceProfile();
  const [checks, setChecks] = useState<
    Array<{
      id: string;
      label: string;
      ok: boolean;
      detail: string;
      optional?: boolean;
      installId?: string;
      rollbackId?: string;
    }>
  >([]);
  const [worker, setWorker] = useState<SpeechWorkerView>({ phase: "loading" });
  const [pc, setPc] = useState<PcFactsView>({ phase: "loading" });
  const [resources, setResources] = useState<ResourceView>({ phase: "loading" });
  const [restoreAsk, setRestoreAsk] = useState("");
  const [restoreLine, setRestoreLine] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [speakBusy, setSpeakBusy] = useState(false);
  const [micLine, setMicLine] = useState("");
  const [speakLines, setSpeakLines] = useState<string[]>([]);
  const [speakError, setSpeakError] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const micLevelRef = useRef(0);
  // The one keep-wavs switch: it reads and writes the same stored key as Settings > Voice > Privacy.
  const keepWav = usePreferences().voice.keepUtteranceWavs === true;
  const [probeError, setProbeError] = useState("");
  const [wakeBusy, setWakeBusy] = useState(false);
  const [wakeNote, setWakeNote] = useState<Note>(IDLE_NOTE);
  const [copyNote, setCopyNote] = useState<Note>(IDLE_NOTE);
  const levelRef = useRef<HTMLSpanElement>(null);
  const gateKey = useSyncExternalStore(
    (fn) => voiceGate.subscribe(() => fn()),
    () => gateSpeechKey(voiceGate.getSnapshot()),
    () => gateSpeechKey(voiceGate.getSnapshot()),
  );
  const [runningFlag, speechFlag, guardFlag, floor] = gateKey.split("|");
  const gate = {
    running: runningFlag === "1",
    speech: speechFlag === "1",
    speakingGuard: guardFlag === "1",
    noiseFloor: Number(floor) || 0,
  };
  useEffect(() => {
    const paint = () => {
      const node = levelRef.current;
      if (node) node.textContent = voiceGate.getSnapshot().level.toFixed(3);
    };
    paint();
    return voiceGate.subscribe(() => paint());
  }, [gate.running]);

  const readWorker = async (): Promise<SpeechWorkerView> => {
    const api = desktopApi();
    if (!api?.sttStatus) return { phase: "offline" };
    try {
      const [status, budget] = await Promise.all([
        api.sttStatus(true, true, false),
        api.voiceBudget?.() ?? Promise.resolve(null),
      ]);
      return {
        phase: "ready",
        cache: status?.cache ?? null,
        budget: budget?.ok ? budget : null,
        // The worker's own codes: the cause of its last crash and the CUDA block, never guessed from words.
        crash: status?.exitCause
          ? { cause: status.exitCause, line: String(status.reason || "").slice(0, 200) }
          : null,
        cudaBlocked: status?.cudaBlocked || "",
        // The ear's named facts from the same read, for the one-row-of-truth hearing rows.
        facts: status ?? null,
      };
    } catch (error) {
      return { phase: "error", message: String((error as Error)?.message || error).slice(0, 120) };
    }
  };
  const readPc = async (force = false): Promise<PcFactsView> => {
    const api = desktopApi();
    if (!api?.hardwareFacts) return { phase: "offline" };
    try {
      const answer = await api.hardwareFacts(force);
      if (!answer?.ok || !answer.facts) {
        return { phase: "error", message: String(answer?.error || "no answer").slice(0, 120) };
      }
      return { phase: "ready", facts: answer.facts };
    } catch (error) {
      return { phase: "error", message: String((error as Error)?.message || error).slice(0, 120) };
    }
  };
  const readResources = async (): Promise<ResourceView> => {
    const api = desktopApi();
    if (!api?.governorStatus) return { phase: "offline" };
    try {
      const answer = await api.governorStatus();
      if (!answer?.ok) {
        return { phase: "error", message: String(answer?.error || "no answer").slice(0, 120) };
      }
      return { phase: "ready", status: answer };
    } catch (error) {
      return { phase: "error", message: String((error as Error)?.message || error).slice(0, 120) };
    }
  };
  useEffect(() => {
    let live = true;
    void readResources().then((view) => {
      if (live) setResources(view);
    });
    void readWorker().then((view) => {
      if (live) setWorker(view);
    });
    void readPc().then((view) => {
      if (live) setPc(view);
    });
    return () => {
      live = false;
    };
  }, []);

  const rows: Array<{ label: string; value: string; bad?: boolean }> = [
    { label: "state", value: plainStateLabel(voice.voiceState) },
    {
      label: "microphone",
      value: voice.mic.available
        ? `${voice.mic.deviceLabel || "default device"} · ${voice.mic.state} · ${captureClockNote(voiceGate.inputRate())}`
        : `unavailable — ${voice.mic.reason ?? "no device"}`,
      bad: !voice.mic.available,
    },
    {
      label: "vad",
      value: gate.running
        ? `level · floor ${gate.noiseFloor.toFixed(3)} · ${
            gate.speech ? "speech" : gate.speakingGuard ? "guarded" : "silence"
          }`
        : "analyser stopped",
      bad: !gate.running,
    },
    {
      label: "wake engine",
      ...wakeEngineDoctorRow(voice.wakeEngine),
    },
    {
      label: "last wake",
      value: voice.lastWake ? `${voice.lastWake.engine} · ${voice.lastWake.detail}` : "—",
    },
    ...hearingTruthRows({
      facts: worker.phase === "ready" ? (worker.facts ?? null) : null,
      budget: worker.phase === "ready" ? worker.budget : null,
      language: preferences.getSnapshot().voice.recognitionLang || "auto",
    }),
    {
      label: "stt",
      value: sttDiagnosticsValue(voice.stt),
      // Red only for a real fault: a worker that is not started yet, unloaded while idle or still loading is normal.
      bad: Boolean(voice.stt.lastError) && healFault(voice.stt.lastError || "") !== "none",
    },
    { label: "last transcript", value: voice.stt.lastTranscript || "—" },
    liveConversationRow(voice.live),
    { label: "heard by (last turn)", value: assistantMode.heardByLine() },
    { label: "answered by (last turn)", value: assistantMode.answeredByLine() },
    {
      label: "how sure",
      value: heardQualityLine(assistantMode.heardQuality(), voice.stt.lastTranscript || ""),
    },
    ...(speechModelHint(
      voice.stt.model || "",
      preferences.getSnapshot().voice.recognitionLang || "",
    )
      ? [
          {
            label: "speech model",
            value: speechModelHint(
              voice.stt.model || "",
              preferences.getSnapshot().voice.recognitionLang || "",
            ),
            bad: true,
          },
        ]
      : []),
    {
      label: "last turn",
      value: turnTraceLine(voiceTurn()),
      bad: Boolean(
        whereItStopped(voiceTurn())?.reason &&
        whereItStopped(voiceTurn())?.reason !== "never reached",
      ),
    },
    {
      label: "turn latency (heard to spoken)",
      value: voiceLatency.line(),
    },
    { label: "Voice latency budget (speech end to first sound)", value: voiceBudgetLine() },
    {
      label: "first sound after the final transcript (final to first sample)",
      value: figureLine("finalToFirstAudible"),
    },
    {
      label: "first sound after speech end, brain included (speech end is an estimate)",
      value: figureLine("endToFirstAudible"),
    },
    {
      label: "brain first token to first sound",
      value: figureLine("brainTokenToFirstAudible"),
    },
    {
      label: "first clause to first sound (brain not included)",
      value: figureLine("firstClauseToFirstAudible"),
    },
    {
      label: "wake word to first sound (the transcript fallback knows the wake after recognition)",
      value: figureLine("wakeToFirstSound"),
    },
    {
      label: "early recognition overlap",
      value: figureLine("eagerOverlap", voiceLatency, {
        eagerTurn: preferences.getSnapshot().voice.eagerTurn === true,
      }),
    },
    {
      label: "acknowledgement (armed to audible)",
      value: figureLine("ackArmedToAudible", voiceLatency, {
        instantAck: preferences.getSnapshot().voice.instantAck === true,
      }),
    },
    ...earlyStartRows(preferences.getSnapshot().voice),
    ...echoReferenceRows(echoDiagnostics()),
    ...voiceGate.trackProcessingRows(),
    ...wakeGuardRows(voiceGate.wake.snapshot()),
    { label: "voice stages nothing stamps yet", value: unstampedStagesLine() },
    { label: "live wake word", value: assistantMode.liveWakeLine() },
    {
      label: "barge-in shadow (acoustic detector vs the live pause)",
      value: assistantMode.bargeShadowLine(),
    },
    {
      label: "barge-in readiness (is there enough real-device evidence to switch)",
      value: assistantMode.bargeShadowVerdictLine(),
    },
    {
      label: "self-test (16 checks)",
      value: selfTestSummary(
        voiceSelfTestMatrix({
          marks: voiceDoctorMarks(),
          measured: new Set(voiceLatency.metrics()),
          desktop: Boolean(desktopApi()?.voiceStreamOpen),
        }),
      ),
    },
    {
      label: "first sound (request to first sample)",
      value: voiceLatency.line("firstAudible"),
    },
    {
      label: "speech stop after interruption (stop asked, not measured at the speaker)",
      value: voiceLatency.line("audibleStop"),
    },
    {
      label: "cloud speech first chunk",
      value: voiceLatency.line("ttsFirstChunk"),
    },
    {
      label: "voice tone",
      value: assistantMode.voiceTone()?.line ?? "no voiced utterance yet",
    },
    { label: "heard / dropped", value: hearingCountersLine(hearingCounters()) },
    {
      label: "my voice (saved profile)",
      value: myVoice?.profile.built
        ? `built${myVoice.profile.stale ? ", recordings changed since" : ""} · voiceprint ${myVoice.profile.summary?.speaker?.ready ? "ready" : "not ready"} · personal wake ${myVoice.profile.summary?.wake?.ready ? "ready" : "not ready"}`
        : `no profile yet (${myVoice?.counts.total ?? 0} recording(s))`,
    },
    {
      label: "capture frames (numbered / listeners dropped)",
      value: `${captureCounters().frames} frames · ${captureCounters().samples} samples · ${captureCounters().tapsDropped} listener(s) dropped · ${captureTapCount()} listening`,
    },
    // The speaking route: the voice engine and the language she speaks in (not the language she hears).
    { label: "speaking route", value: liveVoiceRuntimeLine(voice) },
    {
      label: "tts",
      value: ttsDiagnosticsValue(voice.tts),
      bad: voice.tts.engine === "none",
    },
    {
      label: "session",
      value: `${voice.mode} · ${voice.paused ? "paused" : "active"} · hands-free ${
        voice.handsFree ? "on" : "off"
      }`,
    },
    ...speechWorkerRows(worker),
    ...thisPcRows(pc),
    ...resourceRows(resources),
    ...(voice.error ? [{ label: "error", value: voice.error, bad: true }] : []),
  ];

  const runProbes = async () => {
    setBusy(true);
    setProbeError("");
    const outcome = await runSelfTest(() => assistantMode.verifyVoiceRuntime());
    if (outcome.ok) setChecks(formatVoiceProbeReport(outcome.value.checks).checks);
    else setProbeError(outcome.error);
    setBusy(false);
  };

  const recheckWakeEngine = async () => {
    setWakeBusy(true);
    setWakeNote(IDLE_NOTE);
    setWakeNote(await recheckWake((force) => assistantMode.refreshWakeEngine(force)));
    setWakeBusy(false);
  };

  const copyAll = async () => {
    const probes = formatVoiceProbeReport(checks);
    const live = redactDiagnostics(
      [
        rows.map((row) => `${row.label}: ${row.value}`).join("\n"),
        assistantMode.micDebug(),
        `barge-in shadow data:\n${assistantMode.bargeShadowReport()}`,
        `soak record:\n${assistantMode.soakReport()}`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
    setCopyNote(
      await copyDiagnosticsNote([probes.diagnostics, live].filter(Boolean).join("\n"), copyText),
    );
  };

  const resetBlocked = resetMicBlockedReason({
    muted: voice.muted,
    paused: voice.paused,
    stopped: voice.stopped === true,
  });

  return (
    // Opened from the "diagnostics" button on the Live captions strip, so it
    // renders open: the strip button is the only open/close.
    <section aria-label="Voice diagnostics">
      <p className="mb-1 text-meta-sm uppercase text-primary/70">
        voice diagnostics · {plainStateLabel(voice.voiceState).toLowerCase()}
      </p>
      <ul className="mt-1 space-y-0.5">
        {rows.map((row) => (
          <li key={row.label} className="flex gap-2">
            <span className="w-24 shrink-0 text-meta-sm uppercase text-muted-foreground">
              {row.label}
            </span>
            <span
              className={cn(
                "min-w-0 text-meta-sm",
                row.bad ? "text-destructive" : "text-foreground/80",
              )}
            >
              {row.label === "vad" && gate.running ? (
                <>
                  level <span ref={levelRef}>0.000</span>
                  {` · floor ${gate.noiseFloor.toFixed(3)} · ${
                    gate.speech ? "speech" : gate.speakingGuard ? "guarded" : "silence"
                  }`}
                </>
              ) : (
                row.value
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex flex-wrap gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => {
            setMicBusy(true);
            setMicLevel(0);
            setMicLine("recording 3 seconds…");
            void assistantMode
              .micTest((level) => {
                micLevelRef.current = level;
                setMicLevel(level);
              })
              .then((result) =>
                setMicLine(`${result.line} · level ${micLevelRef.current.toFixed(3)}`),
              )
              .finally(() => setMicBusy(false));
          }}
          disabled={micBusy}
        >
          <Mic className="size-3" aria-hidden="true" />
          {micBusy ? "Listening…" : "Mic test"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => {
            setSpeakBusy(true);
            setSpeakError("");
            setSpeakLines(["Speaking the Roman Hinglish, Devanagari and English lines…"]);
            void assistantMode
              .speakTest()
              .then((result) => setSpeakLines(result.lines))
              .catch((error: unknown) => {
                setSpeakLines([]);
                setSpeakError(String((error as Error)?.message || error).slice(0, 120));
              })
              .finally(() => setSpeakBusy(false));
          }}
          disabled={speakBusy}
        >
          <Volume2 className="size-3" aria-hidden="true" />
          {speakBusy ? "Speaking…" : "Speak test"}
        </Button>
        <label className="flex items-center gap-1 text-meta-sm uppercase text-muted-foreground">
          <input
            type="checkbox"
            checked={keepWav}
            onChange={(event) => setKeepUtteranceWavs(event.target.checked)}
          />
          keep last 5 wavs
        </label>
        <Button type="button" variant="ghost" size="sm" onClick={() => runProbes()} disabled={busy}>
          <ShieldCheck className="size-3" aria-hidden="true" />
          {busy ? "Probing…" : "Run voice self-test"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => {
            setWorker({ phase: "loading" });
            void readWorker().then(setWorker);
          }}
          disabled={worker.phase === "loading"}
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          {worker.phase === "loading" ? "Reading…" : "Refresh speech worker"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => {
            setPc({ phase: "loading" });
            void readPc(true).then(setPc);
          }}
          disabled={pc.phase === "loading"}
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          {pc.phase === "loading" ? "Reading…" : "Refresh this PC"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => {
            setResources({ phase: "loading" });
            void readResources().then(setResources);
          }}
          disabled={resources.phase === "loading"}
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          {resources.phase === "loading" ? "Reading…" : "Refresh resources"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => recheckWakeEngine()}
          disabled={wakeBusy}
          aria-busy={wakeBusy}
        >
          <RefreshCw className={cn("size-3", wakeBusy && "animate-spin")} aria-hidden="true" />
          {wakeBusy ? "Rechecking…" : "Recheck wake engine"}
        </Button>
        {/* Fix voice shows only while a real, fixable defect is on record; a clean voice has nothing to fix. */}
        {voice.repair.running ? (
          <>
            <Button type="button" variant="ghost" size="sm" disabled aria-busy="true">
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              Fixing {voice.repair.step || "voice"}
            </Button>
            {/* Stops only the repair (the same bridge the halt uses); it never touches the microphone. */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Cancel voice repair"
              onClick={() =>
                desktopApi()
                  ?.cancelVoiceRepair?.()
                  ?.catch(() => undefined)
              }
            >
              <X className="size-3" aria-hidden="true" />
              Cancel
            </Button>
          </>
        ) : voice.repair.fixable || (voice.error && faultIsFixable(healFault(voice.error))) ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => assistantMode.fixVoice()}>
            <Wrench className="size-3" aria-hidden="true" />
            Fix voice
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => assistantMode.resetMicrophone()}
          disabled={Boolean(resetBlocked)}
          title={resetBlocked || "Close and reopen the microphone"}
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          Reset microphone
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-accent"
          onClick={() => copyAll()}
        >
          <ClipboardCopy className="size-3" aria-hidden="true" />
          Copy diagnostics
        </Button>
      </div>
      {wakeNote.line ? (
        <p
          role="status"
          className={cn(
            "mt-1 text-meta-sm",
            wakeNote.state === "failed" ? "text-destructive" : "text-foreground/80",
          )}
        >
          {wakeNote.line}
        </p>
      ) : null}
      {copyNote.line ? (
        <p
          role="status"
          className={cn(
            "mt-1 text-meta-sm",
            copyNote.state === "failed" ? "text-destructive" : "text-foreground/80",
          )}
        >
          {copyNote.line}
        </p>
      ) : null}
      {probeError ? (
        <ErrorState
          className="mt-1 py-3"
          title="The voice self-test could not run"
          error={probeError}
          onRetry={() => void runProbes()}
        />
      ) : null}
      {micBusy ? (
        <p className="mt-1 text-meta-sm text-foreground/80">mic level {micLevel.toFixed(3)}</p>
      ) : null}
      {micLine ? <p className="mt-1 text-meta-sm text-foreground/80">{micLine}</p> : null}
      {speakLines.length ? (
        <ul aria-label="Voice test result" className="mt-1 space-y-0.5">
          {speakLines.map((line) => (
            <li key={line} className="text-meta-sm text-foreground/80">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {speakError ? (
        <p role="alert" className="mt-1 flex items-center gap-2 text-meta-sm text-destructive">
          Voice test failed: {speakError}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-accent"
            onClick={() => {
              setSpeakError("");
              setSpeakBusy(true);
              void assistantMode
                .speakTest()
                .then((result) => setSpeakLines(result.lines))
                .catch((error: unknown) =>
                  setSpeakError(String((error as Error)?.message || error).slice(0, 120)),
                )
                .finally(() => setSpeakBusy(false));
            }}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            Retry
          </Button>
        </p>
      ) : null}
      {checks.length ? (
        <ul className="mt-1 space-y-0.5">
          {checks.map((check) => (
            <li key={check.id} className="flex gap-2">
              <span
                className={cn(
                  "w-24 shrink-0 text-meta-sm uppercase",
                  check.optional || check.ok ? "text-accent" : "text-destructive",
                )}
              >
                {check.optional
                  ? check.ok
                    ? "optional"
                    : "Optional extra"
                  : check.ok
                    ? "pass"
                    : "fail"}
              </span>
              <span className="min-w-0 text-meta-sm text-muted-foreground">
                {check.label} — {check.detail}
              </span>
              {check.optional && check.installId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-accent"
                  onClick={() => models.install(check.installId || "")}
                >
                  <Download className="size-3" aria-hidden="true" />
                  Install
                </Button>
              ) : null}
              {check.rollbackId ? (
                <span className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-accent"
                    onClick={() => {
                      const id = check.rollbackId || "";
                      if (restoreAsk !== id) {
                        setRestoreAsk(id);
                        return;
                      }
                      setRestoreAsk("");
                      setRestoreLine((lines) => ({ ...lines, [id]: "restoring…" }));
                      const restore = desktopApi()?.restoreVoiceModel;
                      void (
                        restore
                          ? restore(id)
                          : Promise.resolve({
                              ok: false,
                              revision: "",
                              error: "restore runs in the installed FRIDAY app",
                            })
                      )
                        .then((result) =>
                          setRestoreLine((lines) => ({
                            ...lines,
                            [id]: result.ok
                              ? `restored revision ${(result.revision || "").slice(0, 8) || "previous"}; run the voice self-test again`
                              : `not restored: ${result.error || "unknown error"}`,
                          })),
                        )
                        .catch((error: unknown) =>
                          setRestoreLine((lines) => ({
                            ...lines,
                            [id]: `not restored: ${String((error as Error)?.message || error).slice(0, 120)}`,
                          })),
                        );
                    }}
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    {restoreAsk === check.rollbackId ? "Confirm restore" : "Restore"}
                  </Button>
                  {restoreLine[check.rollbackId] ? (
                    <span className="text-meta-sm text-foreground/80">
                      {restoreLine[check.rollbackId]}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 border-t border-border/60 pt-2">
        <Suspense fallback={null}>
          <TurnTestCard />
        </Suspense>
      </div>
    </section>
  );
}
