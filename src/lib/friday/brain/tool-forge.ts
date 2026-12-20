/**
 * FRIDAY · tool forge
 *
 * Same lifecycle as skill forge: plan → coder model writes a v2 manifest (named actions with strict params) and
 * one CommonJS `run(input)` that dispatches on `input.action` → every action's example runs in the sandbox → the
 * tier is read from the code (it can only go up) → owner approval → install as tool.json + index.cjs. The pack is
 * written with every action off; after the installed copy passes its own sandbox test only the safe actions turn
 * on, and write and exec actions wait for the owner's switch. Never installs a silent stub. Reuses
 * chat.complete, governance, and the tool-runtime sandbox — no second writer.
 */

import { identity } from "./identity";
import { planPipeline, recordStep, type Pipeline } from "./orchestrator";
import { governance, type GovAction, type GovItem } from "../self/governance";
import { learning } from "../self/learning-engine";
import kernelApi from "../kernel-api";
import { isDesktopApp } from "../desktop";
import { verifyCapability } from "../marketplace";
import {
  maxRisk,
  normalizeToolActions,
  normalizeToolAliases,
  toolStateSummary,
  type ToolActionInfo,
  type ToolAliasTarget,
  type ToolParamSchema,
  type ToolParamsSchema,
  type ToolRisk,
  type ToolStateSummary,
} from "../capability-trees";

export type ToolPackManifest = {
  id: string;
  name: string;
  description: string;
  category: string;
  permissions: string[];
  risk: "safe" | "write" | "exec";
  inputs: string[];
  enabled: boolean;
  origin?: "app" | "workspace";
  keywords?: string[];
  /** False when the pack has no loadable index.cjs / index.js / tool.cjs. */
  runnable?: boolean;
  healthy?: boolean;
  summary?: string;
  /** The toolkit's actions with their derived state; a v1 pack has none and runs as one tool. */
  actions?: ToolActionInfo[];
  /** Legacy ids that resolve to one action of this toolkit, with the preset merged under the caller's input. */
  aliases?: Record<string, ToolAliasTarget>;
  stateSummary?: ToolStateSummary;
};

export type ToolForgeStage =
  "planning" | "writing" | "verifying" | "installing" | "done" | "failed";

export type ToolForgeRun = {
  id: string;
  goal: string;
  stage: ToolForgeStage;
  attempts: number;
  pipeline: Pipeline | null;
  toolId: string | null;
  log: { at: number; text: string; ok: boolean }[];
  error?: string;
  /** The tier the pack was installed at: max(asked, declared, read from the code). */
  risk?: ToolRisk;
  /** Actions that are on after the installed copy passed its sandbox test (safe ones only). */
  enabledActions?: string[];
  /** Actions that stay off until the owner switches them on (write and exec). */
  waitingActions?: string[];
  /** One plain sentence about what is on and what waits. */
  summary?: string;
};

/** One recorded run of a catalog action (`<workspace>/logs/tool-runs.jsonl`). */
export type ToolRunRecord = {
  at: number;
  id: string;
  action: string;
  risk: string;
  decision: string;
  ok: boolean;
  ms: number;
  error?: string;
};

type VerifyCandidate = { code: string; sample?: unknown; allowNetwork?: boolean };
type VerifyResult = {
  ok: boolean;
  output?: string;
  value?: unknown;
  ms?: number;
  riskDerived?: string;
};

type ToolBridge = {
  listToolPacks?: () => Promise<{ ok: boolean; tools: ToolPackManifest[] }>;
  writeToolPack?: (pack: Record<string, unknown>) => Promise<{
    ok: boolean;
    id?: string;
    error?: string;
  }>;
  verifyToolPack?: (candidate: VerifyCandidate) => Promise<VerifyResult>;
  invokeToolPack?: (
    id: string,
    input?: unknown,
    options?: { allowDisabled?: boolean },
  ) => Promise<{ ok: boolean; value?: unknown; error?: string; ms?: number }>;
  toolRuns?: (
    id: string,
    limit?: number,
  ) => Promise<{ ok?: boolean; runs?: ToolRunRecord[] } | ToolRunRecord[] | null>;
};

