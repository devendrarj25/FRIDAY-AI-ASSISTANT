/**
 * FRIDAY · what the Models page strip ("In use now") and its "Needs attention" row say (pure).
 *
 * Both are READ-ONLY summaries of state the app already holds: the router's registry and the selection mode, the voice
 * mode status, the billing record, the model runtime and the download jobs. Nothing here selects a model, switches a
 * mode, spends anything or writes a setting; a tile or a fix button only says where the owner of that thing lives
 * (`ModelsLink`). An unread or unreachable value says "unknown", never 0.
 *
 * `activityPopover` is the one open/closed state of the Activity popover, so the strip's Activity tile and the
 * popover (mounted separately in the page shell) agree without a prop path between them.
 */
import { QUALITY_TARGET_LABELS, ROUTE_MODE_LABELS, type RegistryModel } from "./model-registry";
import type { ModeResolution } from "./model-modes";
import type { ModelsLink } from "./model-sections";
import { displayName, earEngineOf, lastPathPart } from "./models-voice";
import type { VoiceModeStatus } from "./desktop";

export type StripTileId = "brain" | "ear" | "voice" | "privacy" | "paid" | "memory" | "activity";
export type StripTone = "primary" | "accent" | "warning" | "magenta" | "destructive" | "muted";

/** Where a tile or a fix goes: a block of the page, or the Activity popover. */
export type StripTarget = ModelsLink | "activity";

export type StripTile = {
  id: StripTileId;
  label: string;
  value: string;
  sub: string;
  tone: StripTone;
  /** True when the value could not be read (offline, loading, error): the tile says "unknown" or "...". */
  unknown: boolean;
  /** A status dot in front of the value (a working part). */
  dot: boolean;
  /** An optional thin meter under the sub line. */
  meter: { percent: number; tone: StripTone } | null;
  target: StripTarget;
  /** The block a click goes to, in words, for the button's accessible name. */
  targetName: string;
};

export const STRIP_ORDER: readonly StripTileId[] = [
  "brain",
  "ear",
  "voice",
  "privacy",
  "paid",
  "memory",
  "activity",
];

const TARGETS: Record<StripTileId, { target: StripTarget; name: string }> = {
  brain: { target: { section: "chat", open: "now" }, name: "Chat tab, Answering chat now" },
  ear: { target: { section: "voice", open: "pipeline" }, name: "Voice tab, Voice pipeline" },
  voice: { target: { section: "voice", open: "pipeline" }, name: "Voice tab, Voice pipeline" },
  privacy: { target: { section: "limits", open: "privacy" }, name: "Limits tab, Privacy firewall" },
  paid: { target: { section: "limits", open: "billing" }, name: "Limits tab, Billing safety" },
  memory: { target: { section: "local", open: "runtime" }, name: "Local tab, Live Runtime" },
  activity: { target: "activity", name: "Activity popover" },
};

const tile = (
  id: StripTileId,
  label: string,
  part: Pick<StripTile, "value" | "sub" | "tone"> &
    Partial<Pick<StripTile, "unknown" | "dot" | "meter">>,
): StripTile => ({
  id,
  label,
  unknown: false,
  dot: false,
  meter: null,
  ...part,
  target: TARGETS[id].target,
  targetName: TARGETS[id].name,
});

/* ------------------------------------------------------------------- brain */

export type BrainInput = {
  /** The registry has been read at least once. */
  loaded: boolean;
  bridge: boolean;
  /** `resolveSelection` for chat, or null before the registry is read. */
  resolution: ModeResolution | null;
  routeMode: keyof typeof ROUTE_MODE_LABELS;
  models: readonly Pick<RegistryModel, "id" | "label" | "choiceLabel" | "type">[];
  /** Voice has a choice of its own: the model that leads there, or "" while it follows chat. */
  voiceLead?: string;
};

const shortMode = (mode: keyof typeof ROUTE_MODE_LABELS) =>
  ROUTE_MODE_LABELS[mode].split(" (")[0] ?? "Auto";

