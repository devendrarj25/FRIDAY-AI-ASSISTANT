/**
 * The strip and the attention row are derived from state the page already holds. These pin the pure parts:
 * the seven tiles and their link targets, "unknown" instead of 0, the four-item attention cap, and the one
 * open/closed state the Activity tile and the Activity popover share.
 */
import { describe, expect, it, vi } from "vitest";
import {
  PRICING_STALE_MS,
  STRIP_ORDER,
  activityPopover,
  activityTile,
  attentionItems,
  brainTile,
  countCooling,
  earNameOf,
  earTile,
  memoryTile,
  paidTile,
  privacyTile,
  voiceTile,
  type AttentionInput,
} from "../../src/lib/friday/models-strip";
import type { VoiceModeStatus } from "../../src/lib/friday/desktop";

const voiceStatus = (over: Record<string, unknown> = {}) =>
  ({
    mode: "auto",
    earMode: "auto",
    speakerMode: "hybrid",
    local: {
      stt: { engine: "faster-whisper", model: "small", ready: true, available: true },
      tts: {
        ok: true,
        chain: [
          { id: "supertonic-3", state: "ready", role: "primary" },
          { id: "edge", state: "ready", role: "fallback" },
        ],
      },
    },
    ...over,
  }) as unknown as VoiceModeStatus;

