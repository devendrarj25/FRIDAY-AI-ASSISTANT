/**
 * FRIDAY · what starts a workflow besides the owner and the clock
 *
 * A file that arrives, FRIDAY or the screen being opened, the battery, the internet, something copied, an event in the
 * calendar, a program in front, another workflow. The news comes from what FRIDAY already watches (the sense feed, each
 * sense behind its own switch, and the shared-folder look); the minute job that also brings reminders does the rest.
 * There is no timer, no listener of its own and no address on the internet that could start one.
 *
 * What an event says (a file name, copied text, a window title) is data for the steps, never an instruction. Every start
 * goes the same way as a schedule: a workflow that only reads runs, one that changes something waits for the yes.
 */
import type { WorkflowPackManifest } from "../brain/workflow-forge";
import type { WorkflowRunRecord } from "../brain/workflow-engine";
import { normalizeTriggers, type TriggerKind, type WorkflowTrigger } from "../brain/workflow-model";
import { formerIdOf, heldFor } from "../moved-ids";
import { readLocalState, writeState } from "../persist";
import { describeSchedule, runDueWorkflows, startByItself } from "./workflow-schedule";
import type { ScheduleGate, ScheduleHost, StartReason } from "./workflow-schedule";

const KEY = "friday.workflow-triggers.v1";
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** After this many failures in a row a workflow no longer starts by itself. */
export const PAUSE_AFTER = 3;
/** What a workflow writes itself does not start it again. */
const OWN_ECHO_MS = 60_000;

export type TriggerEvent = { kind: TriggerKind; at: number; data: Record<string, unknown> };

type TriggerState = {
  /** When each trigger last started its workflow. */
  fired: Record<string, number>;
  /** Failures in a row of runs that started by themselves. */
  failures: Record<string, number>;
  paused: Record<string, number>;
};

const emptyState = (): TriggerState => ({ fired: {}, failures: {}, paused: {} });
function readTriggerState(): TriggerState {
  const stored = readLocalState<Partial<TriggerState>>(KEY);
  return { ...emptyState(), ...(stored && typeof stored === "object" ? stored : {}) };
}

/** When FRIDAY stopped starting this workflow by itself, or 0. */
export const workflowPause = (id: string): number => heldFor(readTriggerState().paused, id) ?? 0;
/** The owner turns the triggers of a paused workflow on again. */
export function resumeTriggers(id: string): void {
  const state = readTriggerState();
  for (const one of [id, formerIdOf(id)]) {
    delete state.paused[one];
    delete state.failures[one];
  }
  writeState(KEY, state);
}

/* -------------------------------------------------------------------- the forms */

export type TriggerField = {
  key: keyof WorkflowTrigger;
  label: string;
  type: "text" | "number" | "choice" | "yesno" | "list" | "days";
  required?: boolean;
  options?: string[];
  help?: string;
};
export type TriggerForm = {
  kind: TriggerKind;
  label: string;
  summary: string;
  fields: TriggerField[];
  /** The settings switch of the sense it listens to. */
  needs?: string;
};

