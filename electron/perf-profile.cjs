/**
 * FRIDAY · the hardware profile: one pure answer to "how much decoration may this PC carry right now".
 *
 * The page already measures its own frames and steps down when it stutters (src/lib/friday/perf-governor.ts), but it
 * starts blind: a CPU-only laptop paints the full glass look for the first minute before the first bad sample. The main
 * process knows more at start (cores, memory, whether the card draws the window, the display, the power source), so it
 * hands the page this profile with `gpu:status` and again when the display or the power source changes:
 *
 *   id          why this profile: measured, standard, high, battery, battery-saver, speed-limit, small-pc, few-cores,
 *               weak-cpu, low-memory, software, driver-fault, graphics-off or override
 *   tier        the visual tier to start in: full, balanced or lean (the page's own tiers)
 *   floor       the best tier the page may climb back to (a window drawn in software never returns to full)
 *   frameCapHz  a ceiling for the decorative frame jobs, 0 for none (the display's own rate)
 *   blur        glass blur: full, reduced or off
 *   dprCap      a ceiling for the canvas pixel ratio, 0 for none
 *   character   the character rig quality: high, balanced or battery (the rig's own words)
 *   reason      one plain phrase for the title strip
 *   displayHz   the panel's own refresh rate, rounded, 0 when unknown: the FPS chip judges the page against it
 *
 * Rules: an unknown fact never demotes (no facts at all is `measured`: full tier, nothing capped, so the measured tier
 * decides exactly as before); more cores or memory never lands on a lower tier; the worst reason wins the tier and the
 * first of equals wins the id. Voice, agents and the kernel are not touched by any of it: it only shapes what is drawn.
 * FRIDAY_PERF_PROFILE=full|balanced|lean is a support-only override (no Settings control). Pure: nothing is read from
 * the machine, `env` is passed in.
 *
 * The same tier also paces the live readers (`cadenceFor`), and the page's frame report reaches the main process
 * through `createFrameReports` (ARCHITECTURE.md, section 19).
 */
"use strict";

const TIERS = Object.freeze(["full", "balanced", "lean"]);
const BLUR = Object.freeze({ full: "full", balanced: "reduced", lean: "off" });
const CHARACTER = Object.freeze({ full: "high", balanced: "balanced", lean: "battery" });
const FRAME_CAP_HZ = Object.freeze({ full: 0, balanced: 60, lean: 30 });
const DPR_CAP = Object.freeze({ full: 0, balanced: 1.5, lean: 1 });

/** A display faster than this is drawn at this rate by the decorative jobs on the full tier: nobody sees the rest. */
const HIGH_REFRESH_CAP_HZ = 144;
/** Physical pixels from which a PC without a discrete card caps the canvas ratio on the full tier (about 4K). */
const DENSE_DISPLAY_PIXELS = 8_000_000;
const DENSE_DPR_CAP = 1.5;
/** A Windows speed limit (percent of full speed) below this counts as a throttled processor. */
const SPEED_LIMIT_PERCENT = 75;
/** Cores and memory at or under these start a lower tier (the page's own limits, kept so nothing gets slower). */
const WEAK_CORES = 2;
const FEW_CORES = 4;
const LOW_MEMORY_GB = 4;

const rank = (tier) => TIERS.indexOf(tier);
const num = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

/** The support override, or "" (auto). Anything but a tier name is ignored. */
function overrideFrom(env) {
  const word = String((env && env.FRIDAY_PERF_PROFILE) || "")
    .trim()
    .toLowerCase();
  return TIERS.includes(word) ? word : "";
}

/** An Electron `Display` as the plain facts the profile reads. Missing fields stay 0 (unknown). */
function displayFacts(display) {
  const d = display && typeof display === "object" ? display : {};
  const size = d.size && typeof d.size === "object" ? d.size : d;
  return {
    refreshRate: num(d.displayFrequency ?? d.refreshRate),
    scaleFactor: num(d.scaleFactor),
    width: num(size.width),
    height: num(size.height),
  };
}

/** Whether the profile a start sent and the one now are the same answer (a push goes out only when it changed). */
function sameProfile(a, b) {
  if (!a || !b) return a === b;
  return [
    "id",
    "tier",
    "floor",
    "frameCapHz",
    "blur",
    "dprCap",
    "character",
    "reason",
    "displayHz",
  ].every((key) => a[key] === b[key]);
}

