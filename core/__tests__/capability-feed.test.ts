/**
 * The capability list travels once. The main process and the window are joined here as they are in the app (every
 * answer is packed and unpacked), and the messages are counted and weighed.
 */
import { createRequire } from "node:module";
import { serialize, deserialize } from "node:v8";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCapabilityFeed,
  type CapabilityFeedSource,
} from "../../src/lib/friday/capability-feed";
import { capabilityCards, listCapabilities } from "../../src/lib/friday/capability-trees";

const require_ = createRequire(import.meta.url);
type Item = Record<string, unknown> & { id: string };
type MainFeed = {
  list: (since?: string) => Promise<Record<string, unknown>>;
  detail: (ids: string[]) => { items: Item[]; gone: string[] };
};
const main = require_("../../electron/capability-feed.cjs") as {
  CARD_FIELDS: string[];
  DETAIL_CHARS: number;
  createCapabilityFeed: (o: { read: () => Promise<unknown> }) => MainFeed;
};

const item = (n: number, more: Record<string, unknown> = {}): Item => ({
  id: `tools/x/t${n}`,
  tree: "tools",
  name: `Tool ${n}`,
  enabled: true,
  actions: [{ name: "run", params: { text: "p".repeat(900) } }],
  ...more,
});

function joined(count: number) {
  let items = Object.freeze(Array.from({ length: count }, (_, n) => item(n))) as Item[];
  const feed = main.createCapabilityFeed({
    read: async () => ({ items, counts: {}, scannedAt: 1, appRoot: null, workspaceRoot: null }),
  });
  const sent: { kind: "list" | "detail"; bytes: number; answer: Record<string, unknown> }[] = [];
  const over = (kind: "list" | "detail", answer: unknown) => {
    const packed = serialize(answer);
    const copy = deserialize(packed) as Record<string, unknown>;
    sent.push({ kind, bytes: packed.length, answer: copy });
    return copy as never;
  };
  const source: CapabilityFeedSource = {
    list: async (since) => over("list", await feed.list(since)),
    detail: async (ids) => over("detail", feed.detail(ids)),
  };
  return {
    feed,
    source,
    sent,
    window: createCapabilityFeed(source),
    set: (next: Item[]) => {
      items = Object.freeze(next) as Item[];
    },
    items: () => items,
  };
}

afterEach(() => {
  delete (globalThis as { window?: { friday?: unknown } }).window?.friday;
});

describe("the capability feed", () => {
  it("answers ten readers after one change with one message and one shared object", async () => {
    const { window, sent } = joined(30);
    const all = await Promise.all(Array.from({ length: 10 }, () => window.cards()));
    expect(sent).toHaveLength(1);
    expect(new Set(all).size).toBe(1);
    expect(all[0]!.items).toHaveLength(30);
  });

  it("sends no item twice while nothing changed, whoever asks", async () => {
    const { window, sent } = joined(30);
    const first = await window.index();
    const before = sent.length;
    expect(await window.index()).toBe(first);
    expect(await window.cards()).toBe(await window.cards());
    expect(sent.slice(before).map((m) => m.answer["same"])).toEqual([true, true, true]);
    expect(sent.slice(before).every((m) => m.bytes < 200)).toBe(true);
  });

  it("brings the full items in short messages and never in the card list", async () => {
    const { window, sent, items } = joined(700);
    const index = await window.index();
    expect(index!.items).toEqual(items());
    const [list, ...details] = sent;
    expect(JSON.stringify(list!.answer)).not.toContain("params");
    expect(details.length).toBeGreaterThan(2);
    expect(details.every((m) => m.bytes < main.DETAIL_CHARS * 1.2)).toBe(true);
  });

  it("sends only what changed, keeps the other objects, and drops what is gone", async () => {
    const { window, sent, set, items } = joined(20);
    const before = await window.index();
    sent.length = 0;
    // A rescan makes new objects of the same content: only the one switched off is news.
    set(items().map((one) => ({ ...one, enabled: one.id !== "tools/x/t3" })));
    const after = await window.index();
    expect(sent.map((m) => m.kind)).toEqual(["list", "detail"]);
    expect(sent[0]!.answer["cards"]).toHaveLength(1);
    expect(after!.items[3]!.enabled).toBe(false);
    expect(after!.items[4]).toBe(before!.items[4]);
    set(items().filter((one) => one.id !== "tools/x/t0"));
    expect((await window.index())!.items.map((one) => one.id)).toEqual(items().map((o) => o.id));
  });

  it("starts anew when the main process does not know the revision", async () => {
    const one = joined(3);
    const other = joined(2);
    const window = createCapabilityFeed({
      list: (since) => (since ? other : one).source.list(since),
      detail: (ids) => other.source.detail(ids),
    });
    expect((await window.cards())!.items).toHaveLength(3);
    expect((await window.cards())!.items).toHaveLength(2);
  });

  it("gives who asks after a change the list after the change, also while an older read runs", async () => {
    const { source, set } = joined(2);
    let open = () => {};
    let first = true;
    const window = createCapabilityFeed({
      ...source,
      list: async (since) => {
        const answer = await source.list(since);
        if (first) await new Promise<void>((resolve) => (open = resolve));
        first = false;
        return answer;
      },
    });
    const early = window.cards();
    await vi.waitFor(() => expect(open.length).toBe(1));
    set([item(1), item(2), item(3)]);
    const late = window.cards();
    open();
    expect((await early)!.items).toHaveLength(2);
    expect((await late)!.items).toHaveLength(3);
  });

  it("keeps what is held when the desktop gives no answer, and takes the whole list of an older one", async () => {
    let answer: unknown = { items: [item(1)], counts: {}, scannedAt: 1 };
    const window = createCapabilityFeed({
      list: async () => answer as never,
      detail: async () => null,
    });
    expect((await window.index())!.items).toHaveLength(1);
    answer = null;
    expect(await window.index()).toBeNull();
  });

  it("names the same card fields on both sides", async () => {
    const fs = await import("node:fs");
    const text = fs.readFileSync("src/lib/friday/capability-feed.ts", "utf8");
    const type = text.slice(text.indexOf("export type CapabilityCard "), text.indexOf(">;"));
    expect([...type.matchAll(/\| "(\w+)"/g)].map((m) => m[1])).toEqual(main.CARD_FIELDS);
  });
});

describe("the readers of the feed", () => {
  it("wakes the screens that show cards only when a card changed", async () => {
    const { source, set, items } = joined(4);
    const host = globalThis as unknown as { window?: Record<string, unknown> };
    host.window ??= globalThis as unknown as Record<string, unknown>;
    let changed = () => {};
    host.window["friday"] = {
      isDesktop: true,
      listCapabilities: (ask: { since: string }) => source.list(ask.since),
      capabilityDetail: source.detail,
      onCapabilitiesChanged: (cb: () => void) => ((changed = cb), () => undefined),
    };
    capabilityCards.reset();
    const seen = vi.fn();
    const stop = capabilityCards.subscribe(seen);
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
    changed();
    await capabilityCards.refresh();
    expect(seen).toHaveBeenCalledTimes(1);
    set(items().map((one, n) => (n ? one : { ...one, enabled: false })));
    changed();
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(2));
    expect((await listCapabilities())!.items[0]!.enabled).toBe(false);
    stop();
    capabilityCards.reset();
  });
});
