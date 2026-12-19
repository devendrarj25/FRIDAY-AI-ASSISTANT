// @vitest-environment jsdom
/**
 * The owner's OK on the download cards ("Downloads for this PC"): a plain Install click sends no consent, a yes in the
 * row's confirm dialog does, and a job that then waits for the OK is approved from its own dialog or declined when that
 * dialog is closed without a yes. Real clicks in a jsdom window; nothing touches a real desktop.
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InstallerFitView,
  type InstallerFitViewProps,
} from "../../src/components/friday/InstallerFitPanel";
import type { CatalogState } from "../../src/lib/friday/use-installer-catalog";
import {
  FIXED_NOW,
  NVIDIA_16GB_PC,
  realCatalog,
  withRows,
} from "./helpers/installer-catalog-fixtures";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const catalog = withRows(
  realCatalog(NVIDIA_16GB_PC, { detected: [{ id: "CUDA runtime libraries", installed: false }] }),
  { "ONNX Runtime (GPU, CUDA 12)": { installed: false } },
);
const twoRows = withRows(
  catalog,
  {},
  {
    rows: catalog.rows.filter((row) =>
      ["CUDA runtime libraries", "ONNX Runtime (GPU, CUDA 12)"].includes(row.id),
    ),
  },
);
const state: CatalogState = {
  catalog: twoRows,
  error: null,
  offline: false,
  loaded: true,
  refreshing: false,
} as CatalogState;

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = "";
});

async function view(onInstall: InstallerFitViewProps["onInstall"]) {
  mounted = await mount(
    createElement(InstallerFitView, {
      scope: "installManager",
      title: "Downloads for this PC",
      state,
      now: FIXED_NOW,
      lookups: {
        installerHas: () => true,
        voiceModelId: (id: string) => id,
        modelIdForTag: (tag: string) => tag,
      },
      isBusy: () => false,
      onInstall,
      onUpdate: vi.fn(async () => null),
      onRepair: vi.fn(),
      onRefresh: vi.fn(),
      onRetry: vi.fn(),
    }),
  );
  return mounted.container;
}

const installOf = (root: ParentNode, id: string) =>
  [
    ...root.querySelectorAll<HTMLButtonElement>(
      `article[data-fit-row="${id}"] button, [data-fit-row="${id}"] button`,
    ),
  ].find((b) => /Install/.test(b.textContent ?? ""));

const dialogButton = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (b) => (b.textContent ?? "").trim() === text,
  );

describe("the OK on a download card", () => {
  it("a plain Install click sends no consent", async () => {
    const onInstall = vi.fn<InstallerFitViewProps["onInstall"]>(() => null);
    const root = await view(onInstall);
    await click(installOf(root, "CUDA runtime libraries"));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onInstall.mock.calls[0]).toHaveLength(2);
  });

  it("a yes in the row's confirm dialog is the OK for that one install", async () => {
    const onInstall = vi.fn<InstallerFitViewProps["onInstall"]>(() => null);
    const root = await view(onInstall);
    await click(installOf(root, "ONNX Runtime (GPU, CUDA 12)"));
    // Nothing ran yet: the limited row asks first, and says that the yes is the OK.
    expect(onInstall).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Your yes here is the OK for this install");
    await click(dialogButton("Install"));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onInstall.mock.calls[0]?.[2]).toEqual({ consent: true });
  });

  it("closing the dialog of a job that waits for the OK declines it", async () => {
    const run = vi.fn();
    const dismiss = vi.fn();
    const onInstall = vi.fn(async () => ({
      title: "Install CUDA runtime libraries?",
      lines: ["Balanced asks before installing a tool for the whole PC."],
      confirmLabel: "Approve install",
      cancelLabel: "Decline",
      run,
      dismiss,
    }));
    const root = await view(onInstall);
    await click(installOf(root, "CUDA runtime libraries"));
    await settle();
    expect(document.body.textContent).toContain("Balanced asks before installing");
    await click(dialogButton("Decline"));
    await settle();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("pressing Escape on that dialog declines the job too", async () => {
    const run = vi.fn();
    const dismiss = vi.fn();
    const onInstall = vi.fn(async () => ({
      title: "Install CUDA runtime libraries?",
      lines: ["Balanced asks before installing a tool for the whole PC."],
      confirmLabel: "Approve install",
      cancelLabel: "Decline",
      run,
      dismiss,
    }));
    const root = await view(onInstall);
    await click(installOf(root, "CUDA runtime libraries"));
    await settle();
    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("approving runs the job with the OK and is not read as a dismissal", async () => {
    const run = vi.fn();
    const dismiss = vi.fn();
    const onInstall = vi.fn(async () => ({
      title: "Install CUDA runtime libraries?",
      lines: ["Balanced asks before installing a tool for the whole PC."],
      confirmLabel: "Approve install",
      cancelLabel: "Decline",
      run,
      dismiss,
    }));
    const root = await view(onInstall);
    await click(installOf(root, "CUDA runtime libraries"));
    await settle();
    await click(dialogButton("Approve install"));
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
  });
});
