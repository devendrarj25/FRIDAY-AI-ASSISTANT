import { RotateCcw } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { AppShell } from "@/components/friday/AppShell";
import { WindowHitAreas } from "@/components/friday/WindowHitAreas";
import "../lib/friday/fonts";
import appCss from "../styles.css?url";
import { reportRendererError } from "../lib/error-reporting";
import { attachToolkitSignals, type ToolkitSignalBridge } from "../lib/friday/toolkit-signals";
import type { DeskBridge } from "../lib/friday/desk-bridge";
import type { WorkflowLaunchBridge } from "../lib/friday/self/workflow-launch";

/** These pages replace the whole shell, so the frameless window has no strip: this is its way to close (Alt+F4 works too). */
function CloseWindowButton() {
  const close = (window as unknown as { friday?: { closeWindow?: () => void } }).friday
    ?.closeWindow;
  if (!close) return null;
  return (
    <button
      onClick={() => close()}
      className="inline-flex items-center justify-center rounded-surface border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
    >
      Close FRIDAY
    </button>
  );
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-surface bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
          <CloseWindowButton />
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportRendererError(error, { boundary: "root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <WindowHitAreas />
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              void Promise.resolve(router.invalidate()).catch(() => undefined);
              reset();
            }}
            className="inline-flex items-center justify-center rounded-surface bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Try again
          </button>
          <button
            onClick={() => void router.navigate({ to: "/" })}
            className="inline-flex items-center justify-center rounded-surface border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </button>
          <CloseWindowButton />
        </div>
      </div>
    </div>
  );
}

/**
 * The Electron renderer bundle is client-only: it mounts into #root inside an
 * existing index.html. Rendering a second <html>/<body> pair inside that div
 * makes React resolve document-level events (selectionchange) against a
 * container that is not its root, which spins forever and hard-locks the
 * window. Desktop therefore renders the shell as a fragment; the web/SSR build
 * keeps the real document shell.
 */
const DESKTOP_SHELL = import.meta.env["VITE_DESKTOP_SHELL"] === "1";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "FRIDAY — Local AI Work Desk" },
      {
        name: "description",
        content:
          "FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      // The desktop bundle loads the stylesheet once, through src/renderer/main.tsx. A second render-blocking
      // link to the same sheet doubled the CSS to parse and match on every style recalculation.
      ...(DESKTOP_SHELL ? [] : [{ rel: "stylesheet", href: appCss }]),
      { rel: "icon", href: "/favicon.png", type: "image/png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  if (DESKTOP_SHELL) {
    return (
      <>
        <HeadContent />
        {children}
      </>
    );
  }

  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Companion overlay must stay chrome-free (no sidebar / workspace gate).
  const overlay = pathname === "/character";
  // A toolkit's notice shows as a toast and its spoken line goes to Auto mode, whatever page is open.
  useEffect(
    () =>
      attachToolkitSignals((window as unknown as { friday?: ToolkitSignalBridge }).friday, {
        notice: (title, body) => toast(title, body ? { description: body } : undefined),
        speak: (line) =>
          void import("../lib/friday/assistant-mode").then(({ assistantMode }) =>
            assistantMode.announceTask(line, { priority: "direct" }),
          ),
      }),
    [],
  );
  // Two hand-overs from the main process, loaded after the first paint: a workflow a Windows task started FRIDAY for runs
  // through the normal workflow gate, and a toolkit reads and changes the owner's own tasks and books through this
  // window, never a second list. The overlay takes neither.
  useEffect(() => {
    if (overlay) return;
    const bridge = (window as unknown as { friday?: WorkflowLaunchBridge & DeskBridge }).friday;
    if (!bridge) return;
    const stops: (() => void)[] = [];
    let live = true;
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    void import("../lib/friday/self/workflow-launch")
      .then(({ attachWorkflowLaunch }) => live && keep(attachWorkflowLaunch(bridge)))
      .catch((error: unknown) => reportRendererError(error, { boundary: "workflow_launch" }));
    void import("../lib/friday/desk-bridge")
      .then(({ attachDeskServices }) => live && keep(attachDeskServices(bridge)))
      .catch((error: unknown) => reportRendererError(error, { boundary: "desk_bridge" }));
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, [overlay]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      {overlay ? (
        <Outlet />
      ) : (
        <AppShell>
          <Outlet />
        </AppShell>
      )}
      <Toaster />
    </QueryClientProvider>
  );
}
