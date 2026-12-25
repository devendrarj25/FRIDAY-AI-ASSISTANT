/**
 * FRIDAY · Live conversation: an end-to-end speech session (Gemini Live first, a paid realtime engine only with paid
 * access) inside Auto mode.
 *
 * Owned and started only by assistant-mode, which is the one microphone session: this class opens no microphone of
 * its own (the realtime voice it drives taps the one shared capture stream). It is off unless the owner turns on
 * `voice.liveConversation`, and it closes the moment any of these happens: mute, tray pause, Stop everything,
 * leaving Auto, or a privacy-mode change. Everything a provider may ask FRIDAY to do arrives as a function call and
 * goes to `approve`, the main-process tool gate and approvals: nothing is ever auto-approved here, a risky action
 * still needs the owner's short, expiring spoken yes there, and a speaker match is never an approval. The FRIDAY
 * persona and the memory digest are the system instruction; a digest line the privacy firewall calls SENSITIVE is
 * dropped before it can leave this PC. All dependencies are injected, so it is tested with stand-ins; a live
 * provider session has not been run.
 */
import { looksSensitive } from "../brain/memory-policy";
import type { StartResult, startRealtime } from "../realtime-client";
import type {
  GateInput,
  RealtimeFunctionCall,
  RealtimeServerEvent,
  SessionSettings,
} from "../realtime-protocol";
import type { RealtimeVoice, RealtimeVoiceRequest } from "./realtime-voice";

/** What the realtime voice hands its `start` (the realtime client's input). */
type StartInput = Parameters<typeof startRealtime>[0];
type Start = (input: StartInput) => Promise<StartResult>;

/** The reasons that close a Live conversation at once. */
export const LIVE_CLOSE_SIGNALS = ["mute", "pause", "halt", "leave-auto", "privacy"] as const;
export type LiveCloseSignal = (typeof LIVE_CLOSE_SIGNALS)[number];

const CLOSE_WORDS: Record<LiveCloseSignal, string> = {
  mute: "owner stopped: muted",
  pause: "owner stopped: listening paused",
  halt: "owner stopped: Stop everything",
  "leave-auto": "owner stopped: left Auto",
  privacy: "owner stopped: privacy mode changed",
};

export type LiveToolVerdict = { ok: true; result?: unknown } | { ok: false; error: string };

export type LiveConversationFacts = {
  /** `voice.liveConversation`: the owner turned Live conversation on (default off). */
  enabled: boolean;
  surface: "auto" | "manual" | "chat";
  muted: boolean;
  paused: boolean;
  halted: boolean;
  privacyMode: boolean;
  /** The owner said yes to sending microphone audio to this provider for this session. */
  sessionConsent: boolean;
};

export type LiveConversationDeps = {
  /** Builds the realtime voice around a `start` (the glue gives it the shared mic tap and the speaker). */
  createVoice: (start: Start) => RealtimeVoice;
  /** The realtime client's start (`startRealtime`). */
  start: Start;
  /** The main-process tool gate and approvals for one function call. Never auto-approves. */
  approve?: (call: RealtimeFunctionCall) => Promise<LiveToolVerdict>;
  /** The privacy firewall's SENSITIVE test for one line (defaults to the renderer's own). */
  isSensitive?: (text: string) => boolean;
  onStop?: (reason: string) => void;
  onText?: (assistant: string, heard: string) => void;
};

export type LiveConversationRequest = {
  facts: LiveConversationFacts;
  gate: GateInput;
  cloud: { provider: string; model: string };
  router: RealtimeVoiceRequest["router"];
  persona: string;
  memoryDigest?: string;
  voice?: string;
  language?: string;
  vocabulary?: string[];
  tools?: SessionSettings["tools"];
};

export type LiveConversationStats = {
  running: boolean;
  calls: number;
  approved: number;
  refused: number;
  goAway: number;
  lastStop: string;
};

/** Why a Live conversation may not start now, or [] when it may. Assistant-mode is the only caller. */
export function liveConversationRefusals(facts: LiveConversationFacts): string[] {
  const reasons: string[] = [];
  if (!facts.enabled) reasons.push("Live conversation is off");
  if (facts.surface !== "auto") reasons.push("only Auto mode opens the microphone");
  if (facts.halted) reasons.push("Stop everything is on");
  if (facts.paused) reasons.push("listening is paused");
  if (facts.muted) reasons.push("the microphone is muted");
  if (facts.privacyMode) reasons.push("Keep speech on this PC is on");
  if (!facts.sessionConsent)
    reasons.push("microphone audio would leave this PC and you have not said yes for this session");
  return reasons;
}

/** The system instruction: the persona, then the digest with every SENSITIVE line left out (fail closed). */
export function liveInstructions(
  persona: string,
  digest: string | undefined,
  isSensitive: (text: string) => boolean = looksSensitive,
): string {
  const safe = String(digest || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      try {
        return isSensitive(line) !== true;
      } catch {
        return false;
      }
    });
  const head = String(persona || "").trim();
  const body = safe.length ? `\n\nWhat you remember about the owner:\n${safe.join("\n")}` : "";
  return `${head}${body}`.slice(0, 4000);
}