export const TRIGGER_FORMS: Record<TriggerKind, TriggerForm> = {
  schedule: {
    kind: "schedule",
    label: "At a time",
    summary: "Daily, on weekdays, every few minutes, monthly, quarterly, yearly.",
    fields: [
      {
        key: "when",
        label: "When",
        type: "text",
        required: true,
        help: "daily 9am, every 15 minutes",
      },
    ],
  },
  file: {
    kind: "file",
    label: "When a file arrives",
    summary: "In a folder you shared with FRIDAY.",
    needs: "senseFolder",
    fields: [
      { key: "folder", label: "Folder", type: "text", required: true },
      { key: "pattern", label: "Name like", type: "text", help: "*.pdf" },
      { key: "quietSeconds", label: "Wait until it is quiet (seconds)", type: "number" },
      { key: "batch", label: "One run for all of them", type: "yesno" },
    ],
  },
  download: {
    kind: "download",
    label: "When a download finishes",
    summary: "A new file in Downloads.",
    needs: "senseDownloads",
    fields: [{ key: "pattern", label: "Name like", type: "text", help: "*.zip" }],
  },
  "app-start": {
    kind: "app-start",
    label: "When FRIDAY starts",
    summary: "Once each time FRIDAY opens.",
    fields: [],
  },
  unlock: {
    kind: "unlock",
    label: "When I unlock the PC",
    summary: "For example the first time after 06:00.",
    needs: "senseLock",
    fields: [{ key: "after", label: "Only after (HH:MM)", type: "text" }],
  },
  return: {
    kind: "return",
    label: "When I come back",
    summary: "After the PC was idle or locked.",
    needs: "senseIdle",
    fields: [],
  },
  battery: {
    kind: "battery",
    label: "Battery",
    summary: "Low, unplugged, or plugged in.",
    fields: [
      { key: "below", label: "Below (percent)", type: "number" },
      { key: "on", label: "Or when it runs on", type: "choice", options: ["battery", "charger"] },
    ],
  },
  network: {
    kind: "network",
    label: "Internet",
    summary: "It comes back, or is gone for a while.",
    fields: [
      {
        key: "on",
        label: "When it is",
        type: "choice",
        options: ["online", "offline"],
        required: true,
      },
      { key: "minutes", label: "For at least (minutes)", type: "number" },
    ],
  },
  clipboard: {
    kind: "clipboard",
    label: "When I copy something",
    summary: "Of one kind, or with a word in it.",
    needs: "senseClipboard",
    fields: [
      {
        key: "like",
        label: "Kind",
        type: "choice",
        options: ["link", "email", "phone", "number", "text"],
      },
      { key: "contains", label: "With the word", type: "text" },
    ],
  },
  calendar: {
    kind: "calendar",
    label: "Before an event",
    summary: "From the calendar you connected.",
    fields: [
      { key: "minutesBefore", label: "Minutes before", type: "number", required: true },
      { key: "matching", label: "Title with", type: "text" },
    ],
  },
  app: {
    kind: "app",
    label: "When a program opens",
    summary: "Its window title comes to the front.",
    needs: "senseForeground",
    fields: [{ key: "matching", label: "Title with", type: "text", required: true }],
  },
  phrase: {
    kind: "phrase",
    label: "When I say it",
    summary: "Your own words, typed or spoken.",
    fields: [{ key: "say", label: "Words", type: "list", required: true }],
  },
  workflow: {
    kind: "workflow",
    label: "After another workflow",
    summary: "When it finished, failed, or both.",
    fields: [
      { key: "ref", label: "Workflow", type: "text", required: true },
      { key: "on", label: "When it", type: "choice", options: ["done", "failed", "any"] },
    ],
  },
};
export const COMMON_TRIGGER_FIELDS: readonly TriggerField[] = [
  { key: "days", label: "Only on", type: "days" },
  { key: "minGapMinutes", label: "Not again within (minutes)", type: "number" },
  { key: "oncePerDay", label: "Once a day", type: "yesno" },
];

/** The settings switch a trigger needs, or "". */
export const triggerNeeds = (trigger: WorkflowTrigger): string =>
  TRIGGER_FORMS[trigger.kind].needs ?? "";

/** One trigger in plain words. */
export function describeTrigger(trigger: WorkflowTrigger, now = Date.now()): string {
  const base = (): string => {
    const quiet = trigger.pattern ? ` like ${trigger.pattern}` : "";
    switch (trigger.kind) {
      case "schedule": {
        const said = describeSchedule(trigger.when ?? "", now);
        return said.ok ? said.meaning : (said.error ?? "");
      }
      case "file":
        return `when a file${quiet} arrives in ${trigger.folder ?? "a folder"}`;
      case "download":
        return `when a download${quiet} finishes`;
      case "app-start":
        return "when FRIDAY starts";
      case "unlock":
        return `when you unlock the PC${trigger.after ? ` after ${trigger.after}` : ""}`;
      case "return":
        return "when you come back to the PC";
      case "battery":
        return trigger.below
          ? `when the battery is below ${trigger.below}%`
          : trigger.on === "charger"
            ? "when the charger is connected"
            : "when the PC runs on battery";
      case "network":
        return trigger.on === "offline"
          ? `when the internet is gone${trigger.minutes ? ` for ${trigger.minutes} minutes` : ""}`
          : "when the internet is back";
      case "clipboard":
        return `when you copy ${trigger.contains ? `text with "${trigger.contains}"` : trigger.like && trigger.like !== "text" ? `a ${trigger.like}` : "text"}`;
      case "calendar":
        return `${trigger.minutesBefore ?? 10} minutes before an event${trigger.matching ? ` with "${trigger.matching}"` : ""}`;
      case "app":
        return `when "${trigger.matching ?? ""}" comes to the front`;
      case "phrase":
        return `when you say "${trigger.say?.[0] ?? ""}"`;
      default:
        return `after the workflow ${trigger.ref?.split("/").pop() ?? ""}${trigger.on === "failed" ? " failed" : trigger.on === "any" ? " ran" : " finished"}`;
    }
  };
  const extra = [
    trigger.days?.length ? `only ${trigger.days.join(", ")}` : "",
    trigger.oncePerDay ? "once a day" : "",
  ].filter(Boolean);
  return `${base()}${extra.length ? ` (${extra.join(", ")})` : ""}`;
}

