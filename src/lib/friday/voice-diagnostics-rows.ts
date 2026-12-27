import type {
  GovernorStatus,
  HardwareFacts,
  SttNamedFacts,
  SttWorkerCache,
  VoiceBudget,
} from "./desktop";
import type { EchoLiveDiagnostics } from "./voice-engine/echo-live";
import type { VoiceEarsPrefs } from "./preferences";
import { OWN_VOICE_ENGINES } from "./voice-engine/friday-voice-profile";
import { figureLine, LatencyMonitor, voiceLatency } from "./voice-engine/latency-monitor";
import { echoCleanSourceLive, type EchoCleanSource } from "./voice-engine/interruption-controller";
import type { WakeGuardSnapshot } from "./wake-guard";
import type { LiveStatus } from "./voice-engine/live-status";

/** One read-only diagnostics row in the shape the Voice diagnostics list already uses. */
export type DiagnosticsRow = { label: string; value: string; bad?: boolean };

/** The three stored switches these rows report; nothing here changes them. */
export type VoiceSwitches = { instantAck?: boolean; eagerTurn?: boolean; echoReference?: boolean };

const onOff = (value: boolean | undefined): string => (value === true ? "on" : "off");

/** The Live conversation in the words the voice window shows, and when a lane that failed is asked again. */
export function liveConversationRow(live: LiveStatus, now = Date.now()): DiagnosticsRow {
  const again =
    live.retryAt !== null && live.retryAt > now
      ? ` · tried again in ${Math.ceil((live.retryAt - now) / 1000)} s`
      : "";
  const model = live.phase === "live" && live.model ? ` · ${live.model}` : "";
  return {
    label: "live talk",
    value: `${live.line}${model}${live.resting ? " · resting until you speak" : ""}${again}`,
    ...(live.phase === "blocked" || live.phase === "fallback" ? { bad: true } : {}),
  };
}

/** A derived latency figure, or "not used yet" until the stages behind it were really stamped. Never a made-up number. */
export function stampedFigure(metric: string, monitor: LatencyMonitor = voiceLatency): string {
  const line = figureLine(metric, monitor);
  return monitor.summary(metric) ? line : "not used yet";
}

const decibels = (value: number | null): string =>
  value === null || !Number.isFinite(value) ? "no measurement yet" : `${value.toFixed(1)} dB`;

/**
 * The live wake word row: which path really wakes her. The opt-in frame scorer (`voice.liveWake`) is idle in
 * hands-free and needs a trained wake model FRIDAY does not ship, so "off" alone read as "the wake is broken"; the row
 * now names the transcript path (partial and final lines) whenever the scorer is not the one listening.
 */
export function liveWakeStatus(input: {
  liveWake: boolean;
  handsFree: boolean;
  /** The frame feed, when one exists: whether it found no model, and its counts. */
  feed: { unavailable: boolean; chunks: number; lastScore: number } | null;
  note: string;
}): string {
  if (!input.liveWake) return "off — waking by transcript (partial + final)";
  if (input.handsFree) return "on, idle while hands-free listens — waking by transcript";
  if (!input.feed) return "on, waiting for Auto mode — waking by transcript";
  if (input.feed.unavailable)
    return `on, no trained wake model — waking by transcript${input.note ? ` (${input.note})` : ""}`;
  const base = input.note || "starting";
  return `${base} · ${input.feed.chunks} chunks scored · last score ${input.feed.lastScore.toFixed(2)}`;
}

/** The hands-free state in words: "asleep" with hands-free on means her name is needed again, not that she is off. */
function handsFreeStateLine(snapshot: WakeGuardSnapshot): string {
  if (snapshot.state === "asleep" && snapshot.handsFree)
    return "asleep — needs her name (conversation window closed)";
  return snapshot.state;
}

/** Hands-free wake gates: the state, the false-wake count, what was blocked and why. Counts only, no audio. */
export function wakeGuardRows(snapshot: WakeGuardSnapshot): DiagnosticsRow[] {
  const { counters } = snapshot;
  const blocked = Object.entries(counters.blocked)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(" · ");
  return [
    {
      label: "hands-free state",
      value: `${handsFreeStateLine(snapshot)}${snapshot.locked ? ` (locked: ${snapshot.locked})` : ""} · hands-free ${onOff(snapshot.handsFree)}`,
    },
    {
      label: "wakes (accepted / false)",
      value: `${counters.accepted} accepted · ${counters.falseWakes} false`,
      bad: counters.falseWakes > 0,
    },
    { label: "wakes blocked", value: blocked || "none" },
    { label: "turns held (other voice or TV, no wake word)", value: String(counters.heldTurns) },
    {
      label: "wake threshold raise (room noise) · cooldown",
      value: `+${snapshot.thresholdBoost.toFixed(2)} · ${Math.round(snapshot.cooldownLeftMs / 1000)} s`,
    },
    { label: "forced asleep (mute, pause, stop)", value: String(counters.forcedAsleep) },
  ];
}

