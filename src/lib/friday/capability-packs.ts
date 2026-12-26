/**
 * Packs in the window: sets of skills, agents, plugins, tools, workflows and modules behind one switch, as main keeps
 * them (electron/capability-packs.cjs). Here only the calls, the shared list and the words about what a switch did.
 */
import {
  CAPABILITY_TREES,
  CAPABILITY_WORDS,
  type CapabilityKindTree,
} from "./brain/capability-words";

export type PackItem = {
  id: string;
  tree: CapabilityKindTree;
  name: string;
  summary?: string;
  on: boolean;
  risk?: "safe" | "write" | "exec";
  origin?: "app" | "workspace";
  /** What it asks of the owner once it is on, or "". */
  asks: string;
  /** A plugin that stays silent until the owner allows what it wants. */
  needsGrant?: boolean;
  needs?: string[];
  /** It is not installed here. */
  missing?: boolean;
};
export type Pack = {
  id: string;
  origin: "friday" | "mine";
  name: string;
  names: string[];
  about: string;
  /** Categories or ids of the prompt library that go with it. */
  prompts: string[];
  items: PackItem[];
  total: number;
  onCount: number;
  on: boolean;
  since?: number;
};
export type PackAnswer = {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  id?: string;
  name?: string;
  /** Names of what was switched. */
  changed?: string[];
  already?: number | boolean;
  refused?: { name: string; reason: string }[];
  missing?: string[] | number;
  waiting?: { id: string; name: string }[];
  kept?: { name: string; why: string }[];
  exists?: boolean;
  notFound?: boolean;
  needsChoice?: boolean;
  undo?: unknown;
  path?: string;
  items?: number;
  added?: number;
  installed?: number;
  prompts?: number;
  left?: { name: string; reason: string }[];
  pack?: Pack;
  data?: unknown;
  count?: number;
};
export type PackDraft = {
  id?: string;
  name: string;
  about?: string;
  /** Left out, a pack that is there keeps what it holds. */
  items?: string[];
  prompts?: string[];
};

type Desk = {
  listPacks?: () => Promise<{ ok: boolean; error?: string; packs?: Pack[] }>;
  runPack?: (op: string, input: unknown) => Promise<PackAnswer>;
  onPacksChanged?: (cb: () => void) => () => void;
  onCapabilitiesChanged?: (cb: () => void) => () => void;
};
const desk = (): Desk | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as Desk | undefined);

export const PACKS_DESKTOP_ONLY = "Packs work in the FRIDAY desktop app.";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function readPacks(): Promise<Pack[]> {
  const list = desk()?.listPacks;
  if (!list) throw new Error(PACKS_DESKTOP_ONLY);
  const answer = await list();
  if (!answer.ok) throw new Error(answer.error || "The packs could not be read.");
  return answer.packs ?? [];
}

async function run(op: string, input: unknown = {}): Promise<PackAnswer> {
  const call = desk()?.runPack;
  if (!call) return { ok: false, error: PACKS_DESKTOP_ONLY };
  try {
    return await call(op, input);
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

export const packs = {
  find: (wanted: string) => run("find", { id: wanted }),
  turnOn: (id: string) => run("on", { id }),
  turnOff: (id: string) => run("off", { id }),
  save: (draft: PackDraft) => run("save", draft),
  remove: (id: string) => run("remove", { id }),
  bringBack: (undo: unknown) => run("bringBack", undo),
  exportFile: (id: string) => run("export", { id }),
  importFile: () => run("import"),
  backup: () => run("backup"),
  restore: (data: unknown) => run("restore", data),
};

type Snapshot = { packs: Pack[] | null; error: string | null; loading: boolean };
let snapshot: Snapshot = { packs: null, error: null, loading: false };
const listeners = new Set<() => void>();
let stops: (() => void)[] | null = null;
const set = (next: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...next };
  for (const listener of [...listeners]) listener();
};

export const packStore = {
  get: (): Snapshot => snapshot,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    if (!stops) {
      const again = () => void packStore.load();
      stops = [desk()?.onPacksChanged?.(again), desk()?.onCapabilitiesChanged?.(again)].filter(
        (stop): stop is () => void => Boolean(stop),
      );
      again();
    }
    return () => {
      listeners.delete(fn);
      if (listeners.size) return;
      for (const stop of stops ?? []) stop();
      stops = null;
    };
  },
  async load(): Promise<void> {
    set({ loading: true });
    try {
      set({ packs: await readPacks(), error: null, loading: false });
    } catch (error) {
      set({ error: messageOf(error), loading: false });
    }
  },
};