/** The reasons a PC starts below full, worst first within a tier. Each is `{ tier, floor, id, reason }`. */
function limits({ tier, gpu, rendering, power, cores, ramGb }) {
  const out = [];
  const graphics = gpu && typeof gpu === "object" ? gpu : {};
  const draw = rendering && typeof rendering === "object" ? rendering : {};
  if (draw.software === true || graphics.accelerated === false) {
    const fault = draw.reason === "driver-fault" || graphics.guardSoftwareMode === true;
    const off = draw.reason === "owner-off";
    out.push({
      tier: "lean",
      floor: "lean",
      id: fault ? "driver-fault" : off ? "graphics-off" : "software",
      reason: fault
        ? "software graphics after a driver fault"
        : off
          ? "graphics acceleration is off"
          : "graphics card not used",
    });
  }
  if (cores > 0 && cores <= WEAK_CORES)
    out.push({
      tier: "lean",
      floor: "full",
      id: "weak-cpu",
      reason: `${cores} processor cores`,
    });
  if (cores > WEAK_CORES && cores <= FEW_CORES)
    out.push({
      tier: "balanced",
      floor: "full",
      id: "few-cores",
      reason: `${cores} processor cores`,
    });
  if (ramGb > 0 && ramGb <= LOW_MEMORY_GB)
    out.push({ tier: "balanced", floor: "full", id: "low-memory", reason: "little memory" });
  if (power && power.saver === true)
    out.push({ tier: "balanced", floor: "full", id: "battery-saver", reason: "battery saver" });
  const speed = num(power && power.speedLimit);
  if (speed > 0 && speed < SPEED_LIMIT_PERCENT)
    out.push({
      tier: "balanced",
      floor: "full",
      id: "speed-limit",
      reason: "processor speed limited",
    });
  if (tier === "T0" && (cores > 0 || ramGb > 0 || gpu))
    out.push({ tier: "balanced", floor: "full", id: "small-pc", reason: "small PC" });
  return out;
}

/**
 * The profile for this PC now. Every input is optional; a missing one is an honest unknown.
 *   tier       the start-up scheduler's PC tier (T0 to T3, electron/startup-scheduler.cjs)
 *   gpu        { accelerated: bool|null, discrete: bool, guardSoftwareMode: bool } (gpu:status and the merged GPU state)
 *   rendering  { software: bool, reason } (electron/gpu-manager.cjs renderingDecision or state.rendering)
 *   display    an Electron Display, or displayFacts() of one
 *   power      { onBattery: bool, saver: bool, speedLimit: percent }
 *   cores      logical processors; ramGb installed memory
 *   env        the process environment (FRIDAY_PERF_PROFILE)
 */
function profileFor({ tier, gpu, rendering, display, power, cores, ramGb, env } = {}) {
  const coreCount = Math.floor(num(cores));
  const memoryGb = num(ramGb);
  const screen = displayFacts(display);
  const battery = Boolean(power && power.onBattery === true);

  const forced = overrideFrom(env);
  const worst = forced
    ? {
        tier: forced,
        floor: forced,
        id: "override",
        reason: `set by FRIDAY_PERF_PROFILE (${forced})`,
      }
    : limits({ tier, gpu, rendering, power, cores: coreCount, ramGb: memoryGb }).reduce(
        (best, next) => (rank(next.tier) > rank(best.tier) ? next : best),
        {
          tier: "full",
          floor: "full",
          ...(gpu && gpu.accelerated === true
            ? {
                id: tier === "T2" || tier === "T3" ? "high" : "standard",
                reason: "graphics card in use",
              }
            : { id: "measured", reason: "measured" }),
        },
      );

  let { id, reason } = worst;
  let frameCapHz = FRAME_CAP_HZ[worst.tier];
  let character = CHARACTER[worst.tier];
  let dprCap = DPR_CAP[worst.tier];

  // A fast panel is drawn at its own rate up to a ceiling nobody can tell apart; slower tiers already cap lower.
  if (worst.tier === "full" && screen.refreshRate > HIGH_REFRESH_CAP_HZ)
    frameCapHz = HIGH_REFRESH_CAP_HZ;
  // A very dense display on shared graphics: the character canvas keeps to a lower pixel ratio. Never on a guess.
  const pixels = screen.width * screen.height * screen.scaleFactor * screen.scaleFactor;
  if (worst.tier === "full" && gpu && gpu.discrete === false && pixels >= DENSE_DISPLAY_PIXELS)
    dprCap = DENSE_DPR_CAP;
  // On battery the look stays, but the decorative frames and the character run lighter.
  if (battery && !forced) {
    frameCapHz =
      frameCapHz > 0 ? Math.min(frameCapHz, FRAME_CAP_HZ.balanced) : FRAME_CAP_HZ.balanced;
    if (character === CHARACTER.full) character = CHARACTER.balanced;
    if (worst.tier === "full" && id !== "override") {
      id = "battery";
      reason = "on battery";
    }
  }

  return Object.freeze({
    id,
    tier: worst.tier,
    floor: worst.floor,
    frameCapHz,
    blur: BLUR[worst.tier],
    dprCap,
    character,
    reason,
    displayHz: Math.round(screen.refreshRate),
  });
}

