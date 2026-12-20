import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/friday/AppShell";
import { RoutePending } from "@/components/friday/PageStates";
import { ChatDock } from "@/components/friday/ChatDock";
import { NeuralCircuit } from "@/components/friday/NeuralCircuit";
import { Stage } from "@/components/friday/Stage";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { useChatLevel } from "@/lib/friday/chat-level";
import { lazy, Suspense, useEffect } from "react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "FRIDAY — Personal AI Assistant Console" },
      {
        name: "description",
        content:
          "FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models.",
      },
      { property: "og:title", content: "FRIDAY — Personal AI Assistant Console" },
      {
        property: "og:description",
        content:
          "FRIDAY - AI ASSISTANT. A Private, Autonomous and Self Learning OS Based on Local & Cloud Models.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // `?draft=` puts words in the chat box (the Tools page's "Ask FRIDAY"); they are never sent on their own.
  validateSearch: (search: Record<string, unknown>): { draft?: string | undefined } => ({
    draft: chatDraftOf(search["draft"]),
  }),
  component: MainWindow,
});

/** Longest draft a link may put in the chat box. */
const DRAFT_MAX = 500;

/** The `?draft=` of a link: plain text, trimmed and capped, or nothing. Pure. */
export function chatDraftOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, DRAFT_MAX);
  return text || undefined;
}

// The voice screen and everything only it reads (voice session, captions, the pipeline panels) stay out of the first
// screen's parse. The chunk starts loading as soon as the main window mounts, in either mode, so the stop control and
// the autonomy dial are almost always there the moment Auto mode is shown; the waiting view is the one every other
// page uses. A failed load is dropped silently and retried by the next mount, with a fresh lazy component.
const loadAutoMode = () =>
  import("@/components/friday/AutoMode").then((m) => ({ default: m.AutoMode }));
let AutoMode = lazy(loadAutoMode);
let autoModeLoad: Promise<unknown> | null = null;

function preloadAutoMode(): void {
  if (autoModeLoad) return;
  autoModeLoad = loadAutoMode().catch(() => {
    autoModeLoad = null;
    AutoMode = lazy(loadAutoMode);
  });
}

/**
 * FRIDAY main window.
 *
 * Manual mode: large live graphic on top, conversation + chat directly beneath
 * it, at one of three chat levels (Compact, Expanded, Full chat). Auto mode:
 * the same FRIDAY mark, centred, with live voice status and captions instead
 * of the chat dock. State lives in the shared stores, so switching either way
 * loses nothing.
 */
function MainWindow() {
  const mode = useAssistantSlice((state) => state.mode);
  const chatSize = useChatLevel();
  // FRIDAY keeps working in the background while the window is open.
  useEffect(() => {
    backgroundTasks.start();
    preloadAutoMode();
  }, []);
  return (
    <AppShell fill>
      <div className="relative flex h-full min-h-0 flex-col">
        <Stage />
        <div key={mode} className="mode-enter flex h-full min-h-0 flex-col">
          {mode === "auto" ? (
            <Suspense fallback={<RoutePending />}>
              <AutoMode />
            </Suspense>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              {/* Chat level 3 (Full chat) drops the graphic; 1 and 2 keep it,
                  and 2 scales it down to fit. ChatDock keeps its slot, so a
                  level change never remounts the composer or loses a draft. */}
              {chatSize === 3 ? null : (
                <div className="hud-panel relative min-h-0 flex-1 overflow-hidden rounded-lg rounded-b-none border-b-0">
                  <NeuralCircuit fit={chatSize === 2} />
                </div>
              )}
              <ChatDock />
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
