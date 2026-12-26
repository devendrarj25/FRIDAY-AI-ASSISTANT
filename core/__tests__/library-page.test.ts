// @vitest-environment jsdom
/**
 * The Library, pressed like the owner presses it, on real files: his files, his collections and the ready-made ones. Each
 * button changes what is really on the disk, says how it went, and what removes something asks first.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { LibraryPage } from "../../src/components/friday/library/LibraryPage";
// Loaded with the first question in the app; here before the tests, so none waits for it.
import "../../src/components/friday/OwnerQuestionDialog";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { brain } from "../../src/lib/friday/brain-engine";
import { collections } from "../../src/lib/friday/collections";
import { library } from "../../src/lib/friday/library-engine";
import { byLabel, click, mountInRouter, settle, visibleNames } from "./helpers/dom-mount";
import { filesDesktop } from "./helpers/files-desktop";

let desk: ReturnType<typeof filesDesktop>;
let page: Awaited<ReturnType<typeof mountInRouter>>;
const said: string[] = [];
const wait = async (ms = 60) => {
  await settle(3);
  await act(async () => {
    await new Promise((next) => setTimeout(next, ms));
  });
  await settle(3);
};
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await settle(2);
    check();
  }, 8000);
const open = async (at: string) => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(LibraryPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await wait();
};
const names = () => visibleNames(document.body);
const button = (name: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("button"))
    .filter(
      (b) =>
        (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim() === name,
    )
    .at(-1);
const press = async (name: string) => {
  await until(() => expect(button(name), name).toBeTruthy());
  expect(button(name)!.hasAttribute("disabled"), `“${name}” is disabled`).toBe(false);
  await click(button(name));
  await wait();
};
const tab = async (name: string) => {
  const node = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
    .filter((t) => (t.textContent ?? "").trim().startsWith(name))
    .at(-1);
  await click(node);
  await wait();
};
const type = async (label: string, value: string) => {
  const field = byLabel(document.body, label) as HTMLInputElement;
  expect(field, label).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const choose = async (label: string, value: string) => {
  const field = byLabel(document.body, label) as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await wait();
};
const mine = () => desk.store.list().items.filter((row: { builtIn?: boolean }) => !row.builtIn);

beforeEach(() => {
  desk = filesDesktop();
  library.resetForTests();
  collections.resetForTests();
  said.length = 0;
  for (const level of ["success", "error", "warning", "info"] as const)
    vi.spyOn(toast, level).mockImplementation(
      (text) => (said.push(`${level}: ${String(text)}`), 1),
    );
});
afterEach(async () => {
  await page.unmount();
  document.body.innerHTML = "";
  desk.close();
  vi.restoreAllMocks();
});

it("lists the files, filters by the tiles, and does what each button says", async () => {
  desk.library.ingest({ name: "lease.txt", text: "The notice period is two months." });
  desk.library.ingest({
    name: "broken.pdf",
    bytes: Buffer.from("no pdf"),
    extract: { error: "This PDF could not be opened", text: "" },
  });
  desk.library.ingest({ name: "photo.png", bytes: Buffer.from("png") });
  await open("/library");
  await until(() => expect(names()).toContain("3 shown of 3"));
  await click(
    Array.from(document.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Needs attention: 1"),
    ),
  );
  await wait();
  expect(names()).toContain("1 shown of 3");
  expect(names()).toContain("broken.pdf");
  await press("Clear filters");

  await press("Use in Auto Mode: lease.txt");
  expect(
    desk.library.list().items.find((row: { name: string }) => row.name === "lease.txt")
      .pinnedForAuto,
  ).toBe(true);
  await press("Details: lease.txt");
  await until(() => expect(names()).toContain("The notice period is two months."));
  await press("Teach");
  expect(said.at(-1)).toBe("success: Taught lease.txt: 1 part in memory.");
  await press("Reveal");
  expect(desk.state.opened).toHaveLength(1);
  const send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true } as never);
  await press("Analyse");
  expect(send.mock.calls[0]![0]).not.toContain("lease.txt");
  expect(send.mock.calls[0]![1]).toMatchObject({ promptOrigin: "typed" });
  expect(String(send.mock.calls[0]![1]!.extra)).toContain("The notice period");
});

it("counts every collection the list shows, in the tile and in the tab", async () => {
  await open("/library?section=collections");
  await until(() => expect(names()).toMatch(/\d+ shown of \d+/));
  const listed = collections.getSnapshot().items.length;
  expect(listed).toBeGreaterThan(0);
  const tile = Array.from(document.querySelectorAll("button")).find((b) =>
    b.getAttribute("aria-label")?.startsWith("Collections:"),
  );
  expect(tile?.getAttribute("aria-label")).toMatch(new RegExp(`^Collections: ${listed},`));
  expect(names()).toContain(`${listed} shown of ${listed}`);
});

it("deletes only after a yes, names the collection that uses the file, and says when a file is held", async () => {
  const { item } = desk.library.ingest({ name: "lease.txt", text: "Two months." });
  await desk.store.change("create", { name: "Contracts", sources: [item.id] });
  await open("/library");
  await press("Select lease.txt");
  await press("Delete");
  await until(() => expect(names()).toContain("Used in: Contracts."));
  await press("Cancel");
  expect(desk.library.list().items).toHaveLength(1);

  desk.state.fail = "libraryDelete";
  await press("Delete");
  await until(() => expect(names()).toContain("Used in: Contracts."));
  await press("Delete");
  await until(() =>
    expect(said.at(-1)).toMatch(/error: Not deleted: lease\.txt: the disk is asleep/),
  );
  expect(names()).toContain("1 shown of 1");

  desk.state.fail = "";
  await press("Delete");
  await until(() => expect(names()).toContain("Used in: Contracts."));
  await press("Delete");
  await until(() => expect(desk.library.list().items).toHaveLength(0));
});

it("makes a ready-made collection, finds its files by name, asks it, gives it, and takes it back", async () => {
  desk.put("electricity bill oct.txt", "Electricity bill for October. Amount due 2340 rupees.");
  desk.put("holiday.txt", "The sea was calm.");
  await open("/library?section=ready");
  await press("Make Home papers");
  await until(() => expect(names()).toContain("electricity bill oct.txt"));
  expect(names()).not.toContain("holiday.txt");
  await press("Tick electricity bill oct.txt");
  await press("Add 1");
  await until(() =>
    expect(mine()[0]).toMatchObject({ name: "Home papers", files: 1, private: true }),
  );

  await tab("Ask");
  await type("Question to Home papers", "how much is the electricity bill");
  await press("Look");
  await until(() => expect(names()).toContain("2340 rupees"));
  await press("Open electricity bill oct.txt");
  expect(desk.state.opened.at(-1)).toContain("electricity bill oct.txt");

  await tab("Given to");
  await press("Use it in Chat and Auto mode");
  await until(() => expect(mine()[0].given).toEqual([{ kind: "chat", id: "" }]));
  await choose("Kind that gets it", "agent");
  await choose("Which agent gets it", "agents/system/research");
  await until(() => expect(mine()[0].given).toHaveLength(2));
  await press("Take back from Research");
  await until(() => expect(mine()[0].given).toHaveLength(1));
});

it("adds files, a folder, a page and a Library file, keeps the mark, takes one out, and says why one was refused", async () => {
  const kept = desk.library.ingest({ name: "lease.txt", text: "Two months." });
  await desk.store.change("create", { name: "Site" });
  await open("/library?section=collections&item=site");
  desk.state.picked = [desk.put("plan.txt", "The gate is blue."), desk.put("film.mp4", "x")];
  await press("Add files");
  await until(() => expect(mine()[0].files).toBe(1));
  expect(said.some((line) => /film\.mp4.*cannot read words/.test(line))).toBe(true);
  desk.state.picked = [desk.docs];
  await press("Add a folder");
  await until(() => expect(mine()[0].sources).toHaveLength(2));
  await press("Add a web page");
  desk.state.web["https://example.com/rates"] =
    "<html><title>Rates</title><p>The rate for a mason is nine hundred rupees a day.</p></html>";
  await until(() =>
    expect(
      byLabel(document.body, "Address of the page") ??
        document.querySelector("[role=dialog] input"),
    ).toBeTruthy(),
  );
  const field = Array.from(document.querySelectorAll<HTMLInputElement>("input"))
    .filter((i) => i.placeholder === "https://")
    .at(-1)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "https://example.com/rates",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Add");
  await until(() => expect(names()).toContain("Rates"));
  await choose("Add a file of the Library", kept.item.id);
  await until(() => expect(mine()[0].sources).toHaveLength(4));

  await press("Keep plan.txt on this PC");
  await until(() => expect(mine()[0].sources[0].private).toBe(true));
  await press("Take plan.txt out");
  await until(() => expect(mine()[0].sources).toHaveLength(3));
});

it("renames, saves and loads the list, removes with a way back, and deletes for good only after a yes", async () => {
  await desk.store.change("create", { name: "Trip" });
  await open("/library?section=collections&item=trip");
  await tab("Settings");
  const [name] = document.querySelectorAll<HTMLInputElement>("[role=tabpanel] form input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      name,
      "Goa trip",
    );
    name!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save");
  await until(() => expect(mine()[0].name).toBe("Goa trip"));
  await press("Save to a file");
  expect(desk.state.saved.items).toHaveLength(1);
  await press("Remove");
  await until(() => expect(names()).toContain("Remove Goa trip?"));
  await press("Remove");
  await until(() => expect(mine()).toHaveLength(0));
  await press("Bring back Goa trip");
  await until(() => expect(mine()).toHaveLength(1));
  await desk.store.change("remove", { id: "trip" });
  await act(() => collections.load());
  await press("Delete Goa trip for good");
  await press("Delete for good");
  await until(() => expect(desk.store.list().removed).toHaveLength(0));
  await press("Load list");
  await until(() => expect(mine()[0].name).toBe("Goa trip"));
});

it("shows a source that cannot be read on top, with the button that reads it again", async () => {
  const file = desk.put("gone.txt", "words");
  await desk.store.change("create", { name: "Old", sources: [file] });
  const fs = await import("node:fs");
  fs.rmSync(file);
  await desk.store.refresh({ id: "old" });
  await open("/library");
  await until(() => expect(names()).toContain("Old: 1 source could not be read"));
  desk.put("gone.txt", "words again");
  await press("Read again");
  await until(() => expect(names()).not.toContain("could not be read"));
});

it("says why the list is missing and tries again, and what a browser cannot do", async () => {
  desk.state.fail = "collectionsList";
  await open("/library?section=collections");
  await until(() => expect(names()).toContain("the disk is asleep"));
  desk.state.fail = "";
  await click(Array.from(document.querySelectorAll("[role=alert] button")).at(-1));
  await until(() => expect(names()).toContain("FRIDAY guide"));
  await page.unmount();
  document.body.innerHTML = "";
  delete (window as { friday?: unknown }).friday;
  collections.resetForTests();
  await open("/library?section=collections");
  await until(() => expect(names()).toContain("Collections are kept by the desktop app"));
});
