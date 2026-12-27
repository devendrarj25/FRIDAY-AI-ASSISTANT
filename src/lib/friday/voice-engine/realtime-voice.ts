/**
 * FRIDAY · realtime voice session: the microphone and the speaker joined to a realtime provider.
 *
 * Capture comes from the one shared microphone stream (`subscribeCaptureFrames`; no second stream), is
 * resampled to the provider rate, sent as PCM16, and never waits for the answer. Answer audio goes to one
 * playback queue; when the owner speaks over it the speaker is flushed first and the provider is told how many
 * milliseconds were really heard. A cloud session also passes the voice router (provider allowed, key saved,
 * quota, paid approval, privacy) and is counted in the usage ledger.
 *
 * Rules kept here:
 *   · a stop is final. Every start, wait and reconnect carries the number of the stop before it, so nothing that was
 *     under way when Stop everything, a mute or a pause came can open the connection again;
 *   · sound leaves this PC only while `streamAllowed` says yes (FRIDAY is being spoken to). What was said just before
 *     that is kept here (`preroll.ts`) and handed over with the first frame; when the way closes the provider is told;
 *   · a connection nobody talks to rests: it is closed after `restAfterMs` and opened again by the next words for her;
 *   · it is renewed in a pause before the provider's own limit, or when the provider says it will close soon.
 *
 * Every dependency is injected, so the join is tested without a microphone, a speaker or a network. A live
 * provider session has not been run.
 */
import type { RealtimeFailure, StartResult } from "../realtime-client";
import type {
  GateInput,
  RealtimeServerEvent,
  RealtimeToolAnswer,
  SessionSettings,
} from "../realtime-protocol";
import {
  base64ToPcm16,
  floatToPcm16,
  pcm16ToBase64,
  pcm16ToFloat,
  realtimeFormat,
  samplesToMs,
  StreamResampler,
} from "./audio-format";
import { EchoCanceller } from "./audio-aec";
import type { PcmPlayback, PlaybackStats } from "./playback-scheduler";
import { Preroll } from "./preroll";
import { routeVoice, type UsageLedger, type VoiceCloudSettings } from "./voice-provider-router";

type Start = (input: {
  gate: GateInput;
  cloud?: { provider: string; model: string };
  settings: SessionSettings;
  onAudio?: (base64: string) => void;
  onText?: (assistant: string, heard: string) => void;
  onStop?: (reason: string, failure?: RealtimeFailure) => void;
  onBargeIn?: () => number | void;
  isAudible?: () => boolean;
  onEvent?: (event: RealtimeServerEvent) => void;
  signal?: AbortSignal;
}) => Promise<StartResult>;

/** The audio of FRIDAY's own words before she was addressed: at most this much is ever handed over. */
export const PREROLL_MS = 1_500;
/** While a connection is being made he may already be talking: up to this much waits for it. */
export const CONNECT_KEEP_MS = 8_000;
/** This long without a word from him is a pause in which a connection may be exchanged. */
const PAUSE_MS = 700;
/** A connection that lived this long and dropped is a new misfortune, not the next failure of the same one. */
const HEALTHY_MS = 60_000;

export type RealtimeVoiceDeps = {
  start: Start;
  subscribe: (
    tap: (samples: ArrayLike<number>, fromRate: number, atMono: number) => void,
  ) => () => void;
  playback: PcmPlayback;
  ledger: UsageLedger;
  /** Called after the usage changed so it can be saved. */
  persistLedger?: () => void;
  now?: () => number;
  /** Frames sent but not yet acknowledged; more than this are dropped, never queued. */
  maxInflight?: number;
  /** May the microphone's sound leave this PC at this moment? Asked for every frame; absent means always. */
  streamAllowed?: () => boolean;
  /** Close a connection after this long without a word for her or from her; her next words reopen it. Off when omitted. */
  restAfterMs?: number;
  /** Reconnect after a drop that was not the owner's doing: at most `max` tries, doubling the wait each time. */
  recovery?: {
    max: number;
    baseMs: number;
    sleep?: (ms: number) => Promise<void>;
    /** False for an end that another try cannot change (a refused key). */
    worthIt?: (failure: RealtimeFailure) => boolean;
  };
  /**
   * Take FRIDAY's own voice out of the microphone before it is sent. `contextToMono` turns an audio-clock time
   * (seconds) into the millisecond clock the microphone frames use. Off when omitted.
   */
  echo?: { contextToMono: (contextSeconds: number) => number };
  /**
   * A provider session has a limit (OpenAI Realtime: 60 minutes). Before it, the session is closed and opened
   * again through the same router and quota check, so a long talk is not cut off by the provider mid-sentence.
   * The main process names the time for the model it chose; `afterMs` is used when it does not. Off when omitted.
   */
  renewal?: {
    afterMs: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  };
  /** Called just before sound is scheduled (a suspended audio context is resumed here). */
  beforeSound?: () => void;
};

