/**
 * The Tools page's view of a toolkit: one row per toolkit (`tools/<category>/<slug>`), each with its actions, their
 * effective risk, their default and whether the owner has them on. Everything here is pure, so the page, the bulk bar
 * and the details panel share one reading of `capabilities.list`, and the tests run it without a window.
 *
 * Enable keys follow the one store (`<workspace>/config/capabilities.json`): `<toolkitId>` for the whole toolkit and
 * `<toolkitId>#<action>` for one action. A pack that lists no actions (a v1 pack, or an older main process) reads as a
 * single action that is keyed by the toolkit id itself.
 */
import {
  maxRisk,
  normalizeToolActions,
  normalizeToolAliases,
  toolStateSummary,
  type CapabilityItem,
  type CapabilityStatus,
  type ToolActionDefault,
  type ToolActionInfo,
  type ToolParamsSchema,
  type ToolRisk,
} from "@/lib/friday/capability-trees";

export type Tier = ToolRisk;
export type ActionDefault = ToolActionDefault;
export type ToolState = "on" | "partly" | "asks" | "off" | "failed";
export const maxTier = maxRisk;

/** One action as the page shows it: the listed action plus its enable key; `risk` is the gated (effective) tier. */
export interface ToolActionView extends Omit<ToolActionInfo, "risk" | "kernelTool"> {
  /** The enable key: `<toolkitId>#<action>`, or the toolkit id for a single-action pack. */
  key: string;
  /** The tier the call is gated at: the higher of the declared tier and the kernel tool's tier. */
  risk: Tier;
  declaredRisk: Tier;
  kernelTool: string;
}

export interface ToolVerification {
  ok: boolean;
  error: string;
  at: number | null;
}

export interface ToolkitView {
  id: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  version: string;
  path: string;
  origin: "app" | "workspace";
  layer: CapabilityStatus | undefined;
  permissions: string[];
  requires: string[];
  approvalPrompt: string;
  keywords: string[];
  /** Legacy single-purpose ids that still resolve to this toolkit. */
  aliases: string[];
  actions: ToolActionView[];
  /** True when the pack listed no actions and one was made up from the pack itself (keyed by the toolkit id). */
  single: boolean;
  verification: ToolVerification | null;
  runnable: boolean;
  state: ToolState;
}

