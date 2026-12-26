/**
 * FRIDAY · `{{…}}` in a workflow step
 *
 * A template names a value of the run: `{{input.name}}`, `{{steps.s1.paths.0}}`, `{{trigger.file}}`, `{{item.x}}`,
 * `{{index}}`, `{{last.s1.x}}` (the same step in the last run), `{{previous.x}}`, `{{prompt}}`, `{{file}}`, `{{now.date}}`, `{{result.x}}`, `{{failed.error}}`. `||` takes
 * the next one when the first has nothing, and a quoted word or a number is a plain value (`{{input.folder || "."}}`).
 * Values are only looked up, never run, and only own properties are read.
 */
import type { Condition, ConditionOp } from "./workflow-model";

const PLACEHOLDER = /\{\{([^{}]{1,300})\}\}/g;
const WHOLE = /^\s*\{\{([^{}]{1,300})\}\}\s*$/;
const MAX_TEXT = 200_000;

export const TEMPLATE_ROOTS = [
  "input",
  "steps",
  "trigger",
  "item",
  "index",
  "previous",
  "prompt",
  "file",
  "now",
  "result",
  "failed",
  "last",
] as const;
export const NOW_KEYS = [
  "date",
  "time",
  "day",
  "month",
  "year",
  "weekday",
  "yesterday",
  "tomorrow",
  "lastMonth",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
export const given = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== "";

export const hasTemplate = (value: unknown): boolean =>
  typeof value === "string"
    ? /\{\{[^{}]{1,300}\}\}/.test(value)
    : Array.isArray(value)
      ? value.some(hasTemplate)
      : isRecord(value) && Object.values(value).some(hasTemplate);

/** The parts of `a || "b"`, a `||` inside quotes left alone. */
function alternatives(expression: string): string[] {
  const out: string[] = [];
  let part = "";
  let quote = "";
  for (let at = 0; at < expression.length; at += 1) {
    const char = expression[at]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "|" && expression[at + 1] === "|") {
      out.push(part);
      part = "";
      at += 1;
      continue;
    }
    part += char;
  }
  return [...out, part].map((item) => item.trim()).filter(Boolean);
}

/** A quoted word, a number, true or false; undefined for a name. */
function literal(part: string): unknown {
  const quoted = /^(["'])(.*)\1$/.exec(part);
  if (quoted) return quoted[2];
  if (/^-?\d+(?:\.\d+)?$/.test(part)) return Number(part);
  if (part === "true") return true;
  if (part === "false") return false;
  return undefined;
}

export type TemplateRef = { text: string; root: string; name: string; known: boolean };

/** Every value the templates in `value` name. */
export function templateRefs(value: unknown): TemplateRef[] {
  if (typeof value === "string")
    return [...value.matchAll(PLACEHOLDER)].flatMap((match) =>
      alternatives(match[1]!)
        .filter((part) => literal(part) === undefined)
        .map((part) => {
          const [root = "", name = ""] = part.split(".");
          const known =
            (TEMPLATE_ROOTS as readonly string[]).includes(root) &&
            (root !== "now" || (NOW_KEYS as readonly string[]).includes(name)) &&
            (!["input", "steps", "trigger", "failed", "last"].includes(root) || Boolean(name)) &&
            !/\s/.test(part);
          return { text: part, root, name, known };
        }),
    );
  if (Array.isArray(value)) return value.flatMap(templateRefs);
  return isRecord(value) ? Object.values(value).flatMap(templateRefs) : [];
}

export type TemplateContext = {
  prompt?: string;
  /** The file the owner named in his words. */
  file?: () => unknown;
  input?: Record<string, unknown>;
  /** What each finished step answered. `undefined` has not run or gave nothing. */
  steps?: Record<string, unknown>;
  trigger?: Record<string, unknown>;
  item?: unknown;
  index?: number;
  previous?: unknown;
  result?: unknown;
  failed?: { step: string; error: string };
  /** What the steps of the last finished run answered. */
  last?: Record<string, unknown>;
  now?: Date;
};

export function valueAt(source: unknown, path: readonly string[]): unknown {
  let value = source;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

const two = (value: number) => String(value).padStart(2, "0");
const dayText = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
function nowValue(now: Date, key: string): unknown {
  const shifted = (days: number) =>
    dayText(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  switch (key) {
    case "date":
      return dayText(now);
    case "time":
      return `${two(now.getHours())}:${two(now.getMinutes())}`;
    case "day":
      return now.getDate();
    case "month":
      return dayText(now).slice(0, 7);
    case "year":
      return now.getFullYear();
    case "weekday":
      return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][
        now.getDay()
      ];
    case "yesterday":
      return shifted(-1);
    case "tomorrow":
      return shifted(1);
    case "lastMonth":
      return dayText(new Date(now.getFullYear(), now.getMonth() - 1, 1)).slice(0, 7);
    default:
      return undefined;
  }
}

/** The text of an answer: itself, its `text`, `answer` or `value`, a list line by line, or all of it as JSON. */
export function textOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.slice(0, MAX_TEXT);
  if (typeof value !== "object") return String(value);
  if (isRecord(value))
    for (const key of ["text", "answer", "value"])
      if (typeof value[key] === "string") return (value[key] as string).slice(0, MAX_TEXT);
  if (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object"))
    return value
      .map((item) => String(item ?? ""))
      .join("\n")
      .slice(0, MAX_TEXT);
  try {
    return JSON.stringify(value, null, 2).slice(0, MAX_TEXT);
  } catch {
    return "";
  }
}

const LOOKED_UP = new Set([
  "input",
  "steps",
  "trigger",
  "item",
  "previous",
  "result",
  "failed",
  "last",
]);

function lookUp(expression: string, context: TemplateContext): unknown {
  for (const part of alternatives(expression)) {
    const plain = literal(part);
    if (plain !== undefined) return plain;
    const [root = "", ...path] = part.split(".");
    let value: unknown;
    if (root === "prompt" && !path.length) value = context.prompt;
    else if (root === "file" && !path.length) value = context.file?.();
    else if (root === "index" && !path.length) value = context.index;
    else if (root === "now") value = nowValue(context.now ?? new Date(), path[0] ?? "date");
    else if (LOOKED_UP.has(root)) {
      const source = (context as Record<string, unknown>)[root];
      value = path.length ? valueAt(source, path) : source;
    }
    if (given(value)) return value;
  }
  return undefined;
}

type SchemaLike = {
  type?: string;
  items?: SchemaLike;
  properties?: Record<string, SchemaLike>;
};

/**
 * `value` with its templates filled; undefined when one of them has nothing to give. A value that is one whole template
 * keeps its type, unless the schema asks for text.
 */
export function fillTemplate(
  value: unknown,
  context: TemplateContext,
  schema?: SchemaLike,
  asText = false,
): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => fillTemplate(item, context, schema?.items, asText));
    return items.some((item) => item === undefined) ? undefined : items;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).map(
      ([key, item]) =>
        [key, fillTemplate(item, context, schema?.properties?.[key], asText)] as const,
    );
    return entries.some(([, item]) => item === undefined) ? undefined : Object.fromEntries(entries);
  }
  if (typeof value !== "string" || !hasTemplate(value)) return value;
  const whole = WHOLE.exec(value);
  if (whole) {
    const found = lookUp(whole[1]!, context);
    const wantsText = schema ? (schema.type ?? "string") === "string" : asText;
    return found !== undefined && wantsText ? textOf(found) : found;
  }
  let complete = true;
  const filled = value.replace(PLACEHOLDER, (_all, expression: string) => {
    const found = lookUp(expression, context);
    if (found === undefined) complete = false;
    return textOf(found);
  });
  return complete ? filled : undefined;
}

