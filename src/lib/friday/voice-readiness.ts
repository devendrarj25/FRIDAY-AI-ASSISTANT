/**
 * FRIDAY · what is really wrong with her voice, and what a repair does about it.
 *
 * Pure: no timers, no IPC, no state. The probes of the read-only voice check (`electron/voice-verify.cjs`) and the
 * live facts (microphone, speech engine, voice) go in; a list of real defects comes out, each one with the kind of
 * repair it needs and whether FRIDAY can do that repair herself. An optional part that is not installed (own ears, the
 * FRIDAY Runtime row, language packs, local voice) is never a defect: it is a row the owner may install on request.
 * `runVoiceRepair` walks a plan one awaited step at a time and re-checks at the end, so the state after a repair comes
 * from the check that follows it and never from the fact that a button was pressed.
 */
import {
  classifyVoiceFault,
  earStatusFault,
  type EarStatusCodes,
  type HealClass,
} from "./voice-heal";

export type ReadinessProbe = {
  id: string;
  label: string;
  ok: boolean;
  optional?: boolean;
  /** `false` marks a row the voice works without (own ears, the runtime row, packs). */
  required?: boolean;
  installId?: string;
  /** The files are on this PC but fail their pin or do not open: a fault of an installed tier, never "optional". */
  installed?: boolean;
  detail?: string;
};

export type VoiceDefectKind =
  "install" | "repair" | "reopen-mic" | "permission" | "kernel" | "none";

export type RepairStepId =
  | "engine"
  | "tts-engine"
  | "stt-weights"
  | "tts-weights"
  | "stt-worker"
  | "mic"
  | "kernel"
  | "permission";

export type VoiceDefect = {
  id: string;
  label: string;
  kind: VoiceDefectKind;
  /** Which repair step mends it; "none" when nothing FRIDAY runs can. */
  step: RepairStepId | "none";
  /** The catalog id the install step uses, when there is one. */
  installId: string;
  detail: string;
  fixable: boolean;
  fault: HealClass | "none";
};

/**
 * A part the voice works without. It is information and an optional install, never a fault, with one exception: a
 * tier that IS installed and fails its pin or does not open (`installed`, not ok) is a real fault, and Fix now offers
 * the per-file repair. A tier that is simply not installed stays "not installed (optional)" and never lights Fix now.
 */
export function isOptionalProbe(
  probe: Pick<ReadinessProbe, "optional" | "required" | "installed" | "ok">,
): boolean {
  if (probe.installed === true && probe.ok === false) return false;
  return probe.optional === true || probe.required === false;
}

const clip = (text: string | null | undefined, max = 160) =>
  String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

type Mapped = Pick<VoiceDefect, "kind" | "step" | "fault" | "fixable">;

const ENGINE: Mapped = {
  kind: "install",
  step: "engine",
  fault: "stt-model-missing",
  fixable: true,
};
const STT_WEIGHTS: Mapped = {
  kind: "install",
  step: "stt-weights",
  fault: "stt-model-missing",
  fixable: true,
};
const STT_WORKER: Mapped = {
  kind: "repair",
  step: "stt-worker",
  fault: "stt-engine-crash",
  fixable: true,
};
const TTS_ENGINE: Mapped = {
  kind: "install",
  step: "tts-engine",
  fault: "tts-engine-fail",
  fixable: true,
};
const INSTALLED_TIER: Mapped = {
  kind: "install",
  step: "tts-weights",
  fault: "stt-checksum",
  fixable: true,
};
const NOTHING: Mapped = { kind: "none", step: "none", fault: "none", fixable: false };

/** Which repair a failed probe needs. Decided by the probe id, never by reading its free text. */
function mappingFor(probe: ReadinessProbe): Mapped {
  const detail = String(probe.detail || "");
  // An installed tier that fails its pin or does not open: the model's own files are fetched again, one file at a time.
  if (probe.installed === true && probe.installId) return INSTALLED_TIER;
  if (probe.id.startsWith("stt-pin-")) return STT_WEIGHTS;
  switch (probe.id) {
    case "python":
    case "stt-import":
      return ENGINE;
    case "av-pin":
      return { ...ENGINE, fault: "stt-dependency-incompatible" };
    case "stt-model":
      return STT_WEIGHTS;
    case "stt-transcribe":
      return /dependency-incompatible|metadata_errors/i.test(detail)
        ? { ...ENGINE, fault: "stt-dependency-incompatible" }
        : STT_WORKER;
    case "tts-import":
      return TTS_ENGINE;
    case "tts-voice":
      // The neural voice list needs the network: a failure with edge-tts present is not something to install.
      return NOTHING;
    default:
      return probe.id === "hearing-self-test" || probe.id.startsWith("hearing-level-")
        ? STT_WORKER
        : NOTHING;
  }
}

