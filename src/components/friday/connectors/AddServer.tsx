/**
 * Three ways to an MCP server: a ready one, one of the owner's own, or one found in the public registry. A server is
 * saved first and its tools are read right after, so a wrong command shows at once. Nothing it offers runs by itself.
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ExternalLink, Loader2, PlusCircle, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  EmptyState,
  FilterTabs,
  HudPanel,
  SegmentedControl,
  StatusPill,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askConfirm } from "@/lib/friday/ask-owner";
import { refreshMcpCatalog, saveMcpServer, useMcpServers } from "@/lib/friday/connectors";
import { desktopApi } from "@/lib/friday/desktop";
import {
  isOutsideAddress,
  MCP_PRESETS,
  presetDraft,
  serverIdFrom,
  type McpPreset,
  type McpServerDraft,
} from "@/lib/friday/mcp-presets";
import { SMALL_BUTTON } from "../tools/tool-button";
import { plainStartError } from "./connector-model";

/** Saves a server and reads its tools. An address outside this PC needs a yes that names it. False: nothing was saved. */
async function addServer(draft: McpServerDraft): Promise<boolean> {
  const outside = isOutsideAddress(draft.url);
  if (outside) {
    const yes = await askConfirm({
      title: `Let FRIDAY talk to ${new URL(draft.url!).hostname}?`,
      lines: [
        `This server is not on your PC: ${draft.url}`,
        "What FRIDAY asks its tools goes there. Its answers are treated as text from outside.",
      ],
      confirmLabel: "Add it",
    });
    if (!yes) return false;
  }
  const { secrets, command, url, args, ...rest } = draft;
  const saved = await saveMcpServer(
    {
      ...rest,
      transport: url ? "http" : "stdio",
      ...(url
        ? { url, ...(outside ? { ownerApprovedRemote: true } : {}) }
        : { command: command ?? "", args: args ?? [] }),
    },
    secrets,
  );
  if (!saved.ok) {
    toast.error(saved.error || "The server could not be saved.");
    return false;
  }
  toast.message(`${draft.name} is saved. Reading its tools…`);
  const read = await refreshMcpCatalog(draft.id);
  if (read.ok) toast.success(`${draft.name} is ready.`);
  else
    toast.error(
      `${draft.name} is saved, but its tools could not be read. ${plainStartError(read.error ?? "")}`,
    );
  return true;
}

