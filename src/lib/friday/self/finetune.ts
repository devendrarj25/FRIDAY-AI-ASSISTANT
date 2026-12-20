/**
 * FRIDAY · local self-improvement by fine-tuning
 *
 * The experience store is the training data: verified successes, the way she
 * actually solved them. From that, FRIDAY can train a LoRA/QLoRA adapter for
 * one of her LOCAL models — entirely on this PC, never uploaded anywhere — and
 * keep every adapter version so an older one can be re-activated if a newer
 * one turns out worse.
 *
 * Training is never automatic: it goes through the same governance gate as any
 * other self-change, so the owner approves each run before a single step runs.
 */

import { governance } from "./governance";
import { experiences, type Experience } from "./task-ledger";

export type FinetuneRun = {
  id: string;
  base: string;
  examples: number;
  startedAt: number;
  endedAt: number | null;
  state: "running" | "done" | "failed";
  progress: number;
  detail: string;
  output: string;
  loss: number | null;
  error: string | null;
  /** Which trainer backend ran, and who chose it (default, owner or auto). */
  trainer?: string;
  trainerChosenBy?: "default" | "owner" | "auto";
  /** How the run ended once it was scored: active, rejected (deleted) or candidate (kept, not activated). */
  outcome?: "active" | "rejected" | "candidate";
  settle?: string;
  secondsPerStep?: number;
};

export type FinetuneAdapter = {
  id: string;
  dir: string;
  base: string | null;
  examples: number | null;
  loss: number | null;
  finishedAt: number | null;
  active: boolean;
};

/**
 * The best fine-tune of each kind THIS PC can run, at its highest level (electron/finetune.cjs finetunePlan): measured
 * from its video memory, memory and card at run time, never a fixed size. `chat.base` is the PC's own chat model that
 * fits (null when none was recorded or none fits; `chat.reason` says why).
 */
export type FinetunePlan = {
  chat: {
    backend: string | null;
    device: "cuda" | "cpu";
    adapterType: AdapterType;
    maxParamsB: number;
    ceiling: string;
    base: string | null;
    baseParamsB: number | null;
    baseTag: string | null;
    rank: number;
    batchSize: number;
    gradientAccumulation: number;
    maxLength: number;
    reason: string;
  };
  embed: { device: "cuda" | "cpu"; batchSize: number };
  voice: { device: "cuda" | "cpu"; batchSize: number; rank: number };
};

export type FinetuneReadiness = {
  ready: boolean;
  python: string | null;
  missing: string[];
  quantised?: boolean;
  detail: string;
  /** This PC's plan; absent outside the desktop app or when the PC could not be read. */
  plan?: FinetunePlan;
};

export type FinetuneState = { runs: FinetuneRun[]; activeAdapter: string | null; busy: boolean };

export type TrainingExample = { prompt: string; response: string };

/** Who wrote a piece of text, or what content sat in the context that produced it. */
export type RowProvenance = {
  /** Who wrote the prompt. Only "owner" may train. */
  promptAuthor: string;
  /** Untrusted content in the context (tool, web, screen, mcp, file, email...). Must be an empty array to train; missing = unknown = dropped. */
  contextKinds: string[] | undefined;
  /** What produced the reply. Only a local model may train unless outputMayTrain is true. */
  responseModel?: "local" | "cloud" | "unknown";
  /** NEW field: a cloud or unknown output trains only when this is exactly true. Missing = false. */
  outputMayTrain?: boolean;
  /** Set on a row that came from another model: it trains only when that provider's terms say mayTrain. */
  teacherProvider?: string;
};

/** A candidate training row with its provenance tag and the data class the owner would have to accept. */
export type TrainingRow = TrainingExample & {
  dataClass: string;
  provenance: RowProvenance;
  /** A row written by another model (a teacher), not by the owner's own runs. */
  synthetic?: boolean;
};

