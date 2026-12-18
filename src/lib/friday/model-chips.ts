/**
 * FRIDAY · the model chip vocabulary.
 *
 * One list of chips for every model row on the Models page, the chat model menu and the Needs-attention row, so the
 * same fact is always the same words, the same icon and the same tone. Color is never the only signal: every chip has
 * a label and an icon name, and a chip that explains itself carries a plain `reason` line.
 *
 *   place  This PC | Cloud | Hosted by X
 *   cost   Free (+ cached age) | Paid | Cost unknown
 *   fit    Fits | May be slow | Won't fit
 *   state  Active | Ready | Needs key | Not installed | Downloading | Cooling down | Rate limited | Quarantined |
 *          Recovering | Blocked | Not wired yet | Retiring | Update available | Allowed - waiting for paid access
 *
 * Pure functions over state the app already holds. No store, no timer, no desktop call. The tones are the tones of
 * `StatusPill` (src/components/friday/ui.tsx). Nothing here decides what the router may use: the chips only describe.
 * A paid or unknown-cost model is never called free, and a model with no proof says "Cost unknown".
 */
import type { SupportLevel } from "./model-catalog";
import type { ModelAccess, RegistryModel } from "./model-registry";

/** The one sentence every "Needs key" row carries; a list prints it once above the rows. */
export const NEEDS_KEY_REASON = "Connect this provider with your own API key in the Cloud tab.";

export type ChipTone = "primary" | "accent" | "warning" | "magenta" | "destructive" | "muted";

/** Icon names the page maps to its icon set (lucide-react names). The chip is understood without the icon. */
export type ChipIcon =
  | "hard-drive"
  | "cloud"
  | "badge-check"
  | "coins"
  | "circle-help"
  | "gauge"
  | "check-circle"
  | "key-round"
  | "download"
  | "timer"
  | "shield-alert"
  | "refresh-cw"
  | "lock"
  | "plug-zap"
  | "archive"
  | "arrow-up-circle"
  | "radio"
  | "ban";

export type ChipKind = "place" | "cost" | "fit" | "state";

export type ModelChip = {
  kind: ChipKind;
  /** The vocabulary word. Stable: tests and the page match on it. */
  label: string;
  /** Time or age to show after the label ("3 min", "cached 2d"). Empty when there is none. */
  detail: string;
  /** What to render: the label, then the detail when there is one. */
  text: string;
  tone: ChipTone;
  icon: ChipIcon;
  /** A plain sentence for the row's reason line and the chip's tooltip. Empty when nothing needs explaining. */
  reason: string;
};

const chip = (
  kind: ChipKind,
  label: string,
  tone: ChipTone,
  icon: ChipIcon,
  extra: { detail?: string; reason?: string } = {},
): ModelChip => {
  const detail = extra.detail ?? "";
  return {
    kind,
    label,
    detail,
    text: detail ? `${label} ${detail}` : label,
    tone,
    icon,
    reason: extra.reason ?? "",
  };
};

/* ------------------------------------------------------------------- place */

export function placeChip(
  place: "local" | "cloud",
  opts: { hostedBy?: string | undefined } = {},
): ModelChip {
  if (opts.hostedBy) {
    return chip("place", "Hosted by " + opts.hostedBy, "warning", "cloud", {
      reason: `Hosted by ${opts.hostedBy}. The text leaves this PC.`,
    });
  }
  return place === "local"
    ? chip("place", "This PC", "primary", "hard-drive", { reason: "Runs on this PC." })
    : chip("place", "Cloud", "magenta", "cloud", { reason: "Runs on the provider's servers." });
}

/* -------------------------------------------------------------------- cost */

/** A free proof older than this many days shows a warning tone. It is still free: only no proof is "Cost unknown". */
export const STALE_PROOF_DAYS = 3;

