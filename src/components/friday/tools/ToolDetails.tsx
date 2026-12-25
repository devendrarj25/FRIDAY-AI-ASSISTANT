/**
 * One toolkit opened on the Tools page: what it is, where it came from, whether its sandbox check passed (the reason
 * stays here, not only in a toast), every action with its risk, its switch and its stored permission, and the last
 * runs. The permission select writes the same per-tool policy Settings → Permissions shows
 * (`permissions:set-tool-policy`), keyed `<toolkitId>#<action>`; a write or exec action offers Ask and Deny only,
 * because a stored allow never weakens a gated action.
 */
import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, FlaskConical, History, MessageSquare, Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DataTable, StatusPill } from "@/components/friday/ui";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { toolRuns, type ToolRunRecord } from "@/lib/friday/brain/tool-forge";
import {
  TIER_TONE,
  actionChips,
  healthPill,
  installTargets,
  policyChoices,
  type ToolActionView,
  type ToolHealth,
  type ToolMissing,
  type ToolkitView,
} from "./tool-model";
import { ToolkitSettingsFields } from "./ToolkitSettingsFields";

type Decision = "allow" | "ask" | "deny";

type DetailsBridge = {
  toolPolicy?: () => Promise<{ policy?: Record<string, Decision> } | null>;
  setToolPolicy?: (
    name: string,
    decision: Decision | "default",
  ) => Promise<{ policy?: Record<string, Decision> } | null>;
};

const bridge = () => desktopApi() as unknown as DetailsBridge | null;

const POLICY_LABEL: Record<string, string> = {
  default: "Default",
  allow: "Allow",
  ask: "Ask",
  deny: "Deny",
};

const listField = (values: string[]) => (values.length ? values.join(", ") : "—");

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

