/**
 * FRIDAY · Library collections (renderer)
 *
 * The page, chat, voice, agents and workflows read and change collections through this one store. The sets and the words
 * read from their files live in the main process (electron/library-collections.cjs); nothing is kept here but the last
 * list it answered. In a browser there is no desktop to keep them, so the store says so instead of pretending.
 */
import { nameSection } from "./brain/section-managers";
import { isDesktopApp } from "./desktop";

export type CollectionSourceKind = "library" | "file" | "folder" | "web";
export type CollectionTarget = {
  kind: "chat" | "agent" | "skill" | "workflow" | "project";
  id: string;
  name?: string;
};
export type CollectionSource = {
  id: string;
  kind: CollectionSourceKind;
  /** A path, an address or the id of a Library file. */
  ref: string;
  title: string;
  /** The owner's own mark. */
  private: boolean;
  addedAt: number;
  read?: {
    at: number;
    files: number;
    words: number;
    private?: boolean;
    left?: number;
    error?: string;
    note?: string;
  };
  state: "new" | "ok" | "note" | "problem";
  /** Marked by the owner, or its words read like private details. */
  keepsLocal: boolean;
};
export type Collection = {
  id: string;
  name: string;
  about: string;
  private: boolean;
  sources: CollectionSource[];
  given: CollectionTarget[];
  starter?: string;
  builtIn?: boolean;
  createdAt: number;
  updatedAt: number;
  asked: number;
  askedAt?: number;
  files: number;
  words: number;
  problems: number;
  unread: number;
  keepsLocal: boolean;
  questions: string[];
};
export type CollectionStarter = {
  id: string;
  name: string;
  about: string;
  private: boolean;
  belongs: string[];
  questions: string[];
  used: boolean;
};
export type CollectionPassage = {
  collection: { id: string; name: string };
  source: string;
  kind: CollectionSourceKind;
  /** The name of the document. */
  title: string;
  where: string;
  part: number;
  of: number;
  text: string;
  score: number;
  /** How many of the `asked` words of the question stand in it. */
  hits: number;
  asked: number;
  private: boolean;
  readAt: number;
};
export type CollectionSearch = {
  ok: boolean;
  passages: CollectionPassage[];
  heldBack: number;
  problems: { title: string; error: string }[];
  error?: string;
};
export type CollectionFound = {
  path?: string;
  library?: string;
  name: string;
  folder: string;
  why: string[];
};
/** A source as it is asked for: a path, an address, or a Library id. */
export type NewSource = string | { kind?: CollectionSourceKind; ref: string; private?: boolean };

export type CollectionAnswer = {
  ok: boolean;
  error?: string;
  item?: Collection;
  added?: CollectionSource[];
  refused?: { what: string; error: string }[];
  dropped?: CollectionSource[];
};
export type CollectionsState = {
  /** False in a browser: there is no desktop to keep them. */
  supported: boolean;
  loaded: boolean;
  loading: boolean;
  error: string;
  items: Collection[];
  removed: { id: string; name: string; removedAt: number }[];
  starters: CollectionStarter[];
  guideHidden: boolean;
};
type Change =
  "create" | "update" | "add" | "drop" | "mark" | "give" | "take" | "remove" | "restore" | "forget";

type SearchOptions = {
  ids?: string[];
  given?: CollectionTarget[];
  limit?: number;
  also?: string[];
  overview?: boolean;
  private?: boolean;
};
type Listed = Pick<CollectionsState, "items" | "removed" | "starters" | "guideHidden"> & {
  ok: boolean;
  error?: string;
};