/** The model that answers chat now (the first of the router's order), or a plain word for why none can. */
export function brainTile(input: BrainInput): StripTile {
  if (!input.loaded) {
    return input.bridge
      ? tile("brain", "Brain", {
          value: "...",
          sub: "reading the models",
          tone: "muted",
          unknown: true,
        })
      : tile("brain", "Brain", {
          value: "unknown",
          sub: "desktop not connected",
          tone: "muted",
          unknown: true,
        });
  }
  const r = input.resolution;
  if (!r || r.order.length === 0) {
    const blocked = (r?.problems.length ?? 0) > 0 && input.models.length > 0;
    return tile("brain", "Brain", {
      value: blocked ? "Blocked" : "No model",
      sub: r?.problems[0] ?? "none ready",
      tone: blocked ? "destructive" : "warning",
    });
  }
  const lead = r.order[0]!;
  const mode = shortMode(input.routeMode);
  if (input.voiceLead && input.voiceLead !== lead.label) {
    return tile("brain", "Brain", {
      value: `Chat: ${r.fansOut ? `${r.order.length} models` : lead.label}`,
      sub: `Voice: ${input.voiceLead}`,
      tone: "accent",
      dot: true,
    });
  }
  if (r.fansOut) {
    return tile("brain", "Brain", {
      value: `${r.order.length} models`,
      sub: `${lead.place} - Multi, together`,
      tone: "accent",
      dot: true,
    });
  }
  return tile("brain", "Brain", {
    value: lead.label,
    sub: `${lead.place} - Routing: ${mode}`,
    tone: "accent",
    dot: true,
  });
}

/* ------------------------------------------------------------------- voice */

export type VoiceStripInput = {
  /** The state of the one read of the voice mode status. */
  phase: "loading" | "offline" | "error" | "ready";
  status: VoiceModeStatus | null;
  /** `preferences.voice.privacyMode`. */
  privacyMode: boolean;
  /** The voice the Voice tab names as speaking now, so both say the same one; absent when none is known. */
  now?: {
    name: string;
    place: string;
    /** False: the chosen voice cannot speak on this PC as it is. */
    ready?: boolean;
  } | null;
};

const MODE_WORDS: Record<string, string> = {
  auto: "Auto",
  local: "Local",
  cloud: "Cloud",
  hybrid: "Hybrid",
};

/** "faster-whisper" + "small" -> "Whisper small", a weights folder -> its registry name; anything else keeps its own. */
export function earNameOf(engine: string, model: string): string {
  const known = earEngineOf(engine, model);
  const m = lastPathPart(model);
  const e = engine.trim();
  if (known && m !== model.trim()) return displayName(known);
  if (/whisper/i.test(e) || /whisper/i.test(m)) {
    const size = m
      .replace(/whisper/i, "")
      .replace(/^[-_:\s]+/, "")
      .trim();
    return size ? `Whisper ${size}` : "Whisper";
  }
  return m || e;
}

const unreadVoice = (id: "ear" | "voice", label: string, input: VoiceStripInput) => {
  if (input.phase === "loading") {
    return tile(id, label, {
      value: "...",
      sub: "reading the voice state",
      tone: "muted",
      unknown: true,
    });
  }
  return tile(id, label, {
    value: "unknown",
    sub: input.phase === "offline" ? "desktop not connected" : "the voice state was not read",
    tone: "muted",
    unknown: true,
  });
};

export function earTile(input: VoiceStripInput): StripTile {
  if (input.phase !== "ready" || !input.status) return unreadVoice("ear", "Ear", input);
  const stt = input.status.local.stt;
  const mode = MODE_WORDS[input.status.earMode ?? input.status.mode] ?? "Auto";
  if (!stt) {
    return tile("ear", "Ear", { value: "Not set", sub: `Listening: ${mode}`, tone: "warning" });
  }
  const name = earNameOf(stt.engine, stt.model) || "Not set";
  const where = input.status.stayedLocal?.ear ? "This PC, stayed local" : "This PC";
  return tile("ear", "Ear", {
    value: name,
    sub: `${where} - Listening: ${mode}`,
    tone: stt.ready ? "accent" : "warning",
    dot: true,
  });
}

