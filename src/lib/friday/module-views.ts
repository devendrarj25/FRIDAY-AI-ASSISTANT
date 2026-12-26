/**
 * FRIDAY · what a module shows
 *
 * The view models the main process makes of a module's answer (electron/module-views.cjs). They hold text and numbers
 * only; the page draws them with the app's own components (components/friday/modules).
 */
import type { ToolParamsSchema } from "./capability-trees";

export type ModuleTile = { label: string; value: string | number | boolean | null; text: string };
export type ModuleColumn = {
  key: string;
  label: string;
  format?: string;
  align: "left" | "right" | "center";
};
export type ModulePoint = { label: string; value: number; text: string };

export type ModuleView = { id: string; title: string } & (
  | { type: "tiles"; tiles: ModuleTile[] }
  | {
      type: "table";
      columns: ModuleColumn[];
      /** One text per column of each row. */
      cells: string[][];
      total: number;
      /** There are more rows than are shown. */
      cut?: boolean;
      empty: string;
      /** Saved records: which collection, and the key of each row. */
      collection?: string;
      keys?: string[];
    }
  | {
      type: "chart";
      kind: "bar" | "line" | "pie";
      points: ModulePoint[];
      total: number;
      empty: string;
    }
  | { type: "text"; text: string }
  | {
      type: "form";
      action: string;
      summary: string;
      risk: "safe" | "write" | "exec";
      params: ToolParamsSchema;
      example: Record<string, unknown>;
      submit: string;
    }
);
export type ModuleFormView = Extract<ModuleView, { type: "form" }>;

export type ModuleField = { type: string; label: string; format?: string; required?: boolean };
export type ModuleCollection = {
  title: string;
  key: string;
  limit: number;
  fields: Record<string, ModuleField>;
  rows: Record<string, unknown>[];
};

/** `modules:report`: the module as a small app, before anything ran; also what a change of its records answers. */
export type ModuleReportAnswer = {
  ok: boolean;
  id?: string;
  title?: string;
  summary?: string;
  enabled?: boolean;
  /** What the app opens on: an action that only looks, and the view with its figures. */
  home?: { action: string; view: string } | null;
  views?: ModuleView[];
  data?: Record<string, ModuleCollection>;
  changed?: number;
  error?: string;
};

export type ModuleDataChange = {
  op: "put" | "remove" | "clear";
  collection: string;
  key?: string;
  record?: Record<string, unknown>;
};

export type ModuleParam = {
  type?: string | string[];
  format?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  examples?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
};

export type ModuleFieldKind =
  | "checkbox"
  | "select"
  | "number"
  | "file"
  | "folder"
  | "date"
  | "datetime"
  | "multiline"
  | "list"
  | "text";

/** Which field of the form a parameter gets. */
export function moduleField(param: ModuleParam | undefined): ModuleFieldKind {
  if (param?.enum?.length) return "select";
  const type = Array.isArray(param?.type) ? param.type.find((one) => one !== "null") : param?.type;
  if (type === "boolean") return "checkbox";
  if (type === "number" || type === "integer") return "number";
  if (type === "array") return "list";
  if (type === "object") return "multiline";
  const format = param?.format;
  if (format === "file" || format === "date" || format === "datetime" || format === "multiline")
    return format;
  if (format === "folder" || format === "save") return "folder";
  return "text";
}

/** "minBytes" as a label: "Min bytes". */
export function moduleLabel(name: string, param?: ModuleParam): string {
  if (param?.title) return param.title;
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The values a form starts with: the declared defaults. An example is a hint, never a value the owner did not type. */
export function moduleDefaults(params: ToolParamsSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, param] of Object.entries(params.properties ?? {})) {
    const value = (param as ModuleParam).default;
    // A folder nobody named is left empty, so FRIDAY's own folder is never read by mistake.
    if (value !== undefined && !(moduleField(param as ModuleParam) === "folder" && value === "."))
      out[name] = value;
  }
  return out;
}

/** The required fields that are still empty, by their labels. */
export function moduleMissing(params: ToolParamsSchema, args: Record<string, unknown>): string[] {
  const properties = (params.properties ?? {}) as Record<string, ModuleParam>;
  return (params.required ?? [])
    .filter((name) => args[name] === undefined || args[name] === "" || args[name] === null)
    .map((name) => moduleLabel(name, properties[name]));
}

/** What was typed in a field, as the value the module takes; empty means "not given". */
export function moduleValue(
  kind: ModuleFieldKind,
  param: ModuleParam | undefined,
  text: string,
): unknown {
  if (!text.trim()) return undefined;
  if (kind === "number") return Number.isFinite(Number(text)) ? Number(text) : text;
  if (kind === "list")
    return text
      .split(/\r?\n|,/)
      .map((one) => one.trim())
      .filter(Boolean);
  if (param?.type === "object") {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}
