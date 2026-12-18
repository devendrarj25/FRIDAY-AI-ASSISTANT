/**
 * FRIDAY · the main-process count of cloud ear uploads (speech to text sent by electron/stt.cjs).
 *
 * The renderer's usage ledger (src/lib/friday/voice-engine/voice-provider-router.ts) counts only the calls the
 * renderer routes itself. An ear upload starts in the main process, so it is counted here against the same limits the
 * owner set in Settings > Voice (requests per day, per month, audio minutes per month). The day and the month are UTC,
 * as in the renderer ledger. A limit of 0 means none allowed, never unlimited. The count survives a restart through
 * the injected `load` and `save`, so closing the app does not reset a quota. Nothing here holds a key or audio.
 */

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const whole = (value) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

/**
 * @param {{ now?: () => number, load?: () => Record<string, any>, save?: (rows: Record<string, any>) => void }} deps
 */
function createEarUsage({ now = Date.now, load = () => ({}), save = () => {} } = {}) {
  /** @type {Map<string, {dayKey: string, monthKey: string, day: number, month: number, audioMinutes: number}>} */
  const rows = new Map();
  // Read on first use, not at start: the folder the count lives in is chosen after the app has loaded.
  let loaded = false;
  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
      for (const [id, row] of Object.entries(load() || {})) {
        if (!/^[a-z0-9-]{1,32}$/.test(id) || !row || typeof row !== "object") continue;
        rows.set(id, {
          dayKey: String(row.dayKey ?? ""),
          monthKey: String(row.monthKey ?? ""),
          day: whole(row.day),
          month: whole(row.month),
          audioMinutes: Math.max(0, Number(row.audioMinutes) || 0),
        });
      }
    } catch {
      /* an unreadable count starts clean; the limits then count from now */
    }
  }

  /** The row of one provider, rolled over to today and this month. */
  function row(provider) {
    ensureLoaded();
    const dayKey = dayOf(now());
    const monthKey = dayKey.slice(0, 7);
    const old = rows.get(provider);
    const next = {
      dayKey,
      monthKey,
      day: old && old.dayKey === dayKey ? old.day : 0,
      month: old && old.monthKey === monthKey ? old.month : 0,
      audioMinutes: old && old.monthKey === monthKey ? old.audioMinutes : 0,
    };
    rows.set(provider, next);
    return next;
  }

  const usage = (provider) => ({ ...row(provider) });

  /** Count one upload of `audioMinutes` minutes of audio. A store that cannot be written loses the count, not the call. */
  function record(provider, audioMinutes = 0) {
    const current = row(provider);
    current.day += 1;
    current.month += 1;
    current.audioMinutes += Math.max(0, Number(audioMinutes) || 0);
    try {
      save(Object.fromEntries([...rows.keys()].map((id) => [id, usage(id)])));
    } catch {
      /* see above */
    }
  }

  /**
   * The plain reason one more upload is over the owner's limits, or null. The wording follows the renderer router, so
   * the same limit reads the same on both sides.
   * @param {string} provider
   * @param {{ dailyRequests?: number, monthlyRequests?: number, monthlyAudioMinutes?: number }} limits
   * @param {number} [audioMinutes] the audio this upload would add (0 when it is not known yet)
   */
  function refusal(provider, limits, audioMinutes = 0) {
    const used = usage(provider);
    const daily = whole(limits?.dailyRequests);
    const monthly = whole(limits?.monthlyRequests);
    const minutes = Number(limits?.monthlyAudioMinutes) || 0;
    if (daily <= 0 || used.day >= daily) return "daily quota used up or not set";
    if (monthly <= 0 || used.month >= monthly) return "monthly quota used up or not set";
    if (minutes <= 0 || used.audioMinutes + Math.max(0, audioMinutes) > minutes)
      return "audio minutes used up or not set";
    return null;
  }

  return { usage, record, refusal };
}

module.exports = { createEarUsage };