/** The same for words shown to the owner: what is missing is left out instead of dropping the whole line. */
export const fillText = (value: string, context: TemplateContext): string =>
  value.replace(PLACEHOLDER, (_all, expression: string) => textOf(lookUp(expression, context)));

const asNumber = (value: unknown): number => {
  if (typeof value === "number") return value;
  if (Array.isArray(value)) return value.length;
  const cleaned = String(value ?? "").replace(/[,\s₹$€£%]/g, "");
  return cleaned === "" ? Number.NaN : Number(cleaned);
};
const same = (value: unknown) =>
  (typeof value === "object" ? textOf(value) : String(value ?? "")).trim().toLowerCase();
const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && !value.trim()) ||
  (Array.isArray(value) && !value.length) ||
  (isRecord(value) && !Object.keys(value).length);
const isYes = (value: unknown): boolean =>
  value === true || /^(?:yes|true|1|haan|ha|हाँ|हां)$/i.test(String(value ?? "").trim());

const COMPARE: Record<ConditionOp, (left: unknown, right: unknown) => boolean> = {
  equals: (left, right) => same(left) === same(right),
  "not-equals": (left, right) => same(left) !== same(right),
  contains: (left, right) =>
    Array.isArray(left)
      ? left.some((item) => same(item) === same(right))
      : same(right) !== "" && same(left).includes(same(right)),
  "not-contains": (left, right) => !COMPARE.contains(left, right),
  greater: (left, right) => asNumber(left) > asNumber(right),
  less: (left, right) => asNumber(left) < asNumber(right),
  "at-least": (left, right) => asNumber(left) >= asNumber(right),
  "at-most": (left, right) => asNumber(left) <= asNumber(right),
  empty: (left) => isEmpty(left),
  "not-empty": (left) => !isEmpty(left),
  yes: (left) => isYes(left),
  no: (left) => !isYes(left),
};

export function holds(condition: Condition, context: TemplateContext): boolean {
  if ("all" in condition) return condition.all.every((item) => holds(item, context));
  if ("any" in condition) return condition.any.some((item) => holds(item, context));
  return COMPARE[condition.op](
    fillTemplate(condition.value, context),
    fillTemplate(condition.than, context),
  );
}