/** "today", "5h", "2d": how old a cached proof is, rounded the way a person reads it. */
export function cachedAgeLabel(ageMs: number): string {
  const ms = Math.max(0, Number.isFinite(ageMs) ? ageMs : 0);
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "today";
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function costChip(input: {
  access: ModelAccess | "local";
  /** The free proof is an older copy that the daily refresh has not replaced yet. */
  cached?: boolean | undefined;
  /** How old that copy is (milliseconds). */
  cachedAgeMs?: number | undefined;
}): ModelChip {
  if (input.access === "local") {
    return chip("cost", "Free", "accent", "badge-check", {
      reason: "A model on this PC costs nothing per answer.",
    });
  }
  if (input.access === "free") {
    if (input.cached) {
      const age = cachedAgeLabel(input.cachedAgeMs ?? 0);
      const days = (input.cachedAgeMs ?? 0) / 86_400_000;
      const stale = days >= STALE_PROOF_DAYS;
      return chip("cost", "Free", stale ? "warning" : "accent", "badge-check", {
        detail: `(cached ${age})`,
        reason: stale
          ? "Pricing info is cached and old. Refresh is due. It is still treated as free and never billed."
          : "Pricing info is a cached copy of the official proof. It refreshes every day.",
      });
    }
    return chip("cost", "Free", "accent", "badge-check", {
      reason: "Official pricing shows this model as free.",
    });
  }
  if (input.access === "paid") {
    return chip("cost", "Paid", "warning", "coins", {
      reason: "Paid models stay off until paid access is on.",
    });
  }
  return chip("cost", "Cost unknown", "muted", "circle-help", {
    reason:
      "No official proof of the price, so FRIDAY treats it as paid and keeps it off until paid access is on.",
  });
}

/* --------------------------------------------------------------------- fit */

export type FitKind = "fits" | "slow" | "wont-fit";

/** The fit chip a support level shows, or null when the level is Unknown (no chip beats a guess). */
export function fitFromSupport(level: SupportLevel): FitKind | null {
  switch (level) {
    case "Optimal":
    case "Supported":
      return "fits";
    case "Tight":
    case "CPU only":
      return "slow";
    case "Unsupported":
      return "wont-fit";
    default:
      return null;
  }
}

export function fitChip(
  fit: FitKind,
  opts: { needGb?: number | undefined; haveGb?: number | undefined } = {},
): ModelChip {
  const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;
  const sizes =
    typeof opts.needGb === "number" && typeof opts.haveGb === "number"
      ? `Needs about ${gb(opts.needGb)}, this PC has ${gb(opts.haveGb)} free.`
      : "";
  if (fit === "fits") {
    return chip("fit", "Fits", "accent", "gauge", {
      reason: sizes || "This PC has the memory this model needs.",
    });
  }
  if (fit === "slow") {
    return chip("fit", "May be slow", "warning", "gauge", {
      reason: `${sizes} It runs, but may be slow.`.trim(),
    });
  }
  return chip("fit", "Won't fit", "destructive", "gauge", {
    reason: `${sizes} You can still try it.`.trim(),
  });
}

/* ------------------------------------------------------------------- state */

export const MODEL_STATE_LABELS = [
  "Active",
  "Ready",
  "Needs key",
  "Not installed",
  "Downloading",
  "Cooling down",
  "Rate limited",
  "Quarantined",
  "Recovering",
  "Blocked",
  "Not wired yet",
  "Retiring",
  "Update available",
  "Allowed - waiting for paid access",
] as const;
export type ModelStateLabel = (typeof MODEL_STATE_LABELS)[number];

export type ModelStateInput = {
  /** The model answers chat now (it is the one in use). */
  active?: boolean;
  /** A local model is on this PC. Undefined for a cloud model. */
  installed?: boolean;
  /** A cloud model's provider has no usable key. */
  needsKey?: boolean;
  downloading?: boolean;
  /** The runner that serves this local model is stopped. */
  runnerStopped?: boolean;
  /** The model can answer right now (live and allowed). */
  ready?: boolean;
  coolingDown?: boolean;
  /** When the cooldown ends (epoch ms). */
  cooldownUntil?: number | undefined;
  /** The provider said "slow down": a short wait, not a fault of the model. */
  rateLimited?: boolean;
  /** Three provider errors in a row: skipped until a check passes. */
  quarantined?: boolean;
  /** A check after a failure is running or passed once. */
  recovering?: boolean;
  /** A firewall or kill switch refuses it. The sentence says which (privacy, billing, kill switch). */
  blockedReason?: string | null | undefined;
  /** False for a row the page lists but no backend runs yet. */
  wired?: boolean;
  /** The provider has said it retires this model; `successor` names the replacement. */
  retiring?: boolean;
  successor?: string | undefined;
  updateAvailable?: boolean;
  /** Picked in the cloud allowlist, but paid access is off, so it cannot answer yet. */
  allowedWaitingForPaid?: boolean;
  /** Clock for the cooldown text. Tests pass it; the page leaves it out. */
  now?: number | undefined;
};

/** "40 s", "3 min", "2 h": a short wait in words. */
export function waitLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 90) return `${Math.max(1, total)} s`;
  const minutes = Math.round(total / 60);
  if (minutes < 90) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}

