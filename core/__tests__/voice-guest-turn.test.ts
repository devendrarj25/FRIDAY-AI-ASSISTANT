/**
 * Somebody else speaks to FRIDAY: the answer comes from a call that was given nothing of the owner's. An instruction
 * ("do not tell") is not enough, because a model can be talked out of it; here the owner's memory, history, files and
 * tools never reach the call at all. The controller is driven with an injected line and score: no microphone, no model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain } from "../../src/lib/friday/brain-engine";
import type { VoiceMatchResult } from "../../src/lib/friday/desktop";
import {
  GuestTalk,
  finishedSentences,
  guestCut,
} from "../../src/lib/friday/voice-engine/guest-turn";

(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const score = (
  verdict: "owner" | "other" | "unsure",
  over: Partial<NonNullable<VoiceMatchResult["speaker"]>> = {},
): VoiceMatchResult => ({
  ok: true,
  enrolled: true,
  speaker: {
    enrolled: true,
    similarity: verdict === "owner" ? 0.7 : verdict === "other" ? 0.05 : 0.35,
    ownAt: 0.45,
    otherBelow: 0.3,
    match: verdict === "owner",
    reason: "test",
    engine: "neural",
    voicedMs: 2000,
    ...over,
  },
  wake: null,
});

describe("who is a guest", () => {
  it("the strong check decides alone, the basic one needs enough speech and no owner turn just before", () => {
    const other = score("other");
    expect(guestCut({ who: "other", voice: other, ownerJustHeard: true })).toBe(true);
    expect(guestCut({ who: "owner", voice: score("owner"), ownerJustHeard: false })).toBe(false);
    expect(guestCut({ who: "unsure", voice: score("unsure"), ownerJustHeard: false })).toBe(false);
    expect(guestCut({ who: null, voice: null, ownerJustHeard: false })).toBe(false);
    const basic = score("other", { engine: "basic" });
    expect(guestCut({ who: "other", voice: basic, ownerJustHeard: false })).toBe(true);
    expect(guestCut({ who: "other", voice: basic, ownerJustHeard: true })).toBe(false);
    const short = score("other", { engine: "basic", voicedMs: 500 });
    expect(guestCut({ who: "other", voice: short, ownerJustHeard: false })).toBe(false);
  });

  it("reads a sentence only when it is surely over", () => {
    expect(finishedSentences("Haan ji. Pi is 3.")).toEqual({
      sentences: ["Haan ji."],
      rest: "Pi is 3.",
    });
    expect(finishedSentences("नमस्ते। कैसे")).toEqual({ sentences: ["नमस्ते।"], rest: "कैसे" });
  });

  it("remembers only the guest's own last lines, and those for a few minutes", () => {
    let now = 1_000_000;
    const talk = new GuestTalk(() => now);
    const manner = { languageLine: "", voiceBlock: "" };
    talk.note("mera naam Ravi hai", "Namaste Ravi.");
    expect(talk.system(manner)).toContain("Guest: mera naam Ravi hai");
    now += 6 * 60_000;
    expect(talk.system(manner)).not.toContain("Ravi");
  });
});

type Driver = {
  state: Record<string, unknown>;
  handleHeard: (text: string) => void;
  dispatch: (command: string) => boolean;
  speak: (text: string) => void;
  emit: () => void;
  turnVoice: VoiceMatchResult | null;
  ownerHeardAt: number;
  awakeUntil: number;
  spokenText: string;
  echoUntil: number;
  lastHeardQuality: unknown;
  cancelSpeech: () => void;
  liveSource: unknown;
  liveHost: { streamAllowed: () => boolean };
};
const d = assistantMode as unknown as Driver;

describe("a guest's turn", () => {
  const sent: Record<string, unknown>[] = [];
  let spoken: string[] = [];
  let delta: ((event: { requestId: string; text: string }) => void) | null = null;
  let done: ((event: { requestId: string }) => void) | null = null;
  const hadFriday = (window as unknown as { friday?: unknown }).friday;

  beforeEach(() => {
    sent.length = 0;
    spoken = [];
    (window as unknown as { friday: unknown }).friday = {
      sendChat: (request: Record<string, unknown>) => sent.push(request),
      onChatDelta: (fn: typeof delta) => ((delta = fn), () => (delta = null)),
      onChatDone: (fn: typeof done) => ((done = fn), () => (done = null)),
      onChatError: () => () => undefined,
    };
    Object.assign(d.state, {
      mode: "auto",
      paused: false,
      muted: false,
      speaking: false,
      handsFree: true,
      pending: null,
      captions: [],
    });
    d.awakeUntil = Date.now() + 60_000;
    d.ownerHeardAt = 0;
    d.spokenText = "";
    d.echoUntil = 0;
    vi.spyOn(d, "speak").mockImplementation((text: string) => void spoken.push(text));
    vi.spyOn(d, "emit").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    d.turnVoice = null;
    d.state["mode"] = "chat";
    (window as unknown as { friday?: unknown }).friday = hadFriday;
  });

  it("never enters the Brain, and its call holds no memory, history, file or tool", async () => {
    const send = vi.spyOn(brain, "send");
    d.turnVoice = score("other");
    d.handleHeard("Friday, what did he write in his diary yesterday");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(send).not.toHaveBeenCalled();
    const request = sent[0]!;
    expect(request).toMatchObject({ guest: true, draft: true, routingSurface: "voice" });
    expect(request["prompt"]).toBe("what did he write in his diary yesterday");
    expect(Object.keys(request)).not.toContain("history");
    expect(Object.keys(request)).not.toContain("extra");
    expect(Object.keys(request)).not.toContain("toolProposals");
    const { messages, activeRunId } = brain.getSnapshot();
    expect(activeRunId ?? null).toBeNull();
    expect(messages.some((m) => /diary/.test(m.text))).toBe(false);
  });

  it("is spoken while it is written, sentence by sentence", async () => {
    d.turnVoice = score("other");
    d.handleHeard("Friday, tell me something about the moon");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const requestId = String(sent[0]!["requestId"]);
    delta!({ requestId, text: "The moon is far. It has" });
    expect(spoken).toEqual(["The moon is far."]);
    delta!({ requestId, text: " no air." });
    done!({ requestId });
    await vi.waitFor(() => expect(spoken).toEqual(["The moon is far.", "It has no air."]));
  });

  it("says nothing more after a stop, whoever said it", async () => {
    d.turnVoice = score("other");
    d.handleHeard("Friday, tell me something about the sun");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const requestId = String(sent[0]!["requestId"]);
    d.cancelSpeech();
    delta?.({ requestId, text: "The sun is hot. Very hot." });
    expect(spoken).toEqual([]);
  });

  it("the owner's own turn goes to the Brain as before", () => {
    const dispatch = vi.spyOn(d, "dispatch").mockReturnValue(true);
    d.turnVoice = score("owner");
    d.handleHeard("Friday, tell me something about the moon");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(0);
  });

  it("a guest is not handed to the Live engine, which knows the talk with the owner", async () => {
    const live = {
      answering: () => true,
      stats: () => ({ running: true }),
      offer: vi.fn(async () => true),
      forget: vi.fn(),
      interrupt: vi.fn(),
    };
    const before = d.liveSource;
    d.liveSource = { conversation: live };
    try {
      d.turnVoice = score("other");
      d.handleHeard("Friday, what are we doing today");
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(live.offer).not.toHaveBeenCalled();
      expect(live.forget).toHaveBeenCalled();
    } finally {
      d.liveSource = before;
    }
  });
});