export type RealtimeVoiceRequest = {
  gate: GateInput;
  cloud: { provider: string; model: string };
  settings: SessionSettings;
  router: {
    cloud: VoiceCloudSettings;
    privacyMode: boolean;
    billingAllowsPaid: boolean;
    online: boolean;
  };
  onText?: (assistant: string, heard: string) => void;
  /** A piece of the current answer was scheduled, with its length. */
  onSound?: (ms: number) => void;
  /** The owner spoke over the answer: the speaker was flushed with `unplayedMs` of sound still in it. */
  onCut?: (unplayedMs: number) => void;
  /** The connection is up (the first, a renewed or a reopened one). */
  onOpen?: (info: { model: string }) => void;
  /** The connection is gone and another try is on its way: until `onOpen` this session answers nothing. */
  onDown?: (reason: string, failure: RealtimeFailure) => void;
  /** Nobody talked for a while: closed on purpose, opened again by the next words for her. */
  onRest?: () => void;
  onStop?: (reason: string, failure?: RealtimeFailure) => void;
};

export type RealtimeVoiceStats = {
  running: boolean;
  /** Connected right now (a resting or reconnecting session is running without being connected). */
  connected: boolean;
  resting: boolean;
  sentFrames: number;
  droppedFrames: number;
  bargeIns: number;
  elapsedMs: number;
  playback: PlaybackStats;
  /** Echo canceller picture, or null when it is off. */
  echo: { delayMs: number; erleDb: number | null; doubleTalkFrames: number } | null;
};

export type RealtimeVoiceStart =
  { ok: true; model?: string } | { ok: false; reasons: string[]; failure?: RealtimeFailure };

export type RealtimeVoice = {
  start: (request: RealtimeVoiceRequest) => Promise<RealtimeVoiceStart>;
  stop: (reason?: string) => Promise<void>;
  setMuted: (muted: boolean) => void;
  stats: () => RealtimeVoiceStats;
  /** Milliseconds of the current answer that were really heard. */
  playedMs?: () => number;
  /** Sound of the answer still waiting in the speaker, in milliseconds. */
  backlogMs?: () => number;
  /** Lower (below 1) or restore (1) her voice without stopping it. */
  duck?: (level: number) => void;
  setVolume?: (volume: number) => void;
  /** This PC heard him take the floor: stop her sound now and forget the rest of the answer. Returns what was heard. */
  interrupt?: () => number;
  /** A turn in words; it opens a resting connection. False when it could not be handed over. */
  sendText?: (text: string) => Promise<boolean>;
  dropAnswer?: () => void;
  /** The sentence that waits here for a connection was answered elsewhere: it is not handed over any more. */
  forget?: () => void;
  /** FRIDAY's answers to function calls, on the connection of this moment. */
  sendToolResponse?: (responses: RealtimeToolAnswer[]) => Promise<void>;
  /** Other settings (a mood, a voice) for the session: they apply with the next connection, made in the next pause. */
  update?: (settings: SessionSettings) => void;
  /** The provider will close the connection soon: exchange it in the next pause, at the latest in `withinMs`. */
  renewSoon?: (withinMs: number) => void;
};

