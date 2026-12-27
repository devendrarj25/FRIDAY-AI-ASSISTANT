/**
 * The window's one copy of the capability list (its other half is electron/capability-feed.cjs).
 *
 * Whoever asks, asks with the revision held here: nothing changed is one small answer, and a change brings only the
 * cards that changed. The full items (actions, steps, schemas, texts) are fetched for the readers that need them, in
 * short answers one after another, and only those that are new: the 1.7 MB of the whole list never arrive in one piece.
 * An older main process, and a stand-in without a revision, answers the whole list; it is then used as it comes.
 */
import { desktopApi, safeCall } from "./desktop";
import type { CapabilityIndex, CapabilityItem } from "./capability-trees";

/** What a list row, a count or a tile shows of an item (`CARD_FIELDS` in the main process). */
export type CapabilityCard = Pick<
  CapabilityItem,
  | "id"
  | "tree"
  | "segment"
  | "origin"
  | "name"
  | "version"
  | "summary"
  | "category"
  | "risk"
  | "enabled"
  | "configured"
  | "updatedAt"
  | "status"
  | "provenance"
  | "hidden"
  | "recommended"
  | "stateSummary"
  | "untested"
  | "changedOnDisk"
  | "draft"
  | "schedule"
  | "uses"
  | "lastRun"
  | "success"
  | "health"
>;

type About = Omit<CapabilityIndex, "items">;
export type CapabilityCardIndex = About & { items: readonly CapabilityCard[] };

/** The answer to a question that named a revision. */
type FeedAnswer =
  | { same: true; rev: string }
  | (About & { same?: false; rev: string; all: boolean; cards: CapabilityCard[]; ids?: string[] });
type DetailAnswer = { items: CapabilityItem[]; gone: string[] };

type FeedApi = {
  listCapabilities?: (ask: { since: string }) => Promise<FeedAnswer | CapabilityIndex | null>;
  capabilityDetail?: (ids: string[]) => Promise<DetailAnswer | null>;
};
const api = () => desktopApi() as unknown as FeedApi | null;

export type CapabilityFeedSource = {
  list: (since: string) => Promise<FeedAnswer | CapabilityIndex | null>;
  detail: (ids: string[]) => Promise<DetailAnswer | null>;
};

const bridge: CapabilityFeedSource = {
  list: (since) =>
    safeCall<FeedAnswer | CapabilityIndex | null>(
      "capabilities:list",
      () => api()?.listCapabilities?.({ since }) ?? null,
      { fallback: null },
    ),
  detail: (ids) =>
    safeCall<DetailAnswer | null>(
      `capabilities:detail:${ids[0]}:${ids.length}`,
      () => api()?.capabilityDetail?.(ids) ?? null,
      { fallback: null },
    ),
};

/**
 * One run at a time. Everyone who asks in the same moment shares it; who asks while it runs gets the next one, because
 * the running one may have read the list before the change the asker knows of.
 */
function oneAtATime<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let justBegun = false;
  let next: Promise<T> | null = null;
  const start = (): Promise<T> => {
    const run = work();
    running = run;
    justBegun = true;
    queueMicrotask(() => (justBegun = false));
    const over = () => {
      if (running === run) running = null;
    };
    run.then(over, over);
    return run;
  };
  return () => {
    if (!running) return start();
    if (justBegun) return running;
    const again = () => {
      next = null;
      return running ?? start();
    };
    next ??= running.then(again, again);
    return next;
  };
}

export function createCapabilityFeed(source: CapabilityFeedSource = bridge) {
  let rev = "";
  let ids: string[] = [];
  let about: About | null = null;
  const cards = new Map<string, CapabilityCard>();
  const full = new Map<string, CapabilityItem>();
  let cardIndex: CapabilityCardIndex | null = null;
  let index: CapabilityIndex | null = null;

  const forget = () => {
    rev = "";
    ids = [];
    about = null;
    cards.clear();
    full.clear();
    cardIndex = null;
    index = null;
  };

  /** Asks what changed since the revision held here. False when there was no answer: what is held stays. */
  const pull = oneAtATime(async (): Promise<boolean> => {
    const answer = await source.list(rev);
    if (!answer) return false;
    if (!("rev" in answer)) {
      forget();
      if (!Array.isArray(answer.items)) return false;
      about = answer;
      index = answer;
      cardIndex = answer;
      return true;
    }
    if (answer.same) return true;
    if (answer.all) forget();
    for (const card of answer.cards) {
      cards.set(card.id, card);
      full.delete(card.id);
    }
    if (answer.ids) {
      ids = answer.ids;
      const listed = new Set(ids);
      for (const id of [...cards.keys()])
        if (!listed.has(id)) {
          cards.delete(id);
          full.delete(id);
        }
    }
    const { counts, scannedAt, appRoot, workspaceRoot } = answer;
    about = { counts, scannedAt, appRoot, workspaceRoot };
    rev = answer.rev;
    cardIndex = null;
    index = null;
    return true;
  });

  /** Fetches the full items that are missing here. False when an answer did not come. */
  const fill = oneAtATime(async (): Promise<boolean> => {
    for (;;) {
      const missing = ids.filter((id) => !full.has(id));
      if (!missing.length) return true;
      const answer = await source.detail(missing);
      if (!answer || (!answer.items.length && !answer.gone.length)) return false;
      for (const item of answer.items) if (cards.has(item.id)) full.set(item.id, item);
      if (answer.gone.length) {
        // Removed since the list was read; the next list says so too.
        const gone = new Set(answer.gone);
        ids = ids.filter((id) => !gone.has(id));
        cardIndex = null;
      }
      index = null;
    }
  });

  const heldCards = (): CapabilityCardIndex | null => {
    if (!cardIndex && about)
      cardIndex = { ...about, items: Object.freeze(ids.map((id) => cards.get(id)!)) };
    return cardIndex;
  };
  const heldIndex = (): CapabilityIndex | null => {
    if (!index && about)
      index = {
        ...about,
        items: Object.freeze(ids.map((id) => full.get(id)!)) as CapabilityItem[],
      };
    return index;
  };

  return {
    /** The cards as they are now, or null when the desktop did not answer. The same object while nothing changed. */
    async cards(): Promise<CapabilityCardIndex | null> {
      return (await pull()) ? heldCards() : null;
    },
    /** Every item in full as it is now, or null when the desktop did not answer. The same object while nothing changed. */
    async index(): Promise<CapabilityIndex | null> {
      if (!(await pull())) return null;
      if (index) return index;
      return (await fill()) ? heldIndex() : null;
    },
    reset: forget,
  };
}

export const capabilityFeed = createCapabilityFeed();
