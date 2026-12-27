/** The model chip of both windows and the reasons of the voice window (pure). */
import { describe, expect, it } from "vitest";
import { quickPick } from "../../src/lib/friday/model-quick-pick";
import { VOICE_ROUTE_DEFAULT, type RegistryModel } from "../../src/lib/friday/model-registry";
import { voiceNotices } from "../../src/components/friday/voice-notices-model";

const model = (id: string, type: "local" | "cloud", over: Partial<RegistryModel> = {}) =>
  ({ id, label: id, type, available: true, eligible: true, ...over }) as RegistryModel;
const state = (over: Record<string, unknown> = {}) =>
  ({
    at: 1,
    models: [model("qwen", "local"), model("gem", "cloud")],
    routeMode: "auto",
    selected: [],
    strategy: "auto",
    manualFallback: "same-place",
    voiceRoute: { ...VOICE_ROUTE_DEFAULT, ids: [] },
    ...over,
  }) as unknown as Parameters<typeof quickPick>[0];

describe("the model chip", () => {
  it("says the mode, then the model that answered or the pick", () => {
    expect(quickPick(state(), "chat").text).toBe("Auto");
    expect(quickPick(state(), "chat", { used: "qwen3.5:4b" }).text).toBe("Auto · qwen3.5:4b");
    expect(quickPick(state({ routeMode: "manual", selected: ["gem"] }), "chat").text).toBe(
      "Manual · gem",
    );
    expect(quickPick(state({ routeMode: "multi", selected: ["gem", "qwen"] }), "chat").text).toBe(
      "Multi · 2 models",
    );
  });

  it("voice follows the chat until it has a choice of its own, and the voice mode goes first", () => {
    const follow = state({ routeMode: "cloud-only" });
    expect(quickPick(follow, "voice")).toMatchObject({ text: "Cloud" });
    expect(quickPick(follow, "voice").title).toContain("same as chat");
    const own = state({
      routeMode: "cloud-only",
      voiceRoute: { ...VOICE_ROUTE_DEFAULT, follow: false, mode: "manual", ids: ["qwen"] },
    });
    expect(quickPick(own, "voice").text).toBe("Manual · qwen");
    expect(quickPick(own, "chat").text).toBe("Cloud");
    expect(quickPick(own, "voice", { stage: "local" }).text).toBe("Local · qwen");
    expect(quickPick(own, "voice", { stage: "auto" }).text).toBe("Manual · qwen");
  });

  it("names what is missing instead of a model that cannot answer", () => {
    const cloudOnly = state({ routeMode: "local-only", models: [model("gem", "cloud")] });
    expect(quickPick(cloudOnly, "chat")).toMatchObject({
      text: "Local · no model",
      fault: { repair: "get" },
    });
    expect(
      quickPick(state({ routeMode: "cloud-only", models: [model("q", "local")] }), "chat").fault,
    ).toMatchObject({ repair: "connect" });
    expect(quickPick(state({ routeMode: "manual" }), "chat").fault).toMatchObject({
      repair: "pick",
    });
    const cooling = state({
      routeMode: "manual",
      selected: ["gem"],
      models: [
        model("gem", "cloud", { eligible: false, disabledReason: "limit used up" }),
        model("qwen", "local"),
      ],
    });
    expect(quickPick(cooling, "chat").fault?.line).toContain("limit used up");
    // Before the list was read there is nothing to claim.
    expect(quickPick(state({ at: 0, models: [] }), "chat").fault).toBeNull();
    expect(quickPick(state({ models: [] }), "chat").fault).toMatchObject({ repair: "get" });
  });
});

describe("why she cannot hear, think or speak", () => {
  const fine = {
    stopped: false,
    paused: false,
    muted: false,
    heldByCall: false,
    serviceUp: true,
    model: null,
    speakReplies: true,
    voiceFailed: "",
    fixShown: false,
  };
  const ids = (over: Partial<typeof fine> | Record<string, unknown>) =>
    voiceNotices({ ...fine, ...over } as never).map((row) => row.id);

  it("says nothing while all is well, and before anything was asked", () => {
    expect(ids({})).toEqual([]);
    expect(ids({ serviceUp: null })).toEqual([]);
  });

  it("every state has its line and one press", () => {
    expect(ids({ stopped: true, muted: true, paused: true })).toEqual(["resume-all"]);
    expect(ids({ paused: true, muted: true })).toEqual(["resume"]);
    expect(ids({ muted: true, heldByCall: true })).toEqual(["unmute"]);
    expect(ids({ heldByCall: true })).toEqual(["listen-in-call"]);
    expect(voiceNotices({ ...fine, heldByCall: true })[0]!.label).toBe("Listen anyway");
    expect(ids({ serviceUp: false })).toEqual(["restart-service"]);
    expect(ids({ model: { line: "x", repair: "get", label: "y" } })).toEqual(["get-model"]);
    expect(ids({ model: { line: "x", repair: "connect", label: "y" } })).toEqual(["connect-model"]);
    expect(ids({ model: { line: "x", repair: "pick", label: "y" } })).toEqual(["choose-model"]);
    expect(ids({ speakReplies: false })).toEqual(["speak-replies"]);
    expect(ids({ voiceFailed: "voice output failed" })).toEqual(["fix-voice"]);
    expect(ids({ voiceFailed: "voice output failed", fixShown: true })).toEqual([]);
    for (const row of voiceNotices({
      ...fine,
      heldByCall: true,
      serviceUp: false,
      speakReplies: false,
    }))
      expect(row.line && row.label).toBeTruthy();
  });
});
