/**
 * FRIDAY · the listening front end plan, live: the capability probe, the stored record and the readers' answers.
 *
 * One store holds what the probe read (`AudioFacts`), plans from it with the owner's picks (`audio-plan.ts`), and answers
 * the places that open the microphone, start the echo subtractor, open the streaming ear and gate her own voice:
 *
 *   · `frontEnd()`      the constraints and engines to use now; until the probe has answered once it is exactly what
 *                       FRIDAY did before the plan (the stored legacy keys only);
 *   · `guardBoost()`    how much higher the bar is while she speaks (the fallback policy of `echoPosture`);
 *   · `effectiveEars()` the `voice.ears` sent at stream-open, with the clean-up engine, the PC reference and the wait
 *                       the plan chose;
 *   · `earSize()`       the ear size Auto may ask for after a measured step, or null;
 *   · `noteDecode`, `noteFirstPartial`, `noteTurn`  the measured-latency loop (`latency-tuner.ts`).
 *
 * The probe runs when the app opens the listening path, when a device changes and on the page's Re-read button; it is
 * never on a timer. Every part of it is allowed to fail: a part that fails leaves the old fact and is named. The
 * record (`voice.audioTuning`) is written only when a decision changes, never per sample.
 */
import { desktopApi } from "../desktop";
import { bluetoothOutputAdvice } from "../mic-faults";
import { preferences, type VoicePreferences } from "../preferences";
import { STT_SIZE_MODEL } from "../model-catalog";
import { echoPickOf, noisePickOf, tuningPinOf } from "./audio-pins";
import {
  cleanupTrouble,
  frontEndOf,
  NO_FACTS,
  planAudio,
  planLine,
  thirdPartySuppressors,
  type AudioFacts,
  type AudioPlan,
  type EchoLiveState,
  type FrontEnd,
  type OwnerAudio,
} from "./audio-plan";
import {
  applyTuneStep,
  LatencyTuner,
  noisyRoomNext,
  sanitizeAudioTuning,
  steppedSize,
  TUNER_LIMITS,
  type AudioTuning,
  type DecodeSample,
  type TuneContext,
  type TuneStep,
  type TurnSample,
} from "./latency-tuner";

/** The slice of the stored voice preferences the plan reads. */
export type VoiceView = Pick<
  VoicePreferences,
  | "echoReference"
  | "noiseSuppression"
  | "sttSize"
  | "audioPins"
  | "audioTuning"
  | "inputDeviceId"
  | "outputDeviceId"
  | "pcmPlayback"
> & {
  ears: VoicePreferences["ears"];
  turn: Pick<VoicePreferences["turn"], "classifier">;
};

export type AudioPlanDeps = {
  voice: () => VoiceView;
  setVoice: (patch: Partial<VoicePreferences>) => void;
  /** Reads what this PC can do; any field may be missing, and a rejected read counts as nothing read. */
  read: () => Promise<{ facts: Partial<AudioFacts>; problems: string[] }>;
  now: () => number;
  /** Where the echo subtractor stands; registered by the echo module so this one never imports it. */
  live: () => EchoLiveState;
};

export type ProbeState = "idle" | "reading" | "ready" | "partial";

const DEFAULT_LIVE: EchoLiveState = { referenceTrusted: false, fellBack: false };

/** The owner's picks, read from the stored keys the way `audio-pins.ts` defines them. */
export function ownerAudioOf(voice: VoiceView): OwnerAudio {
  return {
    echo: echoPickOf(voice),
    noise: noisePickOf(voice),
    vad: voice.ears?.vad ?? "auto",
    classifier: voice.turn?.classifier ?? "shadow",
    eagerness: voice.ears?.eagerness ?? "normal",
    sttSize: String(voice.sttSize || "auto"),
    tuningPin: tuningPinOf(voice),
    tuning: sanitizeAudioTuning(voice.audioTuning),
    ...(voice.ears?.agc ? { agc: voice.ears.agc } : {}),
  };
}

export class AudioPlanStore {
  private facts: AudioFacts = { ...NO_FACTS };
  private probeState: ProbeState = "idle";
  private problems: string[] = [];
  private listeners = new Set<() => void>();
  private cache: { voice: VoiceView; facts: AudioFacts; live: string; plan: AudioPlan } | null =
    null;
  private recorded = "";
  private reading: Promise<void> | null = null;
  private readonly tuner: LatencyTuner;

  constructor(private deps: AudioPlanDeps) {
    this.tuner = new LatencyTuner(() => this.tuneContext());
  }

