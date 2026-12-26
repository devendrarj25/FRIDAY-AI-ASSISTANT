// @vitest-environment jsdom
/** Text typed into a file is never lost by opening another file, another project or another page. */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileWorkbench } from "../../src/components/friday/files/FileWorkbench";
import { useFileEditor, type FileIo } from "../../src/components/friday/files/use-file-editor";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { fileDrafts } from "../../src/lib/friday/file-drafts";
import { click, mount, settle } from "./helpers/dom-mount";

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
const file = (path: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("ul button")].find((b) =>
    b.title.startsWith(path),
  )!;
const type = async (field: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const box = () => document.querySelector("textarea")!;

function desk(disk: Record<string, string>) {
  const slow: Record<string, Promise<void>> = {};
  const io: FileIo = {
    read: async (path) => {
      await slow[path];
      return path in disk ? { ok: true, content: disk[path]! } : { ok: false, error: "gone" };
    },
    write: vi.fn(async (path: string, text: string) => {
      disk[path] = text;
      return { ok: true };
    }),
  };
  const Page = ({ space }: { space: string }) => {
    const editor = useFileEditor(space, io);
    return createElement("div", null, [
      createElement(OwnerQuestionHost, { key: "host" }),
      createElement(FileWorkbench, {
        key: "files",
        files: Object.keys(disk).map((path) => ({ path })),
        editor,
        empty: "none",
      }),
    ]);
  };
  return { io, slow, Page };
}

afterEach(() => {
  for (const space of ["a", "b", "c", "d", "e"]) fileDrafts.clear(space);
  document.body.innerHTML = "";
});

describe("the file editor of the Sandbox, the Hub and the checkout", () => {
  it("keeps unsaved text while another file is open, marks the file, and saves it", async () => {
    const disk = { "one.txt": "1", "two.txt": "2" };
    const { io, Page } = desk(disk);
    const view = await mount(createElement(Page, { space: "a" }));
    await click(file("one.txt"));
    await settle(4);
    await type(box(), "1 typed");
    await click(file("two.txt"));
    await settle(4);
    expect(box().value).toBe("2");
    expect(file("one.txt").title).toBe("one.txt (not saved)");
    await click(file("one.txt"));
    await settle(4);
    expect(box().value).toBe("1 typed");
    expect(io.write).not.toHaveBeenCalled();
    await click(button("Save"));
    await settle(4);
    expect(disk["one.txt"]).toBe("1 typed");
    expect(file("one.txt").title).toBe("one.txt");
    await view.unmount();
  });

  it("keeps it over another page, and opens the same file again", async () => {
    const { Page } = desk({ "one.txt": "1" });
    const first = await mount(createElement(Page, { space: "b" }));
    await click(file("one.txt"));
    await settle(4);
    await type(box(), "still here");
    await first.unmount();
    const second = await mount(createElement(Page, { space: "b" }));
    await settle(6);
    expect(box().value).toBe("still here");
    await second.unmount();
  });

  it("asks before it replaces a file that changed on disk, and before it gives typed text up", async () => {
    const disk: Record<string, string> = { "one.txt": "1", "two.txt": "2" };
    const { Page } = desk(disk);
    const view = await mount(createElement(Page, { space: "c" }));
    await click(file("one.txt"));
    await settle(4);
    await type(box(), "mine");
    disk["one.txt"] = "written by a run";
    await click(file("two.txt"));
    await settle(4);
    await click(file("one.txt"));
    await settle(4);
    expect(document.body.textContent).toContain("This file changed on disk");
    await click(button("Save"));
    await vi.waitFor(async () => {
      await settle(2);
      expect(document.body.textContent).toContain("Replace one.txt?");
    });
    await click(button("Cancel"));
    await settle(4);
    expect(disk["one.txt"]).toBe("written by a run");
    await click(button("Undo my changes"));
    await settle(8);
    await click(button("Give them up"));
    await settle(4);
    expect(box().value).toBe("written by a run");
    expect(fileDrafts.paths("c")).toEqual([]);
    await view.unmount();
  });

  it("shows the file pressed last when an earlier one is slower to read", async () => {
    const { slow, Page } = desk({ "one.txt": "1", "two.txt": "2" });
    let release = () => undefined as void;
    slow["one.txt"] = new Promise((done) => (release = () => done()));
    const view = await mount(createElement(Page, { space: "d" }));
    await click(file("one.txt"));
    await click(file("two.txt"));
    await settle(4);
    await act(async () => release());
    await settle(4);
    expect(box().value).toBe("2");
    await view.unmount();
  });

  it("text typed while a save runs stays a draft on top of the saved text", () => {
    fileDrafts.set("e", "x", { text: "ab", base: "a" });
    fileDrafts.set("e", "x", { text: "ab", base: "ab" });
    expect(fileDrafts.get("e", "x")).toBeUndefined();
    fileDrafts.set("e", "x", { text: "abc", base: "ab" });
    expect(fileDrafts.paths("e")).toEqual(["x"]);
  });
});
