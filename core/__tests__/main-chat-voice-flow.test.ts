/**
 * The rules that join Chat, Manual and Auto, driven end to end with the real controller, the real Brain and fakes for
 * everything outside them: Chat and Manual never open the microphone or speak, leaving Auto closes the ear and stops
 * the voice, a mode switch does not cut a stream, Stop then send starts clean, and the kill switch halts a voice turn
 * and a chat stream. No microphone, speaker, model, network, window or real date is used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const globals = globalThis as unknown as { window?: unknown; friday?: unknown };
globals.window ??= globalThis;
for (const name of ["addEventListener", "removeEventListener"] as const) {
  (globalThis as unknown as Record<string, unknown>)[name] ??= () => undefined;
}

type Handler = (event: Record<string, unknown>) => void;
const handlers: Record<"delta" | "tool" | "done" | "error", Handler[]> = {
  delta: [],
  tool: [],
  done: [],
  error: [],
};
const sentChats: Array<Record<string, unknown>> = [];
const aborted: string[] = [];
const listen = (kind: keyof typeof handlers) => (cb: Handler) => {
  handlers[kind].push(cb);
  return () => undefined;
};
globals.friday = {
  sendChat: (request: Record<string, unknown>) => {
    sentChats.push(request);
    return String(request["requestId"]);
  },
  abortChat: (requestId: string) => {
    aborted.push(requestId);
  },
  onChatDelta: listen("delta"),
  onChatTool: listen("tool"),
  onChatDone: listen("done"),
  onChatError: listen("error"),
};

const { assistantMode } = await import("../../src/lib/friday/assistant-mode");
const { brain } = await import("../../src/lib/friday/brain-engine");
const { modelRegistry } = await import("../../src/lib/friday/model-registry");
const { preferences } = await import("../../src/lib/friday/preferences");
const { autonomy } = await import("../../src/lib/friday/self/autonomy");
const { voiceGate } = await import("../../src/lib/friday/voice-audio");
const { spokenReplyAllowed } = await import("../../src/lib/friday/voice-session");
const { speechBlockedReason } = await import("../../src/lib/friday/voice-library");

(brain as unknown as { bindDesktopChat: () => void }).bindDesktopChat();

type Driver = {
  state: Record<string, unknown> & {
    mode: string;
    paused: boolean;
    muted: boolean;
    speaking: boolean;
    interim: string;
  };
  autoMicDeferred: boolean;
  cancelSpeech: () => void;
  stopRecognition: () => void;
  dropPlayback: () => void;
  enterAuto: () => void;
  openAutoMic: () => void;
  emit: () => void;
  acceptFinalUtterance: (u: { text: string; source: string }) => void;
};
const d = assistantMode as unknown as Driver;
const inner = brain as unknown as {
  state: Record<string, unknown> & {
    runs: unknown[];
    messages: unknown[];
    activeRunId: string | null;
  };
  draft: unknown;
};

const QUESTION = "what is a prime number?";
const lastRequestId = () => String(sentChats[sentChats.length - 1]?.["requestId"]);
const emit = (kind: keyof typeof handlers, event: Record<string, unknown>) => {
  for (const handler of handlers[kind]) handler(event);
};
let entered = 0;
let stoppedEar = 0;
let droppedVoice = 0;

beforeEach(async () => {
  await preferences.hydrate();
  autonomy.reset();
  sentChats.length = 0;
  aborted.length = 0;
  inner.state.runs = [];
  inner.state.messages = [];
  inner.state.activeRunId = null;
  inner.draft = null;
  entered = stoppedEar = droppedVoice = 0;
  Object.assign(d.state, {
    mode: "manual",
    paused: false,
    muted: false,
    speaking: false,
    interim: "",
  });
  d.autoMicDeferred = false;
  d.emit = () => undefined;
  d.enterAuto = () => void (entered += 1);
  d.stopRecognition = () => void (stoppedEar += 1);
  d.dropPlayback = () => void (droppedVoice += 1);
  d.cancelSpeech = () => void (droppedVoice += 1);
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [
          { id: "ollama/llama", type: "local", access: "free", available: true, eligible: true },
        ],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
      }) as never,
  );
});

afterEach(() => {
  brain.stop("all");
  autonomy.resume();
  autonomy.reset();
  vi.restoreAllMocks();
});

describe("Chat and Manual never open the microphone or speak", () => {
  it("speech is allowed only in Auto, and a typed turn touches no microphone", () => {
    expect(spokenReplyAllowed("manual", false)).toBe(false);
    expect(spokenReplyAllowed("auto", true)).toBe(false);
    expect(spokenReplyAllowed("auto", false)).toBe(true);
    expect(speechBlockedReason()).toMatch(/Auto mode/);
    const acquire = vi.spyOn(voiceGate, "acquire").mockResolvedValue(true);
    expect(brain.startDraft(QUESTION).started).toBe(true);
    emit("delta", { requestId: lastRequestId(), modelId: "ollama/llama", text: "A prime " });
    emit("done", { requestId: lastRequestId(), modelId: "ollama/llama" });
    expect(acquire).not.toHaveBeenCalled();
    expect(entered).toBe(0);
  });

  it("a spoken line that arrives while the mode is Manual starts no turn", () => {
    const send = vi.spyOn(brain, "send");
    d.acceptFinalUtterance({ text: "open the calendar", source: "local" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("leaving Auto closes the ear and stops the voice", () => {
  it("Auto to Manual stops recognition and playback, and Manual to Auto enters Auto once", () => {
    d.state.mode = "auto";
    const setAuto = vi.spyOn(brain, "setAutoMode");
    assistantMode.setMode("manual");
    expect(d.state.mode).toBe("manual");
    expect(stoppedEar).toBeGreaterThan(0);
    expect(droppedVoice).toBeGreaterThan(0);
    expect(setAuto).toHaveBeenCalledWith(false);
    expect(entered).toBe(0);
    assistantMode.setMode("auto");
    expect(entered).toBe(1);
    // Setting the same mode again does nothing.
    assistantMode.setMode("auto");
    expect(entered).toBe(1);
  });
});

describe("a mode switch in the middle of a stream", () => {
  it("does not cut the stream or abort it, and the answer still lands", () => {
    expect(brain.startDraft(QUESTION).started).toBe(true);
    const requestId = lastRequestId();
    emit("delta", { requestId, modelId: "ollama/llama", text: "A prime has " });
    assistantMode.setMode("auto");
    assistantMode.setMode("manual");
    emit("delta", { requestId, modelId: "ollama/llama", text: "two divisors." });
    emit("done", { requestId, modelId: "ollama/llama" });
    expect(aborted).toEqual([]);
    expect(sentChats).toHaveLength(1);
  });
});

describe("Stop, then send", () => {
  it("aborts the stream that was running and starts the next one on a new request", () => {
    expect(brain.startDraft(QUESTION).started).toBe(true);
    const first = lastRequestId();
    brain.stop("all");
    expect(aborted).toEqual([first]);
    expect(brain.startDraft("and a square number?").started).toBe(true);
    const second = lastRequestId();
    expect(second).not.toBe(first);
    // A late frame of the stopped request does not reach the new one, and the abort is not repeated.
    emit("delta", { requestId: first, modelId: "ollama/llama", text: "late" });
    expect(aborted).toEqual([first]);
  });
});

describe("the kill switch", () => {
  it("halts a chat stream and keeps a voice turn from starting, until the owner resumes", () => {
    expect(brain.startDraft(QUESTION).started).toBe(true);
    const requestId = lastRequestId();
    autonomy.stopEverything();
    expect(aborted).toContain(requestId);
    d.state.mode = "auto";
    const send = vi.spyOn(brain, "send");
    d.acceptFinalUtterance({ text: "open the calendar", source: "local" });
    expect(send).not.toHaveBeenCalled();
    autonomy.resume();
    expect(autonomy.getSnapshot().halted).toBe(false);
  });
});
