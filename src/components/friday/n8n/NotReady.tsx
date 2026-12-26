/** What a section shows while there is no n8n to read from: why, and the one way on. */
import { Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import type { N8nState } from "./use-n8n";

export function NotReady({ n8n, what }: { n8n: N8nState; what: string }) {
  if (!n8n.supported)
    return (
      <EmptyState
        icon={Plug}
        title={`${what} come from the desktop app`}
        hint="Open FRIDAY on your PC to connect n8n."
      />
    );
  if (n8n.loading) return <LoadingState label="Looking at the connection…" rows={2} />;
  return (
    <EmptyState
      icon={Plug}
      title={n8n.connector?.configured ? "n8n does not answer" : "n8n is not connected"}
      hint={
        n8n.connector?.lastError ||
        `${what} show here once it is connected. Its address and key are kept in Connectors.`
      }
      action={
        n8n.connector?.configured ? (
          <Button size="sm" variant="outline" disabled={n8n.busy !== null} onClick={n8n.check}>
            Try again
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={n8n.openConnectors}>
            Connect it
          </Button>
        )
      }
    />
  );
}