/** Rows that only follow from another failed row (no engine means no model load, no transcript, no hearing). */
function isConsequence(probe: ReadinessProbe, failedIds: ReadonlySet<string>): boolean {
  if (probe.id === "stt-model") return failedIds.has("stt-import") || failedIds.has("python");
  if (probe.id === "stt-transcribe" || probe.id === "av-pin")
    return failedIds.has("stt-model") || failedIds.has("stt-import") || failedIds.has("python");
  if (probe.id === "tts-voice") return failedIds.has("tts-import") || failedIds.has("python");
  if (probe.id === "tts-import") return failedIds.has("python");
  if (probe.id === "hearing-self-test" || probe.id.startsWith("hearing-level-"))
    return (
      failedIds.has("stt-model") ||
      failedIds.has("stt-import") ||
      failedIds.has("python") ||
      failedIds.has("stt-transcribe")
    );
  return false;
}

/** The real defects among the probes, in the order found, with the consequences left out. */
export function probeDefects(probes: readonly ReadinessProbe[]): VoiceDefect[] {
  const failed = probes.filter((probe) => !probe.ok && !isOptionalProbe(probe));
  const failedIds = new Set(failed.map((probe) => probe.id));
  const out: VoiceDefect[] = [];
  for (const probe of failed) {
    if (isConsequence(probe, failedIds)) continue;
    const mapped = mappingFor(probe);
    out.push({
      id: probe.id,
      label: probe.label,
      ...mapped,
      installId: String(probe.installId || ""),
      detail: clip(probe.detail),
    });
  }
  return out;
}

/** The optional rows that are not installed: shown as "Optional extra", installed only when the owner asks. */
export function optionalMissing(probes: readonly ReadinessProbe[]): ReadinessProbe[] {
  return probes.filter((probe) => !probe.ok && isOptionalProbe(probe));
}

const MIC_REOPEN: ReadonlySet<HealClass> = new Set([
  "mic-no-device",
  "mic-no-frames",
  "sleep-resume",
  "audio-context-suspended",
]);

/** What a fault class asks of a repair. Quiet or noisy rooms are advice, not something a button can mend. */
export function defectForFault(
  fault: HealClass | "none",
  id: string,
  label: string,
  detail: string,
): VoiceDefect {
  const base = { id, label, installId: "", detail: clip(detail), fault };
  if (fault === "none") return { ...base, ...NOTHING };
  if (fault === "mic-permission-denied")
    return { ...base, kind: "permission", step: "permission", fixable: true };
  if (MIC_REOPEN.has(fault)) return { ...base, kind: "reopen-mic", step: "mic", fixable: true };
  if (fault === "kernel-down") return { ...base, kind: "kernel", step: "kernel", fixable: true };
  if (fault === "tts-engine-fail") return { ...base, ...TTS_ENGINE };
  if (fault === "stt-engine-crash") return { ...base, ...STT_WORKER };
  if (
    fault === "stt-model-missing" ||
    fault === "stt-blocked" ||
    fault === "stt-checksum" ||
    fault === "stt-pin-mismatch" ||
    fault === "stt-dependency-incompatible"
  )
    return {
      ...base,
      ...(fault === "stt-dependency-incompatible" ? ENGINE : STT_WEIGHTS),
      fault,
    };
  return { ...base, ...NOTHING, fault };
}

export type LiveVoiceFacts = {
  micReady: boolean;
  micError: string | null;
  sttReady: boolean;
  sttError: string | null;
  /** null before the first thing she said: unknown, not a fault. */
  ttsEngine: string | null;
  ttsError: string | null;
  /** The speech status codes: they decide before the words of `sttError`. */
  sttCodes?: EarStatusCodes | null;
};