/** The echo reference rows. Empty when the reference is switched off: nothing to report, nothing invented. */
export function echoReferenceRows(diagnostics: EchoLiveDiagnostics): DiagnosticsRow[] {
  if (!diagnostics.enabled) return [];
  return [
    {
      label: "echo reference (reduction measured by the local canceller)",
      value: decibels(diagnostics.reductionDb),
    },
    {
      label: "echo reference delay",
      value:
        diagnostics.delayMs === null || !Number.isFinite(diagnostics.delayMs)
          ? "no measurement yet"
          : `${Math.round(diagnostics.delayMs)} ms`,
    },
    {
      label: "echo reference frames (cancelled / passed unchanged)",
      value: `${diagnostics.cancelledFrames} cancelled · ${diagnostics.passedFrames} passed`,
    },
    { label: "echo reference shadow check", value: diagnostics.shadowReason || "not run yet" },
    {
      label: "echo reference scope",
      value:
        "exists only while raw-sample playback (voice.pcmPlayback) is used; unverified on the owner's PC",
    },
  ];
}

/**
 * The one suggestion the measured first-sound time can make: with the instant acknowledgement off and the turns kept
 * over the budget, say what the switch does. Nothing is changed (a default flips only on the owner's own numbers), and
 * nothing is said while the turns are within budget or none was measured.
 */
export function instantAckAdvice(
  switches: VoiceSwitches,
  monitor: LatencyMonitor = voiceLatency,
): string {
  if (switches.instantAck === true) return "";
  const verdict = monitor.budgetVerdict();
  if (verdict.verdict !== "over" && verdict.verdict !== "slow-tail") return "";
  const typical = verdict.firstSound ? `${verdict.firstSound.p50} ms typical` : "over the budget";
  return `first sound is ${typical} against ${verdict.budgetMs} ms: turning on Instant acknowledgement (Settings > Voice) plays a short pre-rendered line from this PC while the answer is made`;
}

/** Instant acknowledgement and early start: the stored setting, then what the latency monitor really stamped. */
export function earlyStartRows(
  switches: VoiceSwitches,
  monitor: LatencyMonitor = voiceLatency,
): DiagnosticsRow[] {
  const advice = instantAckAdvice(switches, monitor);
  return [
    {
      label: "instant acknowledgement (setting · armed to audible)",
      value: `${onOff(switches.instantAck)} · ${stampedFigure("ackArmedToAudible", monitor)}`,
    },
    {
      label: "early start (setting · started to resolved)",
      value: `${onOff(switches.eagerTurn)} · ${stampedFigure("eagerOverlap", monitor)}`,
    },
    { label: "echo reference (setting)", value: onOff(switches.echoReference) },
    ...(advice ? [{ label: "turn timing advice", value: advice }] : []),
  ];
}

/** What the speech-worker rows know: still reading, could not read, no desktop app, or the answers (each may be absent). */
export type SpeechWorkerView =
  | { phase: "loading" }
  | { phase: "offline" }
  | { phase: "error"; message: string }
  | {
      phase: "ready";
      cache: SttWorkerCache | null;
      budget: VoiceBudget | null;
      /** The last crash's cause code and line, and the CUDA block (electron/stt.cjs). */
      crash?: { cause: string; line: string } | null;
      cudaBlocked?: string;
      /** The ear's named facts from the same read (engine, model, device, stage, card block), for the hearing rows. */
      facts?: (SttNamedFacts & { engine?: string; model?: string }) | null;
    };

const seconds = (value: number): string => {
  if (value < 90) return `${Math.round(value)} s`;
  return `${Math.round(value / 60)} min`;
};

/** The one profile line: profile name, speech size and device, resident cap, and the memory speech may use. */
export function voiceBudgetProfileLine(budget: VoiceBudget): string {
  const gb = Number.isFinite(budget.speechBudgetGb)
    ? `${budget.speechBudgetGb} GB`
    : "unknown memory";
  return `${budget.profile} profile · speech ${budget.sttSize} (${budget.sttDevice}) · at most ${budget.maxResidentModels} resident · up to ${gb} for speech`;
}

/**
 * The "GPU speech" row: the upgrade offer (a GPU was found but the CUDA runtime libraries were not confirmed) or the
 * confirmed GPU size. Null when the budget has nothing to say about a GPU. The driver alone never claims CUDA works.
 */
function gpuSpeechRow(budget: VoiceBudget | null, cudaBlocked = ""): DiagnosticsRow | null {
  // Not a fault: speech hears on the CPU meanwhile.
  if (cudaBlocked) {
    return {
      label: "GPU speech",
      value: `off for now, speech runs on the CPU: ${cudaBlocked}. Fix voice repairs the CUDA runtime libraries and tries the GPU again`,
    };
  }
  if (!budget) return null;
  if (budget.gpuUpgrade) {
    return {
      label: "GPU speech",
      value: `${budget.gpuUpgrade.detail} (FRIDAY never calls CUDA working from the driver alone; only the speech kernel finding the libraries counts)`,
    };
  }
  if (budget.sttDevice === "cuda") {
    return {
      label: "GPU speech",
      value: `on (the speech kernel found cuBLAS 12 and cuDNN 9): ${budget.sttSize} on the GPU`,
    };
  }
  return null;
}

/**
 * The speech worker's cache and this PC's budget as read-only rows. Loading, offline and error each say so on every row
 * instead of showing a number; a worker that is not running (or an older one that reports nothing) says that.
 */
