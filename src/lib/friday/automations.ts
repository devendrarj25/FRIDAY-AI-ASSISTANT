/**
 * FRIDAY · what starts by itself, as one list
 *
 * Workflow triggers, agent times, plugin times and events, reminders, FRIDAY's own upkeep, her Windows tasks and the
 * owner's n8n, each read from its one owner and shown in one shape. This file holds no store and no timer: a row is made
 * new from what its owner says, and automations-host.ts writes a switch back to that owner. Everything here is pure.
 */
import type { AgentItem } from "./agent-runtime";
import type { WorkflowPackManifest } from "./brain/workflow-forge";
import type { WorkflowRunRecord } from "./brain/workflow-engine";
import { normalizeTriggers, type WorkflowTrigger } from "./brain/workflow-model";
import type { DesktopPlugin, PluginFacts } from "./desktop";
import type { N8nRun, N8nWorkflow } from "./n8n";
import type { DeskTask } from "./personal-desk";
import type { AgentRunRecord } from "./self/agent-run-store";
import type { BackgroundJobView, BackgroundRun } from "./self/background-tasks";
import { describeSchedule, nextRunOf } from "./self/workflow-schedule";
import { describeTrigger, runRoute, triggerNeeds } from "./self/workflow-triggers";
import { senseSwitch } from "./senses";
import { nextOccurrence, parseRecurrence, scheduleTextOf, type Recurrence } from "./speech-parse";
import { dayStart } from "./task-counts";
import { repeatWords } from "./task-words";
import { clockOf } from "./workflow-agenda";

/** A rule as text stands beside its reader. */
export { scheduleTextOf };

export type AutomationSource =
  "workflow" | "agent" | "plugin" | "reminder" | "upkeep" | "windows" | "n8n";

/** What each source is called, and the page that owns it. */
export const SOURCES: Record<AutomationSource, { one: string; many: string; page: string }> = {
  workflow: { one: "Workflow", many: "Workflows", page: "Workflows" },
  agent: { one: "Agent", many: "Agents", page: "Agents" },
  plugin: { one: "Plugin", many: "Plugins", page: "Plugins" },
  reminder: { one: "Reminder", many: "Reminders", page: "Tasks" },
  upkeep: { one: "Upkeep", many: "FRIDAY's own upkeep", page: "Upkeep" },
  windows: { one: "Windows task", many: "Windows tasks", page: "Tools" },
  n8n: { one: "n8n", many: "n8n", page: "n8n" },
};

/** `on` and working, `paused` by the owner, `attention` when it cannot start or failed, `ready` when it never was on. */
export type AutomationState = "on" | "paused" | "attention" | "ready";

export type AutomationLast = { at: number; ok: boolean; text: string; route?: string };

export type Automation = {
  /** `<source>:<ref>`: the id of this row, on the page and in an answer. */
  id: string;
  source: AutomationSource;
  /** The id its owner knows it by. */
  ref: string;
  name: string;
  about: string;
  /** What starts it, in plain words, one line each. */
  starts: string[];
  byTime: boolean;
  byEvent: boolean;
  state: AutomationState;
  on: boolean;
  /** Why it needs a look, or why it does not start. */
  why: string;
  /** The next start by the clock after a moment, or null. */
  nextAfter: (after: number) => number | null;
  last: AutomationLast | null;
  /** It changes something, so each start waits for the owner's yes. */
  asks: boolean;
  /** Settings switches of a sense it listens to that are off. */
  silent: string[];
  /** The owner made it, so it can be removed and its time changed here. */
  own: boolean;
  /** Its time as the owner may write it anew ("daily 09:00"), when it can be changed here. */
  when?: string;
  /** The place of its owner. */
  route: string;
  /** FRIDAY stopped starting it after repeated failures. */
  gaveUp?: boolean;
  /** A plugin that waits for the owner's yes to what it asks for. */
  needsYes?: boolean;
};

export type Toggles = Readonly<Record<string, boolean>>;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const never = () => null;
const line = (text: unknown, max = 200) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const itemRoute = (page: string, id: string) => `/${page}?item=${encodeURIComponent(id)}`;

const offSenses = (needs: readonly string[], toggles: Toggles) =>
  [...new Set(needs)].filter((need) => need && toggles[need] !== true);
export const senseNames = (needs: readonly string[]): string =>
  needs.map((need) => `“${senseSwitch(need)?.label ?? need}”`).join(" and ");

