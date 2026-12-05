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
  buildTrainingSet,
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

/** The kernel reads this stored setting itself (it never asks the page), so the page writes it there too. */
export const GLOSSARY_SETTING_KEY = "brain.learn.glossary";

/** Store the glossary switch in the kernel. False when the kernel did not answer (offline or stalled). */
export async function mirrorGlossarySetting(on: boolean): Promise<boolean> {
  try {
    return (await kernelApi.settings.set(GLOSSARY_SETTING_KEY, on === true)) !== null;
  } catch {
    return false;
  }
}

/**
 * After a restart or an offline toggle: write the owner's choice into the kernel when it holds another one.
 * A kernel that never stored it counts as on (the default), so nothing is written for an untouched "on".
 */
export async function reconcileGlossarySetting(on: boolean): Promise<boolean> {
  try {
    const stored = await kernelApi.settings.get();
    if (!stored) return false;
    const held = stored.settings[GLOSSARY_SETTING_KEY];
    if ((held === undefined ? true : held !== false) === on) return true;
    return mirrorGlossarySetting(on);
  } catch {
    return false;
  }
}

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
  propose?: typeof proposeFinetune;
}) {
  if (!input.base) {
    return Promise.resolve({
      started: false,
      reason: "No base model is stored for on-device learning, so nothing was proposed.",
    });
  }
  const preferences = preferenceRowsFromExperiences(input.feedback ?? []);
  return (input.propose ?? proposeFinetune)({
    base: input.base,
    adaptersEnabled: input.adaptersEnabled,
    gate: gateFromGovernor(input.governor),
    rows: rowsFromExperiences(input.experiences),
    preferences,
    classesAccepted: input.classesAccepted,
    ...(input.classify ? { classify: input.classify } : {}),
  });
}
