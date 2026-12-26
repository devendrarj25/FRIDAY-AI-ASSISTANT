/**
 * "Speech model taiyaar ho raha hai" is bounded: a warm status waits a soft deadline, then reports the stage and the
 * seconds, and the renderer polls until the engine is ready, fails with a cause, or the cap is reached with a cause.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { awaitSttWarm, type SttStatus } from "../../src/lib/friday/voice-stt";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const { createWarmTracker } = require_(path.join(root, "electron/stt-warm.cjs"));

describe("the shared warm-up (main process)", () => {
  it("returns settled when the run ends within the soft deadline", async () => {
    const tracker = createWarmTracker({ softMs: 500 });
    const out = await tracker.run(async () => undefined);
    expect(out.settled).toBe(true);
    expect(tracker.view()).toBeNull();
  });

  it("returns at the soft deadline with a loading view, and the run goes on", async () => {
    let t = 0;
    const tracker = createWarmTracker({ softMs: 20, now: () => t });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = await tracker.run(() => gate);
    expect(first.settled).toBe(false);
    t = 4000;
    tracker.setStage("model");
    // The new stage starts its own clock; the run's clock keeps counting from the start.
    expect(tracker.view()).toEqual({ stage: "model", elapsedMs: 4000, stageElapsedMs: 0 });
    t = 6000;
    expect(tracker.view()).toEqual({ stage: "model", elapsedMs: 6000, stageElapsedMs: 2000 });
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(tracker.view()).toBeNull();
  });

  it("a second caller joins the run instead of starting another", async () => {
    const tracker = createWarmTracker({ softMs: 10 });
    let starts = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = () => {
      starts += 1;
      return gate;
    };
    await tracker.run(start);
    await tracker.run(start);
    expect(starts).toBe(1);
    release();
  });

  it("is wired into the status call, the stages and the snapshot", () => {
    const stt = fs.readFileSync(path.join(root, "electron/stt.cjs"), "utf8");
    expect(stt).toContain("warmTracker.run(");
    expect(stt).toContain('warmTracker.setStage("engine")');
    expect(stt).toContain('warmTracker.setStage("model")');
    expect(stt).toContain("value.loading = loading");
    expect(stt).toContain("warmTracker.active()");
  });
});

const loading = (elapsedMs: number): SttStatus => ({
  available: true,
  ready: false,
  engine: "faster-whisper",
  loading: { stage: "model", elapsedMs },
});

describe("awaitSttWarm (renderer)", () => {
  it("returns a ready status untouched, with no poll", async () => {
    let polls = 0;
    const out = await awaitSttWarm(
      { available: true, ready: true, engine: "faster-whisper" },
      {
        poll: async () => {
          polls += 1;
          return loading(0);
        },
      },
    );
    expect(out.ready).toBe(true);
    expect(polls).toBe(0);
  });

  it("polls until the engine is ready and reports each stage", async () => {
    let t = 0;
    const answers: SttStatus[] = [
      loading(6000),
      loading(8000),
      { available: true, ready: true, engine: "faster-whisper" },
    ];
    const ticks: string[] = [];
    const out = await awaitSttWarm(loading(4000), {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      poll: async () => answers.shift() as SttStatus,
      onTick: (l) => ticks.push(`${l.stage}:${l.elapsedMs}`),
    });
    expect(out.ready).toBe(true);
    expect(ticks).toEqual(["model:4000", "model:6000", "model:8000"]);
  });

  it("a failure while polling ends the wait with its cause", async () => {
    const out = await awaitSttWarm(loading(1000), {
      sleep: async () => undefined,
      poll: async () => ({
        available: true,
        ready: false,
        engine: "faster-whisper",
        reason: "The speech model could not be downloaded",
      }),
    });
    expect(out.loading).toBeUndefined();
    expect(out.reason).toContain("could not be downloaded");
  });

  it("ends at the cap with a cause that names the fix route, never silently", async () => {
    let t = 0;
    const out = await awaitSttWarm(loading(0), {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      poll: async () => loading(t),
      maxMs: 60_000,
    });
    expect(out.ready).toBe(false);
    expect(out.reason).toMatch(/still starting after 60 s \(model\)/);
    // Where the speech model is seen and repaired.
    expect(out.reason).toContain("Models > Voice");
    expect(out.reason).toContain("Fix voice");
    expect(out.loading).toBeUndefined();
  });

  it("stops polling when the owner turned the voice off", async () => {
    let polls = 0;
    let wanted = true;
    await awaitSttWarm(loading(0), {
      sleep: async () => {
        wanted = false;
      },
      poll: async () => {
        polls += 1;
        return loading(0);
      },
      stillWanted: () => wanted,
    });
    expect(polls).toBe(1);
  });
});
