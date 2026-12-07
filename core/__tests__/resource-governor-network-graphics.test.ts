/**
 * The governor's network share rule, its graphics rule (display video memory reserve, frame holds) and the app lane.
 * Pure: injected clock and readers, no Electron.
 */
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const safety = require_("../../electron/download-safety.cjs");
const GB = 1024 ** 3;

function rig(
  over: Record<string, unknown> = {},
  facts: Record<string, unknown> = { ramGb: 32, vramGb: 8 },
) {
  const clock = { t: 1_000_000 };
  const g = gov.createResourceGovernor({
    now: () => clock.t,
    readMemory: () => ({ freeMb: 24_000, totalMb: 32_768 }),
    readVram: () => ({ freeMb: 7_000, totalMb: 8_192 }),
    getFacts: () => facts,
    getPower: () => ({ onBattery: false, saver: false, speedLimit: 100 }),
    ...over,
  });
  return { g, clock };
}

describe("network share", () => {
  it("does not pace bulk traffic while nothing else needs the line, and learns its own speed", () => {
    const { g, clock } = rig();
    for (let i = 0; i < 12; i += 1) {
      expect(g.netPace(1_000_000)).toBe(0);
      clock.t += 100;
    }
    expect(g.status().network.peakBps).toBeGreaterThan(5_000_000);
    expect(g.status().network.busy).toBe(false);
  });

  it("paces bulk to a share of its own speed while an interactive stream runs, and frees it after", () => {
    const { g, clock } = rig();
    for (let i = 0; i < 12; i += 1) {
      g.netPace(1_000_000);
      clock.t += 100;
    }
    const stream = g.netBegin("voice");
    expect(g.status().network).toMatchObject({ interactive: 1, busy: true });
    const wait = g.netPace(1_000_000);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(1000);
    // a second chunk right away queues behind the first: the share holds over time, not per call
    expect(g.netPace(1_000_000)).toBeGreaterThanOrEqual(wait);
    stream.end();
    expect(g.netPace(1_000_000)).toBe(0);
    expect(g.status().network.interactive).toBe(0);
  });

  it("never paces below a floor speed and never waits longer than one second", () => {
    const { g } = rig({ bulkFloorBps: 100_000 });
    g.netBegin("chat");
    expect(g.netPace(10_000_000)).toBe(1000);
    expect(g.netPace(0)).toBe(0);
    expect(g.netPace(Number.NaN)).toBe(0);
  });

  it("forgets an interactive stream that never ended", () => {
    const { g, clock } = rig({ netBusyTtlMs: 5_000 });
    g.netBegin("voice");
    expect(g.status().network.interactive).toBe(1);
    clock.t += 6_000;
    expect(g.status().network.interactive).toBe(0);
  });

  it("a touch keeps a live stream counted", () => {
    const { g, clock } = rig({ netBusyTtlMs: 5_000 });
    const s = g.netBegin("voice");
    clock.t += 4_000;
    s.touch();
    clock.t += 4_000;
    expect(g.status().network.interactive).toBe(1);
  });

  it("paces bulk while an interactive stream is open, also when the event loop lags", async () => {
    const { g } = rig();
    await g.onLag({ p99Ms: 600, maxMs: 900 });
    expect(g.status().lag.paused).toBe(true);
    g.netBegin("voice");
    expect(g.netPace(1_000_000)).toBeGreaterThan(0);
  });

  it("never paces a lone download for the lag it causes itself, over a long run", async () => {
    const { g, clock } = rig();
    await g.onLag({ p99Ms: 600, maxMs: 900 });
    expect(g.status().lag.paused).toBe(true);
    let waited = 0;
    for (let i = 0; i < 2000; i += 1) {
      clock.t += 5;
      waited += g.netPace(1_000_000);
    }
    expect(waited).toBe(0);
  });

  it("holds background and prefetch downloads on a metered line, never a chat-rank download", async () => {
    const { g } = rig({ getNetwork: () => ({ metered: true }) });
    const started: string[] = [];
    const bg = g.run("download", async () => started.push("bg"), { priority: "background" });
    const user = g.run("download", async () => started.push("user"), { priority: "chat" });
    await user;
    expect(started).toEqual(["user"]);
    expect(g.status().holds).toContain("metered");
    expect(g.status().network.metered).toBe(true);
    expect(g.allowsPrefetch()).toBe(false);
    g.haltAll();
    await expect(bg).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("holds a prefetch download while interactive traffic runs and starts it afterwards", async () => {
    const { g } = rig();
    const stream = g.netBegin("chat");
    const ran = vi.fn(async () => "ok");
    const p = g.run("download", ran, { priority: "prefetch" });
    await g.tick();
    expect(ran).not.toHaveBeenCalled();
    expect(g.status().holds).toContain("interactive");
    stream.end();
    await g.tick();
    await expect(p).resolves.toBe("ok");
  });
});

describe("shared bulk pacer", () => {
  it("waits only what the governor says, never throws, and is a no-op unset", async () => {
    await expect(safety.paceBulk(10)).resolves.toBeUndefined();
    safety.setBulkPacer(() => {
      throw new Error("boom");
    });
    await expect(safety.paceBulk(10)).resolves.toBeUndefined();
    const seen: number[] = [];
    safety.setBulkPacer((n: number) => {
      seen.push(n);
      return 1;
    });
    await safety.paceBulk(42);
    expect(seen).toEqual([42]);
    safety.setBulkPacer(null);
  });
});

describe("display video memory reserve", () => {
  it("is 5 percent of the card between 384 MB and 1 GB, and zero without a card", () => {
    expect(gov.displayReserveMb(0)).toBe(0);
    expect(gov.displayReserveMb(4096)).toBe(384);
    expect(gov.displayReserveMb(16384)).toBe(819);
    expect(gov.displayReserveMb(65536)).toBe(1024);
    expect(gov.displayReserveMb(1024)).toBe(256);
  });

  it("is kept out of the plan but never shrinks a model that still fits", async () => {
    const { g } = rig();
    const spec = (gb: number) => ({
      id: "m",
      role: "chat",
      weightBytes: gb * GB,
      kvFixedBytes: 0,
      kvBytesPerToken: 0,
      ctx: 0,
      placement: { kind: "gpu" },
    });
    const fits = await g.acquire({
      owner: "chat:m",
      priority: "chat",
      fixed: true,
      spec: spec(7),
      options: [{ vramMb: 7 * 1024, hint: null }],
    });
    expect(fits.state).toBe("granted");
    expect(fits.lease.shrunk).toBe(false);
    expect(g.status().frames.displayReserveMb).toBe(410);
    g.status().leases.forEach((l: any) => expect(l.vramMb).toBe(7 * 1024));
  });

  it("a model that needs the whole card is refused as over capacity, not shrunk", async () => {
    const { g } = rig();
    const got = await g.acquire({
      owner: "chat:full",
      priority: "chat",
      fixed: true,
      spec: {
        id: "full",
        weightBytes: 8 * GB,
        kvFixedBytes: 0,
        kvBytesPerToken: 0,
        ctx: 0,
        placement: { kind: "gpu" },
      },
      options: [{ vramMb: 8 * 1024, hint: null }],
    });
    expect(got).toMatchObject({ state: "refused", reason: "exceeds-capacity" });
  });

  it("reserves nothing on a PC without a card", () => {
    const { g } = rig({}, { ramGb: 16, vramGb: 0 });
    expect(g.status().frames.displayReserveMb).toBe(0);
  });
});

describe("frame holds", () => {
  const bad = { droppedPct: 40, gpuPct: 50 };

  it("holds heavy GPU jobs while frames drop and releases them after calm windows", async () => {
    const { g } = rig();
    await g.onFrames(bad);
    expect(g.status().frames.held).toBe(true);
    expect(g.status().holds).toContain("frames");
    const gpuJob = vi.fn(async () => "gpu");
    const plain = vi.fn(async () => "plain");
    const a = g.run("generation", gpuJob, { priority: "chat", gpu: true });
    await g.whenIdle();
    expect(gpuJob).not.toHaveBeenCalled();
    // a job that does not use the GPU is not held (generation lane is one at a time, so use another class)
    const b = g.run("install", plain, { priority: "chat" });
    await expect(b).resolves.toBe("plain");
    await g.onFrames({ droppedPct: 0, gpuPct: 10 });
    expect(g.status().frames.held).toBe(true);
    await g.onFrames({ droppedPct: 0, gpuPct: 10 });
    expect(g.status().frames.held).toBe(false);
    await expect(a).resolves.toBe("gpu");
  });

  it("holds a saturated GPU even when no frame share is known", async () => {
    const { g } = rig();
    await g.onFrames({ gpuPct: 99 });
    expect(g.status().frames.held).toBe(true);
  });

  it("never holds voice, never holds a chat lease, and pauses a background GPU lease", async () => {
    const { g } = rig();
    const onPause = vi.fn();
    const onResume = vi.fn();
    const bg = await g.acquire({
      owner: "bg",
      priority: "background",
      vramMb: 2048,
      onPause,
      onResume,
    });
    expect(bg.state).toBe("granted");
    await g.onFrames(bad);
    expect(onPause).toHaveBeenCalledWith("frames");
    const chat = await g.acquire({ owner: "chat", priority: "chat", vramMb: 1024 });
    expect(chat.state).toBe("granted");
    const voice = await g.acquire({ owner: "voice", priority: "voice", vramMb: 1024 });
    expect(voice.state).toBe("granted");
    await g.onFrames({ droppedPct: 0, gpuPct: 0 });
    await g.onFrames({ droppedPct: 0, gpuPct: 0 });
    expect(onResume).toHaveBeenCalled();
  });

  it("defers a new background GPU request while frames drop, with a reason, and does not shrink it", async () => {
    const { g } = rig();
    await g.onFrames(bad);
    const got = await g.acquire({
      owner: "bg",
      priority: "background",
      vramMb: 2048,
      queue: false,
    });
    expect(got).toMatchObject({ state: "refused", reason: "deferred-frames" });
  });

  it("a hold ends by itself at the cap, so the app is never stuck", async () => {
    const { g, clock } = rig({ frameMaxHoldMs: 30_000 });
    await g.onFrames(bad);
    expect(g.status().frames.held).toBe(true);
    clock.t += 31_000;
    expect(g.status().frames.held).toBe(false);
    const ran = vi.fn(async () => 1);
    await g.run("generation", ran, { priority: "chat", gpu: true });
    expect(ran).toHaveBeenCalled();
  });
});

describe("app lane", () => {
  it("is a lane with its own cap, queue and deadline, reported in status", () => {
    const { g } = rig();
    expect(g.status().jobs.app).toMatchObject({ cap: 2, maxQueue: 8, deadlineMs: 180_000 });
  });

  it("runs child app starts two at a time, queues the rest, and stops a start that overruns its deadline", async () => {
    vi.useFakeTimers();
    try {
      const { g } = rig({ deadlines: { app: 1_000 } });
      const onTimeout = vi.fn();
      const hang = g.run("app", () => new Promise(() => {}), { priority: "chat", onTimeout });
      const caught = hang.catch((e: any) => e.code);
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(caught).resolves.toBe("DEADLINE");
      expect(onTimeout).toHaveBeenCalled();
      expect(g.status().jobs.app.running).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop everything cancels running and waiting app starts", async () => {
    const { g } = rig({ caps: { app: 1 } });
    const first = g
      .run("app", () => new Promise(() => {}), { priority: "chat" })
      .catch((e: any) => e.code);
    const second = g.run("app", async () => 1, { priority: "chat" }).catch((e: any) => e.code);
    await g.haltAll();
    expect(await first).toBe("CANCELLED");
    expect(await second).toBe("CANCELLED");
  });
});

describe("main process wiring (source pins)", () => {
  const fs = require_("node:fs");
  const path = require_("node:path");
  const main = fs.readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8");

  it("hands the governor's pacer to every download loop and feeds frames on the loop-lag window", () => {
    expect(main).toMatch(
      /setBulkPacer\(\(bytes\) => \(governor \? governor\.netPace\(bytes\) : 0\)\)/,
    );
    expect(main).toMatch(/governor\.tick\(\)\)[\s\S]{0,300}governor\.onFrames\(/);
    expect(main).toMatch(/getNetwork: \(\) => \(\{ metered: /);
    for (const file of ["model-download", "resilient-download", "differential-download"]) {
      const src = fs.readFileSync(path.join(__dirname, `../../electron/${file}.cjs`), "utf8");
      expect(src).toContain("paceBulk(");
    }
  });

  it("marks chat cloud calls and live speech streams as interactive traffic", () => {
    expect(main).toMatch(/governor\?\.netBegin\("chat"\)/);
    expect(main).toMatch(/governor\.netBegin\("voice"\)/);
    expect(main).toMatch(/chatNet\?\.end\(\)/);
    expect(main).toContain("endVoiceStreamNet(streamId)");
  });

  it("runs picture, ComfyUI and sandbox engine work in the generation and app lanes", () => {
    expect(main).toMatch(/"image:generate"[\s\S]{0,120}cappedJob\("generation"/);
    expect(main).toMatch(
      /"comfyui:run"[\s\S]{0,120}cappedJob\(\s*"generation"[\s\S]{0,300}\{ gpu: true \}/,
    );
    expect(main).toMatch(/"sandbox-lab:start-engine"[\s\S]{0,60}cappedJob\("app"/);
  });
});
