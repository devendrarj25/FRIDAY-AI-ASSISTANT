/**
 * FRIDAY · skill forge
 *
 * How FRIDAY grows. Writing a skill is the one forge of every kind (tool-forge.ts, tool-forge-packs.ts): planned,
 * written, checked in a throwaway folder with its own examples, installed after the owner's yes. This file keeps the
 * skills' own list and run, the push to GitHub, and the habits worth a skill.
 *
 * Lifecycle: draft → verify → install → active → measured → improved → retired.
 */

import {
  forgeNamed,
  forgeRunsOf,
  type PackForgeHost,
  type ToolForgeOptions,
  type ToolForgeRun,
  type ToolForgeSpec,
} from "./tool-forge";
import { listCapabilities } from "../capability-trees";
import { governance, type GovAction } from "../self/governance";
import { learning } from "../self/learning-engine";
import { experiences } from "../self/task-ledger";
import { connectorTools, invokeApprovedConnectorAction } from "../connectors";
import { isOwnerWorkSkill, OWNER_WORK_SKILLS, runOwnerWorkSkill } from "../owner-work";

export type SkillManifest = {
  id: string;
  name: string;
  summary: string;
  category: string;
  capabilities: string[];
  risk: "safe" | "write" | "exec";
  inputs: string[];
  version: number;
  author: string;
  enabled: boolean;
  builtin: boolean;
  runs: number;
  failures: number;
  dir?: string | null;
  /** Phrases that should reach this skill (a built-in skill with many tools lists its topics here). */
  triggers?: string[];
};

export type ForgeRun = ToolForgeRun & { skillId: string | null };

type SkillWriteResult = { ok: boolean; skill?: SkillManifest; error?: string };

export type SkillInvokeOptions = { allowDisabled?: boolean; trigger?: string; test?: boolean };

type SkillAnswer = {
  ok: boolean;
  value?: unknown;
  error?: string;
  ms?: number;
  /** It never ran: the owner said no, it is off or changed, the words are not for it, or something is missing. */
  refused?: boolean;
  denied?: boolean;
  disabled?: boolean;
  changed?: boolean;
  halted?: boolean;
  needsInput?: string[];
};

type SkillsBridge = {
  listSkills?: () => Promise<{ ok: boolean; skills: SkillManifest[] }>;
  readSkill?: (
    id: string,
  ) => Promise<{ ok: boolean; skill?: SkillManifest; code?: string; error?: string }>;
  writeSkill?: (skill: Record<string, unknown>) => Promise<SkillWriteResult>;
  removeSkill?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  rollbackSkill?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  setSkillEnabled?: (id: string, enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
  verifySkill?: (candidate: { code: string; sample?: unknown; allowNetwork?: boolean }) => Promise<{
    ok: boolean;
    output?: string;
    value?: unknown;
    ms?: number;
  }>;
  invokeSkill?: (id: string, input?: unknown, options?: SkillInvokeOptions) => Promise<SkillAnswer>;
};

const bridge = (): SkillsBridge | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window.friday as unknown as SkillsBridge | undefined);

export const skillsAvailable = (): boolean => Boolean(bridge()?.listSkills);

const DESKTOP_ONLY =
  "Skills live in the FRIDAY workspace — open the desktop app to create or run them.";

/* --------------------------------------------------------------- registry */

export async function listSkills(): Promise<SkillManifest[]> {
  const local = OWNER_WORK_SKILLS;
  const api = bridge();
  if (!api?.listSkills) return [...local];
  try {
    const response = await api.listSkills();
    const remote = response?.skills ?? [];
    const seen = new Set(local.map((item) => item.id));
    // One of FRIDAY's own that the main process lists too has its switch there.
    const switched = new Map(remote.map((item) => [item?.id, item?.enabled !== false] as const));
    return [
      ...local.map((item) =>
        switched.has(item.id) ? { ...item, enabled: switched.get(item.id)! } : item,
      ),
      ...remote.filter((item) => item?.id && !seen.has(item.id)),
    ];
  } catch {
    return [...local];
  }
}

export async function readSkill(id: string) {
  const api = bridge();
  if (!api?.readSkill) return { ok: false as const, error: DESKTOP_ONLY };
  return api.readSkill(id);
}