function Busy({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <Loader2 className="size-3 animate-spin" /> : <>{children}</>;
}

export function ReadyServers({ onAdded }: { onAdded: (id: string) => void }) {
  const { data } = useMcpServers();
  const [group, setGroup] = useState("all");
  const [busy, setBusy] = useState<string | null>(null);
  /** The ready server that asks for its one value now, and what was typed. */
  const [asking, setAsking] = useState<{ id: string; answer: string } | null>(null);
  const have = new Set(data?.servers.map((server) => server.id));
  const groups = [...new Set(MCP_PRESETS.map((preset) => preset.group))];
  const shown = MCP_PRESETS.filter((preset) => group === "all" || preset.group === group);

  const add = async (preset: McpPreset) => {
    const answer = asking?.id === preset.id ? asking.answer.trim() : "";
    if (preset.asks && !answer) {
      if (asking?.id !== preset.id) setAsking({ id: preset.id, answer: "" });
      return;
    }
    setBusy(preset.id);
    const ok = await addServer(presetDraft(preset, answer));
    setBusy(null);
    if (!ok) return;
    setAsking(null);
    onAdded(preset.id);
  };

  return (
    <HudPanel
      title="Ready to add"
      icon={PlusCircle}
      hint={`${shown.length} servers`}
      actions={
        <FilterTabs
          label="Kind of server"
          value={group}
          onChange={setGroup}
          tabs={[{ key: "all", label: "All" }, ...groups.map((key) => ({ key, label: key }))]}
        />
      }
    >
      <p className="mb-3 text-xs text-muted-foreground">
        Made by others and read from npm or PyPI in their newest version when they start. Add one
        only when you want what it does. Its tools that change something always ask you.
      </p>
      <ul className="grid gap-2 lg:grid-cols-2">
        {shown.map((preset) => (
          <li key={preset.id} className="hud-tile space-y-1.5 rounded-surface p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-sm text-foreground">{preset.name}</span>
              {preset.url ? <StatusPill label="online" tone="warning" /> : null}
              {preset.needs ? <StatusPill label={`needs ${preset.needs}`} tone="muted" /> : null}
              {have.has(preset.id) ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Open ${preset.name}`}
                  onClick={() => onAdded(preset.id)}
                >
                  Open
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Add ${preset.name}`}
                  disabled={busy !== null || (asking?.id === preset.id && !asking.answer.trim())}
                  title={
                    asking?.id === preset.id && !asking.answer.trim()
                      ? `${preset.asks?.label} is needed`
                      : undefined
                  }
                  onClick={() => void add(preset)}
                >
                  <Busy on={busy === preset.id}>
                    <PlusCircle className="size-3" />
                  </Busy>
                  Add
                </Button>
              )}
            </div>
            <p className="text-muted-foreground">{preset.what}</p>
            <p className="break-all font-mono text-meta-sm text-muted-foreground">
              {preset.url ?? [preset.command, ...(preset.args ?? [])].join(" ")}
            </p>
            {preset.asks && asking?.id === preset.id ? (
              <form
                className="space-y-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (busy === null) void add(preset);
                }}
              >
                <Label className="text-xs text-muted-foreground" htmlFor={`ready-${preset.id}`}>
                  {preset.asks.label}
                </Label>
                <Input
                  id={`ready-${preset.id}`}
                  autoFocus
                  autoComplete="off"
                  type={preset.asks.kind === "secret" ? "password" : "text"}
                  placeholder={preset.asks.hint}
                  value={asking.answer}
                  onChange={(event) => setAsking({ id: preset.id, answer: event.target.value })}
                />
                {preset.asks.kind === "secret" ? (
                  <p className="text-muted-foreground">Kept in the encrypted store on this PC.</p>
                ) : null}
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </HudPanel>
  );
}

/** One line of settings (NAME=value) per row; the values go to the encrypted store, only the names to the file. */
function readSecrets(text: string): { secrets: Record<string, string>; wrong: string } {
  const secrets: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const found = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line);
    if (!found) return { secrets, wrong: "Write each key as NAME=value on a line of its own." };
    secrets[found[1]!] = found[2]!;
  }
  return { secrets, wrong: "" };
}

