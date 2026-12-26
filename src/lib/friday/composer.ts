/**
 * FRIDAY · shared composer context
 *
 * One canonical place holding what the owner attached to the next turn:
 * capabilities (skills, agents, tools, workflows, modules, plugins,
 * connectors) and pinned models. Both the typed chat dock and the voice
 * (auto mode) pipeline read from here, so a turn spoken aloud carries exactly
 * the same context as a typed one — continuity across manual and auto mode.
 *
 * Selections survive restarts and are pruned automatically: an entry whose
 * capability no longer exists (plugin removed, model uninstalled) is dropped
 * the next time the live catalog is published.
 *
 * It also keeps what the owner was writing: the words in the box, the files
 * beside them, the message he is editing and the one line that waits for the
 * running turn. None of it lives in a component, so switching Manual and Auto,
 * or opening another page, loses nothing.
 */
import {
  droppedNotice,
  fitAttachments,
  MAX_FILES,
  readAttachments,
  type Attachment,
} from "./attachments";
import { looksSensitive } from "./brain/memory-policy";
import { capabilityDirective, type Capability } from "./capabilities";
import { modelRegistry } from "./model-registry";
import { warmForTyping } from "./pc-model-plan";
import { readLocalState, registerFlush, writeState } from "./persist";
import { shouldRememberChats } from "./settings-runtime";

const KEY = "friday.composer.attached.v1";
const DRAFT_KEY = "friday.composer.draft.v1";
/** The words are kept on this PC once typing rests this long; no key press writes a file. */
const DRAFT_SAVE_MS = 800;
/** The longest draft kept over a restart (a pasted book stays in the box, not in the store). */
const DRAFT_KEEP_MAX = 20_000;

/** The line that waits for the running turn, with the files that go with it. */
export type QueuedLine = { text: string; files: Attachment[]; surface: "chat" | "voice" };

/** What goes with the next turn besides the words. One object until something in it changes. */
export type ComposerTurn = {
  files: Attachment[];
  /** Files still being read: a send waits for them, so a file never rides on the next message. */
  reading: number;
  /** The message the box is editing (its words went back into it), or null. */
  editing: string | null;
  queued: QueuedLine | null;
};

