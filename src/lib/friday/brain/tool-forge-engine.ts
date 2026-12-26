/**
 * FRIDAY · tool forge engine (loaded on first use by tool-forge.ts)
 *
 * Same lifecycle as skill forge: plan → coder model writes a v2 manifest (named actions with strict params) and
 * one CommonJS `run(input)` that dispatches on `input.action` → every action's example runs in the sandbox → the
 * tier is read from the code (it can only go up) → owner approval → install as tool.json + index.cjs. The pack is
 * written with every action off; after the installed copy passes its own sandbox test only the safe actions turn
 * on, and write and exec actions wait for the owner's switch. Never installs a silent stub. Reuses
 * chat.complete, governance, and the tool-runtime sandbox — no second writer.
 *
 * A tool the owner added can also be fixed or changed (`repairOf`): the forge reads its code, manifest and last
 * errors, keeps every action and required input, never lowers a tier, replays the examples that worked before, shows
 * what changes in the approval, and puts the previous version back when the new one fails its installed test.
 */

import type { CapabilityKindTree } from "./capability-words";
import type { PackForgeHost } from "./tool-forge-packs";
import { identity } from "./identity";
import { planPipeline, recordStep, type Pipeline } from "./orchestrator";
import { autonomy } from "../self/autonomy";
import { governance, type GovAction, type GovItem } from "../self/governance";
import { learning } from "../self/learning-engine";
import kernelApi from "../kernel-api";
import { isDesktopApp } from "../desktop";
import { verifyCapability } from "../marketplace";
import {
  maxRisk,
  type ToolActionInfo,
  type ToolParamSchema,
  type ToolParamsSchema,
  type ToolRisk,
} from "../capability-trees";
import {
  DESKTOP_ONLY,
  listToolPacks,
  readToolPack,
  reasonOf,
  restoreToolPack,
  toolBridge,
  toolPackVersions,
  toolRuns,
  writeToolPack,
  type ToolCallFailure,
  type ToolCandidate,
  type ToolCandidateResult,
  type ToolChangeResult,
  type ToolDraftDiff,
  type ToolForgeRun,
  type ToolPackContent,
  type ToolPackLanguage,
  type ToolPackManifest,
  type ToolRunRecord,
  type ToolWriteOptions,
  type ToolWriteResult,
} from "./tool-forge";
import {
  actionEntries,
  candidateTools,
  fenceToolOutput,
  scoreEntry,
  validateArgs,
} from "./tool-router";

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

export function deriveRisk(
  code: string,
  permissions: string[] = [],
  language: ToolPackLanguage = "js",
): ToolRisk {
  const text = String(code || "");
  const perms = permissions.map(String);
  // Python code is never read as anything but exec, here and in the main process.
  if (language === "python") return "exec";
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
  /** Always false for a written tool; an owner's sensitive action stays sensitive in a new version. */
  sensitive: boolean;
  keywords: string[];
  params: ToolParamsSchema;
  example: Record<string, unknown>;
  approvalPrompt?: string;
  // Facts an imported tool may carry; a new version keeps them.
  description?: string;
  private?: boolean;
  network?: boolean;
  phrases?: string[];
  secretParams?: string[];
  limits?: Record<string, unknown>;
  requires?: Record<string, unknown>;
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
/**
 * The sentences the coder says the owner would use, so the next turn finds the new tool: at most eight, each one short
 * line of at least two words of its own, with only the action's own params as slots.
 */
function forgedPhrases(raw: unknown, params: ToolParamsSchema): { phrases?: string[] } {
  if (!Array.isArray(raw)) return {};
  const names = new Set(Object.keys(params.properties ?? {}));
  const phrases = raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(
      (item) =>
        item.length <= 120 &&
        [...item.matchAll(/\{([^}]*)\}/g)].every((slot) => names.has(slot[1]!)) &&
        item
          .replace(/\{[^}]*\}/g, " ")
          .split(/\s+/)
          .filter((word) => word.length >= 2).length >= 2,
    );
  return phrases.length ? { phrases: [...new Set(phrases)].slice(0, 8) } : {};
}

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
      ...forgedPhrases(action["phrases"], strictParams(action["params"])),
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

/** A complete two-action tool the coder can copy the shape of; small on purpose, for a small local model. */
const EXAMPLE_TOOL = [
  "```json",
  '{"name":"Text Counter","summary":"Count and trim text","keywords":["count words","trim text"],"permissions":[],"actions":{',
  '"count":{"summary":"Count the words of a text","risk":"safe","phrases":["count the words in {text}","{text} ke shabd gino"],"params":{"type":"object","additionalProperties":false,"required":["text"],"properties":{"text":{"type":"string","maxLength":100000}}},"example":{"text":"one two three"}},',
  '"trim":{"summary":"Cut a text to a length","risk":"safe","params":{"type":"object","additionalProperties":false,"required":["text"],"properties":{"text":{"type":"string"},"length":{"type":"integer","minimum":1,"maximum":10000,"default":80}}},"example":{"text":"one two three","length":7}}}}',
  "```",
  "```js",
  "async function run(input) {",
  '  const text = String(input.text || "");',
  "  switch (input.action) {",
  '    case "count":',
  "      return { ok: true, value: text.split(/\\s+/).filter(Boolean).length };",
  '    case "trim":',
  "      return { ok: true, value: text.slice(0, Number(input.length) || 80) };",
  "    default:",
  '      return { ok: false, error: "Unknown action: " + input.action };',
  "  }",
  "}",
  "module.exports = { run };",
  "```",
].join("\n");

type PromptHints = {
  category: string;
  risk: ToolRisk;
  actions: string[];
  /** The tool being changed: its own code and manifest, and what went wrong. */
  base?: ToolBase;
};

