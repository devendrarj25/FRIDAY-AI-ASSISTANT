import { useRef, useState } from "react";
import { toast } from "sonner";
import { Check, ListTree, Loader2, Pause, Play, PlusCircle, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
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

const SMALL = "h-7 px-2 text-note";

/** One text a server sent, under its own heading, in full (it scrolls) and as plain text. */
function ServerText({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-meta-sm uppercase tracking-wider text-muted-foreground">{label}</p>
      <p
        dir="ltr"
        // Scrollable with the keyboard too: the owner reads all of it before he approves.
        tabIndex={0}
        role="group"
        aria-label={label}
        className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 p-2 font-mono text-data-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
  working = false,
  error,
  onApprove,
}: {
  row: McpPendingTool;
  /** Something on the panel is being saved, so nothing else starts. */
  busy: boolean;
  /** This very row is being approved. */
  working?: boolean;
  error: string;
  onApprove: () => void;
}) {
  return (
    <li className="space-y-2 rounded-surface border border-border p-3 text-xs">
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
      {row.title ? <p className="break-words text-muted-foreground">Title: {row.title}</p> : null}
      {/* What it said and what it says now stand side by side where there is room. */}
      <div className="grid gap-2 lg:grid-cols-2">
        {row.changed.description ? (
          <>
            <ServerText label="Before" value={row.before || "(no description)"} />
            <ServerText label="Now" value={row.description || "(no description)"} />
          </>
        ) : (
          <div className="min-w-0 lg:col-span-2">
            <ServerText label="Description" value={row.description} />
          </div>
        )}
        {row.kind === "warned" || row.changed.inputs ? (
          <ServerText
            label={row.changed.inputs ? "Inputs now" : "Inputs"}
            value={row.inputs || "(none)"}
          />
        ) : null}
        {row.kind === "warned" || row.changed.hints ? (
          <div className="min-w-0 space-y-2">
            <ServerText label="Risk hints from the server" value={row.hints} />
            <ServerText label="Answer shape" value={row.answer} />
          </div>
        ) : null}
      </div>
      {row.changed.inputs || row.changed.hints ? (
        <p className="text-muted-foreground">
          FRIDAY keeps only the old description, so the old{" "}
          {[row.changed.inputs && "inputs", row.changed.hints && "title and hints"]
            .filter(Boolean)
            .join(", ")}{" "}
          cannot be shown beside the new.
        </p>
      ) : null}
      {row.cut ? (
        <p className="text-warning">This is too long to show whole. Approving covers all of it.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          className={SMALL}
          data-mcp-approve
          disabled={busy}
          aria-label={`Approve ${row.label} of ${row.serverName}`}
          onClick={onApprove}
        >
          {working ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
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
  working,
  run,
  onRemove,
  onOpen,
  onConnector,
}: {
  server: McpServer;
  busy: boolean;
  /** This very server is being read or saved. */
  working: boolean;
  run: (work: () => Promise<{ ok: boolean; error?: string }>, done: string) => void;
  onRemove: () => void;
  /** Opens its tools, prompts and resources. */
  onOpen?: ((id: string) => void) | undefined;
  onConnector?: (() => void) | undefined;
}) {
  const catalog = server.catalog;
  const own = server.source !== "connector";
  const state = server.enabled === false ? "Off" : server.running ? "Running" : "Stopped";
  return (
    <li className="space-y-1 border-b border-border/60 py-2 text-xs first:pt-0 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="min-w-0 break-words text-sm text-foreground">{server.name}</span>
        <StatusPill label={state} tone={server.running ? "accent" : "muted"} />
        <span className="text-muted-foreground">
          {catalog
            ? `${catalog.toolCount} tool${catalog.toolCount === 1 ? "" : "s"}`
            : "Tools not read yet"}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {onOpen ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL}
              data-service={`mcp:${server.id}`}
              aria-label={`Open ${server.name}`}
              onClick={() => onOpen(server.id)}
            >
              <ListTree className="size-3" /> Open
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className={SMALL}
            disabled={busy || server.enabled === false}
            aria-label={`Read the tools of ${server.name} again`}
            onClick={() => run(() => refreshMcpCatalog(server.id), `${server.name}: tools read.`)}
          >
            {working ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            Read tools
          </Button>
          {own ? (
            <>
              <Button
                size="sm"
                variant="outline"
                className={SMALL}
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
                  <Play className="size-3" />
                ) : (
                  <Pause className="size-3" />
                )}
                {server.enabled === false ? "Turn on" : "Turn off"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL}
                disabled={busy}
                aria-label={`Remove ${server.name}`}
                onClick={onRemove}
              >
                <Trash2 className="size-3" /> Remove
              </Button>
            </>
          ) : onConnector ? (
            <Button size="sm" variant="outline" className={SMALL} onClick={onConnector}>
              Change or disconnect
            </Button>
          ) : null}
        </span>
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
export function McpServersPanel({
  onOpen,
  onAdd,
  onConnector,
}: {
  onOpen?: (id: string) => void;
  /** Shows the servers that are ready to add. */
  onAdd?: () => void;
  /** Opens the old single MCP server connector, where its command is changed. */
  onConnector?: () => void;
} = {}) {
  const { supported, data, error, refresh } = useMcpServers();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: string } | null>(null);
  const [question, setQuestion] = useState<Confirm | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  /** The control the last change came from; a disabled or removed one drops the keyboard focus. */
  const from = useRef<HTMLElement | null>(null);
  if (!supported) return null;

  const remember = () => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && box.current?.contains(at)) from.current = at;
  };
  const keepFocus = () =>
    window.setTimeout(() => {
      const at = document.activeElement;
      // A question that is closing still holds the focus for a moment.
      if (at && at !== document.body && !at.closest('[role="alertdialog"]')) return;
      const back = from.current?.isConnected
        ? from.current
        : box.current?.querySelector<HTMLElement>("[data-mcp-approve]");
      (back ?? box.current)?.focus();
    }, 0);

  const change = async (
    key: string,
    work: () => Promise<{ ok: boolean; error?: string }>,
    done: string,
  ) => {
    remember();
    setBusy(key);
    const result = await work();
    if (result.ok) toast.success(done);
    else toast.error(result.error || "It did not work.");
    // The list is read before the buttons come back, so none of them stands beside an old state.
    await refresh();
    setBusy(null);
    keepFocus();
  };

  const approve = async (row: McpPendingTool) => {
    const key = keyOf(row);
    remember();
    setBusy(key);
    setFailed(null);
    const result = await approveMcpTool(row);
    if (result.ok) toast.success(`${row.label} approved.`);
    else {
      const problem = result.error || "The approval did not go through.";
      setFailed({ key, error: problem });
      // The row may be replaced by the new text at once, so the reason is also said outside it.
      toast.error(`${row.label} was not approved. ${problem}`);
    }
    // The list is read before the buttons come back, so none of them stands beside an old state.
    await refresh();
    setBusy(null);
    keepFocus();
  };

  const askRemove = (server: McpServer) => {
    remember();
    setQuestion({
      title: `Remove ${server.name}?`,
      lines: [
        "FRIDAY stops this server and forgets it, with its saved keys and what you approved for its tools.",
        "Nothing is deleted at the server's own side. Turn off keeps it here for later.",
      ],
      confirmLabel: "Remove",
      destructive: true,
      run: () =>
        void change(
          `server:${server.id}`,
          () => removeMcpServer(server.id),
          `${server.name} removed.`,
        ),
    });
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
          hint="An MCP server gives FRIDAY more tools: a folder, a browser, your notes, a database."
          {...(onAdd
            ? {
                action: (
                  <Button size="sm" onClick={onAdd}>
                    <PlusCircle className="size-4" /> Choose a ready one
                  </Button>
                ),
              }
            : {})}
        />
      ) : (
        <div ref={box} tabIndex={-1} className="space-y-4 focus:outline-none">
          <ul>
            {data.servers.map((server) => (
              <ServerRow
                key={server.id}
                server={server}
                busy={busy !== null}
                working={busy === `server:${server.id}`}
                run={(work, done) => void change(`server:${server.id}`, work, done)}
                onRemove={() => askRemove(server)}
                onOpen={onOpen}
                onConnector={onConnector}
              />
            ))}
          </ul>
          {data.pending.length ? (
            <section aria-label="Tools waiting for approval" className="space-y-2">
              <h3 className="label-xs text-warning">Waiting for you ({data.total})</h3>
              <p className="text-xs text-muted-foreground">
                These tools wait for you. The text comes from the server, not from FRIDAY. A changed
                tool does not run until you approve it. Approving does not run a tool, and running
                one still asks as before.
              </p>
              <ul className="space-y-2">
                {data.pending.map((row) => (
                  <McpPendingRow
                    key={`${row.serverId}:${row.tool}`}
                    row={row}
                    busy={busy !== null}
                    working={busy === keyOf(row)}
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
            </section>
          ) : null}
        </div>
      )}
      <ConfirmDialog
        pending={question}
        onClose={() => {
          setQuestion(null);
          keepFocus();
        }}
      />
    </HudPanel>
  );
}