/** One switch change sent through `setCapabilitiesEnabled` (one batch IPC, one broadcast). */
export interface EnableChange {
  id: string;
  /** `null` (with `reset`) removes the switch: the toolkit and its actions follow their defaults again. */
  enabled: boolean | null;
  /** Only from the per-action switch after the owner confirmed: turns on an action whose default is off. */
  explicit?: boolean;
  /** Clears the toolkit's own switch and every action switch under it. */
  reset?: boolean;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function requiresList(value: unknown): string[] {
  if (Array.isArray(value)) return strings(value);
  const map = record(value);
  if (!map) return [];
  return Object.entries(map).map(([key, v]) =>
    typeof v === "string" || typeof v === "number" ? `${key} ${v}` : key,
  );
}

function verificationOf(value: unknown): ToolVerification | null {
  const v = record(value);
  if (!v || typeof v["ok"] !== "boolean") return null;
  const at = v["at"];
  return { ok: v["ok"], error: text(v["error"]), at: typeof at === "number" ? at : null };
}

const viewOf = (toolkitId: string, a: ToolActionInfo, toolkitPrompt: string): ToolActionView => ({
  ...a,
  key: `${toolkitId}#${a.name}`,
  risk: a.effectiveRisk,
  declaredRisk: a.risk,
  kernelTool: a.kernelTool ?? "",
  approvalPrompt: a.approvalPrompt || toolkitPrompt,
});

/** The state pill: a failed sandbox check wins over the switches. */
export function stateOf(
  actions: ToolActionView[],
  verification: ToolVerification | null,
): ToolState {
  if (verification && !verification.ok) return "failed";
  return toolStateSummary(actions);
}

export const STATE_LABEL: Record<ToolState, string> = {
  on: "On",
  partly: "Partly on",
  asks: "Asks",
  off: "Off",
  failed: "Failed check",
};

export const STATE_TONE: Record<
  ToolState,
  "accent" | "primary" | "warning" | "muted" | "destructive"
> = {
  on: "accent",
  partly: "primary",
  asks: "warning",
  off: "muted",
  failed: "destructive",
};

export const TIER_TONE: Record<Tier, "accent" | "warning" | "destructive"> = {
  safe: "accent",
  write: "warning",
  exec: "destructive",
};

/** One capability item of the tools tree, read as a toolkit. */
export function toolkitView(item: CapabilityItem): ToolkitView {
  const extra = item as unknown as Record<string, unknown>;
  const approvalPrompt = item.approvalPrompt || "";
  let actions = normalizeToolActions(item.actions, item.enabled).map((a) =>
    viewOf(item.id, a, approvalPrompt),
  );
  const single = actions.length === 0;
  if (single) {
    // An older main process or a v1 pack: one action, keyed by the toolkit id, in the pack's own state.
    const risk: Tier = item.risk === "safe" || item.risk === "write" ? item.risk : "exec";
    actions = [
      {
        name: "run",
        key: item.id,
        summary: item.summary || item.description,
        risk,
        declaredRisk: risk,
        effectiveRisk: risk,
        default: item.enabled ? (risk === "safe" ? "on" : "ask") : "off",
        sensitive: false,
        enabled: item.enabled,
        keywords: strings(extra["keywords"]),
        kernelTool: text(extra["kernelTool"]),
        mirrors: [],
        params: inputsSchema(item.inputs),
        example: null,
        approvalPrompt,
      },
    ];
  }
  const verification = verificationOf(item.verification);
  const computed = stateOf(actions, verification);
  const state: ToolState =
    computed !== "failed" && item.stateSummary && !single ? item.stateSummary : computed;
  return {
    id: item.id,
    name: item.name,
    summary: item.summary || item.description || `${item.segment} tool`,
    description: item.description || "",
    category: item.category || item.segment,
    version: item.version || "",
    path: item.path || "",
    origin: item.origin,
    layer: item.status,
    permissions: item.permissions || [],
    requires: requiresList(extra["requires"]),
    approvalPrompt,
    keywords: strings(extra["keywords"]),
    aliases: Object.keys(normalizeToolAliases(item.aliases)),
    actions,
    single,
    verification,
    runnable: extra["runnable"] !== false,
    state,
  };
}

/** A v1 pack's `inputs` names as a loose schema, so Details can still list its parameters. */
function inputsSchema(inputs: string[] | undefined): ToolParamsSchema | null {
  if (!inputs?.length) return null;
  return {
    type: "object",
    properties: Object.fromEntries(inputs.map((n) => [n, { type: "string" }])),
  };
}

export const needsAttention = (t: ToolkitView) => t.state === "failed" || !t.runnable;

/** Status tabs: a toolkit can be both On (a safe action on) and Asks (a gated action on). */
export function matchesStatus(t: ToolkitView, status: string): boolean {
  switch (status) {
    case "on":
      return t.actions.some((a) => a.enabled && a.risk === "safe");
    case "asks":
      return t.actions.some((a) => a.enabled && a.risk !== "safe");
    case "off":
      return !t.actions.some((a) => a.enabled);
    case "attention":
      return needsAttention(t);
    default:
      return true;
  }
}

export function matchesRisk(t: ToolkitView, risk: string): boolean {
  return risk === "all" || t.actions.some((a) => a.risk === risk);
}

/** Search: name, id, legacy aliases, action names, summaries and keywords. */
export function matchesQuery(t: ToolkitView, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const fields = [
    t.name,
    t.id,
    t.summary,
    t.category,
    ...t.aliases,
    ...t.keywords,
    ...t.actions.flatMap((a) => [a.name, a.summary, ...a.keywords]),
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

export interface ToolCounts {
  toolkits: number;
  actions: number;
  on: number;
  asks: number;
  off: number;
  installed: number;
  attention: number;
}

export function countTools(toolkits: ToolkitView[]): ToolCounts {
  const actions = toolkits.flatMap((t) => t.actions);
  return {
    toolkits: toolkits.length,
    actions: actions.length,
    on: actions.filter((a) => a.enabled && a.risk === "safe").length,
    asks: actions.filter((a) => a.enabled && a.risk !== "safe").length,
    off: actions.filter((a) => !a.enabled).length,
    installed: toolkits.filter((t) => t.origin === "workspace").length,
    attention: toolkits.filter(needsAttention).length,
  };
}

export type BulkKind = "on-selected" | "off-selected" | "on-safe" | "off-all";

export interface GatedAction {
  toolkit: string;
  action: string;
  risk: Tier;
  prompt: string;
}

export interface BulkPlan {
  changes: EnableChange[];
  /** Write or exec actions this plan newly turns on: the owner confirms them first. */
  confirm: GatedAction[];
  /** Actions bulk "on" leaves alone because they are off by default (exec, sensitive, or added by you). */
  skipped: GatedAction[];
}

const gatedOf = (t: ToolkitView, a: ToolActionView): GatedAction => ({
  toolkit: t.name,
  action: t.single ? t.name : a.name,
  risk: a.risk,
  prompt: a.approvalPrompt || t.approvalPrompt,
});

/**
 * What a bulk switch changes. "On" turns on only actions that are on or ask by default; an action that is off by
 * default (exec, sensitive, a custom pack's) is never turned on in bulk, only from its own switch in Details. "On all
 * safe" leaves write and exec alone entirely. "Off" turns off every action that is on.
 */
export function planBulk(kind: BulkKind, toolkits: ToolkitView[]): BulkPlan {
  const changes: EnableChange[] = [];
  const confirm: GatedAction[] = [];
  const skipped: GatedAction[] = [];
  for (const t of toolkits) {
    for (const a of t.actions) {
      if (kind === "off-selected" || kind === "off-all") {
        if (a.enabled) changes.push({ id: a.key, enabled: false });
        continue;
      }
      if (a.enabled) continue;
      if (kind === "on-safe" && (a.risk !== "safe" || a.sensitive)) continue;
      if (a.default === "off" || a.sensitive) {
        skipped.push(gatedOf(t, a));
        continue;
      }
      changes.push({ id: a.key, enabled: true });
      if (a.risk !== "safe") confirm.push(gatedOf(t, a));
    }
  }
  return { changes, confirm, skipped };
}

/**
 * What a marketplace "Built in · Turn on" changes, by the same rule as the bulk switch: only actions that are on or ask
 * by default turn on, each by its own `<toolkit>#<action>` key, and every write or exec action among them (by its gated
 * tier, not the catalogue's label) is in `confirm`. Null when the toolkit or action is not listed (an older main).
 */
export function builtinPlan(target: string, toolkits: ToolkitView[] | undefined): BulkPlan | null {
  const [kitId, actionName] = target.split("#");
  const kit = toolkits?.find((t) => t.id === kitId);
  if (!kit) return null;
  if (!actionName) return planBulk("on-selected", [kit]);
  const action = kit.actions.find((a) => a.name === actionName);
  return action ? planBulk("on-selected", [{ ...kit, actions: [action] }]) : null;
}

/**
 * Restore defaults: every toolkit that ships with FRIDAY and its actions back to the shipped default (on and ask are
 * on; off is off). A pack you installed is left as it is: its sandbox check set its switches (safe actions on after a
 * pass), and its manifest default is always off, so "restoring" it would undo that check.
 */
export function planRestore(toolkits: ToolkitView[]): EnableChange[] {
  const changes: EnableChange[] = [];
  // One reset per shipped toolkit: its own switch and every action switch are removed, so each action follows its
  // default again (safe on, write ask, exec and sensitive off), and a later change of a default reaches it too.
  for (const t of toolkits) {
    if (t.origin !== "app") continue;
    changes.push({ id: t.id, enabled: null, reset: true });
  }
  return changes;
}

/** The per-action switch: turning on an off-by-default action is explicit, and only after the owner's yes. */
export function actionChange(a: ToolActionView, next: boolean): EnableChange {
  return next && a.default === "off"
    ? { id: a.key, enabled: true, explicit: true }
    : { id: a.key, enabled: next };
}

/** Whether turning this action on needs the owner's confirmation first. */
export const confirmBeforeOn = (a: ToolActionView) =>
  a.risk !== "safe" || a.default === "off" || a.sensitive;

/** The policy choices a stored entry may hold: a stored allow never weakens a write or exec action. */
export function policyChoices(risk: Tier): ("default" | "allow" | "ask" | "deny")[] {
  return risk === "safe" ? ["default", "allow", "ask", "deny"] : ["default", "ask", "deny"];
}

/** The test box's starting text: the action's example, else its required keys with empty values. */
export function sampleArgs(a: ToolActionView | undefined): string {
  if (!a) return "";
  if (a.example) return JSON.stringify(a.example, null, 2);
  const props = a.params?.properties ?? {};
  const required = a.params?.required ?? Object.keys(props);
  const sample = Object.fromEntries(
    required.map((key) => [
      key,
      props[key]?.enum?.[0] ??
        (props[key]?.type === "number" || props[key]?.type === "integer"
          ? 0
          : props[key]?.type === "boolean"
            ? false
            : ""),
    ]),
  );
  return Object.keys(sample).length ? JSON.stringify(sample, null, 2) : "{}";
}

/** Parse the test box: a JSON object, else the text as `text`. */
export function parseArgs(
  raw: string,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, args: {} };
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const map = record(parsed);
      return map
        ? { ok: true, args: map }
        : { ok: false, error: "The test input must be a JSON object." };
    } catch (error) {
      return { ok: false, error: `The test input is not valid JSON: ${(error as Error).message}` };
    }
  }
  return { ok: true, args: { text: trimmed } };
}

