/**
 * The on-PC side of the listening front end: the checklist, and the judgement of an exported run against the limits
 * the app's tuning loop uses. Nothing here measures a device, and nothing here may ever say "verified".
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TUNER_LIMITS } from "../../src/lib/friday/voice-engine/latency-tuner";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const lib = require_(path.join(root, "scripts/voice-validation.cjs"));
const cli = path.join(root, "scripts/voice-hardware-validate.cjs");

const decodes = (n: number, decodeMs: number, audioMs = 3000) =>
  Array.from({ length: n }, () => ({ decodeMs, audioMs }));
const turns = (n: number, cuts: number) =>
  Array.from({ length: n }, (_, i) => ({ endWaitMs: 700, falseCut: i < cuts }));

describe("the tuning limits", () => {
  it("are one file, read by the app and by the script", () => {
    expect(lib.tuningLimits().tuner.slowDecodeMs).toBe(TUNER_LIMITS.slowDecodeMs);
    expect(lib.tuningLimits().tuner.minDecodes).toBe(TUNER_LIMITS.minDecodes);
    expect(lib.tuningLimits().cleanup.maxRtf).toBeGreaterThan(0);
  });
});

describe("analyseTuning", () => {
  it("never says a run is verified", () => {
    expect(lib.analyseTuning({ decodes: decodes(20, 300), turns: turns(30, 0) }).verified).toBe(
      false,
    );
    expect(lib.analyseTuning({}).verified).toBe(false);
  });
  it("asks for more samples before any step", () => {
    const out = lib.analyseTuning({ decodes: decodes(2, 3000), turns: turns(3, 3) });
    expect(out.decision.join(" ")).toContain("only 2 decodes");
    expect(out.decision.join(" ")).toContain("only 3 turns");
  });
  it("says the ear would step down on a slow PC, and grow back on a fast one", () => {
    expect(lib.analyseTuning({ decodes: decodes(10, 2500) }).decision[0]).toContain("slow");
    expect(lib.analyseTuning({ decodes: decodes(10, 200, 3000) }).decision[0]).toContain("fast");
    expect(lib.analyseTuning({ decodes: decodes(10, 900, 3000) }).decision[0]).toContain(
      "dead band",
    );
  });
  it("judges a slow real-time factor even when the milliseconds look small", () => {
    const out = lib.analyseTuning({ decodes: decodes(10, 1000, 900) });
    expect(out.rtfP50).toBeGreaterThan(1);
    expect(out.decision[0]).toContain("slow");
  });
  it("says the wait would grow only when too many turns were closed early", () => {
    expect(lib.analyseTuning({ turns: turns(20, 6) }).decision[1]).toContain("wait longer");
    expect(lib.analyseTuning({ turns: turns(20, 0) }).decision[1]).toContain("no step");
  });
  it("reports medians and rates it was given", () => {
    const out = lib.analyseTuning({
      decodes: decodes(8, 600),
      turns: turns(20, 2),
      firstPartialMs: [200, 300, 400],
    });
    expect(out).toMatchObject({
      decodes: 8,
      decodeMsP50: 600,
      turns: 20,
      falseCutRate: 0.1,
      firstPartialMsP50: 300,
      endWaitMsP50: 700,
    });
  });
});

describe("frontEndChecklist", () => {
  it("covers speakers, headset, a loud room and the latency run, each with steps and what to write down", () => {
    const list = lib.frontEndChecklist() as Array<{
      id: string;
      steps: string[];
      record: string[];
      needs: string[];
    }>;
    expect(list.map((c) => c.id)).toEqual([
      "echo-speakers",
      "echo-headset",
      "noise-room",
      "tuning-latency",
    ]);
    for (const item of list) {
      expect(item.steps.length).toBeGreaterThan(1);
      expect(item.record.length).toBeGreaterThan(0);
      expect(item.needs).toContain("microphone");
    }
  });
});

describe("the commands", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  it("front-end prints the steps, writes a blank sheet once, and refuses to overwrite it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-frontend-"));
    try {
      const file = path.join(dir, "sheet.json");
      const first = run("front-end", "--out", file);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("echo-speakers");
      expect(first.stdout).toContain("Nothing here is verified");
      const sheet = JSON.parse(readFileSync(file, "utf8"));
      expect(sheet.verified).toBe(false);
      expect(
        Object.values<{ status: string }>(sheet.scenarios).every((s) => s.status === "not-run"),
      ).toBe(true);
      const again = run("front-end", "--out", file);
      expect(again.status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("tuning reads an exported run and prints what the loop would do, unverified", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-tuning-"));
    try {
      const file = path.join(dir, "run.json");
      writeFileSync(file, JSON.stringify({ decodes: decodes(10, 2500), turns: turns(20, 0) }));
      const out = run("tuning", "--samples", file);
      expect(out.status).toBe(0);
      const parsed = JSON.parse(out.stdout);
      expect(parsed.verified).toBe(false);
      expect(parsed.decision[0]).toContain("slow");
      expect(run("tuning").status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
