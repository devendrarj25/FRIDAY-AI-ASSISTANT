/**
 * FRIDAY · "Learn from me": the inputs the training rails need, built from what the app really knows.
 *
 * The rails (`self/finetune.ts`) drop every row that is not provably the owner's own text with a clean context.
 * The experience ledger records who wrote each task's prompt and what untrusted content sat in its context. A row
 * stored before that was recorded is `unknown` and fails closed. A row that used a tool is also tagged with a tool
 * context, because tool output is data, never training.
 */
import {
  proposeFinetune,
  selectTrainingRows,
  buildTrainingSet,
  type DropReason,
  type PrivacyClassify,
  type RecallPair,
  normaliseExperienceExtras,
  type ExperienceRowExtras,
  type PreferenceRow,
  type ProviderTerms,
  type TrainingGateInput,
  type TrainingRow,
} from "./self/finetune";
import type { Experience } from "./self/task-ledger";
import type { GovernorStatus } from "./desktop";
import { kernelApi } from "./kernel-api";
import { acceptedLearnClasses } from "./preferences";

/** The kernel reads these stored settings itself (it never asks the page), so the page writes them there too. */
export const GLOSSARY_SETTING_KEY = "brain.learn.glossary";
export const EMBEDDER_SETTING_KEY = "brain.learn.embedder";

async function mirrorSetting(key: string, on: boolean): Promise<boolean> {
  try {
    return (await kernelApi.settings.set(key, on === true)) !== null;
  } catch {
    return false;
  }
}

/** Write the owner's choice into the kernel when it holds another one; `defaultOn` is what an unstored key means. */
async function reconcileSetting(key: string, on: boolean, defaultOn: boolean): Promise<boolean> {
  try {
    const stored = await kernelApi.settings.get();
    if (!stored) return false;
    const held = stored.settings[key];
    if ((held === undefined ? defaultOn : held === true || (held !== false && defaultOn)) === on)
      return true;
    return mirrorSetting(key, on);
  } catch {
    return false;
  }
}

/** Store the glossary switch in the kernel. False when the kernel did not answer (offline or stalled). */
export const mirrorGlossarySetting = (on: boolean) => mirrorSetting(GLOSSARY_SETTING_KEY, on);

/**
 * After a restart or an offline toggle: write the owner's choice into the kernel when it holds another one.
 * A kernel that never stored it counts as on (the default), so nothing is written for an untouched "on".
 */
export const reconcileGlossarySetting = (on: boolean) =>
  reconcileSetting(GLOSSARY_SETTING_KEY, on, true);

/** The tuned memory embedder switch (`kernel/embedder.py` reads it): off until the owner turns it on. */
export const mirrorEmbedderSetting = (on: boolean) => mirrorSetting(EMBEDDER_SETTING_KEY, on);
export const reconcileEmbedderSetting = (on: boolean) =>
  reconcileSetting(EMBEDDER_SETTING_KEY, on, false);

/** The data class of rows that come from the experience ledger (`LEARN_DATA_CLASSES` in preferences.ts). */
export const LEDGER_DATA_CLASS = "verified-runs";

const responseModelOf = (item: Experience): "local" | "cloud" | "unknown" => {
  const kinds = (item.models ?? []).map((model) => model.kind);
  if (!kinds.length) return "unknown";
  if (kinds.includes("cloud")) return "cloud";
  return kinds.every((kind) => kind === "local") ? "local" : "unknown";
};

/** The recorded context kinds, plus "tool" when a tool ran. A row that recorded neither stays unknown. */
const contextKindsOf = (item: Experience): string[] | undefined => {
  const kinds = [
    ...new Set([...(item.contextKinds ?? []), ...(item.tools?.length ? ["tool"] : [])]),
  ];
  return item.contextKinds || kinds.length ? kinds.sort() : undefined;
};

