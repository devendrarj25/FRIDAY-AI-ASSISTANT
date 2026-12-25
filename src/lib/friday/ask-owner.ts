/**
 * Asking the owner, from anywhere in the renderer: a yes or no, or one piece of text. The desktop app has no
 * `window.prompt` (it throws) and `window.confirm` is a system box that stops the whole window, so every question goes
 * through here and is drawn by one host in the shell with the app's own dialogs. Questions wait in line: the next one
 * shows when the one before it was answered.
 */

export type ConfirmQuestion = {
  title: string;
  /** What will happen, one short line each. */
  lines?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  /** Removes or resets something: the yes is drawn as a destructive button. */
  destructive?: boolean;
};

export type TextQuestion = {
  title: string;
  /** The field's own label. */
  label: string;
  lines?: string[];
  /** What the field starts with. */
  value?: string;
  placeholder?: string;
  confirmLabel: string;
  /** A large box for a pasted text; Ctrl+Enter answers. */
  multiline?: boolean;
  /** An empty answer is allowed; otherwise the button waits for text. */
  optional?: boolean;
  /** Says why an answer cannot be used, or "" when it can. */
  check?: (value: string) => string;
};

export type OwnerQuestion =
  | { id: number; kind: "confirm"; ask: ConfirmQuestion; answer: (yes: boolean) => void }
  | { id: number; kind: "text"; ask: TextQuestion; answer: (text: string | null) => void };

let line: readonly OwnerQuestion[] = [];
let count = 0;
let hosts = 0;
const listeners = new Set<() => void>();

const change = (next: readonly OwnerQuestion[]) => {
  line = next;
  for (const listener of [...listeners]) listener();
};

const done = (id: number) => change(line.filter((question) => question.id !== id));

/** The question on screen now, and how it is watched (useSyncExternalStore). */
export const ownerQuestions = {
  get: (): OwnerQuestion | null => line[0] ?? null,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** The host says it is on screen. When the last one goes, whatever still waits is answered with no. */
  attach(): () => void {
    hosts += 1;
    return () => {
      hosts -= 1;
      if (hosts > 0) return;
      for (const question of line) {
        if (question.kind === "confirm") question.answer(false);
        else question.answer(null);
      }
    };
  },
};

/** Asks for a yes. False when the owner says no, closes the question, or nothing can show it. */
export function askConfirm(ask: ConfirmQuestion): Promise<boolean> {
  if (hosts === 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    const id = (count += 1);
    const answer = (yes: boolean) => {
      done(id);
      resolve(yes);
    };
    change([...line, { id, kind: "confirm", ask, answer }]);
  });
}

/** Asks for one text. Null when the owner cancels, or nothing can show it. */
export function askText(ask: TextQuestion): Promise<string | null> {
  if (hosts === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = (count += 1);
    const answer = (text: string | null) => {
      done(id);
      resolve(text);
    };
    change([...line, { id, kind: "text", ask, answer }]);
  });
}
