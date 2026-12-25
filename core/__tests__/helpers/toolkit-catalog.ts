// The shipped toolkit catalogue (tools/<category>/<toolkit>/tool.json, manifest v2) read the way the
// runtime reads it: toolkits, their actions, the legacy-id aliases, a strict parameter check and the
// kernel's RISK table. Shared by tools-catalog, stubbed-tools and capability-id-uniqueness.
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(__dirname, "../../..");
export const TOOLS = path.join(ROOT, "tools");

export type Risk = "safe" | "write" | "exec";
export type Schema = {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  default?: unknown;
  description?: string;
};
export type ToolAction = {
  summary: string;
  risk: Risk;
  default: "on" | "ask" | "off";
  sensitive: boolean;
  keywords: string[];
  kernelTool: string | null;
  mirrors: string[];
  params: Schema;
  example: Record<string, unknown>;
  approvalPrompt: string | null;
};
export type AliasTarget = string | { action: string; preset?: Record<string, unknown> };
export type ToolAlias = {
  action?: string;
  preset?: Record<string, unknown>;
  /** One input picks the action (that input is then dropped); `default` answers when it is absent. */
  presetByInput?: { key: string; map: Record<string, AliasTarget>; default?: string };
};
export type ToolkitManifest = {
  schema: number;
  name: string;
  version: string;
  category: string;
  summary: string;
  description: string;
  entry: string;
  enabled: boolean;
  permissions: string[];
  risk: Risk;
  keywords: string[];
  inputs: string[];
  approvalPrompt: string;
  actions: Record<string, ToolAction>;
  aliases: Record<string, ToolAlias>;
};
export type Toolkit = { id: string; dir: string; manifest: ToolkitManifest };

/** Keys the desktop injects after validation; they never appear in `params`. */
export const RUNTIME_KEYS = ["root", "probe", "previous", "prompt"];
export const RISK_RANK: Record<Risk, number> = { safe: 0, write: 1, exec: 2 };

/** Every tool.json under tools/, except the owner's tools/custom. */
export function loadToolkits(): Toolkit[] {
  const out: Toolkit[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          entry.name === "node_modules" ||
          entry.name === "lib" ||
          full === path.join(TOOLS, "custom")
        )
          continue;
        walk(full);
      } else if (entry.name === "tool.json") {
        const rel = path.relative(TOOLS, dir).replace(/\\/g, "/");
        out.push({ id: `tools/${rel}`, dir, manifest: JSON.parse(fs.readFileSync(full, "utf8")) });
      }
    }
  };
  walk(TOOLS);
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The kernel's RISK table (kernel/tools.py), read from the source. */
export function kernelRisk(): Record<string, Risk> {
  const source = fs.readFileSync(path.join(ROOT, "kernel", "tools.py"), "utf8");
  const body = /^RISK = \{([\s\S]*?)^\}/m.exec(source)?.[1] ?? "";
  const out: Record<string, Risk> = {};
  for (const match of body.matchAll(/^\s*"([a-z_.]+)":\s*"(safe|write|exec)"/gm)) {
    out[match[1]!] = match[2] as Risk;
  }
  return out;
}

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

/** Problems with a params schema: strict top level, known keywords only, required keys declared. */
export function schemaProblems(schema: Schema, where = "params", top = true): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.has(key)) problems.push(`${where}: keyword ${key} is not allowed`);
  }
  if (key(schema, "additionalProperties") && !top)
    problems.push(`${where}: additionalProperties only at the top`);
  if (top) {
    if (schema.type !== "object") problems.push(`${where}: type must be object`);
    if (schema.additionalProperties !== false)
      problems.push(`${where}: additionalProperties must be false`);
    if (!Array.isArray(schema.required)) problems.push(`${where}: required must be listed`);
    for (const name of schema.required ?? []) {
      if (!schema.properties?.[name]) problems.push(`${where}: required ${name} is not a property`);
    }
  }
  if (!schema.type && !schema.enum) problems.push(`${where}: no type`);
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    problems.push(...schemaProblems(child, `${where}.${name}`, false));
  }
  if (schema.items) problems.push(...schemaProblems(schema.items, `${where}[]`, false));
  return problems;
}

function key(schema: Schema, name: keyof Schema): boolean {
  return Object.prototype.hasOwnProperty.call(schema, name);
}