/* ----------------------------------------------------------------- the sources */

/** The last run that started by itself or was asked for; a preview is none. */
const lastRunOf = (runs: readonly WorkflowRunRecord[], id: string): AutomationLast | null => {
  const run = runs.find((row) => row.id === id && row.mode !== "preview");
  if (!run) return null;
  const waits = run.state === "waiting" || run.state === "running";
  return {
    at: run.endedAt ?? run.startedAt,
    ok: waits || run.state === "done" || run.state === "nothing" || run.state === "stopped",
    text: run.private ? "finished; its result is private" : line(run.error || run.summary),
    route: runRoute(run.runId),
  };
};

/** "When I say it" is an answer to the owner, not a start without him: on its own it makes no automation. */
const startsAlone = (triggers: readonly WorkflowTrigger[]) =>
  triggers.some((trigger) => trigger.kind !== "phrase");

export function workflowRows(
  packs: readonly WorkflowPackManifest[],
  facts: {
    toggles: Toggles;
    runs: readonly WorkflowRunRecord[];
    paused: (id: string) => number;
    now: number;
  },
): Automation[] {
  return packs.flatMap((pack) => {
    const triggers = normalizeTriggers(pack.triggers, pack.schedule);
    if (!startsAlone(triggers)) return [];
    const live = triggers.filter((trigger) => trigger.enabled !== false);
    const on = pack.enabled && startsAlone(live);
    const own = pack.origin === "workspace";
    const gaveUp = on && facts.paused(pack.id) > 0;
    const last = lastRunOf(facts.runs, pack.id);
    const silent = offSenses(live.map(triggerNeeds), facts.toggles);
    const allSilent = live.every((trigger) => silent.includes(triggerNeeds(trigger)));
    const times = triggers.filter((trigger) => trigger.kind === "schedule");
    const why = gaveUp
      ? `It failed three times in a row, so it no longer starts by itself.${last && !last.ok ? ` ${last.text}` : ""}`
      : on && allSilent
        ? `FRIDAY does not watch ${senseNames(silent)}, so it never starts.`
        : on && last && !last.ok
          ? `Its last run did not work: ${last.text}`
          : "";
    return [
      {
        id: `workflow:${pack.id}`,
        source: "workflow" as const,
        ref: pack.id,
        name: pack.name,
        about: line(pack.description, 300),
        starts: (live.length ? live : triggers).map((trigger) =>
          capital(describeTrigger(trigger, facts.now)),
        ),
        byTime: times.length > 0,
        byEvent: triggers.some((trigger) => trigger.kind !== "schedule"),
        state: on
          ? why
            ? "attention"
            : "on"
          : pack.enabled || own
            ? "paused"
            : ("ready" as AutomationState),
        on,
        why,
        nextAfter: on && !gaveUp ? (after: number) => nextRunOf(pack, after) : never,
        last,
        asks: pack.risk !== "safe",
        silent,
        own,
        ...(own && times.length === 1 && times[0]!.when ? { when: times[0]!.when } : {}),
        route: itemRoute("workflows", pack.id),
        ...(gaveUp ? { gaveUp } : {}),
      },
    ];
  });
}

const AGENT_OK = new Set(["done", "waiting", "running", "queued", "paused", "cancelled"]);

export function agentRows(
  agents: readonly AgentItem[],
  facts: {
    schedule: (agent: AgentItem) => string;
    paused: (id: string) => boolean;
    /** The owner gave it this time himself. */
    chosen: (id: string) => boolean;
    runs: readonly AgentRunRecord[];
    now: number;
  },
): Automation[] {
  return agents.flatMap((agent) => {
    const when = facts.schedule(agent);
    const said = describeSchedule(when, facts.now);
    if (!when || (said.ok && said.next === null)) return [];
    const rule = parseRecurrence(when);
    const held = facts.paused(agent.id);
    const on = agent.enabled && !held;
    const run = facts.runs.find((row) => row.agentId === agent.id);
    const last = run
      ? {
          at: run.endedAt ?? run.startedAt ?? 0,
          ok: AGENT_OK.has(run.status),
          text:
            run.private || run.sensitive
              ? "finished; its result is private"
              : line(run.error || run.report || run.progress?.line),
          route: `/agents?section=work&run=${encodeURIComponent(run.id)}`,
        }
      : null;
    const why = !said.ok
      ? (said.error ?? "")
      : on && last && !last.ok
        ? `Its last run did not work: ${last.text}`
        : "";
    return [
      {
        id: `agent:${agent.id}`,
        source: "agent" as const,
        ref: agent.id,
        name: agent.name,
        about: line(agent.spec?.goal || agent.summary, 300),
        starts: [capital(said.ok ? said.meaning : when)],
        byTime: true,
        byEvent: false,
        state: on
          ? why
            ? "attention"
            : "on"
          : facts.chosen(agent.id) || (agent.enabled && held)
            ? "paused"
            : ("ready" as AutomationState),
        on,
        why,
        nextAfter: on && rule ? (after: number) => nextOccurrence(rule, after) : never,
        last,
        asks: agent.risk !== "safe",
        silent: [],
        own: false,
        when,
        route: itemRoute("agents", agent.id),
      },
    ];
  });
}

