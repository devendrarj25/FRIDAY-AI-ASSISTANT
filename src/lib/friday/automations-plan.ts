/**
 * FRIDAY · a new automation, from one sentence or the short form
 *
 * The plan says exactly what would be made and where it lives: a reminder on the owner's desk, a time for an agent, a
 * trigger on a workflow, a new small workflow, or a workflow FRIDAY writes. Nothing is made before the owner's yes to
 * that plan (`buildAutomation`). What an automation does is never decided from text that came from outside.
 */
import { agentItems, type AgentItem } from "./agent-runtime";
import { automationRoute } from "./automations-sections";
import { namedIn, readAutomationLine, reminderText, type AutomationLine } from "./automation-words";
import { ruleWords, scheduleTextOf } from "./automations";
import { DESKTOP_ONLY, submitWithYes, type Change } from "./automations-host";
import { invokeToolPack, listToolPacks, type ToolPackManifest } from "./brain/tool-forge";
import type { WorkflowDraft, WorkflowPackManifest } from "./brain/workflow-forge";
import { normalizeTriggers, type WorkflowStep, type WorkflowTrigger } from "./brain/workflow-model";
import { setCapabilityEnabled } from "./capability-trees";
import { isDesktopApp } from "./desktop";
import { personalDesk } from "./personal-desk";
import { preferences } from "./preferences";
import { agentMemory } from "./self/agent-memory";
import { agentSchedule } from "./self/agent-scheduler";
import { describeTrigger, triggerNeeds } from "./self/workflow-triggers";
import { approvedFolderList, senseSwitch } from "./senses";
import { nextOccurrence, parseRecurrence, type Recurrence } from "./speech-parse";
import { SETUPS_TOOL, listSetups, type WorkSetup } from "./work-setups";
import { whenOf } from "./workflow-agenda";

export type AutomationTask =
  | { kind: "reminder"; text: string; at: number; repeat: Recurrence | null }
  /** A notice on an event ("tell me when the battery is low"). */
  | { kind: "notice"; text: string; trigger: WorkflowTrigger }
  | { kind: "agent"; id: string; name: string; when: string; enabled: boolean }
  | { kind: "workflow"; id: string; name: string; trigger: WorkflowTrigger }
  | { kind: "setup"; name: string; trigger: WorkflowTrigger }
  | {
      kind: "tool";
      ref: string;
      action: string;
      name: string;
      does: string;
      /** The owner's own words for it: they name the automation. */
      said?: string;
      risk: Risk;
      args: Record<string, unknown>;
      trigger: WorkflowTrigger;
    }
  /** FRIDAY writes the steps; it needs a model. */
  | { kind: "write"; goal: string; trigger: WorkflowTrigger };
type Risk = "safe" | "write" | "exec";

export type AutomationPlan = {
  task: AutomationTask;
  /** What starts it and what then happens, one line each, as the owner reads them. */
  starts: string;
  does: string;
  /** Where it will live. */
  lives: string;
  /** What he should know before he says yes. */
  notes: string[];
  /** A settings switch of a sense that has to be on for it to start. */
  sense?: { toggle: string; label: string };
};
export type PlanAnswer = { ok: true; plan: AutomationPlan } | { ok: false; ask: string };

export type PlanCatalog = {
  workflows: readonly WorkflowPackManifest[];
  agents: readonly AgentItem[];
  setups: readonly WorkSetup[];
  tools: readonly ToolPackManifest[];
};

export async function readCatalog(): Promise<PlanCatalog> {
  const none = <T>() => [] as T[];
  const { listWorkflowPacks } = await import("./brain/workflow-forge");
  const [workflows, agents, setups, tools] = await Promise.all([
    listWorkflowPacks().catch(none<WorkflowPackManifest>),
    agentItems().catch(none<AgentItem>),
    listSetups().catch(none<WorkSetup>),
    listToolPacks().catch(none<ToolPackManifest>),
  ]);
  return { workflows, agents, setups, tools };
}

const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const ASKS = "It changes something, so each start waits for your yes.";

/** What fills a place in a notice, as the owner reads it before there is anything to fill it with. */
const FILLED: Record<string, string> = {
  name: "its name",
  level: "the level",
  title: "the event",
  time: "its time",
  text: "what it said",
};
const shownWords = (text: string): string =>
  text.replace(/\{\{trigger\.(\w+)\}\}/g, (_all, key: string) => `(${FILLED[key] ?? key})`);

