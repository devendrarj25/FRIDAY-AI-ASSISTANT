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
 * dropped before it can leave this PC.
 *
 * What it answers for besides the connection:
 *   · its status (live-status.ts): `live` only while the engine really answers; every end carries its reason, a line
 *     for the screen and the moment it is tried again. A failed lane rests 1 to 10 minutes and is asked again by the
 *     next words for her, never in a loop;
 *   · the turn he just spoke: `offer` says whether the engine takes it. When it shows no sign within 4 seconds, or
 *     drops meanwhile, the answer is no and the caller hands the same words to this PC's own turn: nothing he said is
 *     lost, and nothing is answered twice;
 *   · the caption (live-caption-clock.ts): her words follow the sound that was played; an interruption cuts sound,
 *     caption and the record of the turn at the same word;
 *   · the finished turn, handed over once with what was heard and what was really said.
 * All dependencies are injected, so it is tested with stand-ins; a live provider session has not been run.
 */
import { looksSensitive } from "../brain/memory-policy";
import type { RealtimeFailure, StartResult, startRealtime } from "../realtime-client";
import {
  GEMINI_INSTRUCTIONS_MAX,
  type GateInput,
  type RealtimeFunctionCall,
  type RealtimeServerEvent,
  type RealtimeToolAnswer,
  type SessionSettings,
} from "../realtime-protocol";
import { LiveCaptionClock } from "./live-caption-clock";
import {
  classifyLiveFailure,
  liveCanRetryAlone,
  liveCooldownMs,
  liveStatus,
  LIVE_OFF,
  type LiveCode,
  type LiveStatus,
} from "./live-status";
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
const CLOSE_CODES: Record<LiveCloseSignal, LiveCode> = {
  mute: "muted",
  pause: "paused",
  halt: "halted",
  "leave-auto": "off",
  privacy: "privacy",
};

/** The engine must show a sign of the owner's turn (sound, words or a tool call) within this long, or this PC answers. */
export const FIRST_SIGN_MS = 4_000;
/** How often the caption and the speaking state look at the speaker while she talks. */
const PUMP_MS = 50;

export type LiveToolVerdict = { ok: true; result?: unknown } | { ok: false; error: string };

export type LiveConversationFacts = {
  /** `voice.liveConversation`: the owner turned Live conversation on (default off). */
  enabled: boolean;
  /** Nothing of the talk was asked to stay on this PC (voice-setup.ts `liveFitsMode`); absent reads yes. */
  modeFits?: boolean;
  surface: "auto" | "manual" | "chat";
  muted: boolean;
  paused: boolean;
  halted: boolean;
  privacyMode: boolean;
  /**
   * "Only answer my voice" is on and a voice is saved. The talk still runs, but no sound of the room leaves this PC:
   * every sentence is checked against his voice here first and handed over as words (assistant-mode `cloudMayHear`).
   */
  ownerVoiceOnly?: boolean;
  /** The owner said yes to sending microphone audio to this provider for this session. */
  sessionConsent: boolean;
};

/** One finished turn of the Live talk, told once. */
export type LiveTurn = {
  heard: string;
  /** What she really said: the whole answer, or up to the word he cut her at. */
  said: string;
  interrupted: boolean;
  /** Either side holds something private: it stays off every later cloud turn. */
  sensitive: boolean;
  model: string;
};

export type LivePhaseNow = "listening" | "thinking" | "speaking";

export type LiveConversationDeps = {
  /** Builds the realtime voice around a `start` (the glue gives it the shared mic tap and the speaker). */
  createVoice: (start: Start) => RealtimeVoice;
  /** The realtime client's start (`startRealtime`). */
  start: Start;
  /** The main-process tool gate and approvals for one function call. Never auto-approves. */
  approve?: (call: RealtimeFunctionCall) => Promise<LiveToolVerdict>;
  /** Calls FRIDAY answers in this window (her Brain, stopping a task), by name; asked before `approve`. */
  own?: Record<
    string,
    (call: RealtimeFunctionCall, signal: AbortSignal) => Promise<LiveToolVerdict>
  >;
  /** The privacy firewall's SENSITIVE test for one line (defaults to the renderer's own). */
  isSensitive?: (text: string) => boolean;
  onStop?: (reason: string) => void;
  onStatus?: (status: LiveStatus) => void;
  /** Listening, thinking or speaking, each time it changes while the lane is live. */
  onPhase?: (phase: LivePhaseNow) => void;
  /** A caption line: his words as the engine writes them, her words as the speaker reaches them. */
  onCaption?: (who: "user" | "friday", text: string, partial: boolean) => void;
  onTurn?: (turn: LiveTurn) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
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
  /** Loudness of her voice, 1 as it comes. */
  volume?: number;
};