  /** Replace the dependencies (a test, or the echo module registering its state reader). */
  configure(deps: Partial<AudioPlanDeps>): void {
    this.deps = { ...this.deps, ...deps };
    this.cache = null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private version = 0;

  /** Changes at every emit; a page reads the store again when it moves. */
  getVersion = (): number => this.version;

  private emit(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        /* one listener must not stop the others */
      }
    }
  }

  /* ------------------------------------------------------------- the plan */

  /** The plan for the stored picks and the facts read so far. Cached until a pick, a fact or the echo state changes. */
  plan(): AudioPlan {
    const voice = this.deps.voice();
    const live = this.deps.live();
    const liveKey = `${live.referenceTrusted ? 1 : 0}${live.fellBack ? 1 : 0}`;
    const held = this.cache;
    if (held && held.voice === voice && held.facts === this.facts && held.live === liveKey)
      return held.plan;
    const plan = planAudio(this.facts, ownerAudioOf(voice), live);
    this.cache = { voice, facts: this.facts, live: liveKey, plan };
    return plan;
  }

  frontEnd(): FrontEnd {
    return frontEndOf(this.plan());
  }

  /**
   * The clean-up the final reader should run for this turn: the engine the plan chose, or "off". Null when the plan
   * cannot be read, which sends nothing and leaves the worker on its earlier behaviour.
   */
  denoise(): FrontEnd["denoise"] | null {
    try {
      return this.frontEnd().denoise;
    } catch {
      return null;
    }
  }

  /** The multiplier on the bar a voice must clear while she speaks (1 until the probe has read this PC). */
  guardBoost(): number {
    try {
      return this.plan().posture.guardBoost;
    } catch {
      return 1;
    }
  }

  /** The `voice.ears` the streaming ear opens with: the stored shape with the plan's clean-up, reference and wait. */
  effectiveEars(stored: VoicePreferences["ears"]): VoicePreferences["ears"] {
    try {
      const fe = this.frontEnd();
      return { ...stored, denoise: fe.denoise, pcAudioRef: fe.pcAudioRef, eagerness: fe.eagerness };
    } catch {
      return stored;
    }
  }

  /** The ear size Auto may ask for after a measured step, or null to leave the size to the speech budget. */
  earSize(): string | null {
    return this.frontEnd().earSize;
  }

  currentFacts(): AudioFacts {
    return this.facts;
  }

  state(): { probe: ProbeState; problems: string[] } {
    return { probe: this.probeState, problems: [...this.problems] };
  }

  /** The stored tuning record (steps, room, last figures, notes). */
  record(): AudioTuning {
    return sanitizeAudioTuning(this.deps.voice().audioTuning);
  }

  /** The figures measured so far this run, not yet stored. */
  measured() {
    return this.tuner.measured();
  }

  /* ------------------------------------------------------------- the probe */

  /** Read this PC once. Joins a read already in flight. Never throws. */
  probe(): Promise<void> {
    if (this.reading) return this.reading;
    this.probeState = "reading";
    this.emit();
    this.reading = (async () => {
      try {
        const { facts, problems } = await this.deps.read();
        this.problems = problems;
        // Reading the PC again gives every clean-up engine another chance.
        this.facts = { ...this.facts, ...facts, probed: true, cleanupProblems: {} };
        this.probeState = problems.length ? "partial" : "ready";
      } catch (error) {
        this.problems = [String((error as Error)?.message || error)];
        this.facts = { ...this.facts, probed: true };
        this.probeState = "partial";
      } finally {
        this.reading = null;
        this.cache = null;
        this.recordPlan();
        this.emit();
      }
    })();
    return this.reading;
  }

  /** What the live microphone track says (label, rate, whether it reports echo cancellation). Called when a track opens. */
  noteLiveTrack(track: {
    label: string;
    sampleRate: number | null;
    echoCancellation: boolean | null;
  }): void {
    this.facts = {
      ...this.facts,
      inputLabel: track.label || this.facts.inputLabel,
      trackRate: track.sampleRate,
      trackEcho: track.echoCancellation,
    };
    this.cache = null;
    this.emit();
  }

  /**
   * The streaming ear's account of its clean-up copy. An engine that did not start, or that ran slower than the sound
   * it cleans, is left out of Auto on this PC until the PC is read again; the owner's own pick is never changed.
   */
  noteCleanup(report: Parameters<typeof cleanupTrouble>[0]): void {
    const trouble = cleanupTrouble(report);
    if (!trouble || this.facts.cleanupProblems[trouble.engine]) return;
    this.facts = {
      ...this.facts,
      cleanupProblems: { ...this.facts.cleanupProblems, [trouble.engine]: trouble.reason },
    };
    this.cache = null;
    this.emit();
  }

  /** The device list changed (or the owner picked another device): read again. */
  noteDevicesChanged(): void {
    void this.probe();
  }

  /** The plan as one line, stored only when it differs from the last stored one (a decision, not a sample). */
  private recordPlan(): void {
    if (!this.facts.probed) return;
    const line = planLine(this.plan());
    if (line === this.recorded) return;
    const stored = this.record().plan?.line ?? "";
    this.recorded = line;
    if (stored === line) return;
    this.deps.setVoice({
      audioTuning: { ...this.record(), plan: { line, at: this.deps.now() } },
    });
  }

  /* ------------------------------------------------------------- the measured-latency loop */

  private tuneContext(): TuneContext {
    const owner = ownerAudioOf(this.deps.voice());
    const sizePinned = owner.sttSize !== "auto";
    const usable = new Set(this.facts.usableSizes);
    const planned = this.facts.plannedSize;
    const here = steppedSize(planned, owner.tuning.sizeStep, (s) => usable.has(s));
    const canSize = (delta: 1 | -1): boolean => {
      if (sizePinned || !this.facts.probed) return false;
      const to = owner.tuning.sizeStep + delta;
      if (to < TUNER_LIMITS.sizeSteps.min || to > TUNER_LIMITS.sizeSteps.max) return false;
      if (delta > 0 && owner.tuning.sizeStep >= 0) return false;
      return steppedSize(planned, to, (s) => usable.has(s)) !== here;
    };
    const canWait = (delta: 1 | -1): boolean => {
      const to = owner.tuning.waitStep + delta;
      return to >= TUNER_LIMITS.waitSteps.min && to <= TUNER_LIMITS.waitSteps.max;
    };
    return {
      frozen: owner.tuningPin === "frozen",
      sizeStep: owner.tuning.sizeStep,
      waitStep: owner.tuning.waitStep,
      canSize,
      canWait,
    };
  }

  private take(step: TuneStep | null): TuneStep | null {
    if (!step) return null;
    const next = applyTuneStep(this.record(), step, this.deps.now());
    this.deps.setVoice({ audioTuning: { ...next, measured: this.tuner.figuresForRecord() } });
    this.cache = null;
    this.recordPlan();
    this.emit();
    return step;
  }

  /** One finished decode: how long after the end of speech it took, and how long the speech was. */
  noteDecode(sample: DecodeSample): TuneStep | null {
    return this.take(this.tuner.noteDecode(sample));
  }

  noteFirstPartial(ms: number): void {
    this.tuner.noteFirstPartial(ms);
  }

  noteTurn(sample: TurnSample): TuneStep | null {
    return this.take(this.tuner.noteTurn(sample));
  }

  /**
   * The listening session ended: keep the room's noise floor (slowly averaged, with hysteresis for the loud-room flag)
   * and the last measured figures. One write, only when something changed.
   */
  noteSessionEnd(floor: number | null): void {
    const record = this.record();
    const measured = this.tuner.measured();
    const heard = floor !== null && Number.isFinite(floor) && floor > 0 ? floor : null;
    const roomFloor =
      heard === null
        ? record.roomFloor
        : record.roomFloor === null
          ? heard
          : Math.round((record.roomFloor * 0.7 + heard * 0.3) * 10000) / 10000;
    const noisyRoom = noisyRoomNext(record.noisyRoom, roomFloor);
    const hadMeasured = measured.decodes > 0 || measured.turns > 0;
    const changed =
      noisyRoom !== record.noisyRoom ||
      roomFloor !== record.roomFloor ||
      (hadMeasured && JSON.stringify(measured) !== JSON.stringify(record.measured));
    if (!changed) return;
    this.deps.setVoice({
      audioTuning: {
        ...record,
        roomFloor,
        noisyRoom,
        measured: hadMeasured ? measured : record.measured,
      },
    });
    this.cache = null;
    this.recordPlan();
    this.emit();
  }

  /** Forget what FRIDAY measured and decided: the steps, the room, the notes. The owner's picks and pins stay. */
  resetTuning(): void {
    this.tuner.reset();
    this.deps.setVoice({
      audioTuning: { ...sanitizeAudioTuning(undefined), plan: this.record().plan },
    });
    this.cache = null;
    this.emit();
  }
}

