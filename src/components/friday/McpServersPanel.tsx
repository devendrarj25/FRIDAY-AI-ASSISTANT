import { useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, Pause, Play, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  approveMcpTool,
  mcpPendingReason,
  refreshMcpCatalog,
  removeMcpServer,
  saveMcpServer,
  useMcpServers,
  type McpPendingTool,
  type McpServer,
} from "@/lib/friday/connectors";

/** One text a server sent, under its own heading, in full (it scrolls) and as plain text. */
function ServerText({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="space-y-1">
      <p className="text-meta-sm uppercase tracking-wider text-muted-foreground">{label}</p>
      <p
        dir="ltr"
        className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 p-2 font-mono text-note"
      >
        {value}
      </p>
    </div>
  );
}

/** One waiting tool: why it waits, what it said before and what it says now, and the owner's Approve. */
export function McpPendingRow({
  row,
  busy,
  error,
  onApprove,
}: {
  row: McpPendingTool;
  busy: boolean;
  error: string;
  onApprove: () => void;
}) {
  return (
    <li className="space-y-2 rounded-surface border border-border p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono text-foreground">{row.label}</span>
        <span className="text-muted-foreground">{row.serverName}</span>
        <StatusPill label={row.kind === "changed" ? "Changed" : "Check this"} tone="warning" />
        <StatusPill label={row.risk} tone={row.risk === "exec" ? "destructive" : "muted"} />
      </div>
      <p>{mcpPendingReason(row)}</p>
      {row.warnings.map((warning, index) => (
        <p key={`${warning.where}-${index}`} className="break-words text-warning">
          {warning.reason} {warning.text ? `“${warning.text}”` : ""}
        </p>
      ))}
      {row.title ? <ServerText label="Title" value={row.title} /> : null}
      {row.changed.description ? (
        <>
          <ServerText label="Before" value={row.before || "(no description)"} />
          <ServerText label="Now" value={row.description || "(no description)"} />
        </>
      ) : (
        <ServerText label="Description" value={row.description} />
      )}
      {row.kind === "warned" || row.changed.inputs ? (
        <ServerText
          label={row.changed.inputs ? "Inputs now" : "Inputs"}
          value={row.inputs || "(none)"}
        />
      ) : null}
      {row.kind === "warned" || row.changed.hints ? (
        <>
          <ServerText label="Risk hints from the server" value={row.hints} />
          <ServerText label="Answer shape" value={row.answer} />
        </>
      ) : null}
      {row.changed.inputs || row.changed.hints ? (
        <p className="text-muted-foreground">
          FRIDAY keeps only the old description, so the old{" "}
          {row.changed.inputs ? "inputs" : "title and hints"} cannot be shown beside the new.
        </p>
      ) : null}
      {row.cut ? (
        <p className="text-warning">This is too long to show whole. Approving covers all of it.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-label={`Approve ${row.label} of ${row.serverName}`}
          onClick={onApprove}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          Approve
        </Button>
        {error ? (
          <p role="alert" className="min-w-0 break-words text-destructive">
            Not approved. {error}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function ServerRow({
  server,
  busy,
  run,
}: {
  server: McpServer;
  busy: boolean;
  run: (work: () => Promise<{ ok: boolean; error?: string }>, done: string) => void;
}) {
  const catalog = server.catalog;
  const own = server.source !== "connector";
  const state = server.enabled === false ? "Off" : server.running ? "Running" : "Stopped";
  return (
    <li className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-foreground">{server.name}</span>
        <StatusPill label={state} tone={server.running ? "accent" : "muted"} />
        <span className="text-muted-foreground">
          {catalog ? `${catalog.toolCount} tools` : "Tools not read yet"}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || server.enabled === false}
          aria-label={`Read the tools of ${server.name} again`}
          onClick={() => run(() => refreshMcpCatalog(server.id), `${server.name}: tools read.`)}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Read tools
        </Button>
        {own ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={`${server.enabled === false ? "Turn on" : "Turn off"} ${server.name}`}
              onClick={() =>
                run(
                  () => saveMcpServer({ id: server.id, enabled: server.enabled === false }),
                  `${server.name} is ${server.enabled === false ? "on" : "off"}.`,
                )
              }
            >
              {server.enabled === false ? (
                <Play className="size-4" />
              ) : (
                <Pause className="size-4" />
              )}
              {server.enabled === false ? "Turn on" : "Turn off"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={`Remove ${server.name}`}
              onClick={() => run(() => removeMcpServer(server.id), `${server.name} removed.`)}
            >
              <Trash2 className="size-4" /> Remove
            </Button>
          </>
        ) : null}
      </div>
      {catalog?.lastRefreshError ? (
        <p className="break-words text-warning">
          The last read failed, so this is the older list: {catalog.lastRefreshError}
        </p>
      ) : null}
    </li>
  );
}

const keyOf = (row: McpPendingTool) => `${row.serverId}:${row.tool}:${row.seen}`;

/** The outside MCP servers FRIDAY uses, and the tools of them that wait for the owner. */
export function McpServersPanel() {
  const { supported, data, error, refresh } = useMcpServers();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: string } | null>(null);
  if (!supported) return null;

  const change = async (
    key: string,
    work: () => Promise<{ ok: boolean; error?: string }>,
    done: string,
  ) => {
    setBusy(key);
    const result = await work();
    setBusy(null);
    if (result.ok) toast.success(done);
    else toast.error(result.error || "It did not work.");
    await refresh();
  };

  const approve = async (row: McpPendingTool) => {
    const key = keyOf(row);
    setBusy(key);
    setFailed(null);
    const result = await approveMcpTool(row);
    setBusy(null);
    if (result.ok) toast.success(`${row.label} approved.`);
    else {
      const problem = result.error || "The approval did not go through.";
      setFailed({ key, error: problem });
      // The row may be replaced by the new text at once, so the reason is also said outside it.
      toast.error(`${row.label} was not approved. ${problem}`);
    }
    await refresh();
  };

  return (
    <HudPanel
      title="MCP servers FRIDAY uses"
      hint={data ? (data.total ? `${data.total} waiting for you` : "Nothing waiting") : ""}
    >
      {error ? (
        <ErrorState
          title="The MCP servers could not be read"
          error={error}
          onRetry={() => void refresh()}
        />
      ) : !data ? (
        <LoadingState label="Reading the MCP servers…" rows={2} />
      ) : !data.servers.length ? (
        <EmptyState
          title="No outside MCP server is connected"
          hint="Connect one with the MCP server card below."
        />
      ) : (
        <div className="space-y-3">
          <ul className="space-y-2">
            {data.servers.map((server) => (
              <ServerRow
                key={server.id}
                server={server}
                busy={busy !== null}
                run={(work, done) => void change(`server:${server.id}`, work, done)}
              />
            ))}
          </ul>
          {data.pending.length ? (
            <>
              <p className="text-xs text-muted-foreground">
                These tools wait for you. The text comes from the server, not from FRIDAY. A changed
                tool does not run until you approve it. Approving does not run a tool, and running
                one still asks as before.
              </p>
              <ul className="space-y-2" aria-label="Tools waiting for approval">
                {data.pending.map((row) => (
                  <McpPendingRow
                    key={`${row.serverId}:${row.tool}`}
                    row={row}
                    busy={busy !== null}
                    error={failed?.key === keyOf(row) ? failed.error : ""}
                    onApprove={() => void approve(row)}
                  />
                ))}
              </ul>
              {data.total > data.pending.length ? (
                <p className="text-xs text-muted-foreground">
                  {data.total - data.pending.length} more follow after these.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </HudPanel>
  );
}
