// @vitest-environment jsdom
/**
 * One model row for every list of the Models page: the selection variants (none, radio, checkbox), the favourite star,
 * the primary button, the text-labelled More menu with only the items a tab passes, the delete confirmation and the
 * details drawer. The row draws and calls back; it never selects a model for the router.
 */
import { createElement, act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle } from "./helpers/dom-mount";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { models } from "../../src/lib/friday/models-engine";
import { modelsPrefs } from "../../src/lib/friday/models-prefs";
import {
  MORE_ACTION_LABELS,
  MORE_ACTIONS,
  PRIMARY_LABELS,
  orderMoreActions,
  primaryKindFor,
  rowFromCatalogModel,
  type ModelRowData,
} from "../../src/lib/friday/model-row-data";
import {
  ModelRow,
  ModelRowList,
  type ModelRowProps,
} from "../../src/components/friday/models/ModelRow";

const spec = modelCatalog.find((m) => m.kind === "local")!;

const rowOf = (status: Parameters<typeof rowFromCatalogModel>[1]["status"], active = false) =>
  rowFromCatalogModel(spec, { system: models.state.system, status, active });

async function mountRow(props: ModelRowProps, hasSelection = false) {
  return mount(
    createElement(ModelRowList, {
      label: "Test models",
      hasSelection,
      children: createElement(ModelRow, props),
    }),
  );
}

const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);

/** Radix opens its menu on a pointer press or the Enter key; the key works the same in jsdom. */
async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle(2);
}

const menuLabels = () =>
  Array.from(document.querySelectorAll('[role="menuitem"],[role="menuitemcheckbox"]')).map((el) =>
    (el.textContent ?? "").trim(),
  );

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(modelsPrefs, "toggleFavourite");
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("row data", () => {
  it("orders the More items in the menu's own order, whatever order a tab lists them in", () => {
    const sorted = orderMoreActions([{ id: "delete" }, { id: "details" }, { id: "test" }] as const);
    expect(sorted.map((i) => i.id)).toEqual(["test", "details", "delete"]);
    expect(Object.keys(MORE_ACTION_LABELS)).toEqual([...MORE_ACTIONS]);
  });

  it("picks the primary word from the state chip", () => {
    expect(primaryKindFor(rowOf("Not installed").chips)).toBe("download");
    expect(primaryKindFor(rowOf("Update available").chips)).toBe("update");
    expect(primaryKindFor(rowOf("Installed").chips)).toBe("use");
    expect(primaryKindFor(rowOf("Installed").chips, { loaded: false })).toBe("load");
    expect(PRIMARY_LABELS.connect).toBe("Connect");
  });
});