/**
 * The one state chip of a row, by priority: what stops the model first, then what is in progress, then what is good.
 * A model is never "Ready" or "Active" while anything above says it cannot answer.
 */
export function stateChip(input: ModelStateInput): ModelChip {
  const now = input.now ?? Date.now();
  if (input.blockedReason) {
    return chip("state", "Blocked", "destructive", "ban", { reason: input.blockedReason });
  }
  if (input.quarantined) {
    return chip("state", "Quarantined", "destructive", "shield-alert", {
      reason: "Three provider errors in a row. FRIDAY skips it until a check passes.",
    });
  }
  if (input.rateLimited) {
    const wait = input.cooldownUntil ? waitLabel(input.cooldownUntil - now) : "";
    return chip("state", "Rate limited", "warning", "timer", {
      detail: wait,
      reason: "The provider asked FRIDAY to slow down. It is tried again soon.",
    });
  }
  if (input.coolingDown) {
    const wait = input.cooldownUntil ? waitLabel(input.cooldownUntil - now) : "";
    return chip("state", "Cooling down", "warning", "timer", {
      detail: wait,
      reason: "It failed a moment ago and is paused so the next model can answer.",
    });
  }
  if (input.recovering) {
    return chip("state", "Recovering", "warning", "refresh-cw", {
      reason: "A check after a failure is running. It joins the order again when it passes.",
    });
  }
  if (input.wired === false) {
    return chip("state", "Not wired yet", "muted", "plug-zap", {
      reason: "Listed so you can see it, but nothing in FRIDAY runs it yet.",
    });
  }
  if (input.needsKey) {
    return chip("state", "Needs key", "warning", "key-round", {
      reason: NEEDS_KEY_REASON,
    });
  }
  if (input.downloading) {
    return chip("state", "Downloading", "primary", "download", {
      reason: "The download is running. Open Activity to pause or cancel it.",
    });
  }
  if (input.installed === false) {
    return chip("state", "Not installed", "muted", "archive", {
      reason: "Not on this PC yet. Download it from the Local tab.",
    });
  }
  if (input.runnerStopped) {
    return chip("state", "Not installed", "muted", "archive", {
      reason: "The runner that serves it is stopped. Start it from the Local tab.",
    });
  }
  if (input.allowedWaitingForPaid) {
    return chip("state", "Allowed - waiting for paid access", "warning", "lock", {
      reason: "You allowed it, but paid access is off. Turn it on in the Limits tab.",
    });
  }
  if (input.retiring) {
    return chip("state", "Retiring", "warning", "archive", {
      reason: input.successor
        ? `The provider is retiring it. Switch to ${input.successor}.`
        : "The provider is retiring it.",
    });
  }
  if (input.updateAvailable) {
    return chip("state", "Update available", "warning", "arrow-up-circle", {
      reason: "A newer version is available. Update it from Installed models.",
    });
  }
  if (input.active) return chip("state", "Active", "accent", "radio", { reason: "Answering now." });
  if (input.ready === false) {
    return chip("state", "Blocked", "muted", "ban", { reason: "It cannot answer right now." });
  }
  return chip("state", "Ready", "accent", "check-circle", { reason: "Ready to answer." });
}