/** The input a test run sends: the action name (unless the pack has a single made-up action) plus the arguments. */
export function testInput(
  t: ToolkitView,
  action: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  return t.single ? { ...args } : { ...args, action };
}

/* ----------------------------------------------------------- custom tools (CustomToolDialog) */

export interface CustomActionDraft {
  name: string;
  summary: string;
  risk: Tier;
  params: string;
  example: string;
}

export interface CustomToolDraft {
  name: string;
  summary: string;
  network: boolean;
  actions: CustomActionDraft[];
  code: string;
}

export const DEFAULT_PARAMS = JSON.stringify(
  {
    type: "object",
    properties: { text: { type: "string" } },
    required: [],
    additionalProperties: false,
  },
  null,
  2,
);

export const CODE_TEMPLATE = `// input.action names the action; the other keys are its parameters.
module.exports.run = async (input) => {
  if (input.action === "shout") {
    return { ok: true, value: String(input.text || "").toUpperCase() };
  }
  return { ok: false, error: "Unknown action " + input.action };
};
`;

export const newAction = (name = "shout"): CustomActionDraft => ({
  name,
  summary: "",
  risk: "safe",
  params: DEFAULT_PARAMS,
  example: JSON.stringify({ text: "hello" }),
});

export const emptyDraft = (): CustomToolDraft => ({
  name: "",
  summary: "",
  network: false,
  actions: [newAction()],
  code: CODE_TEMPLATE,
});