export type LiveConversationStats = {
  running: boolean;
  calls: number;
  approved: number;
  refused: number;
  goAway: number;
  lastStop: string;
};

/** What `test` measured, in milliseconds from the press. */
export type LiveTest =
  | { ok: true; connectMs: number; firstSoundMs: number; totalMs: number; model: string }
  | { ok: false; code: LiveCode; line: string };

/** Why a Live conversation may not start now, or [] when it may. Assistant-mode is the only caller. */
export function liveConversationRefusals(facts: LiveConversationFacts): string[] {
  const reasons: string[] = [];
  if (!facts.enabled) reasons.push("Live conversation is off");
  if (facts.modeFits === false) reasons.push("the voice mode is not Cloud for every part");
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
  // The persona stands first, so only the digest is ever cut.
  return `${head}${body}`.slice(0, GEMINI_INSTRUCTIONS_MAX);
}

/** One answer of hers: its words, its sound and where that sound lies in what was handed to the speaker. */
type Answer = {
  clock: LiveCaptionClock;
  from: number;
  heard: string;
  done: boolean;
  shown: number;
};

export class LiveConversation {
  private readonly deps: LiveConversationDeps;
  private readonly voice: RealtimeVoice;
  private readonly now: () => number;
  private handle: Extract<StartResult, { ok: true }>["handle"] | null = null;
  private readonly cancelled = new Set<string>();
  private readonly open = new Map<string, AbortController>();
  private counts = { calls: 0, approved: 0, refused: 0, goAway: 0 };
  private lastStop = "";
  private running = false;
  /** Moves on every close, so a start still waiting for its connection knows it was closed meanwhile. */
  private generation = 0;
  private current: LiveStatus = LIVE_OFF;
  private fails = 0;
  private model = "";
  private voiceName = "";
  private volume = 1;
  private settingsKey = "";

  /** Answers whose sound is not over yet, oldest first. */
  private answers: Answer[] = [];
  /** Sound handed to the speaker since it was last empty or flushed, in milliseconds. */
  private handed = 0;
  private unplayed = 0;
  private pump: unknown = null;
  private phase: LivePhaseNow | "" = "";
  private heard = "";
  private heardFresh = false;
  /** The last sign that the engine is on a turn: words of his, or an answer, a sound, a call of hers. */
  private answerSignAt = -1;
  private hearingSignAt = -1;
  private readonly watchers = new Set<() => void>();
  /** This turn went to this PC: whatever the engine still says about it is not played. */
  private skipping = false;

  constructor(deps: LiveConversationDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    // Every connection the voice opens (the first, a renewal, a reconnect) carries this class's event handler.
    this.voice = deps.createVoice(async (input) => {
      const result = await deps.start({
        ...input,
        onEvent: (event) => {
          input.onEvent?.(event);
          this.onEvent(event);
        },
      });
      this.handle = result.ok ? result.handle : null;
      return result;
    });
  }

  /* ------------------------------------------------------------- status */

  status(): LiveStatus {
    return this.current;
  }

  private say(next: LiveStatus): void {
    this.current = next;
    this.deps.onStatus?.(next);
    for (const look of [...this.watchers]) look();
  }

  private facts(extra: { retryAt?: number | null; resting?: boolean } = {}) {
    return { model: this.model, voice: this.voiceName, ...extra };
  }