/** What electron/preload.cjs offers for collections. */
export type CollectionsBridge = {
  collectionsList?: () => Promise<Listed>;
  collectionsChange?: (op: Change, input: Record<string, unknown>) => Promise<CollectionAnswer>;
  collectionsRefresh?: (options: {
    id?: string;
    sources?: string[];
    changedOnly?: boolean;
  }) => Promise<{
    ok: boolean;
    error?: string;
    read?: number;
    failed?: { title: string; error: string }[];
  }>;
  collectionsSearch?: (question: string, options: SearchOptions) => Promise<CollectionSearch>;
  collectionsSuggest?: (options: {
    id?: string;
    starter?: string;
    words?: string;
  }) => Promise<{ ok: boolean; error?: string; found?: CollectionFound[]; total?: number }>;
  collectionsPick?: (what: "files" | "folder") => Promise<string[]>;
  collectionsOpen?: (ref: string) => Promise<{ ok: boolean; error?: string }>;
  collectionsSaveFile?: (
    ids: string[],
  ) => Promise<{ ok: boolean; error?: string; path?: string; count?: number }>;
  collectionsLoadFile?: () => Promise<CollectionsImport>;
  collectionsImport?: (data: unknown) => Promise<CollectionsImport>;
};
export type CollectionsImport = {
  ok: boolean;
  error?: string;
  added?: string[];
  kept?: string[];
  lost?: string[];
};

const bridge = (): CollectionsBridge | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as CollectionsBridge | undefined);
const NO_DESKTOP = "Collections are kept by the desktop app.";
const reason = (error: unknown) => String((error as Error)?.message ?? error);

const empty = (): CollectionsState => ({
  supported: false,
  loaded: false,
  loading: false,
  error: "",
  items: [],
  removed: [],
  starters: [],
  guideHidden: false,
});

/** What FRIDAY knows of the collections, in one line for her self-model. */
export function collectionPicture(items: readonly Collection[]): string {
  const own = items.filter((row) => !row.builtIn);
  const part = (rows: readonly Collection[], what: string) =>
    rows.length
      ? `${what}: ${rows
          .slice(0, 6)
          .map((row) => row.name)
          .join(", ")}`
      : "";
  return [
    own.length
      ? `${own.length} ${own.length === 1 ? "collection" : "collections"} of the owner's files: ${own
          .slice(0, 8)
          .map((row) => row.name)
          .join(", ")}${own.length > 8 ? ` and ${own.length - 8} more` : ""}`
      : "no collection of the owner's files yet",
    part(
      items.filter((row) => row.given.length),
      "given to someone",
    ),
    part(
      own.filter((row) => row.keepsLocal),
      "kept on this PC",
    ),
    part(
      own.filter((row) => row.problems),
      "could not be read in full",
    ),
  ]
    .filter(Boolean)
    .join("; ");
}

