/**
 * FRIDAY · notification centre
 *
 * One place for everything FRIDAY needs to tell the owner: warnings, health
 * problems, approvals waiting on a decision, task failures, background-cycle
 * results, upgrades and anything else that needs attention.
 *
 * Everything published here comes from a real FRIDAY subsystem — nothing is
 * synthesised for display. The store is event-driven (no polling), keeps a
 * bounded history and persists through `persist.ts` so the list survives a
 * restart of the installed EXE.
 */

import { readLocalState, restoreFromDisk, writeState } from "./persist";
import {
  AckBook,
  RAISE_COOLDOWN_MS,
  classifyNotice,
  levelRank,
  noticeKey,
  shouldReRaise,
  type AckRecord,
} from "./notification-policy";
import type { StageItem } from "./stage";
import {
  notificationAllowed,
  alertsAudible,
  playAlertSound,
  prefOn,
  showDesktopToast,
} from "./settings-runtime";
import { dispatchPluginHook } from "./plugin-hooks";

/** Plugins may know which part of FRIDAY speaks and whether the owner cares; what a notice says stays here. */
const tellPlugins = (
  item: Notification,
  outcome: "shown" | "opened" | "dismissed",
  at = Date.now(),
) => dispatchPluginHook("on-notice", { source: item.source, level: item.level, outcome, at });

const NAMESPACE = "friday.notifications";
const MAX_ITEMS = 120;

export type NotifyLevel = "info" | "success" | "warn" | "error" | "action";

/** A notice route as a navigation: its path, and the search of a deep link (`/settings?section=updates&tab=root`). */
export function routeTarget(route: string): { to: string; search?: Record<string, string> } {
  const at = route.indexOf("?");
  if (at < 0) return { to: route };
  const search = Object.fromEntries(new URLSearchParams(route.slice(at + 1)).entries());
  return { to: route.slice(0, at) || "/", ...(Object.keys(search).length ? { search } : {}) };
}

/** Something FRIDAY wants to *show* on the main screen with this alert. */
export type NotificationPresentation = Omit<StageItem, "id" | "at">;

export type Notification = {
  id: string;
  level: NotifyLevel;
  title: string;
  detail: string;
  /** Which FRIDAY subsystem raised it (doctor, governance, tasks, network…). */
  source: string;
  at: number;
  read: boolean;
  /** Optional in-app route the owner should open to deal with it. */
  route?: string;
  /** Optional visual FRIDAY can put on the main screen (image, chart, file…). */
  present?: NotificationPresentation;
  /** FRIDAY's own explanation + instructions, generated on demand. */
  advice?: string;
  /** `<source>:<subject>`: the condition this row stands for, without status or counts. */
  key?: string;
  /** A row about a live condition (a Doctor row, a health check). Only these are re-checked after a restart. */
  condition?: boolean;
  /** Kept from the last session, not yet re-confirmed by the settle scan: hidden from the list and the badge. */
  stale?: boolean;
};

export type NotificationsState = {
  items: Notification[];
  unread: number;
  /** Owner switch on the title strip: when off nothing new is recorded. */
  enabled: boolean;
};

type Persisted = {
  items: Notification[];
  enabled: boolean;
  acks?: Record<string, AckRecord>;
};

/** Sources whose rows describe a live condition that can clear by itself. */
const CONDITION_SOURCES = new Set([
  "doctor",
  "friday",
  "pc health",
  "autonomous core",
  "self-management",
]);
const DIAG_MAX = 100;
const PENDING_MAX = 50;

class Notifications {
  private state: NotificationsState = { items: [], unread: 0, enabled: true };
  private snapshot: NotificationsState = this.state;
  private listeners = new Set<() => void>();
  private hydrated = false;
  private acks = new AckBook();
  /** While held (boot not finished), pushes wait here and are not stored, counted or shown. */
  private held = false;
  private pending: Array<Parameters<Notifications["push"]>[0]> = [];
  private raisedAt = new Map<string, number>();
  /** Internal-noise notices: kept for Diagnostics, never shown, never counted. */
  readonly diag: Array<{ at: number; id: string; title: string }> = [];

  subscribe = (fn: () => void) => {
    this.hydrate();
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    const local = readLocalState<Persisted>(NAMESPACE);
    if (local) this.apply(local);
    restoreFromDisk<Persisted>(NAMESPACE, (value) => {
      // Disk wins only when it holds more history than the local mirror.
      if ((value?.items?.length ?? 0) >= this.state.items.length) this.apply(value);
    });
    this.emit();
  }

