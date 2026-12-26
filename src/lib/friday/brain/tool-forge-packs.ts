/**
 * FRIDAY · the forge for skills, plugins, agents, workflows and modules (loaded on first use by tool-forge.ts)
 *
 * The same lifecycle as a tool: plan → a coder model writes the manifest and, for a kind that has one, the code → the
 * draft is checked with its own examples in a throwaway folder that is no capability → the owner is asked once → it is
 * written switched off, checked again as the installed copy, and only what is safe comes on. What each kind needs from
 * the coder stands in `KINDS`; everything else is one path. A taken name never replaces anything: a new one gets a free
 * id, and a new version of an added item (`repairOf`) keeps the old one to go back to.
 */
import { identity } from "./identity";
import { planPipeline, recordStep } from "./orchestrator";
import { autonomy } from "../self/autonomy";
import { governance, type GovAction, type GovItem } from "../self/governance";
import { learning } from "../self/learning-engine";
import kernelApi from "../kernel-api";
import { isDesktopApp } from "../desktop";
import { verifyCapability } from "../marketplace";
import { listCapabilities, maxRisk, type ToolRisk } from "../capability-trees";
import { CAPABILITY_WORDS, type CapabilityKindTree } from "./capability-words";
import {
  DESKTOP_ONLY,
  checkCapabilityDraft,
  listToolPacks,
  readToolPack,
  reasonOf,
  restoreToolPack,
  toolBridge,
  toolPackVersions,
  toolRuns,
  writeToolPack,
  type CapabilityDraftCheck,
  type ToolCallFailure,
  type ToolChangeResult,
  type ToolForgeRun,
  type ToolPackContent,
  type ToolPackManifest,
  type ToolRunRecord,
  type ToolWriteOptions,
  type ToolWriteResult,
} from "./tool-forge";
import {
  asCommonJs,
  diffLines,
  isRecord,
  looseJson,
  nextVersion,
  parseDraft,
  slugOf,
  type ToolForgeOptions,
  type ToolForgeSpec,
} from "./tool-forge-engine";
import { fenceToolOutput } from "./tool-router";
import { checkedSteps } from "./workflow-forge";
import {
  normalizeInputs,
  normalizeWorkflowSteps,
  stepsRisk,
  workflowForgeGuide,
} from "./workflow-model";

export type PackKind = Exclude<CapabilityKindTree, "tools">;
export type ForgePack = Record<string, unknown> & {
  tree: PackKind;
  id: string;
  slug: string;
  name: string;
  version: string;
  enabled: false;
};

/** Everything this forge touches outside itself; tests inject it, the app uses the desktop bridge. */
export type PackForgeHost = {
  complete?: (
    messages: { role: string; content: string }[],
    modelIds?: string[],
  ) => Promise<{ ok?: boolean; text?: string; error?: string } | null>;
  /** The draft in a throwaway folder, with its own examples. Never at a real id. */
  check?: (pack: ForgePack) => Promise<CapabilityDraftCheck>;
  write?: (pack: ForgePack, options?: ToolWriteOptions) => Promise<ToolWriteResult>;
  verifyInstalled?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  submit?: (action: GovAction) => Promise<GovItem>;
  /** What exists of this kind: ids and names in use, and whether the new one is on. */
  list?: (tree: PackKind) => Promise<{ id: string; name: string; enabled?: boolean }[]>;
  /** What an agent or a workflow may use, one line each. */
  catalog?: (goal: string, tree: PackKind) => Promise<string[]>;
  /** The toolkits the steps of a workflow are checked against. */
  tools?: () => Promise<ToolPackManifest[]>;
  read?: (id: string) => Promise<ToolPackContent | ToolCallFailure>;
  runs?: (id: string, limit: number) => Promise<ToolRunRecord[]>;
  versions?: typeof toolPackVersions;
  restore?: (id: string, stamp: string) => Promise<ToolChangeResult>;
};

type Draft = { manifest: Record<string, unknown>; code: string; python?: boolean };
type Shaped =
  | { fields: Record<string, unknown>; code?: string; name: string }
  /** `terminal`: another attempt cannot help. */
  | { error: string; terminal?: boolean };

type KindRules = {
  /** Where an owner's own item of this kind is kept. */
  segment: string;
  code: "" | "js";
  entry: string;
  guide: string[];
  example: string;
  shape(draft: Draft, goal: string): Shaped;
  /** What it will do, in plain words for the owner's yes. */
  says(pack: ForgePack): string;
  catalog?: boolean;
};

