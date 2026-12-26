/**
 * Text the owner typed into a file and has not saved yet, kept per file: opening another file, another project or
 * another page never loses it. A draft goes away when it is saved, given up, or typed back to what the file holds.
 * It lives as long as the window; the files themselves are only written by Save.
 */

export type FileDraft = {
  text: string;
  /** What the file held when the typing began: a different file on disk later is said before it is replaced. */
  base: string;
};

const spaces = new Map<string, Map<string, FileDraft>>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

export const fileDrafts = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** Moves with every change (useSyncExternalStore). */
  version: (): number => version,
  get: (space: string, path: string): FileDraft | undefined => spaces.get(space)?.get(path),
  /** Keeps what was typed; text equal to the file is no draft. */
  set(space: string, path: string, draft: FileDraft): void {
    if (draft.text === draft.base) {
      fileDrafts.drop(space, path);
      return;
    }
    const files = spaces.get(space) ?? new Map<string, FileDraft>();
    files.set(path, draft);
    spaces.set(space, files);
    changed();
  },
  drop(space: string, path: string): void {
    const files = spaces.get(space);
    if (!files?.delete(path)) return;
    if (!files.size) spaces.delete(space);
    changed();
  },
  /** Everything typed in one project or package is gone with it. */
  clear(space: string): void {
    if (spaces.delete(space)) changed();
  },
  paths: (space: string): string[] => [...(spaces.get(space)?.keys() ?? [])],
};