export class LiveConversation {
  private readonly deps: LiveConversationDeps;
  private readonly voice: RealtimeVoice;
  private handle: Extract<StartResult, { ok: true }>["handle"] | null = null;
  private readonly cancelled = new Set<string>();
  private counts = { calls: 0, approved: 0, refused: 0, goAway: 0 };
  private lastStop = "";
  private running = false;
  /** Moves on every close, so a start still waiting for its connection knows it was closed meanwhile. */
  private generation = 0;

  constructor(deps: LiveConversationDeps) {
    this.deps = deps;
    // Every connection the voice opens (the first, a renewal, a reconnect) carries this class's event handler.
    this.voice = deps.createVoice(async (input) => {
      const result = await deps.start({ ...input, onEvent: (event) => this.onEvent(event) });
      this.handle = result.ok ? result.handle : null;
      return result;
    });
  }

  /** Open the session when every rule allows it; the reasons when not. */
  async start(
    request: LiveConversationRequest,
  ): Promise<{ ok: true } | { ok: false; reasons: string[] }> {
    const refused = liveConversationRefusals(request.facts);
    if (refused.length) return { ok: false, reasons: refused };
    if (this.running) return { ok: true };
    const generation = this.generation;
    this.voice.setMuted(false);
    this.cancelled.clear();
    const isSensitive = this.deps.isSensitive ?? looksSensitive;
    const settings: SessionSettings = {
      instructions: liveInstructions(request.persona, request.memoryDigest, isSensitive),
      ...(request.voice ? { voice: request.voice } : {}),
      ...(request.language ? { language: request.language } : {}),
      ...(request.vocabulary?.length ? { vocabulary: request.vocabulary } : {}),
      ...(request.tools?.length ? { tools: request.tools } : {}),
    };
    const out = await this.voice.start({
      gate: { ...request.gate, surface: "auto", sessionConsent: request.facts.sessionConsent },
      cloud: request.cloud,
      settings,
      router: request.router,
      onText: (assistant, heard) => this.deps.onText?.(assistant, heard),
      onStop: (reason) => {
        this.running = false;
        this.handle = null;
        this.lastStop = reason;
        this.deps.onStop?.(reason);
      },
    });
    // Mute, pause, Stop everything, leaving Auto or a privacy change while the connection was opening: it closes
    // again at once and never counts as running.
    if (generation !== this.generation) {
      if (out.ok) await this.voice.stop(this.lastStop || "owner stopped");
      return { ok: false, reasons: [this.lastStop || "owner stopped"] };
    }
    this.running = out.ok;
    return out;
  }

  /** Mute, tray pause, Stop everything, leaving Auto or a privacy-mode change: the session closes at once. */
  async close(signal: LiveCloseSignal): Promise<void> {
    const reason = CLOSE_WORDS[signal] ?? "owner stopped";
    this.generation += 1;
    this.lastStop = reason;
    if (signal === "mute") this.voice.setMuted(true);
    const was = this.running;
    this.running = false;
    this.handle = null;
    this.cancelled.clear();
    await this.voice.stop(reason);
    if (was) this.deps.onStop?.(reason);
  }

  stats(): LiveConversationStats {
    return { running: this.running, ...this.counts, lastStop: this.lastStop };
  }

  private onEvent(event: RealtimeServerEvent): void {
    if (event.type === "session.go_away") {
      // The provider will close the connection soon; the realtime voice reconnects (with the kept resumption handle).
      this.counts.goAway += 1;
      return;
    }
    if (event.type === "response.function_call_cancelled") {
      for (const id of (event["ids"] as unknown[]) ?? []) this.cancelled.add(String(id));
      return;
    }
    if (event.type !== "response.function_call") return;
    const calls = Array.isArray(event["calls"]) ? (event["calls"] as RealtimeFunctionCall[]) : [];
    for (const call of calls) void this.answer(call);
  }

  /** One function call: the tool gate and approvals decide; the answer goes back unless the call was cancelled. */
  private async answer(call: RealtimeFunctionCall): Promise<void> {
    this.counts.calls += 1;
    let verdict: LiveToolVerdict;
    // A call the provider already cancelled, or one that arrives after the session closed, is never asked for.
    if (!this.running || this.cancelled.has(call.id)) {
      this.counts.refused += 1;
      return;
    }
    if (!this.deps.approve) {
      verdict = { ok: false, error: "FRIDAY's tool gate is not connected, so nothing was run" };
    } else {
      try {
        verdict = await this.deps.approve(call);
      } catch {
        verdict = { ok: false, error: "the tool gate could not be asked, so nothing was run" };
      }
    }
    if (verdict.ok === true) this.counts.approved += 1;
    else this.counts.refused += 1;
    if (!this.running || this.cancelled.has(call.id)) return;
    const response: Record<string, unknown> =
      verdict.ok === true
        ? { result: verdict.result ?? "done" }
        : { error: String(verdict.error || "not allowed") };
    await this.handle?.sendToolResponse?.([{ id: call.id, name: call.name, response }]);
  }
}