export function speechWorkerRows(view: SpeechWorkerView): DiagnosticsRow[] {
  const labels = {
    models: "speech models loaded",
    load: "speech model load time",
    idle: "speech idle time · unloads",
    memory: "speech memory pressure",
    fallbacks: "speech fallbacks",
    budget: "speech budget (this PC)",
  };
  const all = (value: string, bad = false): DiagnosticsRow[] =>
    Object.values(labels).map((label) => ({ label, value, ...(bad ? { bad: true } : {}) }));
  if (view.phase === "loading") return all("reading the speech worker…");
  if (view.phase === "offline") return all("shown in the installed FRIDAY app");
  if (view.phase === "error") {
    return all(
      `could not read the speech worker: ${view.message || "no answer"}. Use refresh to retry`,
      true,
    );
  }
  const { cache, budget } = view;
  const budgetRow: DiagnosticsRow = {
    label: labels.budget,
    value: budget ? voiceBudgetProfileLine(budget) : "this PC's speech budget is not available",
    ...(budget ? {} : { bad: true }),
  };
  const gpuRow = gpuSpeechRow(budget, view.cudaBlocked || "");
  const crashRows: DiagnosticsRow[] = view.crash?.cause
    ? [
        {
          label: "speech worker stopped by",
          value: `${view.crash.cause}${view.crash.line ? ` · ${view.crash.line}` : ""}`,
          bad: true,
        },
      ]
    : [];
  const gpuRows: DiagnosticsRow[] = [...(gpuRow ? [gpuRow] : []), ...crashRows];
  if (!cache) {
    const none = "no speech worker is running yet; it starts on the first turn";
    return [
      { label: labels.models, value: none },
      { label: labels.load, value: none },
      { label: labels.idle, value: none },
      { label: labels.memory, value: none },
      { label: labels.fallbacks, value: none },
      budgetRow,
      ...gpuRows,
    ];
  }
  const kinds = Object.entries(cache.fallbacks.byKind).map(([kind, count]) => `${kind} ${count}`);
  const level = cache.memory.level;
  const memory = cache.memory.known
    ? `${level} · ${cache.memory.availableMb ?? "?"} MB free of ${cache.memory.totalMb ?? "?"} MB`
    : "unknown (this PC could not be read)";
  return [
    {
      label: labels.models,
      value: cache.loadedModels.length
        ? cache.loadedModels.map((row) => `${row.name} (${row.engine})`).join(", ")
        : "none loaded (they load on the next turn)",
    },
    {
      label: labels.load,
      value: cache.loadedModels.length
        ? cache.loadedModels
            .map((row) => `${row.name} ${row.loadMs === null ? "not timed" : `${row.loadMs} ms`}`)
            .join(", ")
        : "nothing loaded",
    },
    {
      label: labels.idle,
      value: `${cache.idleSec === null ? "nothing loaded" : `idle ${seconds(cache.idleSec)}`} · ${cache.unloadCount} unload(s)`,
    },
    { label: labels.memory, value: memory, ...(level === "ok" ? {} : { bad: true }) },
    {
      label: labels.fallbacks,
      value: cache.fallbacks.total ? `${cache.fallbacks.total} (${kinds.join(", ")})` : "none",
    },
    budgetRow,
    ...gpuRows,
  ];
}

/** What the "This PC" rows know: still reading, no desktop app, could not read, or the measured facts. */
export type PcFactsView =
  | { phase: "loading" }
  | { phase: "offline" }
  | { phase: "error"; message: string }
  | { phase: "ready"; facts: HardwareFacts };

const gbText = (value: number | null): string => (value === null ? "not measured" : `${value} GB`);

/** Why CUDA is or is not ready, from the facts alone (never from a card name). */
export function cudaReasonLine(facts: HardwareFacts): string {
  const nvidia = facts.gpus.find((gpu) => gpu.vendor === "nvidia");
  if (facts.cudaReady) {
    return `yes: the NVIDIA driver${facts.driverVersion ? ` ${facts.driverVersion}` : ""} can run CUDA 12 programs (cuDNN is checked separately)`;
  }
  if (facts.gpus.length === 0) return "no: no GPU was found";
  if (!nvidia) return "no: the GPU is not NVIDIA, so CUDA does not apply";
  if (!nvidia.driver && !facts.driverVersion) return "no: no NVIDIA driver version could be read";
  return `no: the NVIDIA driver ${nvidia.driver ?? facts.driverVersion} does not report CUDA 12 (driver 527 or newer is needed)`;
}

/**
 * The read-only "This PC" group of the Voice diagnostics: GPU, video memory, CUDA, memory, free disk on the model
 * drive, processor class and which probes answered. Loading, offline and error say so on every row; a number that no
 * probe measured says "not measured" and is never made up.
 */
