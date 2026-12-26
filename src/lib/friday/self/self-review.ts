/**
 * FRIDAY · self-review
 *
 * What FRIDAY could do better, found by looking at her own live stores: memory that is nearly full or contradicts
 * itself, an index that fell behind, knowledge that keeps failing, tools and tasks that failed again and again. Every
 * finding names the numbers it was read from. One with a `fix` is something she can carry out when the owner says yes;
 * one with a `route` is his to look at. Nothing is guessed: a store that cannot be read gives no finding.
 */
import { identity, VOICE_INSTRUCTION_CHARS } from "../brain/identity";
import { brainKnowledge, type BrainEntry } from "../brain/knowledge-base";
import { vectorIndex } from "../brain/vector-index";
import type { SuggestionKind } from "../brain-catalog";
import { readToolUsage } from "../capability-trees";
import { memory, memoryTiers } from "./memory-engine";
import { ledger } from "./task-ledger";

export type ReviewFix =
  "compact-memory" | "back-up-memory" | "sync-index" | "drop-failing-knowledge";

export type ReviewFinding = {
  /** Stable, so the same finding is never listed twice and a dismissed one stays dismissed. */
  key: string;
  kind: SuggestionKind;
  title: string;
  /** What was read, with its numbers. */
  rationale: string;
  impact: "low" | "medium" | "high";
  fix?: ReviewFix;
  /** Where the owner sees it; its label is the button. */
  route?: { to: string; label: string };
};

const DAY = 24 * 60 * 60_000;
const FULL = 0.85;
const LATE_SYNC = DAY;
const LATE_BACKUP = 14 * DAY;
const WORTH_A_BACKUP = 10;
const TASKS_LOOKED_AT = 40;
const FAILED_OFTEN = 3;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Knowledge that misled more often than it helped. */
const failingKnowledge = (): BrainEntry[] =>
  brainKnowledge
    .getSnapshot()
    .entries.filter((entry) => !entry.permanent && entry.misses >= 3 && entry.misses > entry.hits);

type Usage = { reliability?: Record<string, { state?: string }> } | null;

