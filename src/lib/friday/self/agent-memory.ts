/**
 * FRIDAY · what an agent remembers between runs, and the owner's own choices for it
 *
 * Each agent (or a group that shares a `namespace` in its manifest) keeps short lines about its last runs: when, in which
 * folder, what came out. It stays on this PC, is shown to the agent as data, and never holds a private result. The
 * owner's choices (its folder, its schedule) are kept beside it and win over the manifest.
 */
import { readLocalState, restoreFromDisk, writeState } from "../persist";

export type AgentMemoryRow = { at: number; goal: string; folder?: string; line: string };
export type AgentChoice = {
  folder?: string;
  schedule?: string;
  /** Its time is held: it still runs when it is asked. */
  held?: boolean;
};
type Stored = {
  spaces: Record<string, AgentMemoryRow[]>;
  choices: Record<string, AgentChoice>;
};

const KEY = "friday.agent-memory.v1";
const MAX_SPACES = 200;
let state: Stored | null = null;

const clean = (raw: Partial<Stored> | null): Stored => ({
  spaces: raw?.spaces && typeof raw.spaces === "object" ? { ...raw.spaces } : {},
  choices: raw?.choices && typeof raw.choices === "object" ? { ...raw.choices } : {},
});

function read(): Stored {
  if (state) return state;
  state = clean(readLocalState<Stored>(KEY));
  restoreFromDisk<Stored>(KEY, (disk) => void (state = clean(disk)));
  return state;
}

const save = () => writeState(KEY, state);

export const agentMemory = {
  /** Newest first. */
  recall: (space: string): AgentMemoryRow[] => read().spaces[space] ?? [],

  remember(space: string, row: AgentMemoryRow, keep = 20): void {
    if (!space) return;
    const all = read();
    all.spaces[space] = [row, ...(all.spaces[space] ?? [])].slice(0, keep);
    const names = Object.keys(all.spaces);
    if (names.length > MAX_SPACES) {
      const oldest = names.sort(
        (a, b) => (all.spaces[a]![0]?.at ?? 0) - (all.spaces[b]![0]?.at ?? 0),
      );
      delete all.spaces[oldest[0]!];
    }
    save();
  },

  forget(space: string): void {
    delete read().spaces[space];
    save();
  },

  choice: (agentId: string): AgentChoice => read().choices[agentId] ?? {},

  /** The owner's choices for every agent, for the backup file. */
  choices: (): Record<string, AgentChoice> => ({ ...read().choices }),

  /** An empty value goes back to what the agent's own manifest says. */
  choose(agentId: string, patch: AgentChoice): AgentChoice {
    const all = read();
    const next = Object.fromEntries(
      Object.entries({ ...all.choices[agentId], ...patch }).filter(([, value]) => value),
    ) as AgentChoice;
    if (Object.keys(next).length) all.choices[agentId] = next;
    else delete all.choices[agentId];
    save();
    return next;
  },
};

/** Test seam: the next read starts from the stored copy. */
export function resetAgentMemory(): void {
  state = null;
}
