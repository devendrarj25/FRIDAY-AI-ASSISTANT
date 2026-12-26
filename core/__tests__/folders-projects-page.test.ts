// @vitest-environment jsdom
/**
 * Folders and Projects, pressed like the owner presses them, on real folders: every button changes what is on the disk or
 * says why not, and what deletes something asks first.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { act, createElement, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { FoldersPage } from "../../src/components/friday/folders/FoldersPage";
import { folderRows, shownFolders } from "../../src/components/friday/folders/folder-view";
// Loaded with the first question in the app; here before the tests, so none waits for it.
import "../../src/components/friday/OwnerQuestionDialog";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ProjectsPage } from "../../src/components/friday/projects/ProjectsPage";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { brain } from "../../src/lib/friday/brain-engine";
import { collections } from "../../src/lib/friday/collections";
import { refreshWorkspaceScan } from "../../src/lib/friday/desktop";
import { library } from "../../src/lib/friday/library-engine";
import { projectWorkspaces } from "../../src/lib/friday/project-workspace-engine";
import { fromScanResult } from "../../src/lib/friday/workspace";
import { byLabel, click, mountInRouter, settle, visibleNames } from "./helpers/dom-mount";
import { filesDesktop } from "./helpers/files-desktop";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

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
const open = async (Page: ComponentType, at: string) => {
  page = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(Page),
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
  const found = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
      .filter((t) => (t.textContent ?? "").trim().startsWith(name))
      .at(-1);
  await until(() => expect(found(), name).toBeTruthy());
  await click(found());
  await wait();
};
const type = async (label: string, value: string) => {
  const field = byLabel(document.body, label) as HTMLInputElement | HTMLTextAreaElement;
  expect(field, label).toBeTruthy();
  const kind = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(field, value);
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

beforeEach(() => {
  desk = filesDesktop();
  library.resetForTests();
  collections.resetForTests();
  projectWorkspaces.resetForTests();
  said.length = 0;
  for (const level of ["success", "error", "warning", "info"] as const)
    vi.spyOn(toast, level).mockImplementation(
      (text) => (said.push(`${level}: ${String(text)}`), 1),
    );
});
afterEach(async () => {
  await page?.unmount();
  document.body.innerHTML = "";
  desk.close();
  vi.restoreAllMocks();
});

describe("Folders", () => {
  it("lists each part by its short name with what it is for, filters, opens it, and says when it cannot", async () => {
    await act(async () => void (await refreshWorkspaceScan(true)));
    await open(FoldersPage, "/workspace");
    await until(() => expect(names()).toContain("3 shown of 3"));
    expect(names()).toContain("Your Library files and collections");
    await tab("Skipped");
    expect(names()).toContain("2 shown of 3");
    await press("Clear filters");
    await press("Open library");
    expect(desk.state.opened).toEqual(["library"]);
    await press("Open cache");
    expect(said.at(-1)).toMatch(/error: cache could not be opened/);
    await press("Library page for library");
    expect(page.path()).toBe("/library");
  });

  it("lets the list shrink with the window, so its last column never lies over another one", async () => {
    await act(async () => void (await refreshWorkspaceScan(true)));
    await open(FoldersPage, "/workspace");
    await until(() => expect(document.querySelector("table")).toBeTruthy());
    const table = document.querySelector("table")!;
    const heads = Array.from(table.querySelectorAll("th"), (th) => th.textContent);
    expect(heads).toEqual(["Folder", "What", "Files", "Sub-folders", "Index", "Do"]);
    // The last column is pinned over what does not fit; the cells of the shared table never wrap by themselves.
    const room = table.closest("[class~='@container']");
    expect(room, "the list measures its own width").toBeTruthy();
    expect(room!.className).toContain("[&_td:last-child]:static");
    expect(room!.className).toContain("[&_th:last-child]:static");
    for (const row of Array.from(table.querySelectorAll("tbody tr"))) {
      const [name, what, , , , buttons] = Array.from(row.children, (td) => td.firstElementChild!);
      expect(what!.classList).toContain("whitespace-normal");
      expect(what!.className).not.toMatch(/truncate|nowrap/);
      expect(name!.className).toMatch(/@max-\[[\d.]+rem\]:whitespace-normal/);
      expect(name!.className).toMatch(/@max-\[[\d.]+rem\]:break-words/);
      expect(name!.getAttribute("title")).toBeTruthy();
      expect(buttons!.className).toMatch(/@max-\[[\d.]+rem\]:flex-col/);
    }
  });

  it("creates what is missing after a yes, and says why a scan failed", async () => {
    await act(async () => void (await refreshWorkspaceScan(true)));
    await open(FoldersPage, "/workspace");
    await press("Create 1 missing");
    await press("Create");
    await until(() => expect(said.at(-1)).toBe("success: Created 1."));
    expect(names()).toContain("the layout is whole");
    desk.state.fail = "scanWorkspace";
    await press("Rescan now");
    expect(said.at(-1)).toBe("error: the disk is asleep");
    desk.state.fail = "";
    desk.state.exists = false;
    await press("Rescan now");
    await until(() => expect(names()).toContain("The FRIDAY folder could not be read"));
  });

  it("shows every folder that is made, each in words", () => {
    const load = createRequire(import.meta.url);
    const { requiredFolders } = load("../../electron/friday-contract.cjs") as {
      requiredFolders: () => string[];
    };
    const { scanWorkspace } = load("../../electron/workspace.cjs") as {
      scanWorkspace: (root: string) => Parameters<typeof fromScanResult>[0];
    };
    const root = makeTemp("friday folders & (1)-");
    for (const folder of requiredFolders())
      fs.mkdirSync(path.join(root, folder), { recursive: true });
    const rows = folderRows(fromScanResult(scanWorkspace(root)));
    const tops = new Set(requiredFolders().map((folder) => folder.split("/")[0]!));
    for (const top of [...tops].filter((name) => !name.startsWith("."))) {
      const row = rows.find((one) => one.name === top);
      expect(row, top).toBeTruthy();
      expect(row!.about, top).not.toBe("Your own folder");
    }
    // The daily copies are no source of an answer.
    expect(rows.find((one) => one.name === "backup")!.indexed).toBe(false);
    removeTemp(root);
  });

  it("reads Windows paths, and calls a folder it does not know the owner's own", () => {
    const rows = folderRows(
      fromScanResult({
        root: "D:\\FRIDAY",
        scannedAt: 1,
        folders: [
          {
            name: "logs",
            path: "D:\\FRIDAY\\logs",
            kind: "other",
            files: 3,
            subfolders: 0,
            indexed: false,
          },
          {
            name: "Site",
            path: "D:\\FRIDAY\\Site\\north",
            kind: "docs",
            files: 9,
            subfolders: 1,
            indexed: true,
          },
        ],
      }),
    );
    expect(rows.map((row) => row.name)).toEqual(["logs", "Site/north"]);
    expect(rows[1]!.about).toBe("Your own folder");
    expect(
      shownFolders(rows, { text: "failed", status: "all", kind: "all", sort: "name" }),
    ).toHaveLength(1);
    expect(
      shownFolders(rows, { text: "", status: "all", kind: "all", sort: "files" })[0]!.name,
    ).toBe("Site/north");
  });
});

describe("Projects", () => {
  const stored = () => desk.projects.list().items as Record<string, never>[];

  it("makes a project, keeps what is typed, and asks before leaving it unsaved", async () => {
    await open(ProjectsPage, "/projects");
    await until(() => expect(names()).toContain("No projects yet"));
    await type("Name of the new project", "Labour app");
    await press("New project");
    await until(() => expect(stored()[0]).toMatchObject({ name: "Labour app" }));
    await type("Work instructions", "Wages in rupees.");
    await press("Save instructions");
    await until(() => expect(stored()[0]).toMatchObject({ instructions: "Wages in rupees." }));
    await type("Work instructions", "Wages in rupees, no paise.");
    await press("Close");
    await until(() => expect(names()).toContain("Save the changes to Labour app?"));
    await press("Save");
    await until(() =>
      expect(stored()[0]).toMatchObject({ instructions: "Wages in rupees, no paise." }),
    );
    expect(names()).toContain("in use");
    await press("Stop using Labour app");
    expect(desk.projects.list().activeId).toBeNull();
    // A later change to it does not switch it on again.
    projectWorkspaces.save({ id: String(stored()[0]!["id"]), language: "x" } as never);
    await wait();
    expect(desk.projects.list().activeId).toBeNull();
  });

  it("refuses a folder that is FRIDAY's own and leaves no project behind", async () => {
    await open(ProjectsPage, "/projects");
    fs.mkdirSync(path.join(desk.root, "memory"));
    desk.state.folder = path.join(desk.root, "memory");
    await press("Open folder");
    expect(said.at(-1)).toMatch(/error: Refusing to use a protected FRIDAY folder/);
    expect(stored()).toHaveLength(0);
    desk.state.folder = desk.docs;
    await press("Open folder");
    await until(() => expect(stored()[0]).toMatchObject({ rootPath: desk.docs }));
  });

  it("holds facts, single sources and collections, and turns its sources into a collection it reads", async () => {
    desk.put("rates.txt", "A mason gets nine hundred rupees a day.");
    const { item } = desk.projects.save({ name: "Site", kind: "documents" });
    await open(ProjectsPage, `/projects?item=${item.id}`);
    await tab("Knowledge");
    await type("Title of the fact", "Gate");
    await type("Fact for this project", "The north gate opens at eight.");
    await press("Add + use in chat");
    await press("Pin Gate");
    await until(() =>
      expect(stored()[0]!["knowledge"]).toMatchObject([{ title: "Gate", pinned: true }]),
    );
    await tab("Sources");
    await type("Disk path or web address", path.join(desk.docs, "rates.txt"));
    await press("Add source");
    await until(() => expect(stored()[0]!["sources"]).toMatchObject([{ label: "rates.txt" }]));
    await press("Make a collection of them");
    await until(() => expect(names()).toContain("Site sources"));
    const found = await desk.store.search("what does a mason get a day", {
      given: [{ kind: "project", id: item.id }],
    });
    expect(found.passages[0].text).toContain("nine hundred");
    await press("Take back Site sources");
    await until(() =>
      expect(
        desk.store.list().items.find((row: { id: string }) => row.id === "site-sources").given,
      ).toEqual([]),
    );
    await choose("Use a collection in this project", "site-sources");
    await until(() => expect(names()).toContain("Take back Site sources"));
  });

  it("shows its files as text, says what it is, and sends its own facts with a question", async () => {
    const { item } = desk.projects.save({
      name: "Tool",
      kind: "python",
      instructions: "Use Python.",
    });
    fs.writeFileSync(path.join(item.rootPath, "requirements.txt"), "fastapi\n");
    fs.writeFileSync(path.join(item.rootPath, "logo.png"), "x");
    await open(ProjectsPage, `/projects?item=${item.id}`);
    await tab("Files");
    await press("requirements.txt");
    await until(() => expect(names()).toContain("fastapi"));
    await press("logo.png");
    expect(names()).toContain("This is not a text file");
    await tab("Runs");
    await press("Detect this folder");
    await until(() => expect(names()).toContain("Found requirements.txt: Python."));
    await tab("Chat");
    const send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true } as never);
    await press("Summarise context");
    expect(send.mock.calls[0]![1]).toMatchObject({ promptOrigin: "typed" });
    expect(String(send.mock.calls[0]![1]!.extra)).toContain("Use Python.");
  });

  it("copies, archives, protects and deletes, with a yes before the last", async () => {
    const { item } = desk.projects.save({ name: "Old", kind: "other" });
    await open(ProjectsPage, `/projects?item=${item.id}`);
    await press("Auto Mode hands-off this project");
    await until(() => expect(stored()[0]).toMatchObject({ handsOffAuto: true }));
    await press("Duplicate");
    await until(() => expect(stored()).toHaveLength(2));
    const roots = stored().map((row) => String(row["rootPath"]));
    expect(new Set(roots).size).toBe(2);
    expect(roots.every((root) => fs.existsSync(root))).toBe(true);
    await press("Archive");
    await until(() => expect(names()).toContain("Unarchive"));
    await press("Delete");
    await until(() => expect(names()).toContain("Delete the project Old copy?"));
    await press("Cancel");
    expect(stored()).toHaveLength(2);
    desk.state.fail = "projectDelete";
    await press("Delete");
    await until(() => expect(names()).toContain("Delete the project Old copy?"));
    await press("Delete");
    expect(said.at(-1)).toBe("error: the disk is asleep");
    expect(stored()).toHaveLength(2);
    desk.state.fail = "";
    await press("Delete");
    await until(() => expect(names()).toContain("Delete the project Old copy?"));
    await press("Delete");
    await until(() => expect(stored()).toHaveLength(1));
  });

  it("keeps the version before when FRIDAY writes a file again", () => {
    const { item } = desk.projects.save({ name: "Notes", kind: "documents" });
    desk.projects.writeFileInProject({ id: item.id, name: "a.md", text: "first", actor: "owner" });
    desk.projects.writeFileInProject({ id: item.id, name: "a.md", text: "second", actor: "owner" });
    expect(fs.readdirSync(item.rootPath)).toEqual(["a.md"]);
    const history = path.join(desk.root, "projects", item.id, "history");
    expect(fs.readFileSync(path.join(history, fs.readdirSync(history)[0]!), "utf8")).toBe("first");
    // A dot is not a project: nothing outside its own folder is ever deleted.
    expect(desk.projects.remove(".").ok).toBe(false);
    expect(desk.library.remove(".").ok).toBe(false);
    expect(fs.existsSync(path.join(desk.root, "projects", item.id))).toBe(true);
  });
});
