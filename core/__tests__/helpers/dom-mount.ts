/**
 * Mount a React element in the jsdom window of a test (`// @vitest-environment jsdom` at the top of the test file),
 * optionally inside a memory router, and drive it with real clicks. Nothing here touches a real window or disk.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export type Mounted = {
  container: HTMLElement;
  unmount: () => Promise<void>;
};

export async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

export async function mountInRouter(
  element: ReactElement,
  at = "/",
): Promise<
  Mounted & {
    path: () => string;
    /** What stands after the path in the address. */
    search: () => Record<string, unknown>;
    /** One step back in the history of the mounted app. */
    back: () => Promise<void>;
    go: (to: string, search?: Record<string, string>) => Promise<void>;
  }
> {
  const rootRoute = createRootRoute({
    component: () => createElement("div", null, element, createElement(Outlet)),
  });
  const splat = createRoute({ getParentRoute: () => rootRoute, path: "$", component: () => null });
  const index = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => null });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, splat]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const mounted = await mount(createElement(RouterProvider, { router }));
  await act(async () => {
    await router.load();
  });
  return {
    ...mounted,
    path: () => router.state.location.pathname,
    search: () => router.state.location.search as Record<string, unknown>,
    back: async () => {
      await act(async () => {
        router.history.back();
        await Promise.resolve();
      });
    },
    /** Follows a link inside the mounted app. */
    go: async (to, search = {}) => {
      await act(async () => {
        await router.navigate({ to, search } as never);
      });
    },
  };
}

export async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("nothing to click");
  await act(async () => {
    (node as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

/** The real one, taken before a test puts fake timers in its place. */
const nextTurn = globalThis.setImmediate;

/** Lets everything that is already on its way arrive: whole turns of the loop, so a longer chain of promises is no matter. */
export async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => nextTurn(resolve));
    });
  }
}

export function byLabel(root: ParentNode, label: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
}

/** The four states a page is shown in without a real desktop: its calls never answer, answer nothing, fail, or there is no bridge. */
export type BridgeState = "loading" | "empty" | "error" | "offline";

export const BRIDGE_FAILURE = "stub failure";

/** Any call on any depth of `window.friday` answers for the state; `on*` subscriptions return a no-op unsubscribe. */
function bridgeNode(state: Exclude<BridgeState, "offline">, name: string): unknown {
  const answer = () => {
    if (state === "loading") return new Promise(() => undefined);
    if (state === "empty") return Promise.resolve(null);
    return Promise.reject(new Error(BRIDGE_FAILURE));
  };
  return new Proxy(function stub() {}, {
    apply: () => (/^on[A-Z]/.test(name) ? () => undefined : answer()),
    get: (_target, key) => (typeof key === "string" ? bridgeNode(state, key) : undefined),
  });
}

/** Puts a stubbed preload API on `window.friday` for the state, or removes it for "offline". Undo with `clearBridge`. */
export function stubBridge(state: BridgeState): void {
  const holder = window as unknown as { friday?: unknown };
  if (state === "offline") {
    holder.friday = undefined;
    return;
  }
  holder.friday = new Proxy(
    {},
    {
      get: (_target, key) =>
        typeof key === "string"
          ? /^on[A-Z]/.test(key)
            ? () => () => undefined
            : bridgeNode(state, key)
          : undefined,
      has: () => true,
    },
  );
}

export function clearBridge(): void {
  delete (window as unknown as { friday?: unknown }).friday;
}

/** Every place a control can carry its name: its text, aria-label, title and placeholder. */
export function visibleNames(root: ParentNode): string {
  const names: string[] = [root.textContent ?? ""];
  for (const el of Array.from(root.querySelectorAll("[aria-label],[title],[placeholder]"))) {
    for (const attr of ["aria-label", "title", "placeholder"]) {
      const value = el.getAttribute(attr);
      if (value) names.push(value);
    }
  }
  return names.join("\u0001");
}