export function ToolDetails({
  tool,
  busy,
  runsVersion,
  onToggleAction,
  onTestAction,
  health,
  online = true,
  onInstall,
  onOpenInstallManager,
  onAsk,
  onTryAction,
  trying = null,
}: {
  tool: ToolkitView;
  busy: boolean;
  /** Bumped after a test run, so the run list re-reads. */
  runsVersion: number;
  onToggleAction: (action: ToolActionView, next: boolean) => void;
  onTestAction: (action: ToolActionView) => void;
  /** What `toolpacks:health` says about this toolkit; undefined when the desktop app does not say. */
  health?: ToolHealth | undefined;
  online?: boolean;
  /** Installs a missing program through the Install Manager (asks first). */
  onInstall?: ((missing: ToolMissing) => void) | undefined;
  onOpenInstallManager?: ((catalogId: string) => void) | undefined;
  /** Opens chat with a question about this toolkit (or one action) in the box. */
  onAsk?: ((action?: ToolActionView) => void) | undefined;
  /** Runs a safe action's example now, through the same gate as chat. */
  onTryAction?: ((action: ToolActionView) => void) | undefined;
  /** The action key a Try is running for. */
  trying?: string | null;
}) {
  const [policy, setPolicy] = useState<Record<string, Decision>>({});
  const [runs, setRuns] = useState<ToolRunRecord[] | null>(null);
  const [policyBusy, setPolicyBusy] = useState<string | null>(null);

  const loadPolicy = useCallback(async () => {
    const api = bridge();
    if (!api?.toolPolicy) return;
    const result = await safeCall("permissions:tool-policy", () => api.toolPolicy?.(), {
      fallback: null,
    });
    setPolicy(result?.policy ?? {});
  }, []);

  const loadRuns = useCallback(async () => {
    setRuns(await toolRuns(tool.id, 10));
  }, [tool.id]);

  useEffect(() => deferEffect(() => void loadPolicy()), [loadPolicy]);
  useEffect(() => deferEffect(() => void loadRuns()), [loadRuns, runsVersion]);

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

  const verification = tool.verification;
  const pill = healthPill(health, online);
  const targets = installTargets(health);
  return (
    <div
      className="mt-3 space-y-3 border-t border-primary/15 pt-3 text-meta"
      data-capability-row
      aria-label={`Details of ${tool.name}`}
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="label-xs text-primary">{tool.name}</p>
          {onAsk ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-note"
              title="Open chat with a question about this tool in the box"
              onClick={() => onAsk()}
            >
              <MessageSquare className="size-3" />
              Ask FRIDAY
            </Button>
          ) : null}
        </div>
        <p>
          <span className="text-muted-foreground">Summary — </span>
          {tool.summary || "—"}
        </p>
        {tool.description && tool.description !== tool.summary ? (
          <p className="whitespace-pre-wrap">
            <span className="text-muted-foreground">Description — </span>
            {tool.description}
          </p>
        ) : null}
        <p>
          <span className="text-muted-foreground">Source — </span>
          {tool.origin === "app" ? "Ships with FRIDAY" : "Installed by you"}
          {tool.version ? ` · v${tool.version}` : ""}
        </p>
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Sandbox check — </span>
          {verification ? (
            <>
              <StatusPill
                label={verification.ok ? "passed" : "failed"}
                tone={verification.ok ? "accent" : "destructive"}
              />
              {verification.error ? (
                <span className="whitespace-pre-wrap text-destructive">{verification.error}</span>
              ) : null}
            </>
          ) : (
            <span>{tool.origin === "app" ? "ships tested with FRIDAY" : "not run yet"}</span>
          )}
        </p>
        <p>
          <span className="text-muted-foreground">Permissions — </span>
          {listField(tool.permissions)}
        </p>
        <p>
          <span className="text-muted-foreground">Needs — </span>
          {listField(tool.requires)}
        </p>
        {pill ? (
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">Health — </span>
            <span title={pill.hint}>
              <StatusPill label={pill.label} tone={pill.tone} />
            </span>
            {targets.map((m) => (
              <span key={m.catalogId} className="flex items-center gap-1">
                {onInstall ? (
                  <Button
                    size="sm"
                    variant="default"
                    className="h-7 px-2 text-note"
                    disabled={busy}
                    title={`Install ${m.name} from its official source through the Install Manager`}
                    onClick={() => onInstall(m)}
                  >
                    <Download className="size-3" />
                    Install {m.name}
                  </Button>
                ) : null}
                {onOpenInstallManager ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-note"
                    title={`Open ${m.name} in the Install Manager`}
                    onClick={() => onOpenInstallManager(m.catalogId)}
                  >
                    <ExternalLink className="size-3" />
                    Open Install Manager
                  </Button>
                ) : null}
              </span>
            ))}
          </p>
        ) : null}
        <p>
          <span className="text-muted-foreground">Approval prompt — </span>
          {tool.approvalPrompt || "—"}
        </p>
        {tool.aliases.length ? (
          <p className="break-words">
            <span className="text-muted-foreground">Also answers to — </span>
            <span className="font-mono text-note">{tool.aliases.join(", ")}</span>
          </p>
        ) : null}
        <p className="break-all font-mono text-note">
          <span className="font-sans text-muted-foreground">Folder — </span>
          {tool.path || "—"}
        </p>
        <ToolkitSettingsFields toolkitId={tool.id} name={tool.name} />
      </div>

      <DataTable
        pinLast
        step={30}
        rowKey={(index) => tool.actions[index]?.key || index}
        columns={["Action", "Parameters", "Risk", "State", "Permission", "Switch"]}
        rows={tool.actions.map((a) => {
          const stored = policy[a.key];
          const value = stored && policyChoices(a.risk).includes(stored) ? stored : "default";
          return [
            <span key="n" className="flex flex-col gap-0.5">
              <span className="font-mono text-xs text-foreground">
                {tool.single ? tool.name : a.name}
              </span>
              <span className="max-w-[22rem] whitespace-normal text-note text-muted-foreground">
                {a.summary || "—"}
              </span>
            </span>,
            <span
              key="p"
              className="block max-w-[18rem] whitespace-normal font-mono text-note text-muted-foreground"
            >
              {paramList(a)}
              {a.kernelTool ? ` · runs ${a.kernelTool}` : ""}
            </span>,
            <span key="r" className="flex max-w-[16rem] flex-wrap items-center gap-1">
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
            </span>,
            <StatusPill
              key="s"
              label={a.enabled ? (a.risk === "safe" ? "On" : "Asks") : "Off"}
              tone={a.enabled ? (a.risk === "safe" ? "accent" : "warning") : "muted"}
            />,
            <select
              key="perm"
              aria-label={`Permission for ${tool.name} ${a.name}`}
              value={value}
              disabled={policyBusy !== null || busy}
              onChange={(event) => void setDecision(a, event.target.value as Decision | "default")}
              className="h-7 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
            >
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
                title={`Pick ${a.name} in the test box below`}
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
                  disabled={
                    busy || trying !== null || a.risk !== "safe" || a.sensitive || !a.example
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

      <div className="space-y-1">
        <p className="label-xs flex items-center gap-1.5 text-primary/80">
          <History className="size-3.5" aria-hidden="true" />
          Last runs
        </p>
        {runs === null ? (
          <p className="text-muted-foreground">Reading the run log…</p>
        ) : runs.length ? (
          <ul className="space-y-0.5 font-mono text-note">
            {runs.map((run, i) => (
              <li key={`${run.at}-${i}`} className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{new Date(run.at).toLocaleString()}</span>
                <span className="text-foreground">{run.action || "run"}</span>
                <StatusPill
                  label={run.ok ? "ok" : "failed"}
                  tone={run.ok ? "accent" : "destructive"}
                />
                {run.decision ? (
                  <span className="text-muted-foreground">{run.decision}</span>
                ) : null}
                {typeof run.ms === "number" ? (
                  <span className="text-muted-foreground">{run.ms} ms</span>
                ) : null}
                {run.error ? <span className="truncate text-destructive">{run.error}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No runs recorded yet.</p>
        )}
      </div>
    </div>
  );
}