/** The folder watch only looks into the folders the owner shared. */
function sharedFolder(folder: string): boolean {
  const plain = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const wanted = plain(folder);
  return approvedFolderList(preferences.getSnapshot().fields["senseFolders"]).some(
    (shared) =>
      plain(shared) === wanted ||
      plain(shared).endsWith(`/${wanted}`) ||
      wanted.startsWith(`${plain(shared)}/`),
  );
}

/** One task with the words around it. */
export function planOf(task: AutomationTask, now = Date.now()): AutomationPlan {
  const notes: string[] = [];
  const trigger = "trigger" in task ? task.trigger : null;
  const need = trigger ? triggerNeeds(trigger) : "";
  const missing =
    need && preferences.getSnapshot().toggles[need] !== true ? senseSwitch(need) : null;
  if (missing)
    notes.push(
      `FRIDAY has to watch “${missing.label}”, which is off now.${/^off\b/i.test(missing.hint) ? "" : ` ${missing.hint}.`}`,
    );
  if (trigger?.kind === "file" && !sharedFolder(trigger.folder ?? ""))
    notes.push(
      `“${trigger.folder}” has to be a folder you shared with FRIDAY: Settings › System, Approved folders.`,
    );
  const sense = missing ? { sense: { toggle: need, label: missing.label } } : {};
  const starts = trigger ? capital(describeTrigger(trigger, now)) : "";
  const kept = "a small workflow of your own, on the Workflows page too";
  switch (task.kind) {
    case "reminder":
      return {
        task,
        starts: task.repeat
          ? `${capital(ruleWords(task.repeat))}, first ${whenOf(task.at, now)}`
          : `Once, ${whenOf(task.at, now)}`,
        does: `Reminds you: “${task.text}”`,
        lives: "your reminders, on the Tasks page too",
        notes,
      };
    case "agent": {
      const rule = parseRecurrence(task.when);
      return {
        task,
        starts: rule ? capital(ruleWords(rule)) : task.when,
        does: `The agent ${task.name} runs, looks, and stops before its first change`,
        lives: "the agent's own time, on the Agents page too",
        notes: task.enabled
          ? notes
          : [...notes, `${task.name} is off now and is turned on with it.`],
      };
    }
    case "notice":
      return {
        task,
        starts,
        does: `Tells you: “${shownWords(task.text)}”`,
        lives: kept,
        notes,
        ...sense,
      };
    case "workflow":
      return {
        task,
        starts,
        does: `Starts the workflow ${task.name}`,
        lives: kept,
        notes,
        ...sense,
      };
    case "setup":
      return {
        task,
        starts,
        does: `Opens the work setup ${task.name}`,
        lives: kept,
        notes: [
          ...notes,
          "Opening programs waits for your yes each time, unless the autonomy dial is on Full.",
        ],
        ...sense,
      };
    case "tool":
      return {
        task,
        starts,
        does: `${task.does} (${task.name}) and tells you the answer`,
        lives: kept,
        notes: task.risk === "safe" ? notes : [...notes, ASKS],
        ...sense,
      };
    default:
      return {
        task,
        starts,
        does: `FRIDAY writes a workflow for “${task.goal}” and tests it`,
        lives: "a workflow of your own, on the Workflows page",
        notes: [
          ...notes,
          "Writing one needs a model. You see its steps on the Workflows page before you turn it on.",
        ],
        ...sense,
      };
  }
}

const TELL_ME =
  /^(?:(?:please|then)\s+)?(?:(?:tell|show|give|send|read)\s+me\s+(?:about\s+)?|(?:mujhe|mujhko|मुझे|मुझको)\s+)/iu;