export function thisPcRows(view: PcFactsView): DiagnosticsRow[] {
  const labels = [
    "this PC: graphics card",
    "this PC: video memory (total · free)",
    "this PC: CUDA ready",
    "this PC: memory (total · free)",
    "this PC: free disk on the model drive",
    "this PC: processor class",
    "this PC: probes that answered",
  ];
  const all = (value: string, bad = false): DiagnosticsRow[] =>
    labels.map((label) => ({ label, value, ...(bad ? { bad: true } : {}) }));
  if (view.phase === "loading") return all("reading this PC…");
  if (view.phase === "offline") return all("shown in the installed FRIDAY app");
  if (view.phase === "error") {
    return all(
      `could not read this PC: ${view.message || "no answer"}. Use refresh this PC to retry`,
      true,
    );
  }
  const facts = view.facts;
  const gpuName = facts.gpuName || (facts.gpuVendor ? `${facts.gpuVendor} graphics` : "");
  const probes = facts.sources.length
    ? facts.sources.join(" · ")
    : "none (nothing could be measured)";
  return [
    { label: labels[0] ?? "", value: gpuName || "no GPU found", ...(gpuName ? {} : { bad: true }) },
    {
      label: labels[1] ?? "",
      value: `${gbText(facts.vramGb)} · ${gbText(facts.vramFreeGb)}`,
    },
    { label: labels[2] ?? "", value: cudaReasonLine(facts) },
    { label: labels[3] ?? "", value: `${gbText(facts.ramGb)} · ${gbText(facts.ramFreeGb)}` },
    {
      label: labels[4] ?? "",
      value: gbText(facts.diskFreeGb),
      ...(facts.diskFreeGb !== null && facts.diskFreeGb < 5 ? { bad: true } : {}),
    },
    { label: labels[5] ?? "", value: facts.cpuClass ?? "–" },
    { label: labels[6] ?? "", value: probes, ...(facts.sources.length ? {} : { bad: true }) },
  ];
}

/** What the "Resources" rows know: still reading, no desktop app, could not read, or the governor's status. */
export type ResourceView =
  | { phase: "loading" }
  | { phase: "offline" }
  | { phase: "error"; message: string }
  | { phase: "ready"; status: GovernorStatus };

const mbText = (mb: number): string => `${(Math.round((mb / 1024) * 10) / 10).toString()} GB`;

const POWER_LINES: Record<GovernorStatus["power"]["stress"], string> = {
  none: "plugged in, no speed limit",
  battery: "on battery: smaller models are preferred and prefetch waits",
  saver: "battery saver: smaller models are preferred and background work waits",
  thermal: "the PC is slowing itself down (heat): smaller models, background work waits",
};

/**
 * The main-process lag line: this window's p99 and longest, the longest of the last minute when it was longer, and
 * the work that cost the main thread most this start (the stall journal), so a stall names its cause.
 */
export function lagLine(lag: GovernorStatus["lag"]): string {
  let line = `p99 ${lag.p99Ms} ms, longest ${lag.maxMs} ms`;
  if (typeof lag.recentMaxMs === "number" && lag.recentMaxMs > lag.maxMs)
    line += ` (${lag.recentMaxMs} ms in the last minute)`;
  const top = Array.isArray(lag.top) ? lag.top.filter((row) => row && row.label) : [];
  if (top.length)
    line += `; most time in ${top.map((row) => `${row.label} ${row.ms} ms`).join(", ")}`;
  return line;
}

/**
 * The read-only "Resources" group of the Voice diagnostics (electron/resource-governor.cjs `status`): memory and
 * video memory pressure, what holds a lease, the job queues, the main process lag and the last things the
 * governor did. Loading, offline and error say so on every row.
 */
export function resourceRows(view: ResourceView): DiagnosticsRow[] {
  const labels = [
    "resources: memory (free · level)",
    "resources: video memory (free · level)",
    "resources: leases held",
    "resources: jobs (running/cap · waiting)",
    "resources: main process lag",
    "resources: power",
    "resources: last action",
  ];
  const all = (value: string, bad = false): DiagnosticsRow[] =>
    labels.map((label) => ({ label, value, ...(bad ? { bad: true } : {}) }));
  if (view.phase === "loading") return all("reading resources…");
  if (view.phase === "offline") return all("shown in the installed FRIDAY app");
  if (view.phase === "error") {
    return all(
      `could not read resources: ${view.message || "no answer"}. Use refresh resources to retry`,
      true,
    );
  }
  const s = view.status;
  const memory = s.memory
    ? `${mbText(s.memory.freeMb)} of ${mbText(s.memory.totalMb)} · ${s.memory.level}`
    : "not measured";
  const vram = s.vram
    ? `${mbText(s.vram.freeMb)} of ${mbText(s.vram.totalMb)} · ${s.vram.level}`
    : "not measured (no NVIDIA reading)";
  const leases = s.leases.length
    ? s.leases
        .slice(0, 6)
        .map((l) => `${l.owner} (${l.priority}, ${l.state})`)
        .join(" · ") + (s.queued.length ? ` · ${s.queued.length} waiting` : "")
    : s.queued.length
      ? `none held · ${s.queued.length} waiting`
      : "none held";
  const jobs = Object.entries(s.jobs)
    .map(([name, lane]) => `${name} ${lane.running}/${lane.cap} · ${lane.queued} waiting`)
    .join(" · ");
  const last = s.actions.at(-1);
  return [
    {
      label: labels[0] ?? "",
      value: memory,
      ...(s.memory && s.memory.level !== "ok" ? { bad: true } : {}),
    },
    {
      label: labels[1] ?? "",
      value: vram,
      ...(s.vram && s.vram.level !== "ok" ? { bad: true } : {}),
    },
    { label: labels[2] ?? "", value: leases },
    {
      label: labels[3] ?? "",
      value: jobs || "none",
      ...(Object.values(s.jobs).some((lane) => lane.saturated) ? { bad: true } : {}),
    },
    {
      label: labels[4] ?? "",
      value: `${lagLine(s.lag)}${s.lag.paused ? ": background work is paused" : ""}`,
      ...(s.lag.paused ? { bad: true } : {}),
    },
    { label: labels[5] ?? "", value: POWER_LINES[s.power.stress] ?? POWER_LINES.none },
    {
      label: labels[6] ?? "",
      value: s.notice ?? (last ? `${last.kind}: ${last.detail}` : "nothing yet"),
      ...(s.notice ? { bad: true } : {}),
    },
  ];
}

