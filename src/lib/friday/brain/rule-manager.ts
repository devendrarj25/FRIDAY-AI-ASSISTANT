/**
 * FRIDAY · the rule book in chat and voice
 *
 * Carries out what rule-commands.ts read, on the same store the Rules tab of Brain shows (identity.ts): list, say, test,
 * write, change, move, switch, remove. Every change is said back as it happened and the owner's next "undo" takes it
 * back. A rule tells FRIDAY how to work; it never gives a permission, and the answer says so when a rule sounds like one.
 */
import { projectWorkspaces } from "../project-workspace-engine";
import { looksLikeQuestion } from "./lexicon";
import { identity, type IdentityRule } from "./identity";
import {
  parseRuleCommand,
  type KnownProjects,
  type RuleCommand,
  type RuleTarget,
} from "./rule-commands";
import {
  createRule,
  moveRule,
  orderedRules,
  READY_RULES,
  ruleProblem,
  takenAs,
  takeReady,
} from "./rule-book";
import { ruleMoment } from "./rule-moment";
import { titleIsApp } from "./rule-match";
import { lastWindow, sameScope, scopeLabel, type RuleScope } from "./rule-scope";
import type { SectionOptions, SectionResult } from "./section-managers";
import { meaningWords } from "./tool-phrases";

export const RULES_ROUTE = "/brain?section=rules";
const LINK = { label: "Open Rules", route: RULES_ROUTE };
/** Rules named in one spoken or written list. */
const LISTED = 12;

const oneLine = (text: string, max = 110) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const stateOf = (rule: IdentityRule) =>
  !rule.approved ? "waits for your yes" : rule.enabled ? "on" : "off";