/** Local voice engine ids -> the words the Voice tab uses. */
const VOICE_NAMES: Record<string, string> = {
  "friday-live": "FRIDAY Voice Live",
  "friday-live-voice": "FRIDAY Voice Live",
  supertonic: "FRIDAY Voice",
  "supertonic-3": "FRIDAY Voice",
  "hindi-light": "Hindi light voice",
  kokoro: "Kokoro",
  sapi: "System voice",
  edge: "Edge neural",
};

export function voiceTile(input: VoiceStripInput): StripTile {
  if (input.phase !== "ready" || !input.status) return unreadVoice("voice", "Voice", input);
  const tts = input.status.local.tts;
  const mode = MODE_WORDS[input.status.speakerMode ?? input.status.mode] ?? "Auto";
  if (input.now) {
    return tile("voice", "Voice", {
      value: input.now.name,
      sub: `${input.now.place} - Speaking: ${mode}`,
      tone: input.now.ready === false ? "warning" : "accent",
      dot: true,
    });
  }
  const lead = tts?.chain.find((step) => step.state === "ready") ?? tts?.chain[0];
  if (!lead) {
    return tile("voice", "Voice", { value: "Not set", sub: `Speaking: ${mode}`, tone: "warning" });
  }
  const engine = lead.id === "windows-sapi" ? "sapi" : lead.id;
  const name = VOICE_NAMES[engine] ?? engine;
  // The online and system voices may send the text off this PC, so the sub line never says "This PC" for them.
  const away = engine === "edge" || engine === "sapi";
  return tile("voice", "Voice", {
    value: name,
    sub: `${lead.id === "edge" ? "hosted by Microsoft" : away ? "system speech" : "This PC"} - Speaking: ${mode}`,
    tone: lead.state === "ready" ? "accent" : "warning",
    dot: true,
  });
}

/* ----------------------------------------------------------------- privacy */

export function privacyTile(input: { qualityTarget: string; voicePrivacy: boolean }): StripTile {
  const chat = input.qualityTarget === "private";
  const voice = input.voicePrivacy;
  if (chat && voice) {
    return tile("privacy", "Privacy", {
      value: "Private",
      sub: "Chat and voice stay on this PC",
      tone: "primary",
    });
  }
  if (chat) {
    return tile("privacy", "Privacy", {
      value: "Private (chat)",
      sub: `Quality target is ${QUALITY_TARGET_LABELS.private}`,
      tone: "primary",
    });
  }
  if (voice) {
    return tile("privacy", "Privacy", {
      value: "Private (voice)",
      sub: "Voice privacy mode is on",
      tone: "primary",
    });
  }
  return tile("privacy", "Privacy", {
    value: "Standard",
    sub: "Sensitive: this PC only",
    tone: "muted",
  });
}

/* -------------------------------------------------------------------- paid */

export function paidTile(input: {
  paidAccess: boolean;
  killSwitch: boolean;
  grantScope: string;
  grantUntil: number;
}): StripTile {
  if (input.killSwitch) {
    return tile("paid", "Paid", {
      value: "Kill switch ON",
      sub: "No paid answers",
      tone: "destructive",
      dot: true,
    });
  }
  if (input.paidAccess) {
    // The end time, not a countdown: the tile has no clock of its own, so it is true however long the page stays open.
    const timed = input.grantScope !== "always" && input.grantUntil > 0;
    const until = new Date(input.grantUntil).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    return tile("paid", "Paid", {
      value: timed ? `On - until ${until}` : "On",
      sub: "A budget cap still applies",
      tone: "warning",
      dot: true,
    });
  }
  // The safe default is shown outside the desktop app too: paid usage cannot be unlocked there.
  return tile("paid", "Paid", { value: "Off", sub: "Paid models stay hidden", tone: "muted" });
}

/* ------------------------------------------------------------------ memory */

export type RuntimeLike = { modelId: string; state: string; vramGb: number; ramGb: number };