/** One candidate row per verified success, each with its provenance tag. */
export function rowsFromExperiences(items: Experience[]): TrainingRow[] {
  const rows: TrainingRow[] = [];
  for (const item of items) {
    const [example] = buildTrainingSet([item]);
    if (!example) continue;
    rows.push({
      ...example,
      dataClass: LEDGER_DATA_CLASS,
      provenance: {
        promptAuthor: item.promptAuthor ?? "unknown",
        contextKinds: contextKindsOf(item),
        responseModel: responseModelOf(item),
      },
    });
  }
  return rows;
}

/**
 * What the resource governor says about this PC right now, as the inputs of `trainingGate`. Anything the governor
 * does not state is not true: no status means blocked. "Lease" here means the governor reports room for a
 * background job; the lease itself is taken by the trainer when it starts.
 */
export function gateFromGovernor(
  status: GovernorStatus | null | undefined,
): Omit<TrainingGateInput, "enabled"> {
  if (!status || !status.ok) return {};
  const voice = status.leases.some((lease) => lease.priority === "voice");
  const chat = status.leases.some((lease) => lease.priority === "chat");
  const calm = status.level === "ok" && !status.lag.paused && status.holds.length === 0;
  return {
    idle: calm && !voice && !chat,
    onAc: status.power.stress === "none",
    inVoiceTurn: voice,
    leaseGranted: calm,
  };
}

/** An experience with the owner's feedback fields (stored by the ledger as plain extra properties). */
export type ExperienceWithFeedback = Experience & Partial<ExperienceRowExtras>;

const promptOf = (item: Experience) => item.attempted?.trim() || item.title?.trim() || "";
const replyOf = (item: Experience) =>
  [item.detail?.trim(), item.tools?.length ? `Tools used: ${item.tools.join(", ")}.` : ""]
    .filter(Boolean)
    .join("\n")
    .trim();

/**
 * Preference rows from what the owner said about a reply. An edit gives a DPO pair (their text over FRIDAY's), a thumbs
 * up or down gives a KTO label. Rows carry the same provenance as SFT rows, so `vetJob` applies the same rule: nothing
 * here decides what may train.
 */
export function preferenceRowsFromExperiences(items: ExperienceWithFeedback[]): PreferenceRow[] {
  const rows: PreferenceRow[] = [];
  for (const item of items) {
    const extras = normaliseExperienceExtras(item);
    const prompt = promptOf(item);
    const reply = replyOf(item);
    if (!extras.feedback || !prompt || !reply) continue;
    const provenance = {
      promptAuthor: item.promptAuthor ?? "unknown",
      contextKinds: contextKindsOf(item),
      responseModel: responseModelOf(item),
    };
    const base = {
      id: `pref-${item.id}`,
      prompt,
      provenance,
      dataClass: LEDGER_DATA_CLASS,
      weight: 1,
      createdAt: item.at ?? 0,
    };
    if (extras.feedback === "edit") {
      if (!extras.editedText || extras.editedText === reply) continue;
      rows.push({ ...base, chosen: extras.editedText, rejected: reply, kind: "dpo" });
    } else {
      rows.push({
        ...base,
        chosen: reply,
        rejected: "",
        kind: "kto",
        label: extras.feedback === "up" ? "desirable" : "undesirable",
      });
    }
  }
  return rows;
}

/**
 * "Learn from other models": rows a teacher model wrote. They are collected only when BOTH the owner's switch is on
 * and that provider's stored terms say mayTrain === true (default false for every provider). Each kept row is tagged
 * synthetic and names its provider, so `vetJob` re-checks the terms on the main side and the manifest records it.
 * The prompt must be the owner's own; the teacher's reply may train because the owner allowed it for that provider.
 */
