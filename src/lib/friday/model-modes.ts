/**
 * FRIDAY · model selection modes (renderer registry).
 *
 * One place that names every way the owner can choose a model, says what each one needs, who reads it, whether it
 * is really wired, and what the router will do with it. The Models page, the chat dock menu and Settings > AI all
 * draw from this list, so a mode is never described two ways.
 *
 * The router (electron/model-router.cjs) stays the authority. This file adds no second router: `resolveSelection`
 * is a pure PREVIEW of what the router does for a mode (the dry-run text), `validateSelection` says what the mode is
 * still missing, and the `apply*` functions write the stored values the router already reads (route mode, picks,
 * strategy, quality target, manual fallback). Both firewalls (privacy: SENSITIVE never goes to a cloud model; billing:
 * paid and unknown-cost models stay hidden until paid access is on) are applied AFTER the mode and are never
 * bypassed by Manual or Multi.
 */
import {
  choiceOf,
  modelRegistry,
  type ManualFallback,
  type ModelAccess,
  type QualityTarget,
  type RouteMode,
  type RegistryState,
  type RouteStrategy,
  type UsagePolicy,
} from "./model-registry";
import {
  DEFAULT_MANUAL_FALLBACK,
  MANUAL_FALLBACKS,
  ROUTE_MODES,
  ROUTE_STRATEGIES,
  normaliseManualFallback,
  normaliseRouteMode,
  normaliseStrategy,
  shapeForStrategy,
  type RouteShape,
} from "./model-routing-contract";

/* --------------------------------------------------------------- vocabulary */

/** What a mode asks the owner to choose. */
export type ModeNeeds = "nothing" | "one-model" | "model-set";

/** What the router does with the owner's picks in a mode. */
export type PickUse =
  /** Picks are cleared: FRIDAY chooses. */
  | "none"
  /** The pick is the only model asked first; a fallback policy says what may follow it. */
  | "pin"
  /** Picks narrow the pool of this place (This PC or Cloud) when there are any. */
  | "restrict"
  /** Picks are the whole pool. */
  | "pool";

/** The surface a turn belongs to. Voice and chat share one registry; voice ranks for speed and never waits for a panel. */
export type Surface = "chat" | "voice";

export const MANUAL_FALLBACK_LABELS: Record<ManualFallback, string> = {
  "fail-closed": "Picked model only",
  "local-fallback": "Then a model on this PC",
  "fallback-allowed": "Then any allowed model",
};

export const MANUAL_FALLBACK_HINTS: Record<ManualFallback, string> = {
  "fail-closed": "If the picked model cannot answer, FRIDAY says so and tries nothing else.",
  "local-fallback":
    "If the picked model cannot answer, a ready model on this PC may. Nothing goes to the cloud for it.",
  "fallback-allowed":
    "If the picked model cannot answer, the next model Auto would choose may. Privacy and billing rules still apply.",
};

export { DEFAULT_MANUAL_FALLBACK, MANUAL_FALLBACKS };

/* ------------------------------------------------------------- strategies */

export type StrategyCapability = {
  id: RouteStrategy;
  label: string;
  /** One plain line: what runs, and in what order. */
  description: string;
  /** How the legs run (null = the task policy decides). */
  shape: RouteShape | null;
  /** The fewest models the strategy needs to do what it says. */
  minModels: number;
  /** The most that may run at the same time (the router never starts more than 3 together). */
  maxTogether: number;
  /**
   * True only when a backend really runs it: the route executor (race, hedge, cascade, ensemble) or the
   * collaboration path (critic, verifier, judge, pipeline). A strategy with no backend says so instead of pretending.
   */
  wired: boolean;
  wiredNote: string | null;
  /** What a spoken turn does with it: the same shape, a hedge (a spoken turn never waits for a panel), or nothing. */
  voice: "same" | "hedge" | "single";
  /** Runs more than one model for one answer (every extra model is a real extra request). */
  fansOut: boolean;
};

const ROLE_NOTE =
  "Runs as separate steps on the picked models (two or three). A spoken turn answers with the first model instead.";

