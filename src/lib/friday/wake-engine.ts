/**
 * FRIDAY · which wake engine is really running.
 *
 * Native detectors and the transcript fallback exist, and the UI must never have to guess which one answered:
 *
 *   friday-linear / openwakeword — native detector. It scores a captured clip
 *                  BEFORE whisper runs, on a persistent worker that keeps the
 *                  matching model loaded. Ready only when that configured
 *                  model's file is actually present (jarvis never uses friday.onnx)
 *                  and, for the FRIDAY linear scorer, only when its manifest says it
 *                  was trained on real speech and met its held-out targets
 *                  (kernel/wake_word.py production_status). FRIDAY ships none yet.
 *   transcript   — the documented fallback (src/lib/friday/wake-word.ts):
 *                  regex matching over the finished faster-whisper transcript.
 *                  Used whenever the native detector is not installed, or is
 *                  installed without a model for the configured wake word.
 */
import { desktopApi as desktop } from "./desktop";
import { falseWake, noiseFloor, scoreWake, wakeSelfTest, wakeThreshold } from "./wake-room";

export type WakeEngineId = "openwakeword" | "friday-linear" | "friday-embed" | "transcript";

export type WakeEngineStatus = {
  engine: WakeEngineId;
  installed: boolean;
  ready: boolean;
  model: string | null;
  modelDir: string | null;
  /** Embedding model file of a friday-embed head (null for the other engines). */
  embedModel?: string | null;
  wakeWord: string;
  reason: string | null;
};

export const TRANSCRIPT_ONLY: WakeEngineStatus = {
  engine: "transcript",
  installed: false,
  ready: false,
  model: null,
  modelDir: null,
  wakeWord: "friday",
  reason: "native wake model is not ready — matching the transcript instead.",
};

let cached: { at: number; word: string; value: WakeEngineStatus } | null = null;

/** The wake model folder named in a reason is a local path: the row says "the wake model folder" instead. */
function withoutPaths(text: string): string {
  return (
    String(text || "")
      // A Windows path may hold spaces (a user folder): it runs to the closing quote, a full stop that ends the
      // sentence, a semicolon or the end of the text.
      .replace(
        /[A-Za-z]:\\[^"'\u201d;\r\n]*?(?=\.(?:\s|$)|[;"'\u201d]|$)|\/(?:[\w.-]+\/)+[\w.-]*/g,
        "the wake model folder",
      )
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[\s.]+$/, "")
  );
}

/**
 * Doctor row for the wake engine: what runs, or why the transcript matcher answers (embedding model named). `bad`
 * means broken, not missing: FRIDAY ships no trained wake model, so the transcript fallback with no model on this PC
 * (or one that is not a production model yet) is the normal state and is not red. Only a part that is installed and
 * does not work (a missing embedding model, a model that failed or is damaged) is a defect.
 */
export function wakeEngineDoctorRow(status: WakeEngineStatus): { value: string; bad: boolean } {
  // The model is named by its file, never by its full local path.
  if (status.ready)
    return {
      value: `${status.engine} · ${status.model ? status.model.split(/[\\/]/).pop() || status.model : "model"}`,
      bad: false,
    };
  const reason = withoutPaths(status.reason ?? "native wake model not ready");
  const embedMissing = /embedding model/i.test(reason) && /not installed/i.test(reason);
  if (embedMissing)
    return {
      value: `transcript fallback — embedding model not installed (${reason})`,
      bad: true,
    };
  // A trained model that is only a candidate (not production yet) is a model in progress, not a broken part, even
  // when its evaluation notes use words such as "error".
  const candidate = /not met its held-out targets|synthetic|test fixture|train one on real/i.test(
    reason,
  );
  const broken =
    !candidate &&
    /corrupt|damaged|failed|could not|unreadable|error|not found|not the one|timed? ?out/i.test(
      reason,
    );
  if (broken) return { value: `transcript fallback — ${reason}`, bad: true };
  const noModel = !status.reason || /no wake model|not ready/i.test(reason);
  return {
    value: noModel
      ? "transcript fallback (normal: no trained wake model yet)"
      : `transcript fallback — ${reason}`,
    bad: false,
  };
}