export function AddServerForm({
  start,
  onAdded,
}: {
  start: { name: string; url: string } | null;
  onAdded: (id: string) => void;
}) {
  const { data } = useMcpServers();
  const [name, setName] = useState(start?.name ?? "");
  const [way, setWay] = useState<"program" | "address">(start?.url ? "address" : "program");
  const [command, setCommand] = useState("");
  const [cwd, setCwd] = useState("");
  const [url, setUrl] = useState(start?.url ?? "");
  const [bearer, setBearer] = useState("");
  const [keys, setKeys] = useState("");
  const [busy, setBusy] = useState(false);

  const id = serverIdFrom(name);
  const { secrets, wrong } = readSecrets(keys);
  const taken = data?.servers.some((server) => server.id === id);
  const problem = !id
    ? "Give the server a name in Latin letters or digits."
    : taken
      ? "You have a server with this name."
      : way === "program"
        ? command.trim()
          ? wrong
          : "Give the command that starts it."
        : /^https?:\/\/\S+$/i.test(url.trim())
          ? ""
          : "Give an address that starts with http:// or https://.";

  const add = async () => {
    setBusy(true);
    const ok = await addServer(
      way === "program"
        ? {
            id,
            name: name.trim(),
            command: command.trim(),
            ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
            envNames: Object.keys(secrets),
            secrets,
            startupTimeoutMs: 120_000,
          }
        : {
            id,
            name: name.trim(),
            url: url.trim(),
            ...(bearer.trim() ? { secrets: { bearer: bearer.trim() } } : {}),
          },
    );
    setBusy(false);
    if (ok) onAdded(id);
  };

  const field = (
    key: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
    type = "text",
  ) => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" htmlFor={`mcp-${key}`}>
        {label}
      </Label>
      <Input
        id={`mcp-${key}`}
        type={type}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );

  return (
    <HudPanel title="Add your own server" icon={PlusCircle}>
      <form
        className="max-w-3xl space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!problem && !busy) void add();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {field("name", "Name", name, setName, "My notes")}
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">How it is reached</p>
            <SegmentedControl
              label="How it is reached"
              value={way}
              options={[
                { id: "program", label: "Program on this PC" },
                { id: "address", label: "Address" },
              ]}
              onChange={setWay}
            />
          </div>
          {way === "program" ? (
            <>
              {field("command", "Start command", command, setCommand, "npx -y my-mcp-server")}
              {field("cwd", "Start in folder (optional)", cwd, setCwd, "D:\\Projects\\my-app")}
            </>
          ) : (
            <>
              {field("url", "Address", url, setUrl, "http://127.0.0.1:3000/mcp")}
              {field("bearer", "Token (optional)", bearer, setBearer, "", "password")}
            </>
          )}
        </div>
        {way === "program" ? (
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground" htmlFor="mcp-keys">
              Keys it needs (optional), one per line as NAME=value
            </Label>
            <textarea
              id="mcp-keys"
              value={keys}
              rows={3}
              spellCheck={false}
              onChange={(event) => setKeys(event.target.value)}
              className="w-full rounded-surface border border-border bg-transparent p-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          The command runs on your PC with your rights, so add only what you trust. Keys go to the
          encrypted store. The server starts when a tool of it is used and stops when it is idle.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" type="submit" disabled={Boolean(problem) || busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <PlusCircle className="size-4" />}
            Add and read its tools
          </Button>
          {problem ? <p className="text-xs text-muted-foreground">{problem}</p> : null}
        </div>
      </form>
    </HudPanel>
  );
}

type Found = {
  name: string;
  title: string;
  description: string;
  version: string;
  remotes: { type: string; url: string }[];
};

/** The public MCP registry, read only. What it says about a server is its publisher's own text. */
export function FindServers({ onUse }: { onUse: (server: { name: string; url: string }) => void }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Found[] | null>(null);
  const [cursor, setCursor] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const search = async (more = false) => {
    setBusy(true);
    setError("");
    let answer: { ok?: boolean; error?: string; servers?: Found[]; nextCursor?: string } | null;
    try {
      answer = (await desktopApi()?.mcpDesk?.({
        action: "registry-search",
        query: query.trim(),
        ...(more && cursor ? { cursor } : {}),
      })) as typeof answer;
    } catch (failure) {
      answer = { ok: false, error: (failure as Error).message };
    }
    setBusy(false);
    if (!answer?.ok) {
      setError(answer?.error || "The registry did not answer.");
      return;
    }
    setRows((was) => [...(more ? (was ?? []) : []), ...(answer.servers ?? [])]);
    setCursor(answer.nextCursor ?? "");
  };

  return (
    <HudPanel title="Find a server" icon={Search} hint="the public MCP registry">
      <form
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void search();
        }}
      >
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="calendar, database, maps…"
          aria-label="Search the MCP registry"
          className="h-8 max-w-sm font-mono text-xs"
        />
        <Button size="sm" type="submit" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
          Search
        </Button>
        <p className="w-full text-xs text-muted-foreground">
          Only your search words leave this PC. Nothing is added or started from here.
        </p>
      </form>
      {error ? (
        <ErrorState
          title="The registry could not be read"
          error={error}
          onRetry={() => void search()}
        />
      ) : rows && !rows.length ? (
        <EmptyState icon={Search} title="Nothing found" hint="Try another word." />
      ) : rows ? (
        <>
          <ul className="divide-y divide-border/60">
            {rows.map((row, index) => {
              const remote = row.remotes[0]?.url;
              return (
                <li key={`${row.name}-${index}`} className="flex items-start gap-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm text-foreground">
                      {row.title || row.name}{" "}
                      <span className="font-mono text-meta-sm text-muted-foreground">
                        {row.name} {row.version}
                      </span>
                    </p>
                    <p className="break-words text-muted-foreground">{row.description}</p>
                  </div>
                  {remote ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      aria-label={`Use ${row.title || row.name}`}
                      onClick={() =>
                        onUse({ name: row.title || row.name.split("/").pop()!, url: remote })
                      }
                    >
                      <ExternalLink className="size-3" /> Use it
                    </Button>
                  ) : (
                    <span className="shrink-0 text-muted-foreground">
                      needs its own start command
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {cursor ? (
            <div className="pt-2 text-center">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void search(true)}>
                Show more
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={Search}
          title="Search the public list of MCP servers"
          hint="Type what you need, or press Search to look around."
        />
      )}
    </HudPanel>
  );
}
