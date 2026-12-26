/** What the Setup & Doctor page shows of a scan, worked out from the checks alone. Everything here is pure. */
import type { NavPath } from "@/lib/friday/navigation";
import {
  isHealthy,
  isMissingAddOn,
  isProblem,
  isProblemCheck,
  isWarning,
  needOf,
  type DoctorCheck,
  type DoctorLog,
  type DoctorStatus,
} from "@/lib/friday/doctor-engine";
import type { Tone } from "@/components/friday/tones";

export type DoctorTodo = {
  /** A safe repair is ready: one press. */
  repairs: DoctorCheck[];
  /** Only the owner can settle these: what is broken first, then what should be done. */
  yours: DoctorCheck[];
  /** Measured and worth knowing; nothing to do. */
  notes: DoctorCheck[];
  /** Optional, and not on this PC. */
  addons: DoctorCheck[];
};

export function todoOf(checks: readonly DoctorCheck[]): DoctorTodo {
  const todo: DoctorTodo = { repairs: [], yours: [], notes: [], addons: [] };
  const decisions: DoctorCheck[] = [];
  for (const check of checks) {
    const need = needOf(check);
    if (need === "none") continue;
    if (need === "addon") todo.addons.push(check);
    else if (need === "note") todo.notes.push(check);
    else if (check.fixable && !check.tried) todo.repairs.push(check);
    else if (need === "problem") todo.yours.push(check);
    else decisions.push(check);
  }
  todo.yours.push(...decisions);
  return todo;
}

export const doctorCounts = (checks: readonly DoctorCheck[]) => ({
  ok: checks.filter((check) => isHealthy(check.status)).length,
  warn: checks.filter((check) => isWarning(check.status)).length,
  // An optional part that is not installed is not a problem: the tile and the "problems" filter agree.
  fail: checks.filter((check) => isProblemCheck(check)).length,
  optional: checks.filter((check) => isMissingAddOn(check)).length,
  fixable: checks.filter((check) => check.fixable && !isHealthy(check.status)).length,
});

/** The word and colour of a check's chip. */
export function checkPill(check: DoctorCheck): { label: string; tone: Tone } {
  if (check.optional && isProblem(check.status)) return { label: "optional", tone: "muted" };
  return { label: check.status.toLowerCase(), tone: statusTone(check.status) };
}

export function statusTone(status: DoctorStatus): Tone {
  if (isHealthy(status)) return "accent";
  if (status === "Repairing" || status === "Starting") return "primary";
  return isWarning(status) ? "warning" : "destructive";
}

export type CheckGroup = { name: string; checks: DoctorCheck[]; bad: number };

const RANK = { problem: 0, decision: 1, note: 2, addon: 3, none: 4 };

/** The checks by area: the areas with trouble first, and in each what is worst first. */
export function groupChecks(checks: readonly DoctorCheck[]): CheckGroup[] {
  const groups = new Map<string, DoctorCheck[]>();
  for (const check of checks) groups.set(check.group, [...(groups.get(check.group) ?? []), check]);
  return [...groups]
    .map(([name, rows]) => ({
      name,
      checks: [...rows].sort((a, b) => RANK[needOf(a)] - RANK[needOf(b)]),
      bad: rows.filter((check) => ["problem", "decision"].includes(needOf(check))).length,
    }))
    .sort((a, b) => Number(b.bad > 0) - Number(a.bad > 0) || a.name.localeCompare(b.name));
}

/** The one step that settles a check, or the page it is settled on. */
export type NextStep =
  | { kind: "repair"; label: string }
  | { kind: "recheck"; label: string }
  | { kind: "permissions"; label: string }
  | { kind: "go"; label: string; to: NavPath; search?: Record<string, string> };

/** The package a check asks for, as Install Manager names it: "Install SQLite from Install Manager (source: …)". */
export function packageOf(check: DoctorCheck): string | null {
  const named = /^Install (.+?) from Install Manager/.exec(check.fix ?? "")?.[1];
  return (
    named ?? (/install manager/i.test(`${check.fix ?? ""} ${check.steps?.join(" ")}`) ? "" : null)
  );
}

const PAGES: readonly {
  ids: RegExp;
  label: string;
  to: NavPath;
  search?: Record<string, string>;
}[] = [
  {
    ids: /^(?:models|providers|cloud-providers|model-catalogue|router|cross-mode-sync)$/,
    label: "Open Models",
    to: "/models",
  },
  {
    ids: /^crashes$/,
    label: "Open Logs",
    to: "/logs",
    search: { section: "live", status: "error" },
  },
  {
    ids: /^(?:workspace|folder-permissions|drives|config)$/,
    label: "Open Folders",
    to: "/workspace",
  },
  { ids: /^(?:gpu|graphics|cpu|ram)$/, label: "Open Hardware", to: "/system" },
  {
    ids: /^port-/,
    label: "Open services",
    to: "/install-manager",
    search: { section: "services" },
  },
  {
    ids: /^(?:voice|speech|speaker|stt):/,
    label: "Open voice settings",
    to: "/settings",
    search: { section: "voice" },
  },
];

export function nextStep(check: DoctorCheck): NextStep {
  if (check.fixable && !check.tried) return { kind: "repair", label: "Repair" };
  if (check.id === "permissions" || check.id.startsWith("win-"))
    return { kind: "permissions", label: "Open Permissions" };
  const name = check.fix ? packageOf({ ...check, steps: [] }) : null;
  if (name !== null)
    return {
      kind: "go",
      label: name ? "Install" : "Open Install Manager",
      to: "/install-manager",
      search: { section: "catalog", ...(name ? { item: name } : {}) },
    };
  const page = PAGES.find((row) => row.ids.test(check.id));
  if (page)
    return {
      kind: "go",
      label: page.label,
      to: page.to,
      ...(page.search ? { search: page.search } : {}),
    };
  if (packageOf(check) !== null)
    return {
      kind: "go",
      label: "Open Install Manager",
      to: "/install-manager",
      search: { section: "catalog" },
    };
  return { kind: "recheck", label: "Re-check" };
}

/** The repair log lines that are about one check. */
export const logOf = (log: readonly DoctorLog[], check: DoctorCheck): DoctorLog[] =>
  log.filter(
    (row) =>
      row.line.includes(`${check.label}:`) ||
      row.line.startsWith(`${check.id}:`) ||
      row.line.endsWith(`repairing ${check.label}…`),
  );

/** What was measured, one row each: `["free", "11.7 GB"]`. A long list or record becomes short text. */
export function measuredOf(check: DoctorCheck): [name: string, value: string][] {
  return Object.entries(check.meta ?? {}).flatMap(([name, value]) => {
    if (value === null || value === undefined || value === "") return [];
    const text = Array.isArray(value)
      ? value.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n")
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value);
    return text && text !== "{}"
      ? [[name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(), text]]
      : [];
  });
}

/** One check as text, for the clipboard. */
export const checkText = (check: DoctorCheck): string =>
  [
    `${check.label} [${check.status}]`,
    check.detail,
    check.cause ? `cause: ${check.cause}` : "",
    check.fix ? `fix: ${check.fix}` : "",
    check.command ? `command: ${check.command}` : "",
    ...(check.steps ?? []).map((step, index) => `${index + 1}. ${step}`),
  ]
    .filter(Boolean)
    .join("\n");