export function memoryTile(input: {
  bridge: boolean;
  runtimes: readonly RuntimeLike[];
  /** Model sizes by id, for runtimes that report no memory of their own. */
  sizeGb: (modelId: string) => number;
  vramTotalGb: number;
}): StripTile {
  if (!input.bridge) {
    return tile("memory", "In memory", {
      value: "unknown",
      sub: "desktop not connected",
      tone: "muted",
      unknown: true,
    });
  }
  const loaded = input.runtimes.filter((r) => r.state === "Running" || r.state === "Loading");
  if (loaded.length === 0) {
    return tile("memory", "In memory", {
      value: "Nothing loaded",
      sub: "Loads on demand",
      tone: "muted",
    });
  }
  const vram = loaded.reduce((sum, r) => sum + r.vramGb, 0);
  const total = loaded.reduce((sum, r) => sum + (r.vramGb + r.ramGb || input.sizeGb(r.modelId)), 0);
  const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;
  const meter =
    input.vramTotalGb > 0 && vram > 0
      ? {
          percent: Math.min(100, Math.round((vram / input.vramTotalGb) * 100)),
          tone: "primary" as const,
        }
      : null;
  return tile("memory", "In memory", {
    value: total > 0 ? `${gb(total)} loaded` : `${loaded.length} loaded`,
    sub:
      vram > 0 && input.vramTotalGb > 0
        ? `GPU - VRAM ${gb(vram)} / ${gb(input.vramTotalGb)}`
        : `${loaded.length} ${loaded.length === 1 ? "model" : "models"} on this PC`,
    tone: "primary",
    dot: true,
    meter,
  });
}

/* ---------------------------------------------------------------- activity */

export type JobLike = { phase: string; paused?: boolean | undefined; progress: number };
const ACTIVE_PHASES = new Set([
  "Queued",
  "Resolving",
  "Downloading",
  "Verifying",
  "Installing",
  "Benchmarking",
]);

export function activityTile(jobs: readonly JobLike[]): StripTile {
  const active = jobs.filter((j) => ACTIVE_PHASES.has(j.phase));
  if (active.length === 0) {
    return tile("activity", "Activity", { value: "No downloads", sub: "Idle", tone: "muted" });
  }
  const paused = active.filter((j) => j.paused).length;
  const running = active.length - paused;
  const average = Math.round(active.reduce((sum, j) => sum + j.progress, 0) / active.length);
  const parts = [running ? `${running} running` : "", paused ? `${paused} paused` : ""].filter(
    Boolean,
  );
  return tile("activity", "Activity", {
    value: `${active.length} ${active.length === 1 ? "download" : "downloads"}`,
    sub: parts.join(", "),
    tone: paused === active.length ? "warning" : "primary",
    dot: true,
    meter: {
      percent: Math.max(0, Math.min(100, average)),
      tone: paused === active.length ? "warning" : "primary",
    },
  });
}

/* ----------------------------------------------------------- Needs attention */

export type AttentionFix =
  { kind: "jump"; label: string; target: StripTarget } | { kind: "refresh"; label: string };

export type AttentionItem = {
  id: string;
  /** What is wrong, in one plain sentence. */
  text: string;
  /** More of it, on hover. */
  detail?: string;
  tone: "destructive" | "warning" | "muted";
  fix: AttentionFix;
};

export type AttentionInput = {
  bridge: boolean;
  /** The model list could not refresh: the shell shows the error; the row only offers nothing twice. */
  registryLoaded: boolean;
  /** No chat model can answer (the registry was read and nothing is usable). */
  noChatModel: boolean;
  noCloudProvider: boolean;
  runnersStopped: readonly { id: string; name: string }[];
  /** The main runner in words when it cannot serve (missing, too old, did not start), else nothing. */
  mainRunner?: { text: string; detail: string } | null;
  keyProblems: readonly { id: string; name: string }[];
  quarantined: number;
  cooling: number;
  /** Parts of the voice stack that report they are not ready on this PC ("the ear", "the voice"). */
  voiceNotReady: readonly string[];
  /** The oldest pricing source's age (ms), or null when the pricing evidence is not read. */
  pricingAgeMs: number | null;
  updates: number;
};