export const STRATEGY_CAPABILITIES: Record<RouteStrategy, StrategyCapability> = {
  auto: {
    id: "auto",
    label: "Auto",
    description: "FRIDAY picks the shape for the task.",
    shape: null,
    minModels: 1,
    maxTogether: 1,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: false,
  },
  single: {
    id: "single",
    label: "Single",
    description: "One model answers.",
    shape: "single",
    minModels: 1,
    maxTogether: 1,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: false,
  },
  fallback: {
    id: "fallback",
    label: "Fallback",
    description: "The best model answers; the next one steps in if it fails.",
    shape: "fallback",
    minModels: 2,
    maxTogether: 1,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: false,
  },
  parallel: {
    id: "parallel",
    label: "Parallel",
    description:
      "Picked models answer together; the first good answer streams and the others are kept.",
    shape: "ensemble",
    minModels: 2,
    maxTogether: 3,
    wired: true,
    wiredNote: "A spoken turn uses a hedge instead.",
    voice: "hedge",
    fansOut: true,
  },
  race: {
    id: "race",
    label: "Race",
    description: "Picked models start together and the first good answer wins.",
    shape: "race",
    minModels: 2,
    maxTogether: 3,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: true,
  },
  hedge: {
    id: "hedge",
    label: "Hedge",
    description: "A backup starts only if the first model is slow to begin.",
    shape: "hedge",
    minModels: 2,
    maxTogether: 2,
    wired: true,
    wiredNote: "A backup never starts a cold model load.",
    voice: "same",
    fansOut: false,
  },
  cascade: {
    id: "cascade",
    label: "Cascade",
    description:
      "A quick model on this PC first, a stronger or cloud one if the answer is weak or slow.",
    shape: "cascade-up",
    minModels: 2,
    maxTogether: 1,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: false,
  },
  "cascade-down": {
    id: "cascade-down",
    label: "Cascade down",
    description: "Cloud first, a model on this PC if the cloud is slow, offline or fails.",
    shape: "cascade-down",
    minModels: 2,
    maxTogether: 1,
    wired: true,
    wiredNote: null,
    voice: "same",
    fansOut: false,
  },
  pipeline: {
    id: "pipeline",
    label: "Pipeline",
    description: "One model drafts, the next refines.",
    shape: "ensemble",
    minModels: 2,
    maxTogether: 3,
    wired: true,
    wiredNote: ROLE_NOTE,
    voice: "single",
    fansOut: true,
  },
  "primary-critic": {
    id: "primary-critic",
    label: "Critic",
    description: "One model answers, another reviews it.",
    shape: "ensemble",
    minModels: 2,
    maxTogether: 2,
    wired: true,
    wiredNote: ROLE_NOTE,
    voice: "single",
    fansOut: true,
  },
  "primary-verifier": {
    id: "primary-verifier",
    label: "Verifier",
    description: "One model answers, another verifies it.",
    shape: "ensemble",
    minModels: 2,
    maxTogether: 2,
    wired: true,
    wiredNote: ROLE_NOTE,
    voice: "single",
    fansOut: true,
  },
  "candidate-judge": {
    id: "candidate-judge",
    label: "Judge",
    description: "Several answer, one model judges.",
    shape: "ensemble",
    minModels: 3,
    maxTogether: 3,
    wired: true,
    wiredNote: ROLE_NOTE,
    voice: "single",
    fansOut: true,
  },
};

/** The strategies that run as separate role steps on the picked models (the collaboration path). */
export const ROLE_STRATEGIES: ReadonlySet<RouteStrategy> = new Set([
  "pipeline",
  "primary-critic",
  "primary-verifier",
  "candidate-judge",
]);

export function strategyCapability(strategy: unknown): StrategyCapability {
  return STRATEGY_CAPABILITIES[normaliseStrategy(strategy)];
}

/**
 * The older "Local answer strategy" choices, each tied to the route strategy that really runs it. `majority` has a
 * pure combiner in the router but no executor yet, so it is marked not wired and the UI says "not wired yet".
 */
export type LocalAnswerStrategy = "show-all" | "first-good" | "majority" | "judged";

export const LOCAL_ANSWER_CAPABILITIES: Record<
  LocalAnswerStrategy,
  { label: string; strategy: RouteStrategy | null; wired: boolean; note: string }
> = {
  "show-all": {
    label: "Show all answers",
    strategy: "parallel",
    wired: true,
    note: "Models answer together; the first good one streams and the others are kept as alternatives.",
  },
  "first-good": {
    label: "First good answer",
    strategy: "race",
    wired: true,
    note: "Models start together; the first good answer wins and the rest stop.",
  },
  majority: {
    label: "Majority vote",
    strategy: null,
    wired: false,
    note: "Not wired yet: no executor compares the answers. Pick Judge or Parallel instead.",
  },
  judged: {
    label: "Judged",
    strategy: "candidate-judge",
    wired: true,
    note: "Several models answer and one picked model judges. The judge does not choose a provider.",
  },
};

/** The route strategy a Local answer choice runs as, or null when nothing runs it. */
export function strategyForLocalAnswer(choice: LocalAnswerStrategy): RouteStrategy | null {
  return LOCAL_ANSWER_CAPABILITIES[choice]?.strategy ?? null;
}

/** The Local answer choice a stored route strategy shows as, or null when none matches. */
export function localAnswerForStrategy(strategy: RouteStrategy): LocalAnswerStrategy | null {
  const hit = (Object.keys(LOCAL_ANSWER_CAPABILITIES) as LocalAnswerStrategy[]).find(
    (key) => LOCAL_ANSWER_CAPABILITIES[key].strategy === strategy,
  );
  return hit ?? null;
}

/* ------------------------------------------------------------- input shapes */

/** The part of a live registry row the preview reads. A `RegistryModel` satisfies it. */
export type ModeModel = {
  id: string;
  label: string;
  choiceLabel?: string | undefined;
  type: "local" | "cloud";
  access?: ModelAccess | undefined;
  available: boolean;
  eligible?: boolean | undefined;
  coolingDown?: boolean | undefined;
  resident?: boolean | undefined;
  priority?: number | undefined;
  visibility?: "show" | "disabled" | "hide" | undefined;
};

export type ModeContext = {
  mode: RouteMode;
  /** The owner's picks (registry row ids). */
  picks: readonly string[];
  strategy: RouteStrategy;
  manualFallback: ManualFallback;
  qualityTarget: QualityTarget;
  policy?: UsagePolicy | undefined;
  surface?: Surface | undefined;
  models: readonly ModeModel[];
  /** Paid access, the billing firewall and the budget all allow a paid model right now. */
  paidOpen?: boolean | undefined;
  /** The PC has no route to the internet: cloud is removed, never switched to silently. */
  offline?: boolean | undefined;
  /** Model ids to lead with, best first (the job assignment: for a spoken turn the Fast job, then Brain). */
  lead?: readonly string[] | undefined;
  /** Settings > AI > multi-model collaboration. Off keeps the role strategies from running. */
  collaborationEnabled?: boolean | undefined;
};