/* ------------------------------------------------------------ words */

const named = (list: readonly string[], most = 6) =>
  list.length > most
    ? `${list.slice(0, most).join(", ")} and ${list.length - most} more`
    : list.join(", ");
const things = (count: number) => `${count} ${count === 1 ? "thing" : "things"}`;

/** "2 agents, 5 workflows": what a set holds, by kind. Pure. */
export function countsOf(items: readonly PackItem[]): string {
  return CAPABILITY_TREES.map((tree) => {
    const count = items.filter((item) => item.tree === tree && !item.missing).length;
    const { one, many } = CAPABILITY_WORDS[tree];
    return count ? `${count} ${count === 1 ? one : many}` : "";
  })
    .filter(Boolean)
    .join(", ");
}

/** What came in with a pack file, in plain words. Pure. */
export function importedWords(done: PackAnswer): string {
  return [
    `Brought in the pack “${done.name}” with ${done.items} things. It is off.`,
    done.installed
      ? `${done.installed} of them are new here and passed the import; they wait for you as every import does.`
      : "",
    done.prompts ? `${done.prompts} prompts came with it.` : "",
    done.missing ? `${done.missing} of its things are not installed here.` : "",
    done.left?.length
      ? `Left out: ${done.left
          .slice(0, 4)
          .map((row) => `${row.name} (${row.reason})`)
          .join("; ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** What a switch really did, in plain lines. Pure. */
export function switchedWords(answer: PackAnswer, on: boolean): string {
  if (!answer.ok) return answer.error || "Nothing was changed.";
  const changed = answer.changed ?? [];
  const lines: string[] = [];
  if (on) {
    lines.push(
      changed.length
        ? `${answer.name} is on. Turned on ${things(changed.length)}: ${named(changed)}.`
        : `${answer.name} is on. Everything in it was on already.`,
    );
    if (typeof answer.already === "number" && answer.already && changed.length)
      lines.push(
        `${things(answer.already)} ${answer.already === 1 ? "was" : "were"} on before and stay as they are.`,
      );
    if (answer.waiting?.length)
      lines.push(
        `Silent until you allow ${answer.waiting.length === 1 ? "it" : "them"}: ${named(answer.waiting.map((row) => row.name))}.`,
      );
    if (answer.refused?.length)
      lines.push(
        `Not turned on: ${answer.refused
          .slice(0, 4)
          .map((row) => `${row.name} (${row.reason})`)
          .join("; ")}.`,
      );
    if (Array.isArray(answer.missing) && answer.missing.length)
      lines.push(`Not installed here: ${named(answer.missing)}.`);
    return lines.join(" ");
  }
  if (answer.already === true) return `${answer.name} was not on.`;
  lines.push(
    changed.length
      ? `${answer.name} is off. Turned off again: ${named(changed)}.`
      : `${answer.name} is off. Nothing else had to change.`,
  );
  if (answer.kept?.length)
    lines.push(
      `Still on: ${answer.kept
        .slice(0, 4)
        .map((row) => `${row.name} (${row.why})`)
        .join("; ")}.`,
    );
  return lines.join(" ");
}

/** The packs in one line, for what FRIDAY knows of herself. Pure. */
export function packPicture(all: readonly Pack[]): string {
  const on = all.filter((pack) => pack.on);
  return [
    `packs (Plugins, tab Packs): ${all.length} sets behind one switch: ${named(
      all.map((pack) => pack.name),
      12,
    )}`,
    on.length ? `on: ${named(on.map((pack) => pack.name))}` : "none is on",
  ].join("; ");
}
