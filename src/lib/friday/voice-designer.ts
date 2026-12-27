/**
 * FRIDAY · make a voice from words, the page side of `electron/voice-designer.cjs`.
 *
 * One store for one job, so a dialog that is closed and opened again finds the job where it is. The kit is optional and
 * comes through the Install Manager; without it, or on a PC that cannot carry it, `status.reason` says so in plain words.
 */
import { installer } from "./installer-engine";
import type { OwnVoiceResult } from "./own-voices";

export const VOICE_DESIGNER_KIT = "FRIDAY Voice Designer";

export type DesignerStatus = {
  installed: boolean;
  busy: boolean;
  /** Has this PC the memory at all? */
  fits: boolean;
  /** Is enough of it free now? */
  roomNow: boolean;
  device: "card" | "processor";
  downloadGb: number;
  diskGb: number;
  reason: string;
};

export type DesignerWish = {
  age?: string;
  sound?: string;
  pitch?: string;
  mood?: string;
  text?: string;
};

export type DesignedVoice = {
  index: number;
  seconds: number;
  ms: number;
  mime?: string;
  audioBase64?: string;
};

type DesignerEvent = {
  id: string;
  stage: "loading" | "making" | "made";
  candidate?: number;
  of?: number;
  mime?: string;
  audioBase64?: string;
};

type DesignResult =
  | { ok: true; id: string; description: string; candidates: DesignedVoice[] }
  | { ok: false; code: string; reason: string };

type DesignerBridge = {
  voiceDesignerStatus?: () => Promise<DesignerStatus>;
  voiceDesignerDesign?: (wish: DesignerWish) => Promise<DesignResult>;
  voiceDesignerCancel?: () => Promise<unknown>;
  voiceDesignerSave?: (pick: {
    id: string;
    index: number;
    label: string;
  }) => Promise<OwnVoiceResult>;
  voiceDesignerDrop?: () => Promise<unknown>;
  onVoiceDesigner?: (fn: (event: DesignerEvent) => void) => () => void;
};
const bridge = (): DesignerBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: DesignerBridge }).friday ?? null);

export type DesignerState = {
  status: DesignerStatus | null;
  /** The desktop app is not there (browser preview). */
  offline: boolean;
  phase: "idle" | "loading" | "making" | "ready";
  /** Which candidate is being made (0 to 2). */
  at: number;
  job: string;
  voices: readonly DesignedVoice[];
  problem: string;
};

const START: DesignerState = {
  status: null,
  offline: false,
  phase: "idle",
  at: 0,
  job: "",
  voices: [],
  problem: "",
};

class VoiceDesigner {
  private state = START;
  private listeners = new Set<() => void>();
  private stop: (() => void) | null = null;

  getSnapshot = (): DesignerState => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<DesignerState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  async refresh(): Promise<void> {
    const ask = bridge()?.voiceDesignerStatus;
    if (!ask) return this.set({ offline: true });
    try {
      this.set({ status: await ask(), offline: false });
    } catch (error) {
      this.set({ problem: String((error as Error)?.message ?? error) });
    }
  }

  /** Get the kit through the Install Manager; the button that calls this names the size, so his press is his yes. */
  async install(): Promise<void> {
    if (!installer.getSnapshot().probed.includes(VOICE_DESIGNER_KIT))
      await installer.refreshFromSystem(true);
    const job = installer.enqueue(VOICE_DESIGNER_KIT, "install", { consent: true });
    if (!job) return this.set({ problem: "The Install Manager does not know the voice designer." });
    const done = await installer.whenSettled(job.id);
    this.set({ problem: done?.error ?? "" });
    await this.refresh();
  }

  async design(wish: DesignerWish): Promise<void> {
    const api = bridge();
    if (!api?.voiceDesignerDesign) return this.set({ offline: true });
    if (this.state.phase === "loading" || this.state.phase === "making") return;
    this.set({ phase: "loading", at: 0, job: "", voices: [], problem: "" });
    this.stop?.();
    this.stop = api.onVoiceDesigner?.((event) => this.hear(event)) ?? null;
    let out: DesignResult;
    try {
      out = await api.voiceDesignerDesign(wish);
    } catch (error) {
      out = { ok: false, code: "failed", reason: String((error as Error)?.message ?? error) };
    } finally {
      this.stop?.();
      this.stop = null;
    }
    if (out.ok) this.set({ phase: "ready", job: out.id, voices: out.candidates });
    else
      this.set({
        phase: "idle",
        voices: [],
        problem: out.code === "cancelled" ? "" : out.reason,
      });
    void this.refresh();
  }

  private hear(event: DesignerEvent) {
    if (event.stage === "loading") this.set({ phase: "loading" });
    else if (event.stage === "making") this.set({ phase: "making", at: event.candidate ?? 0 });
    else
      this.set({
        voices: [
          ...this.state.voices,
          {
            index: event.candidate ?? this.state.voices.length,
            seconds: 0,
            ms: 0,
            ...(event.mime ? { mime: event.mime } : {}),
            ...(event.audioBase64 ? { audioBase64: event.audioBase64 } : {}),
          },
        ],
      });
  }

  async cancel(): Promise<void> {
    await bridge()?.voiceDesignerCancel?.();
  }

  async save(index: number, label: string): Promise<OwnVoiceResult> {
    const api = bridge();
    if (!api?.voiceDesignerSave)
      return {
        ok: false,
        code: "no-desktop",
        reason: "Making a voice needs the FRIDAY desktop app.",
      };
    try {
      const out = await api.voiceDesignerSave({ id: this.state.job, index, label });
      if (out.ok) await this.drop();
      return out;
    } catch (error) {
      return { ok: false, code: "failed", reason: String((error as Error)?.message ?? error) };
    }
  }

  /** The candidates he did not keep are deleted. */
  async drop(): Promise<void> {
    this.set({ phase: "idle", voices: [], job: "", problem: "" });
    await bridge()?.voiceDesignerDrop?.();
  }

  /** Tests start from nothing. */
  reset() {
    this.stop?.();
    this.stop = null;
    this.state = START;
    this.listeners.clear();
  }
}

export const voiceDesigner = new VoiceDesigner();

/** The clip of a candidate as an address a player takes; "" when it has none. */
export const designedClipUrl = (voice: DesignedVoice): string =>
  voice.audioBase64 ? `data:${voice.mime || "audio/wav"};base64,${voice.audioBase64}` : "";