/** The speech defect the status codes decide (`earStatusFault`), or null when the words decide. */
function speechDefectOfCodes(
  codes: EarStatusCodes | null | undefined,
  text: string,
): VoiceDefect | null {
  const decided = earStatusFault(codes);
  if (!decided || decided.repair === "none") return null;
  const base = { id: "speech", label: "speech recognition", installId: "", detail: clip(text) };
  if (decided.repair === "engine") return { ...base, ...ENGINE, fault: decided.fault };
  // Out of memory is no button here: the ear panel offers an installed size.
  if (decided.repair === "smaller-size")
    return {
      ...base,
      ...NOTHING,
      kind: "repair",
      fault: decided.fault,
      detail: clip(`${text} The speech model ran out of memory: use a smaller installed size.`),
    };
  return { ...base, ...STT_WORKER };
}

/**
 * Words that say the engine has not answered (not running, not loaded, still loading, not verified), as against files
 * that are missing. A worker that is not running while the voice check wants it is started again.
 */
const NOT_ANSWERING =
  /not verified|unverified|not running|not loaded|(?:still )?loading|is starting|still starting/i;
const FILES_MISSING =
  /not installed|not on (?:this pc|disk)|not on this|download|offline|fetch failed|checksum|\bpin(?:ned|s)?\b/i;

/**
 * The fault class of a speech failure. A speech model that is on this PC but has not answered (not verified, not
 * loaded, still loading) is a worker to start again, not weights to audit: the weights audit is a no-op that reports
 * "speech model" as done and leaves the ear exactly as it was. Missing files stay missing: the probes name those.
 */
function speechFaultOf(text: string): HealClass | "none" {
  const named = classifyVoiceFault(text);
  if (
    (named === "stt-model-missing" || named === "none") &&
    NOT_ANSWERING.test(text) &&
    !FILES_MISSING.test(text)
  )
    return "stt-engine-crash";
  return named;
}

/** Defects of the live session (microphone, speech engine, voice) from what the pipeline reported. */
export function liveDefects(facts: LiveVoiceFacts): VoiceDefect[] {
  const out: VoiceDefect[] = [];
  const micOk = facts.micReady && !facts.micError;
  if (!micOk) {
    const text = facts.micError || "no working microphone";
    out.push(defectForFault(classifyVoiceFault(text), "microphone", "microphone", text));
  }
  const sttOk = facts.sttReady && !facts.sttError;
  if (!sttOk) {
    const text = facts.sttError || "speech model not verified";
    out.push(
      speechDefectOfCodes(facts.sttCodes, text) ??
        defectForFault(speechFaultOf(text), "speech", "speech recognition", text),
    );
  }
  const ttsOk = !facts.ttsError && facts.ttsEngine !== "none";
  if (!ttsOk)
    out.push(
      defectForFault("tts-engine-fail", "voice", "voice", facts.ttsError || "no voice could speak"),
    );
  return out;
}

export type VoiceReadiness = {
  /** Nothing the voice needs is wrong. Optional extras may still be missing. */
  clean: boolean;
  defects: VoiceDefect[];
  fixable: VoiceDefect[];
  optional: ReadinessProbe[];
};

export function assessVoice(
  probes: readonly ReadinessProbe[],
  live?: LiveVoiceFacts,
): VoiceReadiness {
  const defects = [...(live ? liveDefects(live) : []), ...probeDefects(probes)];
  return {
    clean: defects.length === 0,
    defects,
    fixable: defects.filter((defect) => defect.fixable),
    optional: optionalMissing(probes),
  };
}

/** True when a fault class is one a repair can act on (the Fix chip uses it for a fault known only by its class). */
export function faultIsFixable(fault: HealClass | "none"): boolean {
  return defectForFault(fault, "fault", "fault", "").fixable;
}

export type RepairStep = {
  id: RepairStepId;
  label: string;
  defects: VoiceDefect[];
  /** Catalog ids this step installs (tts-weights). */
  installIds: string[];
};

const STEP_LABEL: Record<RepairStepId, string> = {
  engine: "speech engine",
  // "Speaking voice" names her output, so a repair of it is never read as a repair of her hearing.
  "tts-engine": "speaking voice engine",
  "stt-weights": "speech model",
  "tts-weights": "speaking voice model",
  "stt-worker": "speech recognition",
  mic: "microphone",
  kernel: "local service",
  permission: "microphone permission",
};

/** The order a repair runs in: what a later step needs comes first (the engine before its weights, the model before the worker). */
export const STEP_ORDER: readonly RepairStepId[] = [
  "engine",
  "tts-engine",
  "stt-weights",
  "tts-weights",
  "stt-worker",
  "mic",
  "kernel",
  "permission",
];