export function collectTeacherRows(
  samples: { prompt: string; response: string; provider: string; dataClass?: string }[],
  options: { ownerSwitch: boolean; terms: Record<string, ProviderTerms | undefined> },
): { rows: TrainingRow[]; refused: { provider: string; count: number }[] } {
  const refusedBy = new Map<string, number>();
  const rows: TrainingRow[] = [];
  for (const sample of samples) {
    const terms = options.terms[sample.provider];
    if (options.ownerSwitch !== true || terms?.mayTrain !== true) {
      refusedBy.set(sample.provider, (refusedBy.get(sample.provider) ?? 0) + 1);
      continue;
    }
    rows.push({
      prompt: sample.prompt,
      response: sample.response,
      dataClass: sample.dataClass ?? LEDGER_DATA_CLASS,
      synthetic: true,
      provenance: {
        promptAuthor: "owner",
        contextKinds: [],
        responseModel: "cloud",
        outputMayTrain: true,
        teacherProvider: sample.provider,
      },
    });
  }
  return {
    rows,
    refused: [...refusedBy].map(([provider, count]) => ({ provider, count })),
  };
}

/**
 * The night schedule opened (main sent `finetune:due`): build the same proposal the owner would, from the same rails,
 * and put it through the governance queue (kind self-upgrade, risk review). It never starts anything by itself: the
 * approval (or Full autonomy, which still passes vetJob, the preflight and the gate in the main process) decides.
 * The base model is the one the owner stored (`brainLearnBase`); with none stored nothing is proposed.
 */
export function proposeScheduledFinetune(input: {
  base: string | undefined;
  adaptersEnabled: boolean;
  classesAccepted: string[];
  governor: GovernorStatus | null | undefined;
  experiences: Experience[];
  feedback?: ExperienceWithFeedback[];
  classify: Parameters<typeof proposeFinetune>[0]["classify"];
  /** brain.learn.trainer: unset means the default backend. Never chosen silently. */
  trainer?: string | undefined;
  /** dpo, orpo or kto on the owner's feedback rows. Unset (the default) is plain sft; nothing picks a preference method for him. */
  method?: Parameters<typeof proposeFinetune>[0]["method"];
  propose?: typeof proposeFinetune;
}) {
  // No stored base: proposeFinetune trains this PC's own plan base (FinetunePlan chat.base, the best chat model that
  // fits its card), and says the plan's reason when none fits.
  const preferences = preferenceRowsFromExperiences(input.feedback ?? []);
  return (input.propose ?? proposeFinetune)({
    ...(input.base ? { base: input.base } : {}),
    adaptersEnabled: input.adaptersEnabled,
    gate: gateFromGovernor(input.governor),
    rows: rowsFromExperiences(input.experiences),
    preferences,
    classesAccepted: input.classesAccepted,
    ...(input.trainer ? { trainer: input.trainer } : {}),
    ...(input.method ? { method: input.method } : {}),
    ...(input.classify ? { classify: input.classify } : {}),
  });
}

/** The data class of recall pairs (`LEARN_DATA_CLASSES` in preferences.ts). */
export const RECALL_DATA_CLASS = "memory-recall";

/**
 * One memory search the owner judged: the query he typed, the note he marked as the right answer and, optionally, a
 * note he marked as wrong. Each text carries who wrote it; the context kinds say what untrusted content (web, tool,
 * screen, file, mcp, email) sat behind the search. Anything not provably the owner's own is not trainable.
 */
export type RecallFeedback = {
  id: string;
  query: string;
  positive: string;
  negative?: string;
  queryAuthor?: string;
  positiveAuthor?: string;
  negativeAuthor?: string;
  contextKinds?: string[];
};

/** Recall pairs have no extra drop reasons: they reuse the one row rule (`selectTrainingRows`) plus these two. */
export type RecallDropReason = DropReason | "not-owner-memory";

/**
 * Owner memory feedback to (query, positive[, negative]) pairs for `kernel/finetune_embed.py`
 * (sentence-transformers MultipleNegativesRankingLoss reads (anchor, positive) or (anchor, positive, negative)).
 * Rules: the query and the positive note are the owner's own, the context is clean, nothing SENSITIVE (a classifier
 * that fails drops the pair), a negative is kept only when the owner wrote it and it is not SENSITIVE. The row rule
 * lives once in `selectTrainingRows`; the main process runs it again before anything trains.
 */