  private apply(value: Persisted) {
    if (!value) return;
    if (Array.isArray(value.items)) {
      // A row about a live condition that was true last session is not known to be true now: it waits, hidden,
      // for the settle scan to confirm it (see `confirm` and `sweepStale`).
      this.state.items = value.items
        .slice(0, MAX_ITEMS)
        .map((item) =>
          item.condition && !this.hydratedLive.has(item.id) ? { ...item, stale: true } : item,
        );
    }
    if (typeof value.enabled === "boolean") this.state.enabled = value.enabled;
    if (value.acks) this.acks = new AckBook(value.acks);
    this.recount();
  }

  /** Ids pushed in this session: never marked stale by a later disk restore. */
  private hydratedLive = new Set<string>();

  private recount() {
    this.state.unread = this.state.items.filter((i) => !i.read && !i.stale).length;
  }

  private persist() {
    writeState(NAMESPACE, {
      items: this.state.items,
      enabled: this.state.enabled,
      acks: this.acks.toJSON(),
    } as Persisted);
  }

  private emit() {
    this.recount();
    this.snapshot = { ...this.state, items: this.state.items.filter((i) => !i.stale) };
    this.listeners.forEach((l) => l());
  }

  /**
   * Record something FRIDAY wants the owner to know. `id` is stable per event
   * so the same finding never stacks up twice; re-publishing refreshes it.
   */
  push(input: {
    id: string;
    level: NotifyLevel;
    title: string;
    detail?: string;
    source: string;
    route?: string;
    present?: NotificationPresentation;
    /** The notice carries a button (Restart now, Undo): the owner is asked to do something. */
    hasAction?: boolean;
    /** A summary row: recorded already read, with no sound, voice or system notification. */
    quiet?: boolean;
  }): void {
    this.hydrate();
    if (!this.state.enabled) return;
    if (this.held) {
      // Boot is not over: nothing is stored, counted or shown yet. The newest copy of each id waits in memory.
      this.pending = this.pending
        .filter((p) => p.id !== input.id)
        .concat(input)
        .slice(-PENDING_MAX);
      return;
    }
    if (
      classifyNotice({
        id: input.id,
        source: input.source,
        level: input.level,
        title: input.title,
        ...(input.route ? { route: input.route } : {}),
        ...(input.hasAction ? { hasAction: true } : {}),
      }) === "internal-noise"
    ) {
      this.diag.unshift({ at: Date.now(), id: input.id, title: input.title });
      this.diag.length = Math.min(this.diag.length, DIAG_MAX);
      return;
    }
    if (!notificationAllowed(input.source, input.level)) return;
    const now = Date.now();
    const key = noticeKey(input.source, input.id);
    const existing =
      this.state.items.find((i) => i.id === input.id) ??
      this.state.items.find((i) => i.key === key);
    // The same condition under another status (doctor:kernel:Warning, then :Missing) is one notice.
    const raise = shouldReRaise(existing, { level: input.level, title: input.title });
    if (existing && !raise) {
      // Nothing worse: refresh the detail in place (a count changed) without alerting again.
      const wasStale = Boolean(existing.stale);
      const detailChanged = input.detail !== undefined && existing.detail !== input.detail;
      if (wasStale) {
        // The settle scan confirmed it: it is real again.
        delete existing.stale;
        this.hydratedLive.add(existing.id);
      }
      if (detailChanged) existing.detail = input.detail ?? "";
      if (wasStale || detailChanged) {
        this.persist();
        this.emit();
      }
      return;
    }
    if (!existing && this.acks.quiet(key, input.level, now)) return;
    const last = this.raisedAt.get(key);
    if (existing && last !== undefined && now - last < RAISE_COOLDOWN_MS && !raise) return;
    this.raisedAt.set(key, now);
    if (this.raisedAt.size > 300) this.raisedAt.delete(this.raisedAt.keys().next().value as string);
    this.hydratedLive.add(input.id);
    const item: Notification = {
      id: input.id,
      level: input.level,
      title: input.title,
      detail: input.detail ?? "",
      source: input.source,
      at: now,
      read: Boolean(input.quiet),
      key,
      ...(CONDITION_SOURCES.has(input.source.toLowerCase()) ? { condition: true } : {}),
      ...(input.route ? { route: input.route } : {}),
      ...(input.present ? { present: input.present } : {}),
    };
    if (existing) {
      // Keep an explanation FRIDAY already produced for this same condition.
      if (existing.advice) item.advice = existing.advice;
      this.state.items = this.state.items.filter((i) => i !== existing);
    }
    this.state.items = [item, ...this.state.items].slice(0, MAX_ITEMS);
    this.persist();
    this.emit();
    if (input.quiet) return;
    tellPlugins(item, "shown", now);
    if (alertsAudible() && prefOn("sounds", false) && item.level !== "info") playAlertSound();
    if (
      alertsAudible() &&
      prefOn("speakAlerts", false) &&
      (item.level === "error" || item.level === "action" || item.level === "warn")
    ) {
      // The voice library is a large module: it loads when the first alert is spoken, not with the first screen.
      void import("./voice-library")
        .then((library) => library.speakSample(item.title, library.activeVoiceSettings()))
        .catch(() => {
          /* speech is best-effort */
        });
    }
    showDesktopToast(item.title, item.detail);
  }

