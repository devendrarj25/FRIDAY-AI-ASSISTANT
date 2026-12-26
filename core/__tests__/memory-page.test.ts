// @vitest-environment jsdom
/**
 * The Memory page as the owner uses it: one list out of both stores with nothing out of reach, search in three scripts,
 * pin, edit, correct, settle a contradiction, forget one with a way back and many without, teach, the index, privacy,
 * backup and upkeep. Every press ends in a change of the store, a notice or a disabled reason.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { MemoryPage } from "../../src/components/friday/memory/MemoryPage";
import { memoryRows, searchRows } from "../../src/components/friday/memory/memory-rows";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { brain } from "../../src/lib/friday/brain-engine";
import { vectorIndex } from "../../src/lib/friday/brain/vector-index";
import { preferences } from "../../src/lib/friday/preferences";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { teachDurable } from "../../src/lib/friday/self/memory-teach";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

beforeAll(async () => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  await import("../../src/components/friday/OwnerQuestionDialog");
});

let said: string[] = [];
let undo: (() => void) | undefined;
beforeEach(() => {
  memory.resetForTests();
  for (const record of [...brain.getSnapshot().memory]) brain.forget(record.id);
  memory.resetForTests();
  preferences.setToggle("memIncognito", false);
  preferences.setToggle("rememberChats", true);
  said = [];
  undo = undefined;
  for (const kind of ["success", "error", "info"] as const)
    vi.spyOn(toast, kind).mockImplementation(((message: string, options?: { action?: unknown }) => {
      said.push(`${kind}: ${message}`);
      undo = (options?.action as { onClick?: () => void } | undefined)?.onClick;
      return "";
    }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    [text(b), b.getAttribute("aria-label") ?? ""].some((n) =>
      typeof name === "string" ? n === name : name.test(n),
    ),
  ) ?? null;
async function fill(node: Element | null, value: string) {
  if (!node) throw new Error("no field");
  const proto =
    node instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement
      : node instanceof HTMLSelectElement
        ? HTMLSelectElement
        : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${text(document.body).slice(0, 1500)}`);
}
const open = async (at = "/memory") => {
  const view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(MemoryPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await settle(4);
  return view;
};
const panel = () => document.getElementById("memory-panel")!;
const dialog = () => document.querySelector('[role="dialog"],[role="alertdialog"]');
const items = () => memory.getSnapshot().items;
const seeds = () => items().length;
const teach = (title: string, words: string) => teachDurable("knowledge", title, words);
const search = () => document.querySelector('[aria-label="Search memory"]');

describe("one list", () => {
  it("never gives a record of the quick list the id of a durable one, also when both are made at one moment", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_900_000_000_000);
    for (let n = 0; n < 40; n += 1) {
      brain.remember("knowledge", `Quick ${n}`, `quick words ${n}`);
      teachDurable("knowledge", `Kept ${n}`, `kept words ${n}`);
    }
    const ids = memoryRows(memory.getSnapshot().items, brain.getSnapshot().memory).map(
      (row) => row.id,
    );
    expect(ids.length).toBeGreaterThan(40);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shows a record of both stores once, and every record can be reached", async () => {
    teach("Landlord", "The landlord is called Mr Sharma and lives in Pune.");
    brain.remember("knowledge", "Landlord", "The landlord is called Mr Sharma and lives in Pune.");
    brain.remember("project", "Only quick", "This one stands only in the quick list.");
    const rows = memoryRows(items(), brain.getSnapshot().memory);
    expect(rows.filter((row) => row.title === "Landlord")).toHaveLength(1);
    expect(rows.find((row) => row.title === "Only quick")!.place).toBe("Quick recall");
    for (let n = 0; n < 75; n += 1)
      teach(`Note ${n}`, `Shelf ${n * 11} holds box ${n * 7} of colour number ${n * 3}.`);
    const total = memoryRows(items(), brain.getSnapshot().memory).length;
    expect(total).toBeGreaterThan(60);
    const view = await open();
    await click(button(`Show all ${total}`));
    expect(panel().querySelectorAll("tbody tr")).toHaveLength(total);
    await view.unmount();
  });

  it("finds a record by its words, and one that is only in the quick list", () => {
    teach("Venue", "The review is held in the Pune office hall.");
    brain.remember("project", "Gate code place", "Written behind the calendar in the kitchen.");
    const rows = memoryRows(items(), brain.getSnapshot().memory);
    expect(searchRows(rows, "Pune office", items())[0]!.title).toBe("Venue");
    expect(searchRows(rows, "calendar kitchen", items()).map((row) => row.title)).toContain(
      "Gate code place",
    );
    expect(searchRows(rows, "qzxqzx", items())).toEqual([]);
    expect(
      items().every((row) => row.uses === 0),
      "looking is no use",
    ).toBe(true);
  });

  it("pins, edits with a way back, and corrects while the old version stays as history", async () => {
    const item = teach("Office day", "The team meets on Tuesday at ten.");
    const view = await open();
    await fill(search(), "team meets");
    await click(button("Pin Office day"));
    expect(items().find((row) => row.id === item.id)!.pinned).toBe(true);
    await click(button("Open Office day"));
    await until(() => dialog()?.querySelector("textarea"), "the sheet");
    expect(button("Update memory")!.disabled).toBe(true);
    await fill(dialog()!.querySelector("textarea"), "The team meets on Wednesday at ten.");
    await click(button("Update memory"));
    expect(items().find((row) => row.id === item.id)!.text).toContain("Wednesday");
    await act(async () => undo?.());
    expect(items().find((row) => row.id === item.id)!.text).toContain("Tuesday");
    await until(() => !dialog(), "the sheet closed");
    await click(button("Open Office day"));
    await until(() => dialog()?.querySelector("textarea"), "the sheet again");
    await fill(dialog()!.querySelector("textarea"), "The team meets on Friday at ten.");
    await click(button("Correct (keep history)"));
    expect(items().some((row) => row.text.includes("Friday"))).toBe(true);
    expect(items().some((row) => row.text.includes("Tuesday"))).toBe(true);
    await view.unmount();
  });

  it("refuses a secret in an edit and says why", async () => {
    const item = teach("Wifi", "The wifi box is in the hall.");
    const view = await open(`/memory?item=${item.id}`);
    await fill(dialog()!.querySelector("textarea"), "my password is hunter2secret");
    await click(button("Update memory"));
    expect(text(document.querySelector('[role="alert"]'))).toMatch(/not kept/);
    expect(items().find((row) => row.id === item.id)!.text).toContain("hall");
    await view.unmount();
  });

  it("forgets one record everywhere, and Undo teaches it again", async () => {
    const item = teach("Dentist", "The dentist opens at nine in the morning.");
    brain.remember("knowledge", "Dentist", "The dentist opens at nine in the morning.");
    const view = await open();
    await click(button("Forget Dentist"));
    expect(items().some((row) => row.id === item.id)).toBe(false);
    expect(brain.getSnapshot().memory.some((row) => row.title === "Dentist")).toBe(false);
    expect(said.at(-1)).toContain("Forgotten: Dentist");
    await act(async () => undo?.());
    await until(() => items().some((row) => row.title === "Dentist"), "the way back");
    expect(said.at(-1)).toContain("Back in memory");
    await view.unmount();
  });

  it("forgets many after a yes; pinned ones stay", async () => {
    teach("Parcel 1", "The blue parcel waits at the post office.");
    teach("Parcel 2", "Grandmother gets her medicine parcel on Mondays.");
    teach("Parcel 3", "A broken lamp went back to the shop as a parcel.");
    const keep = items().find((row) => row.title === "Parcel 2")!;
    memory.pin(keep.id);
    const view = await open();
    await fill(search(), "Parcel");
    await click(document.querySelector('[aria-label="Select all shown"]'));
    await click(button("Forget", document.querySelector('[role="toolbar"]')!));
    await until(() => dialog(), "the question");
    expect(text(dialog())).toContain("pinned one(s) stay");
    await click(button("Forget", dialog()!));
    await until(() => !items().some((row) => row.title === "Parcel 1"), "forgetting");
    expect(
      items()
        .filter((row) => row.title.startsWith("Parcel"))
        .map((row) => row.title),
    ).toEqual(["Parcel 2"]);
    await view.unmount();
  });

  it("lets the owner settle two records that disagree", async () => {
    const a = teach("Fee old", "The yearly fee of the club is four hundred.");
    const b = teach("Fee new", "Members pay six hundred each spring now.");
    memory.update(a.id, { contradiction: true, relatedIds: [b.id] });
    memory.update(b.id, { contradiction: true, relatedIds: [a.id] });
    const view = await open();
    const strip = document.querySelector('[aria-label="Needs attention"]')!;
    expect(text(strip)).toContain("2 memories disagree");
    await click(button("Settle them", strip));
    await until(() => panel().querySelectorAll("tbody tr").length === 2, "the two");
    await click(button("Open Fee new"));
    await until(() => button("The open one is right"), "the question");
    await click(button("The open one is right"));
    const now = (id: string) => items().find((row) => row.id === id)!;
    expect(now(a.id).tier).toBe("archived");
    expect(now(b.id)).toMatchObject({ contradiction: false, verified: true });
    await view.unmount();
  });

  it("the filters live in the address, and Clear filters brings all back", async () => {
    teach("Plain", "A plain record without a pin.");
    const view = await open("/memory?section=memories&status=pinned");
    expect(text(panel())).not.toContain("A plain record without a pin.");
    await click(button("Clear filters"));
    await until(() => text(panel()).includes("A plain record without a pin."), "the list");
    await view.unmount();
  });
});

describe("the other tabs", () => {
  it("teaches into the durable store and the index with one id", async () => {
    const add = vi.spyOn(vectorIndex, "add").mockResolvedValue(undefined as never);
    const view = await open("/memory?section=teach");
    expect(button("Save to memory")!.disabled).toBe(true);
    await fill(document.querySelector('input[aria-label="Title"]'), "Car service");
    await fill(
      document.querySelector('textarea[aria-label="What should FRIDAY remember?"]'),
      "The car goes to service every October.",
    );
    await click(button("Save to memory"));
    const kept = items().find((row) => row.title === "Car service")!;
    expect(kept).toMatchObject({ tier: "permanent", pinned: true, source: "teach" });
    expect(add.mock.calls.some((call) => call[3] === kept.id)).toBe(true);
    expect(brain.getSnapshot().memory.some((row) => row.title === "Car service")).toBe(true);
    await fill(document.querySelector('input[aria-label="Title"]'), "Key");
    await fill(
      document.querySelector('textarea[aria-label="What should FRIDAY remember?"]'),
      "my password is hunter2secret",
    );
    await click(button("Save to memory"));
    expect(text(document.querySelector('[role="alert"]'))).toContain("Not kept");
    await view.unmount();
  });

  it("says that off the record keeps nothing, and turns it off from there", async () => {
    preferences.setToggle("memIncognito", true);
    const view = await open("/memory?section=teach");
    expect(text(panel())).toContain("Off the record is on");
    await click(button("Turn it off", panel()));
    expect(preferences.getSnapshot().toggles["memIncognito"]).toBe(false);
    await view.unmount();
  });

  it("the index says why it cannot be used, and its buttons wait with that reason", async () => {
    const view = await open("/memory?section=index");
    for (const name of ["Sync to index", "Rebuild index", "Index folder", "Search index"]) {
      expect(button(name)!.disabled, name).toBe(true);
      expect(button(name)!.title, name).not.toBe("");
    }
    const was = vectorIndex.getSnapshot().autoSync;
    await click(panel().querySelector('[role="switch"][aria-label="Auto-sync"]'));
    expect(vectorIndex.getSnapshot().autoSync).toBe(!was);
    vectorIndex.setAutoSync(was);
    await view.unmount();
  });

  it("backs up, restores, compacts and clears working memory after a yes", async () => {
    teach("Kept", "This record goes into the backup.");
    memory.remember({ tier: "working", title: "Scratch", text: "Half a thought.", source: "chat" });
    const before = seeds();
    const view = await open("/memory?section=files");
    await click(button("Backup"));
    expect(said.at(-1)).toMatch(/record\(s\) backed up/);
    await click(button("Compact now"));
    await click(button("Hygiene now"));
    expect(said.slice(-2).every((line) => line.startsWith("success"))).toBe(true);
    await click(button("Clear working"));
    await until(() => dialog(), "the question");
    await click(button("Clear", dialog()!));
    await until(() => !items().some((row) => row.title === "Scratch"), "clearing");
    expect(seeds()).toBe(before - 1);
    await click(button("Clear working"));
    expect(said.at(-1)).toContain("empty already");
    await click(button("Restore"));
    await until(() => /restored|Nothing to restore|No backup/.test(said.at(-1) ?? ""), "restore");
    await view.unmount();
  });

  it("privacy shows its switches without a kernel, and a source is deleted after a yes", async () => {
    memory.remember({
      tier: "semantic",
      title: "Told",
      text: "He told this in chat.",
      source: "chat",
    });
    const view = await open("/memory?section=privacy");
    await click(panel().querySelector('[role="switch"][aria-label="Pause remembering chats"]'));
    expect(preferences.getSnapshot().toggles["rememberChats"]).toBe(false);
    await until(() => text(document.body).includes("Remembering chats is paused"), "the notice");
    await click(button("Go on"));
    expect(preferences.getSnapshot().toggles["rememberChats"]).toBe(true);
    await click(button("Delete everything from Chat"));
    await until(() => dialog(), "the question");
    expect(text(dialog())).toContain("everything from Chat");
    await click(button("Forget", dialog()!));
    await until(() => !items().some((row) => row.title === "Told"), "deleting");
    await view.unmount();
  });
});
