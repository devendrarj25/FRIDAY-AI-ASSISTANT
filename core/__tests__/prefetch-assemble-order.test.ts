/**
 * The weights phase (scripts/assemble-weights.cjs) runs at the end of the model step: after the notices of the rows are
 * recorded, before the opt-in FRIDAY packs are built (place-build), and then the open-items summary. It is loaded guarded:
 * a missing module, FRIDAY_ASSEMBLE_WEIGHTS=0 or a failure never stops the run. Fakes only, a temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-weights-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The end of a run with every step recorded in the order it happened. */
async function end(
  options: {
    rows?: unknown[];
    env?: Record<string, string>;
    load?: () => unknown;
    wanted?: Set<string>;
  } = {},
) {
  const dir = temp();
  notices.resetListed(); // a command lists its open items once; every case here is a new command
  const order: string[] = [];
  const lines: string[] = [];
  const out = await prefetch.finishRun(
    dir,
    options.rows || [{ id: "stt-small", ok: false, error: "no route" }],
    {
      env: options.env || {},
      log: (line: string) => {
        lines.push(line);
        if (/could not be finished here|item\(s\) open/.test(line)) order.push("summary");
      },
      ...(options.wanted ? { wanted: options.wanted } : {}),
      deps: {
        load:
          options.load ||
          (() => ({
            assembleWeights: async () => {
              order.push(`assemble (notice recorded: ${notices.readNotices(dir).length > 0})`);
              return {
                rows: ["[friday] ok       FRIDAY Brain  fast friday-core · sha256 verified"],
                record: {},
              };
            },
          })),
        packs: {
          buildPacks: () => {
            order.push("packs");
            return {};
          },
          packsNote: () => ["[friday] note     packs: not requested"],
        },
      },
    },
  );
  return { dir, order, lines, text: lines.join("\n"), out };
}