// ---- Cadence: how often the live readers refresh on a tier, and what the page tells main about its frames. ----
// A tier that carries less decoration also polls less: the readers cost CPU on the PC that has the least of it. The full
// tier keeps today's cadence exactly. Only the page's own tiers decide (they already have their hysteresis).
const CADENCE = Object.freeze({
  full: Object.freeze({ scale: 1, netMs: 4000 }),
  balanced: Object.freeze({ scale: 1.5, netMs: 6000 }),
  lean: Object.freeze({ scale: 2, netMs: 10_000 }),
});

/** `{ scale, netMs }` for a tier; an unknown tier is the full cadence. `scale` multiplies a UI refresh interval. */
function cadenceFor(tier) {
  return CADENCE[tier] || CADENCE.full;
}

/** A report older than this says nothing about the page now, and is read as "no drops". */
const REPORT_MAX_AGE_MS = 30_000;
/** The page and main share one clock; a report stamped further ahead than this is not believed. */
const REPORT_FUTURE_SLACK_MS = 5000;
/** A faster tier is followed only after this many reports in a row at it; a slower one at once. */
const FASTER_AFTER_REPORTS = 3;
const REPORT_PATTERN = /^(\d{1,3})\|(full|balanced|lean)\|(\d{10,15})$/;

/** The page's frame report `droppedPct|tier|atMs` as `{ droppedPct, tier, at }` (0-100 clamped), or null when it is not one. */
function parseFrameReport(raw) {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const match = REPORT_PATTERN.exec(raw);
  if (!match) return null;
  return {
    droppedPct: Math.min(100, Number(match[1])),
    tier: match[2],
    at: Number(match[3]),
  };
}

/**
 * What the page last said about its own frames (the heartbeat carries it), kept for the resource governor. Pure: the
 * clock is injected. `accept` takes a report once (a repeat of the one it holds changes nothing), `droppedPct` is the
 * last share while the report is fresh and 0 after it, so a stale value never holds work, and `cadenceTier` follows the
 * page's tier with a hysteresis (down at once, back up after FASTER_AFTER_REPORTS reports) so a flapping tier does not
 * flap the pollers.
 */
function createFrameReports({ now = Date.now, maxAgeMs = REPORT_MAX_AGE_MS } = {}) {
  let last = null;
  let held = null;
  let streak = 0;
  const rank = (tier) => TIERS.indexOf(tier);
  const fresh = () => last !== null && now() - last.at <= maxAgeMs;
  return {
    accept(raw) {
      const report = parseFrameReport(raw);
      if (!report) return false;
      const t = now();
      if (report.at > t + REPORT_FUTURE_SLACK_MS || t - report.at > maxAgeMs) return false;
      if (last && report.at <= last.at) return false;
      last = report;
      if (held === null || rank(report.tier) >= rank(held)) {
        held = report.tier;
        streak = 0;
      } else {
        streak += 1;
        if (streak >= FASTER_AFTER_REPORTS) {
          held = report.tier;
          streak = 0;
        }
      }
      return true;
    },
    fresh,
    droppedPct: () => (fresh() ? last.droppedPct : 0),
    /** The tier the pollers follow: the page's held tier, or `fallback` (the profile's) before it has reported. */
    cadenceTier: (fallback = "full") => held ?? (TIERS.includes(fallback) ? fallback : "full"),
  };
}

/**
 * Notices that the window was dragged to another panel: a laptop at 60 Hz beside a monitor at 240 Hz has two frame
 * budgets, and Electron has no event for it. `moved()` may be called for every step of a drag; the display is looked up
 * once the window has rested, and `onPanel` is called only when it is another one than before.
 */
function createPanelWatch({ displayId, onPanel, trailing }) {
  let known = displayId();
  const look = trailing(() => {
    const now = displayId();
    if (now === null || now === known) return;
    known = now;
    onPanel();
  });
  return { moved: () => look.call(), stop: () => look.cancel() };
}

module.exports = {
  createPanelWatch,
  TIERS,
  CADENCE,
  REPORT_MAX_AGE_MS,
  FASTER_AFTER_REPORTS,
  cadenceFor,
  parseFrameReport,
  createFrameReports,
  HIGH_REFRESH_CAP_HZ,
  DENSE_DISPLAY_PIXELS,
  SPEED_LIMIT_PERCENT,
  overrideFrom,
  displayFacts,
  sameProfile,
  profileFor,
};