export type ModeValidation = {
  /** The mode has what it needs. A warning never makes this false. */
  ok: boolean;
  /** What is still missing (the mode cannot do what it says). */
  problems: string[];
  /** Worth knowing, not blocking. */
  warnings: string[];
};

export type ModeStep = {
  id: string;
  label: string;
  place: "This PC" | "Cloud";
  /** What this model is for in the plan: answers, backs up, runs together, judges. */
  role: string;
  /** Why it is in the list. */
  why: string;
};

export type ModeResolution = {
  mode: RouteMode;
  surface: Surface;
  /** One line: what will happen. */
  headline: string;
  /** The dry-run text: every line says what the router does, ending with the firewall rule. */
  lines: string[];
  /** The models the router would try, best first. A preview: health and the firewalls decide at send time. */
  order: ModeStep[];
  /** How the legs run (null when nothing can answer). */
  shape: RouteShape | null;
  /** Several models run for one answer. */
  fansOut: boolean;
  /** What may follow a model that cannot answer. */
  fallback: "none" | "this-pc" | "any-allowed" | "automatic";
  /** A cloud model may answer this turn (before the privacy firewall reads the text). */
  cloudMayAnswer: boolean;
  /** Models left out, with the plain reason. */
  skipped: Array<{ id: string; label: string; reason: string }>;
  /** Why nothing could answer, or what the mode is missing. Empty when it can. */
  problems: string[];
  /** Something can answer. */
  ok: boolean;
  /** The strategy has a backend (false = the UI says "not wired yet"). */
  wired: boolean;
  wiredNote: string | null;
};

export type SelectionModeSpec = {
  id: RouteMode;
  label: string;
  /** Chip text: two or three words. */
  short: string;
  /** One line under the control. */
  description: string;
  needs: ModeNeeds;
  /** How many picks the mode takes (max null = no limit). */
  picks: { min: number; max: number | null; use: PickUse };
  /** Where the choice lives and who reads it, so a control never writes a value nothing reads. */
  readBy: {
    storeKeys: readonly string[];
    router: string;
    surfaces: readonly Surface[];
  };
  validate: (ctx: ModeContext) => ModeValidation;
  resolve: (ctx: ModeContext) => ModeResolution;
};

/* ---------------------------------------------------------------- the pool */

const nameOf = (model: ModeModel): string => model.choiceLabel || model.label || model.id;
const placeOf = (model: ModeModel): "This PC" | "Cloud" =>
  model.type === "local" ? "This PC" : "Cloud";
const byPriority = (a: ModeModel, b: ModeModel) => (b.priority ?? 0) - (a.priority ?? 0);

type Pool = {
  ready: ModeModel[];
  skipped: Array<{ id: string; label: string; reason: string }>;
};

/** Which live rows may be tried at all: ready, not cooling, and (cloud) not waiting for paid access. */
function readyPool(ctx: ModeContext): Pool {
  const ready: ModeModel[] = [];
  const skipped: Pool["skipped"] = [];
  for (const model of ctx.models) {
    if (model.visibility === "hide") continue;
    if (!model.available) {
      if (ctx.picks.includes(model.id)) {
        skipped.push({ id: model.id, label: nameOf(model), reason: "not ready" });
      }
      continue;
    }
    if (model.coolingDown) {
      skipped.push({ id: model.id, label: nameOf(model), reason: "cooling down" });
      continue;
    }
    if (model.type === "cloud") {
      if (ctx.offline) {
        skipped.push({ id: model.id, label: nameOf(model), reason: "offline: cloud is removed" });
        continue;
      }
      if (model.access !== "free" && ctx.paidOpen !== true) {
        skipped.push({
          id: model.id,
          label: nameOf(model),
          reason:
            model.access === "paid"
              ? "waits for paid access"
              : "cost is unknown, waits for paid access",
        });
        continue;
      }
      if (model.eligible === false) {
        skipped.push({ id: model.id, label: nameOf(model), reason: "not allowed by the rules" });
        continue;
      }
    } else if (model.eligible === false) {
      skipped.push({ id: model.id, label: nameOf(model), reason: "not allowed by the rules" });
      continue;
    }
    ready.push(model);
  }
  return { ready, skipped };
}

/** The Auto order: leads first, then models on this PC (loaded first), then free cloud, then paid when open. */
function autoOrder(
  pool: ModeModel[],
  ctx: ModeContext,
  opts: { localFirst: boolean },
): ModeModel[] {
  const lead = (ctx.lead ?? [])
    .map((id) => pool.find((m) => m.id === id))
    .filter(Boolean) as ModeModel[];
  const rest = pool.filter((m) => !lead.includes(m));
  const local = rest
    .filter((m) => m.type === "local")
    .sort((a, b) => Number(b.resident === true) - Number(a.resident === true) || byPriority(a, b));
  const free = rest.filter((m) => m.type === "cloud" && m.access === "free").sort(byPriority);
  const paid = rest.filter((m) => m.type === "cloud" && m.access !== "free").sort(byPriority);
  // Auto leads with a loaded model on this PC; with none loaded it leads with free cloud. Hybrid always leads local.
  const localLoaded = local.some((m) => m.resident === true);
  const localAhead = opts.localFirst || localLoaded || free.length === 0;
  return [...lead, ...(localAhead ? [...local, ...free] : [...free, ...local]), ...paid];
}

