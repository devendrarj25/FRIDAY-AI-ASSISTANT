/**
 * FRIDAY · memory capture
 *
 * The write path after a turn. The owner's words are first kept as ONE episode (so every fact can be traced to the
 * sentence it came from), then read for candidate facts (brain/memory-extract.ts), and each candidate goes through the
 * write gate (brain/memory-policy.ts `gateWrite`): stored through admission, offered to the owner as a proposal
 * ("main yeh yaad rakhun?"), or refused with a reason. Nothing here makes a second store: rows go through
 * `admitMemory` and the engine's one `remember`.
 *
 * The rule pass is synchronous, so a plain statement is stored before the turn is closed. The optional local model
 * runs afterwards, on the same pending-work footing as the other background learners, and only adds what the rules
 * missed.
 */

import { modelById } from "../model-catalog";
import { askFriday, canAsk } from "../ask";
import { governance } from "../self/governance";
import { contentFingerprint, memory } from "../self/memory-engine";
import { primeMemoryVault, memoryVaultReady } from "../self/memory-vault";
import { shouldRememberChats, shouldStayOffRecord } from "../settings-runtime";
import { commitmentBook } from "./commitments";
import { admitMemory } from "./memory-fabric";
import { peopleMemory } from "./people-memory";
import {
  asLocalCompleter,
  extractCandidates,
  extractRuleCandidates,
  type LocalCompleter,
  type MemoryCandidate,
} from "./memory-extract";
import { gateWrite, looksSensitive, type WriteGateState } from "./memory-policy";

export type CaptureInput = {
  /** The owner's own words for this turn. */
  prompt: string;
  taskId: string;
  /** The turn read a page, a file, the screen, a mail or a tool: a guess from it is never kept. */
  tainted?: boolean;
  now?: number;
};

export type CaptureReport = {
  episodeId: string | null;
  stored: number;
  asked: number;
  refused: number;
  duplicates: number;
  reasons: string[];
};

const emptyReport = (): CaptureReport => ({
  episodeId: null,
  stored: 0,
  asked: 0,
  refused: 0,
  duplicates: 0,
  reasons: [],
});

/** The proposal id of an ask: the same fact asked twice is one proposal. */
export const memoryWriteProposalId = (text: string): string =>
  `memory-write:${contentFingerprint(text)}`;
const askId = (candidate: MemoryCandidate) => memoryWriteProposalId(candidate.text);

function admitCandidate(
  candidate: MemoryCandidate,
  tier: ReturnType<typeof gateWrite>["tier"],
  episodeId: string | null,
  confirmed: boolean,
) {
  return admitMemory({
    title: candidate.title,
    text: candidate.text,
    // What the owner said himself is the owner's; a model's guess is not.
    source: candidate.via === "local-model" ? "chat" : "user",
    tier,
    kind: candidate.kind,
    verified: candidate.explicit || confirmed,
    inferred: candidate.inferred,
    explicit: candidate.explicit || confirmed,
    // A plain statement is the owner's word: it replaces an older fact on the same subject. A guess never does.
    ownerSaid: !candidate.inferred,
    sensitivity: candidate.sensitivity,
    subject: candidate.subject,
    predicate: candidate.predicate,
    object: candidate.object,
    importance: candidate.importance,
    ...(candidate.validUntil !== undefined ? { validUntil: candidate.validUntil } : {}),
    tags: ["extracted", "user-profile", ...(candidate.polarity === "negative" ? ["negative"] : [])],
    ...(episodeId ? { relatedIds: [episodeId] } : {}),
    ...(candidate.explicit || confirmed ? { reteach: true } : {}),
  });
}

/** Files a candidate as a proposal the owner can approve; approving writes it. */
function propose(
  candidate: MemoryCandidate,
  tier: ReturnType<typeof gateWrite>["tier"],
  episodeId: string | null,
) {
  const id = askId(candidate);
  if (governance.get(id)) return;
  void governance
    .submit({
      id,
      kind: "research",
      title: `Remember: ${candidate.title}`.slice(0, 100),
      rationale: `Main yeh yaad rakhun? "${candidate.text.slice(0, 160)}"${
        candidate.sensitivity === "sensitive" ? " (private: kept sealed on this PC)" : ""
      }`,
      // Risky on purpose: only Full autonomy passes a memory write without the owner's yes.
      risk: "risky",
      evidence: [
        `said on ${candidate.via === "rule" ? "this turn" : "this turn, read by the local model"}`,
      ],
      dryRun: async () => ({ ok: true, detail: "one memory row will be written" }),
      apply: async () => {
        await primeMemoryVault();
        const done = admitCandidate(candidate, tier, episodeId, true);
        return { ok: Boolean(done.item), detail: done.item ? "memory written" : done.reason };
      },
    })
    .catch(() => undefined);
}

function settleCandidates(
  candidates: MemoryCandidate[],
  input: CaptureInput,
  gate: WriteGateState,
  report: CaptureReport,
): void {
  for (const candidate of candidates) {
    const verdict = gateWrite(candidate, {
      ...gate,
      tainted: Boolean(input.tainted) && candidate.inferred,
      vaultReady: memoryVaultReady(),
    });
    if (verdict.action === "refuse") {
      report.refused += 1;
      report.reasons.push(verdict.reason);
      continue;
    }
    if (!report.episodeId) report.episodeId = writeEpisode(input, candidate);
    if (verdict.action === "ask") {
      report.asked += 1;
      propose(candidate, verdict.tier, report.episodeId);
      continue;
    }
    const done = admitCandidate(candidate, verdict.tier, report.episodeId, false);
    if (done.duplicate) report.duplicates += 1;
    else if (done.stored) report.stored += 1;
    else {
      report.refused += 1;
      report.reasons.push(done.reason);
    }
  }
}

