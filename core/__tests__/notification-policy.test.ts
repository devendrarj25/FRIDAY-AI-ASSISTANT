/**
 * The notification policy: what is classified as noise, how a condition is keyed, when it is raised again, how long it
 * stays quiet after the owner dealt with it, and how popups are queued. All pure, no clock and no storage.
 */
import { describe, expect, it } from "vitest";
import {
  ACK_COOLDOWN_MS,
  AckBook,
  QUEUE_MAX_PER_MINUTE,
  QUEUE_MAX_VISIBLE,
  QUEUE_SPACING_MS,
  RESTART_QUIET_MS,
  ToastQueue,
  VOICE_HEAL_KERNEL_QUIET_MS,
  classifyNotice,
  isBlockingRestartReason,
  kernelRestartAllowed,
  noticeKey,
  noticeSubject,
  reasonsHash,
  restartNoticeDecision,
  selfProblemRaises,
  shouldReRaise,
} from "../../src/lib/friday/notification-policy";

const facts = (over: Partial<Parameters<typeof classifyNotice>[0]>) => ({
  id: "x:y",
  source: "Doctor",
  level: "warn" as const,
  ...over,
});

describe("classes", () => {
  it("hot reloads, optional packs and offline counts are internal noise and never shown", () => {
    expect(
      classifyNotice(facts({ id: "toast:reloaded-skills", source: "App", level: "success" })),
    ).toBe("internal-noise");
    for (const pack of ["w64devkit", "jdk", "mingit", "gh", "d2", "graphviz"]) {
      expect(classifyNotice(facts({ id: `doctor:${pack}:Missing`, level: "error" }))).toBe(
        "internal-noise",
      );
      expect(classifyNotice(facts({ id: `self:doctor:${pack}:Missing`, level: "error" }))).toBe(
        "internal-noise",
      );
    }
    expect(
      classifyNotice(
        facts({
          id: "self:capabilities:offline:info",
          title: "4 capability/capabilities are offline",
          level: "info",
        }),
      ),
    ).toBe("internal-noise");
    expect(
      classifyNotice(facts({ id: "a:b", title: "Voice engine not checked yet", level: "info" })),
    ).toBe("internal-noise");
  });

  it("a failed kernel is blocking; an approval and a route are needing action; a result is information", () => {
    expect(classifyNotice(facts({ id: "doctor:kernel:Missing", level: "error" }))).toBe("blocking");
    expect(
      classifyNotice(facts({ id: "toast:kernel-recover", source: "App", level: "error" })),
    ).toBe("blocking");
    expect(
      classifyNotice(facts({ id: "gov:1:review", level: "action", source: "Self-management" })),
    ).toBe("needs-action");
    expect(classifyNotice(facts({ id: "toast:Saved", source: "App", level: "success" }))).toBe(
      "useful-info",
    );
    expect(
      classifyNotice(facts({ id: "update:stable:1", level: "info", route: "/settings" })),
    ).toBe("needs-action");
  });

  it("only broken, non-doctor, non-noise findings of the self assessment may raise a notice", () => {
    expect(selfProblemRaises({ id: "doctor:kernel", severity: "critical" })).toBe(false);
    expect(selfProblemRaises({ id: "capabilities:offline", severity: "info" })).toBe(false);
    expect(selfProblemRaises({ id: "models:cooldown", severity: "warning" })).toBe(false);
    expect(selfProblemRaises({ id: "models:none", severity: "warning" })).toBe(true);
    expect(selfProblemRaises({ id: "map:voice", severity: "critical" })).toBe(true);
  });
});

describe("keys, re-raise and acknowledgement", () => {
  it("the key ignores status, level, counts and stamps", () => {
    expect(noticeSubject("doctor:kernel:Warning")).toBe("doctor:kernel");
    expect(noticeSubject("doctor:kernel:Missing")).toBe("doctor:kernel");
    expect(noticeSubject("network:offline:1760000000000")).toBe("network:offline");
    expect(noticeKey("Doctor", "doctor:kernel:Error")).toBe(
      noticeKey("Doctor", "doctor:kernel:Warning"),
    );
    expect(noticeKey("Self-management", "gov:12:review")).toBe("self-management:gov:12");
  });

  it("raises again only when the level rises or the title changes, never on a detail-only change", () => {
    const base = { level: "warn" as const, title: "Voice" };
    expect(shouldReRaise(undefined, base)).toBe(true);
    expect(shouldReRaise(base, { ...base })).toBe(false);
    expect(shouldReRaise(base, { level: "error", title: "Voice" })).toBe(true);
    expect(shouldReRaise({ level: "error", title: "Voice" }, base)).toBe(false);
    expect(shouldReRaise(base, { level: "warn", title: "Voice engine" })).toBe(true);
  });

  it("an acknowledged condition stays quiet for six hours unless it got worse, and a cleared cause resets it", () => {
    const book = new AckBook();
    book.acknowledge("doctor:doctor:kernel", "warn", 1000);
    expect(book.quiet("doctor:doctor:kernel", "warn", 2000)).toBe(true);
    expect(book.quiet("doctor:doctor:kernel", "error", 2000)).toBe(false);
    expect(book.quiet("doctor:doctor:kernel", "warn", 1000 + ACK_COOLDOWN_MS)).toBe(false);
    // It survives a restart: the book round-trips through JSON.
    const restored = new AckBook(JSON.parse(JSON.stringify(book.toJSON())));
    expect(restored.quiet("doctor:doctor:kernel", "warn", 2000)).toBe(true);
    restored.clear("doctor:doctor:kernel");
    expect(restored.quiet("doctor:doctor:kernel", "warn", 2000)).toBe(false);
  });
});

