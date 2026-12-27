/**
 * A spoken "yes" that finishes an approval must not come from a clearly different voice.
 *
 * Found by reading `assistantMode.handleHeard`: the saved-voice check ran on the COMMAND ("delete my downloads"),
 * but the "yes" that approves it never went through it. With "Recognise my voice" on (the default) a guest, a
 * second person or a television saying "yes" inside the confirmation window ran the owner's consequential command.
 * The owner's own saved voice never approves anything (a match is not an approval), a voice that cannot be told
 * apart (too little speech, no saved voice, the setting off) behaves exactly as before, and a "no" from anyone
 * still cancels. The controller is driven with injected utterances and scores: no microphone, no model, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as voiceProfileModule from "../../src/lib/friday/voice-profile";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain } from "../../src/lib/friday/brain-engine";
import { APP_RESTART_TOOL } from "../../src/lib/friday/app-control";
import type { VoiceMatchResult } from "../../src/lib/friday/desktop";
import { preferences } from "../../src/lib/friday/preferences";

type Driver = {
  state: Record<string, unknown> & {
    pending: { command: string; reason: string; at: number } | null;
  };
  handleHeard: (text: string) => void;
  lastOwnerLine: string;
  dispatch: (command: string) => void;
  speak: (text: string) => void;
  caption: (who: string, text: string) => void;
  emit: () => void;
  cancelSpeech: () => void;
  voiceSettings: () => unknown;
  turnVoice: VoiceMatchResult | null;
  turnUnverified: boolean;
  lastApprovalMismatchAt: number;
  spokenText: string;
  echoUntil: number;
  awakeUntil: number;
  followUpUntil: number;
};
const d = assistantMode as unknown as Driver;
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

const voice = (similarity: number | null, enrolled = true): VoiceMatchResult => ({
  ok: true,
  enrolled,
  speaker: {
    enrolled,
    similarity,
    match: similarity != null && similarity >= 0.75,
    reason:
      similarity == null
        ? "too-little-speech"
        : similarity >= 0.75
          ? "speaker-match"
          : "speaker-mismatch",
  },
  wake: null,
});

const settings = (over: Record<string, unknown> = {}) => ({
  recogniseMyVoice: true,
  ownerVoiceOnly: false,
  personalWake: true,
  bar: "normal",
  ...over,
});

const COMMAND = "delete my downloads folder";
let dispatched: string[] = [];
let spoken: string[] = [];

beforeEach(() => {
  dispatched = [];
  spoken = [];
  Object.assign(d.state, {
    mode: "auto",
    paused: false,
    muted: false,
    speaking: false,
    handsFree: false,
    pending: { command: COMMAND, reason: "exec", at: Date.now() },
  });
  d.lastOwnerLine = "please send the report to the team";
  d.turnVoice = null;
  d.turnUnverified = false;
  d.lastApprovalMismatchAt = 0;
  d.spokenText = "";
  d.echoUntil = 0;
  d.awakeUntil = Date.now() + 8000;
  d.followUpUntil = Date.now() + 8000;
  d.voiceSettings = () => settings();
  d.dispatch = (command: string) => void dispatched.push(command);
  d.speak = (text: string) => void spoken.push(text);
  d.caption = () => undefined;
  d.emit = () => undefined;
  d.cancelSpeech = () => undefined;
});

describe("a spoken yes for a waiting command", () => {
  it("is not accepted from a clearly different voice, and the command waits", () => {
    d.turnVoice = voice(0.2);
    d.handleHeard("yes");
    expect(dispatched).toEqual([]);
    expect(d.state.pending?.command).toBe(COMMAND);
    expect(spoken).toEqual(["That did not match the saved voice. Confirm it on the desktop."]);
  });

  it("is accepted from the owner's own voice (the control: the fix does not stop a real yes)", () => {
    d.turnVoice = voice(0.92);
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
    expect(d.state.pending).toBeNull();
  });

  it("the owner can still approve after a different voice was refused, inside the window", () => {
    d.turnVoice = voice(0.2);
    d.handleHeard("haan kar do");
    expect(dispatched).toEqual([]);
    d.turnVoice = voice(0.9);
    d.handleHeard("haan kar do");
    expect(dispatched).toEqual([COMMAND]);
  });

  it("is accepted when the voice cannot be told apart: too little speech to score", () => {
    d.turnVoice = voice(null);
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
  });

  it("is accepted when no voice is saved (behaviour is unchanged for everyone without a profile)", () => {
    d.turnVoice = voice(null, false);
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
    expect(d.state.pending).toBeNull();
  });

  it("is accepted when the owner turned Recognise my voice off", () => {
    d.voiceSettings = () => settings({ recogniseMyVoice: false });
    d.turnVoice = voice(0.1);
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
  });

  it("honours the owner's own bar, not a fixed number", () => {
    d.voiceSettings = () => settings({ bar: "relaxed" });
    d.turnVoice = voice(0.7);
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
  });

  it("a no from any voice still cancels: refusing is always safe", () => {
    d.turnVoice = voice(0.1);
    d.handleHeard("no");
    expect(dispatched).toEqual([]);
    expect(d.state.pending).toBeNull();
  });

  it("says the refusal once in a short while, not on every repeated yes", () => {
    d.turnVoice = voice(0.2);
    d.handleHeard("yes");
    d.handleHeard("yes");
    d.handleHeard("yes");
    expect(spoken.filter((line) => /did not match the saved voice/.test(line))).toHaveLength(1);
    expect(dispatched).toEqual([]);
  });

  it("a strong match is still not an approval: with nothing waiting, the old command never runs", () => {
    d.state.pending = null;
    d.turnVoice = voice(0.99);
    d.handleHeard("yes");
    expect(dispatched).not.toContain(COMMAND);
  });
});

describe("a turn made by a recogniser that gives no audio to score (Sarvam final text)", () => {
  beforeEach(() => {
    vi.spyOn(voiceProfileModule, "voiceProfileBuilt").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("is not accepted as the owner's yes for a waiting command when a voice is saved", () => {
    d.turnVoice = null;
    d.turnUnverified = true;
    d.handleHeard("yes");
    expect(dispatched).toEqual([]);
    expect(d.state.pending?.command).toBe(COMMAND);
    expect(spoken).toEqual([
      "I could not check your voice on this recogniser. Confirm it on the desktop.",
    ]);
  });

  it("leaves ordinary, non-sensitive talk alone", () => {
    d.state.pending = null;
    d.turnVoice = null;
    d.turnUnverified = true;
    d.handleHeard("Friday what time is it");
    expect(dispatched).toEqual(["what time is it"]);
  });

  it("is accepted when the owner turned Recognise my voice off", () => {
    d.voiceSettings = () => settings({ recogniseMyVoice: false });
    d.turnVoice = null;
    d.turnUnverified = true;
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
  });

  it("is accepted when no voice is saved: nothing was promised", () => {
    d.turnVoice = null;
    d.turnUnverified = false;
    d.handleHeard("yes");
    expect(dispatched).toEqual([COMMAND]);
  });
});

describe("a spoken yes for a waiting app restart or shutdown", () => {
  const approve = vi.fn();
  beforeEach(() => {
    approve.mockReset();
    d.state.pending = null;
    (brain as unknown as { approve: unknown }).approve = approve;
    // The approval belongs to a task-owned run that is really waiting, and its own prompt has sounded (a yes binds to both).
    const inner = brain as unknown as {
      state: { runs: unknown[]; activeRunId: string | null; approval: unknown };
    };
    inner.state.runs = [
      {
        id: "run-speaker",
        state: "awaiting-approval",
        prompt: "restart",
        owner: { kind: "task", taskId: "task-speaker" },
      },
    ];
    inner.state.activeRunId = "run-speaker";
    inner.state.approval = {
      runId: "run-speaker",
      tool: APP_RESTART_TOOL,
      reason: "Restart FRIDAY",
      at: Date.now(),
    };
    (d as unknown as { approvalSpoken: unknown }).approvalSpoken = {
      at: Date.now(),
      taskId: "task-speaker",
    };
  });

  it("is not accepted from a clearly different voice", () => {
    d.turnVoice = voice(0.2);
    d.handleHeard("yes");
    expect(approve).not.toHaveBeenCalled();
  });

  it("is accepted from the owner", () => {
    d.turnVoice = voice(0.9);
    d.handleHeard("yes");
    expect(approve).toHaveBeenCalledWith(true);
  });

  it("a no from a different voice still denies", () => {
    d.turnVoice = voice(0.2);
    d.handleHeard("no");
    expect(approve).toHaveBeenCalledWith(false);
  });
});

describe("Only answer my voice, end to end in Auto mode", () => {
  type Inner = Driver & {
    ownerHeardAt: number;
    unsureShownAt: number;
    strangerAnsweredAt: number;
  };
  const inner = d as unknown as Inner;
  let shown: string[] = [];
  const say = (text: string, similarity: number | null) => {
    d.turnVoice = voice(similarity);
    d.handleHeard(text);
  };

  beforeEach(() => {
    vi.spyOn(voiceProfileModule, "voiceProfileBuilt").mockReturnValue(true);
    d.state.pending = null;
    d.voiceSettings = () => settings({ ownerVoiceOnly: true });
    shown = [];
    d.caption = (_who, text) => void shown.push(text);
    inner.ownerHeardAt = 0;
    inner.unsureShownAt = 0;
    inner.strangerAnsweredAt = 0;
    preferences.setVoice({ strangerReply: "silent" });
  });
  afterEach(() => vi.restoreAllMocks());

  it("answers the owner and nobody else", () => {
    say("Friday what time is it", 0.9);
    expect(dispatched).toEqual(["what time is it"]);
    say("Friday tell me a joke", 0.2);
    expect(dispatched).toHaveLength(1);
    expect(spoken).toEqual([]);
  });

  it("does not run a turn it is not sure of, and asks on the screen to say it again", () => {
    say("Friday kal ka weather batao", 0.7);
    expect(dispatched).toEqual([]);
    expect(shown.at(-1)).toMatch(/dobara boliye/);
    expect(spoken).toEqual([]);
    // a turn no score came for says so, and is not run either
    inner.unsureShownAt = 0;
    d.turnVoice = null;
    d.handleHeard("Friday what is the weather tomorrow");
    expect(dispatched).toEqual([]);
    expect(shown.at(-1)).toMatch(/could not check your voice/);
  });

  it("takes an unsure turn right after he was clearly heard", () => {
    say("Friday what time is it", 0.9);
    say("Friday what day is it today", 0.7);
    expect(dispatched).toHaveLength(2);
  });

  it("obeys a stop from anybody", () => {
    const stopped = vi.fn();
    d.cancelSpeech = stopped;
    d.state["speaking"] = true;
    say("stop", 0.1);
    expect(stopped).toHaveBeenCalled();
  });

  it("says one polite line to somebody who calls her, only when the owner allows it", () => {
    preferences.setVoice({ strangerReply: "polite" });
    say("Friday tell me a joke", 0.2);
    say("Friday tell me a story now", 0.2);
    expect(spoken).toEqual(["Sorry, I only answer my owner's voice."]);
    say("we should leave at five", 0.2); // not called by name: room talk
    expect(spoken).toHaveLength(1);
    expect(dispatched).toEqual([]);
  });
});