/** A pricing copy older than this is "due for a refresh". */
export const PRICING_STALE_MS = 24 * 3_600_000;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every problem the page can name from state it already holds, worst first. */
export function attentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (!input.bridge) {
    items.push({
      id: "offline",
      text: "Desktop not connected",
      tone: "warning",
      fix: { kind: "refresh", label: "Check again" },
    });
  }
  if (input.noChatModel && input.registryLoaded) {
    items.push({
      id: "no-chat-model",
      text: "No chat model is ready",
      tone: "warning",
      fix: { kind: "jump", label: "Get models", target: { section: "local", open: "get" } },
    });
    if (input.noCloudProvider) {
      items.push({
        id: "no-cloud",
        text: "No cloud provider is connected",
        tone: "muted",
        fix: {
          kind: "jump",
          label: "Connect a cloud provider",
          target: { section: "cloud", open: "connect" },
        },
      });
    }
  }
  if (input.mainRunner)
    items.push({
      id: "main-runner",
      text: input.mainRunner.text,
      detail: input.mainRunner.detail,
      tone: "warning",
      fix: {
        kind: "jump",
        label: "Open engines",
        target: { section: "local", open: "engines" },
      },
    });
  const stopped = input.runnersStopped.map((runner) => runner.name);
  if (stopped.length > 0) {
    items.push({
      id: "runners",
      text:
        stopped.length === 1 ? `${stopped[0]} is stopped` : `${stopped.length} engines are stopped`,
      detail: `${stopped.join(", ")}. FRIDAY starts one when a turn needs it.`,
      tone: "warning",
      fix: {
        kind: "jump",
        label: "Open engines",
        target: { section: "local", open: "engines" },
      },
    });
  }
  for (const key of input.keyProblems) {
    items.push({
      id: `key-${key.id}`,
      text: `${key.name} needs a working key`,
      tone: "warning",
      fix: { kind: "jump", label: "Open Cloud keys", target: { section: "cloud", open: "keys" } },
    });
  }
  if (input.quarantined > 0) {
    items.push({
      id: "quarantined",
      text: `${plural(input.quarantined, "model")} quarantined`,
      tone: "destructive",
      fix: {
        kind: "jump",
        label: "Open router health",
        target: { section: "chat", open: "health" },
      },
    });
  }
  if (input.cooling > 0) {
    items.push({
      id: "cooling",
      text: `${plural(input.cooling, "model")} cooling down`,
      tone: "warning",
      fix: {
        kind: "jump",
        label: "Open router health",
        target: { section: "chat", open: "health" },
      },
    });
  }
  if (input.voiceNotReady.length > 0) {
    items.push({
      id: "voice-files",
      text: `Voice files missing: ${input.voiceNotReady.join(" and ")}`,
      tone: "warning",
      fix: { kind: "jump", label: "Open voice packs", target: { section: "voice", open: "packs" } },
    });
  }
  if (input.pricingAgeMs !== null && input.pricingAgeMs > PRICING_STALE_MS) {
    items.push({
      id: "pricing",
      text: "Pricing info is cached. Refresh is due",
      tone: "muted",
      fix: {
        kind: "jump",
        label: "Refresh free proof",
        target: { section: "limits", open: "proof" },
      },
    });
  }
  if (input.updates > 0) {
    items.push({
      id: "updates",
      text: `${plural(input.updates, "model")} can update`,
      tone: "muted",
      fix: {
        kind: "jump",
        label: "Open Installed models",
        target: { section: "local", open: "installed" },
      },
    });
  }
  return items;
}

/* -------------------------------------------------------- the activity popover */

type Listener = () => void;

class ActivityPopoverState {
  private isOpen = false;
  private listeners = new Set<Listener>();
  getSnapshot = () => this.isOpen;
  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  set = (next: boolean) => {
    if (next === this.isOpen) return;
    this.isOpen = next;
    this.listeners.forEach((fn) => fn());
  };
  toggle = () => this.set(!this.isOpen);
}

/** Whether the Activity popover is open. The strip's Activity tile toggles it; the popover (in the shell) shows it. */
export const activityPopover = new ActivityPopoverState();

/** The id of the Activity tile's button, the popover's anchor. */
export const ACTIVITY_TILE_ID = "models-strip-activity";

/** Models that are cooling down or quarantined, from the registry rows and the router's live rows. */
export function countCooling(
  models: readonly Pick<RegistryModel, "id" | "coolingDown">[],
  quarantinedIds: ReadonlySet<string>,
) {
  const quarantined = quarantinedIds.size;
  const cooling = models.filter((m) => m.coolingDown && !quarantinedIds.has(m.id)).length;
  return { quarantined, cooling };
}