const step = (model: ModeModel, role: string, why: string): ModeStep => ({
  id: model.id,
  label: nameOf(model),
  place: placeOf(model),
  role,
  why,
});

const FIREWALL_LINE =
  "Privacy and billing rules apply after this: SENSITIVE text never goes to a cloud model, and paid or unknown-cost models stay off until paid access is on.";

/* -------------------------------------------------------------- the shape */

/**
 * How the legs run for this mode and strategy, mirroring `executionPlan` in electron/model-router.cjs:
 * an explicit strategy wins, then the mode (hybrid cascades up, Multi races, a single pin is single), then the task
 * policy (a full spoken answer hedges, everything else walks one after another).
 */
function shapeFor(ctx: ModeContext, legs: number): { shape: RouteShape; degraded: string | null } {
  const surface = ctx.surface ?? "chat";
  const asked = shapeForStrategy(ctx.strategy);
  let shape: RouteShape | null = asked;
  if (!shape) {
    if (ctx.mode === "hybrid") shape = "cascade-up";
    else if (ctx.mode === "multi" && legs >= 2) shape = "race";
    else if (ctx.mode === "manual" && ctx.picks.length === 1) shape = "single";
    else shape = surface === "voice" ? "hedge" : "fallback";
  }
  let degraded: string | null = null;
  if (surface === "voice" && shape === "ensemble") {
    shape = "hedge";
    degraded = "A spoken turn does not wait for several models, so it hedges instead.";
  }
  if (legs < 2 && (shape === "race" || shape === "hedge" || shape === "ensemble")) {
    shape = "fallback";
    degraded = degraded ?? "Only one model is ready, so it answers alone.";
  }
  if (legs < 2 && (shape === "cascade-up" || shape === "cascade-down")) {
    shape = "fallback";
    degraded = degraded ?? "A cascade needs two models; only one is ready.";
  }
  return { shape, degraded };
}

const SHAPE_LINE: Record<RouteShape, string> = {
  single: "One model answers.",
  fallback: "The first model answers; the next steps in only if it fails.",
  "cascade-up":
    "A model on this PC answers first; a cloud model steps in if it fails, is slow, or (when asked) the answer is weak.",
  "cascade-down":
    "A cloud model answers first; a model on this PC steps in if it fails, is slow, or you are offline.",
  hedge: "The first model answers; a backup starts only if the first is slow to begin.",
  race: "The models start together and the first good answer wins; the others stop.",
  ensemble: "The models answer together; the first good answer streams and the others are kept.",
};

/* ------------------------------------------------------------ the six modes */

const READ_BY_MODE = ["friday.models.route-mode.v1"] as const;

const withCommon = (ctx: ModeContext): { pool: Pool; surface: Surface } => ({
  pool: readyPool(ctx),
  surface: ctx.surface ?? "chat",
});

function finish(
  ctx: ModeContext,
  base: {
    headline: string;
    lines: string[];
    order: ModeStep[];
    legs: number;
    fallback: ModeResolution["fallback"];
    skipped: Pool["skipped"];
    problems: string[];
  },
): ModeResolution {
  const surface = ctx.surface ?? "chat";
  const cap = strategyCapability(ctx.strategy);
  const ok = base.order.length > 0 && base.problems.length === 0;
  const { shape, degraded } = base.order.length
    ? shapeFor(ctx, base.legs)
    : { shape: null, degraded: null };
  const lines = [...base.lines];
  if (shape) lines.push(SHAPE_LINE[shape]);
  if (degraded) lines.push(degraded);
  if (surface === "voice") {
    lines.push(
      "A spoken turn leads with the Fast job, then Brain, and ranks for speed. Chat and voice share this mode.",
    );
  }
  const rolesOff =
    ROLE_STRATEGIES.has(ctx.strategy) && ctx.collaborationEnabled === false && surface === "chat";
  if (rolesOff) {
    lines.push("Multi-model collaboration is off in Settings > AI, so one model answers.");
  }
  lines.push(FIREWALL_LINE);
  const cloudMayAnswer =
    ctx.offline !== true &&
    ctx.mode !== "local-only" &&
    base.order.some((s) => s.place === "Cloud");
  return {
    mode: ctx.mode,
    surface,
    headline: base.headline,
    lines,
    order: base.order,
    shape,
    fansOut:
      Boolean(shape) && (shape === "race" || shape === "ensemble") && base.legs >= 2 && !rolesOff,
    fallback: base.fallback,
    cloudMayAnswer,
    skipped: base.skipped,
    problems: base.problems,
    ok,
    wired: cap.wired,
    wiredNote: cap.wiredNote,
  };
}

const noModel = (what: string) =>
  `${what} Open Models > Local to get one, or connect a provider in Cloud.`;

