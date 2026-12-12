/**
 * FRIDAY · calm notices from the PC reliability report
 *
 * A pure decision: which reliability rows are worth one short line to the owner. A row is raised
 * only when it turns worse than it was, and a row that was already bad when FRIDAY first looked
 * is raised once. The same row is not raised again inside the quiet window, however often the
 * shared poller publishes a report. Nothing here reads the machine or starts a timer.
 */

import { considerLifeTrigger } from "./assistant-conduct";
import type { ReliabilityItem, ReliabilityReport } from "./self-atlas";

export const NOTICE_QUIET_MS = 6 * 60 * 60 * 1000;

const RANK = { unknown: 0, ok: 0, warn: 1, bad: 2 } as const;

export type AtlasNotice = {
  id: string;
  level: "warn" | "error" | "info";
  title: string;
  detail: string;
};

export type NoticeMemory = {
  last: Map<string, ReliabilityItem["state"]>;
  raisedAt: Map<string, number>;
};

export const newNoticeMemory = (): NoticeMemory => ({ last: new Map(), raisedAt: new Map() });

/** One short line: what, how bad, where to look. */
const line = (item: ReliabilityItem): string => {
  const apps = item.apps?.length ? ` (${item.apps.map((app) => app.app).join(", ")})` : "";
  return `${item.detail}${apps}`.slice(0, 200);
};

export function atlasNotices(
  report: ReliabilityReport | null,
  memory: NoticeMemory,
  now: number,
): AtlasNotice[] {
  if (!report || !report.supported) return [];
  const out: AtlasNotice[] = [];
  for (const item of report.items) {
    const before = memory.last.get(item.id);
    memory.last.set(item.id, item.state);
    const rank = RANK[item.state];
    if (rank === 0) {
      memory.raisedAt.delete(item.id);
      continue;
    }
    const worse = before === undefined || RANK[before] < rank;
    if (!worse) continue;
    const raised = memory.raisedAt.get(item.id);
    if (raised !== undefined && now - raised < NOTICE_QUIET_MS) continue;
    memory.raisedAt.set(item.id, now);
    out.push({
      id: `reliability:${item.id}:${item.state}`,
      level: item.state === "bad" ? "error" : "warn",
      title: `${item.label}: ${item.state === "bad" ? "needs attention" : "worth a look"}`,
      detail: line(item),
    });
  }
  return out;
}

/* ------------------------------------------------------------ anticipation */

/**
 * Things FRIDAY can see coming and say once, calmly, before they cost the owner time: a model download
 * that will not fit, a heavy run on a low battery, a local runner that keeps tripping, a fault that keeps
 * coming back, a safe capability that is off and would help. This is a pure decision over a reading the
 * health review already took (it reads nothing and starts no timer). Every line goes through the same
 * conduct gate as any unsolicited line: Stop everything, Ask-every-time, quiet hours, the budget per window
 * and the data guard. A capability is only ever suggested, never enabled.
 */

export const CAPABILITY_QUIET_MS = 7 * 24 * 60 * 60 * 1000;
/** Free space kept after a planned download, in GB. */
export const DISK_MARGIN_GB = 5;
export const BATTERY_HEAVY_BELOW = 0.3;
export const BREAKER_TRIPS_TO_SAY = 2;
export const PATTERN_COUNT_TO_SAY = 3;
const MAX_PER_LOOK = 2;

export type RunnerWatch = {
  id: string;
  name: string;
  breaker: "closed" | "open" | "half-open";
};

export type PatternWatch = {
  fingerprint: string;
  kind: string;
  count: number;
  suggestion: string;
};

export type OfferableCapability = { id: string; name: string; why: string };

export type AnticipationInput = {
  now: number;
  hour: number;
  diskFreeGb: number | null;
  /** Size of a model download the owner has planned or asked for, in GB; null when none. */
  plannedDownloadGb: number | null;
  battery: { level: number; charging: boolean } | null;
  heavyRunPlanned: boolean;
  runners: readonly RunnerWatch[];
  patterns: readonly PatternWatch[];
  offerable: readonly OfferableCapability[];
  /** A change the health review saw against the last look (a new GPU, a runner that is gone). */
  drift?: readonly { id: string; title: string; detail: string }[];
  level: "strict" | "balanced" | "trusted" | "full";
  halted: boolean;
  /** The owner's own quiet hours. */
  quiet: boolean;
  /** False while the owner has muted suggestions of this kind. */
  mayOfferCapability?: boolean;
};

