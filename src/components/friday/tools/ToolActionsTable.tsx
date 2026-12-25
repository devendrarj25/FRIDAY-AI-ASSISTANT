/**
 * The actions of an open toolkit: what each does, its risk, its stored permission and its switch. The permission select
 * writes the same per-tool policy Settings → Permissions shows (`permissions:set-tool-policy`), keyed
 * `<toolkitId>#<action>`; a write or exec action offers Ask and Deny only, because a stored allow never weakens a gated
 * action. While the policy is read, or when it cannot be, no permission is shown as if it were the stored one.
 */
import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Play, RotateCcw, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, StatusPill } from "@/components/friday/ui";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { cn } from "@/lib/utils";
import {
  TIER_TONE,
  actionChips,
  matchingActions,
  policyChoices,
  type ToolActionView,
  type ToolHealth,
  type ToolReliability,
  type ToolkitView,
} from "./tool-model";

type Decision = "allow" | "ask" | "deny";

type PolicyBridge = {
  toolPolicy?: () => Promise<{ policy?: Record<string, Decision> } | null>;
  setToolPolicy?: (
    name: string,
    decision: Decision | "default",
  ) => Promise<{ policy?: Record<string, Decision> } | null>;
};

const bridge = () => desktopApi() as unknown as PolicyBridge | null;

const POLICY_LABEL: Record<string, string> = {
  default: "Default",
  allow: "Allow",
  ask: "Ask",
  deny: "Deny",
};

/** Toolkits with more actions than this get a search of their own. */
const SEARCH_FROM = 8;