/** The steps the main process runs in one call (they download or install, and share one progress sink). */
export const MAIN_STEPS: readonly RepairStepId[] = ["engine", "tts-engine", "stt-weights"];

/** A repair plan: the fixable defects grouped by step, in run order. Optional installs join only when the owner names them. */
export function planRepair(
  defects: readonly VoiceDefect[],
  options: { optionalInstallIds?: readonly string[] } = {},
): RepairStep[] {
  const steps = new Map<RepairStepId, RepairStep>();
  for (const defect of defects) {
    if (!defect.fixable || defect.step === "none") continue;
    // A voice model install needs its catalog id; without one the step has nothing to install.
    const step = steps.get(defect.step) ?? {
      id: defect.step,
      label: STEP_LABEL[defect.step],
      defects: [],
      installIds: [],
    };
    step.defects.push(defect);
    if (defect.installId && !step.installIds.includes(defect.installId))
      step.installIds.push(defect.installId);
    steps.set(defect.step, step);
  }
  const asked = (options.optionalInstallIds || []).filter(Boolean);
  if (asked.length) {
    const step = steps.get("tts-weights") ?? {
      id: "tts-weights" as const,
      label: STEP_LABEL["tts-weights"],
      defects: [],
      installIds: [],
    };
    for (const id of asked) if (!step.installIds.includes(id)) step.installIds.push(id);
    steps.set("tts-weights", step);
  }
  return STEP_ORDER.flatMap((id) => {
    const step = steps.get(id);
    return step ? [step] : [];
  });
}

export type StepResult = { ok: boolean; error?: string };

export type RepairEvent = {
  step: RepairStep;
  index: number;
  total: number;
  phase: "start" | "done" | "failed" | "skipped";
  error?: string;
};

export type RepairReport = {
  steps: Array<{ id: RepairStepId; label: string; ok: boolean; skipped: boolean; error: string }>;
  /** The defects the check found after the repair. This is the state, not the steps. */
  after: VoiceDefect[];
  fixed: boolean;
  /** The fixable defects that remain. */
  remaining: VoiceDefect[];
};

/** A step whose result a later step relies on: when the engine fails, its weights and worker are not tried. */
const NEEDS: Partial<Record<RepairStepId, RepairStepId>> = {
  "stt-weights": "engine",
  "stt-worker": "engine",
};

/**
 * Run a plan one awaited step at a time, then re-run the read-only check. Never throws: a step that throws is a
 * failed step with its message. A step is skipped (and said so) when the step it needs failed.
 */
export async function runVoiceRepair(
  plan: readonly RepairStep[],
  deps: {
    run: (step: RepairStep) => Promise<StepResult>;
    recheck: () => Promise<VoiceDefect[]>;
    onEvent?: (event: RepairEvent) => void;
  },
): Promise<RepairReport> {
  const failed = new Set<RepairStepId>();
  const steps: RepairReport["steps"] = [];
  for (const [index, step] of plan.entries()) {
    const event = { step, index: index + 1, total: plan.length };
    const needs = NEEDS[step.id];
    if (needs && failed.has(needs)) {
      failed.add(step.id);
      steps.push({
        id: step.id,
        label: step.label,
        ok: false,
        skipped: true,
        error: `needs the ${STEP_LABEL[needs]} first`,
      });
      deps.onEvent?.({ ...event, phase: "skipped", error: `needs the ${STEP_LABEL[needs]} first` });
      continue;
    }
    deps.onEvent?.({ ...event, phase: "start" });
    let result: StepResult;
    try {
      result = await deps.run(step);
    } catch (error) {
      result = { ok: false, error: String((error as Error)?.message || error) };
    }
    if (!result.ok) failed.add(step.id);
    steps.push({
      id: step.id,
      label: step.label,
      ok: result.ok,
      skipped: false,
      error: result.ok ? "" : clip(result.error, 200),
    });
    deps.onEvent?.({
      ...event,
      phase: result.ok ? "done" : "failed",
      ...(result.ok ? {} : { error: clip(result.error, 200) }),
    });
  }
  let after: VoiceDefect[];
  try {
    after = await deps.recheck();
  } catch (error) {
    after = [
      defectForFault("none", "recheck", "voice check", String((error as Error)?.message || error)),
    ];
  }
  const remaining = after.filter((defect) => defect.fixable);
  return { steps, after, fixed: after.length === 0, remaining };
}
