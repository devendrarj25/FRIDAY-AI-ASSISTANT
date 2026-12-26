import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/friday/AppShell";
import { MainWindow } from "@/components/friday/MainWindow";
import { Stage } from "@/components/friday/Stage";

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
  component: HomePage,
});

/** Longest draft a link may put in the chat box. */
const DRAFT_MAX = 500;

/** The `?draft=` of a link: plain text, trimmed and capped, or nothing. Pure. */
export function chatDraftOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, DRAFT_MAX);
  return text || undefined;
}

/** The home page: the main window, with FRIDAY's presentation surface over it. */
function HomePage() {
  return (
    <AppShell fill>
      <div className="relative h-full min-h-0">
        <Stage />
        <MainWindow />
      </div>
    </AppShell>
  );
}
