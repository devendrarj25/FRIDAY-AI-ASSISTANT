/**
 * FRIDAY · where and when a rule of the rule book holds
 *
 * A rule holds everywhere, in one project, in one app or for one kind of work, and it is read always or only when the
 * request is about it. This is the part the identity store needs with the first screen: the shape, how it is read from a
 * store, and how it is said. Comparing a request with it is rule-match.ts, loaded on first use.
 *
 * A rule only tells FRIDAY how to work. What she may do is decided by the permissions and the approval gate, which read
 * no rule.
 */

export type RuleWork =
  | "coding"
  | "writing"
  | "messages"
  | "money"
  | "study"
  | "research"
  | "files"
  | "meetings"
  | "planning"
  | "design"
  | "pc"
  | "spoken";

export type RuleScope =
  | { kind: "everywhere" }
  | { kind: "project"; id: string; name: string }
  | { kind: "app"; name: string }
  | { kind: "work"; work: RuleWork };

export type RuleWhen = "always" | "relevant";

export const EVERYWHERE: RuleScope = { kind: "everywhere" };

const WORK_LABEL: Record<RuleWork, string> = {
  coding: "Coding",
  writing: "Writing",
  messages: "Mail and messages",
  money: "Money and accounts",
  study: "Study",
  research: "Research",
  files: "Files and folders",
  meetings: "Meetings and calls",
  planning: "Planning",
  design: "Design and pictures",
  pc: "This PC",
  spoken: "Spoken replies",
};
export const isRuleWork = (value: unknown): value is RuleWork =>
  typeof value === "string" && Object.hasOwn(WORK_LABEL, value);
export const workLabel = (key: RuleWork): string => WORK_LABEL[key];

/** What a place and a moment are read from: a stored rule, or one that is being written. */
export type PlacedRule = {
  text: string;
  scope?: RuleScope | undefined;
  when?: RuleWhen | undefined;
  topics?: readonly string[] | undefined;
};

/** What is known about the moment a rule is asked for. */
export type RuleMoment = {
  /** The request itself. */
  line: string;
  /** Spoken in Auto mode. */
  spoken?: boolean;
  /** The project that is open. */
  project?: { id: string; name: string } | null;
  /** The title of the window the owner was last in, when he allows FRIDAY to see it. */
  window?: string;
  /** The kind of work the lines just before were about: a short "and make it shorter" is still about it. */
  before?: readonly RuleWork[];
};

export type RuleVerdict = { applies: boolean; why: string };

/** Where a rule holds, in one short phrase: "Coding", "Project Shop app", "Excel", "Everywhere". */
export function scopeLabel(scope: RuleScope | undefined): string {
  if (!scope || scope.kind === "everywhere") return "Everywhere";
  if (scope.kind === "project") return `Project ${scope.name}`;
  if (scope.kind === "app") return scope.name;
  return workLabel(scope.work);
}

/** The head of a rule in the prompt, so a model that sees no moment still knows when it holds. */
export function scopePhrase(rule: PlacedRule): string {
  const scope = rule.scope ?? EVERYWHERE;
  const place =
    scope.kind === "project"
      ? `only in the project "${scope.name}"`
      : scope.kind === "app"
        ? `only while he works in ${scope.name}`
        : scope.kind === "work"
          ? scope.work === "spoken"
            ? "only when you speak aloud"
            : `only for ${workLabel(scope.work).toLowerCase()}`
          : "";
  const time =
    rule.when === "relevant"
      ? rule.topics?.length
        ? `only when it is about ${rule.topics.slice(0, 6).join(", ")}`
        : "only when it fits the request"
      : "";
  const head = [place, time].filter(Boolean).join(", ");
  return head ? `${head[0]!.toUpperCase()}${head.slice(1)}: ` : "";
}

/** A stored or imported place, or everywhere when it cannot be read. */
export function readScope(value: unknown): RuleScope {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const name = typeof raw["name"] === "string" ? raw["name"].trim().slice(0, 80) : "";
  if (raw["kind"] === "project" && name && typeof raw["id"] === "string" && raw["id"].trim())
    return { kind: "project", id: raw["id"].trim().slice(0, 120), name };
  if (raw["kind"] === "app" && name) return { kind: "app", name };
  if (raw["kind"] === "work" && isRuleWork(raw["work"])) return { kind: "work", work: raw["work"] };
  return EVERYWHERE;
}

export const sameScope = (a: RuleScope | undefined, b: RuleScope | undefined): boolean =>
  JSON.stringify(readScope(a)) === JSON.stringify(readScope(b));

/* ------------------------------------------------------------ the window in front */

const WINDOW_KEEPS_MS = 10 * 60_000;
let front: { title: string; at: number } | null = null;

/** The foreground sense heard a window (only while its switch is on). FRIDAY's own window is not where he works. */
export function noteWindow(title: string, at = Date.now()): void {
  const text = title.trim().slice(0, 160);
  if (text && !/^friday\b/i.test(text)) front = { title: text, at };
}

/** The window he was in last, while it is still likely to be what he works on. */
export const lastWindow = (now = Date.now()): string | undefined =>
  front && now - front.at < WINDOW_KEEPS_MS ? front.title : undefined;