describe("the popup queue", () => {
  const item = (
    cls: "needs-action" | "blocking" | "useful-info" = "needs-action",
    durationMs = 6000,
  ) => ({
    payload: Math.random(),
    cls,
    durationMs,
  });

  it("releases one at a time, spaced, and never more than two on screen", () => {
    const q = new ToastQueue<number>();
    for (let i = 0; i < 3; i += 1) q.enqueue(item());
    expect(q.drain(0)).not.toBeNull();
    expect(q.drain(100)).toBeNull(); // spacing
    expect(q.drain(QUEUE_SPACING_MS)).not.toBeNull();
    expect(q.drain(QUEUE_SPACING_MS * 2)).toBeNull(); // two on screen
    expect(QUEUE_MAX_VISIBLE).toBe(2);
    expect(q.nextAt(QUEUE_SPACING_MS * 2)).toBe(6000); // when the first one's time is over
    expect(q.drain(6001)).not.toBeNull();
  });

  it("caps a minute at five; the overflow collapses into a count and a blocking notice is not capped", () => {
    const q = new ToastQueue<number>();
    let now = 0;
    for (let i = 0; i < QUEUE_MAX_PER_MINUTE; i += 1) {
      q.enqueue(item("needs-action", 100));
      expect(q.drain((now += QUEUE_SPACING_MS))).not.toBeNull();
    }
    q.enqueue(item());
    q.enqueue(item());
    expect(q.drain((now += QUEUE_SPACING_MS))).toBeNull();
    expect(q.pending).toBe(0);
    expect(q.takeOverflow()).toBe(2);
    expect(q.takeOverflow()).toBe(0);
    q.enqueue(item("blocking"));
    expect(q.drain(now + QUEUE_SPACING_MS)).not.toBeNull();
  });

  it("a blocking notice jumps the queue but never displaces what is already shown", () => {
    const q = new ToastQueue<string>();
    q.enqueue({ payload: "a", cls: "needs-action", durationMs: 6000 });
    q.enqueue({ payload: "b", cls: "needs-action", durationMs: 6000 });
    q.enqueue({ payload: "kernel", cls: "blocking", durationMs: 6000 });
    expect(q.drain(0)?.payload).toBe("kernel");
    expect(q.drain(QUEUE_SPACING_MS)?.payload).toBe("a");
  });

  it("a dismissed popup that is still waiting leaves the queue", () => {
    const q = new ToastQueue<string>();
    q.enqueue({ payload: "a", cls: "needs-action", durationMs: 6000 });
    q.remove((p) => p === "a");
    expect(q.pending).toBe(0);
  });
});

describe("restart notice and kernel restarts", () => {
  it("stays quiet in the first 90 s of a start unless the reason is blocking, and respects a closed notice", () => {
    expect(
      restartNoticeDecision({ sinceAppStartMs: 5000, blocking: false, acknowledged: false }),
    ).toEqual({
      action: "later",
      inMs: RESTART_QUIET_MS - 5000 + 500,
    });
    expect(
      restartNoticeDecision({ sinceAppStartMs: 5000, blocking: true, acknowledged: false }),
    ).toEqual({
      action: "show",
    });
    expect(
      restartNoticeDecision({
        sinceAppStartMs: RESTART_QUIET_MS,
        blocking: false,
        acknowledged: false,
      }),
    ).toEqual({
      action: "show",
    });
    expect(
      restartNoticeDecision({ sinceAppStartMs: 999_999, blocking: false, acknowledged: true }),
    ).toEqual({
      action: "skip",
    });
    expect(isBlockingRestartReason("The graphics fallback needs a restart")).toBe(true);
    expect(isBlockingRestartReason("New Python packages were installed for this version")).toBe(
      false,
    );
    expect(reasonsHash(["a", "b"])).toBe(reasonsHash(["b", "a"]));
    expect(reasonsHash(["a"])).not.toBe(reasonsHash(["a", "b"]));
  });

  it("the voice self-heal does not restart the service in the first three minutes or while it is healthy", () => {
    const base = {
      reason: "voice-heal",
      sinceBootMs: VOICE_HEAL_KERNEL_QUIET_MS + 1,
      healthOk: false,
    };
    expect(kernelRestartAllowed({ ...base, sinceBootMs: 1000 })).toBe(false);
    expect(kernelRestartAllowed({ ...base, healthOk: true })).toBe(false);
    expect(kernelRestartAllowed({ ...base, healthOk: null })).toBe(true);
    expect(kernelRestartAllowed(base)).toBe(true);
    expect(kernelRestartAllowed({ reason: "owner", sinceBootMs: 0, healthOk: true })).toBe(true);
  });
});