/**
 * What the listening front end measured, injected by whatever runs it (the capture path and the streaming ear).
 * Every part may be missing: a part that is `null` or absent was not measured, and its row says so.
 */
export type EarsStats = {
  vad?: { engine: "silero" | "energy"; p: number | null; speechMs: number | null } | null;
  turn?: { lastEndMs: number | null; eager: number; resumed: number } | null;
  frontEnd?: {
    clipRate: number;
    peakDbfs: number;
    rmsDbfs: number;
    agcGainDb: number;
    hpf: boolean;
    decimator: "fir" | "boxcar";
  } | null;
  denoise?: {
    engine: string;
    keepRatio: number | null;
    /** The stream ear's own report: is the copy really in use, its real-time factor and added delay, and why not. */
    active?: boolean;
    rtf?: number | null;
    latencyMs?: number | null;
    reason?: string;
  } | null;
  scene?: { kind: "speech" | "music" | "tv" | "noise"; score: number } | null;
  /** Whether an echo-clean voice signal exists for the barge-in ladder; filled only while the ladder is on. */
  bargeSource?: EchoCleanSource | null;
};

/** `ok` and `off` are fine, `absent` was not measured, `bad` is a measured problem. */
export type EarsRowState = "ok" | "off" | "absent" | "bad";
export type EarsRow = DiagnosticsRow & { id: string; state: EarsRowState };

const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

const absent = (why: string): string => `absent: ${why}`;

/** A clip rate at or above this share of samples in a second counts as clipping (a lead value, not measured on this PC). */
export const CLIP_WARN_RATE = 0.001;

/**
 * The six "ears" Doctor rows: the stored setting, then what was really measured. A setting that is on but has no
 * measurement says "absent" and why; nothing is made up. A row never claims the sound was improved.
 */
