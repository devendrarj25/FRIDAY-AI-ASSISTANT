/**
 * FRIDAY · the Voice tab of the Models page, as data (pure).
 *
 * Every list on the tab (the pipeline cards, the ears, the voices, the cloud lanes, the helper engines, the wake word
 * and speaker read-outs) is built here from the ONE voice engine registry (`voice-engine-registry.ts`) and from the
 * facts the app already holds (the saved voice preferences, the model store, the live voice status of the main
 * process, the saved-key list, the billing firewall). Nothing is typed into a screen, so a new engine in the registry
 * is a new row, and the count of engines is read at run time.
 *
 * Honesty rules, each pinned by core/__tests__/models-voice.test.ts:
 *  - a row the main process builds no request for (`connected: false`) or that is only a candidate is "Not wired yet"
 *    and never carries a Use button;
 *  - a hosted ear or voice says where the audio or the text goes ("Hosted by X", "Audio leaves this PC") and is never
 *    "This PC"; the Windows speech rungs say they may use an online service;
 *  - a cloud row is blocked with the first failing gate's plain reason (cloud voice off, provider not allowed, no
 *    key, privacy mode, paid access, quota), never hidden behind a disabled button that cannot be explained;
 *  - the Models page only writes preferences through the same patch builders Settings > Voice uses
 *    (`manualPatch`, `routePatch`), so there is one implementation of every pick; it never writes an approval for paid use;
 *  - Preview voice is possible only in the title bar's Auto mode, unmuted, and only for a voice that can speak now.
 */
import type { VoiceModeStatus } from "./desktop";
import type { VoicePreferences } from "./preferences";
import { SPEAKING_ENGINE_IDS, type SpeakingEngineId } from "./tts-ladder";
import { SPEAKING_LADDER } from "./tts-ladder";
import {
  costChip,
  placeChip,
  stateChip,
  type ChipIcon,
  type ChipTone,
  type ModelChip,
} from "./model-chips";
import {
  manualPatch,
  speakingPickOf,
  type ManualVoice,
} from "@/components/friday/settings/voice-engines-model";
import {
  VOICE_ENGINES,
  VOICE_LANGS,
  isUsable,
  speechSizeOf,
  unusableReason,
  voiceEngineById,
  voiceInventory,
  type InventoryRow,
  type VoiceEngine,
  type VoiceLang,
} from "./voice-engine/voice-engine-registry";
import { EAR_LADDERS } from "./voice-engine/voice-engine-table";
import {
  speakingEngineRows,
  type EngineFacts as SpeakingFacts,
} from "./voice-engine/speaking-engines";
import { sanitizeCloudPrefs, type VoiceCloudPrefs } from "./voice-engine/voice-cloud-settings";
import {
  PAID_BY_DEFAULT,
  PROVIDERS,
  trainsOnDataNote,
  type ProviderCaps,
} from "./voice-engine/voice-provider-router";
import {
  ENGINE_MODE_PICKS,
  modeGates,
  stageMode,
  type EngineMode,
} from "./voice-engine/voice-mode";

/* ------------------------------------------------------------------ constants */

/** The one rule about the microphone, in the title bar's words. Shown on the pipeline and pinned by a test. */
export const MIC_RULE_LINE =
  "The microphone and speech run only in the title bar's Auto mode. Chat and Manual never open the microphone.";

/** The caption of a control whose store is the same one Settings > Voice writes. */
export const STAGE_CAPTION = "Same setting as Settings > Voice";

export type VoiceFilter = "any" | VoiceLang;

