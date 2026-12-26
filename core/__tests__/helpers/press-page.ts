/** Pressing a page the way the owner does: find a button by its words, fill a field, wait for a change, read a notice. */
import { act, createElement, type ReactElement } from "react";
import { vi } from "vitest";
import { toast } from "sonner";
import { OwnerQuestionHost } from "../../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../../src/components/friday/shell-presence";
import { mountInRouter, settle } from "./dom-mount";

export const textOf = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

export const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>("button, a, [role=menuitem]")].find((node) =>
    [textOf(node), node.getAttribute("aria-label") ?? ""].some((words) =>
      typeof name === "string" ? words === name : name.test(words),
    ),
  ) ?? null;

export const dialog = () => document.querySelector('[role="dialog"],[role="alertdialog"]');

export async function fill(node: Element | null, value: string): Promise<void> {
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

export async function until(ready: () => unknown, what: string): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${textOf(document.body).slice(0, 1500)}`);
}

/** What jsdom does not have and the pages ask for. */
export async function preparePage(): Promise<void> {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  // Loaded with the first question in the app; here before the tests, so none waits for it.
  await import("../../../src/components/friday/OwnerQuestionDialog");
}

/** Collects every notice as "kind: words". */
export function hearToasts(): string[] {
  const said: string[] = [];
  for (const kind of ["success", "error", "info", "message", "warning"] as const)
    vi.spyOn(toast, kind).mockImplementation(((words: string) => {
      said.push(`${kind}: ${words}`);
      return "";
    }) as never);
  return said;
}

export async function openPage(page: ReactElement, at: string) {
  const view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      page,
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await settle(4);
  return view;
}