/* -------------------------------------------------------------------- matching */

const pathKey = (value: unknown) =>
  String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .toLowerCase();

/** `*.pdf`, `invoice*`, or a plain part of the name. No other pattern language. */
export function nameMatches(pattern: string | undefined, name: string): boolean {
  if (!pattern) return true;
  return pattern
    .split(/[,;]/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .some((part) => {
      const text = name.toLowerCase();
      if (!part.includes("*")) return text.includes(part);
      const pieces = part.split("*");
      const first = pieces[0]!;
      const last = pieces.at(-1)!;
      if (!text.startsWith(first) || !text.endsWith(last)) return false;
      if (text.length < first.length + last.length) return false;
      let from = first.length;
      for (const piece of pieces.slice(1, -1)) {
        const at = text.indexOf(piece, from);
        if (at < 0) return false;
        from = at + piece.length;
      }
      return from <= text.length - last.length;
    });
}

const CLIP_KINDS: Record<string, RegExp> = {
  link: /\bhttps?:\/\/\S+/i,
  email: /[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,24}/i,
  phone: /(?:\+?\d[\s-]?){10,13}/,
  number: /^\s*[-+₹$]?\s*\d[\d,.]*\s*%?\s*$/,
};

const minutesOf = (clock: string | undefined): number => {
  const [hour = 0, minute = 0] = String(clock ?? "")
    .split(":")
    .map(Number);
  return hour * 60 + minute;
};

/** Does this trigger fire on this event? */
export function triggerMatches(trigger: WorkflowTrigger, event: TriggerEvent): boolean {
  if (trigger.enabled === false || trigger.kind !== event.kind) return false;
  const at = new Date(event.at);
  if (trigger.days?.length && !trigger.days.includes(DAY_KEYS[at.getDay()]!)) return false;
  const text = String(event.data["text"] ?? "");
  switch (trigger.kind) {
    case "file": {
      const folder = pathKey(trigger.folder);
      const file = pathKey(event.data["file"]);
      const inside = file.startsWith(`${folder}/`) || file.includes(`/${folder}/`);
      return inside && nameMatches(trigger.pattern, String(event.data["name"] ?? ""));
    }
    case "download":
      return nameMatches(trigger.pattern, String(event.data["name"] ?? ""));
    case "unlock":
      return !trigger.after || at.getHours() * 60 + at.getMinutes() >= minutesOf(trigger.after);
    case "battery":
      return trigger.below
        ? event.data["before"] !== undefined &&
            Number(event.data["level"]) < trigger.below &&
            Number(event.data["before"]) >= trigger.below
        : event.data["on"] === (trigger.on === "charger" ? "charger" : "battery");
    case "network":
      return (
        event.data["on"] === (trigger.on === "offline" ? "offline" : "online") &&
        Number(event.data["minutes"] ?? 0) >= (trigger.minutes ?? 0) &&
        Number(event.data["minutesBefore"] ?? -1) < (trigger.minutes ?? 0)
      );
    case "clipboard":
      return (
        (!trigger.like ||
          trigger.like === "text" ||
          (CLIP_KINDS[trigger.like]?.test(text) ?? false)) &&
        (!trigger.contains || text.toLowerCase().includes(trigger.contains.toLowerCase()))
      );
    case "calendar": {
      const left = Number(event.data["minutesLeft"]);
      const before = Number(event.data["minutesLeftBefore"] ?? Number.POSITIVE_INFINITY);
      const wanted = trigger.minutesBefore ?? 10;
      return (
        left <= wanted &&
        before > wanted &&
        (!trigger.matching ||
          String(event.data["title"] ?? "")
            .toLowerCase()
            .includes(trigger.matching.toLowerCase()))
      );
    }
    case "app":
      return (
        Boolean(trigger.matching) && text.toLowerCase().includes(trigger.matching!.toLowerCase())
      );
    case "workflow": {
      const id = String(event.data["id"] ?? "");
      const ref = trigger.ref ?? "";
      return (
        (id === ref || id.endsWith(`/${ref}`)) &&
        (trigger.on === "any" || (trigger.on === "failed") === (event.data["ok"] !== true))
      );
    }
    case "app-start":
    case "return":
      return true;
    default:
      return false;
  }
}

/** A message of the sense feed as a trigger event, or null for one that starts nothing. */
export function fromSense(raw: {
  sense?: unknown;
  at?: unknown;
  text?: unknown;
  path?: unknown;
}): TriggerEvent | null {
  const at = Number(raw.at) || Date.now();
  const text = String(raw.text ?? "");
  const file = String(raw.path ?? "").replace(/\\/g, "/");
  const event = (kind: TriggerKind, data: Record<string, unknown>): TriggerEvent => ({
    kind,
    at,
    data,
  });
  const fileData = () => ({
    file: file || text,
    name: (file || text).split("/").pop() ?? "",
    folder: file.split("/").slice(0, -1).join("/"),
  });
  switch (raw.sense) {
    case "lock":
      return text === "unlocked" ? event("unlock", {}) : null;
    case "idle":
      return text && text !== "idle" ? event("return", {}) : null;
    // The battery, the charger and the internet are read once a minute without a sense, so only the wake-up is news.
    case "power":
      return text === "resume" ? event("return", {}) : null;
    case "folder":
      return event("file", fileData());
    case "download":
    case "downloads":
      return event("download", fileData());
    case "clipboard":
      return text ? event("clipboard", { text }) : null;
    case "foreground":
      return text ? event("app", { text }) : null;
    default:
      return null;
  }
}

/* --------------------------------------------------------------------- the watch */

export type TriggerHost = ScheduleHost & {
  gate: () => ScheduleGate;
  now: () => number;
  notice: (notice: {
    id: string;
    title: string;
    detail: string;
    level: "info" | "warn" | "action";
    route: string;
  }) => void;
  battery?: () => Promise<{ level: number; charging: boolean } | null>;
  online?: () => boolean;
  /** Today's events with their start, as the connected calendar gave them. */
  events?: () => { at: number; title: string }[];
  resumeDue?: (now: number) => Promise<unknown>;
  state?: { read: () => TriggerState; write: (state: TriggerState) => void };
  schedule?: { read: () => Record<string, number>; write: (value: Record<string, number>) => void };
};

const clock = (at: number) => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};
export const runRoute = (runId: string) =>
  `/workflows?section=activity${runId ? `&run=${encodeURIComponent(runId)}` : ""}`;

