/**
 * FRIDAY · the Test: how long hearing, thinking and speaking really take, which part is slow, and what repairs it.
 *
 * The main process runs one whole turn without a microphone (`voice:turn-test`, electron/voice-turn-test.cjs). This file
 * says what to run (the voice, the lanes and the brain a spoken turn would take now), keeps the last five results on
 * this PC, reads them against the targets, and names one press for the slowest or broken part. Everything but `run` is
 * pure.
 */
import { voiceBrainRouteMode } from "../brain/cognitive-route";
import { voiceModeBlock } from "../conversation-style";
import { billing } from "../billing";
import { desktopApi } from "../desktop";
import { preferences } from "../preferences";
import { activeLocalStyle, activeVoiceSettings } from "../voice-library";
import { pitchSemitones } from "../voice-presets";
import { spokenManner } from "./spoken-manner";
import { stageMode } from "./voice-mode";
import { cloudEarFor, cloudSpeakerFor } from "./voice-setup";

export type StageName = "hearing" | "thinking" | "speaking";
export const STAGES: readonly StageName[] = ["hearing", "thinking", "speaking"];
export const STAGE_LABEL: Record<StageName, string> = {
  hearing: "Hearing",
  thinking: "Thinking",
  speaking: "Speaking",
};

/** What each part should take at most, in milliseconds: words, the first clause, the first sound. */
export const TARGET_MS: Record<StageName, number> = { hearing: 400, thinking: 600, speaking: 300 };

export type StageResult = {
  ok: boolean;
  /** Until its words, its first clause or its first sound, warm. */
  ms?: number;
  /** The first run, which may include a load. */
  coldMs?: number;
  reason?: string;
  place?: "pc" | "cloud";
  engine?: string;
  model?: string;
  voice?: string;
  text?: string;
  /** Speaking only: seconds of speech made in one second. */
  speed?: number | null;
  firstWordMs?: number | null;
  totalMs?: number;
};

export type TurnTestResult = {
  at: number;
  ok: boolean;
  reason?: string;
  stages?: Record<StageName, StageResult>;
};

/* ------------------------------------------------------------------------------------------------------- reading it */

/** "0.31 s"; under a tenth in milliseconds, so a fast part does not read "0.0 s". */
export const secondsLine = (ms: number): string =>
  ms < 100 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;

/** Over its target by how much. A voice that is made slower than it is spoken breaks up, however soon it begins. */
function shareOf(stage: StageName, result: StageResult): number {
  const start = (result.ms ?? 0) / TARGET_MS[stage];
  return stage === "speaking" && typeof result.speed === "number" && result.speed < 1
    ? Math.max(start, VERY_SLOW + 0.1)
    : start;
}
const VERY_SLOW = 2.5;

export type Rating = "good" | "slow" | "very-slow" | "failed";
export function rateStage(stage: StageName, result: StageResult | undefined): Rating {
  if (!result?.ok || result.ms === undefined) return "failed";
  const share = shareOf(stage, result);
  return share <= 1 ? "good" : share <= VERY_SLOW ? "slow" : "very-slow";
}

/** The part to look at first: a broken one (in the order of a turn), else the one furthest over its target; null when all are good. */
export function worstStage(stages: Record<StageName, StageResult>): StageName | null {
  const broken = STAGES.find((name) => !stages[name].ok);
  if (broken) return broken;
  const over = STAGES.map((name) => ({ name, share: shareOf(name, stages[name]) }))
    .filter((row) => row.share > 1)
    .sort((a, b) => b.share - a.share);
  return over[0]?.name ?? null;
}

export function togetherMs(stages: Record<StageName, StageResult>): number | null {
  return STAGES.every((name) => stages[name].ok && stages[name].ms !== undefined)
    ? STAGES.reduce((sum, name) => sum + (stages[name].ms ?? 0), 0)
    : null;
}

export type StageRepair = {
  /** Where the press goes: a page of Models, this PC, or the one voice repair. */
  action: "models-ears" | "models-voices" | "models-brain" | "use-pc" | "fix-voice";
  label: string;
  /** One plain sentence: what was found and what helps. */
  line: string;
};

/** One press for the slowest or broken part. */
export function repairFor(stage: StageName, result: StageResult): StageRepair {
  const label = STAGE_LABEL[stage];
  if (
    result.place === "cloud" ||
    // A result kept by an older FRIDAY did not say where a failed part was tried; its words tell.
    (!result.place && /key|quota|limit|network|internet|provider/i.test(result.reason ?? ""))
  )
    return {
      action: "use-pc",
      label: "Use this PC",
      line: result.ok
        ? `${label} is the slowest part, and it runs in the cloud. This PC may be quicker.`
        : `${label} in the cloud did not work: ${result.reason}.`,
    };
  if (stage === "thinking")
    return {
      action: "models-brain",
      label: "Change in Models",
      line: result.ok
        ? `Thinking is the slowest part. A smaller model for voice answers sooner on this PC.`
        : `No model answered: ${result.reason}.`,
    };
  if (!result.ok)
    return {
      action: /misheard|heard no words/.test(result.reason ?? "") ? "models-ears" : "fix-voice",
      label: /misheard|heard no words/.test(result.reason ?? "") ? "Change in Models" : "Fix voice",
      line: `${label} did not work: ${result.reason}.`,
    };
  return {
    action: stage === "hearing" ? "models-ears" : "models-voices",
    label: "Change in Models",
    line:
      stage === "hearing"
        ? "Hearing is the slowest part. A smaller speech model reads you sooner."
        : (result.speed ?? 1) < 1
          ? "Her voice is made slower than it is spoken, so it can break up. A lighter voice, or fewer programs beside her, helps."
          : "Speaking is the slowest part. FRIDAY Voice Live starts soonest on most PCs.",
  };
}