export function earsRows(prefs: VoiceEarsPrefs, stats: EarsStats | null | undefined): EarsRow[] {
  const s = stats ?? {};
  const row = (id: string, label: string, state: EarsRowState, value: string): EarsRow => ({
    id,
    label,
    value,
    state,
    ...(state === "bad" ? { bad: true } : {}),
  });

  const vad = s.vad;
  const vadSetting = `${prefs.vad} · start ${prefs.vadStart} · end ${prefs.vadEnd} · min ${prefs.minSpeechMs} ms`;
  const vadRow = vad
    ? row(
        "ears-vad",
        "ears: speech detector",
        "ok",
        `${vadSetting} · running ${vad.engine}${finite(vad.p) ? ` · speech chance ${vad.p.toFixed(2)}` : ""}`,
      )
    : row(
        "ears-vad",
        "ears: speech detector",
        "absent",
        `${vadSetting} · ${absent("no detector has reported yet (it runs while the streaming ear listens)")}`,
      );

  const turn = s.turn;
  const turnSetting = `${prefs.eagerness} patience · early start ${onOff(prefs.eagerTurn)}`;
  const turnRow = turn
    ? row(
        "ears-turn",
        "ears: turn taking",
        "ok",
        `${turnSetting} · last end after ${finite(turn.lastEndMs) ? `${Math.round(turn.lastEndMs)} ms` : "not timed"} · ${turn.eager} early, ${turn.resumed} resumed`,
      )
    : row(
        "ears-turn",
        "ears: turn taking",
        "absent",
        `${turnSetting} · ${absent("no turn has been timed yet")}`,
      );

  const fe = s.frontEnd;
  const clipSetting = `warning ${onOff(prefs.clipWarn)}`;
  let clipRow: EarsRow;
  if (!fe) {
    clipRow = row(
      "ears-clip",
      "ears: clipping",
      prefs.clipWarn ? "absent" : "off",
      prefs.clipWarn
        ? `${clipSetting} · ${absent("the microphone level has not been measured yet")}`
        : `${clipSetting} · not measured`,
    );
  } else {
    const clipping = prefs.clipWarn && fe.clipRate >= CLIP_WARN_RATE;
    clipRow = row(
      "ears-clip",
      "ears: clipping",
      clipping ? "bad" : "ok",
      `${clipSetting} · ${(fe.clipRate * 100).toFixed(2)}% of samples at the top · peak ${fe.peakDbfs.toFixed(1)} dBFS${clipping ? " · too loud: lower the microphone volume in Windows" : ""}`,
    );
  }

  const agcSetting = `${prefs.agc === "browser" ? "browser leveller" : prefs.agc === "own" ? "FRIDAY leveller" : "no leveller"} · high-pass ${onOff(prefs.hpf)}`;
  let agcRow: EarsRow;
  if (prefs.agc === "off") {
    agcRow = row("ears-agc", "ears: volume leveller", "off", `${agcSetting} · nothing to measure`);
  } else if (prefs.agc === "browser") {
    agcRow = row(
      "ears-agc",
      "ears: volume leveller",
      "ok",
      `${agcSetting} · done by the browser; its gain is not measured by FRIDAY`,
    );
  } else if (fe) {
    agcRow = row(
      "ears-agc",
      "ears: volume leveller",
      "ok",
      `${agcSetting} · gain ${fe.agcGainDb.toFixed(1)} dB · level ${fe.rmsDbfs.toFixed(1)} dBFS · resampler ${fe.decimator}`,
    );
  } else {
    agcRow = row(
      "ears-agc",
      "ears: volume leveller",
      "absent",
      `${agcSetting} · ${absent("the leveller has not reported a gain yet")}`,
    );
  }

  const dn = s.denoise;
  let denoiseRow: EarsRow;
  if (prefs.denoise === "off") {
    denoiseRow = row(
      "ears-denoise",
      "ears: noise clean-up copy",
      "off",
      "off · speech is heard from the plain sound",
    );
  } else if (dn && dn.active === false) {
    denoiseRow = row(
      "ears-denoise",
      "ears: noise clean-up copy",
      "absent",
      `${prefs.denoise} · ${absent(`${dn.engine} is not running${dn.reason ? ` (${dn.reason})` : ""}`)}`,
    );
  } else if (dn) {
    const cost = [
      finite(dn.rtf) ? `real-time factor ${dn.rtf.toFixed(2)}` : "",
      finite(dn.latencyMs) ? `${dn.latencyMs.toFixed(0)} ms delay` : "",
    ].filter(Boolean);
    denoiseRow = row(
      "ears-denoise",
      "ears: noise clean-up copy",
      "ok",
      `${prefs.denoise} · running ${dn.engine}${cost.length ? ` · ${cost.join(" · ")}` : ""}${finite(dn.keepRatio) ? ` · kept ${(dn.keepRatio * 100).toFixed(0)}% of the sound` : ""} · whether it helps on your voice is not measured`,
    );
  } else {
    denoiseRow = row(
      "ears-denoise",
      "ears: noise clean-up copy",
      "absent",
      `${prefs.denoise} · ${absent("the clean-up model has not reported (it may not be downloaded)")}`,
    );
  }

  const sc = s.scene;
  const sceneSetting = `room ${prefs.scene} · other voices ${prefs.otherVoice}`;
  let sceneRow: EarsRow;
  if (prefs.scene === "off") {
    sceneRow = row(
      "ears-scene",
      "ears: room and voice score",
      "off",
      `${sceneSetting} · not scored`,
    );
  } else if (sc) {
    sceneRow = row(
      "ears-scene",
      "ears: room and voice score",
      "ok",
      `${sceneSetting} · sounds like ${sc.kind} (score ${sc.score.toFixed(2)}); a score only, it never approves anything`,
    );
  } else {
    sceneRow = row(
      "ears-scene",
      "ears: room and voice score",
      "absent",
      `${sceneSetting} · ${absent("no room score has been made yet")}`,
    );
  }

  return [vadRow, turnRow, clipRow, agcRow, denoiseRow, sceneRow];
}

/**
 * The `ears-bargein` row: whether the barge-in ladder (duck, then stop) is on, and the early-to-resumed ratio when
 * the turn tracker has counted turns. Off is fine; on with no count says "absent" and why. A count is a count of what
 * the ear did, never a claim that interruptions work better.
 */
export function bargeInRow(
  gate: { ladder?: boolean } | null | undefined,
  stats: EarsStats | null | undefined,
): EarsRow {
  const id = "ears-bargein";
  const label = "ears: barge-in ladder";
  if (gate?.ladder !== true) {
    return { id, label, state: "off", value: "off · plain interrupt gate (the default)" };
  }
  const turn = stats?.turn;
  const counted = turn && finite(turn.eager) && turn.eager > 0 ? turn : null;
  const counts = counted
    ? `${counted.eager} early, ${counted.resumed} resumed (${Math.round((Math.max(0, counted.resumed) / counted.eager) * 100)}% resumed)`
    : "";
  if (stats?.bargeSource && !echoCleanSourceLive(stats.bargeSource)) {
    // The ladder needs a voice signal with FRIDAY's own sound taken out; without one the plain gate decides.
    return {
      id,
      label,
      state: "absent",
      value: `on, but not active · ${absent("it needs the streaming ear or the echo reference, and neither is running")} · for now the plain interrupt gate decides when you talk over her${counts ? ` · ${counts}` : ""}`,
    };
  }
  if (!counted) {
    return {
      id,
      label,
      state: "absent",
      value: `on · duck, then stop · ${absent("no early turn has been counted yet")}`,
    };
  }
  return {
    id,
    label,
    state: "ok",
    value: `on · duck, then stop · ${counts}`,
  };
}

