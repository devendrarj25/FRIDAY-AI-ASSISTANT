/**
 * FRIDAY · automations in chat and voice
 *
 * Carries out what automation-commands.ts read, on the same rows and through the same switches as the Automations page
 * (automations-host.ts). A new automation is said first as a plan and made after the owner's yes; pausing and resuming
 * can be taken back with "undo". What an automation changes still waits for his yes when it starts.
 */
import { SOURCES, canStart, weekOf, type Automation } from "../automations";
import { automationLine } from "../automations-awareness";
import {
  DESKTOP_ONLY,
  changeTime,
  loadAutomations,
  removeAutomation,
  runAutomation,
  switchAutomation,
} from "../automations-host";
import { buildAutomation, planAutomation, type AutomationPlan } from "../automations-plan";
import { AUTOMATIONS_ADDRESS, automationRoute } from "../automations-sections";
import { isDesktopApp } from "../desktop";
import { modelRegistry } from "../model-registry";
import { autonomy } from "../self/autonomy";
import { READY_SETUPS, listSetups, partWords, setupAction } from "../work-setups";
import { clockOf, dayName, whenOf } from "../workflow-agenda";
import { parseAutomationCommand, type AutomationCommand } from "./automation-commands";
import type { SectionOptions, SectionResult } from "./section-managers";
import { meaningWords } from "./tool-phrases";

type Reply = Omit<SectionResult, "handled" | "about">;
const PAGE = { label: "Open Automations", route: AUTOMATIONS_ADDRESS.route({}) };
const SETUPS = {
  label: "Open Work setups",
  route: AUTOMATIONS_ADDRESS.route({ section: "setups" }),
};
const say = (reply: Reply): SectionResult => ({
  handled: true,
  about: "automation",
  links: [PAGE],
  ...reply,
});
const LISTED = 10;
const YES =
  /^(?:yes|yeah|yep|ok(?:ay)?|sure|do it|go ahead|set it up|haa?n|ha|theek hai|thik hai|kar ?do|karo|bana ?do|banao|laga ?do|हाँ|हां|हा|ठीक है|कर दो|बना दो|करो)(?:[\s,]+(?:please|ji|do it|kar ?do|bana ?do|जी|कर दो))*[.!।\s]*$/iu;
