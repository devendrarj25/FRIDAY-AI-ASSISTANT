/**
 * The desktop step acts at most once more than the plan says, and never on a blind read. A failed read after the
 * act, a used-up approval, a Stop during the backoff and a confidence of 0 must each end in one act or none.
 * Everything runs on the fake desktop with injected faults, a fake clock and a fake sleep: no real screen.
 */
import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import {
  createFakeDesktop,
  runComputerUse,
  type ActOutcome,
  type DeskWindow,
  type DesktopPort,
} from "../../src/lib/friday/self/computer-use";

const notes = (): DeskWindow => ({
  id: "notes",
  title: "Notes",
  monitor: 1,
  dpi: 144,
  crashed: false,
  sight: "uia",
  controls: [
    { id: "save", role: "button", name: "Save", value: "", bounds: { x: 10, y: 10, w: 80, h: 28 } },
  ],
});

const seed = { windows: [notes()], focusedId: "notes" };

const base = {
  level: "full" as const,
  halted: false,
  source: "chat" as const,
  now: () => 50,
  sleep: async () => undefined,
};

/** Wraps a port so every act is counted. */
function counted(port: DesktopPort, acts: string[], override?: (n: number) => ActOutcome | null) {
  return {
    state: port.state,
    perceive: port.perceive,
    act: async (...args: Parameters<DesktopPort["act"]>) => {
      acts.push(args[0].kind);
      const forced = override?.(acts.length);
      return forced ?? port.act(...args);
    },
  } satisfies DesktopPort;
}

