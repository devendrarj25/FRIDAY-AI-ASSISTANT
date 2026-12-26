/** When a frame was heard is counted on the audio itself: a busy page delivers it late, never squeezed together. */
import { describe, expect, it } from "vitest";
import { CaptureStamper, PcmRing } from "../../src/lib/friday/pcm-capture";

describe("the capture clock", () => {
  it("frames that waited behind a busy page keep the times they were heard at", () => {
    const clock = new CaptureStamper();
    for (let t = 20; t <= 1000; t += 20) expect(clock.stamp(20, t)).toBe(t);
    // 600 ms of stall: thirty frames arrive in one moment.
    const late = Array.from({ length: 30 }, () => clock.stamp(20, 1600));
    expect(late).toEqual(Array.from({ length: 30 }, (_, i) => 1020 + i * 20));
    expect(clock.stamp(20, 1620)).toBe(1620);
  });

  it("the first frame, and every frame, is never from the future", () => {
    const clock = new CaptureStamper();
    expect(clock.stamp(20, 5)).toBe(5);
    expect(clock.stamp(20, 6)).toBe(6);
    expect(clock.stamp(20, 7)).toBe(7);
  });

  it("after a real gap (the context paused) the clock catches up within about a second", () => {
    const clock = new CaptureStamper();
    for (let t = 20; t <= 1000; t += 20) clock.stamp(20, t);
    let last = 0;
    let caughtUpAt = 0;
    for (let t = 6000; t <= 9000; t += 20) {
      last = clock.stamp(20, t);
      if (!caughtUpAt && t - last < 40) caughtUpAt = t;
    }
    expect(caughtUpAt).toBeLessThanOrEqual(7100);
    expect(last).toBe(9000);
  });

  it("stamps only go up, also across a reopened microphone", () => {
    const clock = new CaptureStamper();
    clock.stamp(20, 500);
    clock.restart();
    expect(clock.stamp(20, 400)).toBe(500);
    for (let t = 420; t < 900; t += 20) expect(clock.stamp(20, t)).toBe(Math.max(500, t));
    expect(clock.stamp(20, 900)).toBe(900);
  });

  it("the ring hands out only what is new", () => {
    const ring = new PcmRing(500, 1000);
    for (let i = 1; i <= 10; i += 1) ring.push(new Float32Array(160).fill(i), i * 10);
    expect(ring.takeSince(50, 0)).toHaveLength(960);
    const fresh = ring.takeSince(50, 800);
    expect(fresh).toHaveLength(160);
    expect(fresh[0]).toBe(10);
    expect(ring.takeSince(50, 5000)).toHaveLength(0);
  });
});
