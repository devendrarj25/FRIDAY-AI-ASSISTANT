// @vitest-environment jsdom
/**
 * Copying from an open sheet. The desktop app refuses the async clipboard, so the text goes over a textarea; an open
 * dialog takes the focus back from anything outside it, and a copy without the focus copies nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../../src/lib/friday/clipboard";

let copied = "";
const exec = () => {
  const area = document.activeElement as HTMLTextAreaElement | null;
  copied = area?.tagName === "TEXTAREA" ? area.value : "";
  return true;
};
/** What a modal does: focus that lands outside comes straight back. */
const trap = (dialog: HTMLElement) => (event: FocusEvent) => {
  if (!dialog.contains(event.target as Node)) dialog.querySelector("button")!.focus();
};

afterEach(() => {
  document.body.innerHTML = "";
  copied = "";
  vi.restoreAllMocks();
});

describe("copyText", () => {
  it("copies from a button inside a dialog, and gives the focus back", async () => {
    (document as { execCommand?: unknown }).execCommand = exec;
    document.body.innerHTML =
      '<div role="dialog"><button>Copy</button></div><button>Behind</button>';
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const keep = trap(dialog);
    document.addEventListener("focusin", keep);
    dialog.querySelector("button")!.focus();
    expect(await copyText("the request")).toBe(true);
    expect(copied).toBe("the request");
    expect(document.activeElement).toBe(dialog.querySelector("button"));
    expect(document.querySelector("textarea")).toBeNull();
    document.removeEventListener("focusin", keep);
  });

  it("says no when the text could not take the focus", async () => {
    (document as { execCommand?: unknown }).execCommand = exec;
    document.body.innerHTML = "<button>Copy</button>";
    vi.spyOn(HTMLTextAreaElement.prototype, "focus").mockImplementation(() => undefined);
    vi.spyOn(HTMLTextAreaElement.prototype, "select").mockImplementation(() => undefined);
    expect(await copyText("x")).toBe(false);
    expect(copied).toBe("");
  });
});
