import { describe, expect, it } from "vitest";
import { LIVE_GUEST_WEBPREFERENCES } from "../../src/routes/browser";
import { activityUpdatedAt } from "../../src/components/friday/projects/use-projects";
import { deferEffect } from "../../src/lib/friday/defer-effect";

describe("deferred effect work", () => {
  it("waits for a microtask and skips work that was cancelled", async () => {
    const calls: string[] = [];
    const stop = deferEffect(() => calls.push("cancelled"));
    stop();
    deferEffect(() => calls.push("ran"));
    expect(calls).toEqual([]);
    await Promise.resolve();
    expect(calls).toEqual(["ran"]);
  });
});

describe("live guest webview", () => {
  it("keeps the guest isolated and sandboxed", () => {
    expect(LIVE_GUEST_WEBPREFERENCES).toContain("contextIsolation=yes");
    expect(LIVE_GUEST_WEBPREFERENCES).toContain("sandbox=yes");
    expect(LIVE_GUEST_WEBPREFERENCES).not.toContain("nodeIntegration=yes");
  });
});

describe("project activity stamp", () => {
  it("uses the injected clock", () => {
    expect(activityUpdatedAt(() => 1_700_000_000_000)).toBe(1_700_000_000_000);
  });
});