/** The language filters of the two lists, in the words of the plan (Ears: Any first; Voices: All first). */
export const EAR_LANG_TABS: ReadonlyArray<{ key: VoiceFilter; label: string }> = [
  { key: "any", label: "Any" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
  { key: "hinglish", label: "Hinglish" },
];
export const VOICE_LANG_TABS: ReadonlyArray<{ key: VoiceFilter; label: string }> = [
  { key: "any", label: "All" },
  { key: "en", label: "English" },
  { key: "hi", label: "Hindi" },
  { key: "hinglish", label: "Hinglish" },
];

export const LANG_NAME: Record<VoiceLang, string> = {
  hi: "Hindi",
  en: "English",
  hinglish: "Hinglish",
};

export const isVoiceFilter = (value: string): value is VoiceFilter =>
  value === "any" || (VOICE_LANGS as readonly string[]).includes(value);

/* --------------------------------------------------------------------- facts */

/** Everything the lists read. The page builds it once per render from stores that already exist. */
export type VoiceFacts = {
  desktop: boolean;
  privacyMode: boolean;
  /** The billing firewall's answer for paid use. */
  paidAccess: boolean;
  online: boolean;
  /** Catalog ids on disk (the model store's map); null until the first scan. */
  installed: Readonly<Record<string, string | null | undefined>> | null;
  /** Download percent by model id for the jobs that run now. */
  downloading: Readonly<Record<string, number>>;
  /** The main process's live voice status, or null (loading, offline, error). */
  status: VoiceModeStatus | null;
  statusPhase: "loading" | "offline" | "error" | "ready";
  voice: VoicePreferences;
  keys: Readonly<Record<string, boolean>>;
  /** What the speaking-engine rows read (built from the same facts as Settings). */
  speaking: SpeakingFacts;
  packageReady?: ReadonlySet<string>;
};

const onDisk = (facts: VoiceFacts): ReadonlySet<string> | null =>
  facts.installed
    ? new Set(Object.keys(facts.installed).filter((id) => Boolean(facts.installed?.[id])))
    : null;

/* ------------------------------------------------------------------- chips */

const make = (
  kind: ModelChip["kind"],
  label: string,
  tone: ChipTone,
  icon: ChipIcon,
  reason: string,
): ModelChip => ({ kind, label, detail: "", text: label, tone, icon, reason });

const LOCAL_COST = costChip({ access: "local" });

/** The name a row shows: the registry label without its parenthetical, and without a leading "The". */
export function displayName(engine: Pick<VoiceEngine, "label">): string {
  const base = engine.label
    .replace(/\s*\(.*$/, "")
    .replace(/^The\s+/i, "")
    .trim();
  const name = base || engine.label;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Who hosts a hosted lane: the provider's name from the router table, else the vendor named in its terms. */
export function hostedBy(engine: VoiceEngine): string | null {
  if (engine.runtime !== "cloud" && engine.status !== "cloud-lane") return null;
  const provider = PROVIDERS.find((p) => p.id === engine.lane?.id);
  if (provider) return provider.label;
  if (engine.ladderId === "edge" || /microsoft/i.test(engine.weightLicence)) return "Microsoft";
  return displayName(engine).replace(/\s+(speech|voice|ear).*$/i, "") || "an online service";
}

const providerOf = (engine: VoiceEngine): ProviderCaps | undefined =>
  PROVIDERS.find((p) => p.id === engine.lane?.id);

const shorten = (text: string): string => {
  const line = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return "";
  // The table marks an ear nothing runs yet with "a CANDIDATE, not a default: ..."; the row says it plainly.
  if (/^a candidate, not a default/i.test(line)) return "A candidate, not a default.";
  const first = line.split(/(?<=[.;:])\s/)[0] ?? line;
  const cut = first.length > 150 ? `${first.slice(0, 147)}...` : first;
  const sentence = cut.charAt(0).toUpperCase() + cut.slice(1);
  return /[.;:]$/.test(sentence) ? `${sentence.slice(0, -1)}.` : sentence;
};

const langsOf = (engine: VoiceEngine): VoiceLang[] =>
  VOICE_LANGS.filter((lang) => engine.languages[lang] === "yes");

const langWords = (langs: readonly VoiceLang[]): string =>
  langs.map((l) => LANG_NAME[l]).join(", ");

/* ----------------------------------------------------------------- list rows */

export type RowAction =
  /** Pin this engine (the same write as Settings > Voice > Engines (manual)). */
  | { kind: "use"; label: string; disabled: boolean; reason: string }
  /** Fetch its files through the model store. */
  | { kind: "download"; modelId: string; busy: boolean; percent: number }
  /** An online row is switched on under Cloud voice, never picked one by one: a shortcut to Settings > Voice. */
  | { kind: "settings"; reason: string }
  | { kind: "none" };

export type VoiceListRow = {
  /** The registry id. */
  id: string;
  label: string;
  role: "ear" | "voice";
  /** The languages the registry says it speaks ("yes" only). */
  languages: VoiceLang[];
  place: ModelChip;
  cost: ModelChip | null;
  state: ModelChip;
  tags: string[];
  licence: { text: string; title: string } | null;
  /** Where the audio or text goes, one phrase. */
  dataLine: string;
  /** True when the audio or text leaves this PC (a hosted row). */
  leaves: boolean;
  /** One line under the row when it cannot be used, or "". */
  reason: string;
  /** The row is the ear or voice answering now, or the pinned one. */
  inUse: boolean;
  /** Pinned by hand for these languages (the manual pick), else empty. */
  pinned: VoiceLang[];
  action: RowAction;
  /** Voices only: the speaking-engine id a pick or a preview uses. */
  engineKey: SpeakingEngineId | null;
  /** Voices only: the language a preview speaks, or null when the row cannot preview. */
  previewLang: "hi" | "en" | null;
  /** Ears only: the languages a pick of this ear is honoured for (kernel/ear_pick.py). */
  pickLangs: VoiceLang[];
};

/** The languages the speech worker honours a pick of this ear for. */
export function pickLangsOf(engine: VoiceEngine): VoiceLang[] {
  return VOICE_LANGS.filter(
    (lang) =>
      engine.languages[lang] !== "no" && (!engine.pickLangs || engine.pickLangs.includes(lang)),
  );
}

const pickable = (engine: VoiceEngine): boolean =>
  engine.role === "stt" &&
  engine.status !== "system-fallback" &&
  engine.status !== "cloud-lane" &&
  engine.runtime !== "cloud" &&
  isUsable(engine) &&
  pickLangsOf(engine).length > 0;

function costOf(engine: VoiceEngine): ModelChip | null {
  if (engine.status === "candidate-runtime-missing") return null;
  if (engine.status === "cloud-lane" || engine.runtime === "cloud") {
    // Free only with an official proof of a free allowance (the router's lane descriptor); everything else is
    // "Cost unknown" and is treated as paid. A cached proof is not used here: no row carries its age.
    const proof = providerOf(engine)?.lane?.costProof;
    if (proof === "official") return costChip({ access: "free" });
    if (proof === "cached" && !PAID_BY_DEFAULT.has(engine.lane?.id ?? "")) {
      return costChip({ access: "free", cached: true });
    }
    return costChip({ access: "unknown" });
  }
  return LOCAL_COST;
}

function placeOf(engine: VoiceEngine): ModelChip {
  if (engine.status === "system-fallback") {
    return make(
      "place",
      "Windows",
      "muted",
      "hard-drive",
      "A last rung that the operating system or the page provides. It may use an online service unless proven on this device.",
    );
  }
  const host = hostedBy(engine);
  return host ? placeChip("cloud", { hostedBy: host }) : placeChip("local");
}

function dataLineOf(engine: VoiceEngine, role: "ear" | "voice"): string {
  const thing = role === "ear" ? "Audio" : "Text";
  if (engine.status === "system-fallback") return "May use an online service";
  if (hostedBy(engine)) return `${thing} leaves this PC`;
  return `${thing} stays on this PC`;
}

function licenceOf(engine: VoiceEngine): VoiceListRow["licence"] {
  if (hostedBy(engine) || engine.status === "system-fallback") return null;
  const weights = engine.weightLicence;
  if (!weights || /^none$/i.test(weights)) return null;
  const text = weights.length > 22 ? `${weights.slice(0, 20)}...` : weights;
  return { text, title: `Code: ${engine.codeLicence}. Weights: ${engine.weightLicence}.` };
}

const stateNotRead = () =>
  make("state", "Not read yet", "muted", "circle-help", "The model store has not been read yet.");

const notInstalled = (): ModelChip => ({
  ...stateChip({ installed: false }),
  reason: "Not on this PC yet. Download it here to use it.",
});

const notWired = (why: string): ModelChip => {
  const base = stateChip({ wired: false });
  return why ? { ...base, reason: why } : base;
};

/** Which language list rows are for, so a filter can hide the rest. */
const speaks = (engine: VoiceEngine, filter: VoiceFilter): boolean =>
  filter === "any" || engine.languages[filter] !== "no";

function inventory(facts: VoiceFacts): Map<string, InventoryRow> {
  const rows = voiceInventory({
    installed: onDisk(facts),
    ...(facts.packageReady ? { packageReady: facts.packageReady } : {}),
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/* ------------------------------------------------------------------ ears */

/** The last name of a Windows or POSIX path; a plain name is itself. */
export const lastPathPart = (value: string): string =>
  value
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? "";

/** "FRIDAY Ear Hindi Backup" -> "friday-ear-hindi-backup": the folder FRIDAY keeps those weights in. */
const folderOf = (engine: VoiceEngine): string =>
  displayName(engine)
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-");

/**
 * The registry row of what the speech worker says it opened: a size ("small"), an id, or a folder of weights
 * ("D:\\FRIDAY\\voices\\friday-ear-base"). The size decides before the engine's name, because every size runs on the same
 * engine and that name alone would always mean the largest one.
 */
export function earEngineOf(engine: string, model: string): VoiceEngine | null {
  const ears = VOICE_ENGINES.filter((row) => row.role === "stt" && row.runtime !== "cloud");
  const name = lastPathPart(model).toLowerCase();
  const size = name.replace(/^(?:friday-ear|faster-whisper|whisper)[-_]/, "");
  return (
    ears.find((row) => row.sizeRank !== undefined && size !== "" && size === speechSizeOf(row)) ??
    ears.find((row) => name !== "" && (name === row.id.toLowerCase() || name === folderOf(row))) ??
    ears.find((row) => row.sizeRank === undefined && name.includes(row.id.toLowerCase())) ??
    // No size was named: only then may the engine's own name speak for the row.
    (name === "" || name === engine.trim().toLowerCase()
      ? ears.find((row) => engine.toLowerCase().includes(row.id.toLowerCase()))
      : undefined) ??
    ears.find(
      (row) => row.sizeRank === undefined && engine.toLowerCase() === row.id.toLowerCase(),
    ) ??
    null
  );
}

/** The ear that the speech worker reports as loaded now, as a registry row, or null. */
export function loadedEar(facts: VoiceFacts): VoiceEngine | null {
  const stt = facts.status?.local?.stt;
  if (!stt || !stt.ready) return null;
  return earEngineOf(stt.engine || "", stt.model || "");
}

/** The folder name of an added ear, which is what the pick stores (`imported-mera-ear` is `mera-ear`). */
export const ownEarName = (registeredAs: string | undefined): string =>
  (registeredAs ?? "").replace(/^imported-/, "");

/** The ear the owner pinned for a language, or "auto". */
export const earPickFor = (voice: Pick<VoicePreferences, "earEngines">, lang: VoiceLang): string =>
  voice.earEngines?.[lang] ?? "auto";

/** Where the key of a voice provider is typed: the two speech-only ones have their field beside the cloud voice. */
const keyPlace = (id: string): string =>
  id === "sarvam" || id === "azure-speech" ? "Settings > Voice, Cloud voice" : "Cloud, Keys";

function cloudEarState(
  engine: VoiceEngine,
  facts: VoiceFacts,
): { state: ModelChip; reason: string } {
  const lane = engine.lane;
  if (!lane || !lane.connected) {
    return {
      state: notWired("FRIDAY builds no request for this online ear yet."),
      reason: "FRIDAY builds no request for this online ear yet.",
    };
  }
  if (facts.privacyMode) {
    const why = "Privacy mode keeps listening on this PC.";
    return { state: stateChip({ blockedReason: why }), reason: why };
  }
  if (facts.statusPhase !== "ready" || !facts.status) {
    const why =
      facts.statusPhase === "loading"
        ? "Reading whether this online ear may be used."
        : "The FRIDAY desktop app reports whether this online ear may be used.";
    return { state: stateNotRead(), reason: why };
  }
  const row = facts.status.lanes.find((l) => l.id === lane.id && (l.stage ?? "ear") === "ear");
  if (!row) {
    const why = "Paid access is off: this ear costs money or has no free-allowance proof.";
    return { state: stateChip({ blockedReason: why }), reason: why };
  }
  if (row.health?.state === "cooling") {
    const secs = Math.max(1, Math.round(row.health.retryInS ?? 0));
    return {
      state: stateChip({ coolingDown: true, cooldownUntil: Date.now() + secs * 1000 }),
      reason: `It failed lately${row.health.lastError ? ` (${row.health.lastError})` : ""}; this PC listens meanwhile.`,
    };
  }
  if (row.state === "ready") return { state: stateChip({}), reason: "" };
  if (!row.keySaved) {
    return {
      state: stateChip({ needsKey: true }),
      reason: `Add a key (${keyPlace(lane.id)}) and allow cloud voice first (Settings > Voice, Cloud voice).`,
    };
  }
  return {
    state: stateChip({ blockedReason: row.why || "Blocked" }),
    reason: row.why || "Blocked",
  };
}

/** The ears list, filtered by language. Pure: the registry rows plus the facts. */
export function earRows(facts: VoiceFacts, filter: VoiceFilter): VoiceListRow[] {
  const inv = inventory(facts);
  const heardWith = loadedEar(facts);
  const rows: VoiceListRow[] = [];
  for (const engine of VOICE_ENGINES) {
    if (engine.role !== "stt") continue;
    const row = inv.get(engine.id);
    if (!row || !speaks(engine, filter)) continue;
    const pinnedLangs = VOICE_LANGS.filter((lang) => earPickFor(facts.voice, lang) === engine.id);
    const scoped = filter === "any" ? pinnedLangs : pinnedLangs.filter((l) => l === filter);
    const loaded = heardWith?.id === engine.id;
    const pinnedElsewhere =
      filter !== "any" && earPickFor(facts.voice, filter) !== "auto" && scoped.length === 0;
    const inUse = scoped.length > 0 || (loaded && !pinnedElsewhere);
    const hosted = hostedBy(engine);
    const tags: string[] = [];
    if (engine.streaming) tags.push("Streaming");
    if (!hosted && engine.status !== "system-fallback") tags.push("Offline");
    const langs = langsOf(engine);
    if (langs.length) tags.push(langWords(langs));

    let state: ModelChip;
    let reason = "";
    let action: RowAction = { kind: "none" };
    if (row.state === "online-lane" || row.state === "not-connected") {
      const cloud = cloudEarState(engine, facts);
      state = cloud.state;
      reason = cloud.reason;
      if (row.state === "online-lane") {
        action = { kind: "settings", reason: "Cloud ears are switched on in Settings > Voice." };
      }
    } else if (row.state === "candidate") {
      reason = shorten(unusableReason(engine)) || "Its runtime is not built in FRIDAY.";
      state = notWired(reason);
    } else if (row.state === "last-resort") {
      reason =
        "A last rung of Windows. It may use Microsoft's online service unless proven on this device, and it is never picked by hand.";
      state = make("state", "Last resort", "muted", "archive", reason);
    } else if (row.state === "unchecked") {
      // The list says once, above the rows, that the model store has not been read.
      state = stateNotRead();
    } else if (row.state === "needs-download") {
      const percent = facts.downloading[engine.id];
      const busy = percent !== undefined;
      state = busy ? stateChip({ downloading: true }) : notInstalled();
      reason = busy ? "" : "Not on this PC yet. Download it to use it.";
      action = engine.pinRepo
        ? { kind: "download", modelId: engine.id, busy, percent: Math.round(percent ?? 0) }
        : { kind: "none" };
      if (!engine.pinRepo)
        reason = shorten(engine.blockedBy) || "Its package is not ready on this PC.";
    } else {
      // ready, on this PC (or built in)
      state = stateChip({ active: inUse });
      if (pickable(engine) && !inUse) {
        action = { kind: "use", label: "Use as ear", disabled: false, reason: "" };
      }
    }
    rows.push({
      id: engine.id,
      label: displayName(engine),
      role: "ear",
      languages: langs,
      place: placeOf(engine),
      cost: row.state === "candidate" || row.state === "not-connected" ? null : costOf(engine),
      state,
      tags,
      licence: licenceOf(engine),
      dataLine: dataLineOf(engine, "ear"),
      leaves: Boolean(hosted),
      reason,
      inUse,
      pinned: pinnedLangs,
      action,
      engineKey: null,
      previewLang: null,
      pickLangs: pickLangsOf(engine),
    });
  }
  return rows;
}

/** The languages a click on "Use as ear" pins an ear for: the filtered language, or every language it can be pinned for. */
export function earUseLangs(engineId: string, filter: VoiceFilter): VoiceLang[] {
  const engine = voiceEngineById.get(engineId);
  if (!engine) return [];
  const langs = pickLangsOf(engine);
  return filter === "any" ? langs : langs.filter((l) => l === filter);
}

const EAR_ROW_ID: Record<VoiceLang, "ear-hi" | "ear-en" | "ear-hinglish"> = {
  hi: "ear-hi",
  en: "ear-en",
  hinglish: "ear-hinglish",
};

/** The voice patch that pins one ear for some languages (or hands them back to Auto): Settings' own `manualPatch`. */
export function earPickPatch(
  voice: ManualVoice & { cloudVoice?: unknown },
  engineId: string,
  langs: readonly VoiceLang[],
): Partial<VoicePreferences> {
  let working = { ...voice };
  const merged: Record<string, unknown> = {};
  for (const lang of langs) {
    const patch = manualPatch(EAR_ROW_ID[lang], engineId, working) as Record<string, unknown>;
    Object.assign(merged, patch);
    working = { ...working, ...patch } as typeof working;
  }
  return merged as Partial<VoicePreferences>;
}

/** The voice patch that pins one speaking engine (or Auto): Settings' own `manualPatch`. */
export function voicePickPatch(
  voice: ManualVoice & { cloudVoice?: unknown },
  engineKey: SpeakingEngineId | "auto",
): Partial<VoicePreferences> {
  return manualPatch("speaking", engineKey, voice);
}

/* ---------------------------------------------------------------- voices */

/** The registry row a link of the speech runtime's TTS chain stands for. */
function rowOfChainLink(id: string): VoiceEngine | null {
  const wanted = id === "windows-sapi" ? "sapi" : id;
  return (
    VOICE_ENGINES.find(
      (engine) => engine.role === "tts" && (engine.id === wanted || engine.ladderId === wanted),
    ) ?? null
  );
}

/** The voice that speaks now under Auto: the first ready link of the runtime's chain (null when it is not known). */
export function autoVoice(facts: VoiceFacts): VoiceEngine | null {
  const chain = facts.status?.local?.tts?.chain;
  const link = chain?.find((l) => l.state === "ready");
  return link ? rowOfChainLink(link.id) : null;
}

const isSpeakingId = (value: string | undefined): value is SpeakingEngineId =>
  value !== undefined && (SPEAKING_ENGINE_IDS as readonly string[]).includes(value);

/** The voices list, filtered by language. The state of a pickable voice is the speaking-engine rows' own verdict. */
export function voiceRows(facts: VoiceFacts, filter: VoiceFilter): VoiceListRow[] {
  const inv = inventory(facts);
  const speakingRows = new Map(speakingEngineRows(facts.speaking).map((row) => [row.id, row]));
  const pick = speakingPickOf(facts.voice);
  const live = pick === "auto" ? autoVoice(facts) : null;
  const rows: VoiceListRow[] = [];
  for (const engine of VOICE_ENGINES) {
    if (engine.role !== "tts") continue;
    const row = inv.get(engine.id);
    if (!row || !speaks(engine, filter)) continue;
    const key = isSpeakingId(engine.ladderId) ? engine.ladderId : null;
    const sp = key ? speakingRows.get(key) : undefined;
    const hosted = hostedBy(engine);
    const inUse = key !== null ? pick === key || live?.id === engine.id : false;
    const langs = langsOf(engine);
    const tags: string[] = [];
    if (!hosted && engine.status !== "system-fallback") tags.push("Offline");
    if (langs.length) tags.push(langWords(langs));
    // A candidate is shown honestly, unless the live status itself says the engine is ready.
    const liveReady = key === "kokoro" && facts.speaking.kokoroReady === true;
    let state: ModelChip;
    let reason = "";
    let action: RowAction = { kind: "none" };
    let canPreview = false;
    if (row.state === "not-connected") {
      reason = "FRIDAY builds no request for this online voice yet.";
      state = notWired(reason);
    } else if (row.state === "candidate" && !liveReady) {
      reason = shorten(unusableReason(engine)) || "Its runtime is not built in FRIDAY.";
      state = notWired(reason);
    } else if (!key || !sp) {
      // The final fallback (the rule-based voice) is a rung, not a pick.
      reason = "A final fallback rung. It is never picked by hand.";
      state = make("state", "Last resort", "muted", "archive", reason);
    } else if (sp.hidden) {
      reason = "Paid or unknown cost: not used until paid access is on.";
      state = stateChip({ blockedReason: reason });
      action = { kind: "use", label: "Use", disabled: true, reason };
    } else if (!sp.available) {
      const missing = /not installed|not ready/i.test(sp.reason);
      const percent = facts.downloading[engine.id];
      if (missing && engine.pinRepo) {
        const busy = percent !== undefined;
        state = busy ? stateChip({ downloading: true }) : notInstalled();
        reason = busy ? "" : `${sp.reason}.`;
        action = { kind: "download", modelId: engine.id, busy, percent: Math.round(percent ?? 0) };
      } else {
        reason = `${sp.reason}.`;
        state = missing ? notInstalled() : stateChip({ blockedReason: reason });
        action = { kind: "use", label: "Use", disabled: true, reason };
      }
    } else {
      // Until the desktop app has answered, nothing is claimed to be ready: the chip says "Not read yet".
      state = facts.statusPhase === "ready" ? stateChip({ active: inUse }) : stateNotRead();
      canPreview = true;
      action = inUse
        ? { kind: "none" }
        : { kind: "use", label: "Use", disabled: false, reason: "" };
    }
    const lang: "hi" | "en" | null = canPreview
      ? engine.languages.en === "yes"
        ? "en"
        : engine.languages.hi === "yes"
          ? "hi"
          : null
      : null;
    rows.push({
      id: engine.id,
      label: displayName(engine),
      role: "voice",
      languages: langs,
      place: placeOf(engine),
      cost:
        row.state === "not-connected" || (row.state === "candidate" && !liveReady)
          ? null
          : costOf(engine),
      state,
      tags,
      licence: licenceOf(engine),
      dataLine: dataLineOf(engine, "voice"),
      leaves: Boolean(hosted),
      reason,
      inUse,
      pinned: pick !== "auto" && key === pick ? [...VOICE_LANGS] : [],
      action,
      engineKey: key,
      previewLang: lang,
      pickLangs: [],
    });
  }
  return rows;
}

/** Whether Preview voice may run now, and the plain reason when it may not. */
export function previewState(
  row: Pick<VoiceListRow, "previewLang" | "reason">,
  surface: { mode: string; muted: boolean },
): { enabled: boolean; reason: string } {
  if (surface.mode !== "auto") {
    return { enabled: false, reason: "Switch the title bar to Auto to hear a voice" };
  }
  if (surface.muted) return { enabled: false, reason: "Voice is muted. Unmute to hear a voice" };
  if (!row.previewLang) {
    return { enabled: false, reason: row.reason || "This voice cannot speak now" };
  }
  return { enabled: true, reason: "" };
}

/* ------------------------------------------------------------- pick lists */

export type PickOption = {
  value: string;
  label: string;
  state: "ready" | "needs-download" | "blocked" | "not-wired";
  stateLabel: string;
  reason: string;
};

/** The options of the Change ear popover for one language: Automatic first, then every ear that can be pinned. */
export function earPickOptions(facts: VoiceFacts, lang: VoiceLang): PickOption[] {
  const rows = earRows(facts, lang);
  const out: PickOption[] = [
    {
      value: "auto",
      label: "Automatic (recommended)",
      state: "ready",
      stateLabel: "Ready",
      reason: "FRIDAY picks the ear for each turn from this PC and the language.",
    },
  ];
  for (const row of rows) {
    const engine = voiceEngineById.get(row.id);
    if (!engine || !pickable(engine) || !pickLangsOf(engine).includes(lang)) continue;
    const ready = row.state.label === "Ready" || row.state.label === "Active";
    out.push({
      value: row.id,
      label: row.label,
      state: ready ? "ready" : row.state.label === "Not installed" ? "needs-download" : "blocked",
      stateLabel: ready ? "Ready" : row.state.label,
      reason: row.reason,
    });
  }
  return out;
}

/** The options of the Change voice popover: Automatic first, then every voice that can be pinned. */
export function voicePickOptions(facts: VoiceFacts): PickOption[] {
  const out: PickOption[] = [
    {
      value: "auto",
      label: "Automatic (recommended)",
      state: "ready",
      stateLabel: "Ready",
      reason: "FRIDAY's own voice first; the others only when it cannot speak.",
    },
  ];
  for (const row of voiceRows(facts, "any")) {
    if (!row.engineKey) continue;
    // A voice no request is built for, or a final rung, is not offered as a pick.
    if (row.state.label === "Not wired yet" || row.state.label === "Last resort") continue;
    const ready = row.state.label === "Ready" || row.state.label === "Active";
    out.push({
      value: row.engineKey,
      label: row.label,
      state: ready
        ? "ready"
        : row.state.label === "Not installed" || row.state.label === "Downloading"
          ? "needs-download"
          : "blocked",
      stateLabel: ready ? "Ready" : row.state.label,
      reason: row.reason,
    });
  }
  return out;
}

/* ------------------------------------------------------------- pipeline */

/** The recognition language as the registry's ladder key. */
export function recognitionKey(value: string | undefined): VoiceLang | "auto" {
  const word = String(value || "auto");
  if (word === "hi-Latn") return "hinglish";
  if (word.startsWith("hi")) return "hi";
  if (word.startsWith("en")) return "en";
  return "auto";
}

export type PipelineCard = {
  name: string;
  chips: ModelChip[];
  tags: string[];
  dataLine: string;
  leaves: boolean;
  /** "If it fails": the rungs after the current one, best first. Read-only. */
  fallback: string[];
  fallbackNote: string;
};

/** The ears a turn of this language walks, best first, from the registry's own ladder; the Windows rung comes last. */
export function earOrder(facts: VoiceFacts, lang: VoiceLang | "any", skip?: string): string[] {
  const ids = EAR_LADDERS[lang === "any" ? "hinglish" : lang];
  const have = onDisk(facts);
  const names: string[] = [];
  for (const id of ids) {
    const engine = voiceEngineById.get(id);
    if (!engine || engine.id === skip || !isUsable(engine)) continue;
    if (engine.pinRepo && have && !have.has(engine.id)) continue;
    names.push(displayName(engine));
  }
  const last = VOICE_ENGINES.find((e) => e.role === "stt" && e.status === "system-fallback");
  if (last) names.push(displayName(last));
  return names;
}

/** The local ears a turn would try after the loaded one. */
export function earFallback(facts: VoiceFacts): string[] {
  const key = recognitionKey(facts.voice.recognitionLang);
  return earOrder(facts, key === "auto" ? "any" : key, loadedEar(facts)?.id);
}

/** The voices a line would fall to after the one speaking now: local rungs that can speak, then the system voice. */
export function voiceFallback(facts: VoiceFacts, current: SpeakingEngineId | null): string[] {
  const rows = new Map(speakingEngineRows(facts.speaking).map((row) => [row.id, row]));
  const names: string[] = [];
  let passed = current === null;
  for (const rung of SPEAKING_LADDER) {
    if (rung.id === current) {
      passed = true;
      continue;
    }
    if (!passed || rung.kind === "cloud") continue;
    const row = rows.get(rung.id);
    if (!row || !row.available || row.hidden) continue;
    const engine = VOICE_ENGINES.find((e) => e.role === "tts" && e.ladderId === rung.id);
    names.push(engine ? displayName(engine) : row.label);
  }
  return names;
}

/** The ear card: who hears, where the audio goes, and what comes next if it fails. */
export function earCard(facts: VoiceFacts): PipelineCard {
  const heard = loadedEar(facts);
  const mode = stageMode(facts.voice, "ear");
  const gates = modeGates(mode, { privacyMode: facts.privacyMode });
  const anyCloudReady =
    facts.status?.lanes.some((l) => (l.stage ?? "ear") === "ear" && l.state === "ready") ?? false;
  const fallback = earFallback(facts);
  const chips: ModelChip[] = [];
  let name: string;
  const tags: string[] = [];
  if (heard) {
    name = displayName(heard);
    chips.push(placeChip("local"), stateChip({}));
    const langs = langsOf(heard);
    if (langs.length) tags.push(langWords(langs));
    if (heard.streaming) tags.push("Streaming");
  } else if (facts.statusPhase === "ready") {
    const stt = facts.status?.local?.stt;
    name = stt?.engine ? `${stt.engine}${stt.model ? ` ${stt.model}` : ""}` : "No ear is set up";
    chips.push(
      placeChip("local"),
      stt
        ? stateChip({ ready: stt.ready, installed: stt.available })
        : stateChip({ installed: false }),
    );
  } else {
    name = facts.statusPhase === "loading" ? "Reading..." : "Not read yet";
    chips.push(stateNotRead());
  }
  const leaves = gates.cloudAllowed && anyCloudReady && (mode === "cloud" || mode === "hybrid");
  return {
    name,
    chips,
    tags,
    dataLine: facts.privacyMode
      ? "Audio stays on this PC (privacy mode)"
      : mode === "local"
        ? "Audio stays on this PC"
        : leaves
          ? mode === "cloud"
            ? "A cloud ear may hear a clip first; audio then leaves this PC"
            : "Audio stays on this PC unless the cloud ear is asked for a hard clip"
          : "Audio stays on this PC unless you allow a cloud ear",
    leaves,
    fallback,
    fallbackNote: "Last rung is always on this PC.",
  };
}

/** The voice card. */
export function voiceCard(
  facts: VoiceFacts,
): PipelineCard & { engineKey: SpeakingEngineId | null } {
  const rows = voiceRows(facts, "any");
  const now = rows.find((row) => row.inUse && row.engineKey);
  const mode = stageMode(facts.voice, "speaker");
  const chips: ModelChip[] = [];
  const tags: string[] = [];
  // The same words as the ear's card: nothing is called unset before it was read.
  let name =
    facts.statusPhase === "ready"
      ? "No voice is set up"
      : facts.statusPhase === "loading"
        ? "Reading..."
        : "Not read yet";
  let leaves = false;
  let dataLine = "Text stays on this PC";
  if (now) {
    name = now.label;
    chips.push(now.place, now.state);
    if (now.licence) tags.push(now.licence.text);
    leaves = now.leaves;
    dataLine = now.leaves ? `Text leaves this PC (${now.place.label.toLowerCase()})` : now.dataLine;
  } else {
    chips.push(facts.statusPhase === "ready" ? stateChip({ installed: false }) : stateNotRead());
  }
  if (facts.privacyMode || mode === "local") {
    dataLine = `${dataLine.startsWith("Text leaves") ? "Text stays on this PC" : dataLine} (${facts.privacyMode ? "privacy mode" : "voice mode Local"})`;
    leaves = false;
  }
  const key = now?.engineKey ?? null;
  return {
    name,
    chips,
    tags,
    dataLine,
    leaves,
    fallback: voiceFallback(facts, key),
    fallbackNote: "Cloud voices only after you allow them.",
    engineKey: key,
  };
}

/* --------------------------------------------------------------- lanes */

export type GateState = "pass" | "blocked" | "per-turn" | "not-proven" | "not-needed" | "unknown";

export type Gate = {
  n: number;
  id: "cloud-voice" | "provider" | "key" | "privacy" | "sensitive" | "billing" | "quota";
  label: string;
  state: GateState;
  /** One plain line saying what this gate sees for this lane. */
  note: string;
};

export const GATE_LABELS: ReadonlyArray<{ id: Gate["id"]; label: string; where: string }> = [
  { id: "cloud-voice", label: "Cloud voice is on", where: "Settings > Voice" },
  { id: "provider", label: "Provider allowed", where: "Settings > Voice" },
  {
    id: "key",
    label: "Key saved",
    where: "Cloud, Keys on this page; Sarvam and Azure in Settings > Voice",
  },
  { id: "privacy", label: "Privacy mode off", where: "Settings > Voice" },
  { id: "sensitive", label: "No SENSITIVE text", where: "Checked for each turn" },
  { id: "billing", label: "Billing", where: "Limits tab and Settings > Voice" },
  { id: "quota", label: "Quota", where: "Settings > Voice (read-only here)" },
];

export type LaneFacts = {
  voice: VoicePreferences;
  keys: Readonly<Record<string, boolean>>;
  paidAccess: boolean;
  privacyMode: boolean;
  /** False while the saved-key names have not been read (or there is no desktop app to read them). */
  keysKnown?: boolean;
  /** Requests and audio minutes already counted, by provider id (the usage ledger's snapshot). */
  usage: Readonly<Record<string, { day: number; month: number; audioMinutes: number } | undefined>>;
};

export type LaneRow = {
  /** Registry id of the lane row. */
  id: string;
  label: string;
  stage: "ear" | "speaker";
  place: ModelChip;
  cost: ModelChip | null;
  state: ModelChip;
  gates: Gate[];
  /** The first gate that does not pass, or null when every gate passes (or the lane is not wired). */
  firstFailing: Gate | null;
  notes: string[];
};

const STAGE_OF_ROLE = { stt: "ear", tts: "speaker" } as const;

/**
 * The gates one cloud lane must pass, in order. The rules are the provider router's (`routeVoice`): cloud voice on and
 * the stage's mode leaving the cloud open; the provider on the allowed list; a saved key; privacy mode off; no
 * SENSITIVE text (decided per turn, so it is never "passed" here); billing (a lane without an official free-allowance
 * proof needs paid use allowed, approved, a spend limit and the billing firewall); and the quota (daily, monthly and,
 * for listening, audio minutes, each above 0 and not used up). The first failing gate is the reason shown on the row.
 */
export function gatesFor(engine: VoiceEngine, facts: LaneFacts): Gate[] {
  const cloud = sanitizeCloudPrefs(facts.voice.cloudVoice);
  const provider = providerOf(engine);
  const id = engine.lane?.id ?? engine.ladderId ?? engine.id;
  const stage = STAGE_OF_ROLE[engine.role as "stt" | "tts"] ?? "ear";
  const mode: EngineMode = stageMode(facts.voice, stage === "ear" ? "ear" : "speaker");
  const modeOpen = modeGates(mode, { privacyMode: false }).cloudAllowed;
  const needsKey = engine.lane !== undefined;
  const gate = (n: number, gateId: Gate["id"], state: GateState, note: string): Gate => ({
    n,
    id: gateId,
    label: GATE_LABELS[n - 1]!.label,
    state,
    note,
  });

  const out: Gate[] = [];
  // The online Neural voice has no lane row: only the stage's mode, privacy mode and the network gate it.
  out.push(
    needsKey && !cloud.cloudEnabled
      ? gate(1, "cloud-voice", "blocked", "Cloud voice is off in Settings > Voice")
      : !modeOpen
        ? gate(
            1,
            "cloud-voice",
            "blocked",
            `${stage === "ear" ? "Listening" : "Speaking"} mode is Local`,
          )
        : gate(1, "cloud-voice", "pass", "Cloud voice is on"),
  );
  out.push(
    !needsKey
      ? gate(
          2,
          "provider",
          "not-needed",
          "No provider list: the online voice needs no allowlist entry",
        )
      : cloud.allowedProviders.includes(id)
        ? gate(2, "provider", "pass", `${provider?.label ?? id} is on the allowlist`)
        : gate(2, "provider", "blocked", `${provider?.label ?? id} is not on the allowlist`),
  );
  out.push(
    !needsKey
      ? gate(3, "key", "not-needed", "No key needed")
      : facts.keysKnown === false
        ? gate(3, "key", "unknown", "Saved keys are read by the FRIDAY desktop app")
        : facts.keys[id] === true
          ? gate(3, "key", "pass", "A key is saved")
          : gate(3, "key", "blocked", `${provider?.label ?? id} needs your own key`),
  );
  out.push(
    facts.privacyMode
      ? gate(4, "privacy", "blocked", "Privacy mode is on: speech stays on this PC")
      : gate(4, "privacy", "pass", "Privacy mode is off"),
  );
  out.push(
    gate(
      5,
      "sensitive",
      "per-turn",
      "Checked for each turn: a sensitive line never leaves this PC",
    ),
  );
  const proven =
    (provider?.lane?.costProof === "official" || provider?.lane?.costProof === "cached") &&
    !PAID_BY_DEFAULT.has(id);
  const paidOk =
    cloud.paidAllowed && cloud.paidApproved && cloud.spendLimitUsd > 0 && facts.paidAccess;
  out.push(
    !needsKey
      ? gate(
          6,
          "billing",
          "not-proven",
          "Cost unknown: no official price proof. It uses no key and is not billed by FRIDAY",
        )
      : proven
        ? gate(6, "billing", "pass", "A free allowance is proven by the provider's own page")
        : paidOk
          ? gate(6, "billing", "pass", "Paid use is allowed, approved and capped")
          : gate(
              6,
              "billing",
              "not-proven",
              "Cost unknown: needs paid access, your approval and a spend limit",
            ),
  );
  const usage = facts.usage[id] ?? { day: 0, month: 0, audioMinutes: 0 };
  const quotaWhy =
    cloud.dailyRequests <= 0 || usage.day >= cloud.dailyRequests
      ? "the daily quota is 0 or used up"
      : cloud.monthlyRequests <= 0 || usage.month >= cloud.monthlyRequests
        ? "the monthly quota is 0 or used up"
        : stage === "ear" &&
            (cloud.monthlyAudioMinutes <= 0 || usage.audioMinutes >= cloud.monthlyAudioMinutes)
          ? "the audio minutes are 0 or used up"
          : "";
  out.push(
    !needsKey
      ? gate(7, "quota", "not-needed", "No quota is counted for the online voice")
      : quotaWhy
        ? gate(7, "quota", "blocked", `Quota: ${quotaWhy}`)
        : gate(7, "quota", "pass", `${usage.day} of ${cloud.dailyRequests} requests used today`),
  );
  return out;
}

/**
 * The first gate that stops the lane; the pass states and the per-turn check do not. A lane with no key (the online
 * Neural voice) is not stopped by an unproven price: the router never bills it, so only a blocked gate counts there.
 */
export const firstFailingGate = (gates: readonly Gate[], keyed = true): Gate | null =>
  gates.find((g) => g.state === "blocked" || (keyed && g.state === "not-proven")) ?? null;

/** Every hosted lane the registry lists (ears and voices), with its gates and the first one that stops it. */
export function laneRows(facts: LaneFacts): LaneRow[] {
  const rows: LaneRow[] = [];
  for (const engine of VOICE_ENGINES) {
    if (engine.runtime !== "cloud" && engine.status !== "cloud-lane") continue;
    if (engine.role !== "stt" && engine.role !== "tts") continue;
    const stage = STAGE_OF_ROLE[engine.role];
    const wired = engine.lane ? engine.lane.connected : true;
    const gates = wired ? gatesFor(engine, facts) : [];
    const failing = wired ? firstFailingGate(gates, engine.lane !== undefined) : null;
    const provider = providerOf(engine);
    const notes: string[] = [];
    notes.push(`Hosted by ${hostedBy(engine) ?? "an online service"}.`);
    notes.push(`${stage === "ear" ? "Audio" : "Text"} leaves this PC.`);
    const trains = provider ? trainsOnDataNote(provider) : null;
    notes.push(
      trains ?? `Trains on data: ${provider?.lane?.trainsOnData === "no" ? "no" : "unknown"}.`,
    );
    notes.push(
      `Region: ${provider?.lane?.region === "unknown" || !provider?.lane ? "unknown" : provider.lane.region.toUpperCase()}.`,
    );
    if (provider?.lane) {
      notes.push(`Cost proof: ${provider.lane.costProof}.`);
      notes.push(
        `Mixed Hindi and English: ${
          provider.lane.codemixMode === "native"
            ? "a native switch"
            : provider.lane.codemixMode === "detect"
              ? "read by the model itself"
              : "not supported"
        }.`,
      );
    }
    rows.push({
      id: engine.id,
      label: displayName(engine),
      stage,
      place: placeOf(engine),
      cost: wired ? costOf(engine) : null,
      state: !wired
        ? notWired("FRIDAY builds no request for this lane yet.")
        : failing
          ? stateChip({ blockedReason: failing.note })
          : gates.some((g) => g.state === "unknown")
            ? stateNotRead()
            : stateChip({}),
      gates,
      firstFailing: failing,
      notes: wired ? notes : [`Lane not connected in this build.`],
    });
  }
  return rows;
}

/** A one-line summary of one gate across the wired lanes that use it, for the ordered list at the top of the block. */
export function gateSummary(
  gateIndex: number,
  rows: readonly LaneRow[],
): { state: GateState; note: string } {
  const wired = rows.filter((r) => r.gates.length > 0);
  if (wired.length === 0) return { state: "unknown", note: "No lane is wired in this build." };
  const all = wired.map((r) => r.gates[gateIndex]!);
  const first = all[0]!;
  if (first.state === "per-turn") return { state: "per-turn", note: first.note };
  const used = all.filter((g) => g.state !== "not-needed");
  if (used.length === 0) return { state: "not-needed", note: first.note };
  if (used.some((g) => g.state === "unknown")) {
    return { state: "unknown", note: used.find((g) => g.state === "unknown")!.note };
  }
  const passing = used.filter((g) => g.state === "pass").length;
  if (passing === used.length) {
    return { state: "pass", note: `All ${used.length} lanes that use it pass.` };
  }
  const stop = used.find((g) => g.state === "blocked" || g.state === "not-proven")!;
  return {
    state: stop.state,
    note: `${passing} of ${used.length} lanes that use it pass. ${stop.note}.`,
  };
}

/* -------------------------------------------------------------- helpers */

export type HelperGroup = {
  role: "vad" | "turn" | "denoise" | "punct" | "langid";
  label: string;
  /** What is in use or chosen now, in words. */
  current: string;
  tone: ChipTone;
  engines: RoleEngine[];
};

const HELPER_ROLES: ReadonlyArray<{ role: HelperGroup["role"]; label: string }> = [
  { role: "vad", label: "VAD" },
  { role: "turn", label: "Turn end" },
  { role: "denoise", label: "Denoise" },
  { role: "punct", label: "Punctuation" },
  { role: "langid", label: "Language ID" },
];

const VAD_WORD: Record<string, string> = {
  auto: "Automatic",
  silero: "Silero",
  energy: "Loudness only",
};
const DENOISE_WORD: Record<string, string> = {
  off: "off",
  gtcrn: "Lite",
  dpdfnet2: "Full",
};

function helperState(engine: VoiceEngine, have: ReadonlySet<string> | null): ModelChip {
  if (engine.status === "candidate-runtime-missing" || !isUsable(engine)) {
    return notWired(shorten(unusableReason(engine)));
  }
  if (engine.pinRepo) {
    if (have === null) return stateNotRead();
    return have.has(engine.id) ? stateChip({}) : notInstalled();
  }
  return stateChip({});
}

export type RoleEngine = { id: string; label: string; state: ModelChip; note: string };

/** The registry rows of one helper role, each with its state (never "ready" without the facts saying it is on disk). */
export function roleEngines(role: VoiceEngine["role"], facts: VoiceFacts): RoleEngine[] {
  const have = onDisk(facts);
  return VOICE_ENGINES.filter((e) => e.role === role).map((engine) => ({
    id: engine.id,
    label: displayName(engine),
    state: helperState(engine, have),
    note: shorten(engine.blockedBy),
  }));
}

/** The five helper roles of the voice front end, from the registry rows of those roles and the stored picks. */
export function helperGroups(facts: VoiceFacts): HelperGroup[] {
  const have = onDisk(facts);
  const ears = facts.voice.ears;
  const classifier = facts.voice.turn?.classifier ?? "shadow";
  return HELPER_ROLES.map(({ role, label }) => {
    const engines = roleEngines(role, facts);
    let current = "built in";
    let tone: ChipTone = "muted";
    if (role === "vad") {
      current = VAD_WORD[ears.vad] ?? ears.vad;
      tone = "accent";
    } else if (role === "turn") {
      current = classifier === "live" ? "FRIDAY Turn" : "built in";
      tone = classifier === "live" ? "accent" : "muted";
    } else if (role === "denoise") {
      current = DENOISE_WORD[ears.denoise] ?? ears.denoise;
      tone = ears.denoise === "off" ? "muted" : "accent";
    } else if (role === "punct") {
      const e = VOICE_ENGINES.find((x) => x.role === "punct");
      current = e && e.pinRepo ? (have?.has(e.id) ? "installed" : "optional") : "built in";
      tone = current === "installed" ? "accent" : "muted";
    }
    return { role, label, current, tone, engines };
  });
}

/* -------------------------------------------------------- wake and speaker */

export type WakeSpeakerView = {
  wake: { engine: string; model: string | null; word: string; ready: boolean; line: string };
  speaker: { enrolled: boolean | null; recognise: boolean; line: string };
};

/** The wake word and speaker read-outs (the Settings > Voice page owns every control). */
export function wakeSpeakerView(input: {
  wakeWord: string;
  wake: { engine: string; ready: boolean; model: string | null; reason: string | null };
  enrolled: boolean | null;
  recogniseMyVoice: boolean;
  /** Which check the saved voice uses, and whether the speaker model is on this PC (null: not read yet). */
  check: "neural" | "basic" | "";
  model: boolean | null;
}): WakeSpeakerView {
  const { wake } = input;
  const wakeLine = wake.ready
    ? `${wake.engine}${wake.model ? ` (${wake.model})` : ""} is listening for "${input.wakeWord}"`
    : `The transcript matcher listens for "${input.wakeWord}"${wake.reason ? `: ${wake.reason}` : ""}`;
  const speakerLine =
    input.enrolled === null
      ? "not read yet"
      : input.enrolled
        ? input.recogniseMyVoice
          ? input.check === "neural"
            ? "Enrolled with FRIDAY Speaker (neural). It only adds care and never approves an action."
            : `Enrolled with the basic check${input.model === false ? ", the speaker model is missing" : ""}. It never approves an action.`
          : "Enrolled but switched off"
        : "No voiceprint saved. It never approves an action.";
  return {
    wake: {
      engine: wake.engine,
      model: wake.model,
      word: input.wakeWord,
      ready: wake.ready,
      line: wakeLine,
    },
    speaker: { enrolled: input.enrolled, recognise: input.recogniseMyVoice, line: speakerLine },
  };
}

/* ------------------------------------------------------------ voice jobs */

/** The engine modes in the words of the strip captions, so a test can pin that the pickers use the registry. */
export const STAGE_MODES: readonly EngineMode[] = ENGINE_MODE_PICKS;

/** The cloud voice preferences a view needs, cleaned (Settings stores them; the Models page never widens them). */
export const cloudPrefsOf = (voice: Pick<VoicePreferences, "cloudVoice">): VoiceCloudPrefs =>
  sanitizeCloudPrefs(voice.cloudVoice);
