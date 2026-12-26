/**
 * The three numbers of the HUD that live in the main process: how often a tool ran today, how many tokens the models
 * used today, and what starts by itself (the automations). One shared read for every card and the status row.
 *
 * It follows events: a finished tool run, a change of the usage ledger, a change of an automation's owner. Beside them
 * one look a minute keeps "today" right after midnight. While the window is not on screen nothing is read; what changed
 * meanwhile is read once when it is back. A value that was never read is null, and the HUD shows a dash for it.
 */
import { readToolUsage } from "./capability-trees";
import { desktopApi, whenBootDone } from "./desktop";
import { livePoller } from "./live-poll";
import { isUiVisible, onUiVisibility } from "./visibility-store";

/** The last thing of a kind that ran, by the id of the capability list ("skills/office/minutes"). */
export type LastUsed = { id: string; at: number };

export type HudFacts = {
  /** Runs since local midnight, from the run log every tool, skill and plugin writes to. */
  callsToday: number | null;
  /** Newest run of each tree ("tools", "skills", "plugins", "agents", "modules", "workflows"). */
  lastUsed: Readonly<Record<string, LastUsed>>;
  /** Tokens of every model since midnight, from the usage ledger. */
  tokensToday: number | null;
  automations: {
    on: number;
    next: { name: string; at: number } | null;
    last: { name: string; ok: boolean; at: number } | null;
  } | null;
};

export const NO_FACTS: HudFacts = {
  callsToday: null,
  lastUsed: {},
  tokensToday: null,
  automations: null,
};

type Usage = { today?: unknown; toolkits?: Record<string, { lastAt?: number | null }> } | null;

/** The run log's own summary as the HUD needs it. Pure. */
export function toolFacts(usage: Usage): Pick<HudFacts, "callsToday" | "lastUsed"> {
  const today = Number(usage?.today);
  const lastUsed: Record<string, LastUsed> = {};
  for (const [id, row] of Object.entries(usage?.toolkits ?? {})) {
    const at = Number(row?.lastAt) || 0;
    const tree = id.split("/")[0] ?? "";
    if (at > 0 && tree && at > (lastUsed[tree]?.at ?? 0)) lastUsed[tree] = { id, at };
  }
  return { callsToday: usage && Number.isFinite(today) ? today : null, lastUsed };
}

type AutomationLike = {
  name: string;
  on: boolean;
  nextAfter: (after: number) => number | null;
  last: { at: number; ok: boolean } | null;
};

/** How many start by themselves, which one is next and how the last one ended. Pure. */
export function automationFacts(
  rows: readonly AutomationLike[],
  now: number,
): NonNullable<HudFacts["automations"]> {
  let next: { name: string; at: number } | null = null;
  let last: { name: string; ok: boolean; at: number } | null = null;
  let on = 0;
  for (const row of rows) {
    if (row.on) on += 1;
    const at = row.on ? row.nextAfter(now) : null;
    if (at !== null && (!next || at < next.at)) next = { name: row.name, at };
    if (row.last && (!last || row.last.at > last.at))
      last = { name: row.name, ok: row.last.ok, at: row.last.at };
  }
  return { on, next, last };
}

type Source = "tools" | "tokens" | "automations";
/** The shortest pause between two reads of one source: a burst of events is one read. */
export const FACT_GAP_MS: Record<Source, number> = {
  tools: 1000,
  tokens: 1000,
  automations: 60_000,
};
const LOOK_AGAIN_MS = 60_000;
/** The first look at the automations waits this long after the boot screen: it opens every owner's list. */
const FIRST_AUTOMATIONS_MS = 8000;

