/**
 * What the owner allowed once and for good, in one list with Revoke: his choices per tool, what plugins may do by
 * themselves, paid models, and how far FRIDAY goes alone. Every row is read from and written to its own owner.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { KeyRound, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  desktopApi,
  grantPlugin,
  isDesktopApp,
  listPlugins,
  type BillingState,
} from "@/lib/friday/desktop";
import { useAutonomy } from "@/lib/friday/self/use-self";

type Decision = "allow" | "ask" | "deny";
type Bridge = {
  toolPolicy?: () => Promise<{ policy: Record<string, Decision> }>;
  setToolPolicy?: (name: string, decision: "default") => Promise<{ policy: unknown }>;
  billingPolicy?: () => Promise<{ billing: BillingState }>;
  grantPaidUsage?: (scope: string) => Promise<unknown>;
};
const bridge = () => desktopApi() as unknown as Bridge | null;

export type Standing = {
  id: string;
  what: string;
  kind: string;
  means: string;
  tone: "accent" | "warning" | "destructive";
  revoke: () => Promise<unknown>;
};

const POLICY = {
  allow: { means: "Runs without asking", tone: "accent" },
  ask: { means: "Always asks", tone: "warning" },
  deny: { means: "Never runs", tone: "destructive" },
} as const;
const DIAL = {
  strict: "Ask every time",
  balanced: "Balanced: safe work runs, changes ask",
  trusted: "Balanced: safe and reviewed work runs, risky work asks",
  full: "Full autonomy: nothing asks",
} as const;

async function readStanding(): Promise<Standing[]> {
  const api = bridge();
  const [policy, plugins, paid] = await Promise.all([
    api?.toolPolicy?.(),
    listPlugins(),
    api?.billingPolicy?.(),
  ]);
  const rows: Standing[] = Object.entries(policy?.policy ?? {}).map(([name, decision]) => ({
    id: `tool:${name}`,
    what: name,
    kind: "Tool",
    ...POLICY[decision],
    revoke: async () => api?.setToolPolicy?.(name, "default"),
  }));
  for (const plugin of plugins) {
    const asks = plugin.permissionInfo ?? [];
    if (!plugin.granted || !asks.length) continue;
    rows.push({
      id: `plugin:${plugin.id}`,
      what: plugin.name,
      kind: "Plugin",
      means: `May by itself: ${asks.map((one) => one.label).join(", ")}`,
      tone: "accent",
      revoke: () => grantPlugin(plugin.id, false),
    });
  }
  const billing = paid?.billing;
  if (billing?.paidAccess && billing.grantScope !== "off")
    rows.push({
      id: "paid",
      what: "Paid models",
      kind: "Money",
      means: {
        request: "Allowed for the next answer",
        session: "Allowed until FRIDAY closes",
        always: "Allowed, within your budget",
      }[billing.grantScope],
      tone: "warning",
      revoke: async () => api?.grantPaidUsage?.("off"),
    });
  return rows;
}

export function StandingPermissions() {
  const dial = useAutonomy();
  const [rows, setRows] = useState<Standing[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!isDesktopApp()) return;
    try {
      setRows(await readStanding());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  useEffect(() => deferEffect(() => void load()), [load]);

  const revoke = async (row: Standing) => {
    const yes = await askConfirm({
      title: `Take back what you allowed: ${row.what}?`,
      lines: [row.means, "FRIDAY goes back to her usual rule for it and asks again when she must."],
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (!yes) return;
    setBusy(row.id);
    try {
      const done = (await row.revoke()) as { ok?: boolean; error?: string } | undefined;
      if (done?.ok === false) throw new Error(done.error || "It was not taken back.");
      toast.success(`Taken back: ${row.what}`);
      await load();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It was not taken back.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <HudPanel
      title="Standing permissions"
      icon={KeyRound}
      hint="allowed or refused for good"
      actions={
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          disabled={!isDesktopApp()}
          onClick={() => load()}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      <p className="mb-3 text-sm text-muted-foreground">
        How far FRIDAY goes alone:{" "}
        <span className="text-foreground">{DIAL[dial.approvalLevel]}</span>.{" "}
        <Link
          to="/settings"
          search={{ section: "autonomy" } as never}
          className="text-primary underline-offset-2 hover:underline"
        >
          Change it
        </Link>
      </p>
      {!isDesktopApp() ? (
        <EmptyState
          icon={KeyRound}
          title="Standing permissions live in the FRIDAY desktop app."
          hint="Open FRIDAY on your PC to see and revoke them."
        />
      ) : error ? (
        <ErrorState
          title="The permissions could not be read"
          error={error}
          onRetry={() => void load()}
        />
      ) : rows === null ? (
        <LoadingState label="Reading what you allowed…" rows={2} />
      ) : rows.length ? (
        <DataTable
          pinLast
          step={15}
          rowKey={(index) => rows[index]!.id}
          columns={["What", "Kind", "Means", "Do"]}
          rows={rows.map((row) => [
            <span key="w" className="block max-w-[22rem] truncate text-foreground" title={row.what}>
              {row.what}
            </span>,
            <StatusPill key="k" label={row.kind} tone={row.tone} />,
            <span
              key="m"
              className="block max-w-[28rem] truncate text-note text-muted-foreground"
              title={row.means}
            >
              {row.means}
            </span>,
            <Button
              key="d"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy !== null}
              aria-label={`Revoke ${row.what}`}
              onClick={() => revoke(row)}
            >
              Revoke
            </Button>,
          ])}
        />
      ) : (
        <EmptyState
          icon={KeyRound}
          title="Nothing is allowed for good."
          hint="A choice you tick “Remember” on, and what you allow a plugin when you turn it on, show here."
        />
      )}
    </HudPanel>
  );
}
