/** The connection: how it stands, and the way to set it up. The key is typed in Connectors and never enters this page. */
import { ExternalLink, Loader2, Plug, Unplug, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import type { N8nState } from "./use-n8n";

const STEPS = [
  {
    title: "Start n8n on this PC, or use the one you have",
    text: "The command below starts it at http://localhost:5678. It needs Node.js.",
    code: "npx n8n start",
  },
  { title: "Make a key", text: "In n8n: Settings, n8n API, Create an API key." },
  {
    title: "Give both to FRIDAY",
    text: "In Connectors, n8n: the address and the key. The key is kept encrypted on this PC.",
  },
  {
    title: "Check it",
    text: "Your workflows then show under Workflows. One with a Webhook node can be run from FRIDAY.",
  },
] as const;

export function ConnectionPanel({ n8n, oldSite }: { n8n: N8nState; oldSite: string }) {
  const { connector, connected, busy } = n8n;
  const site = connector?.fields.find((field) => !field.secret)?.value ?? "";
  const state = connected
    ? { label: "connected", tone: "accent" as const }
    : connector?.configured
      ? { label: "no answer", tone: "destructive" as const }
      : { label: "not set up", tone: "muted" as const };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <HudPanel title="Connection" icon={Plug} hint="one connection for the whole of FRIDAY">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-meta">
            <StatusPill {...state} />
            <span className="break-all font-mono text-xs text-foreground">
              {site || "no address yet"}
            </span>
          </div>
          {connector?.lastVerifiedAt ? (
            <p className="text-note text-muted-foreground">
              It last answered {new Date(connector.lastVerifiedAt).toLocaleString("en-GB")}.
            </p>
          ) : null}
          {!connected && connector?.lastError ? (
            <p role="alert" className="break-words text-meta text-destructive">
              {connector.lastError}
            </p>
          ) : null}
          {!connector?.configured && oldSite ? (
            <p className="text-note text-muted-foreground">
              The address you used here before was{" "}
              <span className="font-mono text-foreground">{oldSite}</span>. Its key was never kept,
              so it is asked for once more.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {connector?.configured ? (
              <Button size="sm" disabled={!n8n.supported || busy !== null} onClick={n8n.check}>
                {busy === "check" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Plug className="size-4" />
                )}
                {connected ? "Check now" : "Connect"}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant={connector?.configured ? "outline" : "default"}
              disabled={!n8n.supported}
              onClick={n8n.openConnectors}
            >
              <ExternalLink className="size-4" />
              {connector?.configured ? "Change address or key" : "Set it up in Connectors"}
            </Button>
            {connector?.configured ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => n8n.disconnect()}
              >
                <Unplug className="size-4" />
                Disconnect
              </Button>
            ) : null}
          </div>
          {n8n.supported ? null : (
            <p className="text-note text-muted-foreground">Open FRIDAY on your PC to connect it.</p>
          )}
        </div>
      </HudPanel>
      <HudPanel title="How to set it up" icon={ListChecks} hint="about five minutes">
        <ol className="space-y-2.5">
          {STEPS.map((step, index) => (
            <li key={step.title} className="flex gap-2 text-meta">
              <span className="shrink-0 font-mono text-primary">{index + 1}</span>
              <span className="min-w-0">
                <span className="block text-foreground">{step.title}</span>
                <span className="block text-note text-muted-foreground">{step.text}</span>
                {"code" in step ? (
                  <code className="mt-1 inline-block rounded-ctl border border-border bg-background px-1.5 py-0.5 text-data-sm text-primary">
                    {step.code}
                  </code>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      </HudPanel>
    </div>
  );
}
