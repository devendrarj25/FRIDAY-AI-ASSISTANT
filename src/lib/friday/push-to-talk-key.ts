/**
 * FRIDAY · the push-to-talk key (pure).
 *
 * Push-to-talk lives inside Auto only: the key is read by the Auto session (assistant-mode.ts) while the listen style
 * is "push-to-talk", and the one global shortcut is registered by the main process only while Auto is on AND that
 * style is picked. Chat and Manual never read the key, so they never open the microphone.
 *
 * The owner picks the HOLD key from a short list. Hold works in the FRIDAY window: key down opens or continues the
 * turn, key up ends it (the release tail then finishes it, see `push-to-talk.ts`). A global shortcut reports a press and
 * no release, so from another app each choice has its own TOGGLE accelerator (one press opens, the next closes). Every
 * choice has a stored id, so an old or odd stored value reads the default, never a blank key.
 */
import { PTT_TOGGLE_ACCELERATOR } from "./push-to-talk";

export type PttKeyId = "ctrl-space" | "ctrl-shift-space" | "f9" | "right-ctrl";

export const PTT_KEY_DEFAULT: PttKeyId = "ctrl-space";

/** The key event fields the matchers read (a DOM KeyboardEvent satisfies it). */
export type PttKeyEvent = {
  code?: string;
  key?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  /** The operating system's key repeat of a key that is already down. */
  repeat?: boolean;
};

export type PttKeyChoice = {
  id: PttKeyId;
  /** The words the picker and the button title show. */
  label: string;
  /** The global toggle accelerator for this choice (Electron syntax). It always carries a modifier. */
  accelerator: string;
  /** Does this key-down start (or continue) a hold? */
  down: (event: PttKeyEvent) => boolean;
  /** Does this key-up end a hold? Any key of the combination counts, so letting go of either part ends it. */
  up: (event: PttKeyEvent) => boolean;
};

const isSpace = (event: PttKeyEvent) => event.code === "Space" || event.key === " ";
const isCtrl = (event: PttKeyEvent) =>
  event.code === "ControlLeft" || event.code === "ControlRight";
const isShift = (event: PttKeyEvent) => event.code === "ShiftLeft" || event.code === "ShiftRight";

/**
 * The choices, in picker order. Ctrl+Space is the key FRIDAY always had (a Ctrl+Space with another modifier held still
 * counts, as before). The others are exact so two choices never answer the same key.
 */
export const PTT_KEY_CHOICES: readonly PttKeyChoice[] = Object.freeze([
  {
    id: "ctrl-space",
    label: "Ctrl+Space",
    accelerator: PTT_TOGGLE_ACCELERATOR,
    down: (event) => Boolean(event.ctrlKey) && isSpace(event),
    up: (event) => isSpace(event) || event.key === "Control" || isCtrl(event),
  },
  {
    id: "ctrl-shift-space",
    label: "Ctrl+Shift+Space",
    accelerator: "Control+Shift+Alt+Space",
    down: (event) => Boolean(event.ctrlKey) && Boolean(event.shiftKey) && isSpace(event),
    up: (event) =>
      isSpace(event) ||
      event.key === "Control" ||
      event.key === "Shift" ||
      isCtrl(event) ||
      isShift(event),
  },
  {
    id: "f9",
    label: "F9",
    accelerator: "Control+Alt+F9",
    down: (event) =>
      event.code === "F9" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey,
    up: (event) => event.code === "F9",
  },
  {
    id: "right-ctrl",
    label: "Right Ctrl",
    accelerator: PTT_TOGGLE_ACCELERATOR,
    down: (event) => event.code === "ControlRight",
    up: (event) => event.code === "ControlRight",
  },
]);

/** The accelerators a renderer may ask the main process to register: exactly the table above, nothing else. */
export const PTT_ACCELERATORS: readonly string[] = Object.freeze([
  ...new Set(PTT_KEY_CHOICES.map((choice) => choice.accelerator)),
]);

/** A stored value as a key id: an unknown or missing one reads the default. */
export function sanitizePttKey(value: unknown): PttKeyId {
  return PTT_KEY_CHOICES.some((choice) => choice.id === value)
    ? (value as PttKeyId)
    : PTT_KEY_DEFAULT;
}

export function pttKeyChoice(value: unknown): PttKeyChoice {
  const id = sanitizePttKey(value);
  return PTT_KEY_CHOICES.find((choice) => choice.id === id) ?? PTT_KEY_CHOICES[0]!;
}

/** The key went down: does it start or continue a hold for the picked choice? A repeat of a held key is not a new press. */
export function holdKeyDown(id: unknown, event: PttKeyEvent): boolean {
  return pttKeyChoice(id).down(event);
}

/** The key went up: does it end a hold for the picked choice? */
export function holdKeyUp(id: unknown, event: PttKeyEvent): boolean {
  return pttKeyChoice(id).up(event);
}

/** The button and tooltip words for the picked key. */
export function pttKeyHint(id: unknown): string {
  const choice = pttKeyChoice(id);
  return `Hold to talk. ${choice.label} in this window, ${choice.accelerator.replace("Control", "Ctrl")} toggles from anywhere.`;
}

/** What the key handlers need from the session; every one is injected so the hold is tested with no window. */
export type HoldKeyDeps = {
  /** The stored key id (read at every event, so a change applies at once). */
  key: () => unknown;
  /** Auto is on AND the listen style is push-to-talk. Anywhere else the key is not read at all. */
  enabled: () => boolean;
  /** The talk key is held or toggled on right now. */
  active: () => boolean;
  press: () => void;
  release: () => void;
  /** A press, a release or a lost focus happened (the caller republishes its state). */
  changed: () => void;
  /** The first press of a hold (not a key repeat), for the voice log. */
  held?: () => void;
};

/**
 * The window's key handlers for the hold. Key down opens or continues the turn: a repeat of the held key is not a new
 * press and changes nothing. Key up ends it (the release tail then finishes the turn). Losing focus ends it too,
 * because the key-up will not arrive (the session calls `pttFocusLost`). Outside Auto with push-to-talk every handler
 * does nothing, so Chat and Manual never open the microphone through this key.
 */
export function createHoldKeyHandlers(deps: HoldKeyDeps) {
  return {
    /** Returns true when the event was the talk key and was taken (the caller stops its default). */
    down(event: PttKeyEvent): boolean {
      if (!deps.enabled() || !holdKeyDown(deps.key(), event)) return false;
      // A repeat of the held key is the same hold: it is taken (so the key types nothing) and starts nothing.
      if (event.repeat) return true;
      if (!deps.active()) {
        deps.held?.();
        deps.press();
        deps.changed();
      }
      return true;
    },
    up(event: PttKeyEvent): boolean {
      if (!deps.active() || !holdKeyUp(deps.key(), event)) return false;
      deps.release();
      deps.changed();
      return true;
    },
  };
}