/* ------------------------------------------------------------------------------------------------- the last results */

const KEY = "friday.voice.turn-tests";
const KEEP = 5;

const store = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const isResult = (value: unknown): value is TurnTestResult =>
  Boolean(value) &&
  typeof value === "object" &&
  typeof (value as TurnTestResult).at === "number" &&
  STAGES.every((name) => typeof (value as TurnTestResult).stages?.[name]?.ok === "boolean");

export function lastTurnTests(): TurnTestResult[] {
  try {
    const rows: unknown = JSON.parse(store()?.getItem(KEY) ?? "[]");
    return Array.isArray(rows) ? rows.filter(isResult).slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

/** Only numbers and names are kept: neither the words heard nor the answer. */
function keep(result: TurnTestResult): void {
  if (!result.stages) return;
  const bare = Object.fromEntries(
    STAGES.map((name) => {
      const { text: _text, ...rest } = result.stages![name];
      return [name, rest];
    }),
  ) as Record<StageName, StageResult>;
  try {
    store()?.setItem(
      KEY,
      JSON.stringify([{ ...result, stages: bare }, ...lastTurnTests()].slice(0, KEEP)),
    );
  } catch {
    /* no room: the result still stands on the page */
  }
}

/* ------------------------------------------------------------------------------------------------------- running it */

type TestBridge = {
  voiceTurnTest?: (request: object) => Promise<Omit<TurnTestResult, "at"> & Partial<Thinker>>;
  onVoiceTurnTest?: (fn: (event: { stage: string }) => void) => () => void;
};

export const canTestTurn = (): boolean =>
  Boolean((desktopApi() as unknown as TestBridge | undefined)?.voiceTurnTest);

/** What the main process is asked to run: exactly the lanes a spoken turn would take now. */
export async function turnTestRequest(): Promise<{
  speaker: string;
  style: string;
  rate: number;
  pitchSt: number;
  cloudEar: boolean;
  routeMode: string;
  system: string;
}> {
  const voice = preferences.getSnapshot().voice;
  const keys =
    (await desktopApi()
      ?.voiceCloudKeyStatus?.()
      .catch(() => null)) ?? {};
  const facts = {
    keys: { ...keys } as Record<string, boolean>,
    online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    billingAllowsPaid: billing.getSnapshot().billing.paidAccess,
  };
  const spoken = activeVoiceSettings();
  const manner = spokenManner(voice);
  const cloudSpeaker = cloudSpeakerFor(voice, facts).provider;
  const online = spoken.kind === "neural" && voice.privacyMode !== true;
  return {
    speaker: cloudSpeaker || (online ? "edge" : ""),
    style: activeLocalStyle(),
    rate: spoken.rate,
    pitchSt: pitchSemitones(spoken.pitch),
    cloudEar: stageMode(voice, "ear") === "cloud" && cloudEarFor(voice, facts).provider !== "",
    routeMode: voiceBrainRouteMode(voice, "voice") ?? "",
    system: voiceModeBlock({ length: manner.length, mood: manner.mood }),
  };
}

/** Who would answer the test question now. In Auto that can be a cloud model, so the router is asked, not the mode. */
export type Thinker = { cloud: boolean; model: string };

export async function turnTestThinker(request: { routeMode: string }): Promise<Thinker> {
  const api = desktopApi() as unknown as TestBridge | undefined;
  try {
    const found = await api?.voiceTurnTest?.({ ...request, preview: true });
    return { cloud: found?.cloud !== false, model: found?.model ?? "" };
  } catch {
    return { cloud: true, model: "" };
  }
}

/** What the test would send out, one line for each part, to be shown before the press counts; empty when nothing leaves. */
export function testSends(
  request: { speaker: string; cloudEar: boolean },
  thinker: Thinker,
): string[] {
  return [
    ...(request.speaker ? ["Speaking: her test line goes to the online voice."] : []),
    ...(request.cloudEar ? ["Hearing: the sound of that line goes to the cloud ear."] : []),
    ...(thinker.cloud
      ? [`Thinking: one short question goes to ${thinker.model || "a cloud model"}.`]
      : []),
  ];
}

/**
 * `yes.cloud` is his yes to `testSends` for this one press; without it the main process keeps every part on this PC.
 * `yes.thinking` says that the question itself was named in it: else it stays here, also when the model here fails.
 */
export async function runTurnTest(
  onStage: (stage: StageName | "") => void,
  yes: { cloud: boolean; thinking: boolean } = { cloud: false, thinking: false },
): Promise<TurnTestResult> {
  const api = desktopApi() as unknown as TestBridge | undefined;
  const at = Date.now();
  if (!api?.voiceTurnTest)
    return { at, ok: false, reason: "The test runs in the FRIDAY desktop app." };
  const stop = api.onVoiceTurnTest?.((event) =>
    onStage(STAGES.find((name) => name === event.stage) ?? ""),
  );
  try {
    const result: TurnTestResult = {
      ...(await api.voiceTurnTest({
        ...(await turnTestRequest()),
        cloudYes: yes.cloud,
        ...(yes.thinking ? {} : { routeMode: "local-only" }),
      })),
      at,
    };
    keep(result);
    return result;
  } catch (error) {
    return { at, ok: false, reason: String((error as Error)?.message ?? error) };
  } finally {
    stop?.();
    onStage("");
  }
}
