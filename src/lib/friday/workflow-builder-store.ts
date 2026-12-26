/**
 * The workflow being built: its draft, where it came from, what is open in the form, and undo and redo. It lives beside
 * the page, not in it, so the draft stays when the owner looks at another section or page, and Flow Studio can put a
 * drawing in it. Nothing here saves or runs.
 */
import type { WorkflowDraft } from "./brain/workflow-forge";

export type BuilderView = "form" | "diagram";

export type BuilderState = {
  draft: WorkflowDraft | null;
  /** The draft as it was opened or last saved: anything else is unsaved. */
  saved: WorkflowDraft | null;
  /** The step open in the form. */
  step: string;
  view: BuilderView;
  canUndo: boolean;
  canRedo: boolean;
  /** Something the owner should know about where this draft came from. */
  note: string;
  /** A save goes on (it may wait for his approval on another page), and what it said so far. */
  saving: boolean;
  log: { text: string; ok: boolean }[];
};

const LIMIT = 80;
/** Changes of one field within this time are one undo. */
const SAME_FIELD_MS = 1200;

const EMPTY: BuilderState = {
  draft: null,
  saved: null,
  step: "",
  view: "form",
  canUndo: false,
  canRedo: false,
  note: "",
  saving: false,
  log: [],
};

let state = EMPTY;
let past: WorkflowDraft[] = [];
let future: WorkflowDraft[] = [];
let last = { field: "", at: 0 };
const listeners = new Set<() => void>();

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function set(patch: Partial<BuilderState>): void {
  state = { ...state, ...patch, canUndo: past.length > 0, canRedo: future.length > 0 };
  for (const listener of [...listeners]) listener();
}

export const workflowBuilder = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: (): BuilderState => state,
  dirty: (): boolean => Boolean(state.draft) && !same(state.draft, state.saved),
  /** Opens a draft and forgets the steps back of the one before. `unsaved` marks one that is nowhere yet. */
  open(
    draft: WorkflowDraft,
    options: { unsaved?: boolean; note?: string; view?: BuilderView } = {},
  ) {
    past = [];
    future = [];
    last = { field: "", at: 0 };
    set({
      draft,
      saved: options.unsaved ? null : draft,
      step: "",
      log: [],
      note: options.note ?? "",
      ...(options.view ? { view: options.view } : {}),
    });
  },
  close() {
    past = [];
    future = [];
    set({ ...EMPTY, view: state.view });
  },
  /** One change. `field` joins the letters typed into one field into a single undo. */
  change(patch: Partial<WorkflowDraft>, field = "") {
    if (!state.draft) return;
    const next = { ...state.draft, ...patch };
    if (same(next, state.draft)) return;
    const now = Date.now();
    if (!field || field !== last.field || now - last.at > SAME_FIELD_MS)
      past = [...past, state.draft].slice(-LIMIT);
    last = { field, at: now };
    future = [];
    set({ draft: next });
  },
  undo() {
    const before = past.at(-1);
    if (!before || !state.draft) return;
    past = past.slice(0, -1);
    future = [state.draft, ...future];
    last = { field: "", at: 0 };
    set({ draft: before });
  },
  redo() {
    const [next, ...rest] = future;
    if (!next || !state.draft) return;
    past = [...past, state.draft];
    future = rest;
    last = { field: "", at: 0 };
    set({ draft: next });
  },
  pick: (step: string) => set({ step }),
  show: (view: BuilderView) => set({ view }),
  saving: (saving: boolean, log: BuilderState["log"] = []) => set({ saving, log }),
  /** The draft was saved under this id: it is the starting point now, and undo still works. */
  savedAs(id: string) {
    if (!state.draft) return;
    const draft = { ...state.draft, id };
    set({ draft, saved: draft, note: "" });
  },
};