describe("strip tiles", () => {
  it("has seven tiles in a fixed order, each with a target and a spoken name", () => {
    expect(STRIP_ORDER).toEqual(["brain", "ear", "voice", "privacy", "paid", "memory", "activity"]);
    const tiles = [
      brainTile({ loaded: false, bridge: false, resolution: null, routeMode: "auto", models: [] }),
      earTile({ phase: "offline", status: null, privacyMode: false }),
      voiceTile({ phase: "offline", status: null, privacyMode: false }),
      privacyTile({ qualityTarget: "balanced", voicePrivacy: false }),
      paidTile({ paidAccess: false, killSwitch: false, grantScope: "none", grantUntil: 0 }),
      memoryTile({ bridge: false, runtimes: [], sizeGb: () => 0, vramTotalGb: 0 }),
      activityTile([]),
    ];
    expect(tiles.map((t) => t.id)).toEqual([...STRIP_ORDER]);
    for (const t of tiles) expect(t.targetName.length).toBeGreaterThan(3);
    const targets = Object.fromEntries(tiles.map((t) => [t.id, t.target]));
    expect(targets).toMatchObject({
      brain: { section: "chat", open: "now" },
      ear: { section: "voice", open: "pipeline" },
      voice: { section: "voice", open: "pipeline" },
      privacy: { section: "limits", open: "privacy" },
      paid: { section: "limits", open: "billing" },
      memory: { section: "local", open: "runtime" },
      activity: "activity",
    });
  });

  it("says unknown (never 0) when the desktop is not connected or nothing was read", () => {
    const brain = brainTile({
      loaded: false,
      bridge: false,
      resolution: null,
      routeMode: "auto",
      models: [],
    });
    expect(brain).toMatchObject({ value: "unknown", unknown: true });
    expect(earTile({ phase: "offline", status: null, privacyMode: false })).toMatchObject({
      value: "unknown",
      unknown: true,
    });
    expect(earTile({ phase: "loading", status: null, privacyMode: false }).value).toBe("...");
    expect(voiceTile({ phase: "error", status: null, privacyMode: false }).unknown).toBe(true);
    const memory = memoryTile({ bridge: false, runtimes: [], sizeGb: () => 0, vramTotalGb: 0 });
    expect(memory).toMatchObject({ value: "unknown", unknown: true });
    expect(memory.value).not.toMatch(/^0/);
  });

  it("names the ear and the voice from the one voice read", () => {
    const status = voiceStatus();
    expect(earTile({ phase: "ready", status, privacyMode: false })).toMatchObject({
      value: "Whisper small",
      tone: "accent",
    });
    expect(voiceTile({ phase: "ready", status, privacyMode: false })).toMatchObject({
      value: "FRIDAY Voice",
    });
    expect(earNameOf("faster-whisper", "small")).toBe("Whisper small");
    expect(earNameOf("vosk", "en-small")).toBe("en-small");
  });

  it("names the Windows voice in words, whichever id the worker reports it by", () => {
    for (const id of ["sapi", "windows-sapi"]) {
      const status = voiceStatus({
        local: { stt: null, tts: { ok: true, chain: [{ id, state: "ready", role: "last" }] } },
      });
      const tile = voiceTile({ phase: "ready", status, privacyMode: false });
      expect(tile.value).toBe("System voice");
      expect(tile.sub).toContain("system speech");
    }
  });

  it("names the voice the Voice tab names, when one is known", () => {
    const status = voiceStatus();
    const now = { name: "Online voice", place: "Hosted by Microsoft" };
    expect(voiceTile({ phase: "ready", status, privacyMode: false, now })).toMatchObject({
      value: "Online voice",
      sub: "Hosted by Microsoft - Speaking: Hybrid",
    });
    // Before the state is read the tile still says so.
    expect(voiceTile({ phase: "loading", status: null, privacyMode: false, now }).unknown).toBe(
      true,
    );
  });

  it("never says 'This PC' for a voice that may send text away", () => {
    const status = voiceStatus({
      local: {
        stt: null,
        tts: { ok: true, chain: [{ id: "edge", state: "ready", role: "primary" }] },
      },
    });
    const tile = voiceTile({ phase: "ready", status, privacyMode: false });
    expect(tile.sub).not.toContain("This PC");
    expect(tile.sub).toContain("Microsoft");
    expect(earTile({ phase: "ready", status, privacyMode: false }).value).toBe("Not set");
  });

  it("privacy follows the Private quality target and the voice privacy mode", () => {
    expect(privacyTile({ qualityTarget: "private", voicePrivacy: true }).value).toBe("Private");
    expect(privacyTile({ qualityTarget: "private", voicePrivacy: false }).value).toBe(
      "Private (chat)",
    );
    expect(privacyTile({ qualityTarget: "balanced", voicePrivacy: true }).value).toBe(
      "Private (voice)",
    );
    expect(privacyTile({ qualityTarget: "balanced", voicePrivacy: false }).value).toBe("Standard");
  });

  it("paid is Off by default, shows a timed grant, and the kill switch wins", () => {
    const base = { grantScope: "timed", grantUntil: 0 };
    expect(paidTile({ ...base, paidAccess: false, killSwitch: false }).value).toBe("Off");
    expect(
      paidTile({ ...base, paidAccess: true, killSwitch: false, grantUntil: 1_000_000 }).value,
    ).toMatch(/^On - until \d/);
    expect(
      paidTile({ ...base, paidAccess: true, killSwitch: false, grantScope: "always" }).value,
    ).toBe("On");
    expect(paidTile({ ...base, paidAccess: true, killSwitch: true }).value).toBe("Kill switch ON");
  });

  it("memory counts loaded models and shows a VRAM meter only when it is known", () => {
    const loaded = memoryTile({
      bridge: true,
      runtimes: [{ modelId: "a", state: "Running", vramGb: 4, ramGb: 1 }],
      sizeGb: () => 0,
      vramTotalGb: 8,
    });
    expect(loaded.value).toBe("5 GB loaded");
    expect(loaded.meter?.percent).toBe(50);
    expect(memoryTile({ bridge: true, runtimes: [], sizeGb: () => 0, vramTotalGb: 8 }).value).toBe(
      "Nothing loaded",
    );
  });

  it("activity counts active jobs, running and paused", () => {
    expect(activityTile([]).value).toBe("No downloads");
    const tile = activityTile([
      { phase: "Downloading", progress: 40 },
      { phase: "Downloading", progress: 20, paused: true },
      { phase: "Done", progress: 100 },
    ]);
    expect(tile.value).toBe("2 downloads");
    expect(tile.sub).toBe("1 running, 1 paused");
    expect(tile.meter?.percent).toBe(30);
  });

  it("the activity popover state is one shared open flag", () => {
    const seen = vi.fn();
    const stop = activityPopover.subscribe(seen);
    activityPopover.set(true);
    activityPopover.set(true);
    expect(activityPopover.getSnapshot()).toBe(true);
    activityPopover.toggle();
    expect(activityPopover.getSnapshot()).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("needs attention", () => {
  const calm: AttentionInput = {
    bridge: true,
    registryLoaded: true,
    noChatModel: false,
    noCloudProvider: false,
    runnersStopped: [],
    keyProblems: [],
    quarantined: 0,
    cooling: 0,
    voiceNotReady: [],
    pricingAgeMs: 1000,
    updates: 0,
  };

  it("is empty when nothing needs attention", () => {
    expect(attentionItems(calm)).toEqual([]);
  });

  it("names each problem with one fix that jumps to the block that owns it", () => {
    const items = attentionItems({
      ...calm,
      noChatModel: true,
      noCloudProvider: true,
      runnersStopped: [{ id: "ollama", name: "Ollama" }],
      keyProblems: [{ id: "openai", name: "OpenAI" }],
      quarantined: 1,
      cooling: 2,
      voiceNotReady: ["the ear", "the voice"],
      pricingAgeMs: PRICING_STALE_MS + 1,
      updates: 3,
    });
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(Object.keys(byId)).toEqual([
      "no-chat-model",
      "no-cloud",
      "runners",
      "key-openai",
      "quarantined",
      "cooling",
      "voice-files",
      "pricing",
      "updates",
    ]);
    expect(byId["no-chat-model"]!.fix).toMatchObject({
      kind: "jump",
      target: { section: "local", open: "get" },
    });
    expect(byId["quarantined"]!.text).toBe("1 model quarantined");
    expect(byId["cooling"]!.text).toBe("2 models cooling down");
    expect(byId["voice-files"]!.text).toBe("Voice files missing: the ear and the voice");
    expect(byId["updates"]!.fix).toMatchObject({ target: { section: "local", open: "installed" } });
  });

  it("offline offers a refresh, and an unread model list does not claim there is no model", () => {
    const offline = attentionItems({
      ...calm,
      bridge: false,
      noChatModel: true,
      registryLoaded: false,
    });
    expect(offline.map((i) => i.id)).toEqual(["offline"]);
    expect(offline[0]!.fix.kind).toBe("refresh");
  });

  it("pricing is flagged only when its age is known and past a day", () => {
    expect(attentionItems({ ...calm, pricingAgeMs: null })).toEqual([]);
    expect(attentionItems({ ...calm, pricingAgeMs: PRICING_STALE_MS })).toEqual([]);
  });

  it("names the stopped engines in one line, however many there are", () => {
    const stopped = (names: string[]) =>
      attentionItems({
        ...calm,
        runnersStopped: names.map((name) => ({ id: name.toLowerCase(), name })),
      });
    expect(stopped(["Ollama"])).toMatchObject([{ id: "runners", text: "Ollama is stopped" }]);
    const many = stopped(["Ollama", "LM Studio", "vLLM"]);
    expect(many).toHaveLength(1);
    expect(many[0]!.text).toBe("3 engines are stopped");
    expect(many[0]!.detail).toContain("Ollama, LM Studio, vLLM");
  });

  it("counts cooling models without counting the quarantined ones twice", () => {
    expect(
      countCooling(
        [
          { id: "a", coolingDown: true },
          { id: "b", coolingDown: true },
          { id: "c", coolingDown: false },
        ],
        new Set(["b"]),
      ),
    ).toEqual({ quarantined: 1, cooling: 1 });
  });
});
