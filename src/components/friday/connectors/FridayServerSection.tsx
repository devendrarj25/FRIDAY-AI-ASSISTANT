/** FRIDAY as an MCP server: other programs on this PC may use her, each paired by the owner with what he allows it. */
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Copy, KeyRound, Loader2, PowerOff, RotateCcw, Server, Undo2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, FilterTabs, HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { autonomy } from "@/lib/friday/self/autonomy";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { McpApproval, McpDesk } from "./use-mcp-desk";

const SCOPES = [
  { key: "read", what: "ask questions and look things up" },
  { key: "write", what: "change things, each after your yes" },
  { key: "exec", what: "run programs, each after your yes" },
  { key: "memory", what: "read what FRIDAY remembers" },
  { key: "browser", what: "read web pages" },
  { key: "sandbox", what: "run code in the sandbox" },
  { key: "files", what: "read files of the FRIDAY folder" },
] as const;

const copy = async (text: string, what: string) => {
  if (await copyText(text)) toast.success(`${what} copied.`);
  else toast.error("It could not be copied.");
};

export function ApprovalRow({ row, desk }: { row: McpApproval; desk: McpDesk }) {
  const working = desk.busy !== null;
  const args =
    row.args && Object.keys(row.args).length
      ? typeof row.args === "string"
        ? row.args
        : JSON.stringify(row.args, null, 1)
      : "";
  return (
    <li className="space-y-1.5 rounded-surface border border-border p-2 text-xs">
      <p>
        {row.clientId} asks to run {row.tool} ({row.risk}).
      </p>
      {args ? (
        <p
          tabIndex={0}
          role="group"
          aria-label="What it sends"
          className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all font-mono text-note text-muted-foreground"
        >
          {args}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className={SMALL_BUTTON}
          disabled={working}
          onClick={() =>
            void desk.run("decide", "Allowed once.", { approvalId: row.id, allow: true })
          }
        >
          Allow
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          disabled={working}
          onClick={() => void desk.run("decide", "Refused.", { approvalId: row.id, allow: false })}
        >
          Deny
        </Button>
        {row.risk !== "exec" ? (
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={working}
            onClick={() =>
              void desk.run("always", `${row.clientId} may always run ${row.tool}.`, {
                clientId: row.clientId,
                tool: row.tool,
              })
            }
          >
            Always allow this tool
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function FridayServerSection({ desk }: { desk: McpDesk }) {
  const { status, snippets, busy } = desk;
  const [secret, setSecret] = useState("");
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [scopes, setScopes] = useState<string[]>(["read"]);
  const [picked, setPicked] = useState("");
  const stopped = useSyncExternalStore(
    autonomy.subscribe,
    () => autonomy.getSnapshot().halted,
    () => false,
  );
  const on = status?.enabled === true;
  const working = busy !== null;
  const snippet = snippets.find((row) => row.id === picked) ?? snippets[0];

  const act = async (action: string, done: string, extra: Record<string, unknown> = {}) => {
    const answer = await desk.run(action, done, extra);
    if (answer.installSecret) setSecret(answer.installSecret);
    if (answer.token) setToken(answer.token);
    if (answer.code) setCode(answer.code);
    if (answer.ok !== false && action === "approve") setCode("");
    return answer;
  };
  const cutOff = async () => {
    const yes = await askConfirm({
      title: "Turn it off and unpair everyone?",
      lines: [
        "Every program loses its pairing at once and running calls stop.",
        "Each one needs a new code from you before it can use FRIDAY again.",
      ],
      confirmLabel: "Turn off and unpair",
      destructive: true,
    });
    if (!yes) return;
    setSecret("");
    setToken("");
    setCode("");
    await act("panic", "The server is off and nobody is paired.");
  };

  return (
    <div className="space-y-4">
      <HudPanel
        title="FRIDAY as an MCP server"
        icon={Server}
        hint={status === null ? "not read yet" : on ? "On" : "Off"}
        actions={
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={working || (!on && !status?.clients?.length)}
            title="Off, and nobody stays paired"
            onClick={() => void cutOff()}
          >
            <PowerOff className="size-3" /> Turn off and unpair all
          </Button>
        }
      >
        <p className="mb-2 text-xs text-muted-foreground">
          Other programs on this PC can use what FRIDAY can do. Nothing outside this PC reaches it.
          A program pairs with a short code you approve here, and what it changes waits for you.
        </p>
        <ToggleRow
          label="Let programs on this PC connect"
          hint={
            status?.halted
              ? stopped
                ? "Stop everything holds it now: no call runs until FRIDAY is resumed."
                : "Calls are held since everyone was unpaired."
              : "Off until you turn it on. Stop everything halts every call."
          }
          on={on}
          disabled={working || status === null}
          onToggle={() =>
            void act(
              on ? "disable" : "enable",
              on ? "The server is off." : "The server is on, on this PC only.",
            )
          }
        />
        {status?.halted && !stopped ? (
          <Button
            size="sm"
            variant="outline"
            className={`${SMALL_BUTTON} mt-2`}
            disabled={working}
            onClick={() => void act("resume", "Calls can run again.")}
          >
            <RotateCcw className="size-3" /> Let calls run again
          </Button>
        ) : null}
        {secret ? (
          <OnceShown
            label="Install secret (shown once). It is already in the text for each program below."
            value={secret}
          />
        ) : null}
      </HudPanel>

      <HudPanel title="Pair a program" icon={KeyRound}>
        <ol className="space-y-3 text-xs">
          <li className="space-y-1.5">
            <p className="text-foreground">1. Add FRIDAY to the program</p>
            {snippets.length ? (
              <div className="space-y-2">
                <FilterTabs
                  label="Program"
                  wrap
                  value={snippet?.id ?? ""}
                  onChange={setPicked}
                  tabs={snippets.map((row) => ({ key: row.id, label: row.title }))}
                />
                {snippet?.note ? <p className="text-muted-foreground">{snippet.note}</p> : null}
                {snippet?.path ? <p className="break-all font-mono">{snippet.path}</p> : null}
                <textarea
                  readOnly
                  aria-label={`Settings text for ${snippet?.title ?? "the program"}`}
                  value={snippet?.text ?? ""}
                  className="h-28 w-full rounded-surface border border-border bg-transparent p-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    onClick={() => void copy(snippet?.text ?? "", "The text is")}
                  >
                    <Copy className="size-3" /> Copy
                  </Button>
                  {snippet?.write ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={working}
                      onClick={() =>
                        void act(
                          "write-config",
                          "Written. A file that was there before is kept as a backup beside it.",
                          { id: snippet.id },
                        )
                      }
                    >
                      Write it for me
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">The settings text could not be read.</p>
            )}
          </li>
          <li className="space-y-1.5">
            <p className="text-foreground">2. What it may do</p>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {SCOPES.map((scope) => (
                <li key={scope.key} className="flex items-center gap-2">
                  <Checkbox
                    id={`scope-${scope.key}`}
                    checked={scopes.includes(scope.key)}
                    onCheckedChange={(next) =>
                      setScopes((was) =>
                        next === true
                          ? [...was, scope.key]
                          : was.filter((item) => item !== scope.key),
                      )
                    }
                  />
                  <label htmlFor={`scope-${scope.key}`}>
                    <span className="font-mono">{scope.key}</span>{" "}
                    <span className="text-muted-foreground">{scope.what}</span>
                  </label>
                </li>
              ))}
            </ul>
          </li>
          <li className="space-y-1.5">
            <p className="text-foreground">3. Make a code and approve it</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={!on || working}
                title={on ? undefined : "Turn the server on first"}
                onClick={() => void act("pair", "")}
              >
                New code
              </Button>
              {code ? (
                <span className="font-mono text-sm tracking-widest">{code}</span>
              ) : (
                <span className="text-muted-foreground">
                  {on ? "No code yet" : "Turn the server on first"}
                </span>
              )}
              <Button
                size="sm"
                className={SMALL_BUTTON}
                disabled={!code || !scopes.length || working}
                title={
                  !code
                    ? "Make a code first"
                    : scopes.length
                      ? undefined
                      : "Tick what it may do first"
                }
                onClick={() =>
                  void act("approve", "Paired. Give the program its token now.", { code, scopes })
                }
              >
                {busy?.startsWith("approve") ? <Loader2 className="size-3 animate-spin" /> : null}
                Approve code
              </Button>
            </div>
            {token ? (
              <OnceShown
                label="Token for the program (shown once). Put it where the text says FRIDAY_MCP_TOKEN."
                value={token}
              />
            ) : null}
          </li>
        </ol>
      </HudPanel>

      <HudPanel
        title="Paired programs"
        icon={Users}
        hint={`${status?.clients?.length ?? 0} paired`}
        actions={
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={working || !status?.clients?.length}
            title="Takes back the last file a program changed through FRIDAY"
            onClick={() => void act("undo", "The last change was taken back.")}
          >
            <Undo2 className="size-3" /> Undo last change
          </Button>
        }
      >
        {status?.approvals?.length ? (
          <ul aria-label="Waits for your yes" className="mb-3 space-y-2">
            {status.approvals.map((row) => (
              <ApprovalRow key={row.id} row={row} desk={desk} />
            ))}
          </ul>
        ) : null}
        {status?.clients?.length ? (
          <ul className="divide-y divide-border/60">
            {status.clients.map((client) => (
              <li
                key={client.id}
                className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs"
              >
                <span className="min-w-0 break-all font-mono">{client.label || client.id}</span>
                <span className="flex flex-wrap items-center gap-1">
                  {(client.scopes ?? []).map((scope) => (
                    <StatusPill key={scope} label={scope} tone="muted" />
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Revoke ${client.label || client.id}`}
                    disabled={working}
                    onClick={() =>
                      void askConfirm({
                        title: `Unpair ${client.label || client.id}?`,
                        lines: ["It cannot use FRIDAY any more until you pair it again."],
                        confirmLabel: "Unpair",
                        destructive: true,
                      }).then((yes) => {
                        if (yes) void act("revoke", "Unpaired.", { clientId: client.id });
                      })
                    }
                  >
                    Revoke
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Users}
            title="No program is paired"
            hint="Turn the server on, make a code and approve it."
          />
        )}
      </HudPanel>
    </div>
  );
}

function OnceShown({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/5 p-2 text-xs">
      <span className="w-full text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-all font-mono">{value}</span>
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        onClick={() => void copy(value, "The key is")}
      >
        <Copy className="size-3" /> Copy
      </Button>
    </div>
  );
}