const PLUGIN_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** A time of a plugin's manifest as the one rule every other schedule uses. */
export function pluginRule(entry: Record<string, unknown>): Recurrence | null {
  const every = Number(entry["everyMinutes"]);
  if (every > 0) return { every: "interval", minutes: every, hour: 0, minute: 0 };
  const clock = /^(\d{1,2}):(\d{2})$/.exec(String(entry["at"] ?? ""));
  if (!clock) return null;
  const at = { hour: Number(clock[1]), minute: Number(clock[2]) };
  const days = (Array.isArray(entry["days"]) ? entry["days"] : [])
    .map((day) => PLUGIN_DAYS.indexOf(String(day).toLowerCase().slice(0, 3)))
    .filter((day) => day >= 0);
  return days.length ? { every: "week", weekdays: days, ...at } : { every: "day", ...at };
}

/** "every Monday at 09:00": one rule in words, with its clock. */
export const ruleWords = (rule: Recurrence): string =>
  rule.every === "interval" || rule.every === "hour"
    ? repeatWords(rule)
    : `${repeatWords(rule)} at ${String(rule.hour).padStart(2, "0")}:${String(rule.minute).padStart(2, "0")}`;

export function pluginRows(
  plugins: readonly DesktopPlugin[],
  facts: { table: PluginFacts | null; toggles: Toggles; about?: (id: string) => string },
): Automation[] {
  return plugins.flatMap((plugin) => {
    const rules = (plugin.schedule ?? []).flatMap((entry) => pluginRule(entry) ?? []);
    const hooks = plugin.hooks.filter((hook) => hook !== "on-schedule");
    if (!rules.length && !hooks.length) return [];
    const events = hooks.map((hook) => facts.table?.events.find((row) => row.hook === hook));
    const silent = offSenses(
      events.flatMap((event) => event?.sense ?? []),
      facts.toggles,
    );
    // Switched on, but nothing runs before the owner says yes to what it asks for: no time and no event of it counts.
    const needsYes = plugin.enabled && Boolean(plugin.needsGrant) && !plugin.granted;
    const heard = events.filter((event) => !event?.sense || !silent.includes(event.sense)).length;
    const why = !plugin.enabled
      ? ""
      : needsYes
        ? "It waits for your yes to what it asks for."
        : plugin.paused
          ? "It failed again and again, so it rests for half an hour."
          : plugin.error
            ? line(plugin.error)
            : !rules.length && !heard
              ? `FRIDAY does not watch ${senseNames(silent)}, so it hears nothing.`
              : plugin.lastRun && !plugin.lastRun.ok
                ? `Its last run did not work${plugin.lastRun.error ? `: ${line(plugin.lastRun.error)}` : "."}`
                : "";
    return [
      {
        id: `plugin:${plugin.id}`,
        source: "plugin" as const,
        ref: plugin.id,
        name: plugin.name,
        about: line(facts.about?.(plugin.id) || plugin.description, 300),
        starts: [
          ...rules.map((rule) => capital(ruleWords(rule))),
          ...hooks.map((hook, index) => events[index]?.summary ?? hook),
        ],
        byTime: rules.length > 0,
        byEvent: hooks.length > 0,
        state: plugin.enabled ? (why ? "attention" : "on") : ("ready" as AutomationState),
        on: plugin.enabled,
        ...(needsYes ? { needsYes: true } : {}),
        why,
        nextAfter:
          plugin.enabled && !needsYes && rules.length
            ? (after: number) => {
                const next = rules
                  .map((rule) => nextOccurrence(rule, after))
                  .filter((at): at is number => at !== null);
                return next.length ? Math.min(...next) : null;
              }
            : never,
        last: plugin.lastRun
          ? {
              at: plugin.lastRun.at,
              ok: plugin.lastRun.ok,
              text: plugin.lastRun.ok ? "" : line(plugin.lastRun.error || "did not work"),
              route: itemRoute("plugins", plugin.id),
            }
          : null,
        asks: false,
        silent,
        own: false,
        route: itemRoute("plugins", plugin.id),
      },
    ];
  });
}

