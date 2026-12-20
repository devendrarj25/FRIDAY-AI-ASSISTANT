/**
 * One spoken turn, stage by stage: heard -> routed -> model -> reply -> spoken.
 *
 * Each stage has a timestamp and, when it failed or was skipped, the plain
 * reason. Silence after a transcript is then a named stage, not a mystery.
 * Counts and reasons only: no transcript text is stored here.
 */

import { turnDurations, voiceLatency } from "./voice-engine/latency-monitor";

export const TURN_STAGES = ["heard", "routed", "model", "reply", "spoken"] as const;
export type TurnStage = (typeof TURN_STAGES)[number];

export type TurnStageRow = {
  stage: TurnStage;
  at: number;
  ok: boolean;
  /** Empty when the stage went through. */
  reason: string;
  /** Short fact about the stage, such as the model or the speaking engine. */
  detail: string;
};

export type VoiceTurn = { id?: number; startedAt: number; rows: TurnStageRow[] };

/** How many recent turns keep their id, so a reply still playing can mark its own turn after newer lines were heard. */
const RECENT_TURNS = 4;

let current: VoiceTurn | null = null;
let last: VoiceTurn | null = null;
let nextId = 1;
const recent: VoiceTurn[] = [];
/** Per turn, the latency metrics already recorded, so a turn never adds the same sample twice. */
const recorded = new WeakMap<VoiceTurn, Set<string>>();
const routedListeners = new Set<(turnId: number) => void>();

/** Feed the gaps of this turn that were not recorded yet into the latency monitor. */
function recordNew(turn: VoiceTurn): void {
  const done = recorded.get(turn) ?? new Set<string>();
  recorded.set(turn, done);
  for (const [metric, ms] of Object.entries(turnDurations(turn))) {
    if (done.has(metric)) continue;
    done.add(metric);
    voiceLatency.record(metric, ms);
  }
}

/**
 * A new heard transcript starts a new turn and returns its id. The previous one is kept as `last`, and the gaps it
 * has so far are recorded. A reply that is still playing marks its own turn by id (see `markTurnStage`), so an
 * ambient line heard meanwhile can no longer take its "spoken" row.
 */
export function beginVoiceTurn(now = Date.now()): number {
  if (current) {
    last = current;
    recordNew(current);
  }
  current = { id: nextId++, startedAt: now, rows: [] };
  recent.push(current);
  if (recent.length > RECENT_TURNS) recent.shift();
  return current.id as number;
}

/** The id of the turn being traced now, or null before the first transcript. */
export function currentVoiceTurnId(): number | null {
  return current?.id ?? null;
}

/** Called with the turn id each time a turn is routed to FRIDAY (routed ✓). Returns the unsubscribe. */
export function onTurnRouted(listener: (turnId: number) => void): () => void {
  routedListeners.add(listener);
  return () => routedListeners.delete(listener);
}

export function markTurnStage(
  stage: TurnStage,
  ok: boolean,
  reason = "",
  detail = "",
  now = Date.now(),
  turnId: number | null = null,
): void {
  // A mark for a named turn lands on that turn only; one that has left the recent ring is dropped, never moved.
  const target = turnId === null ? current : (recent.find((turn) => turn.id === turnId) ?? null);
  if (turnId !== null && !target) return;
  // Only a routed turn can be spoken. A Speak test, a status line, or a repeat prompt must not mark an older,
  // unanswered turn as spoken.
  if (stage === "spoken" && !target?.rows.some((row) => row.stage === "routed" && row.ok)) {
    return;
  }
  if (!target) beginVoiceTurn(now);
  const turn = (target ?? current) as VoiceTurn;
  const existing = turn.rows.findIndex((row) => row.stage === stage);
  const row: TurnStageRow = { stage, at: now, ok, reason: ok ? "" : reason, detail };
  if (existing >= 0) {
    // A stage that already failed keeps its reason: the later retry must not hide it. A stage that already went
    // through keeps its first time (the first sound of a reply, not its last clause).
    if (!turn.rows[existing]?.ok && ok) return;
    if (turn.rows[existing]?.ok && ok && stage === "spoken") return;
    turn.rows[existing] = row;
  } else {
    turn.rows.push(row);
  }
  // The turn is measured the moment it is first heard back: its first sound is its "spoken" time.
  if (stage === "spoken" && ok) recordNew(turn);
  if (stage === "routed" && ok && typeof turn.id === "number") {
    for (const listener of routedListeners) listener(turn.id);
  }
}

export function voiceTurn(): VoiceTurn | null {
  return current ?? last;
}

export function resetVoiceTurns(): void {
  current = null;
  last = null;
  recent.length = 0;
}

/** The first stage that failed, or the first one that never ran after a transcript. */
export function whereItStopped(
  turn: VoiceTurn | null,
): { stage: TurnStage; reason: string } | null {
  if (!turn) return null;
  for (const stage of TURN_STAGES) {
    const row = turn.rows.find((item) => item.stage === stage);
    if (!row) return { stage, reason: "never reached" };
    if (!row.ok) return { stage, reason: row.reason || "failed" };
  }
  return null;
}

export function turnTraceLine(turn: VoiceTurn | null): string {
  if (!turn || !turn.rows.length) return "no turn yet";
  const parts = TURN_STAGES.map((stage) => {
    const row = turn.rows.find((item) => item.stage === stage);
    if (!row) return `${stage} –`;
    const at = `+${Math.max(0, row.at - turn.startedAt)}ms`;
    if (!row.ok) return `${stage} ✗ ${at} (${row.reason || "failed"})`;
    return `${stage} ✓ ${at}${row.detail ? ` (${row.detail})` : ""}`;
  });
  return parts.join(" → ");
}