type PendingFiles = {
  pack: WorkflowPackManifest;
  trigger: WorkflowTrigger;
  index: number;
  files: string[];
  last: TriggerEvent;
};

export class WorkflowTriggerWatch {
  private pending = new Map<string, PendingFiles>();
  private running = new Set<string>();
  private endedAt = new Map<string, number>();
  private offlineSince: number | null = null;
  private offlineMinutes = -1;
  private wasOnline: boolean | null = null;
  private level: number | null = null;
  private charging: boolean | null = null;
  private lastTick = 0;

  constructor(private readonly host: TriggerHost) {}

  private get state() {
    return this.host.state ?? { read: readTriggerState, write: (value) => writeState(KEY, value) };
  }

  /** One minute has passed: due schedules, waits that are over, and what has no message of its own. */
  async tick(): Promise<void> {
    const now = this.host.now();
    if (this.host.gate().halted) return;
    await this.host.resumeDue?.(now);
    await runDueWorkflows(this.scheduleHost(), this.host.gate(), now, this.host.schedule, (id) =>
      Boolean(heldFor(this.state.read().paused, id)),
    );
    await this.lookAtBattery(now);
    await this.lookAtNetwork(now);
    await this.lookAtCalendar(now);
    await this.flush(now);
    this.lastTick = now;
  }

  private scheduleHost(): ScheduleHost {
    return { ...this.host, tell: (pack, result, about) => this.tell(pack, result, about) };
  }