export function reminderRows(tasks: readonly DeskTask[], now: number): Automation[] {
  return tasks.flatMap((task) => {
    if (task.done || task.dueAt === null) return [];
    const { dueAt, repeat } = task;
    const held = task.paused === true;
    const rang = !held && dueAt <= now;
    return [
      {
        id: `reminder:${task.id}`,
        source: "reminder" as const,
        ref: task.id,
        name: task.title,
        about: line(task.note, 300),
        starts: [
          repeat
            ? capital(ruleWords(repeat))
            : `Once, on ${new Date(dueAt).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} at ${clockOf(dueAt)}`,
        ],
        byTime: true,
        byEvent: false,
        state: held ? "paused" : ("on" as AutomationState),
        on: !held,
        why: "",
        nextAfter: held
          ? never
          : (after: number) =>
              dueAt > after ? dueAt : repeat ? nextOccurrence(repeat, after) : null,
        last: task.remindedAt
          ? {
              at: task.remindedAt,
              ok: true,
              text: rang ? "rang, and is still open" : "rang",
              route: "/tasks",
            }
          : null,
        asks: false,
        silent: [],
        own: true,
        when: repeat ? scheduleTextOf(repeat) : "",
        route: "/tasks",
      },
    ];
  });
}

export type WindowsTask = {
  name: string;
  state?: string;
  nextRun?: string | null;
  lastRun?: string | null;
  lastResult?: unknown;
};

/** FRIDAY's own tasks of the Windows Task Scheduler (its \FRIDAY\ folder). */
export function windowsRows(tasks: readonly WindowsTask[]): Automation[] {
  return tasks.map((task) => {
    const on = String(task.state ?? "").toLowerCase() !== "disabled";
    const next = Date.parse(String(task.nextRun ?? ""));
    const last = Date.parse(String(task.lastRun ?? ""));
    const words = line(task.lastResult);
    const failed = Boolean(words) && !/^(?:ok|success|worked|finished|0|not run)/i.test(words);
    return {
      id: `windows:${task.name}`,
      source: "windows" as const,
      ref: task.name,
      name: task.name,
      about: "Started by Windows, also while FRIDAY is closed.",
      starts: ["At a time Windows keeps"],
      byTime: true,
      byEvent: false,
      state: on ? "on" : ("paused" as AutomationState),
      on,
      why: "",
      nextAfter: (after: number) => (on && next > after ? next : null),
      last: Number.isFinite(last) ? { at: last, ok: !failed, text: words } : null,
      asks: false,
      silent: [],
      own: true,
      route: "/tools?tool=tools%2Fsystem%2Ftask-scheduler",
    };
  });
}

export function n8nRows(workflows: readonly N8nWorkflow[], runs: readonly N8nRun[]): Automation[] {
  return workflows.map((flow) => {
    const run = runs.find((row) => row.id === flow.id);
    return {
      id: `n8n:${flow.id}`,
      source: "n8n" as const,
      ref: flow.id,
      name: flow.name,
      about: "A workflow of your own n8n. Its time and its steps are kept there.",
      starts: ["When n8n says so"],
      byTime: false,
      byEvent: true,
      state: flow.active ? "on" : ("paused" as AutomationState),
      on: flow.active,
      why: "",
      nextAfter: never,
      last: run ? { at: run.at, ok: run.ok, text: line(run.detail), route: "/n8n" } : null,
      asks: false,
      silent: [],
      own: false,
      route: "/n8n",
    };
  });
}

/** How often a job of hers runs, as the owner says it. */
export function everyWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "once a day" : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "every hour" : `every ${minutes / 60} hours`;
  return minutes === 1 ? "every minute" : `every ${minutes} minutes`;
}