class CollectionStore {
  private state = empty();
  private listeners = new Set<() => void>();
  private reading: Promise<void> | null = null;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getSnapshot = (): CollectionsState => this.state;
  private set(patch: Partial<CollectionsState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.listeners]) fn();
  }

  get supported(): boolean {
    return isDesktopApp() && Boolean(bridge()?.collectionsList);
  }

  /** Reads the list. A failed read keeps the last one and says why. */
  load(): Promise<void> {
    if (this.reading) return this.reading;
    const list = bridge()?.collectionsList;
    if (!list) {
      this.set({ supported: false, loading: false, loaded: true });
      return Promise.resolve();
    }
    this.set({ supported: true, loading: true });
    this.reading = list()
      .then((answer) => {
        if (!answer?.ok) throw new Error(answer?.error || "The list did not arrive.");
        const { items, removed, starters, guideHidden } = answer;
        this.set({
          items,
          removed,
          starters,
          guideHidden,
          loaded: true,
          loading: false,
          error: "",
        });
      })
      .catch((error: unknown) => this.set({ loading: false, error: reason(error) }))
      .finally(() => {
        this.reading = null;
      });
    return this.reading;
  }
  /** The list, read once. */
  async ready(): Promise<Collection[]> {
    if (!this.state.loaded || this.state.error) await this.load();
    return this.state.items;
  }

  /** One change, then the list as it is now. Never throws: a failure is in the answer. */
  async change(op: Change, input: Record<string, unknown>): Promise<CollectionAnswer> {
    const run = bridge()?.collectionsChange;
    if (!run) return { ok: false, error: NO_DESKTOP };
    try {
      const answer = await run(op, input);
      if (answer?.ok) await this.load();
      return answer ?? { ok: false, error: "No answer came." };
    } catch (error) {
      return { ok: false, error: reason(error) };
    }
  }

  async refresh(options: { id?: string; sources?: string[]; changedOnly?: boolean } = {}) {
    const run = bridge()?.collectionsRefresh;
    if (!run) return { ok: false, error: NO_DESKTOP };
    try {
      const answer = await run(options);
      await this.load();
      return answer;
    } catch (error) {
      return { ok: false, error: reason(error) };
    }
  }

  async search(question: string, options: SearchOptions): Promise<CollectionSearch> {
    const none = { ok: false, passages: [], heldBack: 0, problems: [] };
    const run = bridge()?.collectionsSearch;
    if (!run) return { ...none, error: NO_DESKTOP };
    try {
      return await run(question, options);
    } catch (error) {
      return { ...none, error: reason(error) };
    }
  }

  async suggest(options: { id?: string; starter?: string; words?: string }) {
    const run = bridge()?.collectionsSuggest;
    if (!run) return { ok: false, error: NO_DESKTOP };
    return run(options).catch((error: unknown) => ({ ok: false, error: reason(error) }));
  }
  async pick(what: "files" | "folder"): Promise<string[]> {
    return (await bridge()?.collectionsPick?.(what)) ?? [];
  }
  async open(ref: string): Promise<{ ok: boolean; error?: string }> {
    const run = bridge()?.collectionsOpen;
    if (!run) return { ok: false, error: NO_DESKTOP };
    return run(ref).catch((error: unknown) => ({ ok: false, error: reason(error) }));
  }
  async saveFile(ids: string[] = []) {
    const run = bridge()?.collectionsSaveFile;
    if (!run) return { ok: false, error: NO_DESKTOP };
    return run(ids).catch((error: unknown) => ({ ok: false, error: reason(error) }));
  }
  async loadFile(): Promise<CollectionsImport> {
    const run = bridge()?.collectionsLoadFile;
    if (!run) return { ok: false, error: NO_DESKTOP };
    const answer = await run().catch((error: unknown) => ({ ok: false, error: reason(error) }));
    if (answer.ok) await this.load();
    return answer;
  }

  /** For the one backup file of Settings: the owner's sets as they are now, without the words that were read. */
  exportNow(): unknown {
    // Not read yet: the file must not say there were none.
    if (!this.state.loaded || !this.state.supported) return undefined;
    return {
      kind: "friday-collections",
      version: 1,
      savedAt: Date.now(),
      items: this.state.items
        .filter((row) => !row.builtIn)
        .map(
          ({ id, name, about, private: own, given, starter, createdAt, updatedAt, sources }) => ({
            id,
            name,
            about,
            private: own,
            given,
            ...(starter ? { starter } : {}),
            createdAt,
            updatedAt,
            sources: sources.map(({ kind, ref, title, private: mark, addedAt }) => ({
              kind,
              ref,
              title,
              private: mark,
              addedAt,
            })),
          }),
        ),
    };
  }
  /** Sends the saved sets to the desktop, which checks each one; answers how many are new here. */
  importNow(data: unknown): number {
    const run = bridge()?.collectionsImport;
    const items = (data as { items?: unknown } | null)?.items;
    if (!run || !Array.isArray(items)) return 0;
    const have = new Set(this.state.items.map((row) => row.name.toLowerCase()));
    const fresh = items.filter((row) => {
      const name = String((row as { name?: unknown } | null)?.name ?? "").trim();
      return name && !have.has(name.toLowerCase());
    });
    if (fresh.length)
      void run(data).then(
        () => this.load(),
        () => undefined,
      );
    return fresh.length;
  }

  resetForTests(): void {
    this.state = empty();
    this.reading = null;
    this.listeners.clear();
  }
}

export const collections = new CollectionStore();

nameSection("collections", () => collections.getSnapshot().items.map((row) => row.name));