describe("the weights phase sits between the notices and the packs", () => {
  it("runs after the rows are recorded as notices, before place-build, then the summary", async () => {
    const r = await end();
    expect(r.order).toEqual(["assemble (notice recorded: true)", "packs", "summary"]);
    expect(r.text).toContain("FRIDAY Brain  fast friday-core");
    expect(r.out).toBeGreaterThan(0); // the failure report of the row
    // the source says the same: the notice record, then the weights, then the packs, then the summary
    const body = source.slice(source.indexOf("async function finishRun("));
    const order = [
      "recordRowNotices(rows, { root, log })",
      "await runWeights(root",
      "packs.buildPacks({ root, ramGb: packRamGb",
      "setupNotices.summaryLinesOnce(",
    ].map((needle) => body.indexOf(needle));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("is loaded guarded, from scripts/assemble-weights.cjs, and FRIDAY_ASSEMBLE_WEIGHTS=0 skips it", async () => {
    expect(source).toContain('require("./assemble-weights.cjs")');
    expect(source).toMatch(/FRIDAY_ASSEMBLE_WEIGHTS \?\? ""\) === "0"/);
    const r = await end({ env: { FRIDAY_ASSEMBLE_WEIGHTS: "0" } });
    expect(r.order).toEqual(["packs", "summary"]);
    expect(r.text).toContain("FRIDAY_ASSEMBLE_WEIGHTS=0");
  });

  it("a FRIDAY without the module goes on quietly", async () => {
    const r = await end({
      load: () => {
        throw Object.assign(new Error("Cannot find module './assemble-weights.cjs'"), {
          code: "MODULE_NOT_FOUND",
        });
      },
    });
    expect(r.order).toEqual(["packs", "summary"]);
    expect(
      notices
        .readNotices(r.dir)
        .some((entry: { id: string }) => entry.id === "model:friday-weights-all"),
    ).toBe(false);
  });

  it("a failure is one notice, never a stop; only FRIDAY_SETUP_STRICT=1 makes it an error line", async () => {
    const boom = () => ({
      assembleWeights: async () => {
        throw new Error("disk full");
      },
    });
    const soft = await end({ load: boom });
    expect(soft.order).toEqual(["packs", "summary"]);
    const entry = notices
      .readNotices(soft.dir)
      .find((item: { id: string }) => item.id === "model:friday-weights-all");
    expect(entry.reason).toContain("disk full");
    expect(entry.repair).toContain("--phase weights");
    const hard = await end({ load: boom, env: { FRIDAY_SETUP_STRICT: "1" } });
    expect(hard.text).toContain("FAIL     FRIDAY weights were not assembled (disk full)");
  });

  it("reads the rows and notices of the real module: one line per role, a planned skip is an intentional notice", async () => {
    const dir = temp();
    const lines: string[] = [];
    const done = await prefetch.runWeights(dir, {
      env: {},
      log: (line: string) => lines.push(line),
      deps: {
        load: () => ({
          assembleWeights: () => ({
            rows: [
              { id: "brain", ok: true, line: "√ FRIDAY Brain  fast friday-core", text: "coloured" },
              { id: "voice", ok: false, line: "[friday] note     FRIDAY Voice  not on disk yet" },
            ],
            record: {},
            notices: [
              { id: "voice", label: "FRIDAY Voice", reason: "not on disk yet", intentional: false },
              { id: "memory", label: "FRIDAY Memory", reason: "Core is off", intentional: true },
            ],
            blocked: false,
          }),
        }),
      },
    });
    expect(done).toMatchObject({ ok: true, open: 1 });
    expect(lines).toEqual(["coloured", "[friday] note     FRIDAY Voice  not on disk yet"]);
    const recorded = notices.readNotices(dir);
    const voice = recorded.find(
      (entry: { id: string }) => entry.id === "model:friday-weights-voice",
    );
    expect(voice.reason).toBe("not on disk yet");
    const memory = recorded.find(
      (entry: { id: string }) => entry.id === "model:friday-weights-memory",
    );
    expect(memory.intentional).toBe(true);
  });

  it("the module that ships with FRIDAY runs on an empty folder without throwing", async () => {
    const dir = temp();
    const lines: string[] = [];
    const done = await prefetch.runWeights(dir, {
      env: { FRIDAY_GPU_FINGERPRINT: "test" },
      log: (line: string) => lines.push(line),
    });
    expect(typeof done.ok).toBe("boolean");
    expect(done.rows.length).toBeGreaterThan(0);
    expect(lines.length).toBeGreaterThan(0);
  });

  it("is not part of a run that names other phases only, and the open items print once", async () => {
    const r = await end({ wanted: new Set(["voice-models"]) });
    expect(r.order).toEqual(["summary"]);
    const child = await end({ env: { FRIDAY_SUMMARY_OWNER: "build" } });
    expect(child.text).toContain("1 item(s) open, listed at the end");
  });

  it("a fresh stamp and the record on disk make the phase one line", async () => {
    const dir = temp();
    const stamps = { now: Date.parse("2026-11-29T10:00:00Z") };
    const { mkdirSync, writeFileSync } = require_("node:fs");
    mkdirSync(path.join(dir, "models"), { recursive: true });
    writeFileSync(path.join(dir, "models", "friday-weights.json"), "{}");
    let calls = 0;
    const lines: string[] = [];
    const run = (at: number) =>
      prefetch.finishRun(dir, [], {
        env: { FRIDAY_GPU_FINGERPRINT: "test-gpu" },
        log: (line: string) => lines.push(line),
        stamps: { ...stamps, now: stamps.now + at * 60_000 },
        deps: {
          load: () => ({
            assembleWeights: async () => {
              calls += 1;
              return { rows: [], record: {} };
            },
          }),
          packs: { buildPacks: () => ({}), packsNote: () => [] },
        },
      });
    await run(0);
    expect(calls).toBe(1);
    await run(9);
    expect(calls).toBe(1);
    expect(lines.join("\n")).toContain("ok  weights  verified 9 min ago");
  });
});
