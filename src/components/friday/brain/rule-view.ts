/** What the Rules tab shows of a rule: its state, where it holds, and which rows a filter leaves. Pure. */
import type { Tone } from "@/components/friday/tones";
import type { IdentityRule, RuleInput } from "@/lib/friday/brain/identity";
import {
  EVERYWHERE,
  scopeLabel,
  type RuleScope,
  type RuleWhen,
  type RuleWork,
} from "@/lib/friday/brain/rule-scope";

export type RuleState = "on" | "off" | "waiting";
export const stateOfRule = (rule: IdentityRule): RuleState =>
  !rule.approved ? "waiting" : rule.enabled ? "on" : "off";

export const STATE_PILL: Record<RuleState, { label: string; tone: Tone }> = {
  on: { label: "on", tone: "accent" },
  off: { label: "off", tone: "muted" },
  waiting: { label: "waits for your yes", tone: "warning" },
};

export const SOURCE_PILL: Record<IdentityRule["source"], { label: string; tone: Tone }> = {
  owner: { label: "yours", tone: "accent" },
  self: { label: "her idea", tone: "warning" },
  seed: { label: "built in", tone: "primary" },
};

export const RULE_STATUSES = [
  { key: "all", label: "All" },
  { key: "on", label: "On" },
  { key: "off", label: "Off" },
  { key: "waiting", label: "Waiting" },
  { key: "own", label: "Yours" },
  { key: "seed", label: "Built in" },
] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number]["key"];

export type RuleFilter = { query: string; status: RuleStatus; place: string };
export const NO_FILTER: RuleFilter = { query: "", status: "all", place: "all" };
export const isFiltered = (filter: RuleFilter) =>
  filter.query.trim() !== "" || filter.status !== "all" || filter.place !== "all";

export const hasStatus = (rule: IdentityRule, status: RuleStatus): boolean =>
  status === "all"
    ? true
    : status === "own"
      ? rule.source !== "seed"
      : status === "seed"
        ? rule.source === "seed"
        : stateOfRule(rule) === status;

/** The rules a filter leaves, in their order. `meaning` lets a search find a word in another script. */
export function filterRules(
  rules: readonly IdentityRule[],
  filter: RuleFilter,
  meaning: (text: string) => readonly string[],
): IdentityRule[] {
  const query = filter.query.trim().toLowerCase();
  const words = query ? meaning(query) : [];
  return rules.filter((rule) => {
    if (!hasStatus(rule, filter.status)) return false;
    if (filter.place !== "all" && scopeLabel(rule.scope) !== filter.place) return false;
    if (!query) return true;
    const hay = `${rule.text} ${scopeLabel(rule.scope)} ${(rule.topics ?? []).join(" ")}`;
    if (hay.toLowerCase().includes(query)) return true;
    const held = new Set(meaning(hay));
    return words.length > 0 && words.every((word) => held.has(word));
  });
}

/* ------------------------------------------------------------------ the form */

export type RuleDraft = {
  text: string;
  place: RuleScope["kind"];
  work: RuleWork;
  app: string;
  project: string;
  when: RuleWhen;
  topics: string;
};

export const draftOf = (
  rule?: Pick<IdentityRule, "text" | "scope" | "when" | "topics">,
): RuleDraft => {
  const scope = rule?.scope ?? EVERYWHERE;
  return {
    text: rule?.text ?? "",
    place: scope.kind,
    work: scope.kind === "work" ? scope.work : "coding",
    app: scope.kind === "app" ? scope.name : "",
    project: scope.kind === "project" ? scope.id : "",
    when: rule?.when ?? "always",
    topics: (rule?.topics ?? []).join(", "),
  };
};

/** The rule a form describes, or why it is not one yet. */
export function readDraft(
  draft: RuleDraft,
  projects: readonly { id: string; name: string }[],
):
  | { ok: true; rule: RuleInput & { scope: RuleScope; when: RuleWhen; topics: string[] } }
  | { ok: false; why: string } {
  let scope: RuleScope = EVERYWHERE;
  if (draft.place === "work") scope = { kind: "work", work: draft.work };
  if (draft.place === "app") {
    if (!draft.app.trim()) return { ok: false, why: "Name the app it holds in." };
    scope = { kind: "app", name: draft.app.trim() };
  }
  if (draft.place === "project") {
    const project = projects.find((row) => row.id === draft.project);
    if (!project) return { ok: false, why: "Pick the project it holds in." };
    scope = { kind: "project", id: project.id, name: project.name };
  }
  return {
    ok: true,
    rule: {
      text: draft.text.trim(),
      scope,
      when: draft.when,
      topics:
        draft.when === "relevant"
          ? draft.topics
              .split(/[,\n]/)
              .map((topic) => topic.trim())
              .filter(Boolean)
          : [],
    },
  };
}