function nativeEngine(raw: { engine?: string; ready?: boolean } | null): WakeEngineId {
  if (raw?.engine === "transcript") return "transcript";
  if (raw?.engine === "friday-linear") return "friday-linear";
  if (raw?.engine === "friday-embed") return "friday-embed";
  if (raw?.engine === "openwakeword") return "openwakeword";
  if (raw?.ready) return "openwakeword";
  return "transcript";
}

/** The engine that will really handle the next utterance. */
export async function wakeEngineStatus(
  wakeWord = "friday",
  force = false,
): Promise<WakeEngineStatus> {
  const key = wakeWord.toLowerCase();
  if (cached && !force && cached.word === key && Date.now() - cached.at < 60_000)
    return cached.value;
  const api = desktop();
  if (!api?.wakeEngineStatus) {
    const value = { ...TRANSCRIPT_ONLY, wakeWord: key };
    cached = { at: Date.now(), word: key, value };
    return value;
  }
  try {
    const raw = await api.wakeEngineStatus({ wakeWord: key, force });
    const value: WakeEngineStatus = {
      engine: nativeEngine(raw),
      installed: Boolean(raw?.installed),
      ready: Boolean(raw?.ready),
      model: raw?.model ?? null,
      modelDir: raw?.modelDir ?? null,
      ...(raw?.embedModel ? { embedModel: raw.embedModel } : {}),
      wakeWord: raw?.wakeWord || key,
      reason: raw?.reason ?? null,
    };
    cached = { at: Date.now(), word: key, value };
    return value;
  } catch (error) {
    const value = {
      ...TRANSCRIPT_ONLY,
      wakeWord: key,
      reason: String((error as Error)?.message || error),
    };
    cached = { at: Date.now(), word: key, value };
    return value;
  }
}

export type WakeProbe = {
  engine: WakeEngineId;
  detected: boolean;
  score: number | null;
  detail: string;
};

/** Room floor, threshold, hit, and a false wake. Samples stay numbers. */
export function roomWakeDecision(
  samples: readonly number[],
  energy: number,
  noiseEnergy: number,
): { floor: number; threshold: number; mark: "hit" | "miss"; falseHit: boolean; pass: boolean } {
  const floor = noiseFloor(samples);
  const threshold = wakeThreshold(floor, null);
  const test = wakeSelfTest({ energy, floor });
  return {
    floor,
    threshold,
    mark: scoreWake(energy, threshold),
    falseHit: falseWake(noiseEnergy, threshold),
    pass: test.pass,
  };
}

/**
 * Score one captured utterance with openWakeWord. Returns null when the engine
 * is unavailable, which is the caller's signal to use the transcript fallback.
 */
export async function detectWake(payload: {
  audioBytes?: Uint8Array;
  audioBase64?: string;
  mime?: string;
  wakeWord?: string;
  threshold?: number;
}): Promise<WakeProbe | null> {
  const api = desktop();
  if (!api?.detectWakeWord) return null;
  const status = await wakeEngineStatus(payload.wakeWord || "friday");
  if (!status.ready) return null;
  const threshold = payload.threshold ?? wakeThreshold(0.02, null);
  try {
    const result = await api.detectWakeWord({ ...payload, threshold });
    if (!result?.ok) return null;
    return {
      engine: nativeEngine(result),
      detected: Boolean(result.detected),
      score: typeof result.score === "number" ? result.score : null,
      detail: `${result.engine || "native"} ${result.detected ? "matched" : "no match"} · score ${result.score ?? "?"}`,
    };
  } catch {
    return null;
  }
}

/** Install openWakeWord through the shared Python toolchain. */
export async function installWakeEngine(): Promise<{ ok: boolean; error?: string }> {
  const api = desktop();
  if (!api?.installWakeEngine) return { ok: false, error: "desktop app required" };
  cached = null;
  return api.installWakeEngine();
}