/** What the speech worker says about the own voice engine ("FRIDAY Voice"); every field is checked when it is read. */
export type FridayVoiceStatus = {
  /** The own runner, the old package it falls back to, or none installed. */
  engine: "friday-live" | "friday-voice" | "supertonic-3" | "none";
  /** True only when the own runner (not the package) is the one speaking. */
  own: boolean;
  ready: boolean;
  voiceId: string;
  sampleRate: number;
  recipeVersion: number;
  reason: string;
  /** True when the running speech worker answered; false when only a cold read of the files did; null when unknown. */
  live: boolean | null;
  /** Why FRIDAY Voice Live is not the voice that speaks (not downloaded, broken, too slow...); "" while it is. */
  liveReason: string;
  /** The worker's own short state word ("ready", "failed", ...), or "" when it gave none. */
  state: string;
  /** How many syntheses failed in the running worker (0 when unknown). */
  failures: number;
  /** The speaker process itself: its state, whether it is warm, and the last slow or failed request (empty when unknown). */
  speaker: string;
};

/** The speaker's own health as one short phrase, from whatever shape arrived; "" when it reported nothing. */
function speakerPhrase(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  const row = raw as Record<string, unknown>;
  const word = (value: unknown): string =>
    typeof value === "string" && /^[a-z0-9-]{1,32}$/.test(value) ? value : "";
  const state = word(row["state"]);
  if (!state) return "";
  const slow = Number(row["lastSlowMs"]);
  const failure = word(row["lastFailure"]);
  return [
    `speaker ${state}${row["warm"] === true ? ", warm" : state === "cold" ? "" : ", not warmed yet"}`,
    ...(Number.isFinite(slow) && slow > 0
      ? [`last slow request ${Math.round(slow / 1000)} s`]
      : []),
    ...(failure ? [`last failure ${failure}`] : []),
  ].join(" · ");
}

/** A worker status of any shape as a safe `FridayVoiceStatus`, or null when nothing was reported at all. */
export function readFridayVoiceStatus(raw: unknown): FridayVoiceStatus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const engine =
    row["engine"] === "friday-live" ||
    row["engine"] === "friday-voice" ||
    row["engine"] === "supertonic-3"
      ? row["engine"]
      : "none";
  const rate = Number(row["sampleRate"]);
  const recipe = Number(row["recipeVersion"]);
  const text = (value: unknown, max: number): string =>
    typeof value === "string"
      ? value
          .replace(/[\p{Cc}\p{Cf}]/gu, " ")
          .trim()
          .slice(0, max)
      : "";
  const liveVoice = row["liveVoice"] as Record<string, unknown> | null | undefined;
  return {
    engine,
    own: OWN_VOICE_ENGINES.has(engine) && row["own"] === true,
    ready: engine !== "none" && row["ready"] !== false,
    voiceId: text(row["voiceId"], 32),
    sampleRate: Number.isFinite(rate) && rate > 0 ? Math.round(rate) : 0,
    recipeVersion: Number.isFinite(recipe) && recipe >= 0 ? Math.floor(recipe) : 0,
    reason: text(row["reason"], 200),
    live: typeof row["live"] === "boolean" ? row["live"] : null,
    liveReason: engine === "friday-live" ? "" : text(liveVoice?.["reason"], 200),
    state: /^[a-z0-9-]{1,32}$/.test(text(row["state"], 32)) ? text(row["state"], 32) : "",
    failures:
      Number.isFinite(Number(row["failures"])) && Number(row["failures"]) > 0
        ? Math.floor(Number(row["failures"]))
        : 0,
    speaker: speakerPhrase(row["speaker"]),
  };
}

/**
 * The two "FRIDAY Voice" Doctor rows: which engine speaks (own runner ready, the package fallback, or not installed,
 * with the reason), then the active voice id, sample rate and recipe version. No status yet is a Warning that says
 * so; a number or a name is never invented.
 */
export function fridayVoiceRows(status: FridayVoiceStatus | null, failure = ""): EarsRow[] {
  const engineId = "friday-voice-engine";
  const activeId = "friday-voice-active";
  const engineLabel = "FRIDAY Voice engine";
  const activeLabel = "FRIDAY Voice active voice";
  if (!status) {
    const value = failure
      ? absent(`status call failed: ${failure}`)
      : absent("the speech worker has not reported yet (needs the desktop app)");
    return [
      { id: engineId, label: engineLabel, state: "absent", value },
      { id: activeId, label: activeLabel, state: "absent", value },
    ];
  }
  const why = status.reason ? ` (${status.reason})` : "";
  // A cold read only knows what is installed; it cannot say what the running worker is doing.
  const cold =
    (status.liveReason ? ` · ${status.liveReason}` : "") +
    (status.live === false ? " · cold view: the speech worker is not running yet" : "") +
    (status.speaker ? ` · ${status.speaker}` : "");
  const engine: EarsRow =
    OWN_VOICE_ENGINES.has(status.engine) && status.own && status.ready
      ? {
          id: engineId,
          label: engineLabel,
          state: "ok",
          value: `own runner ready · on this PC · not heard on a real speaker yet${status.failures > 0 ? ` · ${status.failures} failed this run` : ""}${cold}`,
        }
      : status.engine === "none"
        ? {
            id: engineId,
            label: engineLabel,
            state: "absent",
            value: `not installed${why || ": the local voice model is not on this PC"}. The system voice speaks until it is.${cold}`,
          }
        : !status.ready
          ? {
              id: engineId,
              label: engineLabel,
              state: "absent",
              value: `installed but not ready${why || ": the engine did not report why"}. The system voice speaks until it is.${cold}`,
            }
          : {
              id: engineId,
              label: engineLabel,
              state: "absent",
              value: `package fallback: the older package speaks, not the own runner${why}${cold}`,
            };
  const active: EarsRow =
    status.engine === "none" || !status.ready
      ? {
          id: activeId,
          label: activeLabel,
          state: "absent",
          value: absent(
            status.engine === "none"
              ? "no local voice is installed, so no voice is active"
              : "the local voice is installed but not ready, so no voice is active",
          ),
        }
      : {
          id: activeId,
          label: activeLabel,
          state: "ok",
          value: `${status.voiceId || "friday"} · ${status.sampleRate ? `${Number((status.sampleRate / 1000).toFixed(2))} kHz` : "sample rate not reported"} · recipe ${status.recipeVersion ? `v${status.recipeVersion}` : "not reported"}`,
        };
  return [engine, active];
}

