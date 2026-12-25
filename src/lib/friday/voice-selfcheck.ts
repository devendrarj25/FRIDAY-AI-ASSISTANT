/**
 * FRIDAY · her own voice, checked and mended by her.
 *
 * `diagnoseVoice` turns what is really known (the microphone, the speech engine, her voice, the wake
 * engine, and the probes of the voice runtime) into a list of parts with the fault class each one maps to,
 * so the heal policy in `voice-heal.ts` can act on exactly what is broken. `reportLine` says the result in
 * the owner's language from those facts, and never in the same words as the last few times.
 *
 * Pure: no timers, no IPC, no state of its own besides the recent-wording memory in anti-repeat.
 */
import { chooseFresh, type Chance, type LineRegister } from "./brain/anti-repeat";
import {
  earGettingReady,
  isEarIdleReason,
  isEarLoadingReason,
  type EarStatusCodes,
  type HealClass,
} from "./voice-heal";
import {
  isOptionalProbe,
  liveDefects,
  probeDefects,
  type RepairStepId,
  type VoiceDefect,
} from "./voice-readiness";

export type SelfCheckProbe = {
  id: string;
  label: string;
  ok: boolean;
  optional?: boolean;
  /** `false` marks a row the voice works without; it is never a fault, installed or not. */
  required?: boolean;
  installId?: string;
  detail?: string;
};

export type SelfCheckInput = {
  micReady: boolean;
  micError: string | null;
  sttReady: boolean;
  sttModel: string | null;
  sttError: string | null;
  /** The speech status codes: they decide before the words of sttError. */
  sttCodes?: EarStatusCodes | null;
  /** null before the first thing she said: unknown, not a fault. */
  ttsEngine: string | null;
  ttsError: string | null;
  wakeReady: boolean;
  wakeEngine: string;
  probes: readonly SelfCheckProbe[];
  /**
   * The caller knows the ear is getting ready (main reports a readying stage, a load in flight or an idle reason while
   * live Auto warms it). Then the speech part is not a defect: no Fix control, no repair, no failure line.
   */
  sttGettingReady?: boolean;
};

export type SelfCheckPart = {
  id: "microphone" | "speech" | "voice" | "wake" | "engine";
  label: string;
  ok: boolean;
  /** A part she can work without (the wake engine falls back to the transcript). */
  optional: boolean;
  detail: string;
  fault: HealClass | "none";
  /** A repair she can run on it herself. */
  fixable: boolean;
  step: RepairStepId | "none";
};

export type SelfCheckResult = {
  ok: boolean;
  parts: SelfCheckPart[];
  /** Distinct fault classes to hand to the heal policy, in the order found. */
  faults: HealClass[];
  /** The real defects, each with the repair it needs. */
  defects: VoiceDefect[];
  /** At least one defect has a repair FRIDAY runs herself: the only case a Fix control may show. */
  fixable: boolean;
  /** The ear is getting ready (see `sttGettingReady`): progress to report, not a fault. */
  gettingReady?: boolean;
};

const partOf = (id: SelfCheckPart["id"], defect: VoiceDefect): SelfCheckPart => ({
  id,
  label: defect.label,
  ok: false,
  optional: false,
  detail: defect.detail,
  fault: defect.fault,
  fixable: defect.fixable,
  step: defect.step,
});

