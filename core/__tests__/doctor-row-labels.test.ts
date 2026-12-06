/**
 * Doctor rows for every installable id (scripts/doctor-probes.cjs MODEL_LABELS, used by scripts/check-environment.cjs):
 * a model that setup or the Install Manager can place always has a labelled row, so a missing or wrong-sized file is
 * never silently skipped. Pure data and source reads, no network, no real PC.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probes = require_("../../scripts/doctor-probes.cjs");
const prefetch = require_("../../scripts/prefetch-models.cjs");
const weights = require_("../../electron/voice-weights.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const environmentSource = fs.readFileSync(
  path.join(ROOT, "scripts", "check-environment.cjs"),
  "utf8",
);

/** Setup jobs that already have their own named row elsewhere in the check. */
const OWN_ROW = new Set(["ollama-setup"]);

describe("every installable id has a Doctor label", () => {
  it("labels every model of the registry, by its setup job id", () => {
    const missing = weights
      .modelRegistry()
      .map((row: { catalogId: string }) => prefetch.voiceJobId(row.catalogId))
      .filter((id: string) => !probes.MODEL_LABELS[id]);
    expect(missing).toEqual([]);
  });

  it("labels the pinned helpers, the speech sizes, the voice, the chat file and the engine", () => {
    const ids = [
      ...weights.pinnedJobs().map((row: { id: string }) => row.id),
      ...weights.SIZE_ORDER.map((size: string) => `stt-${size}`),
      "supertonic-3",
      "qwen3-4b",
      "llamacpp-runtime",
    ];
    expect(ids.filter((id: string) => !probes.MODEL_LABELS[id])).toEqual([]);
  });

  it("labels every job a full plan can hold (nothing is skipped for lack of a name)", () => {
    const registry = weights.modelRegistry();
    const items = registry
      .filter((row: { repo?: string }) => row.repo)
      .map((row: { catalogId: string }) => ({ id: row.catalogId, state: "download" }));
    const env = {
      FRIDAY_PREFETCH: "1",
      FRIDAY_PREFETCH_TTS: "1",
      FRIDAY_PREFETCH_STT_LITE: "1",
      FRIDAY_PREFETCH_STT_LARGE: "1",
      FRIDAY_PREFETCH_STT_MAX: "1",
      FRIDAY_PREFETCH_STT_BIG: "1",
      FRIDAY_PREFETCH_CHAT: "1",
      FRIDAY_PREFETCH_LLAMACPP: "1",
      FRIDAY_AUTO_INSTALL: "1",
    };
    const jobs = prefetch.prefetchPlan(path.join(ROOT, "scratch-root"), env, "linux", {
      plan: { items },
      llama: { action: "install" },
    });
    const unnamed = jobs
      .map((job: { id: string }) => job.id)
      .filter((id: string) => !OWN_ROW.has(id) && !probes.MODEL_LABELS[id]);
    expect(unnamed).toEqual([]);
    expect(jobs.length).toBeGreaterThan(20);
  });

  it("holds no label for an id that no setup job or registry row has", () => {
    const known = new Set<string>([
      ...weights
        .modelRegistry()
        .map((row: { catalogId: string }) => prefetch.voiceJobId(row.catalogId)),
      ...weights.pinnedJobs().map((row: { id: string }) => row.id),
      ...weights.SIZE_ORDER.map((size: string) => `stt-${size}`),
      "stt-tiny",
      "supertonic-3",
      "qwen3-4b",
      "llamacpp-runtime",
    ]);
    expect(Object.keys(probes.MODEL_LABELS).filter((id) => !known.has(id))).toEqual([]);
  });

  it("labels are plain text and unique, so no two rows read the same", () => {
    const labels = Object.values(probes.MODEL_LABELS) as string[];
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) expect(label).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe("check-environment reads the shared label table and the new rows", () => {
  it("uses probes.MODEL_LABELS instead of a private list", () => {
    expect(environmentSource).toMatch(/const labels = probes\.MODEL_LABELS/);
  });

  it("no longer says FRIDAY starts llama.cpp with the chat model", () => {
    expect(environmentSource).not.toContain("FRIDAY starts it with the chat model");
  });

  it("matches Ollama models by the exact first column and reads the wheelhouse lock", () => {
    expect(environmentSource).toContain("probes.ollamaHolds(");
    expect(environmentSource).toContain("wheelhouse.lock.json");
    expect(environmentSource).not.toContain("probes.coreRows(");
  });
});

describe("every labelled model is a row the fix engine can place", () => {
  const engine = require_("../../scripts/doctor-fix.cjs");

  it("each label makes a row with a unique stable id and a phase a catalogue entry takes", () => {
    const ids = new Set<string>();
    for (const [id, label] of Object.entries(probes.MODEL_LABELS as Record<string, string>)) {
      if (OWN_ROW.has(id)) continue;
      const row = probes.envRow({
        name: label,
        noticeId: id,
        group: "local-models",
        required: true,
        ok: false,
        found: "missing",
        want: "installed",
        fix: "npm run doctor",
      });
      expect(row.id, id).toBeTruthy();
      expect(ids.has(row.id), `${row.id} is unique`).toBe(false);
      ids.add(row.id);
      expect(probes.PHASES, id).toContain(row.phase);
      expect(row.fix, id).not.toMatch(/^npm run doctor/);
      expect(
        engine.CATALOGUE.some((entry: { matches: (r: unknown) => boolean }) => entry.matches(row)),
        id,
      ).toBe(true);
    }
  });
});
