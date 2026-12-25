/**
 * Writing and changing the owner's own tools: the starting templates of "New custom tool", an installed pack read back
 * into the form, a free name for a copy, and what changed between two manifests in plain words. Pure: the dialog, the
 * Code and Versions sections and the tests share it.
 */
import {
  maxTier,
  newAction,
  rawActionOf,
  slugOf,
  type CustomActionDraft,
  type CustomToolDraft,
  type Tier,
  type ToolLanguage,
  type ToolkitView,
} from "./tool-model";

const json = (value: unknown) => JSON.stringify(value, null, 2);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const params = (properties: Record<string, unknown>, required: string[] = []) =>
  json({ type: "object", properties, required, additionalProperties: false });

const act = (
  name: string,
  summary: string,
  schema: string,
  example: Record<string, unknown>,
  risk: Tier = "safe",
): CustomActionDraft => ({ name, summary, risk, params: schema, example: json(example) });

export type ToolTemplateId = "blank" | "text" | "reader" | "web" | "multi";

export interface ToolTemplate {
  id: ToolTemplateId;
  label: string;
  hint: string;
  network: boolean;
  actions: CustomActionDraft[];
  js: string;
  python: string;
}

/** The starting points of "New custom tool": each passes the sandbox test as it is. */
export const TOOL_TEMPLATES: readonly ToolTemplate[] = [
  {
    id: "blank",
    label: "Blank",
    hint: "One action that gives its text back. Replace it with your own.",
    network: false,
    actions: [{ ...newAction("run_tool"), summary: "Gives the text back" }],
    js: `// input.action names the action; the other keys are its parameters.
module.exports.run = async (input) => {
  if (input.action === "run_tool") {
    return { ok: true, value: String(input.text || "") };
  }
  return { ok: false, error: "Unknown action " + input.action };
};
`,
    python: `# input["action"] names the action; the other keys are its parameters.
def run(input):
    if input.get("action") == "run_tool":
        return {"ok": True, "value": str(input.get("text", ""))}
    return {"ok": False, "error": "Unknown action " + str(input.get("action"))}
`,
  },
  {
    id: "text",
    label: "Text transform",
    hint: "Changes the case of a text: a choice list next to a text field.",
    network: false,
    actions: [
      act(
        "transform",
        "Changes the case of a text",
        params(
          {
            text: { type: "string" },
            style: { type: "string", enum: ["upper", "lower", "title"] },
          },
          ["text", "style"],
        ),
        { text: "hello friday", style: "title" },
      ),
    ],
    js: `const styles = {
  upper: (text) => text.toUpperCase(),
  lower: (text) => text.toLowerCase(),
  title: (text) => text.toLowerCase().replace(/(^|\\s)\\S/g, (letter) => letter.toUpperCase()),
};

module.exports.run = async (input) => {
  const change = styles[input.style];
  if (input.action !== "transform" || !change) {
    return { ok: false, error: "Pick upper, lower or title." };
  }
  return { ok: true, value: change(String(input.text || "")) };
};
`,
    python: `STYLES = {"upper": str.upper, "lower": str.lower, "title": str.title}


def run(input):
    change = STYLES.get(input.get("style"))
    if input.get("action") != "transform" or change is None:
        return {"ok": False, "error": "Pick upper, lower or title."}
    return {"ok": True, "value": change(str(input.get("text", "")))}
`,
  },
  {
    id: "reader",
    label: "File reader",
    hint: "Reads the first lines of a text file and changes nothing.",
    network: false,
    actions: [
      act(
        "read_lines",
        "Reads the first lines of a text file",
        params(
          {
            path: { type: "string", description: "Full path; empty reads this tool's own code" },
            lines: { type: "integer", minimum: 1, maximum: 200 },
          },
          ["lines"],
        ),
        { lines: 5 },
      ),
    ],
    js: `const fs = require("fs");

module.exports.run = async (input) => {
  if (input.action !== "read_lines") {
    return { ok: false, error: "Unknown action " + input.action };
  }
  try {
    const lines = fs.readFileSync(input.path || __filename, "utf8").split(/\\r?\\n/);
    return { ok: true, value: lines.slice(0, input.lines || 20).join("\\n") };
  } catch (error) {
    return { ok: false, error: "The file could not be read: " + error.message };
  }
};
`,
    python: `def run(input):
    if input.get("action") != "read_lines":
        return {"ok": False, "error": "Unknown action " + str(input.get("action"))}
    try:
        with open(input.get("path") or __file__, encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except OSError as error:
        return {"ok": False, "error": "The file could not be read: " + str(error)}
    return {"ok": True, "value": "\\n".join(lines[: input.get("lines") or 20])}
`,
  },
  {
    id: "web",
    label: "Web request",
    hint: "Asks a web address for its text. It needs the network and stays off until you turn it on.",
    network: true,
    actions: [
      act(
        "fetch_text",
        "Reads the text behind a web address",
        params({ url: { type: "string" } }, ["url"]),
        { url: "https://example.com" },
        "exec",
      ),
    ],
    js: `module.exports.run = async (input) => {
  if (input.action !== "fetch_text") {
    return { ok: false, error: "Unknown action " + input.action };
  }
  if (!/^https:\\/\\//i.test(String(input.url || ""))) {
    return { ok: false, error: "Use an https address." };
  }
  try {
    const answer = await fetch(input.url, { signal: AbortSignal.timeout(15000) });
    const body = await answer.text();
    if (!answer.ok) return { ok: false, error: "The site answered " + answer.status + "." };
    return { ok: true, value: body.slice(0, 4000) };
  } catch (error) {
    return { ok: false, offline: true, error: "The site could not be reached: " + error.message };
  }
};
`,
    python: `import urllib.request


def run(input):
    if input.get("action") != "fetch_text":
        return {"ok": False, "error": "Unknown action " + str(input.get("action"))}
    url = str(input.get("url", ""))
    if not url.lower().startswith("https://"):
        return {"ok": False, "error": "Use an https address."}
    try:
        with urllib.request.urlopen(url, timeout=15) as answer:
            body = answer.read(20000).decode("utf-8", "replace")
    except OSError as error:
        return {"ok": False, "offline": True, "error": "The site could not be reached: " + str(error)}
    return {"ok": True, "value": body[:4000]}
`,
  },
  {
    id: "multi",
    label: "Several actions",
    hint: "Three small number actions in one tool, each with its own parameters.",
    network: false,
    actions: [
      act(
        "add",
        "Adds two numbers",
        params({ a: { type: "number" }, b: { type: "number" } }, ["a", "b"]),
        { a: 2, b: 3 },
      ),
      act(
        "average",
        "Averages a list of numbers",
        params({ values: { type: "array", items: { type: "number" } } }, ["values"]),
        { values: [2, 4, 9] },
      ),
      act(
        "round_to",
        "Rounds a number",
        params({ value: { type: "number" }, digits: { type: "integer", minimum: 0, maximum: 9 } }, [
          "value",
        ]),
        { value: 3.14159, digits: 2 },
      ),
    ],
    js: `// One function per action: the action's name is the key.
const actions = {
  add: ({ a, b }) => Number(a) + Number(b),
  average: ({ values }) => values.reduce((sum, n) => sum + n, 0) / values.length,
  round_to: ({ value, digits = 0 }) => Number(Number(value).toFixed(digits)),
};

module.exports.run = async (input) => {
  const action = actions[input.action];
  if (!action) return { ok: false, error: "Unknown action " + input.action };
  const value = action(input);
  if (!Number.isFinite(value)) return { ok: false, error: "Those are not numbers." };
  return { ok: true, value };
};
`,
    python: `# One function per action: the action's name is the key.
ACTIONS = {
    "add": lambda i: i["a"] + i["b"],
    "average": lambda i: sum(i["values"]) / len(i["values"]),
    "round_to": lambda i: round(i["value"], i.get("digits", 0)),
}


def run(input):
    action = ACTIONS.get(input.get("action"))
    if action is None:
        return {"ok": False, "error": "Unknown action " + str(input.get("action"))}
    try:
        return {"ok": True, "value": action(input)}
    except (KeyError, TypeError, ZeroDivisionError) as error:
        return {"ok": False, "error": "Those are not numbers: " + str(error)}
`,
  },
];