/** "Coding, only when it fits", or "" for a rule that holds everywhere and always. */
export function whereOf(rule: IdentityRule): string {
  return [
    rule.scope && rule.scope.kind !== "everywhere" ? scopeLabel(rule.scope) : "",
    rule.when === "relevant" ? "when it fits" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const lineOf = (rule: IdentityRule, order: readonly IdentityRule[]) => {
  const where = whereOf(rule);
  const extra = [where, stateOf(rule) === "on" ? "" : stateOf(rule)].filter(Boolean).join(", ");
  return `${order.findIndex((row) => row.id === rule.id) + 1}. ${oneLine(rule.text)}${extra ? ` (${extra})` : ""}`;
};

/** The rule a line means: its number, or the one its words fit best. Several that fit alike are asked about. */
export function findRule(
  target: RuleTarget,
  order = orderedRules(),
): { rule: IdentityRule } | { candidates: IdentityRule[] } {
  if ("number" in target) {
    const rule = (target.own ? order.filter((row) => row.source !== "seed") : order)[
      target.number - 1
    ];
    return rule ? { rule } : { candidates: [] };
  }
  const want = target.words.toLowerCase();
  const nameOf = (rule: IdentityRule) =>
    READY_RULES.find((ready) => ready.id === rule.from)?.name.toLowerCase() ?? "";
  const named = order.filter((rule) => nameOf(rule) === want || rule.text.toLowerCase() === want);
  if (named.length === 1) return { rule: named[0]! };
  const words = meaningWords(target.words);
  if (!words.length) return { candidates: [] };
  const scored = order
    .map((rule) => {
      const held = new Set(meaningWords(`${rule.text} ${nameOf(rule)} ${whereOf(rule)}`));
      return { rule, hits: words.filter((word) => held.has(word)).length };
    })
    .filter((row) => row.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  const best = scored.filter((row) => row.hits === scored[0]?.hits);
  // His own rule is meant before a built-in one that uses the same word.
  const own = best.filter((row) => row.rule.source !== "seed");
  const pool = own.length ? own : best;
  if (pool.length === 1 && pool[0]!.hits * 2 >= words.length) return { rule: pool[0]!.rule };
  return { candidates: pool.slice(0, 4).map((row) => row.rule) };
}

type Reply = Omit<SectionResult, "handled" | "about">;
const say = (reply: Reply): SectionResult => ({
  handled: true,
  about: "rule",
  links: [LINK],
  ...reply,
});
const UNDO_CHIP = [{ label: "Undo", prompt: "undo" }];

/** What the owner should know about a rule he just made or placed. */
function note(rule: IdentityRule): string {
  const notes: string[] = [];
  if (
    /\b(?:without asking|don'?t ask|never ask|no (?:approval|confirmation)|bina puch\w*)\b|बिना पूछे/iu.test(
      rule.text,
    )
  )
    notes.push(
      "A rule gives no permission: what needs your yes still asks. That dial is in Settings, Autonomy.",
    );
  const scope = rule.scope;
  if (scope?.kind === "app") {
    const window = lastWindow();
    if (!window)
      notes.push(
        `I hear which app is in front only while the sense “Foreground window” is on; until then it holds when you name ${scope.name}.`,
      );
    else if (!titleIsApp(window, scope.name))
      notes.push(`It starts when you work in ${scope.name}.`);
  }
  return notes.length ? ` ${notes.join(" ")}` : "";
}

function missing(target: RuleTarget, candidates: IdentityRule[]): SectionResult {
  const order = orderedRules();
  if (candidates.length)
    return say({
      kind: "describe",
      ok: false,
      text: `Which rule do you mean?\n${candidates.map((rule) => lineOf(rule, order)).join("\n")}\nSay it with its number.`,
      spoken: `Several rules fit: ${candidates.map((rule) => `number ${order.indexOf(rule) + 1}`).join(", ")}. Which one?`,
    });
  return say({
    kind: "describe",
    ok: false,
    text:
      "number" in target
        ? `There is no rule ${target.number}. The rule book holds ${count(order.length, "rule")}.`
        : `I found no rule about “${oneLine(target.words, 60)}”.`,
    chips: [{ label: "Show my rules", prompt: "show me your rules" }],
  });
}

/** A change to one rule, with the way back. */
function changed(before: IdentityRule, kind: Reply["kind"], text: string): SectionResult {
  const number = orderedRules().findIndex((row) => row.id === before.id) + 1;
  return say({
    ...(number ? { named: [{ one: "rule", name: `rule ${number}`, say: `rule ${number}` }] } : {}),
    kind,
    ok: true,
    text,
    chips: UNDO_CHIP,
    undo: async () => {
      identity.putBack(before);
      return { ok: true, text: `Taken back: “${oneLine(before.text, 80)}” is as it was.` };
    },
  });
}

function list(command: Extract<RuleCommand, { kind: "list" }>): SectionResult {
  const order = orderedRules();
  const rows = order.filter((rule) => {
    if (command.scope && !sameScope(rule.scope, command.scope)) return false;
    if (command.filter === "on") return stateOf(rule) === "on";
    if (command.filter === "off") return stateOf(rule) === "off";
    if (command.filter === "waiting") return !rule.approved;
    if (command.filter === "mine") return rule.source !== "seed";
    return true;
  });
  const on = order.filter((rule) => stateOf(rule) === "on").length;
  const own = order.filter((rule) => rule.source !== "seed").length;
  const instructions = identity.getSnapshot().profile.customInstructions.trim();
  const custom = instructions
    ? ` Your custom instructions (${count(instructions.split(/\n+/).length, "line")}) are read with them.`
    : "";
  if (!rows.length) {
    const what = command.scope
      ? `for ${scopeLabel(command.scope)}`
      : command.filter === "off"
        ? "that is off"
        : command.filter === "waiting"
          ? "that waits for your yes"
          : "of your own yet";
    return say({
      kind: "list",
      ok: true,
      text: `There is no rule ${what}. ${count(on, "rule")} of ${order.length} are on.${custom} Say “add a rule: …”, or ask me to suggest some.`,
      chips: [{ label: "Suggest rules", prompt: "suggest some rules" }],
    });
  }
  // His own first: the built-in ones are FRIDAY's nature and seldom what he asks for.
  const shown = [
    ...rows.filter((rule) => rule.source !== "seed"),
    ...rows.filter((rule) => rule.source === "seed"),
  ].slice(0, LISTED);
  const rest = rows.length - shown.length;
  const head = `${count(on, "rule")} on of ${order.length}, ${own} of them your own.${custom}`;
  return say({
    kind: "list",
    ok: true,
    named: shown.map((rule) => {
      const number = `rule ${order.indexOf(rule) + 1}`;
      return { one: "rule", name: number, say: number };
    }),
    text: `${head}\n${shown.map((rule) => lineOf(rule, order)).join("\n")}${rest ? `\nand ${rest} more on the page.` : ""}`,
    spoken: `${head} ${shown
      .slice(0, 3)
      .map((rule) => oneLine(rule.text, 70))
      .join(" ")} The rest is on the screen.`,
  });
}

function judge(command: Extract<RuleCommand, { kind: "test" }>): SectionResult {
  const order = orderedRules();
  const rows = identity.judge(ruleMoment(command.line));
  if (command.target) {
    const found = findRule(command.target, order);
    if (!("rule" in found)) return missing(command.target, found.candidates);
    const row = rows.find((entry) => entry.rule.id === found.rule.id)!;
    return say({
      kind: "test",
      ok: true,
      text: `Rule ${order.indexOf(found.rule) + 1} ${row.verdict.applies ? "holds" : "does not hold"} for “${oneLine(command.line, 80)}”. ${row.verdict.why}`,
    });
  }
  const placed = rows.filter((row) => row.verdict.applies && whereOf(row.rule));
  const always = rows.filter((row) => row.verdict.applies && !whereOf(row.rule)).length;
  return say({
    kind: "test",
    ok: true,
    text: `For “${oneLine(command.line, 80)}” ${count(always, "rule")} always hold${always === 1 ? "s" : ""}${
      placed.length
        ? `, and ${placed.length === 1 ? "this one" : "these"} because of what it is about:\n${placed.map((row) => `${lineOf(row.rule, order)} ${row.verdict.why}`).join("\n")}`
        : ". No rule with a place of its own fits."
    }`,
  });
}

function readyMade(scope: RuleScope | undefined): SectionResult {
  const rules = identity.getSnapshot().rules;
  const rows = READY_RULES.filter(
    (ready) => !takenAs(ready, rules) && (!scope || sameScope(ready.scope, scope)),
  );
  if (!rows.length)
    return say({
      kind: "list",
      ok: true,
      text: scope
        ? `I have no more ready-made rules for ${scopeLabel(scope)}. Say “add a rule: …” in your own words.`
        : "You have taken every ready-made rule.",
    });
  // One of each group first, so a short list still shows the breadth.
  const seen = new Set<string>();
  const first = scope ? rows : rows.filter((row) => !seen.has(row.group) && seen.add(row.group));
  const shown = first.slice(0, 8);
  return say({
    kind: "list",
    ok: true,
    text: `Ready-made rules${scope ? ` for ${scopeLabel(scope)}` : ""}, none of them on:\n${shown.map((ready) => `${ready.name}: ${ready.text}`).join("\n")}${rows.length > shown.length ? `\n${rows.length - shown.length} more are on the page.` : ""}`,
    chips: shown
      .slice(0, 4)
      .map((ready) => ({ label: ready.name, prompt: `add the ready-made rule ${ready.name}` })),
  });
}

function carryOut(command: RuleCommand): SectionResult {
  if (command.kind === "list") return list(command);
  if (command.kind === "test") return judge(command);
  if (command.kind === "ready") return readyMade(command.scope);
  if (command.kind === "open")
    return say({ kind: "open", ok: true, text: "Your rules are on the Brain page, tab Rules." });
  if (command.kind === "used") {
    const last = identity.lastTurnRules();
    const placed = last?.rules.filter((rule) => whereOf(rule)) ?? [];
    const own = last?.rules.filter((rule) => rule.source !== "seed" && !whereOf(rule)) ?? [];
    const order = orderedRules();
    return say({
      kind: "history",
      ok: true,
      text: last
        ? `My last answer from a model followed ${count(last.rules.length, "rule")}.${
            placed.length || own.length
              ? ` Yours and the ones with a place:\n${[...placed, ...own].map((rule) => lineOf(rule, order)).join("\n")}`
              : " All of them are built in."
          }`
        : "I have not answered with a model since I started, so no rule was used yet.",
    });
  }
  if (command.kind === "create-ask")
    return say({
      kind: "create-ask",
      ok: true,
      text: `What should the rule say${command.scope ? ` for ${scopeLabel(command.scope)}` : ""}?`,
      asks: true,
    });
  if (command.kind === "create" || command.kind === "take") {
    let saved;
    if (command.kind === "take") {
      const want = command.name.toLowerCase();
      const ready =
        READY_RULES.find((row) => row.name.toLowerCase() === want || row.id === want) ??
        READY_RULES.find((row) => row.name.toLowerCase().includes(want));
      if (!ready)
        return say({
          kind: "create",
          ok: false,
          text: `There is no ready-made rule called “${oneLine(command.name, 60)}”.`,
          chips: [{ label: "Show them", prompt: "show ready-made rules" }],
        });
      saved = takeReady(ready);
    } else
      saved = createRule({
        text: command.text,
        ...(command.scope ? { scope: command.scope } : {}),
      });
    if (!saved.ok) return say({ kind: "create", ok: false, text: saved.why });
    const rule = saved.rule;
    const where = whereOf(rule);
    const number = orderedRules().findIndex((row) => row.id === rule.id) + 1;
    if (saved.known)
      return say({
        kind: "create",
        ok: true,
        text: `That is already rule ${number}, and it is on: “${oneLine(rule.text)}”.`,
      });
    return say({
      kind: "create",
      ok: true,
      text: `Rule ${number} is on: “${oneLine(rule.text, 200)}”. It holds ${where ? `for ${where}` : "everywhere, always"}, in chat and in Auto mode.${note(rule)}`,
      spoken: `Done. The rule is on${where ? ` for ${where}` : ""}.`,
      chips: UNDO_CHIP,
      named: [{ one: "rule", name: `rule ${number}`, say: `rule ${number}` }],
      undo: async () => {
        identity.removeRule(rule.id);
        return { ok: true, text: `Taken back: the rule “${oneLine(rule.text, 80)}” is gone.` };
      },
    });
  }
  if (command.kind === "disable-all" || command.kind === "enable-all") {
    const on = command.kind === "enable-all";
    const rows = orderedRules().filter(
      (rule) => rule.source !== "seed" && rule.approved && rule.enabled !== on,
    );
    if (!rows.length)
      return say({
        kind: command.kind,
        ok: true,
        text: `None of your own rules is ${on ? "off" : "on"}. The built-in ones are switched one by one.`,
      });
    for (const rule of rows) identity.updateRule(rule.id, { enabled: on });
    return say({
      kind: command.kind,
      ok: true,
      text: `${count(rows.length, "rule")} of your own switched ${on ? "on" : "off"}. The built-in ones stay as they are.`,
      chips: UNDO_CHIP,
      undo: async () => {
        identity.putBack(...rows);
        return { ok: true, text: `Taken back: ${count(rows.length, "rule")} as before.` };
      },
    });
  }

  const found = findRule(command.target);
  if (!("rule" in found)) return missing(command.target, found.candidates);
  const rule = found.rule;
  const number = orderedRules().findIndex((row) => row.id === rule.id) + 1;
  const name = `rule ${number}, “${oneLine(rule.text, 90)}”`;
  switch (command.kind) {
    case "describe": {
      const where = whereOf(rule);
      const from =
        rule.source === "seed" ? "built in" : rule.source === "self" ? "proposed by me" : "yours";
      return say({
        kind: "describe",
        ok: true,
        text: `Rule ${number} (${from}, ${stateOf(rule)}, ${where || "everywhere, always"}): ${rule.text}`,
        chips: !rule.approved
          ? [{ label: "Approve it", prompt: `approve rule ${number}` }]
          : [
              {
                label: rule.enabled ? "Turn it off" : "Turn it on",
                prompt: `turn ${rule.enabled ? "off" : "on"} rule ${number}`,
              },
            ],
      });
    }
    case "approve":
      if (rule.approved)
        return say({
          kind: "enable",
          ok: true,
          text: `No yes is needed: ${name} is ${stateOf(rule)}.`,
        });
      identity.approveRule(rule.id);
      return changed(rule, "enable", `Approved: ${name} is ${rule.enabled ? "on" : "off"} now.`);
    case "enable":
      if (!rule.approved)
        return say({
          kind: "enable",
          ok: false,
          text: `I proposed ${name}, so it waits for your yes. Say “approve rule ${number}”.`,
          chips: [{ label: "Approve it", prompt: `approve rule ${number}` }],
        });
      if (rule.enabled) return say({ kind: "enable", ok: true, text: `Already on: ${name}.` });
      identity.updateRule(rule.id, { enabled: true });
      return changed(rule, "enable", `Switched on: ${name}.`);
    case "disable":
      if (!rule.enabled) return say({ kind: "disable", ok: true, text: `Already off: ${name}.` });
      identity.updateRule(rule.id, { enabled: false });
      return changed(rule, "disable", `Switched off: ${name}.`);
    case "remove":
      if (rule.source === "seed") {
        if (!rule.enabled)
          return say({
            kind: "remove",
            ok: true,
            text: `${name[0]!.toUpperCase()}${name.slice(1)} is built in: it cannot be removed, and it is off already.`,
          });
        identity.updateRule(rule.id, { enabled: false });
        return changed(
          rule,
          "remove",
          `Built-in rules stay in the book, so I switched it off: ${name}.`,
        );
      }
      identity.removeRule(rule.id);
      return changed(rule, "remove", `Removed: ${name}.`);
    case "change": {
      if (rule.source === "seed")
        return say({
          kind: "edit",
          ok: false,
          text: `The words of a built-in rule stay as they are. Say “turn off rule ${number}” and add your own instead.`,
          chips: [{ label: "Add mine", prompt: `add a rule: ${command.text}` }],
        });
      const why = ruleProblem(command.text);
      if (why) return say({ kind: "edit", ok: false, text: why });
      identity.updateRule(rule.id, { text: command.text });
      return changed(rule, "edit", `Rule ${number} now says: “${oneLine(command.text, 200)}”.`);
    }
    case "scope":
    case "when": {
      if (rule.source === "seed")
        return say({
          kind: "edit",
          ok: false,
          text: `A built-in rule holds everywhere. Switch it off and add your own with the place you want.`,
        });
      identity.updateRule(
        rule.id,
        command.kind === "scope" ? { scope: command.scope } : { when: command.when },
      );
      const now = identity.getSnapshot().rules.find((row) => row.id === rule.id)!;
      return changed(
        rule,
        "edit",
        `Rule ${number} now holds ${whereOf(now) ? `for ${whereOf(now)}` : "everywhere, always"}.${note(now)}`,
      );
    }
    case "move": {
      const before = orderedRules();
      if (!moveRule(rule.id, command.to))
        return say({ kind: "edit", ok: true, text: `It already stands there: ${name}.` });
      const at = orderedRules().findIndex((row) => row.id === rule.id) + 1;
      return say({
        kind: "edit",
        ok: true,
        text: `“${oneLine(rule.text, 90)}” is rule ${at} now. Where two rules disagree, the higher one wins.`,
        chips: UNDO_CHIP,
        undo: async () => {
          identity.putBack(...before);
          return { ok: true, text: "Taken back: the order is as it was." };
        },
      });
    }
  }
}

const projects = (): KnownProjects =>
  projectWorkspaces.all().map((project) => ({ id: project.id, name: project.name }));

/** Said instead of a rule: he changed his mind. */
const LEAVE_IT =
  /^\s*(?:no|nothing|cancel|leave it|never ?mind|nahi|rehne do|chhodo|कुछ नहीं|रहने दो|छोड़ो)[\s.!।]*$/iu;
let askedFor: RuleScope | undefined;

export const ruleManager = {
  async manage(line: string, _options: SectionOptions = {}): Promise<SectionResult | null> {
    const command = parseRuleCommand(line, projects());
    if (!command) return null;
    await identity.rulesReady(true);
    askedFor = command.kind === "create-ask" ? command.scope : undefined;
    return carryOut(command);
  },
  /** The line after "What should the rule say?" is the rule, unless it is a new command or a no. */
  async answer(line: string, _options: SectionOptions = {}): Promise<SectionResult | null> {
    const scope = askedFor;
    askedFor = undefined;
    if (LEAVE_IT.test(line))
      return say({ kind: "create", ok: true, text: "Left it: no rule was made." });
    // Something else is asked now: the turn goes on with it, and no rule is made of a question.
    if (/[?？]\s*$/.test(line) || (looksLikeQuestion(line) && !parseRuleCommand(line, projects())))
      return null;
    const command = parseRuleCommand(line, projects()) ??
      parseRuleCommand(`add a rule: ${line}`, projects()) ?? {
        kind: "create" as const,
        text: line,
      };
    return carryOut(
      command.kind === "create" && scope && !command.scope ? { ...command, scope } : command,
    );
  },
};
