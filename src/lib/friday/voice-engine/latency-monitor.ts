/**
 * FRIDAY · measured voice latency, from real turns only.
 *
 * Each finished turn (see `voice-turn-trace.ts`) contributes the time between its stages. Nothing is invented:
 * a stage that did not happen adds no sample, and a metric with no samples reports none. Samples are bounded
 * per metric. The percentiles use the nearest-rank method on the samples kept.
 */
import type { VoiceTurn } from "../voice-turn-trace";

/** First sound should follow the end of speech within this many ms. */
export const LATENCY_BUDGET_MS = 800;
/** The stages that add up to first sound, in the order a turn meets them. */
export const BUDGET_STAGES = ["eou", "finalAsr", "llmFirstToken", "ttsFirstByte"] as const;
export type BudgetStage = (typeof BUDGET_STAGES)[number];
export type BudgetTurn = Partial<Record<BudgetStage | "firstSound", number>>;
export type BudgetVerdict = {
  budgetMs: number;
  turns: number;
  firstSound: LatencySummary | null;
  stages: Partial<Record<BudgetStage, LatencySummary>>;
  biggestStage: BudgetStage | null;
  verdict: "unmeasured" | "within" | "slow-tail" | "over";
};

export type LatencySummary = { count: number; p50: number; p95: number; last: number; max: number };

const MAX_SAMPLES = 100;

/** The named gaps between stages of one turn, in ms, for the stages that really ran. */
export function turnDurations(turn: VoiceTurn): Record<string, number> {
  const at = (stage: string): number | null => {
    const row = turn.rows.find((r) => r.stage === stage && r.ok);
    return row ? row.at : null;
  };
  const heard = at("heard");
  const routed = at("routed");
  const model = at("model");
  const reply = at("reply");
  const spoken = at("spoken");
  const out: Record<string, number> = {};
  const gap = (name: string, from: number | null, to: number | null) => {
    if (from !== null && to !== null && to >= from) out[name] = to - from;
  };
  gap("heardToRouted", heard, routed);
  gap("routedToModel", routed, model);
  gap("modelToReply", model, reply);
  gap("replyToSpoken", reply, spoken);
  gap("heardToSpoken", heard, spoken);
  return out;
}

export class LatencyMonitor {
  private readonly samples = new Map<string, number[]>();

  record(metric: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const list = this.samples.get(metric) ?? [];
    list.push(Math.round(ms));
    if (list.length > MAX_SAMPLES) list.shift();
    this.samples.set(metric, list);
  }

  recordTurn(turn: VoiceTurn): void {
    for (const [metric, ms] of Object.entries(turnDurations(turn))) this.record(metric, ms);
  }