/** "Aaj ka schedule", "my day": the day he has before him, not the task list of Windows. */
const MY_DAY =
  /^(?:(?:the|my|mera|mere|today'?s|aaj|ka|ki|आज|का|मेरा)\s+)*(?:schedule|day|plan|agenda|din|शेड्यूल|दिन|प्लान)(?:\s+(?:for\s+)?(?:today|the day))?$/iu;
const TELL_ME_END =
  /\s+(?:batao|bata (?:do|dena)|sunao|suna (?:do|dena)|dikhao|dikha (?:do|dena)|बताओ|बता (?:दो|देना)|सुनाओ|दिखाओ)$/iu;
/** How well a request must fit a workflow nobody named. */
const SURE = 0.7;
const NAMES_AGENT = /(?<![\p{L}\p{M}])(?:agent|एजेंट)(?![\p{L}\p{M}])/iu;
const NAMES_WORKFLOW = /(?<![\p{L}\p{M}])(?:work ?flow|वर्कफ़्लो|वर्कफ्लो)(?![\p{L}\p{M}])/iu;
const NAMES_SETUP = /(?<![\p{L}\p{M}])(?:set ?up|सेटअप)(?![\p{L}\p{M}])/iu;

const EVENT_NOTICE: Partial<Record<WorkflowTrigger["kind"], (trigger: WorkflowTrigger) => string>> =
  {
    battery: (trigger) =>
      trigger.below
        ? "The battery is at {{trigger.level}}%. Plug in the charger."
        : trigger.on === "charger"
          ? "The charger is connected."
          : "The PC runs on its battery now.",
    network: (trigger) =>
      trigger.on === "offline" ? "The internet is gone." : "The internet is back.",
    download: () => "A download is finished: {{trigger.name}}",
    file: () => "A new file arrived: {{trigger.name}}",
    calendar: () => "{{trigger.title}} starts at {{trigger.time}}.",
    workflow: () => "A workflow you wait for ended: {{trigger.text}}",
    unlock: () => "Welcome back.",
    return: () => "Welcome back.",
    "app-start": () => "FRIDAY is ready.",
    clipboard: () => "You copied something you wanted to hear about.",
    app: () => "The program you named is open.",
  };

/** The sentence read against what is on this PC. Pure apart from the loaded router. */
export async function planFromLine(
  line: AutomationLine,
  catalog: PlanCatalog,
  now = Date.now(),
): Promise<PlanAnswer> {
  const { trigger, action } = line;
  const plan = (task: AutomationTask): PlanAnswer => ({ ok: true, plan: planOf(task, now) });
  const ask = (text: string): PlanAnswer => ({ ok: false, ask: text });
  if (!trigger) {
    if (line.at === null)
      return ask(
        action
          ? "When should it start? Say a time, like every Monday 9 am, or something that happens, like when a download finishes."
          : "Say what should happen and when, for example: every day at 9 am tell me the weather.",
      );
    if (line.at <= now) return ask("That time has already passed. Say one that is still to come.");
    const text = line.remind ? reminderText(action) : action;
    if (!text) return ask("What should I remind you of?");
    const once = planOf({ kind: "reminder", text, at: line.at, repeat: null }, now);
    if (!line.remind)
      once.notes.push(
        "This happens once. FRIDAY starts things by herself at a time that comes again or on an event, so for one moment she reminds you.",
      );
    return { ok: true, plan: once };
  }
  // Another workflow is named by its name; the trigger needs its id.
  if (trigger.kind === "workflow") {
    const named = namedIn(trigger.ref ?? "", catalog.workflows);
    if (!named)
      return ask(
        `I know no workflow called “${trigger.ref}”. Say its name as on the Workflows page.`,
      );
    trigger.ref = named.id;
  }
  if (line.remind) {
    const text = reminderText(action);
    if (line.repeat) {
      if (!text) return ask("What should I remind you of?");
      const at = nextOccurrence(line.repeat, now);
      if (at === null) return ask("That time never comes. Say another one.");
      return plan({ kind: "reminder", text, at, repeat: line.repeat });
    }
    // "Tell me its name": what the event brings is the notice itself.
    const itself =
      /^(?:(?:its|the|uska|iska|उसका)\s+)?(?:file\s+)?(?:name|level|title|time|naam|नाम)$/iu.test(
        text,
      );
    const words = text && !itself ? capital(text) : EVENT_NOTICE[trigger.kind]?.(trigger);
    if (!words) return ask("What should I tell you then?");
    return plan({ kind: "notice", text: words, trigger });
  }
  if (!action) return ask("And what should happen then?");
  const setup = namedIn(action, catalog.setups);
  if (setup && NAMES_SETUP.test(action)) return plan({ kind: "setup", name: setup.name, trigger });
  if (!setup && NAMES_SETUP.test(action) && !NAMES_WORKFLOW.test(action))
    return ask(
      catalog.setups.length
        ? `Which work setup? You have ${catalog.setups.map((row) => row.name).join(", ")}.`
        : "You have no work setup yet. Make one under Work setups first.",
    );
  const agent = namedIn(action, catalog.agents);
  const workflow = namedIn(action, catalog.workflows);
  if (agent && (NAMES_AGENT.test(action) || !workflow)) {
    if (trigger.kind !== "schedule")
      return ask(
        `${agent.name} is an agent, and an agent starts at a time. Say a time, or name a workflow for this event.`,
      );
    return plan({
      kind: "agent",
      id: agent.id,
      name: agent.name,
      when: trigger.when!,
      enabled: agent.enabled,
    });
  }
  if (workflow) return plan({ kind: "workflow", id: workflow.id, name: workflow.name, trigger });
  if (NAMES_AGENT.test(action)) return ask("Which agent? Say its name as on the Agents page.");
  if (NAMES_WORKFLOW.test(action))
    return ask("Which workflow? Say its name as on the Workflows page.");
  const { chooseActions, proposeAction, argsFor } = await import("./brain/tool-router");
  const usable = catalog.tools.filter((pack) => pack.enabled !== false);
  // "Tell me the weather" asks for the weather: the order to her is no place, name or subject.
  const asked = action.replace(TELL_ME, "").replace(TELL_ME_END, "").trim() || action;
  const wanted = MY_DAY.test(asked) ? "plan my day" : asked;
  const read = chooseActions(wanted, usable, { limit: 1 })[0];
  const pick = read?.ready ? read : proposeAction(wanted, usable)?.entry;
  if (pick?.action) {
    const args = argsFor(pick, wanted);
    if (args.ok)
      return plan({
        kind: "tool",
        ref: pick.tool.id,
        action: pick.action.name,
        name: pick.tool.name,
        does: String(pick.action.summary || pick.action.name.replace(/_/g, " ")),
        said: asked,
        risk: (pick.action.effectiveRisk ?? "exec") as Risk,
        args: args.args,
        trigger,
      });
  }
  // One FRIDAY has already does it: it is started, not written a second time.
  const { chooseCapability } = await import("./brain/capability-choice");
  const known = chooseCapability(
    action,
    catalog.workflows.map((pack) => ({ ...pack, tree: "workflows", enabled: true })) as never,
  )[0];
  if (known && known.score >= SURE)
    return plan({ kind: "workflow", id: known.id, name: known.name, trigger });
  return plan({ kind: "write", goal: action, trigger });
}

export async function planAutomation(text: string, now = Date.now()): Promise<PlanAnswer> {
  if (!isDesktopApp()) return { ok: false, ask: DESKTOP_ONLY };
  const line = readAutomationLine(text, now);
  return planFromLine(line, await readCatalog(), now);
}

/* ------------------------------------------------------------------ making it */

export type Built = Change & { id?: string; route?: string };

const STEP = { id: "do", label: "", risk: "safe" as Risk };

/** The steps of a plan that is a small workflow, and its name. */
export function draftOfTask(
  task: Exclude<AutomationTask, { kind: "reminder" | "agent" | "write" }>,
): WorkflowDraft {
  const tell = (text: string, title: string): WorkflowStep =>
    ({
      id: "tell",
      label: "Tell me",
      kind: "notify",
      title,
      text,
      level: "info",
      risk: "safe",
    }) as WorkflowStep;
  const when = capital(describeTrigger(task.trigger));
  const base = (name: string, steps: WorkflowStep[], description: string): WorkflowDraft => ({
    name: name.slice(0, 60),
    description,
    category: "automation",
    schedule: "on demand",
    steps,
    triggers: [task.trigger],
  });
  switch (task.kind) {
    case "notice": {
      // A sentence with a value in it says little without the value; the others name the notice.
      const whole = task.text.split(/(?<=[.!?])\s+/).filter((part) => !part.includes("{{"));
      const plain = (whole.length ? whole.join(" ") : task.text)
        .replace(/\s*\((?=[^()]*\{\{)[^()]*\)/g, "")
        .replace(/\s+(?:is\s+)?(?:at|on|to|of|:)?\s*\{\{[^}]*\}\}\s*%?/g, "")
        .replace(/[:.!\s]+$/, "")
        .trim();
      return base(
        // With its value cut out the sentence says little: the moment it is about names it.
        task.text.includes("{{") && /^When\b/.test(when)
          ? `Tell me ${when[0]!.toLowerCase()}${when.slice(1)}`
          : `Tell me: ${plain}`,
        [tell(task.text, "FRIDAY")],
        `${when}, FRIDAY tells you: ${plain}`,
      );
    }
    case "workflow":
      return base(
        `${task.name} by itself`,
        [{ ...STEP, label: `Run ${task.name}`, kind: "workflow", ref: task.id } as WorkflowStep],
        `${when}, the workflow ${task.name} starts.`,
      );
    case "setup":
      return base(
        `Open ${task.name}`,
        [
          {
            ...STEP,
            label: `Open the setup ${task.name}`,
            kind: "tool",
            ref: SETUPS_TOOL,
            action: "launch_setup",
            args: { name: task.name },
            risk: "exec",
          } as WorkflowStep,
        ],
        `${when}, the work setup ${task.name} opens.`,
      );
    default:
      return base(
        capital(task.said || task.does),
        [
          {
            ...STEP,
            label: capital(task.does),
            kind: "tool",
            ref: task.ref,
            action: task.action,
            args: task.args,
            risk: task.risk,
          } as WorkflowStep,
          // A model says it in a sentence; with none here the engine lists the answer plainly.
          {
            id: "say",
            label: "Say it in a sentence",
            kind: "brain",
            ref: "brain",
            prompt: `The owner asked: “${task.said || task.does}”. Answer him from the data in one or two plain sentences, with the numbers that matter.`,
            data: "{{steps.do}}",
            risk: "safe",
          } as WorkflowStep,
          tell("{{steps.say.text}}", capital(task.said || task.does)),
        ],
        `${when}, FRIDAY uses ${task.name} and tells you the answer.`,
      );
  }
}

async function saveDraft(draft: WorkflowDraft): Promise<Built> {
  const { listWorkflowPacks, saveWorkflowPack } = await import("./brain/workflow-forge");
  // Two automations may do the same at two times: the second gets a name of its own.
  const taken = new Set((await listWorkflowPacks()).map((pack) => pack.name.toLowerCase()));
  let name = draft.name;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${draft.name} ${n}`;
  const run = await saveWorkflowPack({ ...draft, name }, { host: { submit: submitWithYes } });
  if (run.stage !== "done" || !run.workflowId)
    return { ok: false, text: run.error || "It could not be saved." };
  const id = `workflow:${run.workflowId}`;
  const at = { id, route: automationRoute(id) };
  if (!(await setCapabilityEnabled(run.workflowId, true)))
    return { ok: false, text: `${name} is saved but still off. Turn it on in the list.`, ...at };
  return { ok: true, text: `${name} is set up and on.`, ...at };
}

/** Turns on the sense the plan needs; the plan said so, and the owner said yes to it. */
function watch(plan: AutomationPlan): string {
  if (!plan.sense) return "";
  preferences.setToggle(plan.sense.toggle, true);
  return ` FRIDAY watches “${plan.sense.label}” now.`;
}

/** Makes what the plan says. Called after the owner's yes, never before. */
export async function buildAutomation(plan: AutomationPlan): Promise<Built> {
  const { task } = plan;
  switch (task.kind) {
    case "reminder": {
      await personalDesk.ready();
      const made = personalDesk.add(task.text, task.at, { repeat: task.repeat });
      const id = `reminder:${made.id}`;
      return {
        ok: true,
        text: `I will remind you of “${task.text}”: ${small(plan.starts)}.`,
        id,
        route: automationRoute(id),
      };
    }
    case "agent": {
      const agent = (await agentItems()).find((item) => item.id === task.id);
      if (!agent) return { ok: false, text: `${task.name} is not on this PC any more.` };
      if (!agent.enabled && !(await setCapabilityEnabled(task.id, true)))
        return { ok: false, text: `${task.name} could not be turned on. Its page says why.` };
      const before = agentSchedule(agent);
      agentMemory.choose(task.id, { schedule: task.when, held: false });
      const id = `agent:${task.id}`;
      return {
        ok: true,
        text: `${task.name} runs ${small(plan.starts)}.${before && before !== task.when ? ` Before it was ${before}.` : ""}`,
        id,
        route: automationRoute(id),
      };
    }
    case "write": {
      const { forgeWorkflow, listWorkflowPacks, saveWorkflowPack } =
        await import("./brain/workflow-forge");
      const run = await forgeWorkflow(`${task.goal} (starts ${describeTrigger(task.trigger)})`);
      if (!run.workflowId)
        return { ok: false, text: run.error || "FRIDAY could not write that workflow." };
      const pack = (await listWorkflowPacks()).find((item) => item.id === run.workflowId);
      if (pack && !normalizeTriggers(pack.triggers, pack.schedule).length) {
        const { enabled: _on, origin: _from, risk: _risk, recommended: _best, ...draft } = pack;
        await saveWorkflowPack(
          { ...draft, schedule: "on demand", triggers: [task.trigger] },
          { host: { submit: submitWithYes } },
        );
      }
      const id = `workflow:${run.workflowId}`;
      return {
        ok: true,
        text: `The workflow is written and tested. Look at its steps, then turn it on.${watch(plan)}`,
        id,
        route: automationRoute(id),
      };
    }
    default: {
      if (task.kind === "setup") {
        // The step may only open the setup when its action is on.
        await setCapabilityEnabled(`${SETUPS_TOOL}#launch_setup`, true);
      }
      const built = await saveDraft(draftOfTask(task));
      return built.ok ? { ...built, text: `${built.text}${watch(plan)}` } : built;
    }
  }
}

