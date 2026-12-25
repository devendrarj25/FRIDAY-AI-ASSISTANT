/** What a parameter of an action becomes in the Test form, and the JSON text a changed field writes. Pure. */
export type Param = {
  type?: string | string[];
  enum?: unknown[];
  description?: string;
  minimum?: number;
  maximum?: number;
};

export const SELECT_CLASS =
  "h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50 focus-visible:ring-1 focus-visible:ring-ring";

export type ArgField = "text" | "number" | "checkbox" | "select" | "json";

/** Which field a parameter gets. Pure. */
export function argField(param: Param | undefined): ArgField {
  if (param?.enum?.length) return "select";
  const type = Array.isArray(param?.type) ? param.type.find((t) => t !== "null") : param?.type;
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "checkbox";
  if (type === "array" || type === "object") return "json";
  return "text";
}

/** The arguments with one of them changed; an emptied one is taken out. Pure. */
export function withArg(args: Record<string, unknown>, key: string, value: unknown): string {
  const next = { ...args };
  if (value === undefined || value === "") delete next[key];
  else next[key] = value;
  return JSON.stringify(next, null, 2);
}