  /** Boot is running: pushes wait in memory. Idempotent. */
  hold(): void {
    this.held = true;
  }

  /** Boot and start-up are over: what waited is recorded now, through the same rules as a live push. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    const waiting = this.pending;
    this.pending = [];
    for (const input of waiting) this.push(input);
  }

  /** The cause cleared (a Doctor row is Ready, the kernel answers): drop the rows and let a return be news again. */
  resolve(keyPrefix: string): void {
    this.hydrate();
    const matches = (i: Notification) => {
      const key = i.key ?? noticeKey(i.source, i.id);
      return (
        key === keyPrefix ||
        key.startsWith(`${keyPrefix}:`) ||
        i.id === keyPrefix ||
        i.id.startsWith(`${keyPrefix}:`)
      );
    };
    const before = this.state.items.length;
    this.state.items = this.state.items.filter((i) => !matches(i));
    this.acks.clear(keyPrefix);
    this.pending = this.pending.filter(
      (p) => p.id !== keyPrefix && !p.id.startsWith(`${keyPrefix}:`),
    );
    if (this.state.items.length !== before) {
      this.persist();
      this.emit();
    }
  }

  /** The settle scan after boot: delete every row from a previous session that nothing re-confirmed. */
  sweepStale(): void {
    if (!this.state.items.some((i) => i.stale)) return;
    this.state.items = this.state.items.filter((i) => !i.stale);
    this.persist();
    this.emit();
  }

  /** Store FRIDAY's explanation/instructions for one alert. */
  attachAdvice(id: string, advice: string): void {
    const item = this.state.items.find((i) => i.id === id);
    if (!item || !advice.trim()) return;
    item.advice = advice.trim();
    this.persist();
    this.emit();
  }

  markRead(id: string): void {
    const item = this.state.items.find((i) => i.id === id);
    if (!item || item.read) return;
    item.read = true;
    this.acknowledge(item);
    tellPlugins(item, "opened");
    this.persist();
    this.emit();
  }

  markAllRead(): void {
    if (!this.state.items.some((i) => !i.read)) return;
    this.state.items = this.state.items.map((i) => ({ ...i, read: true }));
    for (const i of this.state.items) this.acknowledge(i);
    this.persist();
    this.emit();
  }

  private acknowledge(item: Notification): void {
    if (item.condition || levelRank(item.level) >= 1)
      this.acks.acknowledge(item.key ?? noticeKey(item.source, item.id), item.level, Date.now());
  }

  dismiss(id: string): void {
    const gone = this.state.items.find((i) => i.id === id);
    if (gone) {
      this.acknowledge(gone);
      // Closed after it was read is only tidying up; closed unread says he did not want it.
      if (!gone.read) tellPlugins(gone, "dismissed");
    }
    this.state.items = this.state.items.filter((i) => i.id !== id);
    this.persist();
    this.emit();
  }

  clear(): void {
    this.state.items = [];
    this.persist();
    this.emit();
  }

  setEnabled(enabled: boolean): void {
    this.hydrate();
    if (this.state.enabled === enabled) return;
    this.state.enabled = enabled;
    this.persist();
    this.emit();
  }

  toggle(): void {
    this.setEnabled(!this.state.enabled);
  }
}

export const notifications = new Notifications();