const AUTO: SelectionModeSpec = {
  id: "auto",
  label: "Auto",
  short: "Auto",
  description: "FRIDAY picks the model for each turn. Free and on this PC first.",
  needs: "nothing",
  picks: { min: 0, max: 0, use: "none" },
  readBy: {
    storeKeys: [
      ...READ_BY_MODE,
      "friday.models.quality-target.v1",
      "friday.models.route-strategy.v1",
    ],
    router: "electron/model-router.cjs prepareRoute + routeRequest (decideLane)",
    surfaces: ["chat", "voice"],
  },
  validate(ctx) {
    const { pool } = withCommon(ctx);
    const problems = pool.ready.length ? [] : ["No model is ready yet."];
    const warnings = ctx.picks.length
      ? [
          "Your picks lead the list, so this is not fully automatic. Clear them to hand the choice back.",
        ]
      : [];
    return { ok: problems.length === 0, problems, warnings };
  },
  resolve(ctx) {
    const { pool } = withCommon(ctx);
    const picked = ctx.picks
      .map((id) => pool.ready.find((m) => m.id === id))
      .filter(Boolean) as ModeModel[];
    const ordered = autoOrder(
      pool.ready,
      { ...ctx, lead: [...picked.map((m) => m.id), ...(ctx.lead ?? [])] },
      { localFirst: false },
    );
    const order = ordered
      .slice(0, 4)
      .map((m, i) =>
        step(
          m,
          i === 0 ? "answers first" : "backs up",
          picked.includes(m)
            ? "you picked it"
            : m.type === "local"
              ? m.resident
                ? "on this PC and already loaded"
                : "on this PC"
              : m.access === "free"
                ? "free cloud"
                : "paid, allowed",
        ),
      );
    return finish(ctx, {
      headline: order.length
        ? `Auto: ${order[0]!.label} answers first (${order[0]!.place}).`
        : "Auto: nothing is ready to answer yet.",
      lines: [
        "FRIDAY scores the ready models for this turn: loaded models on this PC first, then free cloud, then paid only when paid access is on.",
        `The quality target (${ctx.qualityTarget}) only adjusts that score.`,
      ],
      order,
      legs: order.length,
      fallback: "automatic",
      skipped: pool.skipped,
      problems: order.length ? [] : ["No model is ready yet."],
    });
  },
};

const MANUAL: SelectionModeSpec = {
  id: "manual",
  label: "Manual",
  short: "One pinned model",
  description:
    "You pin one model. It answers every turn; a fallback policy says what may follow it.",
  needs: "one-model",
  picks: { min: 1, max: 1, use: "pin" },
  readBy: {
    storeKeys: [...READ_BY_MODE, "friday.models.selection.v1", "friday.models.manual-fallback.v1"],
    router: "electron/model-router.cjs prepareRoute (owner pool, manualFallback)",
    surfaces: ["chat", "voice"],
  },
  validate(ctx) {
    const problems: string[] = [];
    const warnings: string[] = [];
    if (ctx.picks.length === 0) problems.push("Pick the one model that should answer.");
    if (ctx.picks.length > 1) warnings.push("Manual uses one model; only the first pick answers.");
    const pin = ctx.picks[0] ? ctx.models.find((m) => m.id === ctx.picks[0]) : undefined;
    if (ctx.picks[0] && (!pin || !pin.available)) {
      problems.push("The pinned model is not ready right now.");
    }
    return { ok: problems.length === 0, problems, warnings };
  },
  resolve(ctx) {
    const { pool } = withCommon(ctx);
    const pinId = ctx.picks[0];
    const pin = pinId ? pool.ready.find((m) => m.id === pinId) : undefined;
    const problems: string[] = [];
    if (!pinId) problems.push("No model is pinned. Pick one.");
    else if (!pin) {
      const why = pool.skipped.find((s) => s.id === pinId)?.reason ?? "not ready";
      problems.push(`The pinned model is ${why}.`);
    }
    const order: ModeStep[] = [];
    if (pin) order.push(step(pin, "answers", "you pinned it"));
    let fallbackNote: string;
    if (ctx.manualFallback === "fail-closed") {
      fallbackNote = pin
        ? "If it cannot answer, FRIDAY says so and tries nothing else."
        : "With no fallback, FRIDAY says it cannot answer.";
    } else {
      const rest = pool.ready.filter((m) => m !== pin);
      const next =
        ctx.manualFallback === "local-fallback"
          ? autoOrder(
              rest.filter((m) => m.type === "local"),
              ctx,
              { localFirst: true },
            )
          : autoOrder(rest, ctx, { localFirst: false });
      for (const model of next.slice(0, 3)) {
        order.push(
          step(
            model,
            "only if the pin fails",
            ctx.manualFallback === "local-fallback" ? "ready on this PC" : "allowed by the rules",
          ),
        );
      }
      fallbackNote =
        ctx.manualFallback === "local-fallback"
          ? "If it cannot answer, a ready model on this PC may. Nothing goes to the cloud for it."
          : "If it cannot answer, the next allowed model may answer.";
      if (!next.length) fallbackNote += " None is ready, so there is nothing to fall back to.";
    }
    return finish(ctx, {
      headline: pin
        ? `Manual: ${nameOf(pin)} (${placeOf(pin)}) answers.`
        : pinId
          ? "Manual: the pinned model cannot answer right now."
          : "Manual: no model is pinned yet.",
      lines: [
        "Your pin is tried first and the router does not reorder it.",
        `${MANUAL_FALLBACK_LABELS[ctx.manualFallback]}. ${fallbackNote}`,
      ],
      order,
      legs: order.length,
      fallback:
        ctx.manualFallback === "fail-closed"
          ? "none"
          : ctx.manualFallback === "local-fallback"
            ? "this-pc"
            : "any-allowed",
      skipped: pool.skipped,
      problems,
    });
  },
};