/** What the one-row-of-truth hearing rows read: the ear's named facts, this PC's plan and the last heard turn. */
export type HearingTruthInput = {
  facts: (SttNamedFacts & { engine?: string; model?: string }) | null;
  budget: VoiceBudget | null;
  /** The owner's recognition language (auto, en-IN, hi-IN, hi-Latn). */
  language: string;
  /** The last final turn: the language Whisper read, how sure, and the route it took (cue-en, hinglish-lane, ...). */
  last?: { language?: string; probability?: number | null; route?: string } | null;
};

const deviceName = (device: string | undefined) =>
  device === "cuda" ? "GPU" : device === "cpu" ? "CPU" : "device not known yet";

/**
 * The hearing, in one place, so no two rows contradict each other: what listens (engine, model, device, precision,
 * stage, the language asked and the last one heard), the plan of this PC, what actually runs (and why it differs), the
 * speech card block with its time, cause and kind, and the timeline of the last load. Pure.
 */
export function hearingTruthRows(input: HearingTruthInput): DiagnosticsRow[] {
  const facts = input.facts;
  if (!facts) return [{ label: "hearing", value: "shown in the installed FRIDAY app" }];
  const model = String(facts.model || "").trim();
  const device = deviceName(facts.device);
  const last = input.last;
  const lastPart =
    last && last.language
      ? ` (last: ${last.language}${typeof last.probability === "number" && Number.isFinite(last.probability) ? ` ${last.probability.toFixed(2)}` : ""}${last.route ? `, route ${last.route}` : ""})`
      : "";
  const rows: DiagnosticsRow[] = [
    {
      label: "hearing",
      value: `${facts.engine || "faster-whisper"}${model ? ` ${model}` : ""} · ${device}${facts.computeType ? ` ${facts.computeType}` : ""} · ${facts.stage || "not started"}${facts.stage === "loading" || facts.stage === "waiting-slot" ? ` ${Math.round(Number(facts.stageSeconds) || 0)} s` : ""} · language ${input.language || "auto"}${lastPart}`,
      ...(facts.stage === "failed" ? { bad: true } : {}),
    },
  ];
  const plannedSize = facts.planned?.size || input.budget?.sttSize || "";
  const plannedDevice = facts.planned?.device || input.budget?.sttDevice || "";
  rows.push({
    label: "plan",
    value: plannedSize
      ? `${input.budget?.profile ? `${input.budget.profile} · ` : ""}${plannedSize} on ${deviceName(plannedDevice)}`
      : "this PC's speech plan is not read yet",
  });
  const blocked = facts.cudaBlock && facts.device !== "cuda" ? facts.cudaBlock : null;
  const differs =
    Boolean(blocked) ||
    Boolean(facts.substitute) ||
    (plannedDevice && facts.device && facts.device !== "unknown" && facts.device !== plannedDevice);
  rows.push({
    label: "actual",
    value: differs
      ? [
          blocked ? `CPU because ${blocked.cause}` : `${device}${model ? ` · ${model}` : ""}`,
          facts.substitute
            ? `substitute: ${facts.substitute.wanted} not installed, ${facts.substitute.used} used (${facts.substitute.why})`
            : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : facts.device && facts.device !== "unknown"
        ? "as planned"
        : "not loaded yet",
    ...(blocked ? { bad: true } : {}),
  });
  rows.push({
    label: "GPU speech",
    value: facts.cudaBlock
      ? `blocked since ${String(facts.cudaBlock.at).slice(0, 19).replace("T", " ")} · ${facts.cudaBlock.kind} · ${facts.cudaBlock.cause} (Retry on GPU clears it)`
      : "not blocked",
    ...(facts.cudaBlock ? { bad: true } : {}),
  });
  const stages = facts.loadStages;
  if (stages && (stages.openMs !== undefined || stages.warmMs !== undefined)) {
    const part = (name: string, ms: number | undefined) =>
      typeof ms === "number" ? `${name} ${ms} ms` : "";
    rows.push({
      label: "load timeline",
      value: [
        part("queue", stages.queueMs),
        part("VRAM probe", stages.vramProbeMs),
        part("open", stages.openMs),
        part("warm", stages.warmMs),
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  return rows;
}