  summary(metric: string): LatencySummary | null {
    const list = this.samples.get(metric);
    if (!list?.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    const rank = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? 0;
    return {
      count: sorted.length,
      p50: rank(0.5),
      p95: rank(0.95),
      last: list[list.length - 1] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
    };
  }

  metrics(): string[] {
    return [...this.samples.keys()];
  }

  reset(): void {
    this.samples.clear();
  }

  /** Record the per-turn budget stages (see `StageClock.budgetTurn`). Absent stages add no sample. */
  recordBudget(turn: BudgetTurn): void {
    for (const [name, ms] of Object.entries(turn)) {
      if (typeof ms === "number") this.record(`budget.${name}`, ms);
    }
  }

  /**
   * Is first sound inside the budget? Judged on the turns kept: within when the slow end (p95) fits, slow-tail when
   * only the typical turn (p50) fits, over otherwise. The biggest stage is the budget stage with the highest typical
   * time, so the fix is aimed at it. Nothing measured gives no verdict.
   */
  budgetVerdict(budgetMs = LATENCY_BUDGET_MS): BudgetVerdict {
    const total = this.summary("budget.firstSound");
    const stages: BudgetVerdict["stages"] = {};
    let biggest: BudgetStage | null = null;
    for (const name of BUDGET_STAGES) {
      const s = this.summary(`budget.${name}`);
      if (!s) continue;
      stages[name] = s;
      const top = biggest ? stages[biggest] : undefined;
      if (!top || s.p50 > top.p50) biggest = name;
    }
    const verdict: BudgetVerdict["verdict"] = !total
      ? "unmeasured"
      : total.p95 <= budgetMs
        ? "within"
        : total.p50 <= budgetMs
          ? "slow-tail"
          : "over";
    return {
      budgetMs,
      turns: total?.count ?? 0,
      firstSound: total,
      stages,
      biggestStage: biggest,
      verdict,
    };
  }

  /** One plain line, or a statement that nothing was measured. */
  line(metric = "heardToSpoken"): string {
    const s = this.summary(metric);
    return s
      ? `${s.p50} ms typical, ${s.p95} ms slow end, ${s.last} ms last (${s.count} turns)`
      : "no finished turn measured yet";
  }
}

export const voiceLatency = new LatencyMonitor();

/** The stages one spoken turn passes through, in the order a turn meets them. Each is stamped at most once. */
export const VOICE_STAGES = [
  "micSpeechStart",
  "micSpeechEnd",
  "endpointConfirmed",
  "wakeDetected",
  "sttAudioFirstSent",
  "sttPartialFirstReceived",
  "sttFinalReceived",
  "brainRequestStarted",
  "brainFirstToken",
  "firstSpeakableSentence",
  "ttsRequestStarted",
  "ttsFirstAudioReceived",
  "audioFirstDecoded",
  "playbackFirstSample",
  "interruptCandidate",
  "interruptConfirmed",
  "playbackLastAudibleSample",
  // Declared for the voice-mode blueprint (docs/FRIDAY_VOICE_ENGINE.md): overlapped recognition, the acknowledgement,
  // and the first speakable clause. Stamped only where the code really does that thing.
  "eagerStarted",
  "eagerResolved",
  "ackArmed",
  "ackAudible",
  "firstClauseReady",
] as const;
export type VoiceStage = (typeof VOICE_STAGES)[number];

/**
 * Stages that no code stamps yet. A stage stays declared so the diagnostics can say "not used" instead of showing a
 * made-up number; a stage leaves this list in the same change that stamps it (a test pins both directions). Every
 * declared stage is stamped today: wake, decode and the early start included.
 */
export const UNSTAMPED_STAGES: readonly VoiceStage[] = [];

/** The named gaps between two stages. Both ends must have been stamped for a gap to count. */
const STAGE_GAPS: Array<[string, VoiceStage, VoiceStage]> = [
  ["wakeToFirstAudioSent", "wakeDetected", "sttAudioFirstSent"],
  // With the transcript fallback the wake is known only after recognition, so wake to first sound is its own figure.
  ["wakeToFirstSound", "wakeDetected", "playbackFirstSample"],
  ["sttFirstPartial", "sttAudioFirstSent", "sttPartialFirstReceived"],
  ["sttFinal", "sttAudioFirstSent", "sttFinalReceived"],
  ["brainFirstToken", "brainRequestStarted", "brainFirstToken"],
  ["firstSpeakable", "brainRequestStarted", "firstSpeakableSentence"],
  ["ttsFirstChunk", "ttsRequestStarted", "ttsFirstAudioReceived"],
  ["ttsDecode", "ttsFirstAudioReceived", "audioFirstDecoded"],
  ["firstAudible", "ttsRequestStarted", "playbackFirstSample"],
  ["finalToFirstAudible", "sttFinalReceived", "playbackFirstSample"],
  // Speech end (an estimate: the confirm time minus the endpoint hold) to the first audible sample, brain included.
  ["endToFirstAudible", "micSpeechEnd", "playbackFirstSample"],
  ["brainTokenToFirstAudible", "brainFirstToken", "playbackFirstSample"],
  // The first speakable clause to the first sample: the old "first token" figure, which leaves the brain out.
  ["firstClauseToFirstAudible", "firstClauseReady", "playbackFirstSample"],
  ["eagerOverlap", "eagerStarted", "eagerResolved"],
  ["ackArmedToAudible", "ackArmed", "ackAudible"],
  ["audibleStop", "interruptCandidate", "playbackLastAudibleSample"],
  ["interruptConfirm", "interruptCandidate", "interruptConfirmed"],
];

/** True when a derived figure depends on a stage that no code stamps yet. */
export function figureNotUsed(metric: string): boolean {
  const gap = STAGE_GAPS.find(([name]) => name === metric);
  return (
    gap !== undefined && (UNSTAMPED_STAGES.includes(gap[1]) || UNSTAMPED_STAGES.includes(gap[2]))
  );
}

/** Figures that only form when an owner switch in Settings > Voice is on (both are off on a fresh install). */
const SETTING_FIGURES: Record<string, "eagerTurn" | "instantAck"> = {
  eagerOverlap: "eagerTurn",
  ackArmedToAudible: "instantAck",
};

/**
 * One diagnostics line for a derived figure: "not used" when its stages are never stamped, "off" when the switch that
 * makes it is off and nothing was measured, never a fake number.
 */
export function figureLine(
  metric: string,
  monitor: LatencyMonitor = voiceLatency,
  switches: Partial<Record<"eagerTurn" | "instantAck", boolean>> = {},
): string {
  if (figureNotUsed(metric)) return "not used yet";
  const gate = SETTING_FIGURES[metric];
  if (gate && switches[gate] === false && !monitor.summary(metric)) return "off (Settings → Voice)";
  return monitor.line(metric);
}

/** The declared stages that nothing stamps yet, as one plain line. */
export function unstampedStagesLine(): string {
  return UNSTAMPED_STAGES.length ? UNSTAMPED_STAGES.join(", ") : "none: every stage is stamped";
}

/**
 * Monotonic stage stamps for one turn. "Requested" and "audible" are different stages: a request time is never
 * reported as the first sound. `finish` feeds each gap that really happened into a monitor, and returns them.
 */
export class StageClock {
  private readonly stamps = new Map<VoiceStage, number>();

