/** A condition in plain words, for the page and the builder. Pure. */
import { CONDITION_OPS, type Condition } from "./brain/workflow-model";

const side = (value: unknown): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  // A template reads as the name of what it takes.
  return text.replace(/\{\{\s*(.+?)\s*\}\}/g, (_, inner: string) => inner) || "…";
};

export function conditionText(condition: Condition | undefined): string {
  if (!condition) return "";
  if ("all" in condition) return condition.all.map(conditionText).join(" and ");
  if ("any" in condition) return condition.any.map(conditionText).join(" or ");
  const op = CONDITION_OPS.find((row) => row.op === condition.op);
  return `${side(condition.value)} ${op?.label ?? condition.op}${op?.needsValue ? ` ${side(condition.than)}` : ""}`;
}