/* ------------------------------------------------------------------ the real reads */

const DEFAULT_PREFIX = /^default\s*-\s*/i;

type DeviceRead = {
  input: string;
  output: string;
  thirdParty: string[];
  /** One sentence when her voice and the microphone share one Bluetooth headset, and the better microphone's label when one is plugged in. */
  bluetoothAdvice: string;
  betterInput: string;
};

async function readDevices(inputId: string, outputId: string): Promise<DeviceRead | null> {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md?.enumerateDevices) return null;
  const list = await md.enumerateDevices();
  const labelOf = (kind: MediaDeviceKind, id: string): string => {
    const rows = list.filter((d) => d.kind === kind);
    const chosen =
      rows.find((d) => id && d.deviceId === id) ?? rows.find((d) => d.deviceId === "default");
    return String(chosen?.label || "").replace(DEFAULT_PREFIX, "");
  };
  const shared = bluetoothOutputAdvice(list, { inputId, outputId });
  return {
    input: labelOf("audioinput", inputId),
    output: labelOf("audiooutput", outputId),
    thirdParty: thirdPartySuppressors(
      list.filter((d) => d.kind === "audioinput").map((d) => String(d.label || "")),
    ),
    bluetoothAdvice: shared.advice,
    betterInput: shared.betterInput?.label ?? "",
  };
}