const FORGE_PROMPT = (
  goal: string,
  hints: PromptHints,
  previousError?: string,
  previousCode?: string,
) => {
  const python = hints.base?.language === "python";
  const lang = python ? "python" : "js";
  return [
    identity.compile(),
    "",
    hints.base
      ? "You are changing one of your own tools on the Tools page. Return the whole tool again, not only the changed part."
      : "You are writing one of your own tools for the Tools page.",
    "Return exactly two fenced blocks.",
    '1. ```json — the manifest: {"name": string, "summary": string, "keywords": string[], "permissions": string[], "actions": {"<snake_case_name>": {"summary": string, "risk": "safe"|"write"|"exec", "phrases": string[], "params": {"type":"object","additionalProperties":false,"required":[...],"properties":{...}}, "example": {...}}}}.',
    '   phrases: three to six short sentences the owner would say for this action, in English and Hinglish, with the params in braces ("count the words in {text}", "{text} ke shabd gino").',
    "   params use only: type, enum, minimum, maximum, maxLength, items, properties, required, default, description.",
    '   Mark an action "write" when it changes files and "exec" when it starts processes or opens sockets.',
    python
      ? "2. ```python — the whole file, with the same entry function and the same way of answering as the current code."
      : "2. ```js — CommonJS. Define `async function run(input)`; `input.action` names the action and the other keys are its params. `module.exports = { run }`.",
    python
      ? "Use only the Python standard library and what the current code already imports."
      : 'No imports of packages that are not built into Node. No network unless the goal needs it (then add the permission "network").',
    "Return a plain JSON-serialisable value from run(), including `{ ok: true, value }` on success. Each example must run.",
    "",
    ...(hints.base ? [] : ["A correct answer looks like this:", EXAMPLE_TOOL, ""]),
    `Goal: ${goal}`,
    hints.base
      ? `Keep every action (${Object.keys(hints.base.manifest.actions).join(", ")}) with its required params, and keep each tier or raise it. Change only what the goal needs.`
      : `Category: ${hints.category}. Lowest tier: ${hints.risk}.`,
    hints.actions.length ? `Actions to include: ${hints.actions.join(", ")}.` : "",
    hints.base
      ? `\nThe current manifest:\n${fenceToolOutput(hints.base.name, JSON.stringify(manifestForPrompt(hints.base.manifest)))}`
      : "",
    hints.base
      ? `\nThe current code (${lang}):\n${fenceToolOutput(hints.base.name, hints.base.code)}`
      : "",
    hints.base?.errors.length
      ? `\nThe errors its last runs gave:\n${fenceToolOutput(hints.base.name, hints.base.errors.join("\n"))}`
      : "",
    previousError && previousCode
      ? `\nYour previous attempt:\n${fenceToolOutput("draft", previousCode)}`
      : "",
    previousError
      ? `\nThe previous attempt failed with:\n${fenceToolOutput("draft", previousError)}\nFix it and return both blocks again.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
};

/** The part of a manifest the coder writes itself. */
const manifestForPrompt = (manifest: ForgedManifest) => ({
  name: manifest.name,
  summary: manifest.summary,
  keywords: manifest.keywords,
  permissions: manifest.permissions,
  actions: Object.fromEntries(
    Object.entries(manifest.actions).map(([name, action]) => [
      name,
      {
        summary: action.summary,
        risk: action.risk,
        params: action.params,
        example: action.example,
      },
    ]),
  ),
});

export const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");

/**
 * The folder name of a new tool: a goal of a few plain words says it itself; a longer one ("convert a list of names
 * to csv") or one in another script is named by the tool's own name, so two tools do not end up as the same words.
 */
function slug(goal: string, name: string): string {
  const said = slugOf(goal);
  const short = said.split("-").length <= 4 && !/\P{ASCII}/u.test(goal);
  return (short ? said : slugOf(name) || said) || `tool-${Date.now().toString(36)}`;
}

/** `wanted`, or `wanted-2`, `-3`… when a tool (or an old id that leads to one) already ends in it. */
function freeId(wanted: string, tools: ToolPackManifest[]): string {
  const base = slugOf(wanted) || `tool-${Date.now().toString(36)}`;
  const taken = new Set(
    tools
      .flatMap((tool) => [tool.id, ...Object.keys(tool.aliases ?? {})])
      .map((id) => id.split("/").pop() ?? ""),
  );
  if (!taken.has(base)) return base;
  let count = 2;
  while (taken.has(`${base}-${count}`)) count += 1;
  return `${base}-${count}`;
}

/** Two tools of one name cannot be told apart by voice or in the list. */
function freeName(wanted: string, tools: ToolPackManifest[]): string {
  const taken = new Set(tools.map((tool) => tool.name.toLowerCase().trim()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  let count = 2;
  while (taken.has(`${wanted} ${count}`.toLowerCase())) count += 1;
  return `${wanted} ${count}`;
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

/** JSON a small model writes: comments and trailing commas are taken out (never inside a string) before a second try. */
export function looseJson(text: string): unknown {
  const body = text.trim();
  try {
    return JSON.parse(body);
  } catch {
    /* tidied below */
  }
  let out = "";
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (quoted) {
      out += char;
      if (char === "\\") {
        out += body[i + 1] ?? "";
        i += 1;
      } else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      out += char;
    } else if (char === "/" && body[i + 1] === "/") {
      while (i + 1 < body.length && body[i + 1] !== "\n") i += 1;
    } else if (char === "/" && body[i + 1] === "*") {
      const end = body.indexOf("*/", i + 2);
      i = end < 0 ? body.length : end + 1;
    } else if (char === "," && /^\s*[}\]]/.test(body.slice(i + 1))) {
      /* a trailing comma */
    } else out += char;
  }
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const hasRun = (code: string, language: ToolPackLanguage): boolean =>
  language === "python"
    ? /^(?:async\s+)?def\s+run\s*\(/m.test(code)
    : /function\s+run\b|\brun\s*=|\brun\s*\([^)]*\)\s*\{|module\.exports\s*=/.test(code);

/**
 * ES module syntax as CommonJS, because the sandbox loads the tool with `require`. `tail` is what a file without an
 * export of its own ends in.
 */
export function asCommonJs(code: string, tail = "module.exports = { run };\n"): string {
  const names = (list: string) => list.replace(/\s+as\s+/g, ": ");
  let out = code
    .replace(
      /^\s*import\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+(["'][^"']+["'])\s*;?/gm,
      "const $1 = require($2);",
    )
    .replace(
      /^\s*import\s+\{([^}]*)\}\s+from\s+(["'][^"']+["'])\s*;?/gm,
      (_all, list: string, from: string) => `const {${names(list)}} = require(${from});`,
    )
    .replace(/^\s*export\s+default\s+(?=(?:async\s+)?function\s+run\b)/gm, "")
    .replace(/^\s*export\s+default\s+run\s*;?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b)/gm, "")
    .replace(/^\s*export\s+\{[^}]*\}\s*;?\s*$/gm, "");
  if (tail && !/module\.exports|exports\.run/.test(out)) out = `${out.trim()}\n${tail}`;
  return out;
}

/**
 * The two parts of the coder's answer, however it fenced them: ``` or ~~~, with or without a language, the last fence
 * left open, the manifest outside a fence, or one JSON object that carries the code itself.
 */
export function parseDraft(
  text: string,
  language: ToolPackLanguage = "js",
): { code: string; manifest: unknown } {
  const body = String(text ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\r\n/g, "\n");
  const blocks = [
    ...body.matchAll(
      /^[ \t]*(```|~~~)[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm,
    ),
  ].map((m) => ({ lang: m[2]!.toLowerCase(), text: m[3]!.trim() }));
  const codeLangs =
    language === "python"
      ? /^(?:py|python|python3)$/
      : /^(?:js|javascript|cjs|mjs|node|nodejs|ts|typescript)$/;
  let manifest: Record<string, unknown> | null = null;
  for (const block of blocks) {
    if (codeLangs.test(block.lang) || !block.text.startsWith("{")) continue;
    const value = looseJson(block.text);
    if (isRecord(value) && (!manifest || isRecord(value["actions"]))) manifest = value;
  }
  let code =
    blocks
      .filter(
        (block) =>
          codeLangs.test(block.lang) ||
          (!/^json/.test(block.lang) &&
            !block.text.startsWith("{") &&
            hasRun(block.text, language)),
      )
      .map((block) => block.text)
      .sort(
        (a, b) => Number(hasRun(b, language)) - Number(hasRun(a, language)) || b.length - a.length,
      )[0] ?? "";
  if (!manifest) {
    // The manifest written as plain text beside the code.
    const outside = body.replace(
      /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm,
      "\n",
    );
    const start = outside.indexOf("{");
    const end = outside.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const value = looseJson(outside.slice(start, end + 1));
      if (isRecord(value) && isRecord(value["actions"])) manifest = value;
    }
  }
  if (!code && manifest && typeof manifest["code"] === "string") code = manifest["code"].trim();
  if (!code && !blocks.length && !manifest) code = body.trim();
  return { code, manifest };
}

/** Why an answer cannot be used as it is, or "" when it can. */
function draftProblem(
  draft: { code: string; manifest: unknown },
  language: ToolPackLanguage,
): string {
  if (!draft.code) return "there was no code block";
  if (isDraftStub(draft.code) || !hasRun(draft.code, language))
    return language === "python"
      ? "the code has no function to run"
      : "the code does not define run(input)";
  if (!isRecord(draft.manifest)) return "there was no readable ```json manifest";
  if (!isRecord(draft.manifest["actions"])) return "the manifest has no actions map";
  return "";
}

async function writeCode(
  goal: string,
  pipeline: Pipeline,
  hints: PromptHints,
  complete: NonNullable<ToolForgeHost["complete"]>,
  previous: { error?: string | undefined; code?: string | undefined },
): Promise<Written> {
  const language = hints.base?.language ?? "js";
  const coder = pipeline.steps.find((step) => step.role === "coder") ?? pipeline.steps[0];
  const modelIds = coder?.modelId ? [coder.modelId] : [];
  const none = (error: string): Written => ({ code: "", manifest: null, generated: false, error });
  try {
    const messages = [
      { role: "user", content: FORGE_PROMPT(goal, hints, previous.error, previous.code) },
    ];
    const response = await complete(messages, modelIds);
    if (!response?.ok) return none(response?.error || "the coder model did not answer");
    const text = String(response.text ?? "").trim();
    let draft = parseDraft(text, language);
    const problem = draftProblem(draft, language);
    if (problem) {
      // One chance to send the same tool in the right shape, before this counts as a failed attempt.
      const again = await complete(
        [
          ...messages,
          { role: "assistant", content: text.slice(0, 24_000) },
          {
            role: "user",
            content: `I could not read that answer: ${problem}. Send the same tool again as exactly two fenced blocks and nothing else: first \`\`\`json with the manifest and its "actions" map, then \`\`\`${language} with the whole code.`,
          },
        ],
        modelIds,
      );
      if (again?.ok) {
        const second = parseDraft(String(again.text ?? "").trim(), language);
        // Each part of the better answer is kept: a good first code block survives a second answer without one.
        draft = {
          code: second.code && hasRun(second.code, language) ? second.code : draft.code,
          manifest: isRecord(second.manifest) ? second.manifest : draft.manifest,
        };
      }
    }
    if (!draft.code || isDraftStub(draft.code) || !hasRun(draft.code, language))
      return none("the coder model did not return a run() tool");
    return {
      code: language === "python" ? draft.code : asCommonJs(draft.code),
      manifest: draft.manifest,
      generated: true,
    };
  } catch (error) {
    return none(error instanceof Error ? error.message : String(error));
  }
}

/** Everything the forge touches outside itself; tests inject it, the app uses the desktop bridge. */
export type ToolForgeHost = {
  complete?: (
    messages: { role: string; content: string }[],
    modelIds?: string[],
  ) => Promise<{ ok?: boolean; text?: string; error?: string } | null>;
  verify?: (candidate: ToolCandidate) => Promise<ToolCandidateResult>;
  write?: (pack: Record<string, unknown>, options?: ToolWriteOptions) => Promise<ToolWriteResult>;
  /** The installed copy's own sandbox test (`capabilities:verify`); a pass switches on its safe actions only. */
  verifyInstalled?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  submit?: (action: GovAction) => Promise<GovItem>;
  /** The catalogue, so a new tool never takes an id or a name that is in use. */
  list?: () => Promise<ToolPackManifest[]>;
  /** The tool a repair starts from. */
  read?: (id: string) => Promise<ToolPackContent | ToolCallFailure>;
  /** Its recorded runs; the errors go to the coder as data. */
  runs?: (id: string, limit: number) => Promise<ToolRunRecord[]>;
  versions?: typeof toolPackVersions;
  restore?: (id: string, stamp: string) => Promise<ToolChangeResult>;
};

export type ToolForgeSpec = {
  goal: string;
  /** What to write; a tool when it is left out. */
  tree?: CapabilityKindTree;
  category?: string;
  risk?: ToolRisk;
  /** Action names the tool should offer. */
  actions?: string[];
  permissions?: string[];
  sample?: Record<string, unknown>;
  id?: string;
  /** Fix or change this added tool instead of writing a new one. */
  repairOf?: { id: string };
  /** What to change in it; without it the forge fixes the errors its last runs gave. */
  change?: string;
  /** Who asked (chat, voice, page); kept on the run so the answer goes back there. */
  origin?: string;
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
  /** For the other kinds this is the pack forge's host (tool-forge-packs.ts). */
  host?: ToolForgeHost | PackForgeHost;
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

// ---------------------------------------------------------------------------------------------------------------
// Changing a tool the owner already has

/** The most code the forge rewrites in one answer; a longer tool would come back cut. */
const MAX_REPAIR_CODE = 40_000;

type ToolBase = {
  id: string;
  slug: string;
  category: string;
  name: string;
  version: string;
  description: string;
  language: ToolPackLanguage;
  entry: string;
  code: string;
  manifest: ForgedManifest;
  errors: string[];
  /** Helper files the code loads; they travel with the new version unchanged. */
  files: { path: string; content: string }[];
  /** Manifest facts of the whole tool that a new version keeps. */
  carried: Record<string, unknown>;
};

/** Facts of an action the coder does not write and a new version must not lose. */
const KEPT_FACTS = [
  "description",
  "private",
  "network",
  "phrases",
  "secretParams",
  "limits",
  "requires",
] as const;

/** An installed tool's manifest as the forge works with it. An old single-purpose tool is one action, `run`. */
function baseManifest(raw: Record<string, unknown>, name: string): ForgedManifest {
  const declared = isRecord(raw["actions"]) ? raw["actions"] : null;
  const risk = tierOf(raw["risk"]);
  const actions: Record<string, ForgedAction> = {};
  const inputs = Array.isArray(raw["inputs"]) ? raw["inputs"].map(String) : [];
  const source = declared ?? {
    run: {
      summary: raw["summary"] ?? raw["description"] ?? name,
      risk,
      params: {
        type: "object",
        properties: Object.fromEntries(inputs.map((key) => [key, {}])),
      },
    },
  };
  for (const [key, value] of Object.entries(source)) {
    const action = isRecord(value) ? value : {};
    actions[key] = {
      summary: String(action["summary"] ?? key),
      risk: tierOf(action["risk"]),
      default: "off",
      sensitive: action["sensitive"] === true,
      keywords: Array.isArray(action["keywords"]) ? action["keywords"].map(String) : [],
      params: strictParams(action["params"]),
      example: isRecord(action["example"]) ? { ...action["example"] } : {},
      ...Object.fromEntries(
        KEPT_FACTS.filter((fact) => action[fact] !== undefined && action[fact] !== null).map(
          (fact) => [fact, action[fact]],
        ),
      ),
    };
  }
  return {
    name,
    summary: String(raw["summary"] ?? raw["description"] ?? name),
    keywords: Array.isArray(raw["keywords"]) ? raw["keywords"].map(String) : [],
    permissions: Array.isArray(raw["permissions"]) ? raw["permissions"].map(String) : [],
    actions,
  };
}

async function loadBase(
  id: string,
  host: Required<Pick<ToolForgeHost, "read" | "runs">>,
): Promise<ToolBase | { error: string }> {
  const pack = await host.read(id);
  if (!pack.ok) return { error: pack.error || "That tool could not be read." };
  const name = pack.name || id;
  if (!pack.editable || pack.origin === "app")
    return {
      error: `${name} comes with FRIDAY, so it is not changed. Make a copy and change that.`,
    };
  if (!pack.code.trim()) return { error: `${name} has no code to change yet.` };
  if (pack.code.length > MAX_REPAIR_CODE)
    return { error: `${name} is too long for me to rewrite safely. Edit its code yourself.` };
  const entry = String(
    pack.manifest["entry"] || (pack.language === "python" ? "main.py" : "index.cjs"),
  );
  const helpers = pack.files.filter(
    (file) => file.path !== "tool.json" && file.path !== "manifest.json" && file.path !== entry,
  );
  const unread = helpers.find((file) => typeof file.text !== "string");
  if (unread)
    return {
      error: `${name} brings a file I cannot carry over (${unread.path}). Change it in its folder instead.`,
    };
  const errors: string[] = [];
  if (pack.verification?.error) errors.push(`test: ${pack.verification.error}`);
  const runs = await host.runs(id, 50).catch(() => [] as ToolRunRecord[]);
  for (const run of runs)
    if (!run.ok && run.error) errors.push(`${run.action || "run"}: ${run.error}`);
  const parts = pack.id.split("/");
  return {
    id: pack.id,
    slug: parts[parts.length - 1]!,
    category: parts.length > 2 ? parts[1]! : "custom",
    name,
    version: pack.version || "1.0.0",
    description: String(pack.manifest["description"] ?? pack.manifest["summary"] ?? name),
    language: pack.language === "python" ? "python" : "js",
    entry,
    code: pack.code,
    manifest: baseManifest(pack.manifest, name),
    errors: [...new Set(errors)].slice(0, 6).map((line) => line.slice(0, 400)),
    files: helpers.map((file) => ({ path: file.path, content: file.text ?? "" })),
    carried: Object.fromEntries(
      ["settings", "requires", "limits", "selfTest"]
        .filter((key) => pack.manifest[key] !== undefined)
        .map((key) => [key, pack.manifest[key]]),
    ),
  };
}

/**
 * The new version's manifest over the old one: every action and required input stays, a tier only goes up, and the
 * facts the coder does not write are kept. `problems` are what the old callers would notice.
 */
export function mergeRepair(
  old: ForgedManifest,
  next: ForgedManifest,
): { manifest: ForgedManifest; problems: string[] } {
  const problems: string[] = [];
  const actions: Record<string, ForgedAction> = { ...next.actions };
  for (const [name, before] of Object.entries(old.actions)) {
    const after = next.actions[name];
    if (!after) {
      // Left out of the manifest: it stays as it was, and its example says whether the new code still does it.
      actions[name] = before;
      continue;
    }
    const was = before.params.properties ?? {};
    const now = after.params.properties ?? {};
    const properties: Record<string, ToolParamSchema> = { ...was, ...now };
    for (const [key, schema] of Object.entries(was)) {
      const changed = now[key];
      if (!changed) continue;
      if (schema.type && changed.type && schema.type !== changed.type)
        problems.push(`action "${name}": ${key} must stay ${schema.type}`);
      if (Array.isArray(changed.enum))
        properties[key] = Array.isArray(schema.enum)
          ? { ...changed, enum: [...new Set([...schema.enum, ...changed.enum])] }
          : (({ enum: _dropped, ...open }) => open)(changed);
    }
    const required = before.params.required ?? [];
    const added = (after.params.required ?? []).filter((key) => !required.includes(key));
    for (const key of added)
      if (!(key in before.example))
        problems.push(`action "${name}": ${key} is new, so it must be optional with a default`);
    actions[name] = {
      ...before,
      ...after,
      summary: after.summary === name ? before.summary : after.summary,
      risk: maxRisk(before.risk, after.risk),
      sensitive: before.sensitive || after.sensitive,
      keywords: [...new Set([...before.keywords, ...after.keywords])].slice(0, 12),
      params: { ...after.params, properties, required: [...required, ...added] },
      example: Object.keys(after.example).length ? after.example : before.example,
    };
  }
  return {
    manifest: {
      name: old.name,
      summary: next.summary || old.summary,
      keywords: [...new Set([...old.keywords, ...next.keywords])].slice(0, 16),
      permissions: [...new Set([...old.permissions, ...next.permissions])],
      actions,
    },
    problems,
  };
}

const sameManifest = (a: ForgedManifest, b: ForgedManifest): boolean =>
  JSON.stringify([a.permissions, manifestForPrompt(a).actions]) ===
  JSON.stringify([b.permissions, manifestForPrompt(b).actions]);

const MAX_DIFF_LINES = 12;

/** What changed between two versions of the code, as the lines that went and came. */
export function diffLines(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.replace(/\r\n/g, "\n").trim().split("\n");
  const b = after.replace(/\r\n/g, "\n").trim().split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  if (left.length * right.length > 1_000_000) return { removed: left, added: right };
  // The longest common run of lines, from the end, so the walk below reads forward.
  const table = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1)
    for (let j = right.length - 1; j >= 0; j -= 1)
      table[i]![j] =
        left[i] === right[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      i += 1;
      j += 1;
    } else if (j >= right.length || (i < left.length && table[i + 1]![j]! >= table[i]![j + 1]!)) {
      removed.push(left[i]!);
      i += 1;
    } else {
      added.push(right[j]!);
      j += 1;
    }
  }
  return { removed, added };
}

function draftDiff(base: ToolBase, manifest: ForgedManifest, code: string): ToolDraftDiff {
  const { removed, added } = diffLines(base.code, code);
  const minus = removed.filter((line) => line.trim()).map((line) => `- ${line.trim()}`);
  const plus = added.filter((line) => line.trim()).map((line) => `+ ${line.trim()}`);
  // Both sides are shown when the change is longer than the approval has room for.
  const room = Math.max(MAX_DIFF_LINES / 2, MAX_DIFF_LINES - plus.length);
  const lines = [...minus.slice(0, room), ...plus]
    .slice(0, MAX_DIFF_LINES)
    .map((line) => line.slice(0, 160));
  return {
    addedActions: Object.keys(manifest.actions).filter((name) => !base.manifest.actions[name]),
    raisedTiers: Object.entries(manifest.actions).flatMap(([action, { risk }]) => {
      const from = base.manifest.actions[action]?.risk;
      return from && from !== risk ? [{ action, from, to: risk }] : [];
    }),
    newPermissions: manifest.permissions.filter(
      (permission) => !base.manifest.permissions.includes(permission),
    ),
    linesAdded: added.length,
    linesRemoved: removed.length,
    lines,
  };
}

/** The change in words for the approval card. */
function describeDiff(diff: ToolDraftDiff): string {
  return [
    diff.addedActions.length ? `New actions: ${diff.addedActions.join(", ")}.` : "",
    diff.raisedTiers.length
      ? `Higher tier: ${diff.raisedTiers.map((row) => `${row.action} ${row.from} to ${row.to}`).join(", ")}.`
      : "",
    diff.newPermissions.length ? `New permissions: ${diff.newPermissions.join(", ")}.` : "",
    `Code: ${diff.linesAdded} line(s) added, ${diff.linesRemoved} removed.`,
    ...diff.lines,
  ]
    .filter(Boolean)
    .join("\n");
}

export const nextVersion = (version: string): string => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return parts ? `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}` : "1.0.1";
};

// ---------------------------------------------------------------------------------------------------------------

type ReadyHost = Required<ToolForgeHost>;

function readyHost(injected: ToolForgeHost): ReadyHost {
  const api = toolBridge();
  return {
    complete:
      injected.complete ??
      ((messages, modelIds) => kernelApi.chat.complete(messages as never, modelIds ?? [])),
    verify:
      injected.verify ??
      (async (candidate) =>
        api?.verifyToolPack ? api.verifyToolPack(candidate) : { ok: false, output: DESKTOP_ONLY }),
    write: injected.write ?? writeToolPack,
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
    list: injected.list ?? listToolPacks,
    read: injected.read ?? readToolPack,
    runs: injected.runs ?? toolRuns,
    versions: injected.versions ?? toolPackVersions,
    restore: injected.restore ?? restoreToolPack,
  };
}

/** The work of one run (`forgeTool`): `run` is filled as it goes, `update` shows each step. */
export async function buildTool(
  run: ToolForgeRun,
  spec: ToolForgeSpec,
  options: ToolForgeOptions,
  update: () => void,
): Promise<void> {
  const step = (text: string, ok = true) => {
    run.log.push({ at: Date.now(), text, ok });
    update();
  };
  /** Ends the run before anything was written by the coder; nothing to learn from. */
  const refuse = (error: string) => {
    run.stage = "failed";
    run.error = error;
    step(error, false);
  };
  const askedRisk = tierOf(spec.risk ?? options.risk ?? "safe", "exec");
  const permissions = spec.permissions ?? options.permissions ?? [];
  const sample = spec.sample ?? options.sample ?? {};
  const wantedActions = (spec.actions ?? options.actions ?? []).filter((name) =>
    ACTION_NAME.test(name),
  );
  const api = toolBridge();
  const injected = (options.host ?? {}) as ToolForgeHost;
  const host = readyHost(injected);
  const hasHost = Boolean(injected.write && injected.verify);
  if (!run.goal && !spec.repairOf) return refuse("Say what the new tool should do.");
  if (!hasHost && (!isDesktopApp() || !api?.writeToolPack || !api.verifyToolPack))
    return refuse(DESKTOP_ONLY);

  let base: ToolBase | null = null;
  if (spec.repairOf) {
    const loaded = await loadBase(spec.repairOf.id, host);
    if ("error" in loaded) return refuse(loaded.error);
    base = loaded;
    run.repairOf = { id: base.id, name: base.name };
    if (!run.goal) run.goal = `Fix ${base.name}`;
    step(`Read ${base.name} ${base.version}`);
  }
  const goal = run.goal;
  const change = String(spec.change || "").trim();
  const task = !base
    ? goal
    : [
        change && change !== goal ? `${goal}. ${change}` : goal,
        base.errors.length ? "Fix the errors its last runs gave." : "",
      ]
        .filter(Boolean)
        .join("\n");
  const category = base
    ? base.category
    : String(spec.category ?? options.category ?? "custom")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-|-$/g, "") || "custom";

  const verify = (code: string, action: string, example: Record<string, unknown>, net: boolean) =>
    host.verify({
      code,
      sample: { ...example, action },
      allowNetwork: net,
      ...(base?.language === "python" ? { language: "python" as const } : {}),
      ...(base?.files.length ? { files: base.files } : {}),
      ...(base?.carried["settings"] ? { settings: base.carried["settings"] } : {}),
    });

  // The calls that work today must work in the new version too. An example that already fails proves nothing.
  const replays: { name: string; example: Record<string, unknown> }[] = [];
  if (base) {
    run.stage = "verifying";
    step("Checking what the current version does right");
    const net = base.manifest.permissions.includes("network");
    for (const [name, action] of Object.entries(base.manifest.actions)) {
      if (!Object.keys(action.example).length && (action.params.required ?? []).length) continue;
      const result = await verify(base.code, name, action.example, net);
      if (result?.ok) replays.push({ name, example: action.example });
    }
  }

  run.pipeline = planPipeline({ prompt: task, needsCode: true });
  step(`Planned with ${run.pipeline.steps.map((s) => `${s.role}:${s.modelLabel}`).join(", ")}`);

  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  let lastError: string | undefined;
  let code = "";
  let manifest: ForgedManifest | null = null;
  let derived: ToolRisk = "safe";
  // Network only for the exact permission, never a name that merely contains "net" or "web".
  const allowNetwork = permissions.includes("network");
  /** Stop everything ends the run wherever it is: no more model calls, no more sandbox runs, nothing installed. */
  const halted = () => autonomy.getSnapshot().halted;
  const STOPPED = "Stopped, because Stop everything is on. Nothing was installed.";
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
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (halted()) return refuse(STOPPED);
    run.attempts = attempt;
    run.stage = "writing";
    step(`Writing the ${base ? "new version" : "tool"} (attempt ${attempt})`);
    const started = Date.now();
    const written = await writeCode(
      task,
      run.pipeline,
      { category, risk: askedRisk, actions: wantedActions, ...(base ? { base } : {}) },
      host.complete,
      { error: lastError, code: run.draft?.code },
    );
    if (halted()) return refuse(STOPPED);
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
    const problems: string[] = [];
    if (base) {
      // With no readable manifest the current one stands: the change is then in the code alone.
      const drafted =
        isRecord(written.manifest) &&
        isRecord(written.manifest["actions"]) &&
        Object.keys(written.manifest["actions"]).some((name) => ACTION_NAME.test(name));
      const merged = mergeRepair(
        base.manifest,
        drafted
          ? sanitizeForgedManifest(written.manifest, {
              goal: base.manifest.summary,
              risk: "safe",
            })
          : { ...base.manifest, actions: {}, keywords: [], permissions: [] },
      );
      manifest = merged.manifest;
      problems.push(...merged.problems);
      if (code.trim() === base.code.trim() && sameManifest(base.manifest, manifest))
        problems.push("nothing changed: this is the current version again");
    } else {
      manifest = sanitizeForgedManifest(written.manifest, { goal, risk: askedRisk, sample });
    }
    manifest.permissions = [...new Set([...permissions, ...manifest.permissions])];
    run.draft = { code, manifest };
    derived = deriveRisk(code, manifest.permissions, base?.language);

    run.stage = "verifying";
    step(
      base
        ? "Verifying the new version and the calls that worked before"
        : "Verifying every action in the sandbox",
    );
    const net = allowNetwork || manifest.permissions.includes("network");
    const existing = base?.manifest.actions ?? {};
    // An action that came without an example cannot be tried on its own, today or in the new version.
    const untried = (name: string, action: ForgedAction) =>
      name in existing &&
      !Object.keys(action.example).length &&
      (action.params.required ?? []).length > 0;
    const cases = [
      ...Object.entries(manifest.actions)
        .filter(([name, action]) => !untried(name, action))
        .map(([name, action]) => ({ name, example: action.example, old: false })),
      ...replays.map((item) => ({ ...item, old: true })),
    ].filter(
      (item, index, all) =>
        all.findIndex(
          (other) =>
            other.name === item.name &&
            JSON.stringify(other.example) === JSON.stringify(item.example),
        ) === index,
    );
    for (const { name, example, old } of cases) {
      const check = validateArgs(manifest.actions[name]!.params, example);
      if (check.ok) continue;
      const why = [...check.missing.map((key) => `it needs ${key}`), ...check.errors].join(", ");
      problems.push(
        old
          ? `action "${name}": a call that worked before is refused now: ${why}`
          : `action "${name}": its example does not fit its params: ${why}`,
      );
    }
    let verified: ToolCandidateResult = problems.length
      ? { ok: false, output: problems.join("\n") }
      : { ok: true, ms: 0 };
    let totalMs = 0;
    for (const { name, example, old } of verified.ok ? cases : []) {
      if (halted()) return refuse(STOPPED);
      const result = await verify(code, name, example, net);
      totalMs += Number(result?.ms ?? 0);
      const read = result?.derivedRisk ?? result?.riskDerived;
      if (read) derived = maxRisk(derived, tierOf(read));
      if (!result?.ok) {
        verified = {
          ok: false,
          output: `action "${name}"${old ? " (this call worked before)" : ""}: ${String(result?.output ?? "sandbox failed")}`,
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
  if (halted()) return refuse(STOPPED);
  if (!manifest) return fail(lastError ?? "no tool was written");
  const ready = manifest;

  // The tier read from the code raises every action; it is never lowered below what was asked or declared.
  const risk = raiseActions(ready, maxRisk(askedRisk, derived));
  run.risk = risk;
  if (derived !== "safe" && maxRisk(askedRisk, derived) !== askedRisk) {
    step(
      `The code ${derived === "exec" ? "starts processes or opens sockets" : "changes files"}, so the tool is ${derived}, not ${askedRisk}`,
    );
  }
  const safeNames = Object.entries(ready.actions)
    .filter(([, action]) => action.risk === "safe" && !action.sensitive)
    .map(([name]) => name);
  const waitingNames = Object.keys(ready.actions).filter((name) => !safeNames.includes(name));

  run.stage = "installing";
  const catalog = base ? [] : await host.list().catch(() => [] as ToolPackManifest[]);
  let id = base ? base.slug : freeId(spec.id ?? options.id ?? slug(goal, ready.name), catalog);
  if (!base) ready.name = freeName(ready.name, catalog);
  const name = ready.name;
  const version = base ? nextVersion(base.version) : "1.0.0";
  const approvalPrompt = `FRIDAY wants to use the tool “${name}”. Allow this?`;
  for (const action of Object.values(ready.actions)) {
    if (action.risk !== "safe") action.approvalPrompt = approvalPrompt;
  }
  if (base) run.diff = draftDiff(base, ready, code);
  const count = Object.keys(ready.actions).length;
  const switches = `Every action is written off; after the installed copy passes its own sandbox test only the safe actions turn on${waitingNames.length ? `, and ${waitingNames.join(", ")} stay off until you switch them on` : ""}.`;
  run.awaitingApproval = true;
  step("Waiting for your approval before installing");
  const holder: { result: ToolWriteResult | null; stale?: string } = { result: null };
  const pack = () => ({
    schema: 2,
    id,
    slug: id,
    name,
    version,
    summary: ready.summary,
    description: base ? base.description : goal,
    category,
    segment: category,
    tree: "tools",
    entry: base?.entry ?? "index.cjs",
    ...(base?.language === "python" ? { language: "python" } : {}),
    ...(base?.files.length ? { files: base.files } : {}),
    ...base?.carried,
    enabled: false,
    permissions: ready.permissions,
    risk,
    riskDerived: derived,
    actions: ready.actions,
    keywords: [...new Set([...ready.keywords, ...(base ? [] : wordsFromGoal(goal))])].slice(0, 16),
    inputs: [
      ...new Set(
        Object.values(ready.actions).flatMap((action) =>
          Object.keys(action.params.properties ?? {}),
        ),
      ),
    ],
    code,
    author: "friday",
    provenance: "forge",
    approvalPrompt,
  });
  const install = async (): Promise<{ ok: boolean; detail: string }> => {
    // The yes may come after everything was stopped.
    if (halted()) {
      holder.stale = STOPPED;
      return { ok: false, detail: STOPPED };
    }
    if (base) {
      // The yes can come hours later: it was given for this version of the tool and no other.
      const now = await host.read(base.id);
      if (!now.ok) holder.stale = now.error || `${base.name} is gone.`;
      else if (now.version !== base.version || now.code !== base.code)
        holder.stale = `${base.name} changed while this waited for you, so nothing was replaced. Ask again.`;
      if (holder.stale) return { ok: false, detail: holder.stale };
    }
    holder.result = base
      ? await host.write(pack(), { replace: true, reason: change || goal })
      : await host.write(pack());
    if (!base && holder.result?.exists) {
      // Someone took the id while this waited: a new tool never replaces another one.
      id = freeId(holder.result.suggestedId?.split("/").pop() || id, [
        ...(await host.list().catch(() => [] as ToolPackManifest[])),
        { id } as ToolPackManifest,
      ]);
      holder.result = await host.write(pack());
    }
    if (!holder.result?.ok) return { ok: false, detail: holder.result?.error ?? "write failed" };
    return { ok: true, detail: `installed ${holder.result.id || id}` };
  };
  const decision = await host.submit({
    kind: "install",
    title: base ? `Update tool — ${name}` : `New tool — ${name}`,
    rationale: base
      ? `Replaces your ${name} (${base.version}) with version ${version}. The new version passed in the sandbox, with every call that worked before. The old version is kept, so you can go back.\n${describeDiff(run.diff!)}\n${switches}`
      : `Verified in the sandbox. Installs at tools/${category}/${id} as a ${risk} tool with ${count} action(s). ${switches}`,
    risk: risk === "exec" ? "risky" : "review",
    evidence: [
      `forge:${run.id}`,
      `tool:${id}`,
      `attempts:${run.attempts}`,
      `risk:${risk}`,
      ...(base ? [`replaces:${base.id}@${base.version}`] : []),
    ],
    apply: install,
  });
  delete run.awaitingApproval;
  if (decision.stage === "rejected")
    return refuse(
      base
        ? `You did not approve the change, so ${base.name} stays as it is.`
        : "You did not approve this tool, so nothing was installed.",
    );
  const written = holder.result;
  if (!written?.ok)
    return refuse(written?.error || holder.stale || decision.error || "could not write the tool");

  run.toolId = written.id ?? `tools/${category}/${id}`;
  step(`Installed as ${run.toolId}; testing the installed copy`);
  let installedOk = false;
  let testError = "no reason given";
  try {
    const check = await host.verifyInstalled(run.toolId);
    installedOk = Boolean(check.ok);
    if (!check.ok) {
      testError = check.error ?? testError;
      step(`The installed copy failed its sandbox test: ${testError}`, false);
    }
  } catch (error) {
    testError = reasonOf(error);
    step(`The installed copy could not be tested: ${testError}`, false);
  }

  if (base && !installedOk) {
    const back = await putBack(base, host);
    step(
      back.ok
        ? `Version ${base.version} is back`
        : `Version ${base.version} could not be put back: ${back.error}`,
      back.ok,
    );
    return fail(
      back.ok
        ? `The new version of ${base.name} failed its test on this PC (${testError}), so version ${base.version} is back.`
        : `The new version of ${base.name} failed its test on this PC (${testError}) and version ${base.version} could not be put back: ${back.error} Every action of it is off.`,
    );
  }

  // What is on is the main process's word (it also remembers the owner's own switches), when it can be read.
  const live = installedOk
    ? (await host.list().catch(() => [] as ToolPackManifest[])).find(
        (item) => item.id === run.toolId,
      )?.actions
    : undefined;
  const isOn = (action: string) =>
    live ? live.some((item) => item.name === action && item.enabled) : safeNames.includes(action);
  const names = Object.keys(ready.actions);
  run.enabledActions = installedOk ? names.filter(isOn) : [];
  run.waitingActions = names.filter((action) => !run.enabledActions!.includes(action));
  const installed = written.version || version;
  if (base) run.replaced = { id: base.id, name: base.name, from: base.version, to: installed };
  run.summary = base
    ? `${name} is updated to ${installed}. ${run.enabledActions.length ? `On: ${run.enabledActions.join(", ")}.` : "No action is on."}${run.waitingActions.length ? ` Waiting for your switch on the Tools page: ${run.waitingActions.join(", ")}.` : ""}`
    : forgeSummary(name, run.enabledActions, installedOk ? run.waitingActions : [], installedOk);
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
}

/** The version a failed update replaced, back in its place (or already there, when the main process put it back). */
async function putBack(
  base: ToolBase,
  host: Pick<ReadyHost, "read" | "versions" | "restore">,
): Promise<{ ok: boolean; error: string }> {
  try {
    const now = await host.read(base.id);
    if (now.ok && now.code === base.code && now.version === base.version)
      return { ok: true, error: "" };
    const kept = await host.versions(base.id);
    if (!kept.ok) return { ok: false, error: kept.error };
    const previous = kept.versions.find((row) => row.version === base.version) ?? kept.versions[0];
    if (!previous) return { ok: false, error: "no earlier version was kept." };
    const result = await host.restore(base.id, previous.stamp);
    return { ok: Boolean(result.ok), error: result.error ?? "no reason given." };
  } catch (error) {
    return { ok: false, error: reasonOf(error) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Is there a tool for this already?

export type ExistingTool = {
  tool: ToolPackManifest;
  /** The matching action; null for an old single-purpose tool. */
  action: ToolActionInfo | null;
  /** 0 to 1, the router's own score. */
  score: number;
  /** It is on, so it can be used as it is. */
  on: boolean;
  /** Sure enough to answer with it instead of writing a new tool. */
  strong: boolean;
};

const MATCH_SCORE = 0.6;
/** A phrase, a keyword of several words or an outright name says which action it is on its own. */
const NAMED_SCORE = 0.87;
/** One everyday keyword ("csv") does not: most of the goal's own words must be the action's too. */
const WORDS_SHARED = 0.6;

function sharedWords(goal: string, tool: ToolPackManifest, action: ToolActionInfo | null): number {
  const asked = wordsFromGoal(goal);
  if (!asked.length) return 0;
  const said = [
    tool.name,
    ...(tool.keywords ?? []),
    action?.name.replace(/_/g, " ") ?? tool.description,
    action?.summary ?? "",
    ...(action?.keywords ?? []),
    ...(action?.phrases ?? []),
  ]
    .join(" ")
    .toLowerCase();
  // "sorts" and "sorting" both share "sort" with the catalogue's own word.
  return (
    asked.filter((word) => said.includes(word.replace(/(?:ing|es|ed|s)$/, ""))).length /
    asked.length
  );
}

/**
 * The actions already in the catalogue that do what a new tool is asked for, best first, one per action, whether they
 * are on or off. A direct create asks here first, so FRIDAY offers what exists instead of writing it a second time.
 */
export function findExisting(goal: string, tools: ToolPackManifest[], limit = 3): ExistingTool[] {
  const wanted = goal.trim();
  if (!wanted) return [];
  const best = new Map<string, ExistingTool>();
  for (const tool of candidateTools(wanted, tools)) {
    for (const entry of actionEntries(tool)) {
      const score = scoreEntry(wanted, entry);
      if (score < MATCH_SCORE) continue;
      const key = `${tool.id}#${entry.action?.name ?? ""}`;
      if ((best.get(key)?.score ?? 0) >= score) continue;
      best.set(key, {
        tool,
        action: entry.action,
        score,
        on: entry.action ? entry.action.enabled : tool.enabled,
        strong:
          score >= NAMED_SCORE ||
          (score >= 0.8 && sharedWords(wanted, tool, entry.action) >= WORDS_SHARED),
      });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
}
