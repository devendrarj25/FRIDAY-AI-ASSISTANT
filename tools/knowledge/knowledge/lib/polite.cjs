// FRIDAY · tools/knowledge/knowledge · lib/polite
//
// Good manners for the free public services (maps, alerts, space, food): one line of requests per host with the gap
// and the budget that service publishes, a pause after "too many requests" or a refusal, and a User-Agent that names
// the program and where to read about it. It sits on lib/net (address guard, size cap, workspace cache); an answer
// that came from the cache costs a service nothing and is never counted. The state is shared by every toolkit, because
// the limits are per address, not per toolkit. Tests pass their own `gate`.
const { WIKIMEDIA_UA: USER_AGENT } = require("./knowledge.cjs");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * The published limits, by host. `gapMs` is the least time between two requests; `budget` is `[requests, windowMs]`.
 *   Nominatim and the FOSSGIS router: at most 1 request a second for the whole app.
 *   Launch Library: 15 requests an hour. Open Food Facts: 15 product reads and 10 searches a minute (one budget of 10).
 *   JPL: one request at a time.
 */
const LIMITS = Object.freeze({
  "nominatim.openstreetmap.org": { gapMs: 1100 },
  "routing.openstreetmap.de": { gapMs: 1100 },
  "ll.thespacedevs.com": { gapMs: SECOND, budget: [14, HOUR] },
  "world.openfoodfacts.org": { gapMs: SECOND, budget: [10, MINUTE] },
  "search.openfoodfacts.org": { gapMs: SECOND, budget: [10, MINUTE] },
  "ssd-api.jpl.nasa.gov": { gapMs: SECOND },
});
const DEFAULT_LIMIT = Object.freeze({ gapMs: 250 });
const KEPT_ANSWERS = 40;

const minutesText = (ms) => {
  if (ms < MINUTE) return "a minute";
  const minutes = Math.ceil(ms / MINUTE);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
};

function createGate({ now = Date.now, sleep, limits = LIMITS } = {}) {
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const hosts = new Map();
  const answers = new Map();
  /** The pause a refusal earned, by lane: a host, or one part of it that is refused on its own (a search page). */
  const pauses = new Map();

  function stateOf(host) {
    if (!hosts.has(host)) hosts.set(host, { line: Promise.resolve(), last: 0, hits: [] });
    return hosts.get(host);
  }

  function keep(key, answer) {
    answers.delete(key);
    answers.set(key, { at: now(), answer });
    while (answers.size > KEPT_ANSWERS) answers.delete(answers.keys().next().value);
  }

  /** The last good answer of this session for the same request, marked as old. */
  function older(key) {
    const row = answers.get(key);
    return row ? { ...row.answer, cached: true, stale: true } : null;
  }

  async function turn({ host, lane, key, ttlMs, send, remember }) {
    const state = stateOf(host);
    const limit = limits[host] || DEFAULT_LIMIT;
    const known = answers.get(key);
    if (known && now() - known.at < ttlMs) return { ...known.answer, cached: true };
    const pausedUntil = pauses.get(lane)?.until || 0;
    if (pausedUntil > now())
      return (
        older(key) || {
          ok: false,
          rateLimited: true,
          error: `${host} asked for a pause. Try again in about ${minutesText(pausedUntil - now())}.`,
        }
      );
    if (limit.budget) {
      const [most, windowMs] = limit.budget;
      state.hits = state.hits.filter((at) => now() - at < windowMs);
      if (state.hits.length >= most)
        return (
          older(key) || {
            ok: false,
            rateLimited: true,
            error: `${host} allows only ${most} requests in ${windowMs === HOUR ? "an hour" : "a minute"}. Try again in about ${minutesText(state.hits[0] + windowMs - now())}.`,
          }
        );
    }
    const wait = state.last + limit.gapMs - now();
    if (state.last && wait > 0) await pause(wait);
    const before = state.last;
    const at = now();
    state.last = at;
    state.hits.push(at);
    const answer = await send();
    if (answer.ok && answer.cached && !answer.stale) {
      // The workspace cache answered: nothing went out.
      state.last = before;
      state.hits.pop();
    } else state.last = now();
    if (answer.ok) {
      if (!answer.stale) {
        pauses.delete(lane);
        // A cached answer's age is unknown here, so only a fresh one is remembered.
        if (!answer.cached && remember) keep(key, answer);
      }
      return answer;
    }
    if (answer.status === 429 || answer.status === 503 || answer.status === 403) {
      const strikes = (pauses.get(lane)?.strikes || 0) + 1;
      pauses.set(lane, {
        strikes,
        until: now() + Math.min(15 * MINUTE, MINUTE * 2 ** (strikes - 1)),
      });
      return older(key) || answer;
    }
    return answer.offline ? older(key) || answer : answer;
  }

  /**
   * Runs `ask.send` when it is this host's turn; one host never has two requests in the air. `ask` is `{ host, lane,
   * key, ttlMs, send, remember }`.
   */
  function run(ask) {
    const state = stateOf(ask.host);
    const mine = state.line.then(() => turn(ask));
    state.line = mine.then(
      () => undefined,
      () => undefined,
    );
    return mine;
  }

  return { run };
}

const SHARED = createGate();

/**
 * `net` (lib/net createNet) behind the gate: the same getJson and getText, one host at a time. Two more options: `lane`
 * names a part of a host that is refused on its own, and `remember: false` keeps a big answer out of memory.
 */
function politely(net, deps = {}) {
  const gate = deps.gate || SHARED;
  const ask =
    (method) =>
    (url, options = {}) => {
      // The key carries the workspace, so one workspace never answers from another's session copy.
      const key = `${deps.root || ""}|${options.cacheKey || url}`;
      const { lane, remember = true, ...rest } = options;
      const host = new URL(url).host;
      return gate.run({
        host,
        lane: lane ? `${host}#${lane}` : host,
        key,
        ttlMs: Number(options.ttlMs) || 0,
        remember,
        send: () =>
          net[method](url, {
            ...rest,
            headers: { "user-agent": USER_AGENT, ...(options.headers || {}) },
          }),
      });
    };
  return { ...net, getJson: ask("getJson"), getText: ask("getText") };
}

module.exports = { politely, createGate, LIMITS, USER_AGENT, SECOND, MINUTE, HOUR };