  private async lookAtBattery(now: number): Promise<void> {
    const reading = (await this.host.battery?.().catch(() => null)) ?? null;
    if (!reading) return;
    const level = Math.round(reading.level * 100);
    // The first look counts as coming from full, so a battery that is low already is told.
    const before = this.level ?? 101;
    const wasCharging = this.charging;
    this.level = level;
    this.charging = reading.charging;
    if (level < before && !reading.charging)
      await this.event({ kind: "battery", at: now, data: { level, before } });
    if (wasCharging !== null && wasCharging !== reading.charging)
      await this.event({
        kind: "battery",
        at: now,
        data: { on: reading.charging ? "charger" : "battery", level },
      });
  }

  private async lookAtNetwork(now: number): Promise<void> {
    if (!this.host.online) return;
    const online = this.host.online();
    if (online) {
      const back = this.wasOnline === false;
      this.offlineSince = null;
      this.offlineMinutes = -1;
      this.wasOnline = true;
      if (back) await this.event({ kind: "network", at: now, data: { on: "online", minutes: 0 } });
      return;
    }
    this.wasOnline = false;
    this.offlineSince ??= now;
    const minutes = Math.floor((now - this.offlineSince) / 60_000);
    if (minutes === this.offlineMinutes) return;
    const minutesBefore = this.offlineMinutes;
    this.offlineMinutes = minutes;
    await this.event({
      kind: "network",
      at: now,
      data: { on: "offline", minutes, minutesBefore },
    });
  }

  private async lookAtCalendar(now: number): Promise<void> {
    for (const item of this.host.events?.() ?? []) {
      if (item.at <= now) continue;
      await this.event({
        kind: "calendar",
        at: now,
        data: {
          title: item.title,
          time: clock(item.at),
          minutesLeft: (item.at - now) / 60_000,
          // Without an earlier look the minute before stands in, so a restart does not repeat what was told.
          minutesLeftBefore: (item.at - (this.lastTick || now - 60_000)) / 60_000,
        },
      });
    }
  }

  /** Something happened. Starts every workflow whose trigger it is. */
  async event(event: TriggerEvent): Promise<void> {
    if (this.host.gate().halted) return;
    const packs = await this.host.list().catch(() => [] as WorkflowPackManifest[]);
    for (const pack of packs) {
      if (!pack.enabled) continue;
      const triggers = normalizeTriggers(pack.triggers);
      for (const [index, trigger] of triggers.entries()) {
        if (!triggerMatches(trigger, event)) continue;
        if (event.kind === "file" || event.kind === "download") {
          this.collect(pack, trigger, index, event);
          continue;
        }
        await this.fire(pack, trigger, index, event);
        break;
      }
    }
  }

  private echo(pack: WorkflowPackManifest, at: number): boolean {
    return (
      this.running.has(pack.id) || at - (this.endedAt.get(pack.id) ?? -OWN_ECHO_MS) < OWN_ECHO_MS
    );
  }

  private collect(
    pack: WorkflowPackManifest,
    trigger: WorkflowTrigger,
    index: number,
    event: TriggerEvent,
  ): void {
    if (this.echo(pack, event.at)) return;
    const key = `${pack.id}#${index}`;
    const waiting = this.pending.get(key);
    const file = String(event.data["file"] ?? "");
    const files = [...new Set([...(waiting?.files ?? []), file])].slice(-200);
    this.pending.set(key, { pack, trigger, index, files, last: event });
  }

  /** Files are taken when their folder has been quiet for a while: a download in pieces is one arrival. */
  private async flush(now: number): Promise<void> {
    for (const [key, item] of [...this.pending]) {
      if (now - item.last.at < (item.trigger.quietSeconds ?? 30) * 1000) continue;
      this.pending.delete(key);
      const runs = item.trigger.batch
        ? [item.files]
        : item.files.slice(0, 20).map((file) => [file]);
      for (const files of runs) {
        const file = files[0]!;
        await this.fire(
          item.pack,
          item.trigger,
          item.index,
          {
            kind: item.trigger.kind,
            at: now,
            data: {
              file,
              name: file.split("/").pop() ?? file,
              folder: file.split("/").slice(0, -1).join("/"),
              files,
              count: files.length,
            },
          },
          files !== runs[0],
        );
      }
    }
  }