describe("ModelRow", () => {
  it("none: shows the name, the four chips and no selection control", async () => {
    const row = rowOf("Installed");
    const view = await mountRow({ row, selection: { variant: "none" } });
    expect(q(view.container, `[data-model-row="${row.id}"]`)).not.toBeNull();
    expect(view.container.textContent).toContain(row.name);
    expect(view.container.querySelector('input[type="radio"]')).toBeNull();
    expect(view.container.querySelector('[role="checkbox"]')).toBeNull();
    expect(view.container.querySelector("[data-chip-kind]")).not.toBeNull();
    await view.unmount();
  });

  it("radio: a native radio named Pin {name} calls onSelect", async () => {
    const row = rowOf("Installed");
    const onSelect = vi.fn();
    const view = await mountRow(
      { row, selection: { variant: "radio", groupName: "pin", checked: false, onSelect } },
      true,
    );
    const radio = q(view.container, `input[type="radio"][aria-label="Pin ${row.name}"]`);
    expect(radio).not.toBeNull();
    await click(radio);
    expect(onSelect).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("checkbox: named Include {name}, reports the new value, and can be disabled with a reason", async () => {
    const row = rowOf("Installed");
    const onCheckedChange = vi.fn();
    const view = await mountRow(
      { row, selection: { variant: "checkbox", checked: false, onCheckedChange } },
      true,
    );
    const box = q(view.container, `[role="checkbox"][aria-label="Include ${row.name}"]`);
    expect(box).not.toBeNull();
    await click(box);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    await view.unmount();

    const blocked = await mountRow(
      {
        row,
        selection: {
          variant: "checkbox",
          checked: false,
          onCheckedChange,
          disabled: true,
          reason: "The strategy allows 3 models",
        },
      },
      true,
    );
    const off = q(blocked.container, '[role="checkbox"]');
    expect(off?.hasAttribute("disabled") || off?.getAttribute("data-disabled") !== null).toBe(true);
    expect(off?.getAttribute("title")).toBe("The strategy allows 3 models");
    await blocked.unmount();
  });

  it("favourite star is a pressed toggle that writes the preference only", async () => {
    const row = rowOf("Installed");
    const view = await mountRow({ row });
    const star = q(view.container, `[aria-label="Add to favourites: ${row.name}"]`);
    expect(star?.getAttribute("aria-pressed")).toBe("false");
    await click(star);
    expect(modelsPrefs.toggleFavourite).toHaveBeenCalledWith(row.id);
    expect(q(view.container, `[aria-label="Remove from favourites: ${row.name}"]`)).not.toBeNull();
    expect(
      q(view.container, `[aria-label="Remove from favourites: ${row.name}"]`)?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    await view.unmount();
  });

  it("primary button carries the word and the model, and runs its callback", async () => {
    const row = rowOf("Not installed");
    const onClick = vi.fn();
    const view = await mountRow({ row, primary: { kind: "download", onClick } });
    const button = q(view.container, `[aria-label="Download: ${row.name}"]`);
    expect(button?.textContent).toContain("Download");
    await click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("a disabled primary button says why, and the reason line is read with the row", async () => {
    const row = rowOf("Not installed");
    const onClick = vi.fn();
    const view = await mountRow({
      row,
      primary: { kind: "use", onClick, disabled: true, reason: "Not installed yet" },
    });
    const button = q(view.container, `[aria-label="Use: ${row.name}"]`) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Not installed yet");
    expect(q(view.container, "[data-row-reason]")).not.toBeNull();
    await view.unmount();
  });

  it("the model that answers now shows an In use marker instead of a Use button", async () => {
    const row: ModelRowData = { ...rowOf("Installed", true), inUse: true };
    const onClick = vi.fn();
    const view = await mountRow({ row, primary: { kind: "use", onClick } });
    const marker = q(view.container, "[data-in-use]");
    expect(marker?.textContent).toBe(`In use: ${row.name}`);
    expect(marker?.tagName).not.toBe("BUTTON");
    expect(q(view.container, `[aria-label="Use: ${row.name}"]`)).toBeNull();
    await view.unmount();
  });

  it("More lists only the items a tab passes, with text labels, in the menu's order", async () => {
    const row = rowOf("Installed");
    const view = await mountRow({
      row,
      menu: [{ id: "hide" }, { id: "details" }],
    });
    await openMenu(q(view.container, `[aria-label="More actions for ${row.name}"]`)!);
    expect(menuLabels()).toEqual(["Details", "Hide"]);
    await view.unmount();
  });

  it("a Local row's menu offers the management items, each calling its own callback", async () => {
    const row = rowOf("Installed");
    const onTest = vi.fn(async () => "answered in 120 ms");
    const onLoad = vi.fn();
    const view = await mountRow({
      row,
      menu: [
        { id: "test", onSelect: onTest },
        { id: "details" },
        { id: "load", onSelect: onLoad },
        { id: "keep-loaded", checked: true, onSelect: vi.fn() },
        { id: "benchmark", onSelect: vi.fn() },
        { id: "official-source", href: "https://example.com/model" },
        { id: "hide" },
        { id: "delete", onSelect: vi.fn() },
      ],
    });
    await openMenu(q(view.container, `[aria-label="More actions for ${row.name}"]`)!);
    expect(menuLabels()).toEqual([
      "Test",
      "Details",
      "Load",
      "Keep loaded",
      "Benchmark",
      "Official source",
      "Hide",
      "Delete",
    ]);
    const test = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === "Test",
    ) as HTMLElement;
    await click(test);
    await settle(3);
    expect(onTest).toHaveBeenCalledTimes(1);
    expect(q(view.container, "[data-row-note]")?.textContent).toBe("answered in 120 ms");
    await view.unmount();
  });

  it("Delete asks first and only deletes after the confirmation", async () => {
    const row = rowOf("Installed");
    const onDelete = vi.fn();
    const view = await mountRow({ row, menu: [{ id: "delete", onSelect: onDelete }] });
    await openMenu(q(view.container, `[aria-label="More actions for ${row.name}"]`)!);
    await click(document.querySelector('[role="menuitem"]'));
    await settle(3);
    expect(onDelete).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(`Delete ${row.name}?`);
    const confirm = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Delete",
    );
    await click(confirm);
    expect(onDelete).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("Details opens the drawer with the fit, the capabilities and the rules check", async () => {
    const row = rowOf("Installed");
    const view = await mountRow({ row, menu: [{ id: "details" }] });
    await openMenu(q(view.container, `[aria-label="More actions for ${row.name}"]`)!);
    await click(document.querySelector('[role="menuitem"]'));
    await settle(3);
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.textContent).toContain("What it can do");
    expect(sheet?.textContent).toContain("Rules check");
    await view.unmount();
  });
});