  private failed(failure: RealtimeFailure | { text: string }): void {
    const code = classifyLiveFailure(failure);
    this.fails += 1;
    // A switch he has to turn is not waited for; anything else is worth another look after a rest.
    const byHand = ["off", "mode", "cloud-off", "not-allowed", "paid-off", "privacy", "no-desktop"];
    const stopped = ["muted", "paused", "halted"];
    const retryAt = [...byHand, ...stopped].includes(code)
      ? null
      : this.now() + liveCooldownMs(this.fails);
    this.say(
      liveStatus(liveCanRetryAlone(code) ? "fallback" : "blocked", code, this.facts({ retryAt })),
    );
  }

  /** May a start be tried now? Not while one failed a moment ago (`retry` clears that). */
  mayStart(): boolean {
    const { phase, retryAt } = this.current;
    if (phase === "off") return true;
    if (phase === "live" || phase === "starting") return false;
    return retryAt !== null && this.now() >= retryAt;
  }

  /** He changed something or pressed Try again: the next start does not wait. */
  retry(): void {
    this.fails = 0;
    if (this.current.phase === "fallback" || this.current.phase === "blocked") this.say(LIVE_OFF);
  }

  /* ------------------------------------------------------ start and close */

  private settingsOf(request: LiveConversationRequest): SessionSettings {
    return {
      instructions: liveInstructions(
        request.persona,
        request.memoryDigest,
        this.deps.isSensitive ?? looksSensitive,
      ),
      ...(request.voice ? { voice: request.voice } : {}),
      ...(request.language ? { language: request.language } : {}),
      ...(request.vocabulary?.length ? { vocabulary: request.vocabulary } : {}),
      ...(request.tools?.length ? { tools: request.tools } : {}),
    };
  }

  /** What a change of applies with a new connection (the memory digest alone is no reason to reconnect). */
  private static keyOf(request: LiveConversationRequest): string {
    return JSON.stringify([request.persona, request.voice, request.language]);
  }