export async function buildRecallPairs(
  feedback: RecallFeedback[],
  options: { classesAccepted: string[]; classify?: PrivacyClassify },
): Promise<{ pairs: RecallPair[]; dropped: { reason: RecallDropReason; count: number }[] }> {
  const counts = new Map<RecallDropReason, number>();
  const drop = (reason: RecallDropReason) => counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const rows: (TrainingRow & { id: string; negative?: string })[] = [];
  for (const item of feedback) {
    if (item?.positiveAuthor !== "owner") {
      drop("not-owner-memory");
      continue;
    }
    const negative = String(item.negative ?? "").trim();
    rows.push({
      id: String(item.id),
      prompt: String(item.query ?? ""),
      response: String(item.positive ?? ""),
      dataClass: RECALL_DATA_CLASS,
      // The passage is the owner's own note, not model output: it counts as local.
      provenance: {
        promptAuthor: item.queryAuthor ?? "unknown",
        contextKinds: item.contextKinds,
        responseModel: "local",
      },
      ...(negative && item.negativeAuthor === "owner" ? { negative } : {}),
    });
  }
  const verdict = await selectTrainingRows(rows, {
    classesAccepted: options.classesAccepted,
    ...(options.classify ? { classify: options.classify } : {}),
  });
  for (const entry of verdict.dropped)
    counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + entry.count);
  const byKey = new Map(rows.map((row) => [`${row.prompt.trim()}::${row.response.trim()}`, row]));
  const pairs: RecallPair[] = [];
  for (const kept of verdict.rows) {
    const source = byKey.get(`${kept.prompt}::${kept.response}`);
    if (!source) continue;
    let negative = source.negative;
    if (negative) {
      try {
        if (!options.classify) throw new Error("no classifier");
        const level = String((await options.classify(negative))?.level);
        if (level === "sensitive") negative = undefined;
        else if (!["private", "internal", "public"].includes(level))
          throw new Error("unknown level");
      } catch {
        negative = undefined;
      }
    }
    pairs.push({
      id: `recall-${source.id}`,
      query: kept.prompt,
      positive: kept.response,
      ...(negative ? { negative } : {}),
      dataClass: RECALL_DATA_CLASS,
      provenance: { promptAuthor: "owner", contextKinds: [], responseModel: "local" },
    });
  }
  return {
    pairs,
    dropped: [...counts].map(([reason, count]) => ({ reason, count })),
  };
}

/** What the page needs to answer `finetune:due`. Each part is injected so the answer is testable and honest. */
export type DueDeps = {
  prefs: { toggles: Record<string, boolean>; fields: Record<string, string> };
  governor: () => Promise<GovernorStatus | null | undefined>;
  experiences: () => Experience[];
  classify: PrivacyClassify;
  propose?: typeof proposeFinetune;
};

/**
 * The listener's body for `finetune:due`: read the owner's stored settings (switch, data classes, base, trainer), then
 * propose through governance. A due event with learning off proposes nothing. It never throws into the shell.
 */
export async function answerFinetuneDue(
  deps: DueDeps,
): Promise<{ started: boolean; reason?: string }> {
  try {
    const { toggles, fields } = deps.prefs;
    if (toggles["brainLearnAdapters"] !== true) {
      return { started: false, reason: "On-device learning is off, so nothing was proposed." };
    }
    const items = deps.experiences();
    const out = await proposeScheduledFinetune({
      base: fields["brainLearnBase"]?.trim() || undefined,
      adaptersEnabled: true,
      classesAccepted: acceptedLearnClasses(fields["brainLearnClasses"]),
      governor: await deps.governor().catch(() => null),
      experiences: items,
      // The ledger keeps the owner's feedback fields as plain extra properties; normalisation validates them.
      feedback: items as unknown as ExperienceWithFeedback[],
      trainer: fields["brainLearnTrainer"]?.trim() || undefined,
      classify: deps.classify,
      ...(deps.propose ? { propose: deps.propose } : {}),
    });
    return { started: out.started, ...(out.reason ? { reason: out.reason } : {}) };
  } catch (error) {
    return { started: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
