// @vitest-environment jsdom
/** A module's report and form, drawn from plain data with the app's own components. */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModuleReport } from "../../src/components/friday/modules/ModuleReport";
import {
  moduleDefaults,
  moduleField,
  moduleLabel,
  moduleMissing,
  moduleValue,
  type ModuleView,
} from "../../src/lib/friday/module-views";
import { mount, type Mounted } from "./helpers/dom-mount";

// jsdom measures nothing; the checkbox only wants the observer to exist.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const show = async (props: Parameters<typeof ModuleReport>[0]) => {
  mounted = await mount(createElement(ModuleReport, props));
  return mounted.container;
};
const params = {
  type: "object",
  required: ["folder"],
  properties: {
    folder: { type: "string", format: "folder", title: "Folder", default: "." },
    limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
    deep: { type: "boolean" },
    kind: { type: "string", enum: ["all", "images"] },
  },
};
const FORM = {
  id: "form",
  type: "form",
  title: "Folder report",
  action: "show",
  summary: "What fills a folder.",
  risk: "safe",
  params,
  example: { folder: "Downloads" },
  submit: "Show report",
} as unknown as ModuleView;

const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("a module's report", () => {
  it("draws tiles, a table, a chart and a text, and shows markup as the text it is", async () => {
    const views = [
      {
        id: "a",
        type: "tiles",
        title: "Summary",
        tiles: [{ label: "Files", value: 3, text: "3" }],
      },
      {
        id: "b",
        type: "table",
        title: "Largest",
        columns: [
          { key: "name", label: "Name", align: "left" },
          { key: "size", label: "Size", align: "right" },
        ],
        cells: [["<img src=x onerror=alert(1)>", "2 KB"]],
        total: 1,
        empty: "Nothing.",
      },
      {
        id: "c",
        type: "chart",
        kind: "bar",
        title: "By size",
        points: [
          { label: "one", value: 10, text: "10 B" },
          { label: "two", value: 5, text: "5 B" },
        ],
        total: 2,
        empty: "Nothing.",
      },
      { id: "d", type: "text", title: "", text: "<b>plain</b>" },
      {
        id: "e",
        type: "table",
        title: "Old",
        columns: [],
        cells: [],
        total: 0,
        empty: "None yet.",
      },
    ] as ModuleView[];
    const page = await show({ views, busy: false });
    expect(page.querySelector("dl")?.textContent).toBe("Files3");
    expect(page.querySelector("img")).toBeNull();
    expect(page.querySelector("b")).toBeNull();
    expect(page.textContent).toContain("<b>plain</b>");
    const bars = [...page.querySelectorAll<HTMLElement>("li [style]")].map(
      (bar) => bar.style.width,
    );
    expect(bars).toEqual(["100%", "50%"]);
    expect(page.textContent).toContain("None yet.");
  });

  it("removes a saved record by its key", async () => {
    const onRemove = vi.fn();
    const view = {
      id: "s",
      type: "table",
      title: "Spends",
      collection: "spends",
      keys: ["k1"],
      columns: [{ key: "what", label: "What", align: "left" }],
      cells: [["Tea"]],
      total: 1,
      empty: "",
    } as ModuleView;
    const page = await show({ views: [view], busy: false, onRemove });
    await act(async () =>
      page.querySelector<HTMLButtonElement>('button[aria-label="Remove Tea"]')!.click(),
    );
    expect(onRemove).toHaveBeenCalledWith("spends", "k1");
  });

  it("asks for what is missing, takes a picked folder and sends typed values", async () => {
    const onRun = vi.fn();
    const page = await show({
      views: [FORM],
      busy: false,
      onRun,
      onPick: async () => "D:\\Videos",
    });
    const submit = () =>
      act(async () => page.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await submit();
    expect(onRun).not.toHaveBeenCalled();
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Still needed: Folder.");
    await act(async () =>
      page.querySelector<HTMLButtonElement>('button[aria-label="Choose a folder"]')!.click(),
    );
    const limit = [...page.querySelectorAll("input")].find((input) => input.value === "10")!;
    await type(limit, "25");
    await submit();
    expect(onRun).toHaveBeenCalledWith("show", { folder: "D:\\Videos", limit: 25 });
  });

  it("locks the form of a module that is off", async () => {
    const page = await show({ views: [FORM], busy: false, disabled: true, onRun: vi.fn() });
    expect([...page.querySelectorAll("input,select")].every((el) => el.matches(":disabled"))).toBe(
      true,
    );
  });
});

describe("the fields of a form", () => {
  it("come from the declared types", () => {
    expect(moduleField({ type: "string", format: "file" })).toBe("file");
    expect(moduleField({ type: "string", format: "save" })).toBe("folder");
    expect(moduleField({ type: "string", enum: ["a"] })).toBe("select");
    expect(moduleField({ type: "array" })).toBe("list");
    expect(moduleField({ type: "integer" })).toBe("number");
    expect(moduleLabel("minBytes")).toBe("Min bytes");
    expect(moduleValue("list", { type: "array" }, "a, b\nc")).toEqual(["a", "b", "c"]);
    expect(moduleValue("text", { type: "string" }, "  ")).toBeUndefined();
  });

  it("never start with FRIDAY's own folder", () => {
    const given = params as unknown as Parameters<typeof moduleDefaults>[0];
    expect(moduleDefaults(given)).toEqual({ limit: 10 });
    expect(moduleMissing(given, {})).toEqual(["Folder"]);
  });
});