const HYBRID: SelectionModeSpec = {
  id: "hybrid",
  label: "Hybrid",
  short: "This PC, then cloud",
  description: "A model on this PC answers first. Cloud steps in only when none on this PC can.",
  needs: "nothing",
  picks: { min: 0, max: 0, use: "none" },
  readBy: {
    storeKeys: [...READ_BY_MODE, "friday.models.quality-target.v1"],
    router:
      "electron/model-router.cjs routeRequest (decideLane: local lane first) + executionPlan (cascade)",
    surfaces: ["chat", "voice"],
  },
  validate(ctx) {
    const { pool } = withCommon(ctx);
    const local = pool.ready.filter((m) => m.type === "local");
    const cloud = pool.ready.filter((m) => m.type === "cloud");
    const problems = pool.ready.length ? [] : ["No model is ready yet."];
    const warnings: string[] = [];
    if (pool.ready.length && !local.length) {
      warnings.push("No model on this PC is ready, so cloud answers every turn until one is.");
    }
    if (pool.ready.length && !cloud.length) {
      warnings.push("No cloud model is allowed right now, so this behaves like Local only.");
    }
    return { ok: problems.length === 0, problems, warnings };
  },
  resolve(ctx) {
    const { pool } = withCommon(ctx);
    const ordered = autoOrder(pool.ready, { ...ctx, lead: ctx.lead ?? [] }, { localFirst: true });
    const order = ordered
      .slice(0, 4)
      .map((m, i) =>
        step(
          m,
          m.type === "local"
            ? i === 0
              ? "answers first"
              : "backs up"
            : "only when this PC cannot",
          m.type === "local" ? "on this PC" : m.access === "free" ? "free cloud" : "paid, allowed",
        ),
      );
    return finish(ctx, {
      headline: order.length
        ? order[0]!.place === "This PC"
          ? `Hybrid: ${order[0]!.label} (This PC) answers; cloud only if it cannot.`
          : "Hybrid: no model on this PC is ready, so cloud answers."
        : "Hybrid: nothing is ready to answer yet.",
      lines: ["Local first: the cloud is a backup, never the first choice."],
      order,
      legs: order.length,
      fallback: "automatic",
      skipped: pool.skipped,
      problems: order.length ? [] : ["No model is ready yet."],
    });
  },
};

function placeOnlyResolve(place: "local" | "cloud") {
  return (ctx: ModeContext): ModeResolution => {
    const { pool } = withCommon(ctx);
    const type = place;
    const label = place === "local" ? "Local only" : "Cloud only";
    const candidates = pool.ready.filter((m) => m.type === type);
    const picked = ctx.picks
      .map((id) => candidates.find((m) => m.id === id))
      .filter(Boolean) as ModeModel[];
    const restricted = picked.length > 0;
    const ordered = restricted ? picked : autoOrder(candidates, ctx, { localFirst: true });
    const order = ordered
      .slice(0, 4)
      .map((m, i) =>
        step(
          m,
          i === 0 ? "answers first" : "backs up",
          restricted ? "your pick" : place === "local" ? "on this PC" : "cloud",
        ),
      );
    const problems: string[] = [];
    if (!order.length) {
      problems.push(
        place === "local"
          ? noModel("No model on this PC is ready.")
          : ctx.offline
            ? "You are offline, so no cloud model can answer."
            : "No allowed cloud model is ready. Connect a provider, or turn on paid access for paid models.",
      );
    }
    const lines =
      place === "local"
        ? [
            "Only models on this PC are used. Nothing is ever sent to the cloud, even if every local model fails.",
          ]
        : [
            "Only cloud models are used. Models on this PC are skipped, and FRIDAY does not switch to them when offline.",
          ];
    if (restricted) lines.push("Your picks narrow the list to those models.");
    return finish(ctx, {
      headline: order.length
        ? `${label}: ${order[0]!.label} answers.`
        : `${label}: nothing is ready to answer.`,
      lines,
      order,
      legs: order.length,
      fallback: "automatic",
      skipped: pool.skipped,
      problems,
    });
  };
}

function placeOnlyValidate(place: "local" | "cloud") {
  return (ctx: ModeContext): ModeValidation => {
    const { pool } = withCommon(ctx);
    const have = pool.ready.filter((m) => m.type === place);
    const problems: string[] = [];
    if (!have.length) {
      problems.push(
        place === "local"
          ? "No model on this PC is ready."
          : ctx.offline
            ? "You are offline, so no cloud model can answer."
            : "No allowed cloud model is ready.",
      );
    }
    const warnings: string[] = [];
    const stray = ctx.picks.filter((id) => !have.some((m) => m.id === id));
    if (have.length && stray.length && ctx.picks.length) {
      warnings.push(
        `${stray.length} of your picks ${stray.length === 1 ? "is" : "are"} not ${place === "local" ? "on this PC" : "a ready cloud model"} and ${stray.length === 1 ? "is" : "are"} ignored.`,
      );
    }
    return { ok: problems.length === 0, problems, warnings };
  };
}

const LOCAL_ONLY: SelectionModeSpec = {
  id: "local-only",
  label: "Local only",
  short: "This PC only",
  description: "Only models on this PC answer. Nothing leaves this PC.",
  needs: "nothing",
  picks: { min: 0, max: null, use: "restrict" },
  readBy: {
    storeKeys: [...READ_BY_MODE, "friday.models.selection.v1"],
    router: "electron/model-router.cjs typesForMode + kernel router (route mode re-check)",
    surfaces: ["chat", "voice"],
  },
  validate: placeOnlyValidate("local"),
  resolve: placeOnlyResolve("local"),
};