export function upkeepRows(jobs: readonly BackgroundJobView[], paused: boolean): Automation[] {
  return jobs.map((job) => {
    const on = job.enabled && (job.always || !paused);
    const why = !job.enabled
      ? job.always
        ? (UPKEEP_MATTERS[job.id] ?? "")
        : ""
      : job.last && !job.last.ok
        ? `Its last run did not work: ${line(job.last.note)}`
        : "";
    return {
      id: `upkeep:${job.id}`,
      source: "upkeep" as const,
      ref: job.id,
      name: job.label,
      about: UPKEEP_ABOUT[job.id] ?? "",
      starts: [capital(everyWords(job.everyMinutes))],
      byTime: true,
      byEvent: false,
      state: why ? "attention" : on ? "on" : ("paused" as AutomationState),
      on: job.enabled,
      why,
      nextAfter: on
        ? (after: number) =>
            job.lastAt ? Math.max(after, job.lastAt + job.everyMinutes * 60_000) : null
        : never,
      last: job.last
        ? { at: job.last.at, ok: job.last.ok, text: line(job.last.note) }
        : job.lastAt
          ? { at: job.lastAt, ok: true, text: "ran before FRIDAY was started again" }
          : null,
      asks: false,
      silent: [],
      own: false,
      route: "/automations?section=upkeep",
    };
  });
}

/** What each of her own jobs is for, in one line. */
export const UPKEEP_ABOUT: Readonly<Record<string, string>> = {
  health: "Looks at the PC, the kernel and herself, and says when something is wrong.",
  memory: "Keeps a copy of what she remembers and archives what went stale.",
  "memory-mirror": "Writes your memories as readable files, when that is on in Settings.",
  "memory-consolidate": "Once a night she sorts what she learned that day.",
  digest: "Offers the morning and the evening summary, and what you promised to do.",
  folders: "Looks for new files in the folders you shared; workflows that wait for a file need it.",
  connectors: "Reads new mail and today's calendar from the services you connected.",
  "skills-tidy": "Merges learned skills that say the same and retires stale ones.",
  dreaming: "Looks back at what worked and offers it as a lesson.",
  "desk-reminders": "Rings your reminders at the time you set.",
  workflows: "Starts your workflows at their time and looks at battery, internet and calendar.",
  agents: "Starts your agents at the time you gave them.",
  network: "Measures whether the internet is there and how quick it is.",
  improve:
    "While nothing else runs, she looks for something to do better. You approve each change.",
  graph: "Picks up tasks that were left open by a restart.",
};

/** A job the owner counts on is off: what no longer happens. */
const UPKEEP_MATTERS: Readonly<Record<string, string>> = {
  "desk-reminders": "It is off, so no reminder rings.",
  workflows: "It is off, so no workflow starts at its time.",
  agents: "It is off, so no agent starts at its time.",
};

/* ------------------------------------------------------------------- the list */

export type AutomationFilter = {
  query: string;
  status: string;
  source: string;
  /** "all", "time" or "event". */
  start: string;
};
export const NO_AUTOMATION_FILTER: AutomationFilter = {
  query: "",
  status: "all",
  source: "all",
  start: "all",
};

/** "All" is what the owner has: on, paused, or asking for a look. What ships and never was on has its own filter. */
export const hasStatus = (row: Automation, status: string): boolean =>
  status === "all" ? row.state !== "ready" : row.state === status;