export type AnticipationMemory = {
  raisedAt: Map<string, number>;
  /** Per runner: whether its breaker was open at the last look, and how many times it has tripped. */
  breaker: Map<string, { open: boolean; trips: number }>;
  offeredAt: number[];
};

export const newAnticipationMemory = (): AnticipationMemory => ({
  raisedAt: new Map(),
  breaker: new Map(),
  offeredAt: [],
});

const clean = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 160);

export function anticipationNotices(
  input: AnticipationInput,
  memory: AnticipationMemory,
): AtlasNotice[] {
  const candidates: { id: string; quietMs: number; notice: Omit<AtlasNotice, "id"> }[] = [];

  const free = input.diskFreeGb;
  const need = input.plannedDownloadGb;
  if (free !== null && need !== null && need > 0 && free < need + DISK_MARGIN_GB) {
    candidates.push({
      id: "anticipate:disk",
      quietMs: NOTICE_QUIET_MS,
      notice: {
        level: "warn",
        title: "Disk space before a model download",
        detail: `${free.toFixed(1)} GB is free and the planned download needs about ${need.toFixed(1)} GB. Clear some space first, or pick a smaller model.`,
      },
    });
  }

  const battery = input.battery;
  if (
    battery &&
    !battery.charging &&
    battery.level <= BATTERY_HEAVY_BELOW &&
    input.heavyRunPlanned
  ) {
    candidates.push({
      id: "anticipate:battery",
      quietMs: NOTICE_QUIET_MS,
      notice: {
        level: "warn",
        title: "Battery is low for a heavy run",
        detail: `The battery is at ${Math.round(battery.level * 100)}% and a heavy run is planned. Plug in first, or I keep to light work.`,
      },
    });
  }

  for (const runner of input.runners) {
    const row = memory.breaker.get(runner.id) ?? { open: false, trips: 0 };
    const open = runner.breaker === "open";
    if (open && !row.open) row.trips += 1;
    row.open = open;
    memory.breaker.set(runner.id, row);
    if (row.trips >= BREAKER_TRIPS_TO_SAY) {
      candidates.push({
        id: `anticipate:runner:${runner.id}`,
        quietMs: NOTICE_QUIET_MS,
        notice: {
          level: "warn",
          title: `${clean(runner.name)} keeps failing`,
          detail: `${clean(runner.name)} has tripped its breaker ${row.trips} times. I am routing around it. Ask me to look into it when you are ready.`,
        },
      });
    }
  }

  for (const pattern of input.patterns) {
    if (pattern.count < PATTERN_COUNT_TO_SAY) continue;
    candidates.push({
      id: `anticipate:pattern:${pattern.fingerprint}`,
      quietMs: NOTICE_QUIET_MS,
      notice: {
        level: "warn",
        title: `The same ${clean(pattern.kind)} fault came back`,
        detail: `It has happened ${pattern.count} times. A proposed fix (${clean(pattern.suggestion)}) is waiting in Self-management for your review.`,
      },
    });
  }

  for (const found of input.drift ?? []) {
    candidates.push({
      id: `anticipate:drift:${found.id}`,
      quietMs: NOTICE_QUIET_MS,
      notice: { level: "info", title: clean(found.title), detail: clean(found.detail) },
    });
  }

  if (input.mayOfferCapability !== false) {
    const first = input.offerable[0];
    if (first) {
      candidates.push({
        id: `anticipate:capability:${first.id}`,
        quietMs: CAPABILITY_QUIET_MS,
        notice: {
          level: "info",
          title: `${clean(first.name)} could help`,
          detail: `${clean(first.name)} is installed but off. ${clean(first.why)} Say the word and I will tell you how to turn it on. I will not turn it on myself.`,
        },
      });
    }
  }

  const out: AtlasNotice[] = [];
  for (const candidate of candidates) {
    if (out.length >= MAX_PER_LOOK) break;
    const raised = memory.raisedAt.get(candidate.id);
    if (raised !== undefined && input.now - raised < candidate.quietMs) continue;
    const gate = considerLifeTrigger({
      kind: "reminder",
      now: input.now,
      offeredAt: memory.offeredAt,
      level: input.level,
      halted: input.halted,
      quiet: input.quiet,
      hour: input.hour,
      text: candidate.notice.detail,
    });
    memory.offeredAt = gate.offeredAt;
    if (!gate.offer) {
      // A held line is not marked raised: it may be said later, once the gate opens.
      if (gate.reason === "halted" || gate.reason === "ask" || gate.reason === "quiet") break;
      continue;
    }
    memory.raisedAt.set(candidate.id, input.now);
    out.push({ id: candidate.id, ...candidate.notice });
  }
  return out;
}