/** One look at everything. `now` and the tool journal can be given, so the review can be checked without a desktop. */
export async function reviewNow(
  options: { now?: number; usage?: () => Promise<Usage> } = {},
): Promise<ReviewFinding[]> {
  const now = options.now ?? Date.now();
  const out: ReviewFinding[] = [];
  const { items, counts } = memory.getSnapshot();

  const full = memoryTiers.filter((tier) => (counts[tier.id] ?? 0) / tier.cap >= FULL);
  if (full.length)
    out.push({
      key: "memory-full",
      kind: "memory",
      title: "Compact memory before it drops records on its own",
      rationale: `${full.map((tier) => `${tier.label}: ${counts[tier.id]} of ${tier.cap}`).join(", ")}. Compacting folds the oldest unpinned records first; a backup is taken before.`,
      impact: "medium",
      fix: "compact-memory",
    });

  const contradicting = items.filter(
    (item) => item.contradiction && !item.source.startsWith("task/"),
  );
  if (contradicting.length)
    out.push({
      key: "memory-contradictions",
      kind: "memory",
      title: `Settle ${count(contradicting.length, "memory", "memories")} that disagree with another`,
      rationale: `For example “${contradicting[0]!.title.slice(0, 80)}”. Only you know which one is right.`,
      impact: "high",
      route: { to: "/memory?section=memories&status=contradiction", label: "Show them" },
    });

  const lastBackup = memory.lastBackupAt();
  if (items.length >= WORTH_A_BACKUP && (!lastBackup || now - lastBackup > LATE_BACKUP))
    out.push({
      key: "memory-backup",
      kind: "memory",
      title: "Back up memory",
      rationale: lastBackup
        ? `${count(items.length, "record")}, last backed up ${Math.round((now - lastBackup) / DAY)} days ago.`
        : `${count(items.length, "record")} and no backup yet.`,
      impact: "medium",
      fix: "back-up-memory",
    });

  const vector = vectorIndex.getSnapshot();
  const stored = items.filter((item) => item.tier !== "working").length;
  if (
    vector.available &&
    stored > vector.synced &&
    (!vector.lastSyncAt || now - vector.lastSyncAt > LATE_SYNC)
  )
    out.push({
      key: "index-behind",
      kind: "performance",
      title: "Bring the search index up to date",
      rationale: `${vector.synced} of ${count(stored, "record")} are in it${vector.autoSync ? "" : ", and auto-sync is off"}.`,
      impact: "medium",
      fix: "sync-index",
    });

  const failing = failingKnowledge();
  if (failing.length)
    out.push({
      key: "knowledge-failing",
      kind: "memory",
      title: `Forget ${count(failing.length, "learned entry", "learned entries")} that misled more than they helped`,
      rationale: failing
        .slice(0, 3)
        .map(
          (entry) => `“${entry.title.slice(0, 60)}” (${entry.misses} misses, ${entry.hits} hits)`,
        )
        .join(", "),
      impact: "medium",
      fix: "drop-failing-knowledge",
    });

  const failedByKind = new Map<string, number>();
  for (const task of ledger.getSnapshot().tasks.slice(0, TASKS_LOOKED_AT))
    if (task.status === "failed")
      failedByKind.set(task.kind, (failedByKind.get(task.kind) ?? 0) + 1);
  for (const [kind, failed] of failedByKind)
    if (failed >= FAILED_OFTEN)
      out.push({
        key: `tasks-failing:${kind}`,
        kind: "automation",
        title: `Look at why ${kind.replace(/[-_]+/g, " ")} tasks keep failing`,
        rationale: `${failed} of the last ${TASKS_LOOKED_AT} tasks were of this kind and failed.`,
        impact: "high",
        route: { to: "/tasks", label: "Open Tasks" },
      });

  const usage = await (options.usage ?? (readToolUsage as () => Promise<Usage>))().catch(
    () => null,
  );
  const cooling = Object.entries(usage?.reliability ?? {})
    .filter(([, row]) => row.state === "cooling")
    .map(([key]) => key.split("/").pop()!.replace("#", " › "));
  if (cooling.length)
    out.push({
      key: "tools-failing",
      kind: "automation",
      title: `Look at ${count(cooling.length, "tool action")} paused after failures`,
      rationale: `${cooling.slice(0, 4).join(", ")}${cooling.length > 4 ? ` and ${cooling.length - 4} more` : ""}.`,
      impact: "medium",
      route: { to: "/tools?status=attention", label: "Open Tools" },
    });

  const instructions = identity.getSnapshot().profile.customInstructions.trim();
  if (instructions.length > VOICE_INSTRUCTION_CHARS)
    out.push({
      key: "instructions-long",
      kind: "prompt",
      title: "Make rules of your custom instructions",
      rationale: `They are ${instructions.length} characters long and a spoken answer reads only the first ${VOICE_INSTRUCTION_CHARS}. As rules each line is kept, and can hold for one kind of work only.`,
      impact: "low",
      route: { to: "/brain?section=rules&item=instructions", label: "Open them" },
    });

  return out;
}

/** Carries a fix out and says what really happened. */
export async function applyFix(fix: ReviewFix): Promise<{ ok: boolean; text: string }> {
  switch (fix) {
    case "compact-memory": {
      memory.backup();
      const { archived, dropped } = memory.hygiene();
      return {
        ok: true,
        text:
          archived || dropped
            ? `Backed up, then ${archived} archived and ${dropped} compacted.`
            : "Backed up. There was nothing left to compact.",
      };
    }
    case "back-up-memory":
      return { ok: true, text: `${count(memory.backup(), "record")} backed up.` };
    case "sync-index": {
      const pushed = await vectorIndex.syncLocalMemory();
      const after = vectorIndex.getSnapshot();
      return after.available
        ? { ok: true, text: `${count(pushed, "record")} added to the index.` }
        : { ok: false, text: after.reason ?? "The index cannot be reached now." };
    }
    case "drop-failing-knowledge": {
      const gone = failingKnowledge().filter((entry) => brainKnowledge.forget(entry.id)).length;
      return { ok: true, text: `${count(gone, "entry", "entries")} forgotten.` };
    }
  }
}