const SCHEMA_KEYWORDS = new Set([
  "type",
  "enum",
  "minimum",
  "maximum",
  "maxLength",
  "items",
  "properties",
  "required",
  "default",
  "description",
  "additionalProperties",
]);

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

function badKeyword(schema: unknown, at: string): string | null {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!SCHEMA_KEYWORDS.has(key)) return `${at}: "${key}" is not allowed in a tool schema`;
    if (key === "properties" && value && typeof value === "object") {
      for (const [prop, sub] of Object.entries(value as Record<string, unknown>)) {
        const found = badKeyword(sub, `${at}.${prop}`);
        if (found) return found;
      }
    }
    if (key === "items") {
      const found = badKeyword(value, `${at}[]`);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The manifest a draft becomes, or the first thing wrong with it. Parameters must be a strict object schema
 * (`additionalProperties: false`, every required key listed), every example must parse, and every action starts off.
 */
export function buildCustomPack(
  draft: CustomToolDraft,
): { ok: true; id: string; pack: Record<string, unknown> } | { ok: false; error: string } {
  const name = draft.name.trim();
  const slug = slugOf(name);
  if (!name || !slug) return { ok: false, error: "Give the tool a name." };
  if (!draft.actions.length) return { ok: false, error: "Add at least one action." };
  if (!/\brun\b/.test(draft.code) || !/module\.exports|exports\./.test(draft.code)) {
    return { ok: false, error: "The code must export run(input) with module.exports." };
  }
  const actions: Record<string, unknown> = {};
  let risk: Tier = "safe";
  for (const action of draft.actions) {
    const actionName = action.name.trim();
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(actionName)) {
      return {
        ok: false,
        error: `Action "${actionName || "(empty)"}": use lowercase letters, digits and _ and start with a letter.`,
      };
    }
    if (actions[actionName]) return { ok: false, error: `Action "${actionName}" is listed twice.` };
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(action.params || "{}") as Record<string, unknown>;
    } catch (error) {
      return {
        ok: false,
        error: `${actionName} parameters are not valid JSON: ${(error as Error).message}`,
      };
    }
    if (
      !params ||
      typeof params !== "object" ||
      Array.isArray(params) ||
      params["type"] !== "object"
    ) {
      return {
        ok: false,
        error: `${actionName} parameters must be a JSON schema with "type": "object".`,
      };
    }
    const keyword = badKeyword(params, actionName);
    if (keyword) return { ok: false, error: keyword };
    const props = (params["properties"] ?? {}) as Record<string, unknown>;
    const required = Array.isArray(params["required"]) ? (params["required"] as string[]) : [];
    const unknownRequired = required.find((key) => !(key in props));
    if (unknownRequired) {
      return {
        ok: false,
        error: `${actionName}: required "${unknownRequired}" is not one of its properties.`,
      };
    }
    let example: Record<string, unknown> = {};
    if (action.example.trim()) {
      try {
        example = JSON.parse(action.example) as Record<string, unknown>;
      } catch (error) {
        return {
          ok: false,
          error: `${actionName} example is not valid JSON: ${(error as Error).message}`,
        };
      }
      if (!example || typeof example !== "object" || Array.isArray(example)) {
        return { ok: false, error: `${actionName} example must be a JSON object.` };
      }
      const extra = Object.keys(example).find((key) => !(key in props));
      if (extra)
        return {
          ok: false,
          error: `${actionName} example uses "${extra}", which is not a parameter.`,
        };
    }
    risk = maxTier(risk, action.risk);
    actions[actionName] = {
      summary: action.summary.trim() || actionName,
      risk: action.risk,
      default: "off",
      sensitive: false,
      params: { ...params, type: "object", additionalProperties: false, required },
      example,
    };
  }
  const id = `tools/custom/${slug}`;
  return {
    ok: true,
    id,
    pack: {
      schema: 2,
      id: slug,
      slug,
      tree: "tools",
      segment: "custom",
      category: "custom",
      name,
      version: "1.0.0",
      summary: draft.summary.trim() || name,
      description: draft.summary.trim() || name,
      entry: "index.cjs",
      enabled: false,
      permissions: draft.network ? ["network"] : [],
      risk,
      keywords: name.toLowerCase().split(/\s+/).filter(Boolean),
      approvalPrompt: `FRIDAY wants to run your tool “${name}”. Allow this?`,
      actions,
      code: draft.code,
      author: "owner",
    },
  };
}
