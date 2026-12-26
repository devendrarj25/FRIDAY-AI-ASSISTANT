/**
 * The open or closed state of the Ctrl+K palette, and the actions pages add to it. A module of its own, so the shell
 * can follow it without loading the palette (and the registries it searches) before it is first opened.
 */
import type { LucideIcon } from "lucide-react";

export type PaletteAction = {
  /** Stable: the palette remembers what was used last by it. */
  id: string;
  label: string;
  /** What it does, in a few words; searched as well. */
  hint?: string;
  icon?: LucideIcon;
  /** Other words it is found by. */
  words?: string[];
  shortcut?: string;
  /** Goes to an address, or runs. One of the two. */
  to?: string;
  search?: Record<string, unknown>;
  run?: () => void;
};

let open = false;
const listeners = new Set<() => void>();
const sources = new Set<() => PaletteAction[]>();
const emit = () => {
  for (const listener of [...listeners]) listener();
};

export const palette = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  isOpen: (): boolean => open,
  setOpen(next: boolean): void {
    if (open === next) return;
    open = next;
    emit();
  },
  toggle(): void {
    palette.setOpen(!open);
  },
};

/** Adds actions to the palette, read each time it opens. Returns how to take them out again. */
export function registerPaletteActions(read: () => PaletteAction[]): () => void {
  sources.add(read);
  return () => {
    sources.delete(read);
  };
}

export const registeredPaletteActions = (): PaletteAction[] =>
  [...sources].flatMap((read) => {
    try {
      return read();
    } catch {
      // One page's broken list must not keep the palette from opening.
      return [];
    }
  });