/** The strict argument check the runtime applies (no dependency): an empty list means valid. */
export function validateArgs(schema: Schema, value: unknown, where = "args"): string[] {
  const errors: string[] = [];
  const type = schema.type;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return [`${where} must be an object`];
    const record = value as Record<string, unknown>;
    for (const name of schema.required ?? []) {
      if (record[name] === undefined) errors.push(`${where}.${name} is required`);
    }
    for (const [name, item] of Object.entries(record)) {
      const child = schema.properties?.[name];
      if (!child) {
        if (schema.additionalProperties === false)
          errors.push(`${where}.${name} is not a parameter`);
        continue;
      }
      if (item !== undefined) errors.push(...validateArgs(child, item, `${where}.${name}`));
    }
    return errors;
  }
  if (type === "array") {
    if (!Array.isArray(value)) return [`${where} must be an array`];
    value.forEach((item, index) => {
      if (schema.items) errors.push(...validateArgs(schema.items, item, `${where}[${index}]`));
    });
    return errors;
  }
  if (type === "string" && typeof value !== "string") return [`${where} must be a string`];
  if (type === "integer" && !Number.isInteger(value)) return [`${where} must be an integer`];
  if (type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
    return [`${where} must be a number`];
  if (type === "boolean" && typeof value !== "boolean") return [`${where} must be true or false`];
  if (schema.enum && !schema.enum.includes(value))
    errors.push(`${where} must be one of ${schema.enum.join(", ")}`);
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum)
      errors.push(`${where} is below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum)
      errors.push(`${where} is above ${schema.maximum}`);
  }
  if (typeof value === "string" && schema.maxLength != null && value.length > schema.maxLength)
    errors.push(`${where} is longer than ${schema.maxLength}`);
  return errors;
}

/**
 * A legacy id's call, as the runtime resolves it: a fixed `action`, or `presetByInput` choosing it from one input
 * (which is then dropped) with its own preset; the alias `preset` sits under the caller's input.
 */
export function applyAlias(
  alias: ToolAlias,
  input: Record<string, unknown>,
): { action: string; input: Record<string, unknown> } {
  const rest: Record<string, unknown> = { ...input };
  let action = alias.action ?? "";
  let preset: Record<string, unknown> = { ...(alias.preset ?? {}) };
  if (!action && alias.presetByInput) {
    const { key: by, map } = alias.presetByInput;
    const hit = Object.prototype.hasOwnProperty.call(map, String(rest[by] ?? ""))
      ? map[String(rest[by])]
      : undefined;
    const target = hit ?? alias.presetByInput.default ?? "";
    action = typeof target === "string" ? target : target.action;
    if (typeof target !== "string") preset = { ...preset, ...(target.preset ?? {}) };
    delete rest[by];
  } else if (rest["action"] === action) delete rest["action"];
  return { action, input: { ...preset, ...rest } };
}

/** Every action name an alias can land on. */
export function aliasTargets(
  alias: ToolAlias,
): { action: string; preset: Record<string, unknown> }[] {
  const out = alias.action ? [{ action: alias.action, preset: alias.preset ?? {} }] : [];
  if (alias.presetByInput) {
    for (const target of Object.values(alias.presetByInput.map)) {
      out.push(
        typeof target === "string"
          ? { action: target, preset: alias.preset ?? {} }
          : {
              action: target.action,
              preset: { ...(alias.preset ?? {}), ...(target.preset ?? {}) },
            },
      );
    }
    if (alias.presetByInput.default)
      out.push({ action: alias.presetByInput.default, preset: alias.preset ?? {} });
  }
  return out;
}

/** The caller's input without the keys the desktop injects. */
export function withoutRuntimeKeys(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([name]) => !RUNTIME_KEYS.includes(name)));
}

/** Every id the 178 single-purpose packs had before they were consolidated into toolkits. */
export const LEGACY_IDS = [
  "tools/applications/app-close",
  "tools/applications/app-focus",
  "tools/applications/app-launch",
  "tools/applications/which-app",
  "tools/automation/clipboard-read",
  "tools/automation/clipboard-write",
  "tools/automation/env-get",
  "tools/automation/file-organizer",
  "tools/automation/ics-events",
  "tools/automation/input-click",
  "tools/automation/input-hotkey",
  "tools/automation/input-type",
  "tools/automation/json-pretty",
  "tools/automation/replace-in-file",
  "tools/automation/text-hash",
  "tools/browser/cookie-dump",
  "tools/browser/html-strip",
  "tools/browser/web-bookmarks",
  "tools/browser/web-cookie-count",
  "tools/browser/web-download",
  "tools/browser/web-extract-links",
  "tools/browser/web-extract-text",
  "tools/browser/web-history",
  "tools/browser/web-interact",
  "tools/browser/web-live-open",
  "tools/browser/web-open",
  "tools/browser/web-research",
  "tools/browser/web-screenshot",
  "tools/browser/web-search",
  "tools/data/csv-headers",
  "tools/data/csv-parse",
  "tools/data/csv-row-count",
  "tools/data/csv-to-json",
  "tools/data/json-flatten",
  "tools/data/json-get",
  "tools/data/json-keys",
  "tools/data/json-merge",
  "tools/data/json-validate",
  "tools/data/ndjson-preview",
  "tools/data/tsv-preview",
  "tools/developer/changelog-draft",
  "tools/developer/dep-audit",
  "tools/developer/env-versions",
  "tools/developer/git-branch",
  "tools/developer/git-commit",
  "tools/developer/git-diff",
  "tools/developer/git-log",
  "tools/developer/git-merge",
  "tools/developer/git-push",
  "tools/developer/git-remote",
  "tools/developer/git-show",
  "tools/developer/git-stash-list",
  "tools/developer/git-status",
  "tools/developer/github-config",
  "tools/developer/npm-scripts",
  "tools/developer/paths-names",
  "tools/developer/project-summarise",
  "tools/developer/python-resolve",
  "tools/developer/run-lint",
  "tools/developer/run-tests",
  "tools/developer/run-typecheck",
  "tools/developer/sandbox-run",
  "tools/developer/which-tool",
  "tools/developer/workspace-shell",
  "tools/devices/android/android-input",
  "tools/devices/android/android-list",
  "tools/devices/android/android-mirror",
  "tools/devices/android/android-open-app",
  "tools/devices/android/android-transfer",
  "tools/devices/bluetooth/bluetooth-list",
  "tools/devices/bluetooth/bluetooth-media",
  "tools/devices/bluetooth/bluetooth-scan",
  "tools/devices/bluetooth/bluetooth-send-file",
  "tools/devices/local-adapters",
  "tools/devices/network/network-cast",
  "tools/devices/network/network-discover",
  "tools/documents/docx-text",
  "tools/documents/mime-from-name",
  "tools/documents/pdf-text",
  "tools/documents/xlsx-sheets",
  "tools/documents/zip-entries",
  "tools/filesystem/archive-compress",
  "tools/filesystem/archive-extract",
  "tools/filesystem/archive-list",
  "tools/filesystem/csv-preview",
  "tools/filesystem/docs-extract",
  "tools/filesystem/file-copy",
  "tools/filesystem/file-delete",
  "tools/filesystem/file-hash",
  "tools/filesystem/file-list",
  "tools/filesystem/file-mkdir",
  "tools/filesystem/file-move",
  "tools/filesystem/file-read",
  "tools/filesystem/file-rename",
  "tools/filesystem/file-search",
  "tools/filesystem/file-stat",
  "tools/filesystem/file-tree",
  "tools/filesystem/file-write",
  "tools/filesystem/find-duplicates",
  "tools/filesystem/json-read",
  "tools/filesystem/text-stats",
  "tools/health/cpu-count",
  "tools/health/hostname-info",
  "tools/health/load-avg",
  "tools/health/memory-free",
  "tools/health/os-uptime",
  "tools/math/average-list",
  "tools/math/clamp-number",
  "tools/math/percent-of",
  "tools/math/random-int",
  "tools/math/round-number",
  "tools/math/sum-list",
  "tools/math/uuid-v4",
  "tools/media/camera-capture",
  "tools/media/camera-clip",
  "tools/media/comfyui-generate",
  "tools/media/ffmpeg-transcode",
  "tools/media/screen-capture",
  "tools/media/screen-sources",
  "tools/media/screen-state",
  "tools/network/dns-lookup",
  "tools/network/http-get-preview",
  "tools/network/http-head",
  "tools/network/ip-local",
  "tools/network/net-snapshot",
  "tools/network/network-diagnostics",
  "tools/network/port-scan",
  "tools/network/tcp-check",
  "tools/network/tls-info",
  "tools/network/url-parts",
  "tools/system/clipboard-history",
  "tools/system/credential-vault",
  "tools/system/disk-space",
  "tools/system/env-report",
  "tools/system/hardware-info",
  "tools/system/lan-addresses",
  "tools/system/monitor-snapshot",
  "tools/system/os-info",
  "tools/system/process-list",
  "tools/system/screen-read-text",
  "tools/system/security-detect",
  "tools/system/security-posture",
  "tools/system/sensors-read",
  "tools/system/system-health",
  "tools/system/timezone-now",
  "tools/system/window-list",
  "tools/text/base64-decode",
  "tools/text/base64-encode",
  "tools/text/case-fold",
  "tools/text/diff-lines",
  "tools/text/extract-emails",
  "tools/text/extract-numbers",
  "tools/text/extract-urls",
  "tools/text/hex-decode",
  "tools/text/hex-encode",
  "tools/text/html-entities",
  "tools/text/join-lines",
  "tools/text/json-escape",
  "tools/text/line-sort",
  "tools/text/markdown-strip",
  "tools/text/prefix-lines",
  "tools/text/query-parse",
  "tools/text/slugify-text",
  "tools/text/split-lines",
  "tools/text/template-fill",
  "tools/text/unique-lines",
  "tools/text/url-decode",
  "tools/text/url-encode",
  "tools/text/word-count",
  "tools/text/word-frequency",
  "tools/text/wrap-text",
  "tools/time/add-days",
  "tools/time/duration-ms",
  "tools/time/format-local",
  "tools/time/parse-iso",
  "tools/time/reminder-engine",
  "tools/time/unix-now",
  "tools/time/weekday-name",
] as const;

/** Legacy id → the toolkit that answers it now and its alias entry. */
export function aliasIndex(
  toolkits: Toolkit[] = loadToolkits(),
): Map<string, { toolkit: Toolkit; alias: ToolAlias }> {
  const index = new Map<string, { toolkit: Toolkit; alias: ToolAlias }>();
  for (const toolkit of toolkits) {
    for (const [id, alias] of Object.entries(toolkit.manifest.aliases ?? {}))
      index.set(id, { toolkit, alias });
  }
  return index;
}