/** The ONE kernel privacy classifier call path, injected (no classifier lives here). */
export type PrivacyClassify = (text: string) => { level: string } | Promise<{ level: string }>;

export type DropReason =
  | "class-not-accepted"
  | "not-owner-authored"
  | "untrusted-context"
  | "output-not-allowed"
  | "terms-not-allowed"
  | "sensitive"
  | "classifier-failed"
  | "empty";

export type RowSelection = {
  kept: TrainingExample[];
  /** The same rows with their tags, for the main process to re-check. */
  rows: TrainingRow[];
  dropped: { reason: DropReason; count: number }[];
};

type Bridge = {
  finetuneState?: () => Promise<FinetuneState>;
  finetuneProbe?: () => Promise<FinetuneReadiness>;
  finetuneStart?: (job: {
    base: string;
    /** Tagged rows: the main process re-runs the row rule on them and drops what fails. */
    examples: TrainingRow[];
    /** Preference rows (DPO/KTO); the main process re-runs the same row rule on them. */
    preferences?: PreferenceRow[];
    /** sft (default), or dpo, orpo, kto on `preferences` only. Absent means sft. */
    method?: TrainingMethod;
    classesAccepted?: string[];
    epochs?: number;
    rank?: number;
    learningRate?: number;
    quantised?: boolean;
    trainer?: string;
    adapterType?: AdapterType;
    baseSha256?: string;
    baseParamsB?: number;
    skill?: AdapterSkill;
    heldOut?: TrainingRow[];
    adaptersEnabled?: boolean;
  }) => Promise<{ ok: boolean; run?: FinetuneRun; error?: string; missing?: string[] }>;
  finetuneStartEmbed?: (
    job: EmbedJob,
  ) => Promise<{ ok: boolean; run?: FinetuneRun; error?: string }>;
  finetuneCancel?: () => Promise<{ ok: boolean; error?: string }>;
  finetuneAdapters?: () => Promise<{
    ok: boolean;
    adapters: FinetuneAdapter[];
    activeAdapter: string | null;
  }>;
  finetuneActivate?: (
    id: string | null,
  ) => Promise<{ ok: boolean; activeAdapter?: string | null; error?: string }>;
  finetuneRemove?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onFinetuneRun?: (fn: (run: FinetuneRun) => void) => () => void;
  onFinetuneActive?: (fn: (payload: { activeAdapter: string | null }) => void) => () => void;
  onFinetuneDue?: (fn: (payload: FinetuneDue) => void) => () => void;
};

/**
 * One recall pair for the memory embedder (`kernel/finetune_embed.py`, sentence-transformers
 * (anchor, positive[, negative]) triplets): the query the owner searched, the owner-written note he marked as the
 * right answer, and optionally a note he marked as wrong. The tags are re-checked by the main process.
 */
export type RecallPair = {
  id: string;
  query: string;
  positive: string;
  negative?: string;
  dataClass: string;
  provenance: RowProvenance;
};

/** What `finetune:startEmbed` takes. Nothing activates by itself; brain.learn.embedder is the owner's switch. */
export type EmbedJob = {
  base: string;
  pairs: RecallPair[];
  heldOut?: RecallPair[];
  classesAccepted?: string[];
  adaptersEnabled?: boolean;
  epochs?: number;
  learningRate?: number;
  batchSize?: number;
  k?: number;
  seed?: number;
};

/** The main process says the night schedule is open. It proposes; it never starts a run. */
export type FinetuneDue = { at: number; autonomy: string };

const bridge = (): Bridge | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as Bridge | undefined);

export const finetuneAvailable = () => Boolean(bridge()?.finetuneStart);

const NO_DESKTOP = "Local training runs in the installed FRIDAY desktop app.";

export const finetuneProbe = (): Promise<FinetuneReadiness> =>
  bridge()?.finetuneProbe?.() ??
  Promise.resolve({ ready: false, python: null, missing: [], detail: NO_DESKTOP });

