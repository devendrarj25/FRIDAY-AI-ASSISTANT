// @vitest-environment jsdom
/** `useCapabilities().refresh` says whether the list was really read; a failed read keeps the list that was shown. */
import { createElement } from "react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { mount } from "./helpers/dom-mount";
import {
  LIST_ERROR_TEXT,
  useCapabilities,
  type CapabilityRefresh,
} from "../../src/lib/friday/capability-trees";

it("answers ok, or the plain error with the old rows kept", async () => {
  let answer: unknown = { items: [{ id: "tools/a/b", tree: "tools" }], counts: {}, scannedAt: 1 };
  const listCapabilities = vi.fn(async () => answer);
  (window as unknown as { friday: unknown }).friday = {
    isDesktop: true,
    listCapabilities,
    onCapabilitiesChanged: () => () => undefined,
  };
  let hook: { refresh: CapabilityRefresh; items: unknown[]; error: string | null } | null = null;
  const Probe = () => {
    const state = useCapabilities("tools");
    hook = state;
    return null;
  };
  const mounted = await mount(createElement(Probe));
  const read = async () => {
    let result: unknown;
    await act(async () => {
      result = await hook!.refresh();
    });
    return result;
  };
  expect(await read()).toEqual({ ok: true });
  expect(hook!.items).toHaveLength(1);
  answer = null;
  expect(await read()).toEqual({ ok: false, error: LIST_ERROR_TEXT });
  expect(hook!.items).toHaveLength(1);
  expect(hook!.error).toBe(LIST_ERROR_TEXT);
  await mounted.unmount();
});