const CLOUD_ONLY: SelectionModeSpec = {
  id: "cloud-only",
  label: "Cloud only",
  short: "Cloud only",
  description: "Only cloud models answer. Free ones first; paid only with paid access.",
  needs: "nothing",
  picks: { min: 0, max: null, use: "restrict" },
  readBy: {
    storeKeys: [...READ_BY_MODE, "friday.models.selection.v1"],
    router: "electron/model-router.cjs typesForMode + kernel router (route mode re-check)",
    surfaces: ["chat", "voice"],
  },
  validate: placeOnlyValidate("cloud"),
  resolve: placeOnlyResolve("cloud"),
};

const MULTI: SelectionModeSpec = {
  id: "multi",
  label: "Multi",
  short: "Several models",
  description:
    "You pick several models and a strategy. They answer together, race, or check each other.",
  needs: "model-set",
  picks: { min: 2, max: null, use: "pool" },
  readBy: {
    storeKeys: [...READ_BY_MODE, "friday.models.selection.v1", "friday.models.route-strategy.v1"],
    router:
      "electron/model-router.cjs prepareRoute (owner pool) + executionPlan (shape) + route-executor / chat:parallel",
    surfaces: ["chat", "voice"],
  },
  validate(ctx) {
    const problems: string[] = [];
    const warnings: string[] = [];
    const live = ctx.picks.filter((id) => ctx.models.some((m) => m.id === id && m.available));
    if (ctx.picks.length === 0) problems.push("Pick at least two models.");
    else if (live.length < ctx.picks.length) {
      problems.push(`${ctx.picks.length - live.length} picked model(s) are not ready right now.`);
    }
    if (ctx.picks.length === 1) {
      warnings.push("One pick behaves like Manual. Add another model so they can work together.");
    }
    const cap = strategyCapability(ctx.strategy);
    if (ctx.picks.length >= 2 && ctx.picks.length < cap.minModels) {
      warnings.push(`${cap.label} needs ${cap.minModels} models to do what it says.`);
    }
    if (ctx.picks.length > cap.maxTogether && cap.fansOut) {
      warnings.push(`Up to ${cap.maxTogether} run at once; the rest wait as backups.`);
    }
    if (!cap.wired) problems.push(`${cap.label} is not wired yet.`);
    return { ok: problems.length === 0, problems, warnings };
  },
  resolve(ctx) {
    const { pool } = withCommon(ctx);
    const picked = ctx.picks
      .map((id) => pool.ready.find((m) => m.id === id))
      .filter(Boolean) as ModeModel[];
    const cap = strategyCapability(ctx.strategy);
    const order = picked.map((m, i) =>
      step(
        m,
        i < cap.maxTogether && cap.fansOut
          ? "runs together"
          : i === 0
            ? "answers first"
            : "backs up",
        "you picked it",
      ),
    );
    const problems: string[] = [];
    if (ctx.picks.length === 0) problems.push("No models are picked. Pick at least two.");
    else if (!order.length) problems.push("None of your picked models is ready right now.");
    if (!cap.wired) problems.push(`${cap.label} is not wired yet.`);
    const lines = [
      `Strategy: ${cap.label}. ${cap.description}`,
      "Only your picks are used; the router adds no other model.",
    ];
    if (picked.length === 1) lines.push("Only one pick is ready, so it answers alone.");
    if (cap.wiredNote) lines.push(cap.wiredNote);
    return finish(ctx, {
      headline: order.length
        ? `Multi: ${order.map((s) => s.label).join(" + ")} with ${cap.label}.`
        : "Multi: no picked model is ready.",
      lines,
      order,
      legs: order.length,
      fallback: "none",
      skipped: pool.skipped,
      problems,
    });
  },
};

/** Every selection mode, in the order the control shows them. */
export const SELECTION_MODES: readonly SelectionModeSpec[] = [
  AUTO,
  LOCAL_ONLY,
  CLOUD_ONLY,
  HYBRID,
  MANUAL,
  MULTI,
];

export const SELECTION_MODE_BY_ID: Readonly<Record<RouteMode, SelectionModeSpec>> = Object.freeze(
  Object.fromEntries(SELECTION_MODES.map((spec) => [spec.id, spec])) as Record<
    RouteMode,
    SelectionModeSpec
  >,
);

export function selectionMode(id: unknown): SelectionModeSpec {
  return SELECTION_MODE_BY_ID[normaliseRouteMode(id)];
}

/** What the mode is still missing, as plain lines. */
export function validateSelection(ctx: ModeContext): ModeValidation {
  return selectionMode(ctx.mode).validate(ctx);
}

/** What the router will do for this mode, in plain lines (the dry-run explanation). */
export function resolveSelection(ctx: ModeContext): ModeResolution {
  return selectionMode(ctx.mode).resolve(ctx);
}

/**
 * Drop picks a mode cannot use: Manual keeps the first, Auto and Hybrid keep none (FRIDAY chooses), the others keep
 * all. Pure; the store call below writes the result.
 */