export async function setSkillEnabled(id: string, enabled: boolean) {
  const api = bridge();
  if (!api?.setSkillEnabled) return { ok: false as const, error: DESKTOP_ONLY };
  return api.setSkillEnabled(id, enabled);
}

export async function removeSkill(id: string) {
  const api = bridge();
  if (!api?.removeSkill) return { ok: false as const, error: DESKTOP_ONLY };
  return api.removeSkill(id);
}

export async function rollbackSkill(id: string) {
  const api = bridge();
  if (!api?.rollbackSkill) return { ok: false as const, error: DESKTOP_ONLY };
  return api.rollbackSkill(id);
}

/** Run a skill and feed the outcome back into learning. */
export async function invokeSkill(
  id: string,
  input: Record<string, unknown> = {},
  options: SkillInvokeOptions = {},
) {
  const started = Date.now();
  const wantsDocument =
    id === "tender.read" &&
    Boolean(input["path"] || input["url"] || input["bytes"] || input["filename"]);
  if (isOwnerWorkSkill(id) && !wantsDocument) {
    if (
      !options.allowDisabled &&
      (await listSkills()).find((item) => item.id === id)?.enabled === false
    )
      return {
        ok: false as const,
        error: `${id} is switched off in Skills.`,
        disabled: true as const,
      };
    const result = await runOwnerWorkSkill(id, input);
    learning.evaluate({
      taskId: `skill-${id}-${started.toString(36)}`,
      kind: "skill",
      title: id,
      success: Boolean(result?.ok),
      verified: Boolean(result?.ok),
      ms: result?.ms ?? Date.now() - started,
      ...("error" in result && result.error ? { detail: String(result.error) } : {}),
    });
    return result;
  }
  const api = bridge();
  if (!api?.invokeSkill) return { ok: false as const, error: DESKTOP_ONLY };
  const result = await api.invokeSkill(id, input, options);
  // A run that never happened says nothing about how good the skill is.
  if (
    !result?.ok &&
    (result?.refused ||
      result?.denied ||
      result?.disabled ||
      result?.changed ||
      result?.halted ||
      result?.needsInput?.length)
  )
    return result;
  learning.evaluate({
    taskId: `skill-${id}-${started.toString(36)}`,
    kind: "skill",
    title: id,
    success: Boolean(result?.ok),
    verified: Boolean(result?.ok),
    ms: result?.ms ?? Date.now() - started,
    ...(result?.error ? { detail: result.error } : {}),
  });
  return result;
}

/* ------------------------------------------------------------------ forge */

export type ForgeOptions = Omit<ToolForgeOptions, "onProgress"> & {
  onProgress?: (run: ForgeRun) => void;
  /**
   * Owner's destination choice. Empty/absent = keep it in FRIDAY only. A repo ("owner/name" or its URL) means:
   * install locally AND push the skill there, both under the ONE approval, never a second question.
   */
  publishTo?: string;
  publishBranch?: string;
};

/** Push one forged skill to GitHub through the connector's write action. */
async function pushSkillToGithub(
  repo: string,
  id: string,
  goal: string,
  code: string,
  branch?: string,
): Promise<{ ok: boolean; detail: string }> {
  const tool = connectorTools().find((entry) => entry.tool === "connector.github.put-file");
  if (!tool) return { ok: false, detail: "the GitHub connector has no write action" };
  if (!tool.connected) return { ok: false, detail: "GitHub is not connected" };
  const result = await invokeApprovedConnectorAction(tool, {
    repo,
    path: `skills/${id}/skill.mjs`,
    content: code,
    message: `FRIDAY: add skill ${id} — ${goal.slice(0, 60)}`,
    ...(branch ? { branch } : {}),
  });
  return {
    ok: Boolean(result.ok),
    detail: result.ok
      ? (result.lines?.[0] ?? `pushed to ${repo}`)
      : (result.error ?? "push failed"),
  };
}

