/** A value of a step or an input as the text of its field, and back. Pure. */
import type { ToolParamSchema } from "@/lib/friday/capability-trees";

export const asText = (value: unknown): string =>
  Array.isArray(value)
    ? value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n")
    : value === undefined || value === null
      ? ""
      : String(value);

export const hasTemplate = (text: string) => text.includes("{{");

/** The value as text in a field. */
export function shownValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((item) => typeof item !== "object"))
    return value.join("\n");
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

/** What was typed, by the type the action wants; a template stays text and is filled when it runs. Pure. */
export function readValue(
  text: string,
  schema: ToolParamSchema | undefined,
): { value?: unknown; error?: string } {
  const said = text.trim();
  if (!said) return {};
  const type = schema?.type;
  if (hasTemplate(said) && type !== "array" && type !== "object") return { value: text };
  if (type === "number" || type === "integer") {
    const number = Number(said);
    if (!Number.isFinite(number)) return { error: "Write a number." };
    if (type === "integer" && !Number.isInteger(number)) return { error: "Write a whole number." };
    return { value: number };
  }
  if (type === "boolean") return { value: /^(true|yes)$/i.test(said) };
  if (type === "array" || type === "object" || (!type && /^[[{](?!\{)/.test(said))) {
    if (/^[[{](?!\{)/.test(said)) {
      try {
        return { value: JSON.parse(said) };
      } catch {
        return { error: "This is not finished: a bracket or a quote is missing." };
      }
    }
    if (type === "object")
      return hasTemplate(said) ? { value: said } : { error: "Write it as JSON." };
    // One template alone is the whole list of another step.
    if (type === "array")
      return /^\{\{[^{}]+\}\}$/.test(said)
        ? { value: said }
        : {
            value: said
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean),
          };
  }
  return { value: text };
}