export const finetuneState = (): Promise<FinetuneState> =>
  bridge()?.finetuneState?.() ?? Promise.resolve({ runs: [], activeAdapter: null, busy: false });

export const finetuneAdapters = () =>
  bridge()?.finetuneAdapters?.() ??
  Promise.resolve({ ok: false, adapters: [] as FinetuneAdapter[], activeAdapter: null });

/** Tune the memory embedder on vetted recall pairs, on this PC. The main process vets every pair again. */
export const startEmbedFinetune = (job: EmbedJob) =>
  bridge()?.finetuneStartEmbed?.(job) ?? Promise.resolve({ ok: false, error: NO_DESKTOP });

export const cancelFinetune = () =>
  bridge()?.finetuneCancel?.() ?? Promise.resolve({ ok: false, error: NO_DESKTOP });

export const removeAdapter = (id: string) =>
  bridge()?.finetuneRemove?.(id) ?? Promise.resolve({ ok: false, error: NO_DESKTOP });

export const onFinetuneRun = (fn: (run: FinetuneRun) => void) => bridge()?.onFinetuneRun?.(fn);

/** The adapter switched (from this window or another). */
export const onFinetuneActive = (fn: (payload: { activeAdapter: string | null }) => void) =>
  bridge()?.onFinetuneActive?.(fn);

/** The night schedule opened (electron/finetune.cjs scheduleTick). The page answers by proposing, through governance. */
export const onFinetuneDue = (fn: (payload: FinetuneDue) => void) => bridge()?.onFinetuneDue?.(fn);

/** Minimum verified examples before training is worth doing at all. */
export const MIN_EXAMPLES = 8;

/**
 * Turn verified successes into prompt/response pairs.
 *
 * Only experiences that were both successful AND verified become training
 * data — an unchecked "seemed fine" is history, not a lesson. Owner
 * corrections are excluded outright, so FRIDAY never trains on her mistakes.
 */
export function buildTrainingSet(
  source: Experience[] = experiences.successes(300),
): TrainingExample[] {
  const seen = new Set<string>();
  const rows: TrainingExample[] = [];
  for (const item of source) {
    if (!item.success || !item.verified) continue;
    const prompt = item.attempted?.trim() || item.title?.trim();
    if (!prompt) continue;
    const response = [
      item.detail?.trim(),
      item.tools?.length ? `Tools used: ${item.tools.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!response) continue;
    const key = `${prompt}::${response}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ prompt, response });
  }
  return rows;
}

/** Held-out share of the rows (D12). */
export const HELD_OUT_FRACTION = 0.15;

const HELD_OUT_SEED = "friday-heldout-v1";

/** The levels the kernel privacy classifier can answer with; anything else is a failed classification. */
const PRIVACY_LEVELS = ["sensitive", "private", "internal", "public"];

/**
 * Keep only rows that may train: a data class the owner accepted, a prompt the
 * owner wrote, a context with NO tool/web/screen/MCP content (untrusted input is
 * data, never training), a reply from a local model (cloud output needs
 * outputMayTrain === true), and nothing the kernel privacy classifier calls
 * SENSITIVE (secret-looking text included). A missing classifier or a classifier
 * that throws or answers without a known level drops the row: the rails fail closed.
 * The main process (electron/finetune.cjs) runs this same rule again on what the renderer sends,
 * so this is the early check, not the authority; a test pins the two equal.
 */