const templateOf = (id: string) => TOOL_TEMPLATES.find((t) => t.id === id) ?? TOOL_TEMPLATES[0]!;

/** A draft from a template; what the owner already typed as its name and summary stays. Pure. */
export function draftFromTemplate(
  id: string,
  language: ToolLanguage,
  keep: Pick<CustomToolDraft, "name" | "summary"> = { name: "", summary: "" },
): CustomToolDraft {
  const template = templateOf(id);
  return {
    language,
    name: keep.name,
    summary: keep.summary,
    network: template.network,
    // A Python tool is always exec: its tier cannot be read from the code.
    actions: template.actions.map((a) => ({ ...a, risk: language === "python" ? "exec" : a.risk })),
    code: language === "python" ? template.python : template.js,
  };
}

/** Whether a draft's actions and code are still a template as it came, so another one may replace it unasked. Pure. */
export const isUntouched = (draft: CustomToolDraft, templateId: string): boolean => {
  const fresh = draftFromTemplate(templateId, draft.language, draft);
  return json(fresh) === json(draft);
};

/** An installed pack as the form edits it. Pure. */
export function draftFromPack(pack: {
  name: string;
  manifest: Record<string, unknown>;
  code: string;
  language?: string | undefined;
}): CustomToolDraft {
  const { manifest } = pack;
  const raw = manifest["actions"];
  const names = Array.isArray(raw)
    ? raw.map((entry) => text(record(entry)["name"])).filter(Boolean)
    : Object.keys(record(raw));
  const actions = names.map((name): CustomActionDraft => {
    const a = rawActionOf(raw, name);
    const risk = a["risk"];
    return {
      from: name,
      name,
      summary: text(a["summary"]),
      risk: risk === "safe" || risk === "write" ? risk : "exec",
      params: json(
        a["params"] ?? {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        },
      ),
      example: a["example"] ? json(a["example"]) : "",
    };
  });
  return {
    language: pack.language === "python" ? "python" : "js",
    name: pack.name || text(manifest["name"]),
    summary: text(manifest["summary"]) || text(manifest["description"]),
    network: strings(manifest["permissions"]).includes("network"),
    actions: actions.length ? actions : [newAction("run")],
    code: pack.code,
  };
}