export function filterAutomations(
  rows: readonly Automation[],
  filter: AutomationFilter,
): Automation[] {
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (filter.source !== "all" && row.source !== filter.source) return false;
    if (filter.start === "time" && !row.byTime) return false;
    if (filter.start === "event" && !row.byEvent) return false;
    // A search looks everywhere, also in what is ready and off.
    if (!(words.length && filter.status === "all") && !hasStatus(row, filter.status)) return false;
    const text =
      `${row.name} ${row.about} ${row.starts.join(" ")} ${SOURCES[row.source].many}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const STATE_ORDER: Record<AutomationState, number> = { attention: 0, on: 1, paused: 2, ready: 3 };

/** What needs a look first, then what starts next. */
export function sortAutomations(rows: readonly Automation[], now: number): Automation[] {
  const next = new Map(rows.map((row) => [row.id, row.nextAfter(now) ?? Infinity]));
  return [...rows].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      next.get(a.id)! - next.get(b.id)! ||
      a.name.localeCompare(b.name),
  );
}

/** It is on and nothing holds it back: a time or an event really starts it. */
export const canStart = (row: Automation): boolean => row.on && !row.needsYes && !row.gaveUp;

export type WeekRow = { automation: Automation; times: number[]; more: boolean };
export type WeekDay = { start: number; rows: WeekRow[] };

/** What starts by the clock on each of the next days, today first. A day nothing starts on is left out. */
export function weekOf(rows: readonly Automation[], now: number, days = 7, times = 3): WeekDay[] {
  const out: WeekDay[] = [];
  const live = rows.filter((row) => row.on && row.byTime);
  for (let index = 0; index < days; index += 1) {
    const start = dayStart(now, index);
    const end = dayStart(now, index + 1);
    const found: WeekRow[] = [];
    for (const automation of live) {
      const at: number[] = [];
      let next = automation.nextAfter(index ? start - 1 : now);
      while (next !== null && next < end && at.length < times) {
        at.push(next);
        next = automation.nextAfter(next);
      }
      if (at.length) found.push({ automation, times: at, more: next !== null && next < end });
    }
    if (found.length)
      out.push({
        start,
        rows: found.sort(
          (a, b) =>
            // What runs all day long stands under the moments of the day.
            Number(a.more) - Number(b.more) ||
            a.times[0]! - b.times[0]! ||
            a.automation.name.localeCompare(b.automation.name),
        ),
      });
  }
  return out;
}

/* ------------------------------------------------------------------ the events */

/** A trigger of a workflow and the plugin events that are the same thing. */
const SAME_EVENT: readonly { kind: string; hooks: readonly string[]; label: string }[] = [
  { kind: "app-start", hooks: ["on-app-start"], label: "FRIDAY starts" },
  { kind: "unlock", hooks: ["on-unlock"], label: "You unlock the PC" },
  { kind: "return", hooks: ["on-return"], label: "You come back to the PC" },
  { kind: "file", hooks: ["on-file-change"], label: "A file arrives in a shared folder" },
  { kind: "download", hooks: ["on-download"], label: "A download finishes" },
  { kind: "clipboard", hooks: ["on-clipboard"], label: "You copy something" },
  { kind: "app", hooks: ["on-window"], label: "A program comes to the front" },
  { kind: "battery", hooks: ["on-power"], label: "The battery or the charger changes" },
  { kind: "network", hooks: ["on-network"], label: "The internet comes or goes" },
  { kind: "calendar", hooks: ["on-calendar"], label: "An event in your calendar comes up" },
  { kind: "workflow", hooks: ["on-workflow-run"], label: "A workflow finishes" },
];

export type EventRow = {
  key: string;
  label: string;
  /** The settings switches of the senses it needs, on and off. */
  senses: { toggle: string; label: string; hint: string; on: boolean }[];
  /** Automations that react now, then those that would once they are switched on or allowed. */
  live: Automation[];
  waiting: Automation[];
};

/** Everything that can happen, who reacts to it, and the switch that lets FRIDAY notice it. */
export function eventRows(
  rows: readonly Automation[],
  facts: {
    table: PluginFacts | null;
    toggles: Toggles;
    /** The kinds of trigger of a workflow, and the hooks of a plugin. */
    kindsOf: (row: Automation) => readonly string[];
    needsOf: (kind: string) => string;
  },
): EventRow[] {
  const reacting = (keys: readonly string[]) => {
    const all = rows.filter((row) => facts.kindsOf(row).some((kind) => keys.includes(kind)));
    return { live: all.filter(canStart), waiting: all.filter((row) => !canStart(row)) };
  };
  const sensesOf = (toggles: readonly string[]) =>
    [...new Set(toggles.filter(Boolean))].map((toggle) => {
      const known = senseSwitch(toggle);
      return {
        toggle,
        label: known?.label ?? toggle,
        hint: known?.hint ?? "",
        on: facts.toggles[toggle] === true,
      };
    });
  const hookOf = (hook: string) => facts.table?.events.find((event) => event.hook === hook);
  const joined = new Set(SAME_EVENT.flatMap((row) => row.hooks));
  const events: EventRow[] = SAME_EVENT.map(({ kind, hooks, label }) => ({
    key: kind,
    label,
    senses: sensesOf([facts.needsOf(kind), ...hooks.map((hook) => hookOf(hook)?.sense ?? "")]),
    ...reacting([kind, ...hooks]),
  }));
  for (const event of facts.table?.events ?? []) {
    if (joined.has(event.hook) || event.hook === "on-schedule") continue;
    events.push({
      key: event.hook,
      label: event.summary,
      senses: sensesOf([event.sense ?? ""]),
      ...reacting([event.hook]),
    });
  }
  const weight = (row: EventRow) => (row.live.length ? 0 : row.waiting.length ? 1 : 2);
  return events.sort((a, b) => weight(a) - weight(b));
}

/* ---------------------------------------------------------------- the activity */

export type ActivityRow = {
  key: string;
  at: number;
  source: AutomationSource;
  name: string;
  /** What started it, in words. */
  by: string;
  /** It started without the owner. */
  alone: boolean;
  ok: boolean;
  text: string;
  route: string;
};

const ALONE = new Set(["schedule", "event", "windows-task", "workflow"]);
const BY: Record<string, string> = {
  schedule: "its time",
  event: "an event",
  "windows-task": "Windows",
  workflow: "another workflow",
  chat: "you, in chat",
  voice: "you, by voice",
  page: "you",
};

export function activityRows(facts: {
  workflows: readonly WorkflowRunRecord[];
  agents: readonly AgentRunRecord[];
  plugins: readonly DesktopPlugin[];
  jobs: readonly BackgroundRun[];
  n8n: readonly N8nRun[];
  reminders: readonly DeskTask[];
}): ActivityRow[] {
  const rows: ActivityRow[] = [
    ...facts.workflows
      .filter((run) => run.mode !== "preview")
      .map((run) => {
        const last = lastRunOf([run], run.id)!;
        return {
          key: `w:${run.runId}`,
          at: run.startedAt,
          source: "workflow" as const,
          name: run.name,
          by: run.trigger.label || BY[run.trigger.kind] || run.trigger.kind,
          alone: ALONE.has(run.trigger.kind),
          ok: last.ok,
          text: last.text || run.state,
          route: last.route ?? "/workflows?section=activity",
        };
      }),
    ...facts.agents.map((run) => ({
      key: `a:${run.id}`,
      at: run.startedAt ?? 0,
      source: "agent" as const,
      name: run.agentName,
      by: BY[run.trigger] ?? String(run.trigger),
      alone: ALONE.has(run.trigger),
      ok: AGENT_OK.has(run.status),
      text:
        run.private || run.sensitive
          ? "its result is private"
          : line(run.error || run.report || run.progress?.line || run.status),
      route: `/agents?section=work&run=${encodeURIComponent(run.id)}`,
    })),
    ...facts.plugins.flatMap((plugin) =>
      plugin.lastRun
        ? [
            {
              key: `p:${plugin.id}`,
              at: plugin.lastRun.at,
              source: "plugin" as const,
              name: plugin.name,
              by: plugin.lastRun.hook === "on-schedule" ? "its time" : "an event",
              alone: true,
              ok: plugin.lastRun.ok,
              text: plugin.lastRun.ok ? "" : line(plugin.lastRun.error || "did not work"),
              route: itemRoute("plugins", plugin.id),
            },
          ]
        : [],
    ),
    ...facts.jobs.map((run) => ({
      key: `j:${run.id}`,
      at: run.at,
      source: "upkeep" as const,
      name: run.job,
      by: "her own upkeep",
      alone: true,
      ok: run.ok,
      text: line(run.note),
      route: "/automations?section=upkeep",
    })),
    ...facts.n8n.map((run, index) => ({
      key: `n:${run.id}:${run.at}:${index}`,
      at: run.at,
      source: "n8n" as const,
      name: run.name,
      by: "you",
      alone: false,
      ok: run.ok,
      text: line(run.detail),
      route: "/n8n",
    })),
    ...facts.reminders.flatMap((task) =>
      task.remindedAt
        ? [
            {
              key: `r:${task.id}:${task.remindedAt}`,
              at: task.remindedAt,
              source: "reminder" as const,
              name: task.title,
              by: "its time",
              alone: true,
              ok: true,
              text: task.done ? "rang, and you did it" : "rang",
              route: "/tasks",
            },
          ]
        : [],
    ),
  ];
  return rows.filter((row) => row.at > 0).sort((a, b) => b.at - a.at);
}
