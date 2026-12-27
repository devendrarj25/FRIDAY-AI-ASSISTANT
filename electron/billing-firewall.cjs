/**
 * FRIDAY · billing firewall (main process, last line of defence).
 *
 * The model router decides *which* model should answer. This file decides
 * whether that request is allowed to leave the machine and cost money, and it
 * sits BELOW the router, at the provider-request boundary:
 *
 *   Agent / Task → Model Router → Provider Adapter → BILLING FIREWALL → API
 *
 * Nothing may bypass it: chat turns, agents, tools, plugins, workflows,
 * schedulers, background jobs and remote clients all reach a provider through
 * the same dispatch, so a single guard here covers every caller.
 *
 * Absolute rules encoded here:
 *   • a configured paid API key is NOT authorisation to spend;
 *   • automatic routing may never unlock paid inference by itself;
 *   • unknown billing status is only usable under free-first/manual routing;
 *   • the kill switch overrides everything.
 *
 * Pure logic — no Electron, no disk, no HTTP — so the app and the unit tests
 * exercise exactly the same decision.
 */

const billingPolicy = require("./billing-policy.cjs");
const modelAccess = require("./model-access.cjs");
const localEngines = require("./local-engines.cjs");

/** The kinds that may be local. A kind alone never makes a request free: the endpoint decides. */
const LOCAL_KINDS = new Set(localEngines.LOCAL_KINDS);

/**
 * The billing class of one concrete request.
 * "free"    — verified free: local, or a provider/model explicitly known free.
 * "paid"    — known to bill.
 * "unknown" — unverified. Eligible only in free-first/manual routing.
 *
 * A raw inventory spec (health probe, kernel payload) often has no `access`
 * stamp yet. The model router still knows that provider, so we ask it rather
 * than treating a pasted Gemini/Groq key as unknown-cost and blocking it
 * until the owner unlocks paid spend.
 */
function billingClass(model) {
  if (!model || typeof model !== "object") return "unknown";
  if (modelAccess.isLocalModel(model)) return "free";
  // Local inference costs nothing, but only when the endpoint is local too: a remote row that
  // merely claims a local kind must prove it is free like any other (isLocalModel above).
  const record =
    (model.accessRecord && typeof model.accessRecord === "object" && model.accessRecord) ||
    (model.meta?.accessRecord &&
      typeof model.meta.accessRecord === "object" &&
      model.meta.accessRecord) ||
    (model.access && typeof model.access === "object" && model.access.billingMode
      ? model.access
      : null);
  if (record) {
    if (record.eligibility === "EXHAUSTED" || record.eligibility === "NOT_ELIGIBLE") {
      return record.billingMode === "PAID" ? "paid" : "unknown";
    }
    if (record.failureReason === "pricing_stale" || record.evidence?.stale === true) {
      return "unknown";
    }
    const coarse = modelAccess.coarseAccess(record);
    if (coarse === "free" || coarse === "paid" || coarse === "unknown") return coarse;
  }
  const access = String(typeof model.access === "string" ? model.access : "").toLowerCase();
  if (access === "free" || access === "paid" || access === "unknown") return access;
  return modelAccess.classifyAccess(model);
}

/** Is this request known to be safely free? Unknown remains unverified. */
const isBillable = (model) => billingClass(model) !== "free";

/**
 * The one decision every provider request must pass.
 *
 * @param {object} options
 *  - model:        the resolved model spec about to be dispatched
 *  - billing:      the stored billing record (any shape; normalised here)
 *  - explicitPaid: the OWNER picked this paid model for this request
 *  - policy:       the effective usage policy the router ran with
 *  - budget:       the verdict on the owner's spending cap (model-router budgetDecision), or null
 *  - now:          clock injection for tests
 * @returns {{allowed: boolean, billingClass: string, reason: string, requiresApproval: boolean}}
 */
