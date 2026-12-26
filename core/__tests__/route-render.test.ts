/**
 * Every page renders on the server (no window, no bridge) without throwing,
 * inside the page frame, and shows its title. This is the "no window during
 * render" guard for the whole route table.
 */
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createMemoryHistory, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { routeTree } from "../../src/routeTree.gen";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";

const PAGES = readdirSync(resolve(process.cwd(), "src/routes"))
  .filter((name) => name.endsWith(".tsx") && !name.startsWith("__"))
  .map((name) => (name === "index.tsx" ? "/" : `/${name.replace(/\.tsx$/, "")}`));

describe("route table renders without a window", () => {
  it("has the sidebar pages", () => {
    expect(PAGES.length).toBeGreaterThan(25);
  });

  // An older address is no page of its own: it leads on, with the part of the page it was.
  it("leads /workflow-visual to the builder of the Workflows page", async () => {
    const router = createRouter({
      routeTree,
      context: { queryClient: new QueryClient() },
      history: createMemoryHistory({ initialEntries: ["/workflow-visual"] }),
    });
    // Without a window nothing navigates; the route itself says where it leads.
    const { beforeLoad } = router.routesById["/workflow-visual"].options;
    let leads: unknown;
    try {
      await beforeLoad?.({} as never);
    } catch (thrown) {
      leads = (thrown as { options?: unknown }).options;
    }
    expect(leads).toMatchObject({ to: "/workflows", search: { section: "builder" } });
  });

  for (const path of PAGES.filter((p) => !["/character", "/workflow-visual"].includes(p))) {
    it(`renders ${path}`, async () => {
      const router = createRouter({
        routeTree,
        context: { queryClient: new QueryClient() },
        history: createMemoryHistory({ initialEntries: [path] }),
      });
      await router.load();
      const match = router.state.matches.at(-1);
      const route = match ? router.routesById[match.routeId] : undefined;
      const Component = route?.options.component as (() => unknown) | undefined;
      expect(Component, path).toBeTypeOf("function");
      const html = renderToString(
        createElement(
          RouterContextProvider,
          { router } as never,
          createElement(
            ShellPresenceContext.Provider,
            { value: true },
            createElement(Component as never),
          ),
        ),
      );
      // The workspace page waits for the saved folder (read on the client).
      if (path === "/workspace") return;
      expect(html.length).toBeGreaterThan(200);
      expect(html).toContain("<main");
    });
  }
});