  private async fire(
    pack: WorkflowPackManifest,
    trigger: WorkflowTrigger,
    index: number,
    event: TriggerEvent,
    sameOccasion = false,
  ): Promise<void> {
    const gate = this.host.gate();
    const state = this.state.read();
    if (gate.halted || heldFor(state.paused, pack.id)) return;
    const key = `${pack.id}#${index}`;
    const last = heldFor(state.fired, key);
    if (last !== undefined && !sameOccasion) {
      if (trigger.minGapMinutes && event.at - last < trigger.minGapMinutes * 60_000) return;
      if (trigger.oncePerDay && new Date(last).toDateString() === new Date(event.at).toDateString())
        return;
    }
    this.state.write({ ...state, fired: { ...state.fired, [key]: event.at } });
    const label = describeTrigger(trigger, event.at);
    const occasion = `${event.at}${event.data["file"] ? `:${pathKey(event.data["file"])}` : ""}`;
    this.running.add(pack.id);
    try {
      await startByItself(
        pack,
        {
          key: `gov:workflow-trigger:${key}:${occasion}`,
          trigger: {
            kind: "event",
            label,
            at: event.at,
            data: event.data,
            ...(Array.isArray(event.data["chain"])
              ? { chain: event.data["chain"] as string[] }
              : {}),
          },
          because: `starts ${label}${event.data["name"] ? `: ${String(event.data["name"])}` : ""}`,
          halted: () => this.host.gate().halted,
        },
        this.scheduleHost(),
        gate,
      );
    } finally {
      this.running.delete(pack.id);
      this.endedAt.set(pack.id, this.host.now());
    }
  }

  /** Another workflow ended: the ones that wait for it start, never in a circle. */
  async finished(
    record: Pick<WorkflowRunRecord, "id" | "state" | "trigger" | "summary" | "private">,
  ) {
    this.endedAt.set(record.id, this.host.now());
    if (record.state === "stopped" || record.state === "nothing" || record.trigger.kind === "undo")
      return;
    const chain = [...(record.trigger.chain ?? []), record.id];
    if (chain.length > 3 || new Set(chain).size !== chain.length) return;
    await this.event({
      kind: "workflow",
      at: this.host.now(),
      data: {
        id: record.id,
        ok: record.state === "done",
        text: record.private ? "" : record.summary,
        chain,
      },
    });
  }

  /** One notice for a run that started by itself, and a pause after three failures in a row. */
  private tell(
    pack: WorkflowPackManifest,
    result: Awaited<ReturnType<ScheduleHost["run"]>>,
    about: StartReason,
  ): void {
    const state = this.state.read();
    const worked = result.ok || result.state === "waiting";
    const count =
      worked || result.state === "stopped" ? 0 : (heldFor(state.failures, pack.id) ?? 0) + 1;
    const pause = count >= PAUSE_AFTER;
    if ((heldFor(state.failures, pack.id) ?? 0) !== count || pause)
      this.state.write({
        ...state,
        failures: { ...state.failures, [pack.id]: count },
        paused: pause ? { ...state.paused, [pack.id]: this.host.now() } : state.paused,
      });
    const policy = pack.notify ?? "always";
    const say = (title: string, detail: string, level: "info" | "warn" | "action") =>
      this.host.notice({
        id: `workflow-run:${pack.id}`,
        title,
        detail,
        level,
        route: runRoute(result.runId),
      });
    if (result.state === "waiting") {
      if (result.waitingFor?.kind !== "wait")
        say(
          `${pack.name} waits for you`,
          result.waitingFor?.question ?? result.error ?? "",
          "action",
        );
      return;
    }
    if (pause) {
      say(
        `${pack.name} no longer starts by itself`,
        `It failed ${count} times in a row: ${result.error ?? result.summary} Turn its triggers on again on its page.`,
        "warn",
      );
      return;
    }
    if (policy === "never") return;
    if (!worked) {
      say(`${pack.name} failed`, String(result.error || result.summary), "warn");
      return;
    }
    const late = about.lateMs
      ? `It was due at ${clock(about.trigger.at ?? 0)} and ran at ${clock(this.host.now())}, because FRIDAY was closed or stopped then. `
      : "";
    // A workflow that told the owner itself, or found nothing worth saying, is not announced twice.
    const spoke = result.steps.some((step) => step.kind === "notify" && step.state === "done");
    if (result.silent || policy === "problems" || (spoke && !late)) return;
    say(`${pack.name} finished`, `${late}${result.summary}`.trim(), "info");
  }
}

/** What the watch takes from the preload; the web preview has none of it. */
export type TriggerBridge = {
  onSenseEvent?: (cb: (raw: Record<string, unknown>) => void) => () => void;
  workflowRuns?: (
    id: string,
    limit: number,
    onlyOpen: boolean,
  ) => Promise<{ ok: boolean; runs?: unknown[] }>;
};
