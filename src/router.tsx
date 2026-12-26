import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { RouteError, RoutePending } from "./components/friday/PageStates";
import { PAGE_SCROLLERS } from "./lib/friday/page-scroll";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    scrollToTopSelectors: PAGE_SCROLLERS,
    // Hovering a sidebar entry warms its lazy chunk, so switching sections is
    // instant instead of showing a blank frame while the chunk downloads.
    // A route that throws shows the message, Retry and a way back inside the shell.
    defaultErrorComponent: RouteError,
    defaultPendingComponent: RoutePending,
    defaultPendingMs: 200,
    defaultPendingMinMs: 300,
    defaultPreload: "intent",
    defaultPreloadDelay: 40,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