  private readonly now: () => number;

  // No parameter property: the node scripts that load this file strip the types only (Node 26 has no transform mode).
  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  /** Stamp a stage the first time it happens in this turn. Returns false when it was already stamped. */
  mark(stage: VoiceStage, at: number = this.now()): boolean {
    if (this.stamps.has(stage)) return false;
    this.stamps.set(stage, at);
    return true;
  }

  at(stage: VoiceStage): number | null {
    return this.stamps.get(stage) ?? null;
  }

  durations(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, from, to] of STAGE_GAPS) {
      const a = this.stamps.get(from);
      const b = this.stamps.get(to);
      if (a !== undefined && b !== undefined && b >= a) out[name] = Math.round(b - a);
    }
    return out;
  }

  /**
   * The budget stages of this turn, only for stamps that exist: eou (speech end to endpoint confirmed), finalAsr
   * (endpoint to final transcript), llmFirstToken, ttsFirstByte, and firstSound (speech end to first audible sample).
   */
  budgetTurn(): BudgetTurn {
    const span = (from: VoiceStage, to: VoiceStage): number | undefined => {
      const a = this.stamps.get(from);
      const b = this.stamps.get(to);
      return a !== undefined && b !== undefined && b >= a ? Math.round(b - a) : undefined;
    };
    const out: BudgetTurn = {};
    const set = (name: keyof BudgetTurn, ms: number | undefined) => {
      if (ms !== undefined) out[name] = ms;
    };
    set("eou", span("micSpeechEnd", "endpointConfirmed"));
    set("finalAsr", span("endpointConfirmed", "sttFinalReceived"));
    set("llmFirstToken", span("brainRequestStarted", "brainFirstToken"));
    set("ttsFirstByte", span("ttsRequestStarted", "ttsFirstAudioReceived"));
    set("firstSound", span("micSpeechEnd", "playbackFirstSample"));
    return out;
  }

  finish(monitor: LatencyMonitor = voiceLatency): Record<string, number> {
    const out = this.durations();
    for (const [name, ms] of Object.entries(out)) monitor.record(name, ms);
    monitor.recordBudget(this.budgetTurn());
    return out;
  }

  reset(): void {
    this.stamps.clear();
  }
}

