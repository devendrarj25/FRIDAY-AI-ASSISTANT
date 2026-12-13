/**
 * The child count of a setup step ("N item(s) open") counts what this run has looked at: an item an earlier run recorded
 * for a later step is carried over and only the closing list shows it.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const notices = req(path.join(repo, "scripts/setup-notices.cjs"));

const started = "2026-12-07T10:00:00.000Z";
const before = "2026-12-06T10:00:00.000Z";
const after = "2026-12-07T10:05:00.000Z";
const entry = (id: string, stage: number, at: string) => ({
  id,
  kind: "package",
  label: id,
  reason: "not resolved",
  state: "notice",
  required: true,
  stage,
  at,
});
const env = (step: string) => ({ FRIDAY_STEP: step, FRIDAY_RUN_STARTED: started });

describe("countableNow", () => {
  const list = [entry("package:onnxruntime-gpu", 5, before)];

  it("leaves out a later step's item from an earlier run", () => {
    expect(notices.countableNow(list, env("3"))).toHaveLength(0);
    expect(
      notices.summaryLines(list, { env: { ...env("3"), FRIDAY_SUMMARY_OWNER: "setup" } }),
    ).toEqual([]);
  });

  it("counts it at its own step, after this run recorded it, and for an earlier stage", () => {
    expect(notices.countableNow(list, env("5"))).toHaveLength(1);
    expect(notices.countableNow([entry("x", 5, after)], env("3"))).toHaveLength(1);
    expect(notices.countableNow([entry("y", 2, before)], env("3"))).toHaveLength(1);
  });

  it("counts everything when setup does not name its step or the run start", () => {
    expect(notices.countableNow(list, {})).toHaveLength(1);
    expect(notices.countableNow(list, { FRIDAY_STEP: "3" })).toHaveLength(1);
  });

  it("the child line shows the count of what is countable", () => {
    const two = [...list, entry("z", 3, before)];
    const lines = notices.summaryLines(two, {
      env: { ...env("3"), FRIDAY_SUMMARY_OWNER: "setup" },
    });
    expect(lines.join("\n")).toContain("1 item open");
  });
});

describe("countableNow places a notice that carries no stage by its category", () => {
  const voice = (id: string) => ({
    id,
    kind: "voice",
    label: id,
    reason: "not downloaded",
    state: "notice",
    at: before,
  });
  const items = [voice("voice:hindi-ear"), voice("voice:whisper-model")];

  it("leaves a stage-less voice item of an earlier run out of the count at steps 3 and 4", () => {
    expect(notices.countableNow(items, env("3"))).toHaveLength(0);
    expect(notices.countableNow(items, env("4"))).toHaveLength(0);
    expect(
      notices.summaryLines(items, { env: { ...env("3"), FRIDAY_SUMMARY_OWNER: "setup" } }),
    ).toEqual([]);
  });

  it("counts it at its own step, when this run recorded it, and keeps a later item the category cannot place at the end", () => {
    expect(notices.countableNow(items, env("8"))).toHaveLength(2);
    expect(
      notices.countableNow([{ ...voice("voice:hindi-ear"), at: after }], env("3")),
    ).toHaveLength(1);
    expect(notices.countableNow([{ ...voice("voice:x"), stage: 3 }], env("3"))).toHaveLength(1);
  });
});
