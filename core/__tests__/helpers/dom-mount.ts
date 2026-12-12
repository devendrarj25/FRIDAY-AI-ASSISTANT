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
): Promise<Mounted & { path: () => string }> {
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
  return { ...mounted, path: () => router.state.location.pathname };
}

export async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("nothing to click");
  await act(async () => {
    (node as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

export async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export function byLabel(root: ParentNode, label: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
}
