/**
 * FRIDAY · which module a request means
 *
 * A module is weighed by the tool router's own reading of the words (negation, stories, quoted text, questions, phrases in
 * three scripts), and it needs more than a shared word: its name said in full, or a line close to one of its phrases. Its
 * file, folder and other parameters are read from the words like a toolkit's; what is missing is asked for, never
 * guessed. Only an action that looks is picked: one that changes something is started by the owner, from its page or in
 * so many words. Loaded on first use (module-router.ts), because the tool router behind it is large.
 */
import type { ToolActionInfo, ToolParamsSchema } from "../capability-trees";
import type { ModuleAction, ModulePackManifest } from "./module-forge";
import type { ModuleRun } from "./module-router";
import type { ToolPackManifest } from "./tool-forge";
import { commandPart, orderShape, requestSteps } from "./tool-phrases";
import { argsFor, candidateTools, scoredActions, type ActionPick } from "./tool-router";

const MAX_SEQUENCE = 3;
/** How closely a line must match one of a module's phrases when its name is not said. */
const MIN_CLOSE = 0.72;

const tail = (id: string) => id.split("/").pop() ?? id;
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[-_/·:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What a module is called: its title, its name, its folder and the ids it had before. */
function namesOf(item: ModulePackManifest): string[] {
  const names = [item.title ?? "", item.name, tail(item.id), ...(item.aliases ?? []).map(tail)];
  return [...new Set(names.map(plain))].filter((name) => name.length >= 4);
}

/** Is the module called by its name? A name of one word counts only beside the word "module". */
function isNamed(text: string, item: ModulePackManifest): boolean {
  const said = plain(text);
  return namesOf(item).some((name) => {
    const whole = `(?<![\\p{L}\\p{M}\\p{N}])${escaped(name)}(?![\\p{L}\\p{M}\\p{N}])`;
    if (name.includes(" ")) return new RegExp(whole, "u").test(said);
    return new RegExp(`${whole}\\s+(?:module|मॉड्यूल)|(?:module|मॉड्यूल)\\s+${whole}`, "u").test(said);
  });
}

const pathLike = (schema: { format?: string } | undefined) =>
  schema?.format === "folder" || schema?.format === "file";

/** The parameter a line about a module usually names. */
function placeOf(params: ToolParamsSchema | null | undefined): string | undefined {
  return Object.entries(params?.properties ?? {}).find(([, schema]) =>
    pathLike(schema as { format?: string }),
  )?.[0];
}

const LOOSE: ToolParamsSchema = { type: "object", properties: {}, required: [] };

/** The actions of a module FRIDAY may start on her own; an older module without actions is one. */
function actionsOf(item: ModulePackManifest): ModuleAction[] {
  if (item.actions?.length)
    return item.actions.filter(
      (action) => (action.risk ?? "safe") === "safe" && action.enabled !== false,
    );
  return item.risk === "safe" ? [{ name: "run", summary: item.description, params: null }] : [];
}

const packs = new WeakMap<ModulePackManifest, ToolPackManifest>();

/** A module in the shape the tool router reads. */
function asTool(item: ModulePackManifest): ToolPackManifest {
  const known = packs.get(item);
  if (known) return known;
  const actions = actionsOf(item);
  const names = namesOf(item);
  const pack: ToolPackManifest = {
    id: item.id,
    name: item.title || item.name,
    description: item.summary || item.description,
    category: item.category,
    permissions: item.permissions,
    risk: "safe",
    inputs: item.inputs,
    enabled: item.enabled,
    keywords: item.keywords ?? [],
    ...(item.runnable === false ? { runnable: false } : {}),
    ...(item.healthy === false ? { healthy: false } : {}),
    actions: actions.map((action, index) => {
      const place = placeOf(action.params);
      // The first action answers to the module's own name; the others only to their own phrases.
      const called = index
        ? []
        : names.flatMap((name) =>
            place ? [name, `${name} of {${place}}`, `{${place}} ka ${name}`] : [name],
          );
      return {
        name: action.name,
        summary: action.summary || item.summary || item.description,
        risk: "safe",
        effectiveRisk: "safe",
        default: "on",
        sensitive: false,
        enabled: item.enabled,
        keywords: index ? [] : (item.keywords ?? []),
        phrases: [...(index ? [] : (item.phrases ?? [])), ...(action.phrases ?? []), ...called],
        params: action.params ?? LOOSE,
      } as unknown as ToolActionInfo;
    }),
  };
  packs.set(item, pack);
  return pack;
}

const usable = (item: ModulePackManifest) =>
  item.enabled && item.runnable !== false && item.healthy !== false && actionsOf(item).length > 0;

let lastScored = 0;
/** How many modules the last request was weighed against (the internals panel). */
export const lastModuleScoredCount = (): number => lastScored;

/** The modules that share a word with the request; the rest are never weighed. */
export function candidateModules(
  prompt: string,
  modules: ModulePackManifest[],
): ModulePackManifest[] {
  const byId = new Map(modules.map((item) => [item.id, item] as const));
  return candidateTools(prompt, modules.map(asTool)).map((tool) => byId.get(tool.id)!);
}

export type ModulePick = { item: ModulePackManifest; pick: ActionPick; step: string };

function pickFor(step: string, modules: ModulePackManifest[]): ModulePick | null {
  const { command } = commandPart(step);
  const shape = orderShape(command);
  if (!shape.order) return null;
  const byId = new Map(modules.map((item) => [item.id, item] as const));
  const named = modules.filter((item) => isNamed(command, item));
  const pool = (named.length ? named : candidateModules(step, modules)).map(asTool);
  lastScored = pool.length;
  const ranked = scoredActions(step, pool);
  const best = ranked.find((pick) => named.length > 0 || (pick.close ?? 0) >= MIN_CLOSE) ?? null;
  if (best) return { item: byId.get(best.tool.id)!, pick: best, step };
  // Called by its name in a line the router reads no action from ("folder inventory this please").
  const first = named.length === 1 ? pool[0] : undefined;
  const action = first?.actions?.[0];
  return first && action
    ? { item: named[0]!, pick: { tool: first, action, score: 1, pos: 0, ready: false }, step }
    : null;
}

/** The modules a request means, one for each step of it, with the action. */
export function pickModules(
  prompt: string,
  modules: ModulePackManifest[],
  options: { limit?: number } = {},
): ModulePick[] {
  const limit = Math.max(1, options.limit ?? MAX_SEQUENCE);
  const pool = modules.filter(usable);
  if (!pool.length || !prompt.trim()) return [];
  const steps = requestSteps(prompt);
  const picks: ModulePick[] = [];
  const add = (pick: ModulePick | null) => {
    if (pick && picks.length < limit && !picks.some((one) => one.item.id === pick.item.id))
      picks.push(pick);
  };
  for (const step of steps) add(pickFor(step, pool));
  // Several called by name in one line ("folder inventory and package scripts") each run.
  const { command } = commandPart(prompt);
  if (orderShape(command).order) {
    const named = pool.filter((item) => isNamed(command, item));
    if (named.length > 1) for (const item of named) add(pickFor(plain(command), [item]));
  }
  return picks;
}

export function chooseModules(
  prompt: string,
  modules: ModulePackManifest[],
  options: { limit?: number } = {},
): ModulePackManifest[] {
  return pickModules(prompt, modules, options).map(({ item }) => item);
}

/** "Here" and FRIDAY's own folder are the workspace; without them a folder nobody named is asked for. */
const HERE =
  /(?:^|\s)(?:workspace|here|this folder|is folder|yahan|yahaan|यहाँ|यहां|इस फ़?ोल्डर)(?=\s|[.,!?]|$)/iu;

export function argsOf(pick: ModulePick, previous: ModuleRun[]) {
  const { action } = pick.pick;
  const params = action?.params ?? null;
  const check = argsFor(
    { ...pick.pick, step: pick.step },
    pick.step,
    previous.map(({ id, name, ok, detail, value }) => ({ id, name, ok, detail, value })),
  );
  const args = { ...check.args };
  const missing = [...check.missing];
  const place = placeOf(params);
  // A folder with a default is still the owner's to name: his silence never means FRIDAY's own workspace.
  if (place && !missing.includes(place)) {
    const said = args[place];
    const fallback = (params?.properties?.[place] as { default?: unknown } | undefined)?.default;
    if (said === undefined || said === fallback) {
      if (HERE.test(pick.step)) args[place] = ".";
      else missing.push(place);
    }
  }
  return { args, missing, errors: check.errors };
}

export function question(pick: ModulePick, missing: string[]): string {
  const properties = (pick.pick.action?.params?.properties ?? {}) as Record<
    string,
    { format?: string; title?: string }
  >;
  const wants = missing.map((name) => {
    const schema = properties[name];
    if (schema?.format === "folder") return "which folder";
    if (schema?.format === "file") return "which file";
    return `the ${plain(schema?.title || name)}`;
  });
  return `not run: ask the owner ${wants.join(" and ")}`;
}