export function diagnoseVoice(input: SelfCheckInput): SelfCheckResult {
  const parts: SelfCheckPart[] = [];
  // A slow or resting start is the ear on its way: it is reported as progress, never as a defect with a Fix control.
  const gettingReady =
    input.sttGettingReady === true &&
    !input.sttReady &&
    earGettingReady(input.sttCodes ?? null, input.sttError);
  const live = liveDefects({
    micReady: input.micReady,
    micError: input.micError,
    sttReady: gettingReady ? true : input.sttReady,
    sttError: gettingReady ? null : input.sttError,
    sttCodes: input.sttCodes ?? null,
    ttsEngine: input.ttsEngine,
    ttsError: input.ttsError,
  });
  const liveOf = (id: string) => live.find((defect) => defect.id === id);
  const micBad = liveOf("microphone");
  parts.push(
    micBad
      ? partOf("microphone", micBad)
      : {
          id: "microphone",
          label: "microphone",
          ok: true,
          optional: false,
          detail: "open",
          fault: "none",
          fixable: false,
          step: "none",
        },
  );
  const sttBad = liveOf("speech");
  parts.push(
    sttBad
      ? partOf("speech", sttBad)
      : {
          id: "speech",
          label: "speech recognition",
          ok: !gettingReady,
          optional: gettingReady,
          detail: gettingReady
            ? `getting ready${input.sttError ? ` (${plainDetail(input.sttError)})` : ""}`
            : `ready${input.sttModel ? ` (${input.sttModel})` : ""}`,
          fault: "none",
          fixable: false,
          step: "none",
        },
  );
  const ttsBad = liveOf("voice");
  parts.push(
    ttsBad
      ? partOf("voice", ttsBad)
      : {
          id: "voice",
          label: "voice",
          ok: true,
          optional: false,
          detail: input.ttsEngine || "not used yet",
          fault: "none",
          fixable: false,
          step: "none",
        },
  );
  parts.push({
    id: "wake",
    label: "wake engine",
    ok: input.wakeReady,
    optional: true,
    detail: input.wakeReady ? input.wakeEngine : "using the transcript fallback",
    fault: "none",
    fixable: false,
    step: "none",
  });
  // Only a part the voice cannot work without is a defect: an optional row (own ears, the FRIDAY Runtime row, packs)
  // that is not installed is information, whatever its text says.
  const fromProbes = probeDefects(input.probes.filter((probe) => !isOptionalProbe(probe)));
  for (const defect of fromProbes) parts.push(partOf("engine", defect));
  const defects = [...live, ...fromProbes];
  const faults: HealClass[] = [];
  for (const defect of defects) {
    if (defect.fault !== "none" && !faults.includes(defect.fault)) faults.push(defect.fault);
  }
  return {
    ok: defects.length === 0,
    parts,
    faults,
    defects,
    fixable: defects.some((defect) => defect.fixable),
    ...(gettingReady ? { gettingReady: true } : {}),
  };
}

const NAMES: Record<LineRegister, Record<string, string>> = {
  en: {
    microphone: "the microphone",
    speech: "speech recognition",
    voice: "my voice",
    engine: "a speech component",
  },
  hinglish: {
    microphone: "mic",
    speech: "speech recognition",
    voice: "meri awaaz",
    engine: "ek speech component",
  },
  hi: {
    microphone: "माइक",
    speech: "स्पीच पहचान",
    voice: "मेरी आवाज़",
    engine: "एक स्पीच हिस्सा",
  },
};

function joinNames(names: string[], register: LineRegister): string {
  if (names.length <= 1) return names[0] ?? "";
  const and = register === "hi" ? "और" : register === "hinglish" ? "aur" : "and";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}

/**
 * Whether a voice check may load the speech model itself. Never while a load is in flight, a start is pending or the
 * ear is getting ready (the live load is the one load; a second beside it is what slowed the owner's run of
 * 2026-12-21), and never for an ear that is ready (a ready engine is looked at, not loaded again). With a stage from
 * the main process, only through a resident worker (`ready`).
 */
export function diagnoseLoadsModel(facts: {
  ready: boolean;
  loading: boolean;
  pending: boolean;
  gettingReady: boolean;
  stage?: string | undefined;
}): boolean {
  if (facts.ready || facts.pending || facts.loading || facts.gettingReady) return false;
  if (facts.stage) return facts.stage === "ready";
  return true;
}

/** The longest detail said in one line. */
const DETAIL_MAX = 90;

/**
 * A raw detail made safe to say: no paths, no URLs, no long tails, and no closing full stop of its own (every caller
 * ends the sentence once, so a detail that already ended in "." no longer reads ".."). A long detail is cut at the last
 * whole word and ends in "…", never in half a word ("a few minut").
 */
