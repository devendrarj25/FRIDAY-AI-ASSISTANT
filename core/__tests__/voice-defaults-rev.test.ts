/** Defaults that went from off to on reach an existing install once; what the owner chooses afterwards stays his. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function load(voice: Record<string, unknown> | null) {
  vi.resetModules();
  if (voice) store.set("friday.preferences", JSON.stringify({ voice }));
  const mod = await import("../../src/lib/friday/preferences");
  return { voice: (await mod.preferences.hydrate()).voice, mod };
}

describe("voice.defaultsRev", () => {
  it("a fresh install starts with the finished features on and the microphone rules unchanged", async () => {
    const { voice, mod } = await load(null);
    expect(voice).toMatchObject({
      defaultsRev: mod.VOICE_DEFAULTS_REV,
      instantAck: true,
      eagerTurn: true,
      liveWords: true,
      liveWake: false,
      streamEngine: "auto",
    });
    expect(voice.ears.eagerTurn).toBe(true);
    expect(voice.turn.classifier).toBe("shadow");
    expect(voice.interruptGate.ladder).toBeUndefined();
  });

  it("an older install gets them once, with everything else as it was", async () => {
    const { voice } = await load({
      instantAck: false,
      eagerTurn: false,
      liveWords: false,
      streamEngine: "off",
      ears: { eagerTurn: false, vad: "energy" },
      vocabulary: "Devendra",
    });
    expect(voice).toMatchObject({ instantAck: true, eagerTurn: true, liveWords: true });
    expect(voice.ears).toMatchObject({ eagerTurn: true, vad: "energy" });
    expect(voice.streamEngine).toBe("off"); // a choice this revision does not touch
    expect(voice.vocabulary).toBe("Devendra");
  });

  it("an update never starts sending spoken turns out: the old Cloud brain only followed the chat route", async () => {
    const old = { earMode: "cloud", speakerMode: "cloud", stageModes: { brain: "cloud" } };
    expect((await load(old)).voice.stageModes).toEqual({ brain: "auto" });
    expect((await load({ ...old, stageModes: { brain: "hybrid" } })).voice.stageModes).toEqual({
      brain: "auto",
    });
    // Local stays Local, a Live talk he agreed to goes on, and what he picks from now on is his.
    expect((await load({ ...old, stageModes: { brain: "local" } })).voice.stageModes).toEqual({
      brain: "local",
    });
    expect((await load({ ...old, liveConversation: true })).voice.stageModes).toEqual({
      brain: "cloud",
    });
    expect((await load({ ...old, defaultsRev: 2 })).voice.stageModes).toEqual({ brain: "cloud" });
  });

  it("a later off is kept for good", async () => {
    const { voice } = await load({
      defaultsRev: 2,
      instantAck: false,
      eagerTurn: false,
      liveWords: false,
      ears: { eagerTurn: false },
    });
    expect(voice).toMatchObject({ instantAck: false, eagerTurn: false, liveWords: false });
    expect(voice.ears.eagerTurn).toBe(false);
  });
});