class ComposerStore {
  private selected: Capability[] = [];
  private listeners = new Set<() => void>();
  private loaded = false;
  private turn: ComposerTurn = { files: [], reading: 0, editing: null, queued: null };
  private words: string | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    if (typeof window === "undefined") return;
    const saved = readLocalState<Capability[]>(KEY);
    if (Array.isArray(saved)) this.selected = saved.filter((c) => c && typeof c.id === "string");
  }

  getSnapshot = (): Capability[] => {
    this.load();
    return this.selected;
  };

  subscribe = (fn: () => void) => {
    this.load();
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private commit(next: Capability[]) {
    this.selected = next;
    writeState(KEY, next);
    this.listeners.forEach((fn) => fn());
  }

  has(id: string): boolean {
    return this.getSnapshot().some((c) => c.id === id);
  }

  toggle(cap: Capability) {
    const list = this.getSnapshot();
    this.commit(
      list.some((c) => c.id === cap.id) ? list.filter((c) => c.id !== cap.id) : [...list, cap],
    );
  }

  detach(id: string) {
    this.commit(this.getSnapshot().filter((c) => c.id !== id));
  }

  clear() {
    if (!this.getSnapshot().length) return;
    this.commit([]);
  }

  /** Drop attachments that no longer exist in the live catalog. */
  reconcile(live: Capability[]) {
    const known = new Map(live.map((c) => [c.id, c] as const));
    const current = this.getSnapshot();
    if (!current.length || !known.size) return;
    const next = current.filter((c) => known.has(c.id)).map((c) => known.get(c.id) ?? c);
    if (next.length === current.length && next.every((c, i) => c === current[i])) return;
    this.commit(next);
  }

  /* ------------------------------------------------ the words in the box */

  /** The words in the box. Reading and writing them wakes nobody: a key press must not draw the page. */
  draft(): string {
    if (this.words === null) {
      const saved = typeof window === "undefined" ? null : readLocalState<unknown>(DRAFT_KEY);
      this.words = typeof saved === "string" ? saved : "";
    }
    return this.words;
  }

  setDraft(text: string) {
    if (this.words === text) return;
    if (!this.words && text) warmForTyping();
    this.words = text;
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(this.saveDraft, DRAFT_SAVE_MS);
  }

  /** A password or a key in the box is never written down (nor anything while chats are not remembered). */
  private saveDraft = () => {
    if (this.draftTimer === null) return;
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    const text = this.words ?? "";
    const keep =
      text.length <= DRAFT_KEEP_MAX && shouldRememberChats() && !(text && looksSensitive(text));
    writeState(DRAFT_KEY, keep ? text : "");
  };

  flushDraft = () => this.saveDraft();

  /* ------------------------------------------- the files, the edit, the line that waits */

  getTurn = (): ComposerTurn => this.turn;

  private setTurn(patch: Partial<ComposerTurn>) {
    this.turn = { ...this.turn, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  /**
   * Read files (picked, pasted or dropped) for the next message. Their content is read here, so FRIDAY analyses what
   * is in them, not their names. Returns one line when some did not fit, else null.
   */
  addFiles(list: Iterable<File>): string | null {
    const all = [...list];
    if (!all.length) return null;
    const { take, dropped } = fitAttachments(
      this.turn.files.length + this.turn.reading,
      all.length,
    );
    const picked = all.slice(0, take);
    if (picked.length) {
      this.setTurn({ reading: this.turn.reading + picked.length });
      void readAttachments(picked)
        .catch(() => [] as Attachment[])
        .then((items) =>
          this.setTurn({
            files: [...this.turn.files, ...items],
            reading: Math.max(0, this.turn.reading - picked.length),
          }),
        );
    }
    return droppedNotice(dropped);
  }

  /** A file FRIDAY already has (the Library): it goes with the next message without being read again. */
  addAttachment(item: Attachment): string | null {
    if (item.libraryId && this.turn.files.some((f) => f.libraryId === item.libraryId)) return null;
    const { take, dropped } = fitAttachments(this.turn.files.length + this.turn.reading, 1);
    if (take) this.setTurn({ files: [...this.turn.files, item] });
    return droppedNotice(dropped);
  }

  removeFile(id: string) {
    this.setTurn({ files: this.turn.files.filter((f) => f.id !== id) });
  }

  clearFiles() {
    if (this.turn.files.length) this.setTurn({ files: [] });
  }

  setEditing(id: string | null) {
    if (this.turn.editing !== id) this.setTurn({ editing: id });
  }

  /** The words and the files of this message went out: the box is empty again. */
  sent() {
    this.setDraft("");
    this.flushDraft();
    this.setTurn({ files: [], editing: null });
  }

  /** Keep one line for when the running turn is done. A second one joins it, so no word is lost. */
  queue(text: string, surface: QueuedLine["surface"] = "chat") {
    const held = this.turn.queued;
    this.setTurn({
      queued: {
        text: held ? `${held.text}\n${text}` : text,
        files: [...(held?.files ?? []), ...this.turn.files].slice(0, MAX_FILES),
        surface: held?.surface ?? surface,
      },
      files: [],
      editing: null,
    });
    this.setDraft("");
    this.flushDraft();
  }

  /** The line that waited, once: whoever takes it sends it. */
  takeQueued(): QueuedLine | null {
    const held = this.turn.queued;
    if (held) this.setTurn({ queued: null });
    return held;
  }

  /** The line that waited goes back into the box (its turn was stopped or failed, or he pressed it). Returns the words. */
  unqueue(): string {
    const held = this.turn.queued;
    if (!held) return this.draft();
    const typed = this.draft();
    const words = typed.trim() ? `${held.text}\n${typed}` : held.text;
    this.setTurn({ queued: null, files: [...held.files, ...this.turn.files].slice(0, MAX_FILES) });
    this.setDraft(words);
    return words;
  }

  /** The instruction block + pinned model ids for the next turn. */
  directive(): { extra: string; modelIds: string[] } {
    const { extra, modelIds } = capabilityDirective(this.getSnapshot());
    const pinned = [...new Set([...modelIds, ...modelRegistry.selectedIds()])];
    return { extra, modelIds: pinned };
  }
}

export const composer = new ComposerStore();
registerFlush(composer.flushDraft);
