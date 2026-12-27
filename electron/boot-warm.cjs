/**
 * The three warm-ups that start beside the kernel instead of after FRIDAY is ready (and the one adopt of what setup
 * installed, `adoptInventory`, below): loading the speech ear on this PC
 * (the stage "Preparing speech recognition"), loading FRIDAY's own voice (the stage "Preparing FRIDAY Voice") and loading
 * the fast chat model (the stage "Warming the chat model"). The order is the order of a turn: she hears, then the voice
 * loads on the processor while the brain loads on the card; a small PC loads the three one after the other.
 *
 * The kernel needs seconds to import and answer, and the main process waits for it anyway. Used to be that the ear and
 * the chat model were only touched after the boot screen had left, so the first spoken turn met a cold worker ("getting
 * my ears ready"). Now a strong PC (tiers T2 and T3) starts both right after the kernel is spawned, and a small or
 * common PC (T0 and T1) starts them once FRIDAY is ready (`warmAt` in electron/startup-scheduler.cjs TIER_POLICY), so
 * the kernel import is never made to share a small PC's memory and disk.
 *
 * Rules that do not bend:
 *   - Loading is not listening. The speech warm calls the existing status warm of electron/stt.cjs (the worker and its
 *     model, local only, no audio, no microphone, nothing leaves this PC); Auto mode stays the only microphone session.
 *   - Nothing here holds the boot screen: both stages are background stages. A stage that is still loading when its tier
 *     budget runs out ends as "skipped, still loading in the background", never as a made-up "ready".
 *   - A stage ends in one of the four honest states with its cause: nothing is "ok" before the thing it names answered.
 *   - Nothing runs after Stop everything, in Cloud voice mode (nothing to load on this PC), without an installed speech
 *     model (a warm never downloads one), or for a chat model the owner never used.
 *
 * Pure: the reporting, the speech and model hooks, the clock and the timers are injected, so a test can read every case.
 */
"use strict";

const VOICE_LABEL = "Preparing speech recognition";
const MODEL_LABEL = "Warming the chat model";
const SPEAKER_LABEL = "Preparing FRIDAY Voice";
/** How often a still-loading ear is asked how far it is (a light status: no probe process, nothing queued behind the load). */
const POLL_MS = 2000;

/** The words a skipped model warm gets, by the reason `electron/model-prewarm.cjs` gives. */
const MODEL_SKIP_TEXT = {
  tier: "this PC keeps chat models cold until they are asked for",
  halted: "Stop everything is on",
  busy: "the PC is busy, so the model loads on first use",
  recent: "it was warmed a moment ago",
  disabled: "its warm-up was switched off after it went unused",
  "not-idle": "the chat has not been idle",
  unknown: "no warm-up for this start",
};

/**
 * @param {{
 *   policy: () => { warmAt: "spawn" | "ready", warmBudgetMs: { voice: number, model: number } },
 *   begin: (label: string, detail?: string) => unknown,
 *   report: (label: string, status: string, detail?: string) => unknown,
 *   detail?: (label: string, detail: string) => unknown,
 *   milestone?: (name: string) => unknown,
 *   whenReady?: Promise<unknown>,
 *   speech: {
 *     mode: () => string,
 *     installed: () => boolean,
 *     plan?: () => Promise<unknown>,
 *     warm: () => Promise<Record<string, unknown>>,
 *     peek: () => Promise<Record<string, unknown>>,
 *     afterEarWarm?: (fn: () => unknown) => Promise<unknown>,
 *     earFirst?: () => boolean,
 *   },
 *   speaker?: { wanted: () => boolean, installed: () => boolean, warm: () => Promise<{ ok?: boolean, reason?: string }> },
 *   model: { hasIntent: () => boolean, warm: () => Promise<{ status: string, reason?: string }> },
 *   inventory?: {
 *     read: () => { scannedAt?: string | null } | null,
 *     setupAt: () => number | null,
 *     adoptedAt?: () => number | null,
 *     markAdopted?: (at: number) => unknown,
 *     allowed: () => boolean,
 *     detect: () => Promise<unknown>,
 *     announce: () => unknown,
 *   },
 *   halted?: () => boolean,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void,
 * }} deps
 */