/**
 * The sentence a fact came from, kept as one episodic row so the fact is traceable: sealed when the fact is private,
 * never written for credential-like text. Returns the row id, or null when nothing was written.
 */
export function recordEpisode(input: {
  text: string;
  context: string;
  sealed?: boolean;
  /** The owner said it again on purpose: lifts the refusal of a sentence he forgot. */
  reteach?: boolean;
}): string | null {
  const text = input.text.trim().slice(0, 600);
  if (!text || looksSensitive(text)) return null;
  if (input.sealed && !memoryVaultReady()) return null;
  const row = memory.remember({
    tier: "episodic",
    kind: "episodic",
    title: `Said — ${text.slice(0, 60)}`,
    text,
    source: "chat",
    // About the owner, so "forget everything about me" removes the episode with the facts read from it.
    tags: ["episode", "chat", "user-profile"],
    context: input.context,
    confidence: 0.5,
    ...(input.reteach ? { reteach: true } : {}),
    ...(input.sealed ? { rowSensitivity: "sensitive" as const } : {}),
  });
  return row.id === "withheld" ? null : row.id;
}

const writeEpisode = (input: CaptureInput, candidate: MemoryCandidate): string | null =>
  recordEpisode({
    text: input.prompt,
    context: `turn:${input.taskId}`,
    sealed: candidate.sensitivity === "sensitive",
  });

/**
 * What the owner's own words say about him and what he asked to be reminded of: goals, habits, people and the names he
 * likes (people-memory), a reminder with its time (commitments), and "ho gaya" closing one. Off the record writes
 * nothing; with conversation memory paused only the reminders (a service he asked for) are kept.
 */
export function captureOwnerCard(input: CaptureInput, gate: WriteGateState = {}): void {
  const prompt = String(input.prompt || "");
  if (!prompt.trim() || (gate.incognito ?? shouldStayOffRecord())) return;
  const now = input.now ?? Date.now();
  try {
    if (gate.rememberChats ?? shouldRememberChats())
      peopleMemory().noteUtterance(prompt, `turn:${input.taskId}`);
    const book = commitmentBook();
    book.closeFromUtterance(prompt, now);
    book.captureFromUtterance(prompt, now);
  } catch {
    /* the owner card never breaks a turn */
  }
}

/**
 * The rule pass for one finished turn. Never throws, never blocks: the caller wraps it like the other learners.
 * `gate` overrides Settings for a test or a one-off caller.
 */
export function captureTurnMemory(input: CaptureInput, gate: WriteGateState = {}): CaptureReport {
  const report = emptyReport();
  const prompt = String(input.prompt || "");
  if (!prompt.trim()) return report;
  captureOwnerCard(input, gate);
  const candidates = extractRuleCandidates({
    text: prompt,
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  settleCandidates(candidates, input, gate, report);
  return report;
}

/** A local engine for the optional second pass, or null. Chosen from the models installed on this PC; never a cloud one. */
export async function localCompleter(): Promise<LocalCompleter | null> {
  try {
    if (!canAsk()) return null;
    const { models } = await import("../models-engine");
    const snapshot = models.getSnapshot();
    // Only a local engine installed on this PC: a cloud row can also read as installed, and a private sentence must
    // never leave the machine for extraction.
    const id = snapshot.active.find(
      (candidate) =>
        modelById.get(candidate)?.kind === "local" && Boolean(snapshot.installed[candidate]),
    );
    if (!id) return null;
    return asLocalCompleter((prompt) =>
      askFriday(prompt, {
        modelIds: [id],
        // A failed local engine must not fall back to a cloud candidate: the sentence is private.
        routeMode: "local-only",
        ephemeral: true,
        timeoutMs: 25_000,
        maxTokens: 400,
      }),
    );
  } catch {
    return null;
  }
}

const MODEL_PASS_GAP_MS = 30_000;
let lastModelPassAt = 0;

/** Test seam: forget when the local model last ran. */
export const resetCaptureClock = (): void => {
  lastModelPassAt = 0;
};

/**
 * The second pass: the local model reads the turn and adds facts the rules missed. It runs at most once per half
 * minute, never on credential-like text, and what it finds is a guess (`inferred`), so the gate asks or refuses
 * exactly as for any other guess. Resolves with what it did; a failure is counted and changes nothing.
 */
export async function captureWithLocalModel(
  input: CaptureInput,
  options: { complete?: LocalCompleter | null; now?: number } = {},
  gate: WriteGateState = {},
): Promise<CaptureReport> {
  const report = emptyReport();
  const now = options.now ?? Date.now();
  if (now - lastModelPassAt < MODEL_PASS_GAP_MS) return report;
  const complete = options.complete === undefined ? await localCompleter() : options.complete;
  if (!complete) return report;
  lastModelPassAt = now;
  const found = (await extractCandidates({ text: input.prompt, now }, { complete })).filter(
    (candidate) => candidate.via === "local-model",
  );
  settleCandidates(found, input, gate, report);
  return report;
}
