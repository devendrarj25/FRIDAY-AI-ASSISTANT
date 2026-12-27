/**
 * FRIDAY · what follows a cloud model a vendor shut down, and which free cloud model answers first.
 *
 * Data: config/cloud-models.json (the page reads the same file). Two rules:
 *  - The provider's live list wins. A stored pick is mapped only when no routable model carries its id any more, always
 *    inside the same provider, and never rewritten in the stored settings.
 *  - The order among free cloud models only moves them between the places they already hold. How a cloud model compares
 *    with one on this PC, and which models may be asked at all, stay with the router and the two firewalls.
 *
 * Pure: no I/O after the table is loaded.
 */
"use strict";

// The packaged app keeps config/ beside its archive, so the file is read through the one resolver, never by `require`.
const table = require("./resource-paths.cjs").readConfigJson("cloud-models.json", {
  retired: {},
  freeOrder: { models: [], quick: [], hard: [] },
}).value;

const lower = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

/** `claude-sonnet-4-20250514` is `claude-sonnet-4`: vendors date the same model. */
const undated = (id) => id.replace(/[-@](?:\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, "");

const nameOf = (model) =>
  lower(model?.providerModelId || model?.meta?.modelName || model?.options?.model).replace(
    /^models\//,
    "",
  );
const providerOf = (model) => lower(model?.providerId || model?.meta?.providerId);

/** The id that follows a retired one at the same provider, or null when it is not retired. */
function successorOf(provider, modelId) {
  const rows = table.retired[lower(provider)];
  if (!rows) return null;
  const id = lower(modelId);
  const hit =
    Object.keys(rows).find((old) => lower(old) === id) ||
    Object.keys(rows).find((old) => lower(old) === undated(id));
  return hit ? rows[hit] : null;
}

/** Every `[provider, id]` a stored pick may mean: `groq:llama-3.3-70b-versatile`, `groq/...`, or the bare vendor id. */
function meanings(pick) {
  const text = String(pick || "").trim();
  const out = [];
  const named = /^([a-z][a-z0-9-]*)[:/](.+)$/i.exec(text);
  if (named && table.retired[lower(named[1])]) out.push([lower(named[1]), named[2]]);
  for (const provider of Object.keys(table.retired)) out.push([provider, text]);
  return out;
}

/**
 * The model a stored pick means today: the pick itself while any routable model still carries it, else its successor
 * when that one is routable, else the pick unchanged (so the router says honestly that it is not there).
 */
function livePick(models, pick) {
  const id = lower(pick);
  if (!id) return pick;
  const list = (models || []).filter((model) => model && (model.type || model.kind) !== "local");
  if ((models || []).some((model) => lower(model?.id) === id || nameOf(model) === id)) return pick;
  for (const [provider, old] of meanings(pick)) {
    const next = successorOf(provider, old);
    if (!next) continue;
    const row = list.find(
      (model) => providerOf(model) === provider && nameOf(model) === lower(next),
    );
    if (row) return row.id;
  }
  return pick;
}

/** The last time Google's daily free limits started again: midnight in Pacific time. */
function lastDailyReset(now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(now))
      .map((part) => [part.type, Number(part.value)]),
  );
  return now - ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000;
}

const HARD_TASKS = new Set(["reasoning", "coding", "research", "vision"]);

/** A spoken turn needs the quick model whatever it asks, except to look at a picture; a typed hard one the strongest. */
function laneFor({ task = "chat", surface = null, qualityTarget = null } = {}) {
  if (qualityTarget === "fastest" || qualityTarget === "cheapest") return "quick";
  if (qualityTarget === "best-quality" && surface !== "voice") return "hard";
  if (surface === "voice" && task !== "vision") return "quick";
  return HARD_TASKS.has(task) ? "hard" : "quick";
}

const evidenceId = (model) => {
  const name = nameOf(model);
  const provider = providerOf(model);
  return (
    table.freeOrder.models.find(
      (row) => row.provider === provider && (row.id === name || row.id === undated(name)),
    )?.id || null
  );
};

/** The day's free requests of this model are used up: its provider said so after the last daily reset. */
const usedUpToday = (model, now) =>
  (model.healthCategory === "daily_limit" || model.healthCategory === "quota_exceeded") &&
  Number(model.lastFailureAt) >= lastDailyReset(now);

/** A model that failed minutes ago is not the first to be asked again. */
const JUST_FAILED_MS = 10 * 60_000;

/**
 * May a small test request go to this free model before a turn? Not when its whole day is a few requests: those are for
 * answers, and its official free evidence is enough to route on.
 */
function worthProbing(model) {
  const id = evidenceId(model);
  const row = id && table.freeOrder.models.find((item) => item.id === id);
  return !(row && row.perDay <= 50);
}

/**
 * The scored list with the proven-free cloud models put in their evidence order among the places they hold (scores alone
 * tie them and fall back to the name). A model that is cooling down keeps its place at the end; one whose day is used up
 * goes behind the others until the reset.
 */
function orderFreeCloud(ordered, options = {}) {
  const now = options.now || Date.now();
  const order = table.freeOrder[laneFor(options)];
  const places = [];
  (ordered || []).forEach((model, at) => {
    if (model.type === "local" || model.access !== "free" || model.coolingDown) return;
    places.push(at);
  });
  if (places.length < 2 || !places.some((at) => evidenceId(ordered[at]))) return ordered;
  // Best evidence first, then the free models nobody measured in the order they came, then what cannot answer now.
  const rank = (model) => {
    const id = evidenceId(model);
    if (!id) return order.length;
    const rests =
      usedUpToday(model, now) || now - Number(model.lastFailureAt || 0) < JUST_FAILED_MS;
    return order.indexOf(id) + (rests ? order.length + 1 : 0);
  };
  const sorted = places.map((at) => ordered[at]).sort((a, b) => rank(a) - rank(b));
  const out = [...ordered];
  places.forEach((at, i) => {
    out[at] = sorted[i];
  });
  return out;
}

/**
 * The kernel's `quality` of a cloud model for ordinary turns (kernel/router.py `rank_key`), 0 to 1: the quick order for
 * free Gemini models, nothing for the rest, so its own pick is the desktop's and never a name.
 */
function kernelQuality(provider, modelId) {
  const id = evidenceId({ providerId: provider, providerModelId: modelId });
  const at = id ? table.freeOrder.quick.indexOf(id) : -1;
  return at < 0 ? null : Number((1 - at / table.freeOrder.quick.length).toFixed(2));
}

module.exports = {
  successorOf,
  livePick,
  laneFor,
  orderFreeCloud,
  worthProbing,
  kernelQuality,
  lastDailyReset,
  TABLE: table,
};