function createBootWarm(deps) {
  const {
    policy,
    begin,
    report,
    detail = () => undefined,
    milestone = () => undefined,
    whenReady = Promise.resolve(),
    speech,
    speaker = null,
    model,
    inventory = null,
    halted = () => false,
    now = Date.now,
    sleep = (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    log = () => undefined,
  } = deps;

  /** Waits for FRIDAY ready on the tiers whose policy says so; a strong PC starts at once. Never longer than `capMs`. */
  async function gate(capMs) {
    if (policy().warmAt !== "ready") return;
    let timer = null;
    const cap = new Promise((resolve) => {
      timer = setTimeout(resolve, capMs);
      timer.unref?.();
    });
    await Promise.race([whenReady, cap]);
    clearTimeout(timer);
  }

  /** One stage: begin, run `work` (resolves `[status, detail]`), end. A thrown error is a warn, never a crash. */
  async function stage(label, startName, doneName, work) {
    begin(label);
    milestone(startName);
    try {
      const [status, why] = await work();
      report(label, status, why);
    } catch (error) {
      const why = String((error && error.message) || error).slice(0, 120);
      log(`boot warm ${label}: ${why}`);
      report(label, "warn", why);
    } finally {
      milestone(doneName);
    }
  }

  /**
   * The boot speech warm in flight (set the moment warmSpeech is called): the chat warm goes after it when the ear comes
   * first, so the two never load side by side (on a 6 GB card a chat model and the speech model loading together page
   * through system memory and crawl toward the load deadline).
   */
  let earRun = null;

  /** Whether the chat warm waits for the ear: `speech.earFirst()` when main gives it, else whenever a boot ear warm runs. */
  function earFirst() {
    try {
      return typeof speech.earFirst === "function" ? speech.earFirst() !== false : true;
    } catch {
      return true;
    }
  }

  /** The speech ear: the worker and its model, loaded on this PC, no microphone. */
  function warmSpeech() {
    earRun = warmSpeechRun();
    return earRun;
  }

  async function warmSpeechRun() {
    await gate(90_000);
    return stage(VOICE_LABEL, "voice-warm-start", "voice-warm-done", async () => {
      if (halted()) return ["skipped", "Stop everything is on"];
      if (String(speech.mode()) === "cloud") {
        return ["skipped", "voice mode is Cloud: nothing to load on this PC"];
      }
      if (!speech.installed()) {
        return [
          "skipped",
          "no speech model is installed yet (Voice repair in Settings installs it)",
        ];
      }
      const budget = Number(policy().warmBudgetMs?.voice) || 0;
      const deadline = now() + budget;
      // The plan of this PC (the speech size and the card) reaches the worker before it starts; a plan that cannot be
      // read leaves the worker on its own choice.
      try {
        await speech.plan?.();
      } catch {
        /* the worker picks its size from the memory of this PC */
      }
      let value = await speech.warm();
      while (value && value.ready !== true && value.loading && now() < deadline) {
        const loading = value.loading;
        const seconds = Math.round((Number(loading.elapsedMs) || 0) / 1000);
        detail(
          VOICE_LABEL,
          `loading the speech ${loading.stage === "model" ? "model" : "engine"} ${seconds} s`,
        );
        await sleep(POLL_MS);
        value = await speech.peek();
      }
      if (value && value.ready === true) {
        const named = `${value.engine || "speech engine"}${value.model ? ` (${value.model})` : ""}`;
        return ["ok", `${named} loaded on this PC`];
      }
      if (value && value.loading) {
        return ["skipped", "still loading; it carries on in the background"];
      }
      return [
        "warn",
        String((value && value.reason) || "the speech engine did not load").slice(0, 120),
      ];
    });
  }

  /** Her own voice, loaded after the ear, so the first answer is not the one that waits for it. Nothing is spoken. */
  let speakerRun = null;
  function warmSpeaker() {
    speakerRun = warmSpeakerRun();
    return speakerRun;
  }

  async function warmSpeakerRun() {
    if (!speaker) return undefined;
    await gate(90_000);
    return stage(SPEAKER_LABEL, "speaker-warm-start", "speaker-warm-done", async () => {
      if (halted()) return ["skipped", "Stop everything is on"];
      if (!speaker.wanted()) return ["skipped", "Auto mode is off: her voice loads when it starts"];
      if (!speaker.installed()) return ["skipped", "no local voice is installed yet"];
      if (earRun) await earRun.catch(() => undefined);
      if (halted()) return ["skipped", "Stop everything is on"];
      const answer = await speaker.warm();
      if (answer?.ok === true) return ["ok", "her voice is loaded on this PC"];
      return ["warn", String(answer?.reason || "the voice engine did not load").slice(0, 120)];
    });
  }

  /** The fast chat model: loaded ahead of the first turn, for an owner who has used one. */
  async function warmModel() {
    await gate(90_000);
    return stage(MODEL_LABEL, "model-warm-start", "model-warm-done", async () => {
      if (halted()) return ["skipped", "Stop everything is on"];
      const budget = Number(policy().warmBudgetMs?.model) || 0;
      if (budget <= 0) return ["skipped", MODEL_SKIP_TEXT.tier];
      if (!model.hasIntent()) return ["skipped", "no chat model has been used yet"];
      // The ear first: the boot speech stage, then the ear's own warm to its end (it may carry on in the background past
      // its stage budget). The chat model's budget starts after that wait.
      if (earRun && earFirst()) {
        detail(MODEL_LABEL, "waiting for the speech model to finish loading");
        await earRun.catch(() => undefined);
        if (typeof speech.afterEarWarm === "function") {
          await Promise.resolve(speech.afterEarWarm(() => undefined)).catch(() => undefined);
        }
        // A small PC reads one model at a time from its disk.
        if (speakerRun && policy().warmAt === "ready") await speakerRun.catch(() => undefined);
        if (halted()) return ["skipped", "Stop everything is on"];
      }
      let timer = null;
      const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ status: "late" }), budget);
        timer.unref?.();
      });
      const outcome = await Promise.race([model.warm(), late]);
      clearTimeout(timer);
      if (outcome.status === "warmed") return ["ok", "the fast chat model is loaded"];
      if (outcome.status === "late")
        return ["skipped", "still loading; it carries on in the background"];
      if (outcome.reason === "resident") return ["ok", "the fast chat model was already loaded"];
      if (outcome.reason === "no-local-model") {
        return ["skipped", "no local chat model is installed"];
      }
      if (outcome.status === "failed") return ["warn", "the chat model did not load"];
      return ["skipped", MODEL_SKIP_TEXT[outcome.reason] || "not needed now"];
    });
  }

  /**
   * Adopt what setup installed. The root index (`<root>/inventory.json`) is what the Install Manager, the Models page
   * and FRIDAY's own answers read; setup writes the things themselves (runners, speech weights, models) and its ledger,
   * but the index is only rebuilt by a scan. So once FRIDAY is ready: an index that is missing, never scanned, or older
   * than setup's last record gets ONE background scan (the same `tools:detect` as the page, never forced), and the pages
   * and the brain are told to read again. A fresh index costs nothing. Nothing runs after Stop everything or while the
   * governor holds background work; it is retried by the next start, never by a timer.
   * Resolves `{ ran, reason }`.
   */
  async function adoptInventory() {
    if (!inventory) return { ran: false, reason: "no-inventory-hooks" };
    await gate(90_000);
    try {
      if (halted()) return { ran: false, reason: "halted" };
      const index = inventory.read();
      const scannedAt = Date.parse(String(index?.scannedAt || ""));
      const setupAt = Number(inventory.setupAt()) || 0;
      // The index is rewritten only when its content changes, so a scan that found the same things leaves the old
      // scannedAt: the last adopt is remembered too, and one adopt per setup record is enough.
      const seen = Math.max(
        Number.isFinite(scannedAt) ? scannedAt : 0,
        Number(inventory.adoptedAt?.()) || 0,
      );
      const stale = !index || !Number.isFinite(scannedAt) || (setupAt > 0 && seen < setupAt);
      if (!stale) return { ran: false, reason: "fresh" };
      if (!inventory.allowed()) return { ran: false, reason: "busy" };
      await inventory.detect();
      inventory.markAdopted?.(now());
      inventory.announce();
      log(
        `boot adopt: the install index was ${index ? "older than setup" : "missing"}; scanned once`,
      );
      return { ran: true, reason: index ? "older-than-setup" : "missing" };
    } catch (error) {
      const why = String((error && error.message) || error).slice(0, 120);
      log(`boot adopt: ${why}`);
      return { ran: false, reason: "error" };
    }
  }

  return { warmSpeech, warmSpeaker, warmModel, adoptInventory };
}

module.exports = { createBootWarm, VOICE_LABEL, MODEL_LABEL, SPEAKER_LABEL, POLL_MS };
