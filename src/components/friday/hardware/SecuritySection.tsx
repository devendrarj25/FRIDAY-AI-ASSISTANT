/** What Windows Security reports: read only. Changing it happens in Windows, by the owner. */
import { useState } from "react";
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import type { WindowsSecurity, useWindowsSecurity } from "@/lib/friday/desktop";
import { checkedText } from "@/lib/friday/status-presentation";

const STATE = {
  on: { label: "Enabled", tone: "accent" },
  off: { label: "Disabled", tone: "warning" },
  partial: { label: "Partial", tone: "warning" },
  unknown: { label: "Unknown", tone: "muted" },
} as const;

/** Each protection by its name, with what Windows says of it. Settings shows the same rows. */
export function SecurityItems({ items }: { items: WindowsSecurity["items"] }) {
  return (
    <ul className="space-y-2 text-sm">
      {items.map((item) => (
        <li
          key={item.id}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-border/60 pb-2 last:border-0"
        >
          <span className="min-w-0">
            <span className="block text-foreground">{item.label}</span>
            {item.detail ? (
              <span className="block break-words text-note text-muted-foreground">
                {item.detail}
              </span>
            ) : null}
          </span>
          <StatusPill {...STATE[item.state]} />
        </li>
      ))}
    </ul>
  );
}

export function SecuritySection({
  state,
  onOpen,
}: {
  state: ReturnType<typeof useWindowsSecurity>;
  onOpen: () => void;
}) {
  const { security, error, refresh, supported } = state;
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    await refresh();
    setBusy(false);
  };
  return (
    <HudPanel
      title="Windows Security Integration"
      icon={ShieldCheck}
      hint={
        !supported
          ? "desktop app only"
          : security
            ? security.supported
              ? `read at ${checkedText(security.detectedAt)}`
              : "Windows only"
            : "reading…"
      }
      actions={
        <>
          <Button size="sm" variant="outline" disabled={busy || !supported} onClick={() => again()}>
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Read again
          </Button>
          <Button size="sm" variant="outline" disabled={!supported} onClick={onOpen}>
            <ShieldCheck className="size-3.5" /> Open Windows Security
          </Button>
        </>
      }
    >
      {!supported ? (
        <EmptyState
          icon={ShieldCheck}
          title="Security posture is read in the FRIDAY desktop app."
        />
      ) : error && !security ? (
        <ErrorState
          title="Windows Security could not be read"
          error={error}
          onRetry={() => void again()}
        />
      ) : !security ? (
        <LoadingState label="Reading security posture from Windows…" rows={4} />
      ) : security.items.length ? (
        <>
          {error ? (
            <p role="alert" className="mb-2 text-xs text-destructive">
              The last read failed, so this is the one before it: {error}
            </p>
          ) : null}
          <SecurityItems items={security.items} />
        </>
      ) : (
        <EmptyState
          icon={ShieldCheck}
          title={security.supported ? "Windows reported nothing" : "This is not a Windows PC"}
          hint="FRIDAY reads Defender, the firewall, SmartScreen and disk encryption from Windows itself."
        />
      )}
    </HudPanel>
  );
}