/** Tries a plan's reading part once, so the owner sees an answer before he says yes. Only for a tool that reads. */
export async function tryPlan(plan: AutomationPlan): Promise<Change | null> {
  const { task } = plan;
  if (task.kind !== "tool" || task.risk !== "safe") return null;
  const answer = await invokeToolPack(`${task.ref}#${task.action}`, task.args);
  const { resultLine } = await import("./brain/tool-proposals");
  return answer.ok
    ? { ok: true, text: resultLine(answer.value) }
    : { ok: false, text: answer.error || "It gave no answer." };
}

/** The short form as the same task a sentence makes. */
export type FormInput = {
  when: WorkflowTrigger;
  what: "remind" | "workflow" | "agent" | "setup" | "goal";
  /** Words of the reminder, a goal, or the id (a setup's name) of what was chosen. */
  value: string;
};

export async function planFromForm(input: FormInput, now = Date.now()): Promise<PlanAnswer> {
  const { when, what } = input;
  const value = input.value.trim();
  const rule = when.kind === "schedule" ? parseRecurrence(when.when ?? "") : null;
  if (when.kind === "schedule" && !rule)
    return {
      ok: false,
      ask: "Say a time that comes again: daily 9 am, every Monday 8 am, every 15 minutes.",
    };
  const trigger: WorkflowTrigger = rule ? { ...when, when: scheduleTextOf(rule) } : when;
  const line: AutomationLine = { trigger, at: null, repeat: rule, action: value, remind: false };
  const catalog = await readCatalog();
  const plan = (task: AutomationTask): PlanAnswer => ({ ok: true, plan: planOf(task, now) });
  if (what === "remind") return planFromLine({ ...line, remind: true }, catalog, now);
  if (!value) return { ok: false, ask: "Choose what should happen." };
  if (what === "setup") return plan({ kind: "setup", name: value, trigger });
  if (what === "workflow") {
    const pack = catalog.workflows.find((item) => item.id === value);
    return pack
      ? plan({ kind: "workflow", id: pack.id, name: pack.name, trigger })
      : { ok: false, ask: "That workflow is not there any more." };
  }
  if (what === "agent") {
    const agent = catalog.agents.find((item) => item.id === value);
    if (!agent) return { ok: false, ask: "That agent is not there any more." };
    if (!rule) return { ok: false, ask: "An agent starts at a time. Choose At a time." };
    return plan({
      kind: "agent",
      id: agent.id,
      name: agent.name,
      when: trigger.when!,
      enabled: agent.enabled,
    });
  }
  return planFromLine(line, catalog, now);
}