describe("retry after act", () => {
  it("acts exactly once when the post-act perceive fails", async () => {
    const acts: string[] = [];
    // perceive 1 = before the act, perceive 2 = right after it: blind.
    const desktop = counted(createFakeDesktop(seed, { failPerceive: [2] }), acts);
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual(["click"]);
    expect(report.ok).toBe(false);
    expect(report.stoppedReason).toBe("verify-failed");
    expect(report.evidence[0]?.checked).toBe(false);
  });

  it("does not re-act a step that consumed an approval grant", async () => {
    const acts: string[] = [];
    // The act says ok but nothing on the screen changed, so the check is unmet and the screen is the same.
    const desktop = counted(createFakeDesktop(seed), acts, () => ({ ok: true, detail: "sent" }));
    let asked = 0;
    const report = await runComputerUse({
      ...base,
      level: "balanced",
      request: "click Save",
      desktop,
      approve: () => {
        asked += 1;
        return true;
      },
    });
    expect(asked).toBe(1);
    expect(acts).toEqual(["click"]);
    expect(report.ok).toBe(false);
    expect(report.stoppedReason).toBe("verify-failed");
  });

  it("retries once when the perception worked and the postcondition is unmet", async () => {
    const acts: string[] = [];
    const slept: number[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    const report = await runComputerUse({
      ...base,
      request: "click Save",
      desktop,
      sleep: async (ms) => void slept.push(ms),
    });
    expect(acts).toEqual(["click", "click"]);
    expect(slept.length).toBe(1);
    expect(report.ok).toBe(true);
    expect(desktop.state.windows[0]?.controls[0]?.pressed).toBe(true);
  });

  it("retries at most once even when the second act also fails", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1, 2, 3] }), acts);
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual(["click", "click"]);
    expect(report.ok).toBe(false);
  });

  it("does not retry when the screen changed (compares content, not the counter)", async () => {
    const acts: string[] = [];
    const port = createFakeDesktop(seed);
    // The act changes the screen (the field shows new text) but the Save check stays unmet.
    const desktop = counted(port, acts, () => {
      port.state.windows[0]!.controls[0]!.value = "changed";
      return { ok: true, detail: "sent" };
    });
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual(["click"]);
    expect(report.ok).toBe(false);
  });

  it("acts once when a click returns ok but the screen text did not change", async () => {
    const acts: string[] = [];
    // The real port shape: the act worked, the value is not exposed, so the next read looks identical.
    const desktop = counted(createFakeDesktop(seed), acts, () => ({ ok: true, detail: "sent" }));
    const report = await runComputerUse({ ...base, request: "click Send", desktop });
    expect(acts).toEqual(["click"]);
    expect(report.ok).toBe(false);
    expect(report.stoppedReason).toBe("verify-failed");
  });

  it("acts once when a type step returns ok but the typed text is not visible", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed), acts, () => ({ ok: true, detail: "typed" }));
    const report = await runComputerUse({ ...base, request: "type hello into Save", desktop });
    expect(acts).toEqual(["type"]);
    expect(report.ok).toBe(false);
    expect(report.stoppedReason).toBe("verify-failed");
  });

  it("still retries once when the act itself failed", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual(["click", "click"]);
    expect(report.ok).toBe(true);
  });

  it("still retries a read-only step whose check is unmet", async () => {
    const acts: string[] = [];
    // A read that did not work (its check is unmet) and left the screen as it was is safe to repeat.
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    const report = await runComputerUse({ ...base, request: "paste", desktop });
    expect(acts).toEqual(["clipboard-read", "clipboard-read"]);
    expect(report.stoppedReason).not.toBe("halted");
  });

  it("removes its abort listener when the backoff sleep ends normally", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    const controller = new AbortController();
    const before = getEventListeners(controller.signal, "abort").length;
    const report = await runComputerUse({
      ...base,
      request: "click Save",
      desktop,
      signal: controller.signal,
      sleep: async () => undefined,
    });
    expect(acts).toEqual(["click", "click"]);
    expect(report.ok).toBe(true);
    expect(getEventListeners(controller.signal, "abort").length).toBe(before);
  });

  it("a halt during the retry backoff stops before the second act", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    let halted = false;
    const report = await runComputerUse({
      ...base,
      request: "click Save",
      desktop,
      isHalted: () => halted,
      sleep: async () => {
        halted = true;
      },
    });
    expect(acts).toEqual(["click"]);
    expect(report.ok).toBe(false);
    expect(report.stoppedReason).toBe("halted");
    expect(report.lines.join(" ")).toContain("Stop everything is on.");
  });

  it("an abort during the backoff ends the wait at once, even when the sleep never returns", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failAct: [1] }), acts);
    const controller = new AbortController();
    const report = await runComputerUse({
      ...base,
      request: "click Save",
      desktop,
      signal: controller.signal,
      sleep: () => {
        controller.abort();
        return new Promise<void>(() => undefined);
      },
    });
    expect(acts).toEqual(["click"]);
    expect(report.stoppedReason).toBe("cancelled");
  });
});

describe("confidence 0", () => {
  it("confidence 0 blocks acting with the too-uncertain ask line", async () => {
    const acts: string[] = [];
    // No window: the read has source none and confidence 0.
    const desktop = counted(createFakeDesktop(), acts);
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual([]);
    expect(report.ok).toBe(false);
    expect(report.needsOwner).toBe(true);
    expect(report.stoppedReason).toBe("low-confidence");
    expect(report.lines.join(" ")).toContain("The screen is too uncertain to act.");
  });

  it("a blind first read from a failed perceive blocks acting too", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop(seed, { failPerceive: [1] }), acts);
    const report = await runComputerUse({ ...base, request: "click Save", desktop });
    expect(acts).toEqual([]);
    expect(report.stoppedReason).toBe("low-confidence");
  });

  it("file-read is still allowed at confidence 0", async () => {
    const acts: string[] = [];
    const desktop = counted(createFakeDesktop({ files: { "notes.txt": "hello" } }), acts);
    const report = await runComputerUse({ ...base, request: "read file notes.txt", desktop });
    expect(acts).toEqual(["file-read"]);
    expect(report.ok).toBe(true);
  });
});