/** A name whose tool id is free: "Shout", then "Shout 2", "Shout 3"… Pure. */
export function nextFreeName(name: string, taken: ReadonlySet<string>): string {
  const free = (candidate: string) => !taken.has(`tools/custom/${slugOf(candidate)}`);
  const base = name.trim();
  if (free(base)) return base;
  for (let n = 2; n < 1000; n += 1) if (free(`${base} ${n}`)) return `${base} ${n}`;
  return `${base} ${taken.size + 1}`;
}

/** What differs between two versions of a tool. */
export interface PackDiff {
  addedActions: string[];
  removedActions: string[];
  raisedTiers: { action: string; from: string; to: string }[];
  newPermissions: string[];
}

const tierOfAction = (manifest: Record<string, unknown>, name: string): Tier => {
  const risk = rawActionOf(manifest["actions"], name)["risk"];
  return risk === "safe" || risk === "write" ? risk : "exec";
};
const actionNames = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((v) => (typeof v === "string" ? v : text(record(v)["name"]))).filter(Boolean)
    : Object.keys(record(value));

/** Two manifests compared: new and removed actions, raised tiers, new permissions. Pure. */
export function packDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): PackDiff {
  const old = actionNames(before["actions"]);
  const now = actionNames(after["actions"]);
  const had = new Set(strings(before["permissions"]));
  return {
    addedActions: now.filter((name) => !old.includes(name)),
    removedActions: old.filter((name) => !now.includes(name)),
    raisedTiers: now
      .filter((name) => old.includes(name))
      .map((action) => ({
        action,
        from: tierOfAction(before, action),
        to: tierOfAction(after, action),
      }))
      .filter((row) => row.from !== row.to && maxTier(row.from, row.to) === row.to),
    newPermissions: strings(after["permissions"]).filter((p) => !had.has(p)),
  };
}

/** A diff as main sends it (its lists may be missing, a raised tier may be a plain name), in plain words. Pure. */
export function diffLines(raw: unknown): string[] {
  const diff = record(raw);
  const added = actionNames(diff["addedActions"]);
  const removed = actionNames(diff["removedActions"]);
  const permissions = actionNames(diff["newPermissions"]);
  const hosts = actionNames(diff["newHosts"]);
  const raised = (Array.isArray(diff["raisedTiers"]) ? diff["raisedTiers"] : []).map((entry) => {
    if (typeof entry === "string") return `${entry} now has a higher risk and stays off.`;
    const row = record(entry);
    const name = text(row["action"]) || text(row["name"]);
    return `${name}: ${text(row["from"])} becomes ${text(row["to"])}, so it stays off until you turn it on.`;
  });
  return [
    ...(permissions.length ? [`New permission: ${permissions.join(", ")}.`] : []),
    ...(hosts.length ? [`New address it may reach: ${hosts.join(", ")}.`] : []),
    ...raised,
    ...(added.length
      ? [
          `New actions: ${added.join(", ")}. One that changes things stays off until you turn it on.`,
        ]
      : []),
    ...(removed.length ? [`Removed actions: ${removed.join(", ")}.`] : []),
  ];
}

/** What rolling back to a stored version changes in its actions. Pure. */
export function rollBackLines(
  tool: Pick<ToolkitView, "actions">,
  version: { actions: unknown },
): string[] {
  const then = actionNames(version.actions);
  if (!then.length) return [];
  const now = tool.actions.map((a) => a.name);
  const back = then.filter((name) => !now.includes(name));
  const gone = now.filter((name) => !then.includes(name));
  return [
    ...(back.length ? [`Comes back: ${back.join(", ")}.`] : []),
    ...(gone.length ? [`Goes away: ${gone.join(", ")}.`] : []),
  ];
}