const NO =
  /^(?:no|nope|cancel|leave it|don'?t|nahi|nahin|mat karo|rehne do|chhodo|नहीं|मत करो|रहने दो|छोड़ो)[.!।\s]*$/iu;

/** What waits for the owner's answer: a plan, or a change that cannot be taken back. */
let waiting: { do: () => Promise<SectionResult>; line?: string } | null = null;
/** A plan that lacks its time or its work: the next line is read together with it. */
let half = "";

/** The automation a name means: the exact one, else the one its words fit best. */
export function findAutomation(name: string, rows: readonly Automation[]): Automation[] {
  const want = name.toLowerCase().trim();
  const exact = rows.filter((row) => row.name.toLowerCase() === want);
  if (exact.length) return exact;
  const inside = rows.filter((row) => row.name.toLowerCase().includes(want));
  const words = meaningWords(name);
  const scored = rows
    .map((row) => {
      const held = new Set(meaningWords(`${row.name} ${row.starts.join(" ")}`));
      return { row, hits: words.filter((word) => held.has(word)).length };
    })
    .filter((entry) => entry.hits > 0 && entry.hits * 2 > words.length)
    .sort((a, b) => b.hits - a.hits);
  const best = inside.length
    ? inside
    : scored.filter((entry) => entry.hits === scored[0]!.hits).map((entry) => entry.row);
  // One he uses is meant before one that only ships.
  const live = best.filter((row) => row.state !== "ready");
  return live.length ? live : best;
}

const planText = (plan: AutomationPlan) =>
  [
    `Starts: ${plan.starts}.`,
    `Then: ${plan.does}.`,
    `Kept in ${plan.lives}.`,
    ...plan.notes,
    plan.task.kind === "write" ? "Shall I write it?" : "Shall I set it up?",
  ].join("\n");

/** What was just set up, by the name it has now, for "usko band karo" on the next line. */
async function namedAs(id: string | undefined): Promise<Pick<SectionResult, "named">> {
  const row = id
    ? (await loadAutomations().catch(() => ({ rows: [] as Automation[] }))).rows.find(
        (item) => item.id === id,
      )
    : undefined;
  return row ? { named: [{ one: "automation", name: row.name }] } : {};
}

const HOUR = /\b(?:(?:subah|shaam|sham|raat|dopahar)\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)\b/i;
/** "Actually 8 baje kar do": the plan that waits for a yes, at another hour. */
const OTHER_HOUR = new RegExp(
  `^(?:(?:actually|nahi|no|sorry|arre|achha|accha|make it|ise|isko)[\\s,]+)*(${HOUR.source})(?:\\s+(?:kar\\s*(?:o|do)|rakh\\s*(?:o|do)|instead|please))*[\\s.!।]*$`,
  "i",
);
const REFUSES = /\b(?:mat|don'?t|do not|never)\b|(?<![\p{L}\p{M}])मत(?![\p{L}\p{M}])/iu;

async function propose(line: string): Promise<SectionResult> {
  const answer = await planAutomation(line);
  if (!answer.ok) {
    half = line;
    return say({ kind: "create-ask", ok: false, text: answer.ask, asks: true });
  }
  half = "";
  const { plan } = answer;
  waiting = {
    line,
    do: async () => {
      const made = await buildAutomation(plan);
      return say({
        kind: "create",
        ok: made.ok,
        text: made.text,
        ...(made.route ? { links: [{ label: "Open it", route: made.route }] } : {}),
        ...(await namedAs(made.id)),
      });
    },
  };
  return say({
    kind: "create",
    ok: true,
    text: planText(plan),
    spoken: `${plan.starts}: ${plan.does}. ${plan.notes[0] ?? ""} Shall I set it up?`.replace(
      /\s+/g,
      " ",
    ),
    chips: [
      { label: plan.task.kind === "write" ? "Write it" : "Set it up", prompt: "yes" },
      { label: "No", prompt: "no" },
    ],
    asks: true,
  });
}

/** Turns some on or off together, with the way back. */
async function flip(rows: readonly Automation[], on: boolean): Promise<SectionResult> {
  const done: Automation[] = [];
  const failed: string[] = [];
  let last = "";
  for (const row of rows) {
    const change = await switchAutomation(row, on);
    last = change.text;
    if (change.ok) done.push(row);
    else failed.push(change.text);
  }
  return say({
    kind: on ? "enable" : "disable",
    ok: failed.length === 0,
    text:
      rows.length === 1
        ? last
        : `${done.length} automations are ${on ? "on again" : "paused"}.${failed.length ? ` ${failed.join(" ")}` : ""}`,
    ...(done.length
      ? {
          chips: [{ label: "Undo", prompt: "undo" }],
          undo: async () => {
            const { rows: now } = await loadAutomations();
            for (const row of done) {
              const live = now.find((item) => item.id === row.id);
              if (live) await switchAutomation(live, !on);
            }
            return {
              ok: true,
              text: `${done.length === 1 ? `${done[0]!.name} is` : `${done.length} automations are`} ${on ? "paused" : "on"} again, as before.`,
            };
          },
        }
      : {}),
  });
}

const STATUS_SAID = {
  all: "",
  on: " that are on",
  paused: " that are paused",
  attention: " that need a look",
  ready: " that are ready to turn on",
} as const;

async function withOne(
  name: string,
  go: (row: Automation) => Promise<SectionResult> | SectionResult,
): Promise<SectionResult> {
  const { rows, upkeep } = await loadAutomations();
  const found = findAutomation(name, [...rows, ...upkeep]);
  if (found.length === 1) return go(found[0]!);
  if (found.length > 1)
    return say({
      kind: "describe",
      ok: false,
      text: `Which one do you mean? ${found
        .slice(0, 5)
        .map((row) => `“${row.name}” (${SOURCES[row.source].one.toLowerCase()})`)
        .join(", ")}.`,
    });
  return say({
    kind: "describe",
    ok: false,
    text: `I found no automation called “${name}”.`,
    chips: [{ label: "Show my automations", prompt: "show my automations" }],
  });
}

async function setupPart(
  command: Extract<AutomationCommand, { kind: "setup-part" }>,
): Promise<SectionResult> {
  const setup = (await listSetups()).find(
    (row) => row.name.toLowerCase() === command.setup.toLowerCase(),
  );
  if (!setup)
    return say({
      kind: "edit",
      ok: false,
      text: `You have no work setup called “${command.setup}”.`,
      links: [SETUPS],
    });
  let model = command.model ?? undefined;
  if (model) {
    const want = model.toLowerCase();
    const known = modelRegistry
      .getSnapshot()
      .models.find(
        (row) => row.id.toLowerCase() === want || row.label.toLowerCase().includes(want),
      );
    if (/^(?:auto|automatic|your choice)$/i.test(model)) model = "auto";
    else if (known) model = known.id;
    else
      return say({
        kind: "edit",
        ok: false,
        text: `I know no model called “${model}”.`,
        links: [SETUPS],
      });
  }
  const answer = await setupAction("save_setup", {
    name: setup.name,
    ...(typeof command.quiet === "boolean" ? { quiet: command.quiet } : {}),
    ...(typeof command.volume === "number" ? { volume: Math.min(100, command.volume) } : {}),
    ...(model ? { model } : {}),
  });
  return say({
    kind: "edit",
    ok: answer.ok,
    text: answer.ok
      ? `When ${setup.name} opens now: ${partWords(answer.value["with"] as never).join(", ")}.`
      : (answer.error ?? "It could not be saved."),
    links: [SETUPS],
  });
}

/** The saved work setups, or what one is and the ready ones to start from. */
async function setupsHere(what: boolean, wanted = ""): Promise<SectionResult> {
  const saved = await listSetups().catch(() => null);
  if (!saved)
    return say({
      kind: "list",
      ok: false,
      text: "I could not read your work setups right now.",
      links: [SETUPS],
    });
  return say({
    kind: wanted ? "open" : "list",
    ok: !wanted,
    text: [
      ...(what
        ? [
            "A work setup opens the programs, folders and web pages of one kind of work together, and can set the sound and a model with it.",
          ]
        : []),
      ...(wanted ? [`You have no work setup called “${wanted}”.`] : []),
      saved.length
        ? `Saved: ${saved.map((row) => row.name).join(", ")}. Say “open my ${saved[0]!.name} setup”.`
        : "You have not saved one yet.",
      `Ready ones to add: ${READY_SETUPS.map((row) => row.name).join(", ")}. Say “add the ready setup ${READY_SETUPS[0]!.name}”, or “office setup banao: chrome aur excel”.`,
    ].join(" "),
    named: saved.map((row) => ({ one: "setup", name: row.name })),
    links: [SETUPS],
  });
}

async function carryOut(command: AutomationCommand): Promise<SectionResult | null> {
  const now = Date.now();
  switch (command.kind) {
    case "open":
      return say({ kind: "open", ok: true, text: "Here is the Automations page." });
    case "list": {
      const { rows, problems } = await loadAutomations();
      const shown = rows.filter((row) =>
        command.status === "all" ? row.state !== "ready" : row.state === command.status,
      );
      const ready = rows.filter((row) => row.state === "ready").length;
      const lines = shown.slice(0, LISTED).map((row) => `- ${automationLine(row, now)}`);
      return say({
        kind: "list",
        ok: true,
        text: [
          shown.length
            ? `${shown.length} automations${STATUS_SAID[command.status]}:`
            : command.status === "all" || command.status === "on"
              ? `Nothing starts by itself yet. ${ready} are ready to turn on, or say one sentence and I set it up.`
              : `There are no automations${STATUS_SAID[command.status]}.`,
          ...lines,
          ...(shown.length > LISTED ? [`and ${shown.length - LISTED} more on the page.`] : []),
          ...problems.map((row) => `${SOURCES[row.source].many} did not answer: ${row.error}`),
        ].join("\n"),
        spoken: shown.length
          ? `${shown.length} automations${STATUS_SAID[command.status]}. ${shown
              .slice(0, 3)
              .map((row) => row.name)
              .join(", ")}${shown.length > 3 ? " and more" : ""}.`
          : "No automation like that.",
      });
    }
    case "next": {
      const { rows } = await loadAutomations();
      const turn = rows
        .flatMap((row) => {
          const at = row.on ? row.nextAfter(now) : null;
          return at ? [{ row, at }] : [];
        })
        .sort((a, b) => a.at - b.at);
      // What runs every few minutes is always next; the one that comes once in a while is what is asked about.
      const often = turn.filter(({ row, at }) => (row.nextAfter(at) ?? Infinity) - at < 3_600_000);
      const rest = turn.filter((one) => !often.includes(one));
      return say({
        kind: "list",
        ok: true,
        text: rest.length
          ? `Next: ${rest[0]!.row.name}, ${whenOf(rest[0]!.at, now)}.${rest[1] ? ` Then ${rest[1].row.name}, ${whenOf(rest[1].at, now)}.` : ""}${often.length ? ` ${often.map((one) => one.row.name).join(" and ")} ${often.length === 1 ? "looks" : "look"} every few minutes.` : ""}`
          : "Nothing starts by the clock now.",
      });
    }
    case "week": {
      const { rows } = await loadAutomations();
      const days = weekOf(
        rows,
        now,
        command.day === "today" ? 1 : command.day === "tomorrow" ? 2 : 7,
      );
      const midnight = new Date(now).setHours(0, 0, 0, 0);
      const wanted = days.filter((day) =>
        command.day === "tomorrow" ? day.start > midnight : true,
      );
      const lines = wanted.flatMap((day) => [
        `${dayName(day.start, now)}:`,
        ...day.rows
          .slice(0, LISTED)
          .map(
            (row) =>
              `- ${row.times.map(clockOf).join(", ")}${row.more ? " …" : ""} ${row.automation.name}`,
          ),
      ]);
      const events = rows.filter((row) => canStart(row) && row.byEvent).length;
      const total = wanted.reduce((sum, day) => sum + day.rows.length, 0);
      return say({
        kind: "list",
        ok: true,
        text: [
          total ? "By the clock:" : "Nothing starts by the clock then.",
          ...lines,
          ...(events ? [`${events} more wait for something to happen.`] : []),
        ].join("\n"),
        spoken: total
          ? `${total} by the clock. First ${wanted[0]!.rows[0]!.automation.name} at ${clockOf(wanted[0]!.rows[0]!.times[0]!)}.`
          : "Nothing starts by the clock then.",
        links: [{ label: "Open the week", route: AUTOMATIONS_ADDRESS.route({ section: "week" }) }],
      });
    }
    case "ran": {
      const { activity } = await loadAutomations();
      const midnight = new Date(now).setHours(0, 0, 0, 0);
      const rows = activity.filter(
        (row) => row.alone && row.source !== "upkeep" && row.at >= midnight,
      );
      return say({
        kind: "history",
        ok: true,
        text: rows.length
          ? [
              `${rows.length} ran by themselves today:`,
              ...rows
                .slice(0, LISTED)
                .map(
                  (row) =>
                    `- ${clockOf(row.at)} ${row.name}: ${row.ok ? "worked" : `failed, ${row.text}`}`,
                ),
            ].join("\n")
          : "Nothing ran by itself today, apart from my own upkeep.",
        links: [
          { label: "Open Activity", route: AUTOMATIONS_ADDRESS.route({ section: "activity" }) },
        ],
      });
    }
    case "about":
      return withOne(command.target, (row) =>
        say({
          kind: "describe",
          ok: true,
          text: [
            `${automationLine(row, now)}.`,
            row.why,
            row.last
              ? `Last run ${dayName(new Date(row.last.at).setHours(0, 0, 0, 0), now).toLowerCase()} at ${clockOf(row.last.at)}: ${row.last.ok ? "worked" : "failed"}${row.last.text ? `, ${row.last.text}` : ""}.`
              : "It has not run yet.",
          ]
            .filter(Boolean)
            .join(" "),
          links: [{ label: `Open ${row.name}`, route: automationRoute(row.id) }],
        }),
      );
    case "switch":
      return withOne(command.target, (row) => flip([row], command.on));
    case "switch-all": {
      const { rows } = await loadAutomations();
      const of = command.source;
      const some = rows.filter(
        (row) => (!of || row.source === of) && (command.on ? row.state === "paused" : row.on),
      );
      const what = of ? `${SOURCES[of].many.toLowerCase()} that start by themselves` : "";
      if (!some.length)
        return say({
          kind: "disable",
          ok: true,
          text: what
            ? `None of your ${what} is ${command.on ? "paused" : "on"}.`
            : command.on
              ? "No automation is paused."
              : "No automation is on.",
        });
      waiting = { do: () => flip(some, command.on) };
      return say({
        kind: command.on ? "enable" : "disable",
        ok: true,
        text: `${command.on ? "Turn on" : "Pause"} ${some.length === 1 ? `the one ${of ? `${SOURCES[of].one.toLowerCase()} that starts by itself` : "automation"}` : `all ${some.length}${what ? ` ${what}` : ""}`}: ${some
          .slice(0, 6)
          .map((row) => row.name)
          .join(", ")}${some.length > 6 ? ` and ${some.length - 6} more` : ""}?`,
        chips: [
          { label: "Yes", prompt: "yes" },
          { label: "No", prompt: "no" },
        ],
        asks: true,
      });
    }
    case "run":
      if (autonomy.getSnapshot().halted)
        return say({
          kind: "run",
          ok: false,
          text: "Stop everything is on, so nothing was started. Turn it off first.",
        });
      return withOne(command.target, async (row) => {
        const done = await runAutomation(row, "chat");
        return say({ kind: "run", ok: done.ok, text: done.text });
      });
    case "time":
      return withOne(command.target, async (row) => {
        const before = row.when ?? "";
        let done = await changeTime(row, command.words);
        if (!done.ok) {
          // "Iska time 9 baje karo": the same days, at another hour.
          const { plainTime } = await import("./tool-manager");
          const said = plainTime(command.words);
          const clock = /^daily (\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i.exec(said)?.[1];
          const old = /\b\d{1,2}:\d{2}(?:\s*(?:am|pm))?|\b\d{1,2}\s*(?:am|pm)\b/i;
          const next = clock && old.test(before) ? before.replace(old, clock) : said;
          if (next !== command.words) done = await changeTime(row, next);
        }
        return say({
          kind: "schedule",
          ok: done.ok,
          text: done.text,
          ...(done.ok && before
            ? {
                chips: [{ label: "Undo", prompt: "undo" }],
                undo: async () => {
                  const live = (await loadAutomations()).rows.find((item) => item.id === row.id);
                  return live ? changeTime(live, before) : { ok: false, text: "It is gone." };
                },
              }
            : {}),
        });
      });
    case "remove":
      return withOne(command.target, (row) => {
        waiting = {
          do: async () => {
            const done = await removeAutomation(row);
            return say({ kind: "remove", ok: done.ok, text: done.text });
          },
        };
        return say({
          kind: "remove",
          ok: true,
          text: `Remove “${row.name}” (${SOURCES[row.source].one.toLowerCase()}, ${row.starts[0]?.toLowerCase()})?`,
          chips: [
            { label: "Yes, remove it", prompt: "yes" },
            { label: "No", prompt: "no" },
          ],
          asks: true,
        });
      });
    case "create":
      return propose(command.line);
    case "create-ask":
      half = "";
      return say({
        kind: "create-ask",
        ok: true,
        text: "Say what should happen and when, in one sentence. For example: every day at 7 am tell me the weather. Or: jab Downloads me PDF aaye to mujhe batao.",
        asks: true,
      });
    case "setups-ready":
      return say({
        kind: "list",
        ok: true,
        text: [
          "Ready work setups:",
          ...READY_SETUPS.map((row) => `- ${row.name}: ${row.note}`),
          "Say “add the ready setup Study”.",
        ].join("\n"),
        links: [SETUPS],
      });
    case "setups":
      return setupsHere(Boolean(command.what));
    case "setup-open": {
      const want = command.name.toLowerCase();
      const known = (await listSetups().catch(() => [])).some((row) => {
        const own = row.name.toLowerCase();
        return own === want || own.includes(want) || want.includes(own);
      });
      // A saved one is opened by the toolkit, which asks first.
      return known ? null : setupsHere(false, command.name);
    }
    case "setup-make": {
      const answer = await setupAction("save_setup", { name: command.name, open: command.open });
      return say({
        kind: "create",
        ok: answer.ok,
        text: answer.ok
          ? `${command.name} is saved. It opens ${command.open.join(", ")}. Say “open my ${command.name} setup” when you need it.`
          : (answer.error ?? "It could not be saved."),
        links: [SETUPS],
        named: answer.ok ? [{ one: "setup", name: command.name }] : [],
      });
    }
    case "setup-add": {
      const row = READY_SETUPS.find(
        (item) => item.name.toLowerCase() === command.name.toLowerCase(),
      );
      if (!row)
        return say({
          kind: "create",
          ok: false,
          text: `There is no ready setup “${command.name}”. There are ${READY_SETUPS.map((item) => item.name).join(", ")}.`,
          links: [SETUPS],
        });
      const answer = await setupAction("save_setup", {
        name: row.name,
        note: row.note,
        open: row.open,
        ...row.with,
      });
      return say({
        kind: "create",
        ok: answer.ok,
        text: answer.ok
          ? `${row.name} is saved. Say “open my ${row.name} setup” when you need it.`
          : (answer.error ?? "It could not be saved."),
        links: [SETUPS],
      });
    }
    default:
      return setupPart(command);
  }
}

export const automationManager = {
  async manage(line: string, _options: SectionOptions): Promise<SectionResult | null> {
    const command = parseAutomationCommand(line);
    if (!command) return null;
    waiting = null;
    if (!isDesktopApp()) return say({ kind: "list", ok: false, text: DESKTOP_ONLY });
    return carryOut(command);
  },
  /** The line after a plan, a question or a "which time". Null when it was about something else. */
  async answer(line: string, _options: SectionOptions): Promise<SectionResult | null> {
    const next = waiting;
    const before = half;
    waiting = null;
    half = "";
    const text = line.trim();
    if (NO.test(text) && (next || before))
      return say({ kind: "create", ok: true, text: "All right, nothing was changed." });
    if (next) {
      if (YES.test(text)) return next.do();
      const hour = OTHER_HOUR.exec(text)?.[1];
      if (hour && next.line && HOUR.test(next.line)) return propose(next.line.replace(HOUR, hour));
      // "Money keeper ko mat chalao": the plan is refused in his own words.
      return REFUSES.test(text)
        ? say({ kind: "create", ok: true, text: "All right, nothing was changed." })
        : null;
    }
    // A new command is not the missing half of the old one.
    if (!parseAutomationCommand(text)) {
      if (!before) return /\s/.test(text) ? propose(text) : null;
      return text.length <= 200 ? propose(`${before}, ${text}`) : null;
    }
    return null;
  },
};