export function plainDetail(text: string): string {
  const clean = String(text || "")
    .replace(/[A-Za-z]:\\[^\s"']+|\/(?:[\w.-]+\/){2,}[\w.-]*/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= DETAIL_MAX) return clean.replace(/[\s.!?;,:\u0964]+$/, "");
  const head = clean.slice(0, DETAIL_MAX + 1);
  const space = head.lastIndexOf(" ");
  const cut = (space > DETAIL_MAX / 2 ? head.slice(0, space) : clean.slice(0, DETAIL_MAX))
    .trim()
    .replace(/[\s.!?;,:\u0964([-]+$/, "");
  return `${cut}…`;
}

/** A detail as compared for repeats: the seconds and other counts of a live load do not make it a new sentence. */
function sameFact(a: string, b: string): boolean {
  const norm = (text: string) =>
    String(text || "")
      .toLowerCase()
      .replace(/…$/, "")
      .replace(/\(\d+ s\)/g, "")
      .replace(/\d+/g, "#")
      .replace(/[\s.!?;,:\u0964]+/g, " ")
      .trim();
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  // Two loading reasons (the same slow load read twice) are one fact.
  return isEarLoadingReason(a) && isEarLoadingReason(b);
}

/** One sentence end after a detail: a detail cut with "…" is not given a second stop. */
function ended(text: string): string {
  return text.replace(/…\./g, "…");
}

export type LineFacts = {
  /** The repair step she is on now, in plain words ("downloading the speech model"). */
  step?: string;
  /** 0 to 100 when the step reports it. */
  progress?: number | null;
  /** A measured result of the check that followed ("heard the probe clip in 420 ms"). */
  measured?: string;
};

const FACT_LABEL: Record<LineRegister, { why: string; now: string }> = {
  en: { why: "The check said", now: "Now" },
  hinglish: { why: "Check ne kaha", now: "Abhi" },
  hi: { why: "जाँच में मिला", now: "अभी" },
};

/** The sentence about the exact defect, the exact step and the measured result, from facts only. */
function factsLine(result: SelfCheckResult, register: LineRegister, facts: LineFacts): string {
  const broken = result.parts.filter((part) => !part.ok && !part.optional);
  const label = FACT_LABEL[register];
  const out: string[] = [];
  const first = broken.find((part) => plainDetail(part.detail));
  const said = first ? plainDetail(first.detail) : "";
  if (first) out.push(`${label.why}: ${broken.length > 1 ? `${first.label}, ` : ""}${said}.`);
  if (facts.step) {
    const pct =
      typeof facts.progress === "number" && Number.isFinite(facts.progress)
        ? ` ${Math.max(0, Math.min(100, Math.round(facts.progress)))}%`
        : "";
    out.push(`${label.now}: ${facts.step}${pct}.`);
  }
  // A measurement that only repeats the detail already said is left out: one fact, one sentence.
  const measured = facts.measured ? plainDetail(facts.measured) : "";
  if (measured && !(said && sameFact(said, measured))) out.push(`${measured}.`);
  return ended(out.join(" "));
}

/**
 * What she says after a check that found something wrong, built from the parts that really failed and from the
 * facts at hand: the defect's own detail, the step she is on, its progress and the measured result. `fixing` is
 * whether a repair was started (a part that is out of attempts is handed to the owner instead).
 */
export function problemLine(
  result: SelfCheckResult,
  register: LineRegister,
  options: { fixing: boolean; chance?: Chance } & LineFacts = { fixing: true },
): string {
  const chance = options.chance;
  const names = result.parts
    .filter((part) => !part.ok && !part.optional)
    .map((part) => NAMES[register][part.id] ?? part.label);
  const unique = names.filter((name, at) => names.indexOf(name) === at);
  const list = joinNames(unique, register);
  const templates: Record<LineRegister, { fix: string[]; ask: string[] }> = {
    en: {
      fix: [
        `${list} needed attention. I'm fixing it now.`,
        `Found a problem with ${list}. Working on it.`,
        `${list} wasn't right, so I'm repairing it.`,
        `Something was off with ${list}. I've started the fix.`,
      ],
      ask: [
        `${list} still isn't right and I can't mend it alone. Check the line on screen.`,
        `I tried to fix ${list} and need you for the rest. The note is on screen.`,
      ],
    },
    hinglish: {
      fix: [
        `${list} me problem thi. Abhi theek kar rahi hoon.`,
        `${list} sahi nahi tha, fix shuru kar diya.`,
        `${list} ko dekha, kuch gadbad mili. Sudhaar rahi hoon.`,
        `${list} me dikkat aayi, ab theek karti hoon.`,
      ],
      ask: [
        `${list} abhi bhi theek nahi hua, aur ye main akeli nahi kar sakti. Screen par likha hai.`,
        `Maine ${list} theek karne ki koshish ki, baaki aapko dekhna hoga. Screen par note hai.`,
      ],
    },
    hi: {
      fix: [
        `${list} में समस्या थी। अभी ठीक कर रही हूँ।`,
        `${list} सही नहीं था, मरम्मत शुरू कर दी।`,
        `${list} में कुछ गड़बड़ मिली। सुधार रही हूँ।`,
      ],
      ask: [
        `${list} अब भी ठीक नहीं हुआ और यह मैं अकेले नहीं कर सकती। स्क्रीन पर लिखा है।`,
        `मैंने ${list} ठीक करने की कोशिश की, बाक़ी आपको देखना होगा।`,
      ],
    },
  };
  const pool = options.fixing ? templates[register].fix : templates[register].ask;
  const lead = chooseFresh(`selfcheck:${options.fixing ? "fix" : "ask"}:${register}`, pool, chance);
  const facts = factsLine(result, register, options);
  return facts ? `${lead} ${facts}` : lead;
}

/**
 * The line after a repair, from the check that followed it. One sentence says what ran and what the check found;
 * a repair that left a defect names the exact step that stayed blocked and why, never a generic "Fix voice".
 */
export function repairOutcomeLine(
  report: {
    steps: ReadonlyArray<{ label: string; ok: boolean; skipped: boolean; error: string }>;
    after: ReadonlyArray<{ label: string; detail: string; fixable: boolean }>;
    fixed: boolean;
  },
  register: LineRegister,
  measured = "",
): string {
  const ran = report.steps.filter((step) => step.ok).map((step) => step.label);
  const blocked = report.steps.find((step) => !step.ok);
  const left = report.after[0];
  if (report.fixed) {
    const did = ran.length ? ran.join(", ") : "";
    const fact = measured ? ended(` ${plainDetail(measured)}.`) : "";
    if (register === "hi") return `ठीक हो गया${did ? `: ${did}` : ""}।${fact}`;
    if (register === "hinglish") return `Theek ho gaya${did ? `: ${did}` : ""}.${fact}`;
    return `Fixed${did ? `: ${did}` : ""}.${fact}`;
  }
  const what = blocked
    ? `${blocked.label}${blocked.error ? ` (${plainDetail(blocked.error)})` : ""}`
    : left
      ? `${left.label}${left.detail ? ` (${plainDetail(left.detail)})` : ""}`
      : "the voice check";
  // The measured reason joins the line unless the blocked step already said it (the seconds of a live load do not
  // make it a second fact: "loading (205 s)" and "loading (223 s)" are said once).
  const fact =
    measured && !sameFact(what, plainDetail(measured)) ? ` ${plainDetail(measured)}.` : "";
  if (register === "hi") return ended(`${what} अब भी अटका है।${fact} बाक़ी हिस्से जाँच में ठीक हैं।`);
  if (register === "hinglish")
    return ended(`${what} abhi bhi atka hai.${fact} Baaki parts check me theek hain.`);
  return ended(
    `Still blocked: ${what}.${fact}${ran.length ? ` Done and checked: ${ran.join(", ")}.` : ""}`,
  );
}

/**
 * The line for an ear that is still getting ready after a check or a repair: progress with the named engine, model,
 * device, stage and seconds, never "Still blocked" and never a failure. Facts that are unknown are left out.
 */
export function loadingProgressLine(
  register: LineRegister,
  facts: {
    model?: string | null;
    device?: string | null;
    stage?: string | null;
    seconds?: number | null;
    waitingFor?: string | null;
  },
): string {
  const device =
    facts.device === "cuda" ? "GPU" : facts.device === "cpu" ? "CPU" : facts.device || "";
  const stage =
    facts.stage === "waiting-slot"
      ? facts.waitingFor
        ? `waiting for ${facts.waitingFor}`
        : "waiting for the load slot"
      : facts.stage || "";
  const secs =
    typeof facts.seconds === "number" && Number.isFinite(facts.seconds) && facts.seconds > 0
      ? `${Math.round(facts.seconds)} s`
      : "";
  const bits = [
    facts.model ? `faster-whisper ${facts.model}` : "faster-whisper",
    device,
    stage,
    secs,
  ]
    .filter(Boolean)
    .join(", ");
  if (register === "hi") return `स्पीच मॉडल अभी लोड हो रहा है: ${bits}।`;
  if (register === "hinglish") return `Speech model abhi load ho raha hai: ${bits}.`;
  return `Speech model still loading: ${bits}.`;
}

/**
 * The line for a check that found nothing wrong: said once, with facts from the check. Which facts depends on what
 * was measured, so two clean checks never read the same unless nothing differs.
 */
export function cleanLine(
  register: LineRegister,
  facts: {
    sttModel?: string | null;
    ttsEngine?: string | null;
    probes?: number;
    optionalMissing?: number;
  },
): string {
  const bits: string[] = [];
  if (facts.sttModel) bits.push(`speech ${facts.sttModel}`);
  if (facts.ttsEngine && facts.ttsEngine !== "none") bits.push(`voice ${facts.ttsEngine}`);
  if (facts.probes) bits.push(`${facts.probes} checks passed`);
  const tail = facts.optionalMissing
    ? register === "en"
      ? ` ${facts.optionalMissing} optional extra${facts.optionalMissing === 1 ? "" : "s"} not installed, nothing needs them.`
      : register === "hinglish"
        ? ` ${facts.optionalMissing} optional extra install nahi, kisi ko zaroorat nahi.`
        : ` ${facts.optionalMissing} वैकल्पिक हिस्सा नहीं है, ज़रूरत नहीं।`
    : "";
  const said = bits.join(", ");
  if (register === "hi") return `आवाज़ ठीक है${said ? `: ${said}` : ""}।${tail}`;
  if (register === "hinglish") return `Voice theek hai${said ? `: ${said}` : ""}.${tail}`;
  return `Voice is fine${said ? `: ${said}` : ""}.${tail}`;
}

/**
 * The Voice diagnostics "stt" value: engine, model, and one state word. A worker that is not started yet, unloaded
 * while idle or still loading reads "idle" (it loads when listening starts), not "not verified" as if it were broken.
 */
export function sttDiagnosticsValue(stt: {
  engine: string;
  model?: string | null;
  ready: boolean;
  lastError?: string | null;
  lastLatencyMs?: number | null;
}): string {
  const state = stt.ready
    ? "verified"
    : isEarIdleReason(stt.lastError)
      ? "idle, loads when listening starts"
      : "not verified";
  return `${stt.engine}${stt.model ? ` · ${stt.model}` : ""} · ${state}${
    stt.lastLatencyMs ? ` · ${stt.lastLatencyMs}ms` : ""
  }`;
}

/**
 * The Voice diagnostics "tts" value: the engine that spoke last, and when no engine could speak, why (the speaking
 * failure is kept apart from the hearing fault, so it is shown here in its own row and not lost under it).
 */
export function ttsDiagnosticsValue(tts: {
  engine: string | null;
  voice?: string;
  lastError?: string | null;
}): string {
  if (!tts.engine) return "not used yet";
  const base = `${tts.engine.toUpperCase()}${tts.voice ? ` · ${tts.voice}` : ""}`;
  const why = tts.engine === "none" ? plainDetail(tts.lastError || "") : "";
  return why ? `${base} · ${why}` : base;
}
