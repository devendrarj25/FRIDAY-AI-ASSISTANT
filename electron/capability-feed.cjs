/**
 * What the window gets of the capability list, and no more than it needs.
 *
 * The whole list is about 1.7 MB: sent in one piece it holds the main thread and the window for tens of milliseconds,
 * and most readers ask for it again although nothing changed. Here the list has a revision. A reader that names the
 * revision it holds gets "same", or the cards of what changed since. A card is what a list row, a count or a tile
 * shows; the full item (its actions, steps, schemas and texts) is asked for by its id and leaves in short answers, so
 * no single message is a stall. `capabilities:list` without a question still answers the whole list, as before.
 */
const crypto = require("crypto");
const { isDeepStrictEqual } = require("util");
const { createSlicer } = require("./slice.cjs");

/** The fields of a card. `CapabilityCard` in src/lib/friday/capability-feed.ts names the same ones. */
const CARD_FIELDS = [
  "id",
  "tree",
  "segment",
  "origin",
  "name",
  "version",
  "summary",
  "category",
  "risk",
  "enabled",
  "configured",
  "updatedAt",
  "status",
  "provenance",
  "hidden",
  "recommended",
  "stateSummary",
  "untested",
  "changedOnDisk",
  "draft",
  "schedule",
  "uses",
  "lastRun",
  "success",
  "health",
];

/** One answer of full items carries about this much text: a millisecond or two to pack and to unpack. */
const DETAIL_CHARS = 200_000;
const MAX_IDS = 2000;

const cardOf = (item) => {
  const card = {};
  for (const field of CARD_FIELDS) if (item[field] !== undefined) card[field] = item[field];
  return card;
};

/**
 * `read()` answers the listing (`{items, counts, scannedAt, appRoot, workspaceRoot}`). While it hands out the same
 * `items` array nothing is compared; otherwise each item is compared with the one known, in slices.
 */
function createCapabilityFeed({ read, slicer = () => createSlicer() }) {
  // A new start of the app is a new series, so a revision of the last one is never taken for this one.
  const series = crypto.randomUUID().slice(0, 8);
  let rev = 0;
  /** id -> { item, at, chars }: `at` is the revision that brought this content. */
  let rows = new Map();
  let ids = [];
  let orderAt = 0;
  let source = null;
  let about = {};
  let running = null;

  async function take() {
    const listing = await read();
    if (listing.items === source) return;
    const budget = slicer();
    const next = rev + 1;
    const fresh = new Map();
    let changed = false;
    for (const item of listing.items) {
      const known = rows.get(item.id);
      if (known && (known.item === item || isDeepStrictEqual(known.item, item)))
        fresh.set(item.id, known);
      else {
        fresh.set(item.id, { item, at: next, chars: 0 });
        changed = true;
      }
      const wait = budget.check();
      if (wait) await wait;
    }
    const order = [...fresh.keys()];
    const moved = order.length !== ids.length || order.some((id, at) => id !== ids[at]);
    rows = fresh;
    source = listing.items;
    about = {
      counts: listing.counts,
      scannedAt: listing.scannedAt,
      appRoot: listing.appRoot,
      workspaceRoot: listing.workspaceRoot,
    };
    if (moved) {
      ids = order;
      orderAt = next;
    }
    if (changed || moved || rev === 0) rev = next;
  }

  /** One comparison at a time; a call that comes while one runs gets its own reading after it, shared by all who wait. */
  let queued = null;
  function sync() {
    if (!running) {
      running = take().finally(() => {
        running = null;
      });
      return running;
    }
    queued ??= running
      .catch(() => undefined)
      .then(() => {
        queued = null;
        return sync();
      });
    return queued;
  }

  const name = (number) => `${series}:${number}`;
  const heldBy = (since) => {
    const [kind, number] = String(since || "").split(":");
    const held = Number(number);
    return kind === series && Number.isInteger(held) && held > 0 && held <= rev ? held : 0;
  };

  return {
    /** `since` is the revision the reader holds, or empty for all cards. */
    async list(since) {
      await sync();
      const held = heldBy(since);
      if (held === rev) return { same: true, rev: name(rev) };
      const cards = [];
      for (const { item, at } of rows.values()) if (at > held) cards.push(cardOf(item));
      return {
        rev: name(rev),
        ...about,
        all: held === 0,
        cards,
        ...(held === 0 || orderAt > held ? { ids } : {}),
      };
    },
    /**
     * The full items of these ids, as many as one short message holds (at least one). `gone` names the ids that are on
     * the list no more; ids in neither are asked for again.
     */
    detail(wanted) {
      const items = [];
      const gone = [];
      let chars = 0;
      for (const raw of (Array.isArray(wanted) ? wanted : []).slice(0, MAX_IDS)) {
        const id = String(raw);
        const row = rows.get(id);
        if (!row) {
          gone.push(id);
          continue;
        }
        row.chars ||= JSON.stringify(row.item).length;
        if (items.length && chars + row.chars > DETAIL_CHARS) break;
        items.push(row.item);
        chars += row.chars;
      }
      return { items, gone };
    },
  };
}

module.exports = { CARD_FIELDS, DETAIL_CHARS, createCapabilityFeed };