export type HudFactsEnv = {
  read: { [K in Source]: () => Promise<Partial<HudFacts> | null> };
  /** Calls back with the source that changed; returns the way to stop listening. */
  listen: (changed: (source: Source) => void) => () => void;
  /** Calls the function about once a minute while the window is on screen. */
  everyMinute: (fn: () => void) => () => void;
  /** Calls the function once the page has settled after the start. */
  settled: (fn: () => void) => () => void;
  visible: () => boolean;
  onVisible: (fn: () => void) => () => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export function createHudFacts(env: HudFactsEnv) {
  let facts: HudFacts = NO_FACTS;
  const listeners = new Set<() => void>();
  const readAt: Partial<Record<Source, number>> = {};
  const timers: Partial<Record<Source, unknown>> = {};
  const reading = new Set<Source>();
  const waiting = new Set<Source>();
  let stops: Array<() => void> = [];
  const sources: Source[] = ["tools", "tokens", "automations"];

  const read = async (source: Source): Promise<void> => {
    if (reading.has(source)) {
      waiting.add(source);
      return;
    }
    reading.add(source);
    waiting.delete(source);
    readAt[source] = env.now();
    // A read that failed keeps the last known value; the next event or minute tries again.
    const patch = await env.read[source]().catch(() => null);
    reading.delete(source);
    if (patch && listeners.size > 0) {
      const next = { ...facts, ...patch };
      if (JSON.stringify(next) !== JSON.stringify(facts)) {
        facts = next;
        for (const listener of [...listeners]) listener();
      }
    }
    if (waiting.has(source) && listeners.size > 0) ask(source);
  };

  const ask = (source: Source): void => {
    if (!env.visible()) {
      waiting.add(source);
      return;
    }
    if (timers[source] !== undefined) return;
    const last = readAt[source];
    const wait = last === undefined ? 0 : FACT_GAP_MS[source] - (env.now() - last);
    if (wait <= 0) {
      void read(source);
      return;
    }
    timers[source] = env.setTimer(() => {
      delete timers[source];
      ask(source);
    }, wait);
  };

  const start = () => {
    ask("tools");
    ask("tokens");
    stops = [
      env.settled(() => ask("automations")),
      env.listen(ask),
      env.everyMinute(() => {
        for (const source of sources)
          if (source !== "automations" || readAt.automations !== undefined) ask(source);
      }),
      env.onVisible(() => {
        for (const source of [...waiting]) ask(source);
      }),
    ];
  };
  const stop = () => {
    for (const off of stops) off();
    stops = [];
    for (const source of sources) {
      if (timers[source] !== undefined) env.clearTimer(timers[source]);
      delete timers[source];
    }
    waiting.clear();
  };

  return {
    getSnapshot: (): HudFacts => facts,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) stop();
      };
    },
  };
}

type Bridge = {
  modelLiveStatus?: () => Promise<{ totals?: { todayTokens?: number } } | null>;
  onModelUsageChanged?: (cb: () => void) => () => void;
  onToolRunsChanged?: (cb: () => void) => () => void;
  onCapabilitiesChanged?: (cb: () => void) => () => void;
};
const bridge = () => desktopApi() as unknown as Bridge | null;

const pageEnv = (): HudFactsEnv => ({
  read: {
    tools: async () => {
      const usage = bridge() ? await readToolUsage() : null;
      return usage ? toolFacts(usage as unknown as Usage) : null;
    },
    tokens: async () => {
      const live = await bridge()?.modelLiveStatus?.();
      const tokens = Number(live?.totals?.todayTokens);
      return live && Number.isFinite(tokens) ? { tokensToday: tokens } : null;
    },
    // Every owner of an automation stands behind this import: it is loaded on first use, never with the first screen.
    automations: async () => {
      if (!bridge()) return null;
      const { loadAutomations } = await import("./automations-host");
      const { rows } = await loadAutomations();
      return { automations: automationFacts(rows, Date.now()) };
    },
  },
  listen: (changed) => {
    const stops = [
      bridge()?.onToolRunsChanged?.(() => changed("tools")),
      bridge()?.onModelUsageChanged?.(() => changed("tokens")),
      bridge()?.onCapabilitiesChanged?.(() => changed("automations")),
    ];
    let left = false;
    if (bridge())
      void Promise.all([import("./personal-desk"), import("./self/agent-run-store")]).then(
        ([{ personalDesk }, { agentRuns }]) => {
          if (left) return;
          stops.push(
            personalDesk.subscribe(() => changed("automations")),
            agentRuns.subscribe(() => changed("automations")),
          );
        },
        () => undefined,
      );
    return () => {
      left = true;
      for (const off of stops) off?.();
    };
  },
  everyMinute: (fn) =>
    livePoller().subscribe("hud.facts", async () => fn(), LOOK_AGAIN_MS, undefined, false),
  settled: (fn) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = whenBootDone(() => {
      timer = setTimeout(fn, FIRST_AUTOMATIONS_MS);
    });
    return () => {
      off();
      if (timer !== null) clearTimeout(timer);
    };
  },
  visible: isUiVisible,
  onVisible: (fn) => onUiVisibility((visible) => visible && fn()),
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** The one shared store of the page. */
export const hudFactsStore = createHudFacts(pageEnv());
