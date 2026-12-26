/** One MCP server opened over the page: a switch per tool, its prompts and resources, a try-out, runs without the owner. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { FileText, Loader2, MessageSquareQuote, RefreshCw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { Switch } from "@/components/ui/switch";
import { copyText } from "@/lib/friday/clipboard";
import {
  readMcpExtra,
  readMcpExtras,
  readMcpTools,
  refreshMcpCatalog,
  runConnectorAction,
  setMcpTools,
  type Connector,
  type McpExtras,
  type McpServer,
  type McpToolRow,
} from "@/lib/friday/connectors";
import { DetailsSheet } from "../capability/DetailsSheet";
import { SMALL_BUTTON } from "../tools/tool-button";
import { inputLabel, plainStartError } from "./connector-model";
import { RunRows } from "./RunRows";
import { OwnApprovals } from "./ServiceApprovals";
import { UnattendedPanel } from "./UnattendedPanel";
import { serviceOfRun, type ConnectorRun } from "./use-connector-runs";

type Tab = "tools" | "prompts" | "resources" | "alone" | "runs";

export function McpServerDetails({
  server,
  service,
  runs,
  now,
  onClose,
  onWaiting,
  refresh,
}: {
  server: McpServer;
  /** The same server as a service (its calls and the owner's rule for it). */
  service: Connector | undefined;
  runs: ConnectorRun[] | null;
  now: number;
  onClose: () => void;
  /** Shows the tools that wait for the owner's approval. */
  onWaiting: () => void;
  refresh: () => void;
}) {
  const [tab, setTab] = useState<Tab>("tools");
  const [tools, setTools] = useState<McpToolRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const off = server.enabled === false;

  const load = useCallback(async () => {
    const answer = await readMcpTools(server.id);
    setTools(answer.ok ? ((answer as { tools?: McpToolRow[] }).tools ?? []) : null);
    setError(answer.ok ? "" : (answer.error ?? ""));
  }, [server.id]);
  const version = server.catalog?.catalogHash;
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void load();
    });
    return () => {
      live = false;
    };
  }, [load, version]);

  const read = async () => {
    setBusy("read");
    const answer = await refreshMcpCatalog(server.id);
    if (answer.ok) toast.success(`${server.name}: tools read.`);
    else toast.error(plainStartError(answer.error || "It did not work."));
    await load();
    setBusy(null);
    refresh();
  };
  const switchTools = async (names: string[], on: boolean) => {
    setBusy(names.length === 1 ? names[0]! : "all");
    const answer = await setMcpTools(server.id, names, on);
    if (!answer.ok) toast.error(answer.error || "The change could not be saved.");
    await load();
    setBusy(null);
    refresh();
  };
  const own = (runs ?? []).filter(
    (run) => serviceOfRun(run) === (server.source === "connector" ? "mcp" : `mcp:${server.id}`),
  );

  return (
    <DetailsSheet
      title={server.name}
      badges={
        <StatusPill
          label={off ? "Off" : server.running ? "Running" : "Stopped"}
          tone={server.running ? "accent" : "muted"}
        />
      }
      summary={server.url || [server.command, ...server.args].join(" ")}
      idPrefix="mcp-server"
      backTo={`[data-service="mcp:${server.id}"]`}
      value={tab}
      onTab={(key) => setTab(key as Tab)}
      onClose={onClose}
      tabs={[
        { key: "tools", label: "Tools", ...(tools ? { count: tools.length } : {}) },
        { key: "prompts", label: "Prompts" },
        { key: "resources", label: "Resources" },
        { key: "alone", label: "Without you" },
        { key: "runs", label: "Last calls", ...(runs ? { count: own.length } : {}) },
      ]}
      header={
        <div className="flex flex-wrap items-center gap-2">
          {service ? (
            <div className="w-full empty:hidden">
              <OwnApprovals id={service.id} />
            </div>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy !== null || off}
            title={off ? "Turn the server on first" : undefined}
            onClick={() => void read()}
          >
            {busy === "read" ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            Read tools
          </Button>
          {server.envNames.length ? (
            <span className="text-note text-muted-foreground">
              Keys it gets: {server.envNames.join(", ")}
            </span>
          ) : null}
        </div>
      }
    >
      {tab === "tools" ? (
        error ? (
          <ErrorState
            title="The tools could not be read"
            error={error}
            onRetry={() => void load()}
          />
        ) : !tools ? (
          <LoadingState label="Reading the tools…" rows={3} />
        ) : !tools.length ? (
          <EmptyState
            icon={Wrench}
            title="Its tools were not read yet"
            hint={off ? "Turn the server on first." : "Press Read tools: FRIDAY starts it once."}
          />
        ) : (
          <ToolSwitches
            tools={tools}
            service={service}
            busy={busy}
            setBusy={setBusy}
            onSwitch={(names, on) => void switchTools(names, on)}
            onWaiting={onWaiting}
            refresh={refresh}
          />
        )
      ) : tab === "prompts" || tab === "resources" ? (
        <Extras key={tab} server={server} kind={tab} />
      ) : tab === "alone" ? (
        service ? (
          <UnattendedPanel service={service} onSaved={refresh} />
        ) : (
          <EmptyState title="Read its tools first" />
        )
      ) : own.length ? (
        <RunRows runs={own} now={now} />
      ) : (
        <EmptyState title="Nothing was called yet" />
      )}
    </DetailsSheet>
  );
}

function ToolSwitches({
  tools,
  service,
  busy,
  setBusy,
  onSwitch,
  onWaiting,
  refresh,
}: {
  tools: McpToolRow[];
  service: Connector | undefined;
  busy: string | null;
  setBusy: (what: string | null) => void;
  onSwitch: (names: string[], on: boolean) => void;
  onWaiting: () => void;
  refresh: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);
  const on = tools.filter((tool) => tool.on).length;

  const run = async (tool: McpToolRow) => {
    const action = service?.actions.find(
      (row) => row.id === tool.name || row.id === `mcp:${tool.name}`,
    );
    if (!service || !action) return;
    setBusy(`run:${tool.name}`);
    setAnswer(null);
    const given = Object.fromEntries(
      tool.inputs.map((name) => [name, values[`${tool.name}.${name}`] ?? ""]),
    );
    const result = await runConnectorAction(
      service,
      action,
      service.id === "mcp" ? { arguments: JSON.stringify(filled(given)) } : filled(given),
    );
    setBusy(null);
    setAnswer({
      ok: result.ok,
      text: result.ok
        ? (result.lines ?? []).join("\n") || "(nothing returned)"
        : result.error || "The call failed.",
    });
    refresh();
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span role="status">
          {on} of {tools.length} on. An off tool is not shown to FRIDAY and does not run.
        </span>
        <span className="ml-auto flex gap-1">
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy !== null || on === tools.length}
            onClick={() =>
              onSwitch(
                tools.map((tool) => tool.name),
                true,
              )
            }
          >
            All on
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={busy !== null || !on}
            onClick={() =>
              onSwitch(
                tools.map((tool) => tool.name),
                false,
              )
            }
          >
            All off
          </Button>
        </span>
      </div>
      <ul className="divide-y divide-border/60">
        {tools.map((tool) => (
          <li key={tool.name} className="space-y-2 py-2 text-xs">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-foreground">{tool.name}</span>
                  <StatusPill
                    label={tool.risk === "safe" ? "reads" : "asks first"}
                    tone={tool.risk === "safe" ? "muted" : "warning"}
                  />
                  {tool.waits ? <StatusPill label="waits for you" tone="warning" /> : null}
                </p>
                <p
                  className="line-clamp-3 break-words text-muted-foreground"
                  title={tool.description}
                >
                  {tool.description || "It says nothing about itself."}
                </p>
              </div>
              {tool.waits ? (
                <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={onWaiting}>
                  Review
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  aria-expanded={open === tool.name}
                  aria-label={`Try ${tool.name}`}
                  disabled={!tool.on || !service?.connected}
                  title={tool.on ? undefined : "Switch it on first"}
                  onClick={() => {
                    setAnswer(null);
                    setOpen(open === tool.name ? null : tool.name);
                  }}
                >
                  Try
                </Button>
              )}
              <Switch
                checked={tool.on}
                aria-label={tool.name}
                disabled={busy !== null}
                onCheckedChange={(next) => onSwitch([tool.name], next)}
              />
            </div>
            {open === tool.name ? (
              <form
                className="space-y-2 rounded-surface border border-border/60 p-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(tool);
                }}
              >
                {tool.inputs.length ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {tool.inputs.map((name) => (
                      <Input
                        key={name}
                        className="h-8"
                        aria-label={`${tool.name}: ${inputLabel(name)}`}
                        placeholder={`${inputLabel(name)}${tool.required.includes(name) ? "" : " (optional)"}`}
                        value={values[`${tool.name}.${name}`] ?? ""}
                        onChange={(event) =>
                          setValues((was) => ({
                            ...was,
                            [`${tool.name}.${name}`]: event.target.value,
                          }))
                        }
                      />
                    ))}
                  </div>
                ) : null}
                <Button size="sm" type="submit" className={SMALL_BUTTON} disabled={busy !== null}>
                  {busy === `run:${tool.name}` ? <Loader2 className="size-3 animate-spin" /> : null}
                  Run {tool.name}
                </Button>
                {answer ? <Outside failed={!answer.ok}>{answer.text}</Outside> : null}
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const filled = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));

/** Text that came from the server, as plain text that scrolls. */
function Outside({ failed = false, children }: { failed?: boolean; children: ReactNode }) {
  return (
    <p
      dir="ltr"
      tabIndex={0}
      role="group"
      aria-label="Answer of the server"
      className={`max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 p-2 font-mono text-data-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${failed ? "text-destructive" : ""}`}
    >
      {children}
    </p>
  );
}

/** Its prompts or its resources, read from the server when the tab opens, each shown as text on request. */
function Extras({ server, kind }: { server: McpServer; kind: "prompts" | "resources" }) {
  const off = server.enabled === false;
  const [data, setData] = useState<McpExtras | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState<{ key: string; ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setData(null);
    setData(await readMcpExtras(server.id));
  }, [server.id]);
  useEffect(() => {
    if (off) return;
    let live = true;
    void readMcpExtras(server.id).then((answer) => live && setData(answer));
    return () => {
      live = false;
    };
  }, [server.id, off]);

  const open = async (key: string, wanted: Parameters<typeof readMcpExtra>[1]) => {
    setBusy(key);
    const answer = await readMcpExtra(server.id, wanted);
    setBusy(null);
    setShown({
      key,
      ok: answer.ok,
      text: answer.ok
        ? ((answer as { text?: string }).text ?? "") || "(empty)"
        : answer.error || "It could not be read.",
    });
  };

  if (off)
    return <EmptyState title="The server is off" hint="Turn it on to read what it offers." />;
  if (!data) return <LoadingState label={`Asking ${server.name}…`} rows={3} />;
  if (!data.ok)
    return (
      <ErrorState
        title={`${server.name} did not answer`}
        error={plainStartError(data.error || "")}
        onRetry={() => void load()}
      />
    );
  const rows =
    kind === "prompts"
      ? (data.prompts ?? []).map((row) => ({
          key: row.name,
          title: row.title || row.name,
          detail: row.description,
          inputs: row.inputs,
          wanted: { prompt: row.name },
        }))
      : (data.resources ?? []).map((row) => ({
          key: row.uri,
          title: row.name,
          detail: [row.uri, row.type, row.description].filter(Boolean).join(" · "),
          inputs: [],
          wanted: { uri: row.uri },
        }));
  if (!rows.length)
    return (
      <EmptyState
        icon={kind === "prompts" ? MessageSquareQuote : FileText}
        title={`${server.name} offers no ${kind}`}
        hint="Many servers only bring tools."
      />
    );
  return (
    <ul className="divide-y divide-border/60">
      {rows.map((row) => (
        <li key={row.key} className="space-y-2 py-2 text-xs">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm text-foreground">{row.title}</p>
              <p className="break-words text-muted-foreground">{row.detail}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-label={`Show ${row.title}`}
              disabled={
                busy !== null ||
                row.inputs.some((arg) => arg.required && !values[`${row.key}.${arg.name}`]?.trim())
              }
              title={row.inputs.some((arg) => arg.required) ? "Fill in what it needs" : undefined}
              onClick={() =>
                void open(row.key, {
                  ...row.wanted,
                  args: filled(
                    Object.fromEntries(
                      row.inputs.map((arg) => [arg.name, values[`${row.key}.${arg.name}`] ?? ""]),
                    ),
                  ),
                })
              }
            >
              {busy === row.key ? <Loader2 className="size-3 animate-spin" /> : null}
              Show
            </Button>
          </div>
          {row.inputs.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {row.inputs.map((arg) => (
                <Input
                  key={arg.name}
                  className="h-8"
                  aria-label={`${row.title}: ${inputLabel(arg.name)}`}
                  placeholder={`${inputLabel(arg.name)}${arg.required ? "" : " (optional)"}`}
                  value={values[`${row.key}.${arg.name}`] ?? ""}
                  onChange={(event) =>
                    setValues((was) => ({ ...was, [`${row.key}.${arg.name}`]: event.target.value }))
                  }
                />
              ))}
            </div>
          ) : null}
          {shown?.key === row.key ? (
            <div className="space-y-1">
              <Outside failed={!shown.ok}>{shown.text}</Outside>
              {shown.ok ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  onClick={() =>
                    void copyText(shown.text).then((ok) =>
                      ok ? toast.success("Copied.") : toast.error("It could not be copied."),
                    )
                  }
                >
                  Copy
                </Button>
              ) : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