const text = (value: unknown, max = 400): string =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const texts = (value: unknown, max = 16): string[] =>
  Array.isArray(value)
    ? [...new Set(value.map((item) => text(item, 200)).filter(Boolean))].slice(0, max)
    : [];
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
/** The given keys of a draft that hold something. */
const pick = (source: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(
    keys
      .filter((key) => {
        const value = source[key];
        return (
          value !== undefined &&
          value !== null &&
          value !== "" &&
          !(Array.isArray(value) && !value.length)
        );
      })
      .map((key) => [key, source[key]]),
  );
const nameOf = (draft: Draft, goal: string): string =>
  text(draft.manifest["name"] ?? draft.manifest["title"], 60) || text(goal, 60);

const PHRASES =
  'phrases: three to six short sentences the owner would say for it, in English, Hinglish and Hindi, with inputs in braces ("{acre} acre kitna gunta hai").';

const KINDS: Record<PackKind, KindRules> = {
  skills: {
    segment: "custom",
    code: "js",
    entry: "skill.mjs",
    guide: [
      '1. ```json — the manifest: {"name", "summary", "description", "phrases": [...], "permissions": [], "params": {"type":"object","additionalProperties":false,"required":[...],"properties":{...}}, "examples": [{"input": {...}}]}.',
      "2. ```js — one ES module: `export async function run(input)`; input holds the params and `prompt`, the owner's own words. Read the values from `prompt` when a param is missing.",
      'Return {"ok": true, ...the finished answer} or {"ok": false, "error": "what is missing"}. Never repeat the request as the answer.',
      "No packages that are not built into Node. Every example must run and give ok true.",
      'A skill that is a way of working and needs no code has "instructions" (Markdown: the steps, the checks, what a good answer holds) in the manifest and no second block.',
    ],
    example: [
      "```json",
      '{"name":"Acre to gunta","summary":"Turn acres into gunta","description":"Converts land area from acre to gunta. Use it for land measures.","phrases":["{acre} acre in gunta","{acre} acre kitna gunta hai","{acre} एकड़ कितना गुंठा है"],"permissions":[],"params":{"type":"object","additionalProperties":false,"required":["acre"],"properties":{"acre":{"type":"number","minimum":0}}},"examples":[{"input":{"acre":2}}]}',
      "```",
      "```js",
      "export async function run(input) {",
      '  const acre = Number(input.acre ?? /[\\d.]+/.exec(String(input.prompt || ""))?.[0]);',
      '  if (!Number.isFinite(acre)) return { ok: false, error: "Say how many acres." };',
      "  return { ok: true, acre, gunta: acre * 40, text: `${acre} acre is ${acre * 40} gunta.` };",
      "}",
      "```",
    ].join("\n"),
    shape(draft, goal) {
      const m = draft.manifest;
      const name = nameOf(draft, goal);
      const facts = {
        ...pick(m, ["params", "aliases", "category"]),
        summary: text(m["summary"] ?? m["description"] ?? goal, 200),
        description: text(m["description"] ?? m["summary"] ?? goal, 1000),
        phrases: texts(m["phrases"] ?? m["triggers"], 8),
        permissions: texts(m["permissions"]),
        inputs: Object.keys(
          (isRecord(m["params"]) && isRecord(m["params"]["properties"])
            ? m["params"]["properties"]
            : {}) as object,
        ),
      };
      const instructions = String(m["instructions"] ?? "").trim();
      if (!draft.code && instructions)
        return instructions.length < 80
          ? { error: "the instructions are too short to work from" }
          : { name, fields: { ...facts, kind: "instructions", instructions } };
      if (!/\brun\b/.test(draft.code))
        return { error: "the coder model did not return a run() skill" };
      const examples = records(m["examples"]).slice(0, 6);
      return {
        name,
        code: asEsModule(draft.code),
        fields: { ...facts, kind: "code", examples: examples.length ? examples : [{ input: {} }] },
      };
    },
    says: (pack) =>
      pack["kind"] === "instructions"
        ? "It is a way of working FRIDAY reads when a request fits. It runs no code."
        : "It answers when a request fits its words, or when you name it.",
  },
  plugins: {
    segment: "installed",
    code: "js",
    entry: "index.cjs",
    guide: [
      '1. ```json — the manifest: {"name", "summary", "description", "api": 2, "permissions": [...], "hooks": [...], "schedule": [{"id","at":"08:00"}|{"id","everyMinutes":60}], "tools": [{"name","summary","risk":"safe"|"write"|"exec","params":{json schema},"example":{},"phrases":[]}], "commands": [{"name","label","summary","risk"}], "settings": {}, "samples": {"<hook>": {payload}}}. Leave out what is not needed; at least one hook, schedule, tool or command.',
      "hooks: on-app-start, on-app-quit, on-turn-start, on-turn-complete, on-error, on-idle, on-skill-run, on-file-change, on-away, on-return, on-tool-run.",
      "permissions: only what the code uses: notify, desk, tools, memory.owner, fs.read, fs.write, network, turn.prompt, turn.reply.",
      '2. ```js — CommonJS: `module.exports = { register(ctx) {}, "on-turn-complete": async (payload, ctx) => {...}, selfTest() { return { ok: true }; } }`. A hook gets one call for several events: payload.batch holds them, payload.count says how many.',
      'In register: ctx.tools.register(name, fn(args, ctx)) and ctx.ipc.register(command, fn). Elsewhere: ctx.settings, ctx.fs.writeFile/readFile (own data folder), ctx.friday.notify({title, body}), ctx.friday.card({level, title, text}), ctx.friday.storage.get/set, ctx.friday.desk.add({title, due}), ctx.friday.tool("tools/<cat>/<kit>#<action>", args). Each answers {ok, ...}.',
      "Never start a program, open a socket or read outside its own folder without the permission for it.",
    ],
    example: [
      "```json",
      '{"name":"Turn counter","summary":"Counts the finished turns of the day","description":"Keeps a daily count of finished turns and shows it on its card.","api":2,"permissions":[],"hooks":["on-turn-complete"],"samples":{"on-turn-complete":{"ok":true}}}',
      "```",
      "```js",
      "module.exports = {",
      "  register() {},",
      '  "on-turn-complete": async (payload, ctx) => {',
      "    const day = new Date().toISOString().slice(0, 10);",
      '    const kept = await ctx.friday.storage.get("count");',
      "    const before = kept.ok && kept.value && kept.value.day === day ? kept.value.turns : 0;",
      "    const turns = before + (payload.count || 1);",
      '    await ctx.friday.storage.set("count", { day, turns });',
      '    await ctx.friday.card({ level: "info", title: "Turns today", text: `${turns} turns today.` });',
      "    return { ok: true, turns };",
      "  },",
      "  selfTest() { return { ok: true }; },",
      "};",
      "```",
    ].join("\n"),
    shape(draft, goal) {
      const m = draft.manifest;
      if (!text(m["name"])) return { error: "the coder model did not return a name" };
      const code = draft.code ? asCommonJs(draft.code, "") : "";
      if (!/module\.exports|exports\./.test(code))
        return { error: "plugin code must be CommonJS (module.exports)" };
      const hooks = (Array.isArray(m["hooks"]) ? m["hooks"] : []).filter(
        (hook) => typeof hook === "string" || isRecord(hook),
      );
      const parts = { ...pick(m, ["schedule", "tools", "commands"]) };
      if (!hooks.length && !Object.keys(parts).length)
        return {
          error: "the plugin has no hook, schedule, tool or command, so it would never run",
        };
      return {
        name: nameOf(draft, goal),
        code,
        fields: {
          ...pick(m, ["settings", "samples", "uses", "api", "category"]),
          ...parts,
          summary: text(m["summary"] ?? m["description"] ?? goal, 200),
          description: text(m["description"] ?? goal, 1000),
          permissions: texts(m["permissions"]),
          hooks,
          selfTest: { export: "selfTest", input: {} },
        },
      };
    },
    says(pack) {
      const hooks = (pack["hooks"] as unknown[]).map((hook) =>
        String(isRecord(hook) ? hook["hook"] : hook),
      );
      const names = (key: string) =>
        records(pack[key])
          .map((row) => text(row["label"] ?? row["name"] ?? row["id"], 40))
          .join(", ");
      const permissions = texts(pack["permissions"]);
      return [
        hooks.length ? `It runs on: ${hooks.join(", ")}.` : "",
        records(pack["schedule"]).length ? "It also runs on its own schedule." : "",
        names("tools") ? `It adds: ${names("tools")}.` : "",
        names("commands") ? `Buttons: ${names("commands")}.` : "",
        permissions.length
          ? `It may use: ${permissions.join(", ")}.`
          : "It asks for no permission.",
      ]
        .filter(Boolean)
        .join(" ");
    },
  },
  agents: {
    segment: "installed",
    code: "",
    entry: "",
    catalog: true,
    guide: [
      '1. ```json — the whole agent: {"schema": 2, "name", "summary", "description", "role": "one line: who it is", "goal": "one line: what must be true when it is done", "instructions": "how it works, step by step, in plain text", "tools": ["<id>#<action>" ...], "skills": ["<id>" ...], "phrases": [...], "permissions": [], "budget": {"steps": 8, "minutes": 5, "modelCalls": 6}, "folders": {"default": "Downloads"}, "done": [{"type": "says", "text": "..."}]}.',
      "An agent has no code. It works only with the tools and skills it lists, and every id must be from the list below. Leave out what it does not need.",
      "Prefer actions that only read; an action that changes something asks the owner with the exact list.",
      'If the goal needs something that is not in the list, return only {"ok": false, "missing": ["what is missing"]}.',
    ],
    example: [
      "```json",
      '{"schema":2,"name":"Bill finder","summary":"Finds bills and lists what is due","description":"Looks through a folder for bills, reads each and lists the amount and due date.","role":"Finds and reads the owner\'s bills","goal":"Every bill in the folder is listed with its amount and due date","instructions":"1. List the PDF files of the folder. 2. Read each one. 3. Give a table: file, amount, due date. 4. Say which file could not be read.","tools":["tools/filesystem/files#list"],"skills":[],"phrases":["find my bills","bills dhundo","मेरे बिल ढूंढो"],"permissions":[],"budget":{"steps":8,"minutes":5,"modelCalls":6},"folders":{"default":"Downloads"}}',
      "```",
    ].join("\n"),
    shape(draft, goal) {
      const m = draft.manifest;
      if (m["ok"] === false) {
        const missing = texts(m["missing"] ?? m["missingSkills"]);
        return {
          terminal: true,
          error: missing.length
            ? `it needs what is not installed: ${missing.join(", ")}`
            : "the coder model says something it needs is not installed",
        };
      }
      const name = text(m["name"], 60);
      const role = text(m["role"], 300);
      const does = text(m["goal"], 400);
      const tools = texts(m["tools"], 24);
      const skills = texts(m["skills"], 24);
      if (!name || (!role && !does))
        return { error: "the agent has no name, or neither a role nor a goal" };
      if (!tools.length && !skills.length && !records(m["plan"]).length)
        return { error: "the agent lists no tool and no skill, so it could do nothing" };
      return {
        name,
        fields: {
          ...pick(m, ["plan", "done", "budget", "folders", "memory", "evals", "category"]),
          ...(tools.length || does ? { schema: 2 } : {}),
          summary: text(m["summary"] ?? m["description"] ?? goal, 200),
          description: text(m["description"] ?? goal, 1000),
          role: role || does,
          goal: does || goal,
          ...(m["instructions"] ? { instructions: String(m["instructions"]).slice(0, 6000) } : {}),
          tools,
          skills,
          workflows: texts(m["workflows"]),
          phrases: texts(m["phrases"], 8),
          permissions: texts(m["permissions"]),
        },
      };
    },
    says: (pack) =>
      `Goal: ${text(pack["goal"], 300)}. It may use only: ${[...texts(pack["tools"], 24), ...texts(pack["skills"], 24)].join(", ") || "its own steps"}. What changes something is listed to you first.`,
  },
  workflows: {
    segment: "saved",
    code: "",
    entry: "",
    catalog: true,
    guide: [
      '1. ```json — the whole workflow: {"schema": 2, "name", "summary", "description", "phrases": [...], "schedule": "on demand", "inputs": [{"name","label","type":"text|number|file|folder|date","required":true}], "steps": [{"id":"s1","label":"what this step does","kind":"tool","ref":"tools/...","action":"...","args":{...},"risk":"safe"}]}.',
      workflowForgeGuide(),
      "Use two to ten steps that do the job. ref and action come from the list below, exactly. A step that changes something has risk write or exec.",
      'schedule: "on demand", "daily 7:30", "weekdays 9am", "every monday", "every 15 minutes".',
    ],
    example: [
      "```json",
      '{"schema":2,"name":"Downloads report","summary":"Lists the downloads folder and shows it","description":"Lists the newest downloads and shows a notice.","phrases":["downloads report","downloads ki report do"],"schedule":"on demand","inputs":[],"steps":[{"id":"s1","label":"List the downloads folder","kind":"tool","ref":"tools/filesystem/files","action":"list","args":{"path":"downloads"},"risk":"safe"},{"id":"s2","label":"Show the result","kind":"notify","title":"Downloads","text":"{{steps.s1}}","risk":"safe"}]}',
      "```",
    ].join("\n"),
    shape(draft, goal) {
      const m = draft.manifest;
      const steps = records(m["steps"]);
      if (!steps.length) return { error: "the workflow has no steps" };
      if (steps.every((step) => step["kind"] === "note"))
        return { error: "every step is a note, so the workflow would do nothing" };
      return {
        name: nameOf(draft, goal),
        fields: {
          ...pick(m, ["inputs", "triggers", "onFail", "ifRunning", "notify", "category"]),
          schema: 2,
          summary: text(m["summary"] ?? m["description"] ?? goal, 200),
          description: text(m["description"] ?? goal, 1000),
          phrases: texts(m["phrases"], 8),
          permissions: texts(m["permissions"]),
          schedule: text(m["schedule"], 80) || "on demand",
          steps: steps.map((step, index) => ({
            ...step,
            id: text(step["id"], 40) || `s${index + 1}`,
            label: text(step["label"], 120) || `Step ${index + 1}`,
            kind: text(step["kind"], 20) || "note",
            ref: text(step["ref"], 200),
            risk: ["safe", "write", "exec"].includes(String(step["risk"])) ? step["risk"] : "safe",
          })),
        },
      };
    },
    says: (pack) =>
      [
        ...records(pack["steps"]).map(
          (step, index) =>
            `${index + 1}. ${text(step["label"], 120)}${step["risk"] === "safe" ? "" : " (asks first)"}`,
        ),
        pack["schedule"] === "on demand"
          ? "It runs when you ask for it."
          : `When it is on, it runs: ${text(pack["schedule"], 80)}.`,
      ].join("\n"),
  },
  modules: {
    segment: "custom",
    code: "js",
    entry: "index.cjs",
    guide: [
      '1. ```json — the manifest: {"schema": 2, "name", "title", "summary", "description", "permissions": [...], "phrases": [...], "actions": {"<name>": {"title","summary","risk":"safe"|"write"|"exec","params":{"type":"object","additionalProperties":false,"required":[],"properties":{...}},"example":{...}}}, "views": [{"id":"form","type":"form","action":"<name>"},{"id":"rows","type":"table","title":"...","action":"<name>","source":"rows","columns":[{"key":"...","label":"..."}]}]}.',
      "A param for a path has format file or folder. permissions: fs.read, fs.write, network, only what is used.",
      "2. ```js — CommonJS: `module.exports = { <name>: async (tools, args) => ({ ok: true, ... }), self_test: async () => ({ ok: true }) }`, one function per action with the action's name. args holds its params. Read a file with tools.readText(path); keep records with tools.data. No packages that are not built into Node.",
      'Only when the goal asks for Python: a ```python block instead, `def <name>(tools, <params>): return {"ok": True, ...}` and `def self_test(): return {"ok": True}`.',
      "Every example must run and give ok true.",
    ],
    example: [
      "```json",
      '{"schema":2,"name":"word-count","title":"Word count","summary":"Counts the words of a text","description":"Counts words and shows the most used ones.","permissions":[],"phrases":["count the words of {text}","{text} ke shabd gino"],"actions":{"count":{"title":"Count","summary":"Count the words","risk":"safe","params":{"type":"object","additionalProperties":false,"required":["text"],"properties":{"text":{"type":"string","format":"multiline"}}},"example":{"text":"one two two"}}},"views":[{"id":"form","type":"form","title":"Text","action":"count"},{"id":"rows","type":"table","title":"Most used","action":"count","source":"rows","columns":[{"key":"word","label":"Word"},{"key":"times","label":"Times"}]}]}',
      "```",
      "```js",
      "module.exports = {",
      "  count: async (tools, args) => {",
      '    const words = String(args.text || "").toLowerCase().split(/\\s+/).filter(Boolean);',
      "    const times = {};",
      "    for (const word of words) times[word] = (times[word] || 0) + 1;",
      "    const rows = Object.entries(times)",
      "      .map(([word, n]) => ({ word, times: n }))",
      "      .sort((a, b) => b.times - a.times)",
      "      .slice(0, 20);",
      "    return { ok: true, words: words.length, rows };",
      "  },",
      "  self_test: async () => ({ ok: true }),",
      "};",
      "```",
    ].join("\n"),
    shape(draft, goal) {
      const m = draft.manifest;
      const name = nameOf(draft, goal);
      if (!text(m["name"])) return { error: "the coder model did not return a name" };
      const code = draft.python || !draft.code ? draft.code : asCommonJs(draft.code, "");
      const actions = isRecord(m["actions"]) ? m["actions"] : null;
      const wanted = actions
        ? Object.entries(actions).map(([key, value]) =>
            text(isRecord(value) ? (value["function"] ?? key) : key, 60),
          )
        : ["run"];
      const defined = (fn: string) => {
        const name = fn.replace(/\W/g, "");
        return draft.python
          ? new RegExp(`\\bdef\\s+${name}\\s*\\(`).test(code)
          : new RegExp(`\\b${name}\\b`).test(code) && /module\.exports|exports\./.test(code);
      };
      const missing = wanted.filter((fn) => !defined(fn));
      if (missing.length && !defined("run"))
        return { error: `module code must define ${missing.map((fn) => `${fn}()`).join(" and ")}` };
      return {
        name: text(m["title"], 60) || name,
        code,
        fields: {
          ...pick(m, [
            "ui",
            "data",
            "views",
            "icon",
            "keywords",
            "actions",
            "params",
            "example",
            "category",
          ]),
          ...(actions ? { schema: 2 } : {}),
          title: text(m["title"], 60) || name,
          summary: text(m["summary"] ?? m["description"] ?? goal, 200),
          description: text(m["description"] ?? goal, 1000),
          phrases: texts(m["phrases"], 8),
          permissions: texts(m["permissions"]),
          ...(draft.python ? { entry: "main.py" } : {}),
          ...(/\bself_test\b/.test(code) ? { selfTest: { export: "self_test", input: {} } } : {}),
        },
      };
    },
    says(pack) {
      const actions = isRecord(pack["actions"]) ? Object.values(pack["actions"]) : [];
      const permissions = texts(pack["permissions"]);
      return [
        actions.length
          ? `It can: ${actions.map((a) => text(isRecord(a) ? (a["title"] ?? a["summary"]) : a, 60)).join(", ")}.`
          : "",
        permissions.length
          ? `It may use: ${permissions.join(", ")}.`
          : "It asks for no permission.",
      ]
        .filter(Boolean)
        .join(" ");
    },
  },
};

/** CommonJS a model wrote for a skill, as the ES module a skill is. */
function asEsModule(code: string): string {
  const out = code
    .replace(
      /^\s*(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*(["'])([^"']+)\2\s*\)\s*;?/gm,
      (_all, names: string, _quote: string, from: string) =>
        `import ${names.replace(/:\s*/g, " as ")} from "${from}";`,
    )
    .replace(/^\s*module\.exports\s*=\s*\{?\s*run\s*,?\s*\}?\s*;?\s*$/gm, "")
    .replace(/^\s*(?:module\.)?exports\.run\s*=\s*run\s*;?\s*$/gm, "");
  if (/\bexport\b[^\n]*\brun\b/.test(out) || /export\s+default/.test(out)) return out.trim();
  const declared = out.replace(/^(\s*)((?:async\s+)?function\s+run\b)/m, "$1export $2");
  return (declared === out ? `${out.trim()}\nexport { run };` : declared).trim();
}

function prompt(
  tree: PackKind,
  goal: string,
  lines: string[],
  base: PackBase | null,
  previous: { error?: string | undefined; draft?: string | undefined },
): string {
  const rules = KINDS[tree];
  const { one, a } = CAPABILITY_WORDS[tree];
  return [
    identity.compile(),
    "",
    base
      ? `You are changing one of your own ${one}s. Return the whole ${one} again, not only the changed part.`
      : `You are writing ${a} of your own.`,
    `Return ${rules.code ? "exactly two fenced blocks" : "exactly one fenced block"} and nothing else.`,
    ...rules.guide,
    PHRASES,
    "",
    ...(base ? [] : ["A correct answer looks like this:", rules.example, ""]),
    `Goal: ${goal}`,
    base
      ? `Keep its name, every input, action and step the goal does not speak about. Change only what the goal needs.`
      : "",
    base
      ? `\nThe current manifest:\n${fenceToolOutput(base.name, JSON.stringify(base.manifest))}`
      : "",
    base?.code ? `\nThe current code:\n${fenceToolOutput(base.name, base.code)}` : "",
    base?.errors.length
      ? `\nThe errors its last runs gave:\n${fenceToolOutput(base.name, base.errors.join("\n"))}`
      : "",
    lines.length
      ? `\nWhat it may use:\n${fenceToolOutput("installed", lines.join("\n"))}`
      : rules.catalog
        ? "\nNothing is installed that it could use."
        : "",
    previous.error && previous.draft
      ? `\nYour previous attempt:\n${fenceToolOutput("draft", previous.draft)}`
      : "",
    previous.error
      ? `\nThe previous attempt failed with:\n${fenceToolOutput("draft", previous.error)}\nFix it and return everything again.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The two parts of an answer; one JSON object that stands alone, with the code in it or without, reads too. */
function readAnswer(
  answer: string,
  language: "js" | "python",
): { code: string; manifest: unknown } {
  const parsed = parseDraft(answer, language);
  if (isRecord(parsed.manifest)) return parsed;
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  const whole = start >= 0 && end > start ? looseJson(answer.slice(start, end + 1)) : null;
  if (!isRecord(whole)) return parsed;
  return { manifest: whole, code: typeof whole["code"] === "string" ? whole["code"].trim() : "" };
}

type PackBase = {
  id: string;
  slug: string;
  segment: string;
  name: string;
  version: string;
  manifest: Record<string, unknown>;
  code: string;
  files: { path: string; content: string }[];
  errors: string[];
};

/** Marks FRIDAY writes herself; a new version starts without them. */
const OWN_MARKS = [
  "enabled",
  "verification",
  "configured",
  "source",
  "provenance",
  "installedAt",
  "updatedAt",
  "sha256",
];
const MANIFEST_FILES = /^(?:tool|skill|plugin|agent|workflow|module|manifest)\.json$|^\.friday/i;
const MAX_CODE = 40_000;

async function loadBase(id: string, host: ReadyHost): Promise<PackBase | { error: string }> {
  const read = await host.read(id);
  if (!read.ok) return { error: read.error || "It could not be read." };
  const name = read.name || id;
  if (!read.editable || read.origin === "app")
    return {
      error: `${name} comes with FRIDAY, so it is not changed. Make a copy and change that.`,
    };
  if ((read.code ?? "").length > MAX_CODE)
    return { error: `${name} is too long for me to rewrite safely. Edit it yourself.` };
  const entry = String(read.manifest["entry"] || "");
  const helpers = (read.files ?? []).filter(
    (file) => !MANIFEST_FILES.test(file.path) && file.path !== entry && file.text !== read.code,
  );
  const unread = helpers.find((file) => typeof file.text !== "string");
  if (unread)
    return {
      error: `${name} brings a file I cannot carry over (${unread.path}). Change it in its folder instead.`,
    };
  const errors: string[] = [];
  if (read.verification?.error) errors.push(`test: ${read.verification.error}`);
  for (const run of await host.runs(id, 50).catch(() => [] as ToolRunRecord[]))
    if (!run.ok && run.error) errors.push(run.error);
  const parts = read.id.split("/");
  return {
    id: read.id,
    slug: parts[parts.length - 1]!,
    segment: parts.length > 2 ? parts[1]! : "custom",
    name,
    version: read.version || "1.0.0",
    manifest: Object.fromEntries(
      Object.entries(read.manifest).filter(([key]) => !OWN_MARKS.includes(key)),
    ),
    code: read.code ?? "",
    files: helpers.map((file) => ({ path: file.path, content: file.text ?? "" })),
    errors: [...new Set(errors)].slice(0, 6).map((line) => line.slice(0, 400)),
  };
}

type ReadyHost = Required<PackForgeHost>;

function readyHost(injected: PackForgeHost): ReadyHost {
  return {
    complete:
      injected.complete ??
      ((messages, modelIds) => kernelApi.chat.complete(messages as never, modelIds ?? [])),
    check: injected.check ?? ((pack) => checkCapabilityDraft(pack.tree, pack)),
    write: injected.write ?? writeToolPack,
    submit: injected.submit ?? ((action) => governance.submit(action)),
    verifyInstalled:
      injected.verifyInstalled ??
      (injected.write
        ? async () => ({ ok: true })
        : async (id) => {
            const result = await verifyCapability(id);
            return {
              ok: Boolean(result?.ok),
              ...(result?.error ? { error: String(result.error) } : {}),
            };
          }),
    list:
      injected.list ??
      (async (tree) =>
        ((await listCapabilities())?.items ?? []).filter((item) => item.tree === tree)),
    tools: injected.tools ?? listToolPacks,
    catalog: injected.catalog ?? catalogLines,
    read: injected.read ?? readToolPack,
    runs: injected.runs ?? toolRuns,
    versions: injected.versions ?? toolPackVersions,
    restore: injected.restore ?? restoreToolPack,
  };
}

/** What an agent or a workflow may use: the closest tool actions, then the skills and modules that are on. */
async function catalogLines(goal: string, tree: PackKind): Promise<string[]> {
  const [{ toolCatalogLines }, tools, index] = await Promise.all([
    import("./workflow-tools"),
    listToolPacks().catch(() => [] as ToolPackManifest[]),
    listCapabilities().catch(() => null),
  ]);
  const wanted = new Set(goal.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const others = (index?.items ?? [])
    .filter(
      (item) =>
        item.enabled &&
        (item.tree === "skills" ||
          item.tree === "modules" ||
          (tree === "workflows" && item.tree === "agents")),
    )
    .map((item) => {
      const said = `${item.name} ${item.summary} ${item.description}`.toLowerCase();
      return { item, fits: [...wanted].filter((word) => said.includes(word)).length };
    })
    .filter((row) => row.fits > 0)
    .sort((a, b) => b.fits - a.fits)
    .slice(0, 24);
  return [
    ...toolCatalogLines(goal, tools),
    ...others.map(
      ({ item }) =>
        `${item.id} (${CAPABILITY_WORDS[item.tree as CapabilityKindTree]?.one ?? item.tree}): ${text(item.summary || item.description || item.name, 120)}`,
    ),
  ];
}

const tierOf = (value: unknown): ToolRisk =>
  value === "write" || value === "exec" ? value : "safe";

/** `wanted`, or `wanted-2`, `-3`… when an item already ends in it. */
function free(wanted: string, taken: Iterable<string>, join = "-"): string {
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  if (!used.has(wanted.toLowerCase())) return wanted;
  let count = 2;
  while (used.has(`${wanted}${join}${count}`.toLowerCase())) count += 1;
  return `${wanted}${join}${count}`;
}

/** Answers that passed their check in this session, by the exact order. */
const passed = new Map<string, string>();
export const forgetForgeAnswers = (): void => passed.clear();

/** The work of one run (`forgeTool` with a kind): `run` is filled as it goes, `update` shows each step. */
export async function buildPack(
  run: ToolForgeRun,
  spec: ToolForgeSpec,
  options: ToolForgeOptions,
  update: () => void,
): Promise<void> {
  const tree = spec.tree as PackKind;
  const rules = KINDS[tree];
  const { one, page } = CAPABILITY_WORDS[tree];
  const step = (line: string, ok = true) => {
    run.log.push({ at: Date.now(), text: line, ok });
    update();
  };
  const learn = (success: boolean, detail: string, verified = false) =>
    learning.evaluate({
      taskId: run.id,
      kind: `${one}-forge`,
      title: run.goal,
      success,
      verified,
      ms: 0,
      detail,
    });
  const refuse = (error: string) => {
    run.stage = "failed";
    run.error = error;
    step(error, false);
  };
  const fail = (error: string) => {
    refuse(error);
    learn(false, error);
  };
  const injected = (options.host ?? {}) as PackForgeHost;
  const host = readyHost(injected);
  if (!run.goal && !spec.repairOf) return refuse(`Say what the new ${one} should do.`);
  if (
    !(injected.write && injected.check) &&
    (!isDesktopApp() || !toolBridge()?.writeToolPack || !toolBridge()?.verifyToolPack)
  )
    return refuse(DESKTOP_ONLY);
  const halted = () => autonomy.getSnapshot().halted;
  const STOPPED = "Stopped, because Stop everything is on. Nothing was installed.";

  let base: PackBase | null = null;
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

  run.pipeline = planPipeline({ prompt: task, needsCode: true });
  step(`Planned with ${run.pipeline.steps.map((s) => `${s.role}:${s.modelLabel}`).join(", ")}`);
  const coder = run.pipeline.steps.find((s) => s.role === "coder") ?? run.pipeline.steps[0];
  const lines = rules.catalog ? await host.catalog(task, tree).catch(() => [] as string[]) : [];
  const existing = await host.list(tree).catch(() => []);

  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  let lastError: string | undefined;
  let lastDraft: string | undefined;
  let pack: ForgePack | null = null;
  let risk: ToolRisk = tierOf(spec.risk ?? options.risk);

  for (let attempt = 1; attempt <= maxAttempts && !pack; attempt += 1) {
    if (halted()) return refuse(STOPPED);
    run.attempts = attempt;
    run.stage = "writing";
    step(`Writing the ${base ? "new version" : one} (attempt ${attempt})`);
    const started = Date.now();
    const note = (ok: boolean, error?: string) =>
      recordStep({
        taskId: run.id,
        role: "coder",
        modelId: coder?.modelId ?? null,
        ok,
        ms: Date.now() - started,
        ...(error ? { error } : {}),
      });
    const again = (error: string) => {
      lastError = error.slice(-1200);
      step(`Attempt ${attempt} did not work: ${lastError.split("\n").slice(-1)[0]}`, false);
      note(false, lastError);
      return attempt === maxAttempts;
    };
    let answer: { ok?: boolean; text?: string; error?: string } | null;
    // The very same order, answered and passed before, is not sent to a model again. Close is not the same: "acre to
    // gunta" is not "gunta to acre".
    const order = `${tree}: ${task}`;
    const known = attempt === 1 && !base ? passed.get(order) : undefined;
    try {
      if (known) answer = { ok: true, text: known };
      else
        answer = await host.complete(
          [
            {
              role: "user",
              content: prompt(tree, task, lines, base, { error: lastError, draft: lastDraft }),
            },
          ],
          coder?.modelId ? [coder.modelId] : [],
        );
    } catch (error) {
      answer = { ok: false, error: reasonOf(error) };
    }
    if (halted()) return refuse(STOPPED);
    if (!answer?.ok || !String(answer.text ?? "").trim()) {
      if (again(answer?.error || "the coder model did not answer")) return fail(lastError!);
      continue;
    }
    lastDraft = String(answer.text).slice(0, 24_000);
    // A module may be Python; a new version stays in the language it has.
    const python =
      tree === "modules" &&
      (base
        ? /\.py$/i.test(String(base.manifest["entry"] ?? ""))
        : /\bdef\s+\w+\s*\(/.test(lastDraft) && !/module\.exports/.test(lastDraft));
    const parsed = readAnswer(lastDraft, python ? "python" : "js");
    const manifest = isRecord(parsed.manifest)
      ? { ...parsed.manifest }
      : base
        ? { ...base.manifest }
        : null;
    if (!manifest) {
      if (again("there was no readable ```json manifest")) return fail(lastError!);
      continue;
    }
    delete manifest["code"];
    const shaped = rules.shape(
      {
        manifest: base ? { ...base.manifest, ...manifest } : manifest,
        code: rules.code ? parsed.code || base?.code || "" : "",
        python,
      },
      goal,
    );
    if ("error" in shaped) {
      if (again(shaped.error) || shaped.terminal) return fail(shaped.error);
      continue;
    }
    if (tree === "workflows") {
      // A step that changes something is never shown to him as one that only reads, whatever the coder wrote.
      const fields = shaped.fields;
      const steps = await checkedSteps(
        normalizeWorkflowSteps(fields["steps"]),
        await host.tools().catch(() => [] as ToolPackManifest[]),
        { inputs: normalizeInputs(fields["inputs"]) },
      );
      const wrong = [...steps.unknown, ...steps.problems];
      if (wrong.length) {
        if (again(wrong.join("\n"))) return fail(lastError!);
        continue;
      }
      fields["steps"] = steps.steps;
      fields["risk"] = stepsRisk(steps.steps);
    }
    const wanted =
      slugOf(spec.id ?? options.id ?? "") ||
      slugOf(text(manifest["slug"], 60) || shaped.name) ||
      `${one}-${Date.now().toString(36)}`;
    const slug =
      base?.slug ??
      free(
        wanted,
        existing.map((item) => item.id.split("/").pop() ?? ""),
      );
    const draft: ForgePack = {
      ...(base ? base.manifest : {}),
      ...shaped.fields,
      tree,
      segment: base?.segment ?? rules.segment,
      id: slug,
      slug,
      name:
        base?.name ??
        free(
          shaped.name,
          existing.map((item) => item.name),
          " ",
        ),
      category: text(
        spec.category ??
          options.category ??
          base?.manifest["category"] ??
          shaped.fields["category"] ??
          "custom",
        40,
      ),
      version: base ? nextVersion(base.version) : "1.0.0",
      author: "friday",
      provenance: "forge",
      risk: maxRisk(risk, tierOf(shaped.fields["risk"])),
      ...(rules.code && shaped.code
        ? {
            entry: text(base?.manifest["entry"] ?? shaped.fields["entry"], 120) || rules.entry,
            code: shaped.code,
          }
        : {}),
      ...(base?.files.length ? { files: base.files } : {}),
      enabled: false,
    };
    run.draft = {
      code: shaped.code ?? JSON.stringify(shaped.fields, null, 2),
      manifest: null,
      pack: draft,
    };
    run.stage = "verifying";
    step("Verifying in the sandbox (a throwaway folder, with its own examples)");
    const checked = await host
      .check(draft)
      .catch((error: unknown): CapabilityDraftCheck => ({ ok: false, error: reasonOf(error) }));
    if (!checked?.ok) {
      const why =
        checked?.error ||
        checked?.checks
          ?.filter((row) => !row.ok)
          .map((row) => `${row.name}: ${row.detail ?? "failed"}`)
          .join("\n") ||
        checked?.output ||
        "sandbox run failed";
      if (again(why)) return fail(lastError!);
      continue;
    }
    risk = maxRisk(tierOf(draft["risk"]), tierOf(checked.derivedRisk ?? checked.risk));
    draft["risk"] = risk;
    note(true);
    step(`Sandbox run passed${checked.ms ? ` in ${checked.ms}ms` : ""}`);
    pack = draft;
    if (!base) {
      passed.set(order, lastDraft);
      if (passed.size > 20) passed.delete(passed.keys().next().value!);
    }
  }
  if (halted()) return refuse(STOPPED);
  if (!pack) return fail(lastError ?? `no ${one} was written`);
  const ready = pack;
  run.risk = risk;
  if (base) {
    const before = rules.code ? base.code : JSON.stringify(base.manifest, null, 1);
    const after = rules.code
      ? String(ready["code"] ?? base.code)
      : JSON.stringify(
          Object.fromEntries(Object.keys(base.manifest).map((key) => [key, ready[key]])),
          null,
          1,
        );
    const { removed, added } = diffLines(before, after);
    run.diff = {
      addedActions: [],
      raisedTiers: [],
      newPermissions: texts(ready["permissions"]).filter(
        (permission) => !texts(base!.manifest["permissions"]).includes(permission),
      ),
      linesAdded: added.length,
      linesRemoved: removed.length,
      lines: [
        ...removed.slice(0, 6).map((line) => `- ${line.trim()}`),
        ...added.slice(0, 6).map((line) => `+ ${line.trim()}`),
      ].map((line) => line.slice(0, 160)),
    };
  }

  run.stage = "installing";
  run.awaitingApproval = true;
  step("Waiting for your approval before installing");
  const holder: { result: ToolWriteResult | null; stale?: string } = { result: null };
  const install = async (): Promise<{ ok: boolean; detail: string }> => {
    if (halted()) {
      holder.stale = STOPPED;
      return { ok: false, detail: STOPPED };
    }
    if (base) {
      // The yes was given for this version and no other.
      const now = await host.read(base.id);
      if (!now.ok) holder.stale = now.error || `${base.name} is gone.`;
      else if (now.version !== base.version || (now.code ?? "") !== base.code)
        holder.stale = `${base.name} changed while this waited for you, so nothing was replaced. Ask again.`;
      if (holder.stale) return { ok: false, detail: holder.stale };
    }
    holder.result = base
      ? await host.write(ready, { replace: true, reason: change || goal })
      : await host.write(ready);
    if (!base && holder.result?.exists) {
      // Someone took the id while this waited: a new item never replaces another one.
      const slug =
        holder.result.suggestedId?.split("/").pop() || free(ready.slug, [ready.slug, ready.id]);
      ready.id = slug;
      ready.slug = slug;
      holder.result = await host.write(ready);
    }
    if (!holder.result?.ok) return { ok: false, detail: holder.result?.error ?? "write failed" };
    return { ok: true, detail: `installed ${holder.result.id || ready.id}` };
  };
  const switches =
    tree === "workflows"
      ? "It is tested again after it is installed, and it runs by itself only after you switch it on."
      : `It is written switched off and tested again. ${risk === "safe" ? "It comes on when that test passes." : "Because it can change something, it stays off until you switch it on."}`;
  const decision = await host.submit({
    kind: "install",
    title: `${base ? `Update ${one}` : `New ${one}`} — ${ready.name}`,
    rationale: [
      base
        ? `Replaces your ${base.name} (${base.version}) with version ${ready.version}. The old version is kept, so you can go back.`
        : `${text(ready["summary"], 200).replace(/[.\s]+$/, "")}. Its own examples passed in the sandbox.`,
      rules.says(ready),
      run.diff
        ? [
            run.diff.newPermissions.length
              ? `New permissions: ${run.diff.newPermissions.join(", ")}.`
              : "",
            `${run.diff.linesAdded} line(s) added, ${run.diff.linesRemoved} removed.`,
            ...run.diff.lines,
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      switches,
    ]
      .filter(Boolean)
      .join("\n"),
    risk: risk === "exec" ? "risky" : "review",
    evidence: [
      `forge:${run.id}`,
      `${one}:${ready.id}`,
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
        : `You did not approve this ${one}, so nothing was installed.`,
    );
  const written = holder.result;
  if (!written?.ok)
    return refuse(written?.error || holder.stale || decision.error || `could not write the ${one}`);

  run.toolId = written.id ?? `${tree}/${ready["segment"]}/${ready.id}`;
  step(`Installed as ${run.toolId}; testing the installed copy`);
  const test = await host
    .verifyInstalled(run.toolId)
    .catch((error: unknown) => ({ ok: false, error: reasonOf(error) }));
  if (!test.ok) {
    const why = test.error ?? "no reason given";
    step(`The installed copy failed its test: ${why}`, false);
    if (base) {
      const back = await putBack(base, host);
      return fail(
        back.ok
          ? `The new version of ${base.name} failed its test on this PC (${why}), so version ${base.version} is back.`
          : `The new version of ${base.name} failed its test on this PC (${why}) and version ${base.version} could not be put back: ${back.error}. It is off.`,
      );
    }
  }
  const now = (await host.list(tree).catch(() => [])).find((item) => item.id === run.toolId);
  const on = Boolean(test.ok && now?.enabled);
  run.enabledActions = on ? [one] : [];
  run.waitingActions = on ? [] : [one];
  if (base)
    run.replaced = {
      id: base.id,
      name: base.name,
      from: base.version,
      to: written.version || ready.version,
    };
  const turnOn = `say "turn on the ${ready.name} ${one}"`;
  run.summary = [
    base ? `${ready.name} is updated to ${run.replaced!.to}.` : `${ready.name} is installed.`,
    !test.ok
      ? `It failed its test on this PC, so it stays off: ${text(test.error, 200) || "no reason given"}.`
      : on
        ? tree === "plugins"
          ? "It is on."
          : `It is on: say "run the ${ready.name} ${one}", or just ask for what it does.`
        : tree === "workflows"
          ? `Say "run the ${ready.name} ${one}" to run it; to let it run by itself, ${turnOn}.`
          : `It is off: ${turnOn}, or switch it on on the ${page}.`,
  ].join(" ");
  run.stage = "done";
  step(run.summary);
  learn(true, run.toolId, test.ok);
}

async function putBack(base: PackBase, host: ReadyHost): Promise<{ ok: boolean; error: string }> {
  try {
    const now = await host.read(base.id);
    if (now.ok && now.version === base.version) return { ok: true, error: "" };
    const kept = await host.versions(base.id);
    if (!kept.ok) return { ok: false, error: kept.error };
    const previous = kept.versions.find((row) => row.version === base.version) ?? kept.versions[0];
    if (!previous) return { ok: false, error: "no earlier version was kept" };
    const result = await host.restore(base.id, previous.stamp);
    return { ok: Boolean(result.ok), error: result.error ?? "no reason given" };
  } catch (error) {
    return { ok: false, error: reasonOf(error) };
  }
}