function paramList(a: ToolActionView): string {
  const props = a.params?.properties ?? {};
  const required = new Set(a.params?.required ?? []);
  const names = Object.keys(props);
  if (!names.length) return "no parameters";
  return names
    .map((name) => {
      const p = props[name];
      const kind = p?.enum ? p.enum.map(String).join("|") : p?.type || "any";
      return `${name}${required.has(name) ? "" : "?"}: ${kind}`;
    })
    .join(", ");
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function ToolActionsTable({
  tool,
  busy,
  health,
  reliability,
  highlight,
  trying,
  testing,
  resetting,
  onToggleAction,
  onTestAction,
  onTryAction,
  onResetPause,
}: {
  tool: ToolkitView;
  busy: boolean;
  health: ToolHealth | undefined;
  reliability: Record<string, ToolReliability>;
  /** The action a search hit or a link named: scrolled into view and marked. */
  highlight: string;
  /** The action key a Try is running for. */
  trying: string | null;
  /** Any test is running: a second one waits. */
  testing: boolean;
  resetting: boolean;
  onToggleAction: (action: ToolActionView, next: boolean) => void;
  onTestAction: (action: ToolActionView) => void;
  /** Runs a safe action's example now, through the same gate as chat. */
  onTryAction?: ((action: ToolActionView) => void) | undefined;
  onResetPause: () => void;
}) {
  const [policy, setPolicy] = useState<Record<string, Decision> | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [policyBusy, setPolicyBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const loadPolicy = useCallback(async () => {
    setPolicyError(false);
    const result = await safeCall("permissions:tool-policy", () => bridge()?.toolPolicy?.(), {
      fallback: null,
    });
    if (result?.policy) setPolicy(result.policy);
    else setPolicyError(true);
  }, []);
  useEffect(() => deferEffect(() => void loadPolicy()), [loadPolicy]);

  // A search hit or a link brings its row into view once; "nearest" never pushes the header away.
  useEffect(() => {
    if (!highlight) return;
    const row = document.querySelector(`[data-tool-action="${CSS.escape(highlight)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [highlight, tool.id]);

  const setDecision = async (action: ToolActionView, decision: Decision | "default") => {
    const api = bridge();
    if (!api?.setToolPolicy) {
      toast.error("Tool permissions are kept by the FRIDAY desktop app.");
      return;
    }
    setPolicyBusy(action.key);
    try {
      const result = await safeCall(
        `permissions:set-tool-policy:${action.key}`,
        () => api.setToolPolicy?.(action.key, decision),
        { fallback: null },
      );
      if (!result?.policy) {
        toast.error("The permission could not be saved. Nothing was changed.");
        return;
      }
      setPolicy(result.policy);
      toast.success(
        `${tool.name} · ${action.name}: ${decision === "default" ? "back to its default" : POLICY_LABEL[decision]}.`,
      );
    } finally {
      setPolicyBusy(null);
    }
  };

  const shown = query.trim() ? matchingActions(tool, query) : tool.actions;
  return (
    <div className="space-y-2">
      {tool.actions.length > SEARCH_FROM ? (
        <div className="relative max-w-sm">
          <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="tool-actions-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${tool.actions.length} actions…`}
            aria-label={`Search the actions of ${tool.name}`}
            className="h-8 pl-8 text-xs"
          />
        </div>
      ) : null}
      {policyError ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-meta text-destructive">
          The stored permissions could not be read, so none is shown.
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-note"
            onClick={() => loadPolicy()}
          >
            <RotateCcw className="size-3" />
            Retry
          </Button>
        </p>
      ) : null}
      {shown.length ? (
        <DataTable
          pinLast
          step={30}
          rowKey={(index) => shown[index]?.key || index}
          columns={["Action", "State", "Permission", "Switch"]}
          rows={shown.map((a) => {
            const stored = policy?.[a.key];
            const value = stored && policyChoices(a.risk).includes(stored) ? stored : "default";
            const record = reliability[a.key];
            const paused = record?.state === "cooling";
            return [
              <span
                key="n"
                data-tool-action={a.name}
                className={cn(
                  "flex max-w-[18.5rem] flex-col gap-1 whitespace-normal rounded-ctl",
                  highlight === a.name && "bg-primary/10 px-2 py-1 ring-1 ring-primary/40",
                )}
              >
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs text-foreground">
                    {tool.single ? tool.name : a.name}
                  </span>
                  {a.tierPending ? (
                    <span title="The kernel has not reported this tool's tier yet; it counts as exec until then">
                      <StatusPill label="Reading kernel tiers…" tone="muted" />
                    </span>
                  ) : (
                    <StatusPill label={a.risk} tone={TIER_TONE[a.risk]} />
                  )}
                  {a.sensitive ? <StatusPill label="sensitive" tone="magenta" /> : null}
                  {actionChips(a, health).map((chip) => (
                    <StatusPill key={chip} label={chip} tone="muted" />
                  ))}
                </span>
                <span className="break-words text-note text-muted-foreground">
                  {a.summary || "—"}
                </span>
                <span className="break-words font-mono text-note text-muted-foreground">
                  {paramList(a)}
                  {a.kernelTool ? ` · runs ${a.kernelTool}` : ""}
                </span>
              </span>,
              <span key="s" className="flex flex-col items-start gap-1">
                <StatusPill
                  label={a.enabled ? (a.risk === "safe" ? "On" : "Asks") : "Off"}
                  tone={a.enabled ? (a.risk === "safe" ? "accent" : "warning") : "muted"}
                />
                {paused ? (
                  <>
                    <span title={record.lastError || "It failed several times in a row"}>
                      <StatusPill
                        label={record.until ? `Paused to ${clock(record.until)}` : "Paused"}
                        tone="warning"
                      />
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1 text-note"
                      disabled={resetting}
                      title="Clear the failures and let FRIDAY use it again"
                      onClick={() => onResetPause()}
                    >
                      Let it run again
                    </Button>
                  </>
                ) : null}
              </span>,
              <select
                key="perm"
                aria-label={`Permission for ${tool.name} ${a.name}`}
                value={policy ? value : ""}
                disabled={!policy || policyBusy !== null || busy}
                onChange={(event) =>
                  void setDecision(a, event.target.value as Decision | "default")
                }
                className="h-7 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
              >
                {policy ? null : <option value="">{policyError ? "Not read" : "Reading…"}</option>}
                {policyChoices(a.risk).map((choice) => (
                  <option key={choice} value={choice}>
                    {POLICY_LABEL[choice]}
                  </option>
                ))}
              </select>,
              <span key="a" className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  disabled={busy}
                  aria-label={`${a.enabled ? "Turn off" : "Turn on"} ${a.name}`}
                  title={
                    a.enabled
                      ? `Turn off ${a.name}`
                      : a.default === "off"
                        ? `${a.name} is off by default; turning it on asks you first`
                        : `Turn on ${a.name}`
                  }
                  onClick={() => onToggleAction(a, !a.enabled)}
                >
                  {a.enabled ? "Turn off" : "Turn on"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-note"
                  title={`Open ${a.name} in the Test section`}
                  aria-label={`Test ${a.name}`}
                  onClick={() => onTestAction(a)}
                >
                  <FlaskConical className="size-3" />
                  Test
                </Button>
                {onTryAction ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-note"
                    aria-label={`Try ${a.name}`}
                    disabled={
                      testing || trying !== null || a.risk !== "safe" || a.sensitive || !a.example
                    }
                    title={
                      a.risk !== "safe" || a.sensitive
                        ? `${a.name} changes things: use Test, which asks you first`
                        : a.example
                          ? `Run ${a.name} now with its example`
                          : `${a.name} has no example; use Test`
                    }
                    onClick={() => onTryAction(a)}
                  >
                    <Play className="size-3" />
                    Try
                  </Button>
                ) : null}
              </span>,
            ];
          })}
        />
      ) : (
        <EmptyState icon={Search} title="No action matches." hint="Change the words above." />
      )}
    </div>
  );
}
