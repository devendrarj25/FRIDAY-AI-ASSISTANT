/**
 * FRIDAY · module router
 *
 * Runs the modules a request means: which ones, and with which input, is decided in module-choice.ts (loaded on first
 * use). A module that still needs something from the owner is not run; its row says what to ask.
 */
import {
  invokeModulePack,
  listModulePacks,
  type ModuleInvokeResult,
  type ModulePackManifest,
} from "./module-forge";
import type { ModulePick } from "./module-choice";
import { turnDone, turnMark } from "./turn-timing";

export type ModuleRun = {
  id: string;
  name: string;
  /** The action that ran, for a module with several. */
  action?: string;
  ok: boolean;
  detail: string;
  value: unknown;
  /** The report of the answer, drawn by the page. */
  views?: unknown[];
  /** The answer is for the owner only and stays on this PC. */
  private?: boolean;
  /** Meant, but not run: something is still to be said. */
  skipped?: boolean;
  needsInput?: string[];
};

type ModuleInvokeHost = {
  list?: () => Promise<ModulePackManifest[]>;
  invoke?: (
    id: string,
    input?: unknown,
    options?: { allowDisabled?: boolean; trigger?: string },
  ) => Promise<ModuleInvokeResult>;
};

let invokeHost: ModuleInvokeHost | null = null;

export function setModuleInvokeHost(host: ModuleInvokeHost | null): void {
  invokeHost = host;
}

export function describeModuleValue(value: unknown): string {
  if (value === null || value === undefined) return "(no output)";
  if (typeof value === "string") return value.slice(0, 4000);
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
}

type Choice = typeof import("./module-choice");

let scored = 0;
/** How many modules the last request was weighed against (the internals panel). */
export const lastModuleScoredCount = (): number => scored;

async function invokeOne(
  { argsOf, question }: Choice,
  pick: ModulePick,
  previous: ModuleRun[],
): Promise<ModuleRun> {
  const { item } = pick;
  const several = (item.actions?.length ?? 0) > 1;
  const action = pick.pick.action?.name ?? "run";
  const base = {
    id: item.id,
    name: item.title || item.name,
    ...(several ? { action } : {}),
  };
  const invoke = invokeHost?.invoke ?? invokeModulePack;
  let input: Record<string, unknown>;
  if (item.actions?.length) {
    const { args, missing, errors } = argsOf(pick, previous);
    if (missing.length)
      return {
        ...base,
        ok: false,
        skipped: true,
        needsInput: missing,
        detail: question(pick, missing),
        value: null,
      };
    if (errors.length)
      return {
        ...base,
        ok: false,
        skipped: true,
        detail: `not run: ${errors.join("; ")}`,
        value: null,
      };
    input = { action, args };
  } else
    input = {
      prompt: pick.step,
      previous: previous.map((run) => ({ id: run.id, ok: run.ok, value: run.value })),
    };
  turnMark("module", "invoke");
  try {
    const result = await invoke(item.id, input, { trigger: "chat" });
    const ok = Boolean(result?.ok);
    turnDone("module", "invoke", ok ? "ok" : "failed");
    return {
      ...base,
      ok,
      detail: ok ? `ran in ${result?.ms ?? 0}ms` : String(result?.error ?? "module failed"),
      value: ok ? result.value : null,
      ...(ok && result.views?.length ? { views: result.views } : {}),
      ...((result as { private?: boolean })?.private === true ? { private: true } : {}),
      ...(result?.needsInput?.length ? { skipped: true, needsInput: result.needsInput } : {}),
    };
  } catch (error) {
    turnDone("module", "invoke", "threw");
    return { ...base, ok: false, detail: String((error as Error)?.message ?? error), value: null };
  }
}

export async function routeModules(prompt: string): Promise<ModuleRun[]> {
  turnMark("module", "list");
  let modules: ModulePackManifest[];
  try {
    modules = invokeHost?.list ? await invokeHost.list() : await listModulePacks();
  } catch {
    turnDone("module", "list", "failed");
    return [];
  }
  turnDone("module", "list", `${modules.length} module(s)`);
  // Every module ships switched off: with none on, nothing is loaded or weighed.
  if (!modules.some((item) => item.enabled)) return [];
  const choice = await import("./module-choice");
  const picks = choice.pickModules(prompt, modules);
  scored = choice.lastModuleScoredCount();
  const runs: ModuleRun[] = [];
  for (const pick of picks) runs.push(await invokeOne(choice, pick, runs));
  return runs;
}
