/**
 * The Voice tab of the Models page as data (src/lib/friday/models-voice.ts): every list comes from the voice registry
 * and the facts the app already holds, a row no request is built for is "Not wired yet" and has no button, a hosted row
 * says where audio or text goes, the cloud gates mirror the provider router, and the picks are the same patches
 * Settings > Voice writes.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import {
  EAR_LANG_TABS,
  GATE_LABELS,
  MIC_RULE_LINE,
  STAGE_CAPTION,
  VOICE_LANG_TABS,
  autoVoice,
  displayName,
  earCard,
  earOrder,
  earPickOptions,
  earPickPatch,
  earRows,
  earUseLangs,
  firstFailingGate,
  gateSummary,
  gatesFor,
  helperGroups,
  laneRows,
  previewState,
  recognitionKey,
  roleEngines,
  voiceCard,
  voiceFallback,
  voicePickOptions,
  voicePickPatch,
  voiceRows,
  wakeSpeakerView,
  type LaneFacts,
  type VoiceFacts,
} from "../../src/lib/friday/models-voice";
import {
  VOICE_ENGINES,
  voiceEngineById,
  voiceInventory,
} from "../../src/lib/friday/voice-engine/voice-engine-registry";
import {
  PROVIDERS,
  UsageLedger,
  routeVoice,
} from "../../src/lib/friday/voice-engine/voice-provider-router";
import {
  manualPatch,
  speakingPickOf,
} from "../../src/components/friday/settings/voice-engines-model";
import type { VoiceModeStatus } from "../../src/lib/friday/desktop";

const voice = () => structuredClone(DEFAULT_PREFERENCES.voice);

const allInstalled = Object.fromEntries(
  VOICE_ENGINES.filter((e) => e.pinRepo).map((e) => [e.id, "/models/" + e.id]),
);

function facts(over: Partial<VoiceFacts> = {}): VoiceFacts {
  return {
    desktop: true,
    privacyMode: false,
    paidAccess: false,
    online: true,
    installed: allInstalled,
    downloading: {},
    status: null,
    statusPhase: "loading",
    voice: voice(),
    keys: {},
    speaking: {
      desktop: true,
      online: true,
      privacyMode: false,
      mode: "auto",
      billingAllowsPaid: false,
      localReady: true,
      kokoroReady: true,
      hindiLightReady: true,
      systemVoices: 2,
      browserSpeech: true,
      keys: {},
      cloud: { cloudEnabled: false, allowedProviders: [] },
    },
    ...over,
  };
}

const status = (over: Partial<VoiceModeStatus> = {}): VoiceModeStatus => ({
  ok: true,
  mode: "auto",
  privacyMode: false,
  paidAccess: false,
  hiddenLanes: 0,
  lanes: [],
  local: {
    stt: {
      engine: "faster-whisper",
      ready: true,
      available: true,
      model: "large-v3-turbo",
      moonshine: false,
      windowsSpeech: false,
      hinglishEar: false,
    },
    tts: { ok: true, chain: [{ id: "supertonic", state: "ready", role: "tts" }], hindiLight: null },
  },
  ...over,
});

const laneFacts = (over: Partial<LaneFacts> = {}): LaneFacts => ({
  voice: voice(),
  keys: {},
  paidAccess: false,
  privacyMode: false,
  usage: {},
  ...over,
});

describe("the lists come from the registry", () => {
  it("lists every ear and voice the inventory lists, and counts at run time", () => {
    const inv = voiceInventory({ installed: new Set(Object.keys(allInstalled)) });
    const ears = earRows(facts(), "any").map((r) => r.id);
    const voices = voiceRows(facts(), "any").map((r) => r.id);
    expect(ears).toEqual(inv.filter((r) => r.role === "stt").map((r) => r.id));
    expect(voices).toEqual(inv.filter((r) => r.role === "tts").map((r) => r.id));
    expect(ears.length).toBeGreaterThan(8);
    expect(voices.length).toBeGreaterThan(5);
  });

  it("filters by language from the registry's own support flags", () => {
    const hi = earRows(facts(), "hi");
    expect(
      hi.every(
        (r) => r.languages.includes("hi") || voiceEngineById.get(r.id)!.languages.hi !== "no",
      ),
    ).toBe(true);
    expect(hi.length).toBeLessThan(earRows(facts(), "any").length);
    expect(EAR_LANG_TABS.map((t) => t.label)).toEqual(["Any", "Hindi", "English", "Hinglish"]);
    expect(VOICE_LANG_TABS.map((t) => t.label)).toEqual(["All", "English", "Hindi", "Hinglish"]);
  });

  it("names a row without its parenthetical", () => {
    expect(displayName({ label: "The online voice (Edge neural voices, opt-in cloud)" })).toBe(
      "Online voice",
    );
  });
});

describe("honest rows", () => {
  it("a row no request is built for is Not wired yet and has no button", () => {
    const rows = [...earRows(facts(), "any"), ...voiceRows(facts(), "any")];
    const notWired = rows.filter((r) => r.state.label === "Not wired yet");
    expect(notWired.length).toBeGreaterThan(3);
    for (const row of notWired) {
      expect(row.action.kind).toBe("none");
      expect(row.cost).toBeNull();
      expect(row.reason).not.toBe("");
    }
    const deepgram = earRows(facts(), "any").find((r) => r.id === "deepgram-stt")!;
    expect(deepgram.state.label).toBe("Not wired yet");
  });

  it("a hosted row says where the audio or text goes and is never This PC", () => {
    const ears = earRows(facts(), "any").filter(
      (r) => voiceEngineById.get(r.id)!.runtime === "cloud",
    );
    expect(ears.length).toBeGreaterThan(3);
    for (const row of ears) {
      expect(row.place.label.startsWith("Hosted by ")).toBe(true);
      expect(row.dataLine).toBe("Audio leaves this PC");
      expect(row.leaves).toBe(true);
    }
    const edge = voiceRows(facts(), "any").find((r) => r.id === "edge-tts")!;
    expect(edge.place.label).toBe("Hosted by Microsoft");
    expect(edge.dataLine).toBe("Text leaves this PC");
    expect(edge.cost?.label).toBe("Cost unknown");
  });

  it("the Windows rungs never claim to stay on this PC", () => {
    const win = earRows(facts(), "any").find((r) => r.id === "windows-speech")!;
    expect(win.dataLine).toBe("May use an online service");
    expect(win.place.label).toBe("Windows");
    expect(win.action.kind).toBe("none");
    expect(win.state.label).toBe("Last resort");
    const browser = voiceRows(facts(), "any").find((r) => r.id === "browser-speech")!;
    expect(browser.dataLine).toBe("May use an online service");
  });

  it("cost is Free only for a local row or with an official proof; the rest says Cost unknown", () => {
    const rows = earRows(facts(), "any");
    expect(rows.find((r) => r.id === "parakeet-ear")?.cost?.label).toBe("Free");
    expect(rows.find((r) => r.id === "openai-transcribe")?.cost?.label).toBe("Cost unknown");
    expect(rows.find((r) => r.id === "groq-whisper")?.cost?.label).toBe("Cost unknown");
    const azure = voiceRows(facts(), "any").find((r) => r.id === "azure-speech-tts")!;
    expect(azure.cost?.label).toBe("Free");
    expect(azure.place.label).toBe("Hosted by Azure Speech");
  });

  it("a local ear not on disk is Not installed with a Download button; unread facts say Not read yet", () => {
    const hi = earRows(facts({ installed: {} }), "hi").find((r) => r.id === "hindi-ear")!;
    expect(hi.state.label).toBe("Not installed");
    expect(hi.action).toMatchObject({ kind: "download", modelId: "hindi-ear", busy: false });
    const busy = earRows(facts({ installed: {}, downloading: { "hindi-ear": 40 } }), "hi").find(
      (r) => r.id === "hindi-ear",
    )!;
    expect(busy.state.label).toBe("Downloading");
    expect(busy.action).toMatchObject({ kind: "download", busy: true, percent: 40 });
    const unread = earRows(facts({ installed: null }), "hi").find((r) => r.id === "hindi-ear")!;
    expect(unread.state.label).toBe("Not read yet");
    expect(unread.action.kind).not.toBe("download");
  });

  it("an online ear is switched on in Settings: a shortcut, not a Use button", () => {
    const openai = earRows(facts(), "any").find((r) => r.id === "openai-transcribe")!;
    expect(openai.action).toMatchObject({ kind: "settings" });
    // privacy mode blocks it with the plain reason
    const priv = earRows(facts({ privacyMode: true }), "any").find(
      (r) => r.id === "openai-transcribe",
    )!;
    expect(priv.state.label).toBe("Blocked");
    expect(priv.reason).toMatch(/Privacy mode/);
  });

  it("a ready cloud ear needs the live status; a saved key alone is Needs key until allowed", () => {
    const row = (st: VoiceModeStatus) =>
      earRows(facts({ status: st, statusPhase: "ready" }), "any").find(
        (r) => r.id === "groq-whisper",
      )!;
    const ready = row(
      status({
        lanes: [
          {
            id: "groq",
            label: "Groq",
            kind: "stt",
            stage: "ear",
            connected: true,
            keySaved: true,
            state: "ready",
            why: "",
          },
        ],
      }),
    );
    expect(ready.state.label).toBe("Ready");
    const noKey = row(
      status({
        lanes: [
          {
            id: "groq",
            label: "Groq",
            kind: "stt",
            stage: "ear",
            connected: true,
            keySaved: false,
            state: "blocked",
            why: "no key saved",
          },
        ],
      }),
    );
    expect(noKey.state.label).toBe("Needs key");
    const hidden = row(status({ lanes: [] }));
    expect(hidden.state.label).toBe("Blocked");
    expect(hidden.reason).toMatch(/paid access/i);
  });
});

describe("Use writes the same pick Settings writes", () => {
  it("Use as ear pins the ear for the filtered language, or for every language it honours", () => {
    const f = facts();
    const hiRow = earRows(f, "hi").find((r) => r.id === "hindi-ear")!;
    expect(hiRow.action).toMatchObject({ kind: "use", label: "Use as ear", disabled: false });
    expect(earUseLangs("hindi-ear", "hi")).toEqual(["hi"]);
    expect(earPickPatch(voice(), "hindi-ear", ["hi"])).toEqual(
      manualPatch("ear-hi", "hindi-ear", voice()),
    );
    const all = earUseLangs("faster-whisper-large-v3-turbo", "any");
    expect(all.length).toBeGreaterThan(1);
    const patch = earPickPatch(voice(), "faster-whisper-large-v3-turbo", all);
    for (const lang of all) expect(patch.earEngines?.[lang]).toBe("faster-whisper-large-v3-turbo");
    // Automatic hands a language back
    const back = earPickPatch({ ...voice(), earEngines: { hi: "hindi-ear" } }, "auto", ["hi"]);
    expect(back.earEngines).toEqual({});
  });

  it("a pinned ear is in use and shows what it is picked for", () => {
    const f = facts({ voice: { ...voice(), earEngines: { hi: "hindi-ear" } } });
    const row = earRows(f, "any").find((r) => r.id === "hindi-ear")!;
    expect(row.inUse).toBe(true);
    expect(row.pinned).toEqual(["hi"]);
    expect(row.action.kind).toBe("none");
    expect(row.state.label).toBe("Active");
  });

  it("the ear options are Automatic plus every ear that can be pinned for that language", () => {
    const opts = earPickOptions(facts(), "hi");
    expect(opts[0]).toMatchObject({ value: "auto" });
    expect(opts.length).toBeGreaterThan(2);
    expect(opts.some((o) => o.value === "deepgram-stt" || o.value === "openai-transcribe")).toBe(
      false,
    );
  });

  it("Use on a voice writes the speaking pick; Automatic clears it", () => {
    const f = facts();
    const kokoro = voiceRows(f, "any").find(
      (r) => r.id === "kokoro-82m-hindi-onnx" || r.engineKey === "kokoro",
    )!;
    expect(kokoro.engineKey).toBe("kokoro");
    expect(kokoro.action).toMatchObject({ kind: "use", disabled: false });
    expect(voicePickPatch(voice(), "kokoro")).toEqual(manualPatch("speaking", "kokoro", voice()));
    const patched = { ...voice(), ...voicePickPatch(voice(), "kokoro") };
    expect(speakingPickOf(patched)).toBe("kokoro");
    expect(speakingPickOf({ ...patched, ...voicePickPatch(patched, "auto") })).toBe("auto");
    const now = voiceRows(facts({ voice: patched }), "any").find((r) => r.engineKey === "kokoro")!;
    expect(now.inUse).toBe(true);
    expect(now.action.kind).toBe("none");
  });

  it("a hosted voice is blocked with its reason, and a paid or unknown one is held back by the billing firewall", () => {
    const rows = voiceRows(facts(), "any");
    const sarvam = rows.find((r) => r.engineKey === "sarvam")!;
    expect(sarvam.action).toMatchObject({ kind: "use", disabled: true });
    expect(sarvam.reason).not.toBe("");
    expect(sarvam.state.label).toBe("Blocked");
    const priv = voiceRows(
      facts({ privacyMode: true, speaking: { ...facts().speaking, privacyMode: true } }),
      "any",
    ).find((r) => r.engineKey === "edge")!;
    expect(priv.state.label).toBe("Blocked");
    expect(priv.reason).toMatch(/[Pp]rivacy/);
  });

  it("voice options leave out not-wired voices and final rungs", () => {
    const opts = voicePickOptions(facts());
    expect(opts[0]).toMatchObject({ value: "auto" });
    expect(opts.map((o) => o.value)).toContain("kokoro");
    expect(opts.map((o) => o.value)).not.toContain("formant");
  });
});

describe("Preview voice", () => {
  const row = { previewLang: "en" as const, reason: "" };
  it("is off in Manual and Chat with the title bar's reason, and never starts the microphone", () => {
    for (const mode of ["manual", "chat"]) {
      const s = previewState(row, { mode, muted: false });
      expect(s.enabled).toBe(false);
      expect(s.reason).toBe("Switch the title bar to Auto to hear a voice");
    }
  });
  it("is on in Auto, off when muted, off for a voice that cannot speak", () => {
    expect(previewState(row, { mode: "auto", muted: false }).enabled).toBe(true);
    expect(previewState(row, { mode: "auto", muted: true }).reason).toMatch(/muted/i);
    const none = previewState(
      { previewLang: null, reason: "Kokoro is not ready" },
      { mode: "auto", muted: false },
    );
    expect(none).toEqual({ enabled: false, reason: "Kokoro is not ready" });
  });
  it("only a voice that can speak now has a preview language", () => {
    const rows = voiceRows(facts(), "any");
    expect(rows.find((r) => r.engineKey === "supertonic")!.previewLang).not.toBeNull();
    expect(rows.find((r) => r.engineKey === "sarvam")!.previewLang).toBeNull();
    expect(
      rows.find((r) => r.id === "chatterbox-multilingual-onnx")?.previewLang ?? null,
    ).toBeNull();
  });
});

describe("the pipeline", () => {
  it("the ear card names the loaded ear and says where audio goes; the fallback ends on this PC", () => {
    const f = facts({ status: status(), statusPhase: "ready" });
    const card = earCard(f);
    expect(card.name).toMatch(/large|whisper/i);
    expect(card.chips[0]!.label).toBe("This PC");
    expect(card.dataLine).toMatch(/stays on this PC/);
    expect(card.fallback[card.fallback.length - 1]).toBe(
      displayName(voiceEngineById.get("windows-speech")!),
    );
    expect(card.fallback).not.toContain(card.name);
  });
  it("privacy mode and Local both keep the audio on this PC in the words", () => {
    const f = facts({ privacyMode: true, status: status(), statusPhase: "ready" });
    expect(earCard(f).dataLine).toBe("Audio stays on this PC (privacy mode)");
    expect(earCard(f).leaves).toBe(false);
  });
  it("before the status is read the card says so and claims nothing", () => {
    const card = earCard(facts());
    expect(card.name).toBe("Reading...");
    expect(card.chips[0]!.label).toBe("Not read yet");
  });
  it("the voice card is not called unset while it is only being read", () => {
    const phase = (statusPhase: "loading" | "error") => voiceCard(facts({ statusPhase }));
    expect(phase("loading")).toMatchObject({ name: "Reading..." });
    expect(phase("error")).toMatchObject({ name: "Not read yet" });
    expect(phase("error").chips[0]!.label).toBe("Not read yet");
  });
  it("the voice card follows the live chain and lists the rungs after it", () => {
    const f = facts({ status: status(), statusPhase: "ready" });
    expect(autoVoice(f)?.ladderId ?? autoVoice(f)?.id).toMatch(/supertonic/);
    const card = voiceCard(f);
    expect(card.engineKey).toBe("supertonic");
    expect(card.fallback.length).toBeGreaterThan(0);
    expect(card.fallbackNote).toBe("Cloud voices only after you allow them.");
    expect(voiceFallback(f, "supertonic")).not.toContain("FRIDAY's own voice");
  });
  it("the ear order is the registry's ladder and its last rung is the system rung", () => {
    const order = earOrder(facts(), "hi");
    expect(order[0]).toBe(displayName(voiceEngineById.get("hindi-ear")!));
    expect(order[order.length - 1]).toBe("Windows speech");
  });
  it("the recognition language maps onto the ladder key", () => {
    expect(recognitionKey("hi-Latn")).toBe("hinglish");
    expect(recognitionKey("hi-IN")).toBe("hi");
    expect(recognitionKey("en-IN")).toBe("en");
    expect(recognitionKey("auto")).toBe("auto");
  });
  it("states the microphone rule and the shared-setting caption", () => {
    expect(MIC_RULE_LINE).toBe(
      "The microphone and speech run only in the title bar's Auto mode. Chat and Manual never open the microphone.",
    );
    expect(STAGE_CAPTION).toBe("Same setting as Settings > Voice");
  });
});

describe("the seven cloud checks mirror the router", () => {
  const azure = voiceEngineById.get("azure-speech-tts")!;
  const prefsAllowing = () => ({
    ...voice(),
    cloudVoice: {
      ...voice().cloudVoice,
      cloudEnabled: true,
      allowedProviders: ["azure-speech", "sarvam", "groq", "openai"],
      dailyRequests: 10,
      monthlyRequests: 100,
      monthlyAudioMinutes: 60,
    },
  });

  it("has seven gates in the order of the plan", () => {
    expect(GATE_LABELS.map((g) => g.label)).toEqual([
      "Cloud voice is on",
      "Provider allowed",
      "Key saved",
      "Privacy mode off",
      "No SENSITIVE text",
      "Billing",
      "Quota",
    ]);
    expect(gatesFor(azure, laneFacts()).map((g) => g.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("everything off: the first failing gate is Cloud voice is on", () => {
    const g = gatesFor(azure, laneFacts());
    expect(firstFailingGate(g)?.id).toBe("cloud-voice");
  });

  it("each gate fails for its own reason", () => {
    const base = laneFacts({ voice: prefsAllowing(), keys: { "azure-speech": true } });
    expect(firstFailingGate(gatesFor(azure, base))).toBeNull();
    expect(firstFailingGate(gatesFor(azure, { ...base, keys: {} }))?.id).toBe("key");
    expect(
      firstFailingGate(
        gatesFor(azure, {
          ...base,
          voice: { ...base.voice, cloudVoice: { ...base.voice.cloudVoice, allowedProviders: [] } },
        }),
      )?.id,
    ).toBe("provider");
    expect(firstFailingGate(gatesFor(azure, { ...base, privacyMode: true }))?.id).toBe("privacy");
    expect(
      firstFailingGate(
        gatesFor(azure, {
          ...base,
          voice: { ...base.voice, cloudVoice: { ...base.voice.cloudVoice, dailyRequests: 0 } },
        }),
      )?.id,
    ).toBe("quota");
    expect(
      firstFailingGate(
        gatesFor(azure, {
          ...base,
          usage: { "azure-speech": { day: 10, month: 10, audioMinutes: 0 } },
        }),
      )?.id,
    ).toBe("quota");
  });

  it("a lane with no official cost proof fails Billing until paid use is allowed, approved and capped", () => {
    const groq = voiceEngineById.get("groq-whisper")!;
    const base = laneFacts({ voice: prefsAllowing(), keys: { groq: true } });
    expect(firstFailingGate(gatesFor(groq, base))?.id).toBe("billing");
    const paid = {
      ...base,
      paidAccess: true,
      voice: {
        ...base.voice,
        cloudVoice: {
          ...base.voice.cloudVoice,
          paidAllowed: true,
          paidApproved: true,
          spendLimitUsd: 5,
        },
      },
    };
    expect(firstFailingGate(gatesFor(groq, paid))).toBeNull();
    // a key alone never enables it
    expect(firstFailingGate(gatesFor(groq, { ...base, paidAccess: false }))?.id).toBe("billing");
  });

  it("the per-turn SENSITIVE check is never shown as passed", () => {
    const g = gatesFor(
      azure,
      laneFacts({ voice: prefsAllowing(), keys: { "azure-speech": true } }),
    );
    expect(g[4]).toMatchObject({ id: "sensitive", state: "per-turn" });
  });

  it("agrees with routeVoice: a lane with every gate passing is the one the router picks", () => {
    const base = laneFacts({ voice: prefsAllowing(), keys: { "azure-speech": true } });
    expect(firstFailingGate(gatesFor(azure, base))).toBeNull();
    const settings = {
      cloudEnabled: true,
      localEnabled: true,
      allowedProviders: ["azure-speech"],
      keyPresent: { "azure-speech": true },
      dailyRequests: 10,
      monthlyRequests: 100,
      monthlyAudioMinutes: 60,
      spendLimitUsd: 0,
      paidAllowed: false,
      paidApproved: false,
      mode: "auto" as const,
    };
    const request = {
      need: "tts" as const,
      privacyMode: false,
      sensitive: false,
      billingAllowsPaid: false,
      online: true,
    };
    expect(routeVoice(request, settings, new UsageLedger(), PROVIDERS).provider?.id).toBe(
      "azure-speech",
    );
    // and when a gate fails the router refuses it for the matching reason
    const noKey = routeVoice(
      request,
      { ...settings, keyPresent: {} },
      new UsageLedger(),
      PROVIDERS,
    );
    expect(noKey.refused.find((r) => r.id === "azure-speech")?.why).toBe("no key saved");
    expect(firstFailingGate(gatesFor(azure, { ...base, keys: {} }))?.id).toBe("key");
    const privacy = routeVoice(
      { ...request, privacyMode: true },
      settings,
      new UsageLedger(),
      PROVIDERS,
    );
    expect(privacy.active).not.toBe("cloud");
    expect(firstFailingGate(gatesFor(azure, { ...base, privacyMode: true }))?.id).toBe("privacy");
  });

  it("the online Neural voice needs no key or allowlist and is gated by mode and privacy", () => {
    const edge = voiceEngineById.get("edge-tts")!;
    const g = gatesFor(edge, laneFacts());
    expect(g.map((x) => x.state)).toEqual([
      "pass",
      "not-needed",
      "not-needed",
      "pass",
      "per-turn",
      "not-proven",
      "not-needed",
    ]);
    expect(firstFailingGate(g, false)).toBeNull();
    expect(firstFailingGate(gatesFor(edge, laneFacts({ privacyMode: true })), false)?.id).toBe(
      "privacy",
    );
  });

  it("lists every hosted lane of the registry with place, cost, notes and a state", () => {
    const rows = laneRows(laneFacts());
    const hosted = VOICE_ENGINES.filter((e) => e.runtime === "cloud" || e.status === "cloud-lane");
    expect(rows.map((r) => r.id)).toEqual(hosted.map((e) => e.id));
    const sarvam = rows.find((r) => r.id === "sarvam-tts")!;
    expect(sarvam.notes.join(" ")).toMatch(/Trains on data/);
    expect(sarvam.notes.join(" ")).toMatch(/Region/);
    expect(rows.find((r) => r.id === "deepgram-stt")!.gates).toEqual([]);
    expect(rows.find((r) => r.id === "deepgram-stt")!.state.label).toBe("Not wired yet");
    expect(rows.find((r) => r.id === "openai-transcribe")!.state.label).toBe("Blocked");
  });

  it("keys not read yet are unknown, never a false Blocked", () => {
    const rows = laneRows(laneFacts({ voice: prefsAllowing(), keysKnown: false }));
    const azureRow = rows.find((r) => r.id === "azure-speech-tts")!;
    expect(azureRow.gates[2]!.state).toBe("unknown");
    expect(azureRow.state.label).toBe("Not read yet");
  });

  it("the summary of a gate counts the wired lanes", () => {
    const sum = gateSummary(0, laneRows(laneFacts()));
    expect(sum.state).toBe("blocked");
    expect(sum.note).toMatch(/lanes that use it pass/);
    expect(gateSummary(4, laneRows(laneFacts())).state).toBe("per-turn");
  });
});

describe("helpers and wake read-outs", () => {
  it("lists the five helper roles from the registry rows of those roles", () => {
    const groups = helperGroups(facts());
    expect(groups.map((g) => g.label)).toEqual([
      "VAD",
      "Turn end",
      "Denoise",
      "Punctuation",
      "Language ID",
    ]);
    for (const group of groups) {
      expect(group.engines.map((e) => e.id)).toEqual(
        VOICE_ENGINES.filter((e) => e.role === group.role).map((e) => e.id),
      );
    }
    expect(groups[0]!.current).toBe("Automatic");
    expect(groups[2]!.current).toBe("off");
    const fasttext = groups[4]!.engines.find((e) => e.id === "fasttext-lid218")!;
    expect(fasttext.state.label).toBe("Not wired yet");
  });
  it("reads the picks that are stored", () => {
    const v = voice();
    v.ears = { ...v.ears, vad: "silero", denoise: "gtcrn" };
    const groups = helperGroups(facts({ voice: v }));
    expect(groups[0]!.current).toBe("Silero");
    expect(groups[2]!.current).toBe("Lite");
  });
  it("wake and speaker engines carry their state", () => {
    expect(roleEngines("wake", facts()).map((e) => e.id)).toContain("transcript-wake");
    expect(roleEngines("speaker", facts()).length).toBeGreaterThan(0);
  });
  it("the wake and speaker lines are honest and never say a speaker match approves", () => {
    const view = wakeSpeakerView({
      wakeWord: "friday",
      wake: { engine: "transcript", ready: false, model: null, reason: "no model installed" },
      enrolled: null,
      recogniseMyVoice: true,
      check: "",
      model: null,
    });
    expect(view.wake.line).toMatch(/friday/);
    expect(view.speaker.line).toMatch(/not read yet/);
    const enrolled = wakeSpeakerView({
      wakeWord: "friday",
      wake: { engine: "openwakeword", ready: true, model: "friday", reason: null },
      enrolled: true,
      recogniseMyVoice: true,
      check: "neural",
      model: true,
    });
    expect(enrolled.speaker.line).toMatch(/FRIDAY Speaker \(neural\).*never approves an action/);
    const basic = wakeSpeakerView({
      wakeWord: "friday",
      wake: { engine: "openwakeword", ready: true, model: "friday", reason: null },
      enrolled: true,
      recogniseMyVoice: true,
      check: "basic",
      model: false,
    });
    expect(basic.speaker.line).toMatch(/basic check, the speaker model is missing.*never approves/);
  });
});