function guardProviderRequest(options = {}) {
  const {
    model = null,
    billing = null,
    explicitPaid = false,
    policy = null,
    budget = null,
    now = Date.now(),
  } = options;

  const klass = billingClass(model);
  // Paid-only is the invert of free-only: free and unverified models are
  // excluded before the usual unlock path. Paid models still need paidAccess
  // / autoPaidUsage / explicit pick and still honour the kill switch.
  if (policy === "paid-only" && klass !== "paid") {
    return {
      allowed: false,
      billingClass: klass,
      requiresApproval: false,
      reason: "the current cost mode is paid-only — free and unverified models are excluded",
    };
  }
  if (klass === "free") {
    return {
      allowed: true,
      billingClass: "free",
      requiresApproval: false,
      reason: "official free evidence or local — no spending possible",
    };
  }

  // Unknown-cost, exhausted credits, and paid models all need owner
  // authorisation. An API key alone is not consent, and free-only never
  // falls through to a paid call.
  const record = accessRecordOf(model);
  const unlocked = billingPolicy.paidUnlocked(billing, now);
  if (!unlocked.allowed) {
    const copy = blockCopy(klass, record, unlocked.reason);
    return {
      allowed: false,
      billingClass: klass,
      requiresApproval: true,
      blockKind: copy.blockKind,
      reason: copy.reason,
    };
  }

  const state = billingPolicy.normaliseBilling(billing);
  // Paid access is unlocked, but automatic routing still may not spend on its
  // own: without AUTO_PAID_USAGE only a model the owner picked may bill.
  if (!explicitPaid && !state.autoPaidUsage) {
    return {
      allowed: false,
      billingClass: klass,
      requiresApproval: true,
      reason: "automatic paid usage is off — pick this model yourself to allow it to bill",
    };
  }
  // A free-only policy is a hard floor even when paid access is unlocked.
  if (policy === "free-only") {
    return {
      allowed: false,
      billingClass: klass,
      requiresApproval: true,
      reason: "the current cost mode is free-only — paid models are excluded",
    };
  }

  const capped = budgetBlock(budget, modelAccess.usdPerMillion(model, now));
  if (capped) {
    return {
      allowed: false,
      billingClass: klass,
      requiresApproval: true,
      blockKind: "budget",
      reason: capped,
    };
  }

  return {
    allowed: true,
    billingClass: klass,
    requiresApproval: false,
    reason: explicitPaid ? "owner selected this paid model" : unlocked.reason,
  };
}

const NO_PRICE_UNDER_CAP =
  "a spending cap is set and FRIDAY cannot read what this costs, so it could not be counted. " +
  "Pick a model with a published price, or take the cap off in Models > Limits";

/** Why the owner's spending cap stops a paid call, or null. A cost nobody can read is refused, never taken as 0. */
function budgetBlock(budget, price) {
  if (budget?.configured !== true) return null;
  if (budget.allows === false) {
    return `${budget.reason}. Free and local models still answer; the cap is in Models > Limits`;
  }
  return price ? null : NO_PRICE_UNDER_CAP;
}

/** The words of a voice lane the cap closed, or "" when something else keeps paid speech off. Never throws. */
function capReason(read) {
  try {
    const reason = String(read?.() || "");
    return /\bcap\b/.test(reason) ? reason : "";
  } catch {
    return "";
  }
}

function accessRecordOf(model) {
  const direct = model?.accessRecord || model?.meta?.accessRecord;
  if (direct && typeof direct === "object" && direct.billingMode) return direct;
  try {
    return modelAccess.accessOf(model);
  } catch {
    return null;
  }
}

/**
 * Four owner-facing blocks. A stale snapshot is not a paid bill.
 * A free quota end is not a paid bill. Unknown stays unverified.
 */
function blockCopy(klass, record, paidReason) {
  const stale = record?.failureReason === "pricing_stale" || record?.evidence?.stale === true;
  const freeMode =
    record &&
    modelAccess &&
    ["ZERO_COST", "FREE_QUOTA", "FREE_CREDIT"].includes(record.billingMode);
  if (stale) {
    return {
      blockKind: "unverified",
      reason:
        "pricing info is stale, refresh now. Blocked: unverified, tap to mark free or refresh.",
    };
  }
  if (record?.eligibility === "EXHAUSTED" && record?.billingMode !== "PAID") {
    return {
      blockKind: "quota",
      reason: "free quota ended. Wait, or switch to another free model.",
    };
  }
  if (
    (record?.eligibility === "RATE_LIMITED" || record?.failureReason === "rate_limited") &&
    freeMode
  ) {
    return {
      blockKind: "quota",
      reason: "Wait, or switch to another free model. This is a rate limit, not a billing error.",
    };
  }
  if (klass === "unknown") {
    return {
      blockKind: "unverified",
      reason: "blocked: unverified, tap to mark free or refresh",
    };
  }
  return { blockKind: "paid", reason: `blocked: paid. ${paidReason}` };
}

/** Short line for logs and for the message the owner sees when blocked. */
function describeBlock(decision, model) {
  const label = model?.label || model?.id || "this model";
  return `${label} was blocked by FRIDAY's billing firewall: ${decision.reason}.`;
}

module.exports = {
  LOCAL_KINDS,
  billingClass,
  isBillable,
  blockCopy,
  budgetBlock,
  capReason,
  guardProviderRequest,
  describeBlock,
};