/** A clock that stamps into whichever clock `target` names at the moment of the stamp (for session-long streams). */
export class LiveStageClock extends StageClock {
  private readonly target: (stage: VoiceStage) => StageClock;

  constructor(target: (stage: VoiceStage) => StageClock) {
    super();
    this.target = target;
  }

  override mark(stage: VoiceStage, at?: number): boolean {
    return at === undefined ? this.target(stage).mark(stage) : this.target(stage).mark(stage, at);
  }

  override at(stage: VoiceStage): number | null {
    return this.target(stage).at(stage);
  }
}

/**
 * The hearing side of a voice turn, kept apart from the reply that is playing. A voice onset starts a fresh
 * `listening` clock and never touches a reply in flight; the clip handed to recognition moves to `inRecognition`, so an
 * onset during recognition (noise, a room voice, her own voice leaking back) cannot wipe it either. Only a transcript
 * that is accepted as a turn is `take`n and becomes the reply clock; a dropped, empty, ambient or echo line is simply
 * replaced by the next clip.
 */
export class TurnClocks {
  listening: StageClock;
  inRecognition: StageClock | null = null;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
    this.listening = new StageClock(now);
  }

  /** A voice onset: a new utterance starts listening. */
  speechStart(at: number = this.now()): void {
    this.listening = new StageClock(this.now);
    this.listening.mark("micSpeechStart", at);
  }

  /** The clip was handed to recognition: its clock waits there for the transcript. Returns it. */
  sent(): StageClock {
    this.inRecognition = this.listening;
    this.listening = new StageClock(this.now);
    return this.inRecognition;
  }

  /** The clock of the words in hand: the clip in recognition, else the utterance still being listened to. */
  heard(): StageClock {
    return this.inRecognition ?? this.listening;
  }

  /**
   * The accepted transcript's clock, to become the reply clock, or null when there is none. `fresh` gives a typed or
   * replayed turn a clean clock of its own.
   */
  take(fresh = false): StageClock | null {
    const clip = this.inRecognition;
    if (clip) {
      this.inRecognition = null;
      // A clip whose transcript was dropped (empty, ambient, her own voice) never got its final stamped; a typed or
      // queued turn taken later must not inherit that stale speech end, so it gets a clean clock instead.
      if (!fresh || clip.at("sttFinalReceived") !== null) return clip;
    }
    if (this.listening.at("sttFinalReceived") !== null) {
      // A streaming ear can finish the sentence before the clip is handed over.
      const words = this.listening;
      this.listening = new StageClock(this.now);
      return words;
    }
    return fresh ? new StageClock(this.now) : null;
  }
}

/**
 * Close one reply clock: its stage gaps go to the monitor (the budget too, unless it was already recorded at the first
 * sound), and the soak's first sound is speech end to first sound, else the request to first sound. Null when the
 * clock had no gap at all, so an empty clock adds no soak row.
 */
export function finishReplyClock(
  clock: StageClock,
  budgetRecorded: boolean,
  monitor: LatencyMonitor = voiceLatency,
): { durations: Record<string, number>; firstSoundMs: number | null } | null {
  const durations = clock.durations();
  for (const [name, ms] of Object.entries(durations)) monitor.record(name, ms);
  const budget = clock.budgetTurn();
  if (!budgetRecorded) monitor.recordBudget(budget);
  if (!Object.keys(durations).length && budget.firstSound === undefined) return null;
  return { durations, firstSoundMs: budget.firstSound ?? durations["firstAudible"] ?? null };
}