/** Writes a new skill through the one forge of every kind (tool-forge.ts, tool-forge-packs.ts). */
export async function forgeSkill(
  goal: string | ToolForgeSpec,
  options: ForgeOptions = {},
): Promise<ForgeRun> {
  const { publishTo, publishBranch, ...rest } = options;
  const repo = String(publishTo ?? "").trim();
  if (!repo) return forgeNamed("skills", "skillId", goal, rest);
  const host = (rest.host ?? {}) as PackForgeHost;
  const submit = host.submit ?? ((action: GovAction) => governance.submit(action));
  const run = await forgeNamed("skills", "skillId", goal, {
    ...rest,
    host: {
      ...host,
      // One yes covers both: the install here and the push there.
      submit: (action) =>
        submit({
          ...action,
          rationale: `${action.rationale}\nIt is also pushed to ${repo} on GitHub.`,
          evidence: [...(action.evidence ?? []), `github:${repo}`],
        }),
    },
  });
  if (run.stage !== "done" || !run.toolId || !run.draft) return run;
  const pushed = await pushSkillToGithub(
    repo,
    run.toolId.split("/").pop()!,
    run.goal,
    run.draft.code,
    publishBranch,
  );
  run.log.push({ at: Date.now(), text: `GitHub: ${pushed.detail}`, ok: pushed.ok });
  run.summary =
    `${run.summary ?? ""} ${pushed.ok ? `It is also on GitHub (${repo}).` : `It could not be pushed to GitHub: ${pushed.detail}.`}`.trim();
  options.onProgress?.({ ...run, log: [...run.log] });
  return run;
}

/**
 * Improve an existing skill: re-plan, rewrite with the failure history in hand
 * and install as the next version. The previous version stays for rollback.
 */
export async function improveSkill(
  id: string,
  reason: string,
  options: ForgeOptions = {},
): Promise<ForgeRun> {
  const items = (await listCapabilities().catch(() => null))?.items ?? [];
  const own = items.find(
    (item) => item.tree === "skills" && (item.id === id || item.id.split("/").pop() === id),
  );
  return forgeSkill(
    { goal: reason, change: reason, repairOf: { id: own?.id ?? `skills/custom/${id}` } },
    options,
  );
}

/** Skills that are measurably struggling and deserve an upgrade pass. */
export function upgradeCandidates(
  skills: SkillManifest[],
): { skill: SkillManifest; reason: string }[] {
  return skills
    .filter((skill) => !skill.builtin && skill.runs >= 3)
    .map((skill) => {
      const rate = skill.failures / Math.max(skill.runs, 1);
      return rate >= 0.34
        ? {
            skill,
            reason: `fails ${Math.round(rate * 100)}% of runs (${skill.failures}/${skill.runs})`,
          }
        : null;
    })
    .filter((entry): entry is { skill: SkillManifest; reason: string } => entry !== null);
}

/* ------------------------------------------------------- learned skills -- */

/**
 * A habit worth keeping: the same kind of task, done the same way, verified
 * successful several times over. FRIDAY notices it herself from the experience
 * store — she does not invent candidates out of nothing.
 */
export type LearnedSkillCandidate = {
  approach: string;
  kind: string;
  title: string;
  count: number;
  lastAt: number;
  goal: string;
};

const learnedSkillId = (approach: string) =>
  `learned-${approach
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)}`;

/**
 * Repeated, verified approaches that are not a skill yet.
 * Read-only: proposing one still goes through `forgeLearnedSkill`, which is
 * governance-gated like every other skill install.
 */
export function learnedSkillCandidates(
  installed: SkillManifest[] = [],
  minCount = 3,
): LearnedSkillCandidate[] {
  const known = new Set(installed.map((skill) => skill.id));
  return experiences
    .repeatedApproaches(minCount)
    .filter((habit) => !known.has(learnedSkillId(habit.approach)))
    .map((habit) => ({
      ...habit,
      goal: `Reusable skill for "${habit.title}" — this ${habit.kind} task has succeeded ${habit.count} times using the same approach (${habit.approach}). Capture that approach as a repeatable skill.`,
    }));
}

/**
 * Turn one noticed habit into a real skill. Same forge path as any other:
 * planned, written, sandbox-verified, and installed only after the owner
 * approves it at the governance gate.
 */
export async function forgeLearnedSkill(
  candidate: LearnedSkillCandidate,
  options: ForgeOptions = {},
): Promise<ForgeRun> {
  return forgeSkill(candidate.goal, {
    ...options,
    id: learnedSkillId(candidate.approach),
    category: options.category ?? "learned",
  });
}

/** The skills that were written, or are being written, since FRIDAY started. */
export const recentSkillGapDrafts = (limit = 10): ForgeRun[] =>
  forgeRunsOf("skills")
    .slice(0, Math.max(1, limit))
    .map((run) => ({ ...run, skillId: run.toolId }));