export async function selectTrainingRows(
  rows: TrainingRow[],
  options: {
    classesAccepted: string[];
    classify?: PrivacyClassify;
    /** The owner's stored terms per provider. A teacher row trains only when its provider says mayTrain === true. */
    providerTerms?: Record<string, { mayTrain?: boolean }>;
  },
): Promise<RowSelection> {
  const accepted = new Set(options.classesAccepted);
  const counts = new Map<DropReason, number>();
  const drop = (reason: DropReason) => counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const kept: TrainingExample[] = [];
  const keptRows: TrainingRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const prompt = String(row?.prompt ?? "").trim();
    const response = String(row?.response ?? "").trim();
    if (!prompt || !response) {
      drop("empty");
      continue;
    }
    if (!accepted.has(row.dataClass)) {
      drop("class-not-accepted");
      continue;
    }
    const source = row.provenance;
    if (source?.promptAuthor !== "owner") {
      drop("not-owner-authored");
      continue;
    }
    if (!Array.isArray(source.contextKinds) || source.contextKinds.length > 0) {
      drop("untrusted-context");
      continue;
    }
    if (source.responseModel !== "local" && source.outputMayTrain !== true) {
      drop("output-not-allowed");
      continue;
    }
    if (row.synthetic === true || source.teacherProvider !== undefined) {
      if (options.providerTerms?.[String(source.teacherProvider)]?.mayTrain !== true) {
        drop("terms-not-allowed");
        continue;
      }
    }
    let level: string;
    try {
      if (!options.classify) throw new Error("no classifier");
      level = String((await options.classify(`${prompt}\n${response}`))?.level);
      if (!PRIVACY_LEVELS.includes(level)) throw new Error("unknown level");
    } catch {
      drop("classifier-failed");
      continue;
    }
    if (level === "sensitive") {
      drop("sensitive");
      continue;
    }
    const key = `${prompt}::${response}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ prompt, response });
    keptRows.push({ ...row, prompt, response });
  }
  return {
    kept,
    rows: keptRows,
    dropped: [...counts].map(([reason, count]) => ({ reason, count })),
  };
}

function seededOrder(length: number, seed: string): number[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** Deterministic split: the same rows and seed always give the same held-out set. Each part keeps input order. */
export function splitHeldOut<T>(
  rows: T[],
  fraction: number = HELD_OUT_FRACTION,
  seed: string = HELD_OUT_SEED,
): { train: T[]; heldOut: T[] } {
  const share = Number.isFinite(fraction)
    ? Math.min(Math.max(fraction, 0), 0.5)
    : HELD_OUT_FRACTION;
  const want = rows.length < 2 ? 0 : Math.max(1, Math.round(rows.length * share));
  const heldIdx = new Set(seededOrder(rows.length, seed).slice(0, want));
  return {
    train: rows.filter((_, i) => !heldIdx.has(i)),
    heldOut: rows.filter((_, i) => heldIdx.has(i)),
  };
}

export type TrainingGateInput = {
  /** brain.learn.adapters: the owner opted in. Missing = off. */
  enabled?: boolean | undefined;
  idle?: boolean | undefined;
  onAc?: boolean | undefined;
  inVoiceTurn?: boolean | undefined;
  /** The governor reports room for a background job. The run itself takes the real lease in electron/finetune.cjs and gives it back when it ends. */
  leaseGranted?: boolean | undefined;
};

/** Training runs only when opted in, idle, on AC power, outside a voice turn, under a lease. Unknown = blocked. */
export function trainingGate(input: TrainingGateInput): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.enabled !== true) reasons.push("on-device learning is off");
  if (input.idle !== true) reasons.push("the PC is not idle");
  if (input.onAc !== true) reasons.push("not on AC power");
  if (input.inVoiceTurn !== false) reasons.push("a voice turn may be running");
  if (input.leaseGranted !== true) reasons.push("no governor lease");
  return { allowed: reasons.length === 0, reasons };
}

export const ADAPTER_SCORE_KEYS = ["heldout", "safety", "toolcall", "language"] as const;
export type AdapterScores = Record<(typeof ADAPTER_SCORE_KEYS)[number], number>;

/**
 * Keep a new adapter only if held-out, safety, tool-call and language scores did
 * not drop against the base. Anything missing or not a number counts as a drop,
 * so a gate that measured nothing discards the adapter (automatic rollback).
 */
export function acceptAdapter(
  before: Partial<AdapterScores> | null | undefined,
  after: Partial<AdapterScores> | null | undefined,
): { accept: boolean; dropped: string[] } {
  const dropped = ADAPTER_SCORE_KEYS.filter((key) => {
    const a = before?.[key];
    const b = after?.[key];
    if (
      typeof a !== "number" ||
      typeof b !== "number" ||
      !Number.isFinite(a) ||
      !Number.isFinite(b)
    )
      return true;
    return b < a;
  });
  return { accept: dropped.length === 0, dropped };
}

/**
 * Propose ONE training run and, if the owner approves, actually train.
 *
 * Nothing starts unless the owner opted in (brain.learn.adapters), the gate is
 * open and provenance-tagged rows survive selection. The governance item carries
 * the real numbers so the approval is informed, and the run itself is local-only.
 */
export async function proposeFinetune(options: {
  /** The base to train. Unset: this PC's own chat model that fits (FinetunePlan chat.base). */
  base?: string;
  epochs?: number;
  rank?: number;
  learningRate?: number;
  quantised?: boolean;
  /** brain.learn.trainer: "friday-own" (default), a backend id, or "auto". Never chosen silently. */
  trainer?: string;
  adapterType?: AdapterType;
  /** SHA-256 of the base model file. Without it a finished adapter stays a candidate and is never activated. */
  baseSha256?: string;
  baseParamsB?: number;
  skill?: AdapterSkill;
  /** brain.learn.adapters. Default false. */
  adaptersEnabled?: boolean;
  gate?: Omit<TrainingGateInput, "enabled">;
  rows?: TrainingRow[];
  preferences?: PreferenceRow[];
  /**
   * The training method. Default (absent) is sft: nothing preference-based runs unless the caller asks for dpo, orpo or
   * kto by name. Those three train on `preferences` (the owner's own edits and thumbs) and need MIN_EXAMPLES of them.
   */
  method?: TrainingMethod;
  classesAccepted?: string[];
  classify?: PrivacyClassify;
}): Promise<{ started: boolean; reason?: string; run?: FinetuneRun }> {
  if (!finetuneAvailable()) return { started: false, reason: NO_DESKTOP };
  if (options.adaptersEnabled !== true) {
    return {
      started: false,
      reason: "On-device learning is off. Turn it on in Settings first; nothing trains by default.",
    };
  }
  const gate = trainingGate({ ...options.gate, enabled: true });
  if (!gate.allowed) {
    return { started: false, reason: `Training waits: ${gate.reasons.join(", ")}.` };
  }

  const readiness = await finetuneProbe();
  if (!readiness.ready) return { started: false, reason: readiness.detail };
  const planned = readiness.plan?.chat;
  const base = options.base || planned?.base || "";
  if (!base) {
    return {
      started: false,
      reason: `No base model is chosen, and ${planned?.reason ?? "this PC has no plan yet"}.`,
    };
  }
  const baseParamsB =
    options.baseParamsB ??
    (base === planned?.base && planned.baseParamsB ? planned.baseParamsB : undefined);

  const selection = await selectTrainingRows(options.rows ?? [], {
    classesAccepted: options.classesAccepted ?? [],
    ...(options.classify ? { classify: options.classify } : {}),
  });
  const { train: examples, heldOut } = splitHeldOut(selection.rows);
  const method = options.method ?? "sft";
  if (method !== "sft") {
    const wanted = (options.preferences ?? []).filter(
      (row) => method === "kto" || row.kind === "dpo",
    );
    if (wanted.length < MIN_EXAMPLES) {
      return {
        started: false,
        reason: `Only ${wanted.length} of your own feedback pair(s) so far — ${method} needs at least ${MIN_EXAMPLES} (your edits and thumbs).`,
      };
    }
  } else if (examples.length < MIN_EXAMPLES) {
    return {
      started: false,
      reason: `Only ${examples.length} safe example(s) so far — I need at least ${MIN_EXAMPLES} before training is worth it.`,
    };
  }

  const holder: { run: FinetuneRun | undefined; error: string | undefined } = {
    run: undefined,
    error: undefined,
  };
  const item = await governance.submit({
    kind: "self-upgrade",
    title: `Train a local adapter for ${base}`,
    rationale:
      method === "sft"
        ? `${examples.length} verified successes become a LoRA${readiness.quantised ? "/QLoRA" : ""} adapter for ${base}, with ${heldOut.length} held out to check it. Everything runs on this PC — no data leaves the machine — and the current model stays available to switch back to.`
        : `Your own edits and thumbs (${options.preferences?.length ?? 0} rows) become a ${method.toUpperCase()} LoRA adapter for ${base}. It must pass the same checks as any adapter before it is used. Everything runs on this PC — no data leaves the machine — and the current model stays available to switch back to.`,
    risk: "review",
    evidence: [
      `base:${base}`,
      `examples:${examples.length}`,
      `heldout:${heldOut.length}`,
      ...(method === "sft" ? [] : [`method:${method}`]),
      ...((options.preferences?.length ?? 0) > 0
        ? [`preferences:${options.preferences?.length}`]
        : []),
      ...selection.dropped.map((d) => `dropped:${d.reason}:${d.count}`),
      readiness.quantised ? "mode:qlora-4bit" : "mode:lora",
      `python:${readiness.python ?? "unknown"}`,
    ],
    apply: async () => {
      const result = await bridge()!.finetuneStart!({
        base,
        examples,
        heldOut,
        ...((options.preferences?.length ?? 0) > 0 ? { preferences: options.preferences } : {}),
        ...(method === "sft" ? {} : { method }),
        classesAccepted: options.classesAccepted ?? [],
        adaptersEnabled: true,
        ...(options.epochs ? { epochs: options.epochs } : {}),
        ...(options.rank ? { rank: options.rank } : {}),
        ...(options.learningRate ? { learningRate: options.learningRate } : {}),
        ...(options.quantised === undefined ? {} : { quantised: options.quantised }),
        ...(options.trainer ? { trainer: options.trainer } : {}),
        ...(options.adapterType ? { adapterType: options.adapterType } : {}),
        ...(options.baseSha256 ? { baseSha256: options.baseSha256 } : {}),
        ...(baseParamsB ? { baseParamsB } : {}),
        ...(options.skill ? { skill: options.skill } : {}),
      });
      holder.run = result.run;
      holder.error = result.error;
      return {
        ok: Boolean(result.ok),
        detail: result.ok
          ? `training started (${examples.length} examples)`
          : (result.error ?? "the trainer could not start"),
      };
    },
  });

  if (item.stage === "rejected") {
    return { started: false, reason: "You did not approve the training run, so nothing ran." };
  }
  if (item.stage !== "completed" || !holder.run) {
    return {
      started: false,
      reason: holder.error ?? item.error ?? "The training run did not start.",
    };
  }
  return { started: true, run: holder.run };
}

/**
 * Switch FRIDAY to a trained adapter — or back to the plain base model by
 * passing null. This is the rollback path: every version stays on disk.
 */
export const activateAdapter = (id: string | null) =>
  bridge()?.finetuneActivate?.(id) ?? Promise.resolve({ ok: false, error: NO_DESKTOP });

/* ------------------------------------------------------------------ data schemas (the loop's rows and records) */

export const TRAINING_METHODS = ["sft", "dpo", "orpo", "kto"] as const;
export type TrainingMethod = (typeof TRAINING_METHODS)[number];
export const ADAPTER_TYPES = ["lora", "qlora", "dora", "rslora", "pissa"] as const;
export type AdapterType = (typeof ADAPTER_TYPES)[number];
export const ADAPTER_SKILLS = ["tool-use", "chat", "owner-prefs", "memory-recall"] as const;
export type AdapterSkill = (typeof ADAPTER_SKILLS)[number];
export const FEEDBACK_KINDS = ["up", "down", "edit"] as const;
export type Feedback = (typeof FEEDBACK_KINDS)[number];

/** What the owner said about a reply, plus the skill the row teaches. Added to an experience record. */
export type ExperienceRowExtras = {
  feedback?: Feedback;
  /** The owner's own corrected text, for feedback "edit". */
  editedText?: string;
  skill: AdapterSkill;
  /** True for a row written by another model. */
  synthetic?: boolean;
};

/** Read the extras from a stored record. Unknown values fall back to the safe default (no feedback, "chat"). */
export function normaliseExperienceExtras(raw: unknown): ExperienceRowExtras {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const feedback = FEEDBACK_KINDS.find((k) => k === src["feedback"]);
  const skill = ADAPTER_SKILLS.find((k) => k === src["skill"]) ?? "chat";
  const edited = typeof src["editedText"] === "string" ? src["editedText"].trim() : "";
  return {
    ...(feedback ? { feedback } : {}),
    ...(feedback === "edit" && edited ? { editedText: edited } : {}),
    skill,
    ...(src["synthetic"] === true ? { synthetic: true } : {}),
  };
}

/** A preference pair or a thumbs label. It follows the same row rule as an SFT row (chosen text) and its own privacy check (rejected text). */
export type PreferenceRow = {
  id: string;
  prompt: string;
  chosen: string;
  rejected: string;
  kind: "dpo" | "kto";
  label?: "desirable" | "undesirable";
  weight: number;
  provenance: RowProvenance;
  dataClass?: string;
  synthetic?: boolean;
  createdAt: number;
};

export function normalisePreferenceRow(raw: unknown): PreferenceRow | null {
  const r = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!r) return null;
  const prompt = typeof r["prompt"] === "string" ? r["prompt"].trim() : "";
  const chosen = typeof r["chosen"] === "string" ? r["chosen"].trim() : "";
  const rejected = typeof r["rejected"] === "string" ? r["rejected"].trim() : "";
  const kind = r["kind"] === "dpo" || r["kind"] === "kto" ? r["kind"] : null;
  const provenance = r["provenance"] as RowProvenance | undefined;
  if (!prompt || !chosen || !kind || !provenance || typeof provenance !== "object") return null;
  if (kind === "dpo" && !rejected) return null;
  const weight = Number(r["weight"]);
  return {
    id: typeof r["id"] === "string" && r["id"] ? r["id"] : `pref-${prompt.length}-${chosen.length}`,
    prompt,
    chosen,
    rejected,
    kind,
    ...(r["label"] === "desirable" || r["label"] === "undesirable" ? { label: r["label"] } : {}),
    weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
    provenance,
    ...(typeof r["dataClass"] === "string" ? { dataClass: r["dataClass"] } : {}),
    ...(r["synthetic"] === true ? { synthetic: true } : {}),
    createdAt: Number.isFinite(Number(r["createdAt"])) ? Number(r["createdAt"]) : 0,
  };
}

export type AdapterStatus = "candidate" | "active" | "rejected" | "retired";

export type AdapterManifest = {
  id: string;
  skill: AdapterSkill;
  baseSha256: string | null;
  rank: number | null;
  rowCounts: Record<string, number>;
  droppedByReason: { reason: string; count: number }[];
  scoresBefore: AdapterScores | null;
  scoresAfter: AdapterScores | null;
  evalSuiteSha256: string | null;
  trainer: string;
  trainerVersion: string | null;
  termsFlags: Record<string, unknown>;
  createdAt: number;
  status: AdapterStatus;
};

/** What another model's provider allows. mayTrain is false until the OWNER switches it on; nothing here ever does. */
export type ProviderTerms = {
  provider: string;
  termsUrl: string;
  checkedAt: number;
  mayTrain: boolean;
};

/** A provider record as it starts: mayTrain false. */
export const defaultProviderTerms = (
  provider: string,
  termsUrl: string,
  checkedAt: number,
): ProviderTerms => ({
  provider,
  termsUrl,
  checkedAt,
  mayTrain: false,
});

/** Read a stored terms record; anything but an exact `mayTrain: true` is false. */
export function normaliseProviderTerms(raw: unknown): ProviderTerms | null {
  const r = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!r || typeof r["provider"] !== "string" || !r["provider"]) return null;
  return {
    provider: r["provider"],
    termsUrl: typeof r["termsUrl"] === "string" ? r["termsUrl"] : "",
    checkedAt: Number.isFinite(Number(r["checkedAt"])) ? Number(r["checkedAt"]) : 0,
    mayTrain: r["mayTrain"] === true,
  };
}

/* ------------------------------------------------------------------ the night schedule (pure) */

export type ScheduleInput = {
  /** brain.learn.adapters */
  enabled?: boolean | undefined;
  onAc?: boolean | undefined;
  /** A chat or voice lease is held right now. */
  chatOrVoiceLease?: boolean | undefined;
  /** The resource governor says ok with no holds. */
  governorOk?: boolean | undefined;
  now: Date;
  /** Local hours, 0-23. Start 23 and end 6 means 23:00 to 06:00. Equal hours = no quiet window = never. */
  quietHours: { startHour: number; endHour: number };
  /** Epoch ms of the last started run, and of the last rejection. */
  lastRunAt?: number | null | undefined;
  lastRejectedAt?: number | null | undefined;
  cooldownMs?: number;
};

/** After a rejected adapter nothing trains for this long (three days). */
export const REJECTION_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;

const inQuiet = (hour: number, start: number, end: number) =>
  start === end ? false : start < end ? hour >= start && hour < end : hour >= start || hour < end;

/** The start of the quiet window that contains `now` (local time), or null outside one. */
function quietWindowStart(now: Date, start: number, end: number): number | null {
  if (!inQuiet(now.getHours(), start, end)) return null;
  const day = new Date(now);
  day.setMinutes(0, 0, 0);
  day.setHours(start);
  if (day.getTime() > now.getTime()) day.setDate(day.getDate() - 1);
  return day.getTime();
}

/**
 * Should a training job start now? Only when the owner opted in, the PC is on AC, no chat or voice lease is held,
 * the governor is calm, it is inside the quiet hours, no job ran this night yet and no adapter was rejected within
 * the cooldown. Unknown inputs block. The run itself still re-checks the gate and takes the real lease.
 */
export function decideTrainingSchedule(input: ScheduleInput): { run: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.enabled !== true) reasons.push("on-device learning is off");
  if (input.onAc !== true) reasons.push("not on AC power");
  if (input.chatOrVoiceLease !== false) reasons.push("a chat or voice lease may be active");
  if (input.governorOk !== true) reasons.push("the resource governor is not calm");
  const { startHour, endHour } = input.quietHours;
  const valid = [startHour, endHour].every((h) => Number.isInteger(h) && h >= 0 && h <= 23);
  const windowStart = valid ? quietWindowStart(input.now, startHour, endHour) : null;
  if (windowStart === null) reasons.push("outside the quiet hours");
  else if (typeof input.lastRunAt === "number" && input.lastRunAt >= windowStart) {
    reasons.push("a job already ran this night");
  }
  const cooldown = input.cooldownMs ?? REJECTION_COOLDOWN_MS;
  if (
    typeof input.lastRejectedAt === "number" &&
    input.now.getTime() - input.lastRejectedAt < cooldown
  ) {
    reasons.push("cooling down after a rejected adapter");
  }
  return { run: reasons.length === 0, reasons };
}