/* --------------------------------------------------------------------- row */

export type RowChips = {
  place: ModelChip;
  cost: ModelChip;
  fit: ModelChip | null;
  state: ModelChip;
  /** The one line under the row when it cannot answer, or an empty string when it can. */
  reasonLine: string;
  /** The row can answer now (state is Ready or Active). */
  usable: boolean;
};

const USABLE_STATES = new Set<string>(["Ready", "Active"]);

/** Every chip of one row, plus the reason line the row shows when it is not usable. */
export function rowChips(input: {
  place: "local" | "cloud";
  hostedBy?: string | undefined;
  access: ModelAccess | "local";
  cached?: boolean | undefined;
  cachedAgeMs?: number | undefined;
  fit?:
    { kind: FitKind; needGb?: number | undefined; haveGb?: number | undefined } | null | undefined;
  state: ModelStateInput;
}): RowChips {
  const state = stateChip(input.state);
  const usable = USABLE_STATES.has(state.label);
  return {
    place: placeChip(input.place, { hostedBy: input.hostedBy }),
    cost: costChip({
      access: input.access,
      cached: input.cached,
      cachedAgeMs: input.cachedAgeMs,
    }),
    fit: input.fit
      ? fitChip(input.fit.kind, { needGb: input.fit.needGb, haveGb: input.fit.haveGb })
      : null,
    state,
    reasonLine: usable ? "" : state.reason,
    usable,
  };
}

/**
 * The chips of a live registry row. The registry already carries the router's own verdict (`visibility`,
 * `disabledReason`, `coolingDown`, `healthCategory`, `eligible`), so this reads it and never re-decides.
 */
export function chipsForRegistryModel(
  model: RegistryModel,
  ctx: {
    /** The model is the one in use now. */
    active?: boolean;
    /** The owner allowed it in the cloud allowlist, and paid access is off. */
    allowedWaitingForPaid?: boolean;
    /** A key is missing for this model's provider. */
    needsKey?: boolean;
    fit?: { kind: FitKind; needGb?: number; haveGb?: number } | null;
    cached?: boolean;
    cachedAgeMs?: number;
    now?: number;
  } = {},
): RowChips {
  const local = model.type === "local";
  const category = model.healthCategory || "";
  const waitingForPaid =
    ctx.allowedWaitingForPaid === true ||
    (!local && model.access !== "free" && model.visibility === "hide");
  return rowChips({
    place: model.type,
    access: local ? "local" : model.access,
    cached: ctx.cached,
    cachedAgeMs: ctx.cachedAgeMs,
    fit: ctx.fit ?? null,
    state: {
      active: ctx.active === true,
      ...(local ? { installed: model.available } : {}),
      needsKey: ctx.needsKey ?? (!local && !model.available),
      ready: model.available && model.eligible,
      coolingDown: model.coolingDown && category !== "rate_limited" && category !== "daily_limit",
      ...(model.cooldownUntil ? { cooldownUntil: model.cooldownUntil } : {}),
      rateLimited: model.coolingDown && (category === "rate_limited" || category === "daily_limit"),
      allowedWaitingForPaid: waitingForPaid,
      blockedReason:
        category === "invalid_key" || category === "billing_required"
          ? model.reason || model.disabledReason || null
          : null,
      ...(ctx.now !== undefined ? { now: ctx.now } : {}),
    },
  });
}