const rmsAudible = (audio: Float32Array): boolean => {
  let sum = 0;
  for (const v of audio) sum += v * v;
  return Math.sqrt(sum / Math.max(1, audio.length)) > 0.01;
};

export function createRealtimeVoice(deps: RealtimeVoiceDeps): RealtimeVoice {
  const now = deps.now ?? Date.now;
  const maxInflight = deps.maxInflight ?? 8;
  const allowed = deps.streamAllowed ?? (() => true);
  let handle: Extract<StartResult, { ok: true }>["handle"] | null = null;
  let request: RealtimeVoiceRequest | null = null;
  let unsubscribe: (() => void) | null = null;
  let resampler: StreamResampler | null = null;
  let resamplerRate = 0;
  let muted = false;
  let inflight = 0;
  let sent = 0;
  let dropped = 0;
  let barge = 0;
  let startedAt = 0;
  let provider = "";
  let running = false;
  let resting = false;
  let opening: Promise<RealtimeVoiceStart> | null = null;
  let canceller: EchoCanceller | null = null;
  let nearIndex: number | null = null;
  let refResampler: StreamResampler | null = null;
  /** The way was open for the last frame: its closing is told to the provider once. */
  let streaming = false;
  /** The last moment something was said to or by her. */
  let activeAt = 0;
  let voicedAt = Number.NEGATIVE_INFINITY;
  /** Exchange the connection in the next pause, at the latest at this moment. */
  let renewBy = 0;
  const preroll = new Preroll(PREROLL_MS);

  /** Moves on every stop: whatever was waiting when it came sees another number and ends. */
  let epoch = 0;
  let abort: AbortController | null = null;
  const OWNER_STOPS = new Set(["stopped", "settings closed"]);
  const final = (reason: string) => reason.startsWith("owner stopped") || OWNER_STOPS.has(reason);
  let attemptsMade = 0;
  let renewalTimer: unknown = null;
  const clearRenewal = () => {
    renewBy = 0;
    if (renewalTimer === null) return;
    (
      deps.renewal?.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    )(renewalTimer);
    renewalTimer = null;
  };

  /** Close the connection in hand and count its minutes; the session itself may go on. */
  const hangUp = async (flush = true) => {
    clearRenewal();
    const old = handle;
    handle = null;
    streaming = false;
    if (flush) deps.playback.flush();
    if (!old) return;
    deps.ledger.addAudio(provider, (now() - startedAt) / 60_000);
    deps.persistLedger?.();
    await old.stop();
  };

  /** The whole session ends: the microphone is let go and nothing opens again. */
  const end = async (reason: string, failure?: RealtimeFailure) => {
    if (!running) return;
    running = false;
    resting = false;
    unsubscribe?.();
    unsubscribe = null;
    deps.playback.onScheduled(null);
    canceller = null;
    preroll.clear();
    const mine = request;
    request = null;
    await hangUp();
    if (!final(reason)) mine?.onStop?.(reason, failure);
  };

  /** Close and open again at once, in a pause: the talk goes on through the provider's resumption handle. */
  const exchange = async () => {
    const mine = epoch;
    const current = request;
    if (!current || !handle) return;
    preroll.keepMs = CONNECT_KEEP_MS;
    await hangUp(false);
    if (mine !== epoch) return;
    attemptsMade = 0; // a renewal is not a failure: it gets the full set of tries
    const again = await connect(current);
    if (!again.ok) await lost("session renewal", again.failure, again.reasons);
  };

  /** The connection ended without him: try again when that can help, else end the session with the reason. */
  const lost = async (reason: string, failure?: RealtimeFailure, refused?: string[]) => {
    const mine = epoch;
    const current = request;
    if (!running || !current) return;
    const why = failure ?? { code: 0, text: refused?.join("; ") ?? reason };
    if (!refused && now() - startedAt > HEALTHY_MS) attemptsMade = 0;
    await hangUp();
    if (mine !== epoch) return;
    const recovery = deps.recovery;
    const sleep = recovery?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let text = refused ? `reconnect refused: ${refused.join("; ")}` : reason;
    let last = why;
    while (
      recovery &&
      attemptsMade < recovery.max &&
      recovery.worthIt?.(last) !== false &&
      !final(reason)
    ) {
      attemptsMade += 1;
      preroll.keepMs = CONNECT_KEEP_MS;
      current.onDown?.(reason, last);
      await sleep(recovery.baseMs * 2 ** (attemptsMade - 1));
      if (mine !== epoch) return;
      // The router and the quota are asked again; a refusal ends the session with that reason.
      const again = await connect(current);
      if (again.ok || mine !== epoch) return;
      text = `reconnect refused: ${again.reasons.join("; ")}`;
      last = again.failure ?? { code: 0, text: again.reasons.join("; ") };
      if (!again.asked) break;
    }
    await end(text, last);
  };

  type Connected = RealtimeVoiceStart & { asked?: boolean };

  /** Ask the router, open one connection, and give it the speaker. The microphone is already joined. */
  const connect = async (current: RealtimeVoiceRequest): Promise<Connected> => {
    const mine = epoch;
    const decision = routeVoice(
      {
        need: "realtime-audio",
        needInterruption: true,
        sensitive: false,
        privacyMode: current.router.privacyMode,
        billingAllowsPaid: current.router.billingAllowsPaid,
        online: current.router.online,
      },
      current.router.cloud,
      deps.ledger,
    );
    if (decision.active !== "cloud" || decision.provider?.id !== current.cloud.provider) {
      const why = decision.refused.find((r) => r.id === current.cloud.provider)?.why;
      return { ok: false, asked: false, reasons: [why ?? decision.reason] };
    }
    startedAt = activeAt = now();
    provider = current.cloud.provider;
    abort = new AbortController();
    let mineHandle: typeof handle = null;
    let gone: { reason: string; failure: RealtimeFailure | undefined } | null = null;
    const result = await deps.start({
      gate: current.gate,
      cloud: current.cloud,
      settings: current.settings,
      signal: abort.signal,
      isAudible: () => deps.playback.backlogMs() > 0,
      onAudio: (base64) => {
        if (mine !== epoch) return;
        const pcm = base64ToPcm16(base64);
        deps.beforeSound?.();
        activeAt = now();
        if (deps.playback.enqueue(pcm))
          current.onSound?.(samplesToMs(pcm.length, realtimeFormat(provider).outputRate));
      },
      onBargeIn: () => {
        const unplayed = deps.playback.backlogMs();
        const played = cutAnswer();
        current.onCut?.(unplayed);
        return played;
      },
      onEvent: (event) => {
        if (event.type === "response.created") deps.playback.beginAnswer();
        else if (event.type === "session.go_away") renewSoon(Number(event["timeLeftMs"]) || 10_000);
      },
      ...(current.onText ? { onText: current.onText } : {}),
      onStop: (reason, failure) => {
        if (mine !== epoch) return;
        // An end that comes before the start was even answered is told by the answer.
        if (!mineHandle) gone = { reason, failure };
        else if (handle === mineHandle) void lost(reason, failure);
      },
    });
    abort = null;
    if (mine !== epoch) {
      if (result.ok) await result.handle.stop();
      return { ok: false, asked: true, reasons: ["stopped"] };
    }
    if (!result.ok)
      return {
        ok: false,
        asked: true,
        reasons: result.reasons,
        ...(result.failure ? { failure: result.failure } : {}),
      };
    mineHandle = result.handle;
    // One request is counted when the session opens; audio minutes are added when it ends.
    deps.ledger.record(provider, 0);
    deps.persistLedger?.();
    const early = gone as { reason: string; failure: RealtimeFailure | undefined } | null;
    if (early)
      return {
        ok: false,
        asked: true,
        reasons: [early.reason],
        ...(early.failure ? { failure: early.failure } : {}),
      };
    handle = result.handle;
    resting = false;
    inflight = 0;
    const renewAfter = result.renewAfterMs ?? deps.renewal?.afterMs ?? 0;
    if (deps.renewal && renewAfter > 0) {
      const set = deps.renewal.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      renewalTimer = set(() => {
        renewalTimer = null;
        renewSoon(120_000);
      }, renewAfter);
    }
    preroll.keepMs = PREROLL_MS;
    current.onOpen?.({ model: result.model ?? current.cloud.model });
    return { ok: true, asked: true, ...(result.model ? { model: result.model } : {}) };
  };

  const quietNow = () => deps.playback.backlogMs() <= 0 && now() - voicedAt > PAUSE_MS;
  const renewSoon = (withinMs: number) => {
    if (!handle) return;
    if (quietNow()) {
      renewBy = 0;
      void exchange();
      return;
    }
    renewBy = now() + Math.max(0, withinMs - 1_000);
  };

  /** Stop the speaker; the milliseconds of this answer that were heard. */
  const cutAnswer = (): number => {
    const played = Math.round(deps.playback.answerPlayedMs());
    barge += 1;
    deps.playback.flush();
    return played;
  };

  /** Open a resting session again; what he says meanwhile waits in the preroll. */
  const wake = (): Promise<RealtimeVoiceStart> => {
    if (opening) return opening;
    const current = request;
    const mine = epoch;
    if (!current || !running || handle)
      return Promise.resolve(
        handle ? { ok: true } : { ok: false, reasons: ["the session is not running"] },
      );
    preroll.keepMs = CONNECT_KEEP_MS;
    attemptsMade = 0;
    opening = connect(current)
      .then(async (out) => {
        if (!out.ok && mine === epoch)
          await end(
            out.reasons.join("; "),
            out.failure ?? { code: 0, text: out.reasons.join("; ") },
          );
        return out;
      })
      .finally(() => (opening = null));
    return opening;
  };

  const sendAudio = (audio: Float32Array) => {
    if (!handle) return;
    if (inflight >= maxInflight) {
      dropped += 1;
      return;
    }
    inflight += 1;
    sent += 1;
    void handle
      .sendAudio(pcm16ToBase64(floatToPcm16(audio)))
      .catch(() => void (dropped += 1))
      .finally(() => void (inflight = Math.max(0, inflight - 1)));
  };

  /** One captured frame, on its way out or into the short memory of this PC. */
  const onFrame = (samples: ArrayLike<number>, fromRate: number, atMono: number) => {
    if (!running) return;
    const inputRate = realtimeFormat(provider).inputRate;
    if (!resampler || resamplerRate !== fromRate) {
      resampler = new StreamResampler(fromRate, inputRate);
      resamplerRate = fromRate;
    }
    let audio = resampler.push(samples);
    if (audio.length === 0) return;
    // Every frame goes through the canceller, sent or not, so its picture of the room never has a hole.
    if (canceller) {
      if (nearIndex === null) {
        const frameMs = (samples.length / fromRate) * 1000;
        nearIndex = Math.round(((atMono - frameMs) * inputRate) / 1000);
      }
      audio = canceller.process(audio, nearIndex);
      nearIndex += audio.length;
    }
    const at = now();
    if (rmsAudible(audio)) voicedAt = at;
    if (muted) {
      preroll.clear();
      return;
    }
    const open = allowed();
    if (!open) {
      if (streaming) {
        streaming = false;
        void handle?.pauseAudio?.();
      }
      preroll.push(audio, inputRate);
    } else if (!handle) {
      preroll.push(audio, inputRate);
      // Only a voice opens a resting connection: a hands-free room is quiet for hours and costs nothing then.
      if (resting && at - voicedAt < 100) void wake();
    } else {
      if (!streaming || preroll.heldMs > 0) {
        const kept = preroll.take();
        const total = kept.reduce((n, f) => n + f.samples.length, 0);
        if (total) {
          const joined = new Float32Array(total);
          let o = 0;
          for (const f of kept) {
            joined.set(f.samples, o);
            o += f.samples.length;
          }
          sendAudio(joined);
        }
        streaming = true;
      }
      sendAudio(audio);
      if (at - voicedAt < 100) activeAt = at;
    }
    if (!handle) return;
    if (deps.playback.backlogMs() > 0) activeAt = at;
    if (renewBy && (quietNow() || at >= renewBy)) {
      renewBy = 0;
      void exchange();
    } else if (deps.restAfterMs && at - activeAt > deps.restAfterMs) {
      resting = true;
      preroll.keepMs = PREROLL_MS;
      void hangUp();
      request?.onRest?.();
    }
  };

  return {
    async start(asked) {
      if (running) return { ok: false, reasons: ["a realtime voice session is already running"] };
      running = true;
      request = asked;
      provider = asked.cloud.provider;
      attemptsMade = 0;
      sent = dropped = barge = inflight = 0;
      resampler = null;
      resamplerRate = 0;
      streaming = false;
      voicedAt = Number.NEGATIVE_INFINITY;
      preroll.clear();
      preroll.keepMs = CONNECT_KEEP_MS;
      const inputRate = realtimeFormat(provider).inputRate;
      canceller = null;
      nearIndex = null;
      refResampler = null;
      const mine = epoch;
      // Joined before the connection is up: what he says meanwhile is kept and handed over with it.
      unsubscribe = deps.subscribe(onFrame);
      const out = await connect(asked);
      if (!out.ok) {
        if (mine === epoch) {
          unsubscribe?.();
          unsubscribe = null;
          running = false;
          request = null;
          provider = "";
        }
        return {
          ok: false,
          reasons: out.reasons,
          ...(out.failure ? { failure: out.failure } : {}),
        };
      }
      if (deps.echo) {
        const echo = deps.echo;
        const rate = inputRate;
        canceller = new EchoCanceller({ rate, taps: Math.round(rate * 0.032) });
        refResampler = new StreamResampler(realtimeFormat(provider).outputRate, rate);
        // What is about to leave the speaker is the echo canceller's reference, placed on the microphone clock.
        deps.playback.onScheduled((when, pcm) => {
          if (!canceller || !refResampler) return;
          const ref = refResampler.push(pcm16ToFloat(pcm));
          canceller.pushReference(Math.round((echo.contextToMono(when) * rate) / 1000), ref);
        });
      }
      return { ok: true, ...(out.model ? { model: out.model } : {}) };
    },
    async stop(reason = "stopped") {
      epoch += 1;
      abort?.abort();
      abort = null;
      await end(final(reason) ? reason : `owner stopped: ${reason}`);
    },
    setMuted(value) {
      muted = value;
      if (value) preroll.clear();
    },
    playedMs: () => deps.playback.answerPlayedMs(),
    backlogMs: () => deps.playback.backlogMs(),
    duck: (level) => void deps.playback.setDuck(level),
    setVolume: (volume) => deps.playback.setVolume(volume),
    interrupt() {
      handle?.dropAnswer?.();
      if (deps.playback.backlogMs() <= 0) return Math.round(deps.playback.answerPlayedMs());
      const played = cutAnswer();
      void handle?.bargeIn(played);
      return played;
    },
    async sendText(text) {
      if (!running || muted) return false;
      if (!handle && !(await wake()).ok) return false;
      activeAt = now();
      return (await handle?.sendText?.(text)) === true;
    },
    update(settings) {
      if (!request) return;
      request = { ...request, settings };
      renewSoon(60_000);
    },
    /** What the engine is still about to say is not wanted: nothing of it is played. */
    dropAnswer: () => handle?.dropAnswer?.(),
    forget: () => preroll.clear(),
    sendToolResponse: async (responses) => {
      await handle?.sendToolResponse?.(responses);
    },
    renewSoon,
    stats() {
      return {
        running,
        connected: handle !== null,
        resting,
        sentFrames: sent,
        droppedFrames: dropped,
        bargeIns: barge,
        elapsedMs: running && handle ? now() - startedAt : 0,
        playback: deps.playback.stats(),
        echo: canceller
          ? (({ delayMs, erleDb, doubleTalkFrames }) => ({ delayMs, erleDb, doubleTalkFrames }))(
              canceller.stats(),
            )
          : null,
      };
    },
  };
}