export function picksForMode(mode: RouteMode, picks: readonly string[]): string[] {
  const use = selectionMode(mode).picks;
  if (use.use === "none") return [];
  const clean = [...new Set(picks.filter(Boolean))];
  return use.max == null ? clean : clean.slice(0, use.max);
}

/**
 * Whether Multi's role strategies (critic, verifier, judge, pipeline) must run as separate steps this turn: Multi, a
 * role strategy, two or more picks, a typed turn. The collaboration path runs them; a spoken turn never waits.
 */
export function multiRolesRequested(input: {
  routeMode: unknown;
  strategy: unknown;
  picks: readonly string[];
  surface?: Surface;
}): { requested: boolean; count: number } {
  const roles =
    normaliseRouteMode(input.routeMode) === "multi" &&
    ROLE_STRATEGIES.has(normaliseStrategy(input.strategy)) &&
    (input.surface ?? "chat") === "chat";
  const count = Math.min(3, input.picks.filter(Boolean).length);
  return { requested: roles && count >= 2, count: roles && count >= 2 ? count : 1 };
}

/* ----------------------------------------------------------------- actions */

/** The surface a write is for. Voice gets its own choice with the first write; chat keeps the values it always had. */
type ForSurface = { surface?: Surface };

/**
 * The one write path for a selection mode. It stores the mode, trims or clears picks the mode cannot use, and (for
 * Manual) may pin a model. The store pushes each value to the main-process router, which stays the authority.
 */
export async function applySelectionMode(
  mode: RouteMode,
  options: { pin?: string } & ForSurface = {},
): Promise<void> {
  const next = normaliseRouteMode(mode);
  const surface = options.surface ?? "chat";
  const current = modelRegistry.choiceFor(surface);
  const base = options.pin && next === "manual" ? [options.pin] : current.ids;
  // A shape chosen for Multi would go on shaping Auto and Hybrid. One he chose while in them stays.
  const reset = current.mode === "multi" && next !== "multi" && current.strategy !== "auto";
  if (surface === "voice") {
    await modelRegistry.setVoiceRoute({
      mode: next,
      ids: picksForMode(next, base),
      ...(reset ? { strategy: "auto" } : {}),
    });
    return;
  }
  // Order matters: the picks are trimmed for the new mode before the router starts reading the mode.
  modelRegistry.setSelection(picksForMode(next, base));
  if (reset) await modelRegistry.setStrategy("auto");
  await modelRegistry.setRouteMode(next);
}

/** Pin the one model Manual uses and switch to Manual. */
export async function pinManualModel(id: string, options: ForSurface = {}): Promise<void> {
  await applySelectionMode("manual", { pin: id, ...options });
}

/** Choose the several models Multi uses. Switches to Multi when it is not already on. */
export async function setMultiPicks(
  ids: readonly string[],
  options: ForSurface = {},
): Promise<void> {
  if (options.surface === "voice") {
    await modelRegistry.setVoiceRoute({ mode: "multi", ids: picksForMode("multi", ids) });
    return;
  }
  // The mode goes first: while the registry is still on Manual it keeps only one pick.
  if (modelRegistry.getSnapshot().routeMode !== "multi") await modelRegistry.setRouteMode("multi");
  modelRegistry.setSelection(picksForMode("multi", ids));
}

/** Add or remove one model from the Multi picks (and from the Manual pin: toggling swaps it). */
export async function toggleMultiPick(id: string, options: ForSurface = {}): Promise<void> {
  const { ids } = modelRegistry.choiceFor(options.surface ?? "chat");
  const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  await setMultiPicks(next, options);
}

/** Choose how Multi runs its models. Every strategy is a stored route value the router reads. */
export async function setMultiStrategy(
  strategy: RouteStrategy,
  options: ForSurface = {},
): Promise<void> {
  const next = normaliseStrategy(strategy);
  if (options.surface === "voice") await modelRegistry.setVoiceRoute({ strategy: next });
  else await modelRegistry.setStrategy(next);
}

/** Choose what a Manual pin may fall back to. */
export async function setManualFallbackPolicy(
  policy: ManualFallback,
  options: ForSurface = {},
): Promise<void> {
  const next = normaliseManualFallback(policy);
  if (options.surface === "voice") await modelRegistry.setVoiceRoute({ manualFallback: next });
  else await modelRegistry.setManualFallback(next);
}

/** Hand the choice back to FRIDAY: Auto with no picks. */
export async function useAutomatic(options: ForSurface = {}): Promise<void> {
  await applySelectionMode("auto", options);
}

/** The context a registry state gives, ready for `resolveSelection` and `validateSelection`. */
export function modeContextFrom(
  state: RegistryState,
  extra: Partial<
    Pick<ModeContext, "surface" | "paidOpen" | "offline" | "lead" | "collaborationEnabled">
  > = {},
): ModeContext {
  const choice = choiceOf(state, extra.surface ?? "chat");
  return {
    mode: choice.mode,
    picks: choice.ids,
    strategy: choice.strategy,
    manualFallback: choice.manualFallback,
    qualityTarget: state.qualityTarget,
    policy: state.policy,
    models: state.models,
    paidOpen: state.policy === "allow-paid" || state.policy === "paid-only",
    ...extra,
  };
}

/** The context the registry holds right now. */
export function modeContextFromRegistry(
  extra: Parameters<typeof modeContextFrom>[1] = {},
): ModeContext {
  return modeContextFrom(modelRegistry.getSnapshot(), extra);
}

export { ROUTE_MODES, ROUTE_STRATEGIES };