/** Read what this PC can do from the desktop bridge, the browser and the model store. Every part may fail on its own. */
export async function readRealFacts(
  voice: VoiceView,
): Promise<{ facts: Partial<AudioFacts>; problems: string[] }> {
  const facts: Partial<AudioFacts> = {};
  const problems: string[] = [];
  const api = desktopApi();
  facts.desktop = Boolean(api);
  facts.pcmPlayback = voice.pcmPlayback !== false;

  try {
    const reply = await api?.hardwareFacts?.();
    const h = reply?.ok ? reply.facts : undefined;
    if (h) {
      facts.hardware = {
        cpuClass: h.cpuClass ?? null,
        threads: h.cpu?.logicalCores ?? null,
        ramGb: h.ramGb ?? null,
        gpu: h.cudaReady || (h.vramGb ?? 0) >= 4 ? true : h.gpus.length ? false : null,
      };
    } else if (typeof navigator !== "undefined" && navigator.hardwareConcurrency) {
      const memory = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
      facts.hardware = {
        cpuClass: null,
        threads: navigator.hardwareConcurrency,
        ramGb: typeof memory === "number" ? memory : null,
        gpu: null,
      };
    }
  } catch (error) {
    problems.push(`hardware: ${String((error as Error)?.message || error)}`);
  }

  try {
    const devices = await readDevices(voice.inputDeviceId, voice.outputDeviceId);
    if (devices) {
      facts.inputLabel = devices.input;
      facts.outputLabel = devices.output;
      facts.thirdPartyInputs = devices.thirdParty;
      facts.bluetoothAdvice = devices.bluetoothAdvice;
    } else problems.push("devices: the browser could not list the audio devices");
  } catch (error) {
    problems.push(`devices: ${String((error as Error)?.message || error)}`);
  }

  try {
    const { models } = await import("../models-engine");
    const installed = models.getSnapshot().installed;
    facts.installed = installed;
    facts.usableSizes = Object.entries(STT_SIZE_MODEL)
      .filter(([, id]) => Boolean(installed[id]))
      .map(([size]) => size);
  } catch (error) {
    problems.push(`models: ${String((error as Error)?.message || error)}`);
  }

  try {
    const budget = await api?.voiceBudget?.();
    if (budget?.ok && budget.sttSize) facts.plannedSize = String(budget.sttSize).toLowerCase();
  } catch (error) {
    problems.push(`speech budget: ${String((error as Error)?.message || error)}`);
  }
  return { facts, problems };
}

/** The one store of the app. Its readers come from the preferences store and the desktop bridge. */
export const audioPlan = new AudioPlanStore({
  voice: () => preferences.getSnapshot().voice,
  setVoice: (patch) => preferences.setVoice(patch),
  read: () => readRealFacts(preferences.getSnapshot().voice),
  now: () => Date.now(),
  live: () => DEFAULT_LIVE,
});

/** The echo module registers where its state is read from; this module never imports it. */
export function registerEchoLiveState(read: () => EchoLiveState): void {
  audioPlan.configure({ live: read });
}