const DESKTOP_ONLY = "This change needs the FRIDAY desktop app.";

const bridge = (): ToolBridge | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as ToolBridge | undefined);

function isDraftStub(code: string): boolean {
  return /Healed stub/.test(code) && /healed: true/.test(code);
}

const TIER_ORDER: ToolRisk[] = ["safe", "write", "exec"];
const tierOf = (value: unknown, fallback: ToolRisk = "exec"): ToolRisk =>
  TIER_ORDER.includes(value as ToolRisk) ? (value as ToolRisk) : fallback;

/**
 * The tier the code itself shows. Starting processes, raw sockets, workers, native addons, `vm`, `eval`, or a
 * `require`/`import` whose module name is computed (so it cannot be read) is exec; writing, deleting, renaming or
 * making files is write; anything else keeps the declared tier. Used to raise a forged or written tool's tier,
 * never to lower it. The patterns are a superset of the main process's own check (`electron/tool-pack.cjs`
 * `deriveRisk`), which applies again on install.
 */
const EXEC_CODE = [
  /\bchild_process\b/,
  /\b(?:spawn|execFile|fork)(?:Sync)?\s*\(/,
  /(?<![.\w$])exec(?:Sync)?\s*\(/,
  /\.exec(?:Sync)\s*\(/,
  /\brequire\s*\(\s*["'`](?:node:)?(?:net|dgram|tls|worker_threads|vm|cluster|inspector)["'`]\s*\)/,
  /\bfrom\s+["'](?:node:)?(?:net|dgram|tls|worker_threads|vm|cluster|inspector)["']/,
  /\bnet\./,
  /\bdgram\b/,
  /\bworker_threads\b/,
  /\bprocess\.(?:dlopen|binding|kill)\b/,
  /\bvm\./,
  /\beval\s*\(/,
  /\bnew\s+Function\s*\(/,
  // A module name built at run time hides what is loaded.
  /\brequire\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
  /\bimport\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
];
const WRITE_CODE = [
  /\bfs(?:\.promises)?\.(?:write\w*|appendFile\w*|unlink\w*|rm\w*|rename\w*|mkdir\w*|copyFile\w*|cp\w*|symlink\w*|chmod\w*|chown\w*|truncate\w*|createWriteStream|utimes\w*)\b/,
  /\b(?:writeFile|appendFile|copyFile|unlink|rmdir|rename|mkdir|symlink|truncate)(?:Sync)?\s*\(/,
  /\brmSync\s*\(|\bcreateWriteStream\s*\(/,
];
const EXEC_PERMISSION = /^(?:exec|shell|process|spawn|system\.exec|native)$/i;
const WRITE_PERMISSION = /^(?:write|fs\.write|filesystem\.write|files\.write|delete)$/i;

export function deriveRisk(code: string, permissions: string[] = []): ToolRisk {
  const text = String(code || "");
  const perms = permissions.map(String);
  if (perms.some((p) => EXEC_PERMISSION.test(p)) || EXEC_CODE.some((re) => re.test(text)))
    return "exec";
  if (perms.some((p) => WRITE_PERMISSION.test(p)) || WRITE_CODE.some((re) => re.test(text)))
    return "write";
  return "safe";
}

const ACTION_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const SCHEMA_KEYS = new Set([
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
]);

function cleanSchema(raw: unknown, depth = 0): ToolParamSchema {
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" || key === "items") continue;
    out[key] = value;
  }
  if (depth < 3 && input["items"] && typeof input["items"] === "object") {
    out["items"] = cleanSchema(input["items"], depth + 1);
  }
  if (depth < 3 && input["properties"] && typeof input["properties"] === "object") {
    const props: Record<string, ToolParamSchema> = {};
    for (const [name, value] of Object.entries(input["properties"] as Record<string, unknown>)) {
      if (/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(name)) props[name] = cleanSchema(value, depth + 1);
    }
    out["properties"] = props;
  }
  return out as ToolParamSchema;
}

/** Strict object schema: only the allowed keywords, `additionalProperties: false`, required keys that exist. */
export function strictParams(raw: unknown): ToolParamsSchema {
  const cleaned = cleanSchema(raw);
  const properties = cleaned.properties ?? {};
  // Keys the runtime injects are never declared by a pack.
  for (const injected of ["root", "probe", "previous", "prompt", "action"])
    delete properties[injected];
  const required = (Array.isArray(cleaned.required) ? cleaned.required : []).filter(
    (key): key is string => typeof key === "string" && key in properties,
  );
  return {
    ...(cleaned.description ? { description: cleaned.description } : {}),
    type: "object",
    additionalProperties: false,
    properties,
    required,
  };
}

/** One action as it is written into a forged or owner-written pack. */
export type ForgedAction = {
  summary: string;
  risk: ToolRisk;
  default: "off";
  sensitive: false;
  keywords: string[];
  params: ToolParamsSchema;
  example: Record<string, unknown>;
  approvalPrompt?: string;
};

export type ForgedManifest = {
  name: string;
  summary: string;
  keywords: string[];
  permissions: string[];
  actions: Record<string, ForgedAction>;
};

/**
 * The manifest the coder model returned, made safe: at most 12 actions with plain names, strict params, every
 * action off by default and never sensitive, no `kernelTool` or `mirrors` (a written tool cannot reach the
 * kernel), and an unknown tier read as exec. With no usable manifest the tool is one action `run`.
 */
export function sanitizeForgedManifest(
  raw: unknown,
  fallback: { goal: string; risk: ToolRisk; sample?: Record<string, unknown> },
): ForgedManifest {
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const actions: Record<string, ForgedAction> = {};
  const declared =
    input["actions"] && typeof input["actions"] === "object" && !Array.isArray(input["actions"])
      ? (input["actions"] as Record<string, unknown>)
      : {};
  for (const [name, value] of Object.entries(declared).slice(0, 12)) {
    if (!ACTION_NAME.test(name)) continue;
    const action = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const example =
      action["example"] &&
      typeof action["example"] === "object" &&
      !Array.isArray(action["example"])
        ? { ...(action["example"] as Record<string, unknown>) }
        : {};
    delete example["action"];
    actions[name] = {
      summary: String(action["summary"] ?? action["description"] ?? name).slice(0, 200),
      risk: maxRisk(tierOf(action["risk"]), fallback.risk),
      default: "off",
      sensitive: false,
      keywords: Array.isArray(action["keywords"])
        ? (action["keywords"] as unknown[]).map(String).slice(0, 12)
        : [],
      params: strictParams(action["params"]),
      example,
    };
  }
  if (!Object.keys(actions).length) {
    const sample = fallback.sample ?? {};
    const properties: Record<string, ToolParamSchema> = {};
    for (const key of Object.keys(sample)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(key)) continue;
      const value = sample[key];
      properties[key] = {
        type:
          typeof value === "number"
            ? "number"
            : typeof value === "boolean"
              ? "boolean"
              : Array.isArray(value)
                ? "array"
                : value && typeof value === "object"
                  ? "object"
                  : "string",
      };
    }
    actions["run"] = {
      summary: fallback.goal.slice(0, 200),
      risk: fallback.risk,
      default: "off",
      sensitive: false,
      keywords: [],
      params: strictParams({ type: "object", properties, required: [] }),
      example: { ...sample },
    };
  }
  return {
    name:
      String(input["name"] ?? "")
        .trim()
        .slice(0, 60) || fallback.goal.slice(0, 60),
    summary: String(input["summary"] ?? input["description"] ?? fallback.goal).slice(0, 200),
    keywords: Array.isArray(input["keywords"])
      ? (input["keywords"] as unknown[]).map(String).slice(0, 12)
      : [],
    permissions: Array.isArray(input["permissions"])
      ? (input["permissions"] as unknown[])
          .map(String)
          .filter((p) => /^[a-z][a-z0-9.-]{0,30}$/i.test(p))
      : [],
    actions,
  };
}

/** Every action raised to at least `floor`; the toolkit tier is the highest action tier. */
export function raiseActions(manifest: ForgedManifest, floor: ToolRisk): ToolRisk {
  let top: ToolRisk = "safe";
  for (const action of Object.values(manifest.actions)) {
    action.risk = maxRisk(action.risk, floor);
    top = maxRisk(top, action.risk);
  }
  return top;
}

const FORGE_PROMPT = (
  goal: string,
  hints: { category: string; risk: ToolRisk; actions: string[] },
  previousError?: string,
) =>
  [
    identity.compile(),
    "",
    "You are writing one of your own tools for the Tools page.",
    "Return exactly two fenced blocks.",
    '1. ```json — the manifest: {"name": string, "summary": string, "keywords": string[], "permissions": string[], "actions": {"<snake_case_name>": {"summary": string, "risk": "safe"|"write"|"exec", "params": {"type":"object","additionalProperties":false,"required":[...],"properties":{...}}, "example": {...}}}}.',
    "   params use only: type, enum, minimum, maximum, maxLength, items, properties, required, default, description.",
    '   Mark an action "write" when it changes files and "exec" when it starts processes or opens sockets.',
    "2. ```js — CommonJS. Define `async function run(input)`; `input.action` names the action and the other keys are its params. `module.exports = { run }`.",
    'No imports of packages that are not built into Node. No network unless the goal needs it (then add the permission "network").',
    "Return a plain JSON-serialisable value from run(), including `{ ok: true, value }` on success. Each example must run.",
    "",
    `Goal: ${goal}`,
    `Category: ${hints.category}. Lowest tier: ${hints.risk}.`,
    hints.actions.length ? `Actions to include: ${hints.actions.join(", ")}.` : "",
    previousError
      ? `\nThe previous attempt failed in the sandbox with:\n${previousError}\nFix it.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

function slug(goal: string): string {
  return (
    goal
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .split("-")
      .slice(0, 4)
      .join("-") || `tool-${Date.now().toString(36)}`
  );
}

function wordsFromGoal(goal: string): string[] {
  const stop = new Set([
    "the",
    "a",
    "an",
    "and",
    "or",
    "for",
    "with",
    "that",
    "this",
    "tool",
    "tools",
  ]);
  return [...new Set(goal.toLowerCase().match(/[a-z0-9+#.]{4,}/g) ?? [])]
    .filter((word) => !stop.has(word))
    .slice(0, 12);
}

type Written = {
  code: string;
  manifest: unknown;
  generated: boolean;
  error?: string;
};

function parseDraft(text: string): { code: string; manifest: unknown } {
  const json = /```json\s*\n([\s\S]*?)```/i.exec(text);
  let manifest: unknown = null;
  if (json?.[1]) {
    try {
      manifest = JSON.parse(json[1]);
    } catch {
      manifest = null;
    }
  }
  const fenced =
    /```(?:js|javascript|cjs|ts)\s*\n([\s\S]*?)```/i.exec(text) ??
    (json ? null : /```\s*\n([\s\S]*?)```/.exec(text));
  const code = String(fenced?.[1] ?? (json ? "" : text)).trim();
  return { code, manifest };
}

async function writeCode(
  goal: string,
  pipeline: Pipeline,
  hints: { category: string; risk: ToolRisk; actions: string[] },
  complete: NonNullable<ToolForgeHost["complete"]>,
  previousError?: string,
): Promise<Written> {
  const coder = pipeline.steps.find((step) => step.role === "coder") ?? pipeline.steps[0];
  const modelIds = coder?.modelId ? [coder.modelId] : [];
  try {
    const response = await complete(
      [{ role: "user", content: FORGE_PROMPT(goal, hints, previousError) }],
      modelIds,
    );
    if (!response?.ok) {
      return {
        code: "",
        manifest: null,
        generated: false,
        error: response?.error || "the coder model did not answer",
      };
    }
    const parsed = parseDraft(String(response.text ?? "").trim());
    let code = parsed.code;
    if (!code || isDraftStub(code) || !/function\s+run|const\s+run\s*=/.test(code)) {
      return {
        code: "",
        manifest: null,
        generated: false,
        error: "the coder model did not return a run() tool",
      };
    }
    if (!/module\.exports|exports\.run/.test(code)) {
      code = `${code}\nmodule.exports = { run };\n`;
    }
    return { code, manifest: parsed.manifest, generated: true };
  } catch (error) {
    return {
      code: "",
      manifest: null,
      generated: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Everything the forge touches outside itself; tests inject it, the app uses the desktop bridge. */
export type ToolForgeHost = {
  complete?: (
    messages: { role: string; content: string }[],
    modelIds?: string[],
  ) => Promise<{ ok?: boolean; text?: string; error?: string } | null>;
  verify?: (candidate: VerifyCandidate) => Promise<VerifyResult>;
  write?: (pack: Record<string, unknown>) => Promise<{ ok: boolean; id?: string; error?: string }>;
  /** The installed copy's own sandbox test (`capabilities:verify`); a pass switches on its safe actions only. */
  verifyInstalled?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  submit?: (action: GovAction) => Promise<GovItem>;
};

export type ToolForgeSpec = {
  goal: string;
  category?: string;
  risk?: ToolRisk;
  /** Action names the tool should offer. */
  actions?: string[];
  permissions?: string[];
  sample?: Record<string, unknown>;
  id?: string;
};

export type ToolForgeOptions = {
  id?: string;
  category?: string;
  permissions?: string[];
  risk?: ToolRisk;
  actions?: string[];
  sample?: Record<string, unknown>;
  maxAttempts?: number;
  onProgress?: (run: ToolForgeRun) => void;
  host?: ToolForgeHost;
};

/** The plain answer about a finished forge: which actions are on and which wait for the owner. */
export function forgeSummary(
  name: string,
  enabled: string[],
  waiting: string[],
  verifiedOk: boolean,
): string {
  if (!verifiedOk)
    return `${name} is installed but failed its sandbox test, so every action stays off.`;
  const on = enabled.length ? `On: ${enabled.join(", ")}.` : "No action is on.";
  const wait = waiting.length
    ? ` Waiting for your switch on the Tools page: ${waiting.join(", ")}.`
    : "";
  return `${name} is installed. ${on}${wait}`;
}

export async function forgeTool(
  goalOrSpec: string | ToolForgeSpec,
  options: ToolForgeOptions = {},
): Promise<ToolForgeRun> {
  const spec: ToolForgeSpec =
    typeof goalOrSpec === "string" ? { goal: goalOrSpec } : { ...goalOrSpec };
  const goal = String(spec.goal || "").trim();
  const category =
    String(spec.category ?? options.category ?? "custom")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-|-$/g, "") || "custom";
  const askedRisk = tierOf(spec.risk ?? options.risk ?? "safe", "exec");
  const permissions = spec.permissions ?? options.permissions ?? [];
  const sample = spec.sample ?? options.sample ?? {};
  const wantedActions = (spec.actions ?? options.actions ?? []).filter((name) =>
    ACTION_NAME.test(name),
  );
  const api = bridge();
  const injected = options.host ?? {};
  const host: Required<Omit<ToolForgeHost, "verifyInstalled">> &
    Pick<ToolForgeHost, "verifyInstalled"> = {
    complete:
      injected.complete ??
      ((messages, modelIds) => kernelApi.chat.complete(messages as never, modelIds ?? [])),
    verify:
      injected.verify ??
      (async (candidate) =>
        api?.verifyToolPack ? api.verifyToolPack(candidate) : { ok: false, output: DESKTOP_ONLY }),
    write:
      injected.write ??
      (async (pack) =>
        api?.writeToolPack ? api.writeToolPack(pack) : { ok: false, error: DESKTOP_ONLY }),
    submit: injected.submit ?? ((action) => governance.submit(action)),
    verifyInstalled:
      injected.verifyInstalled ??
      (async (id) => {
        const result = await verifyCapability(id);
        return {
          ok: Boolean(result?.ok),
          ...(result?.error ? { error: String(result.error) } : {}),
        };
      }),
  };
  const run: ToolForgeRun = {
    id: `tool-forge-${Date.now().toString(36)}`,
    goal,
    stage: "planning",
    attempts: 0,
    pipeline: null,
    toolId: null,
    log: [],
  };
  const step = (text: string, ok = true) => {
    run.log.push({ at: Date.now(), text, ok });
    options.onProgress?.({ ...run, log: [...run.log] });
  };

  const hasHost = Boolean(injected.write && injected.verify);
  if (!goal) {
    run.stage = "failed";
    run.error = "Say what the new tool should do.";
    step(run.error, false);
    return run;
  }
  if (!hasHost && (!isDesktopApp() || !api?.writeToolPack || !api.verifyToolPack)) {
    run.stage = "failed";
    run.error = DESKTOP_ONLY;
    step(DESKTOP_ONLY, false);
    return run;
  }

  run.pipeline = planPipeline({ prompt: goal, needsCode: true });
  step(`Planned with ${run.pipeline.steps.map((s) => `${s.role}:${s.modelLabel}`).join(", ")}`);

  const maxAttempts = options.maxAttempts ?? 3;
  let lastError: string | undefined;
  let code = "";
  let manifest: ForgedManifest | null = null;
  let derived: ToolRisk = "safe";
  // Network only for the exact permission, never a name that merely contains "net" or "web".
  const allowNetwork = permissions.includes("network");
  const fail = (error: string) => {
    run.stage = "failed";
    run.error = error;
    learning.evaluate({
      taskId: run.id,
      kind: "tool-forge",
      title: goal,
      success: false,
      verified: false,
      ms: 0,
      detail: error,
    });
    return run;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    run.attempts = attempt;
    run.stage = "writing";
    step(`Writing the tool (attempt ${attempt})`);
    const started = Date.now();
    const written = await writeCode(
      goal,
      run.pipeline,
      { category, risk: askedRisk, actions: wantedActions },
      host.complete,
      lastError,
    );
    const coderId = run.pipeline.steps.find((s) => s.role === "coder")?.modelId ?? null;
    if (!written.generated) {
      lastError = written.error || "the coder model did not produce tool code";
      step(lastError, false);
      recordStep({
        taskId: run.id,
        role: "coder",
        modelId: coderId,
        ok: false,
        ms: Date.now() - started,
        error: lastError,
      });
      if (attempt === maxAttempts) return fail(lastError);
      continue;
    }
    code = written.code;
    manifest = sanitizeForgedManifest(written.manifest, { goal, risk: askedRisk, sample });
    const manifestPermissions = [...new Set([...permissions, ...manifest.permissions])];
    manifest.permissions = manifestPermissions;
    derived = deriveRisk(code, manifestPermissions);

    run.stage = "verifying";
    step("Verifying every action in the sandbox");
    let verified: VerifyResult = { ok: true, ms: 0 };
    let totalMs = 0;
    for (const [name, action] of Object.entries(manifest.actions)) {
      const result = await host.verify({
        code,
        sample: { ...action.example, action: name },
        allowNetwork: allowNetwork || manifestPermissions.includes("network"),
      });
      totalMs += Number(result?.ms ?? 0);
      if (result?.riskDerived) derived = maxRisk(derived, tierOf(result.riskDerived));
      if (!result?.ok) {
        verified = {
          ok: false,
          output: `action "${name}": ${String(result?.output ?? "sandbox failed")}`,
        };
        break;
      }
    }
    recordStep({
      taskId: run.id,
      role: "coder",
      modelId: coderId,
      ok: Boolean(verified.ok),
      ms: Date.now() - started,
      ...(verified.ok ? {} : { error: verified.output ?? "sandbox failed" }),
    });

    if (verified.ok) {
      step(`Sandbox run passed in ${totalMs}ms`);
      break;
    }
    lastError = verified.output?.slice(-800) ?? "sandbox run failed";
    step(`Sandbox rejected the draft: ${lastError.split("\n").slice(-1)[0]}`, false);
    if (attempt === maxAttempts) return fail(lastError);
  }
  if (!manifest) return fail(lastError ?? "no tool was written");

  // The tier read from the code raises every action; it is never lowered below what was asked or declared.
  const risk = raiseActions(manifest, maxRisk(askedRisk, derived));
  run.risk = risk;
  if (derived !== "safe" && maxRisk(askedRisk, derived) !== askedRisk) {
    step(
      `The code ${derived === "exec" ? "starts processes or opens sockets" : "changes files"}, so the tool is ${derived}, not ${askedRisk}`,
    );
  }
  const safeNames = Object.entries(manifest.actions)
    .filter(([, action]) => action.risk === "safe")
    .map(([name]) => name);
  const waitingNames = Object.entries(manifest.actions)
    .filter(([, action]) => action.risk !== "safe")
    .map(([name]) => name);

  run.stage = "installing";
  const id = spec.id ?? options.id ?? slug(goal);
  const name = manifest.name;
  const approvalPrompt = `FRIDAY wants to use the tool “${name}”. Allow this?`;
  for (const action of Object.values(manifest.actions)) {
    if (action.risk !== "safe") action.approvalPrompt = approvalPrompt;
  }
  step("Waiting for your approval before installing");
  const holder: { result: { ok: boolean; id?: string; error?: string } | null } = { result: null };
  const decision = await host.submit({
    kind: "install",
    title: `New tool — ${name}`,
    rationale: `Verified in the sandbox. Installs at tools/${category}/${id} as a ${risk} tool with ${Object.keys(manifest.actions).length} action(s). Every action is written off; after the installed copy passes its own sandbox test only the safe actions turn on${waitingNames.length ? `, and ${waitingNames.join(", ")} stay off until you switch them on` : ""}.`,
    risk: risk === "exec" ? "risky" : "review",
    evidence: [`forge:${run.id}`, `tool:${id}`, `attempts:${run.attempts}`, `risk:${risk}`],
    apply: async () => {
      holder.result = await host.write({
        schema: 2,
        id,
        slug: id,
        name,
        summary: manifest!.summary,
        description: goal,
        category,
        segment: category,
        tree: "tools",
        entry: "index.cjs",
        enabled: false,
        permissions: manifest!.permissions,
        risk,
        riskDerived: derived,
        actions: manifest!.actions,
        keywords: [...new Set([...manifest!.keywords, ...wordsFromGoal(goal)])].slice(0, 16),
        inputs: [
          ...new Set(
            Object.values(manifest!.actions).flatMap((action) =>
              Object.keys(action.params.properties ?? {}),
            ),
          ),
        ],
        code,
        author: "friday",
        approvalPrompt,
      });
      if (!holder.result?.ok) {
        return { ok: false, detail: holder.result?.error ?? "write failed" };
      }
      return { ok: true, detail: `installed ${holder.result.id || id}` };
    },
  });
  if (decision.stage === "rejected") {
    run.stage = "failed";
    run.error = "You did not approve this tool, so nothing was installed.";
    step(run.error, false);
    return run;
  }
  const written = holder.result;
  if (!written?.ok) {
    run.stage = "failed";
    run.error = written?.error ?? (decision.error || "could not write the tool");
    step(run.error, false);
    return run;
  }

  run.toolId = written.id ?? `tools/${category}/${id}`;
  step(`Installed as ${run.toolId}; testing the installed copy`);
  let installedOk = false;
  try {
    const check = host.verifyInstalled ? await host.verifyInstalled(run.toolId) : { ok: false };
    installedOk = Boolean(check.ok);
    if (!check.ok)
      step(
        `The installed copy failed its sandbox test: ${check.error ?? "no reason given"}`,
        false,
      );
  } catch (error) {
    step(
      `The installed copy could not be tested: ${String((error as Error)?.message ?? error)}`,
      false,
    );
  }
  run.enabledActions = installedOk ? safeNames : [];
  run.waitingActions = installedOk ? waitingNames : Object.keys(manifest.actions);
  run.summary = forgeSummary(
    name,
    run.enabledActions,
    installedOk ? waitingNames : [],
    installedOk,
  );
  run.stage = "done";
  step(run.summary);
  learning.evaluate({
    taskId: run.id,
    kind: "tool-forge",
    title: goal,
    success: true,
    verified: installedOk,
    ms: 0,
    detail: run.toolId,
  });
  return run;
}

/** The catalog as the router and the tool manager read it: toolkits with their actions and legacy aliases. */
export async function listToolPacks(): Promise<ToolPackManifest[]> {
  const api = bridge();
  if (!api?.listToolPacks) return [];
  const result = await api.listToolPacks();
  const tools = result?.tools ?? [];
  return tools.map((item) => {
    const enabled = Boolean(item.enabled);
    const actions = normalizeToolActions((item as { actions?: unknown }).actions, enabled);
    const aliases = normalizeToolAliases((item as { aliases?: unknown }).aliases);
    const summary = (item as { summary?: unknown }).summary;
    const state = (item as { stateSummary?: unknown }).stateSummary;
    return {
      id: String(item.id || ""),
      name: String(item.name || item.id || "tool"),
      description: String(item.description || ""),
      category: String(item.category || "custom"),
      permissions: Array.isArray(item.permissions) ? item.permissions : [],
      // An unknown tier reads as exec, so the router (safe only) never runs it.
      risk: item.risk === "safe" || item.risk === "write" ? item.risk : "exec",
      inputs: Array.isArray(item.inputs) ? item.inputs : [],
      enabled,
      keywords: Array.isArray(item.keywords) ? item.keywords : [],
      ...(typeof summary === "string" && summary ? { summary } : {}),
      ...(actions.length ? { actions } : {}),
      ...(Object.keys(aliases).length ? { aliases } : {}),
      ...(actions.length
        ? {
            stateSummary:
              state === "on" || state === "partly" || state === "asks" || state === "off"
                ? state
                : toolStateSummary(actions),
          }
        : {}),
      ...(item.origin === "app" || item.origin === "workspace" ? { origin: item.origin } : {}),
      ...(typeof item.runnable === "boolean" ? { runnable: item.runnable } : {}),
      ...(typeof item.healthy === "boolean" ? { healthy: item.healthy } : {}),
    };
  });
}

export async function invokeToolPack(
  id: string,
  input?: unknown,
  options?: { allowDisabled?: boolean },
) {
  const api = bridge();
  if (!api?.invokeToolPack) return { ok: false as const, error: DESKTOP_ONLY };
  return api.invokeToolPack(id, input, options);
}

/** The last runs of one toolkit (newest first), from the main process's run journal. */
export async function toolRuns(id: string, limit = 10): Promise<ToolRunRecord[]> {
  const api = bridge();
  if (!api?.toolRuns) return [];
  try {
    const result = await api.toolRuns(id, limit);
    const runs = Array.isArray(result) ? result : (result?.runs ?? []);
    return runs.slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}