  /** Open the session when every rule allows it; the reasons when not. */
  async start(
    request: LiveConversationRequest,
  ): Promise<{ ok: true } | { ok: false; reasons: string[] }> {
    const refused = liveConversationRefusals(request.facts);
    if (refused.length) {
      if (request.facts.enabled && request.facts.surface === "auto")
        this.failed({ text: refused[0] ?? "" });
      return { ok: false, reasons: refused };
    }
    if (this.running) return { ok: true };
    const generation = this.generation;
    this.voice.setMuted(false);
    this.cancelled.clear();
    this.voiceName = request.voice ?? "";
    this.model = "";
    this.settingsKey = LiveConversation.keyOf(request);
    this.setVolume(request.volume ?? this.volume);
    this.say(liveStatus("starting", "ok", this.facts()));
    const out = await this.voice.start({
      gate: { ...request.gate, surface: "auto", sessionConsent: request.facts.sessionConsent },
      cloud: request.cloud,
      settings: this.settingsOf(request),
      router: request.router,
      onText: (assistant, heard) => this.onText(assistant, heard),
      onSound: (ms) => this.onSound(ms),
      onCut: (unplayedMs) => this.cut(unplayedMs),
      onOpen: ({ model }) => {
        this.model = model;
        // A reopened connection goes on where the talk was; the first one is announced below, once it counts.
        if (!this.running || generation !== this.generation) return;
        this.fails = 0;
        this.say(liveStatus("live", "ok", this.facts()));
      },
      onDown: (_reason, failure) => {
        this.dropAll();
        this.say(liveStatus("fallback", classifyLiveFailure(failure), this.facts()));
      },
      onRest: () => {
        this.dropAll();
        this.say(liveStatus("live", "ok", this.facts({ resting: true })));
      },
      onStop: (reason, failure) => {
        this.dropAll();
        this.running = false;
        this.handle = null;
        this.lastStop = reason;
        this.failed(failure?.text || failure?.why ? failure : { text: reason });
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
    if (out.ok) {
      if (out.model) this.model = out.model;
      this.fails = 0;
      this.say(liveStatus("live", "ok", this.facts()));
      this.setPhase("listening");
      return { ok: true };
    }
    this.failed(out.failure ?? { text: out.reasons.join("; ") });
    return { ok: false, reasons: out.reasons };
  }

  /** Mute, tray pause, Stop everything, leaving Auto or a privacy-mode change: the session closes at once. */
  async close(signal: LiveCloseSignal): Promise<void> {
    const reason = CLOSE_WORDS[signal] ?? "owner stopped";
    this.generation += 1;
    this.lastStop = reason;
    if (signal === "mute") this.voice.setMuted(true);
    const was = this.running;
    this.dropAll();
    this.running = false;
    this.handle = null;
    this.cancelled.clear();
    for (const call of this.open.values()) call.abort();
    this.open.clear();
    this.phase = "";
    const code = CLOSE_CODES[signal];
    this.say(code === "off" ? LIVE_OFF : liveStatus("blocked", code, this.facts()));
    await this.voice.stop(reason);
    if (was) this.deps.onStop?.(reason);
  }

  stats(): LiveConversationStats {
    return { running: this.running, ...this.counts, lastStop: this.lastStop };
  }

  /** The settings of the talk as they are now: a new mood or voice is taken over in the next pause. */
  refresh(request: LiveConversationRequest): void {
    this.setVolume(request.volume ?? this.volume);
    const key = LiveConversation.keyOf(request);
    if (!this.running || key === this.settingsKey) return;
    this.settingsKey = key;
    this.voiceName = request.voice ?? "";
    this.voice.update?.(this.settingsOf(request));
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.voice.setVolume?.(volume);
  }

  /* ----------------------------------------------------------- the turn */

  /** The engine is on air and nothing keeps it from hearing him. */
  answering(): boolean {
    return this.running && this.current.phase === "live";
  }

  speaking(): boolean {
    return this.phase === "speaking";
  }

  /**
   * This PC's ear finished a sentence of his. True: the engine has it and answers. False: it does not, and the caller
   * takes the same words itself. `streamed` says whether his voice went out while he spoke (`since`: when he began);
   * otherwise the words are handed over as text.
   */
  async offer(text: string, at: { streamed: boolean; since: number }): Promise<boolean> {
    if (!this.answering()) return false;
    let since = at.since;
    if (!at.streamed) {
      since = this.now();
      this.noteHeard(text);
      this.setPhase("thinking");
      if (!(await this.voice.sendText?.(text))) return false;
    }
    if (this.answerSignAt >= since) return true;
    const taken = await new Promise<boolean>((resolve) => {
      const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
      const clear =
        this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
      const settle = (out: boolean) => {
        clear(limit);
        this.watchers.delete(look);
        resolve(out);
      };
      const look = () => {
        if (this.answerSignAt >= since) settle(true);
        else if (!this.answering()) settle(false);
      };
      const limit = set(() => settle(false), FIRST_SIGN_MS);
      this.watchers.add(look);
      look();
    });
    if (taken || !this.answering()) return taken;
    if (this.hearingSignAt >= since || !at.streamed) {
      // It hears, and said nothing to this: this PC answers, and a late answer is not played over it.
      this.skipping = true;
      this.setPhase("listening");
    } else {
      // No sign of life at all: the line is dead although it looks open.
      this.dropAll();
      this.running = false;
      this.handle = null;
      this.failed({ code: 0, text: "no answer in time", why: "timeout" });
      await this.voice.stop("no answer in time");
    }
    return false;
  }

  /** This PC answers the sentence he just said: what of it still waits for a connection never goes out. */
  forget(): void {
    this.voice.forget?.();
  }

  /** This PC heard him take the floor: her sound, her caption and the record of the turn stop at this word. */
  interrupt(): void {
    const unplayed = this.voice.backlogMs?.() ?? 0;
    if (!this.answers.length && unplayed <= 0) return;
    this.voice.interrupt?.();
    this.cut(unplayed);
  }

  /** Lower her voice while it is not clear yet whether he is talking to her. */
  duck(level: number): void {
    this.voice.duck?.(level);
  }

  /**
   * Try the line with a turn in words: no microphone is needed. It uses the running session, or opens one and closes
   * it again. The caller has checked that he asked for it.
   */
  async test(request: LiveConversationRequest, line: string): Promise<LiveTest> {
    const began = this.now();
    const own = !this.running;
    if (own) {
      this.retry();
      const out = await this.start(request);
      if (!out.ok) return { ok: false, code: this.current.code, line: this.current.line };
    }
    const connectMs = this.now() - began;
    const asked = this.now();
    let firstSoundMs = -1;
    const done = await new Promise<boolean>((resolve) => {
      const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
      const clear =
        this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
      const settle = (out: boolean) => {
        clear(limit);
        this.watchers.delete(look);
        resolve(out);
      };
      const look = () => {
        if (!this.running) return settle(false);
        if (this.handed > 0 && firstSoundMs < 0) firstSoundMs = this.now() - asked;
        if (firstSoundMs >= 0 && !this.answers.length) settle(true);
      };
      const limit = set(() => settle(false), 20_000);
      this.watchers.add(look);
      void this.offer(line, { streamed: false, since: asked }).then((ok) => {
        if (!ok) settle(false);
      });
    });
    const result: LiveTest =
      done && firstSoundMs >= 0
        ? {
            ok: true,
            connectMs,
            firstSoundMs,
            totalMs: this.now() - began,
            model: this.model,
          }
        : { ok: false, code: "timeout", line: liveStatus("fallback", "timeout").line };
    if (own && this.running) await this.close("leave-auto");
    return result;
  }

  /* -------------------------------------------------- what the engine says */

  private setPhase(next: LivePhaseNow): void {
    if (this.phase === next || !this.running) return;
    this.phase = next;
    this.deps.onPhase?.(next);
  }

  private sign(kind: "answer" | "hearing"): void {
    if (kind === "answer") this.answerSignAt = this.now();
    else this.hearingSignAt = this.now();
    for (const look of [...this.watchers]) look();
  }

  private noteHeard(text: string): void {
    const line = text.trim();
    if (!line || line === this.heard) return;
    const last = this.answers[this.answers.length - 1];
    // Words that go on from the last ones are the same sentence; anything else is his next turn.
    const same = this.heard !== "" && line.startsWith(this.heard);
    this.heard = line;
    this.heardFresh = !(last && same);
    if (last && same) last.heard = line;
    this.deps.onCaption?.("user", line, true);
  }

  private onText(assistant: string, heard: string): void {
    if (heard && heard.trim() !== this.heard) {
      this.sign("hearing");
      if (this.skipping && !heard.trim().startsWith(this.heard)) this.skipping = false;
      this.noteHeard(heard);
    }
    const answer = this.answers[this.answers.length - 1];
    if (answer && !answer.done && assistant) answer.clock.setText(assistant);
  }

  private onSound(ms: number): void {
    const answer = this.answers[this.answers.length - 1];
    if (!answer) return;
    answer.clock.addAudio(ms);
    this.handed += ms;
    this.sign("answer");
    this.step();
    this.runPump();
  }

  private runPump(): void {
    if (this.pump !== null) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const beat = () => {
      this.pump = null;
      this.step();
      if (this.answers.length) this.pump = set(beat, PUMP_MS);
    };
    this.pump = set(beat, PUMP_MS);
  }

  private stopPump(): void {
    if (this.pump === null) return;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.pump);
    this.pump = null;
  }

  /** Bring the caption and the speaking state to where the speaker is. */
  private step(): void {
    const backlog = this.voice.backlogMs?.() ?? 0;
    this.unplayed = backlog;
    const played = Math.max(0, this.handed - backlog);
    if (backlog > 0) this.setPhase("speaking");
    while (this.answers.length) {
      const answer = this.answers[0]!;
      const view = answer.clock.at(
        Math.min(played - answer.from, answer.clock.receivedMs || played - answer.from),
      );
      const over =
        answer.done && (view.complete || played - answer.from >= answer.clock.receivedMs);
      if (over) {
        this.answers.shift();
        this.finish(answer, answer.clock.fullText, false);
        continue;
      }
      if (view.words !== answer.shown) {
        answer.shown = view.words;
        this.deps.onCaption?.("friday", view.text, true);
      }
      break;
    }
    if (backlog <= 0 && !this.answers.length) {
      this.handed = 0;
      this.setPhase("listening");
    }
    if (this.watchers.size) for (const look of [...this.watchers]) look();
  }

  private finish(answer: Answer, said: string, interrupted: boolean): void {
    if (said) this.deps.onCaption?.("friday", said, false);
    if (!said && !answer.heard) return;
    const test = this.deps.isSensitive ?? looksSensitive;
    let sensitive = true;
    try {
      sensitive = test(answer.heard) || test(said);
    } catch {
      /* a test that cannot answer keeps the turn private */
    }
    this.deps.onTurn?.({ heard: answer.heard, said, interrupted, sensitive, model: this.model });
  }

  /** Her voice stopped with `unplayed` milliseconds still in the speaker. */
  private cut(unplayed: number): void {
    this.stopPump();
    const played = Math.max(0, this.handed - unplayed);
    const answers = this.answers;
    this.answers = [];
    this.handed = 0;
    this.unplayed = 0;
    for (const answer of answers) {
      const inside = played - answer.from;
      // An answer none of which was heard was never said.
      if (inside <= 0) continue;
      const whole = answer.done && inside >= answer.clock.receivedMs;
      this.finish(answer, whole ? answer.clock.fullText : answer.clock.cut(inside), !whole);
    }
    this.setPhase("listening");
  }

  /** The connection is gone: what she was saying ends where it was. */
  private dropAll(): void {
    if (this.answers.length) this.cut(this.voice.backlogMs?.() || this.unplayed);
    this.stopPump();
    this.handed = 0;
    this.skipping = false;
  }

  private onEvent(event: RealtimeServerEvent): void {
    switch (event.type) {
      case "session.go_away":
        // The provider will close the connection soon; the realtime voice reconnects (with the kept resumption handle).
        this.counts.goAway += 1;
        return;
      case "input_audio_buffer.speech_stopped":
        this.setPhase("thinking");
        return;
      case "response.created": {
        if (this.skipping) {
          this.voice.dropAnswer?.();
          return;
        }
        if (this.heardFresh && this.heard) this.deps.onCaption?.("user", this.heard, false);
        this.answers.push({
          clock: new LiveCaptionClock(),
          from: this.handed,
          heard: this.heardFresh ? this.heard : "",
          done: false,
          shown: 0,
        });
        this.heardFresh = false;
        this.sign("answer");
        if (this.phase !== "speaking") this.setPhase("thinking");
        return;
      }
      case "response.done": {
        const answer = this.answers[this.answers.length - 1];
        if (!answer) return;
        answer.done = true;
        answer.clock.end();
        this.step();
        return;
      }
      case "response.function_call_cancelled":
        for (const id of (event["ids"] as unknown[]) ?? []) {
          this.cancelled.add(String(id));
          this.open.get(String(id))?.abort();
        }
        return;
      case "response.function_call": {
        const calls = Array.isArray(event["calls"])
          ? (event["calls"] as RealtimeFunctionCall[])
          : [];
        if (calls.length) {
          this.sign("answer");
          if (this.phase !== "speaking") this.setPhase("thinking");
        }
        for (const call of calls) void this.answer(call);
        return;
      }
      default:
    }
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
    const own = Object.hasOwn(this.deps.own ?? {}, call.name)
      ? this.deps.own?.[call.name]
      : undefined;
    if (!own && !this.deps.approve) {
      verdict = { ok: false, error: "FRIDAY's tool gate is not connected, so nothing was run" };
    } else {
      const ends = new AbortController();
      this.open.set(call.id, ends);
      try {
        verdict = own ? await own(call, ends.signal) : await this.deps.approve!(call);
      } catch {
        verdict = { ok: false, error: "the tool gate could not be asked, so nothing was run" };
      } finally {
        this.open.delete(call.id);
      }
    }
    if (verdict.ok === true) this.counts.approved += 1;
    else this.counts.refused += 1;
    if (!this.running || this.cancelled.has(call.id)) return;
    const response: Record<string, unknown> =
      verdict.ok === true
        ? { result: verdict.result ?? "done" }
        : { error: String(verdict.error || "not allowed") };
    const answer: RealtimeToolAnswer = {
      id: call.id,
      name: call.name,
      response,
      // The Brain takes seconds: she finishes the sentence she is in before she uses it.
      ...(own ? { scheduling: "WHEN_IDLE" as const } : {}),
    };
    // The connection may have been exchanged while the Brain worked: the answer goes to the one of this moment.
    if (this.voice.sendToolResponse) await this.voice.sendToolResponse([answer]);
    else await this.handle?.sendToolResponse?.([answer]);
  }
}
