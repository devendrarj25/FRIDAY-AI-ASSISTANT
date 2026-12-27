/**
 * The jobs registry: one list of what an owner can give a model. The catalog's
 * routingTasks is derived from it, every job is tied to a router task or marked
 * UI-only, and the page says "not used yet" only for a job nothing reads.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  MODEL_JOBS,
  MODEL_JOB_BY_ID,
  MODEL_JOB_GROUPS,
  NEURAL_VOICE_MODEL,
  STT_SIZE_MODEL,
  jobEffectLabel,
  jobIsRead,
  jobsInGroup,
  leadJobsFor,
  modelJob,
  type ModelJobId,
} from "../../src/lib/friday/model-jobs";
import {
  NEURAL_VOICE_MODEL as CATALOG_NEURAL,
  STT_SIZE_MODEL as CATALOG_STT,
  routingTasks,
  modelById,
} from "../../src/lib/friday/model-catalog";
import { taskPreference, type TaskRow } from "../../src/lib/friday/brain/task-routing";

const require_ = createRequire(import.meta.url);
const router = require_("../../electron/model-router.cjs");

const routerTasks = (): string[] => {
  const source = readFileSync(
    path.resolve(import.meta.dirname, "../../electron/model-router.cjs"),
    "utf8",
  );
  const block = /const ROUTING_TASKS = \[([\s\S]*?)\];/.exec(source)?.[1] ?? "";
  return [...block.matchAll(/"([a-z]+)"/g)].map((m) => m[1]!);
};

describe("every job is one row", () => {
  it("has the eleven jobs, each id once, key equal to id", () => {
    const ids = MODEL_JOBS.map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual(
      [
        "brain",
        "coding",
        "research",
        "reasoning",
        "vision",
        "fast",
        "speech",
        "voice",
        "image",
        "embedding",
        "rerank",
      ].sort(),
    );
    for (const entry of MODEL_JOBS) {
      expect(entry.key).toBe(entry.id);
      expect(MODEL_JOB_BY_ID.get(entry.id)).toBe(entry);
      expect(modelJob(entry.id)).toBe(entry);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.hint.length).toBeGreaterThan(0);
      expect(entry.accepts.length).toBeGreaterThan(0);
      expect(entry.fallback).toBeNull();
    }
    expect(modelJob("nope")).toBeUndefined();
  });

  it("every job is in exactly one group, and the groups cover them all", () => {
    const seen: ModelJobId[] = [];
    for (const group of MODEL_JOB_GROUPS) {
      for (const entry of jobsInGroup(group.id)) seen.push(entry.id);
    }
    expect(seen.sort()).toEqual(MODEL_JOBS.map((j) => j.id).sort());
  });
});

describe("the jobs map to the router's task list", () => {
  it("each job names a router task the router really knows, or is UI-only", () => {
    const known = routerTasks();
    expect(known.length).toBeGreaterThan(0);
    for (const entry of MODEL_JOBS) {
      if (entry.uiOnly) {
        expect(entry.routerTask, entry.id).toBeNull();
      } else {
        expect(entry.routerTask, entry.id).not.toBeNull();
        expect(known, entry.id).toContain(entry.routerTask);
        expect(router.normaliseRoutingTask(entry.routerTask), entry.id).toBe(entry.routerTask);
      }
    }
  });

  it("the chat jobs reach the router, the voice, image and rerank jobs do not", () => {
    for (const id of ["brain", "coding", "research", "reasoning", "vision", "fast"] as const) {
      expect(modelJob(id)!.uiOnly, id).toBe(false);
    }
    for (const id of ["speech", "voice", "image", "rerank"] as const) {
      expect(modelJob(id)!.uiOnly, id).toBe(true);
    }
  });
});

describe("the catalog derives from the registry", () => {
  it("routingTasks has one row per job, in the same order, with the same text", () => {
    expect(routingTasks.map((t) => t.key)).toEqual(MODEL_JOBS.map((j) => j.id));
    for (const entry of MODEL_JOBS) {
      const row = routingTasks.find((t) => t.key === entry.id)!;
      expect(row.label).toBe(entry.label);
      expect(row.hint).toBe(entry.hint);
      expect(row.accepts).toEqual(entry.accepts);
      expect(row.effect).toBe(entry.effect);
      expect(row.only).toEqual(entry.only);
    }
  });

  it("keeps the speech size and neural voice maps the voice mode reads", () => {
    expect(CATALOG_STT).toBe(STT_SIZE_MODEL);
    expect(CATALOG_NEURAL).toBe(NEURAL_VOICE_MODEL);
    expect(Object.keys(STT_SIZE_MODEL)).toEqual(
      expect.arrayContaining(["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"]),
    );
    expect(modelJob("speech")!.only?.sort()).toEqual(
      Object.keys(STT_SIZE_MODEL)
        .map((size) => STT_SIZE_MODEL[size])
        .sort(),
    );
  });
});

describe("who reads each job", () => {
  it("names a reader for every job that has an effect and none for the rest", () => {
    for (const entry of MODEL_JOBS) {
      expect(jobIsRead(entry), entry.id).toBe(entry.effect !== "none");
      if (entry.effect === "none") expect(entry.reader, entry.id).toBeNull();
      else expect(entry.reader?.length, entry.id).toBeGreaterThan(0);
    }
  });

  it("no job is saved without a reader", () => {
    expect(MODEL_JOBS.filter((j) => j.effect === "none").map((j) => j.id)).toEqual([]);
    expect(modelJob("image")?.reader).toContain("image-command.ts");
  });

  it("the embedding and rerank jobs are memory jobs the vector index reads", () => {
    const index = readFileSync(
      path.resolve(import.meta.dirname, "../../src/lib/friday/brain/vector-index.ts"),
      "utf8",
    );
    expect(modelJob("embedding")!.effect).toBe("memory");
    expect(modelJob("rerank")!.effect).toBe("memory");
    expect(index).toContain("embeddingModelProvider");
    expect(index).toContain("rerankModelProvider");
  });

  it("labels each effect in the page's words", () => {
    expect(jobEffectLabel({ effect: "turns" })).toEqual({
      label: "chat + voice turns",
      tone: "primary",
    });
    expect(jobEffectLabel({ effect: "voice" }).label).toBe("voice mode");
    expect(jobEffectLabel({ effect: "memory" }).label).toBe("memory search");
    expect(jobEffectLabel({ effect: "none" })).toEqual({ label: "not used yet", tone: "muted" });
  });
});

describe("the lead jobs equal the brain's task preference", () => {
  const rows: TaskRow[] = [
    {
      id: "ollama:qwen2.5:1.5b",
      modelName: "qwen2.5:1.5b",
      providerId: "ollama",
      type: "local",
      available: true,
      eligible: true,
    },
    {
      id: "ollama:deepseek-coder-v2:16b",
      modelName: "deepseek-coder-v2:16b",
      providerId: "ollama",
      type: "local",
      available: true,
      eligible: true,
    },
    {
      id: "ollama:llama3.2:3b",
      modelName: "llama3.2:3b",
      providerId: "ollama",
      type: "local",
      available: true,
      eligible: true,
    },
  ];
  const routing = {
    fast: "qwen2.5-1.5b",
    brain: "llama3.2-3b",
    coding: "deepseek-coder-v2",
  } as const;

  it("a spoken plain turn leads with Fast, then Brain; a typed one with its own job", () => {
    for (const id of Object.values(routing)) expect(modelById.has(id), id).toBe(true);
    expect(leadJobsFor("voice", "brain")).toEqual(["fast", "brain"]);
    expect(leadJobsFor("chat", "brain")).toEqual(["brain", "brain"]);
    expect(leadJobsFor("chat", "coding")).toEqual(["coding", "brain"]);
    expect(leadJobsFor("voice", "coding")).toEqual(["coding", "brain"]);

    const idFor = (job: ModelJobId) =>
      rows.find(
        (r) =>
          r.modelName ===
          { fast: "qwen2.5:1.5b", brain: "llama3.2:3b", coding: "deepseek-coder-v2:16b" }[
            job as "fast" | "brain" | "coding"
          ],
      )!.id;
    const spoken = taskPreference({ prompt: "good morning", surface: "voice", routing, rows });
    expect(spoken).toEqual(
      leadJobsFor("voice", "brain")
        .map(idFor)
        .filter((v, i, a) => a.indexOf(v) === i),
    );
    const typed = taskPreference({
      prompt: "refactor this function",
      surface: "chat",
      routing,
      rows,
    });
    expect(typed).toEqual(leadJobsFor("chat", "coding").map(idFor));
  });
});
