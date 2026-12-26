import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleHelp, ExternalLink, RefreshCw, ShieldAlert } from "lucide-react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { useNetwork } from "@/lib/friday/use-network";
import {
  needsAttention,
  usePermissionNeed,
  usePermissions,
  useWindowsChecks,
  type PermissionItem,
} from "@/lib/friday/permissions";

const TONE = { on: "accent", off: "warning", unknown: "muted" } as const;
const WORD = { on: "On", off: "Off", unknown: "Unknown" } as const;

function Row({
  item,
  onOpen,
  onCheck,
  onNotNow,
  onAskAgain,
  onAct,
}: {
  item: PermissionItem;
  onAct: (action: "use-fast-card" | "retry-gpu") => void;
  onOpen: () => void;
  onCheck: () => void;
  onNotNow: () => void;
  onAskAgain: () => void;
}) {
  const Icon = item.state === "on" ? CheckCircle2 : item.state === "off" ? ShieldAlert : CircleHelp;
  return (
    <li className="rounded-surface border border-border p-3" aria-label={item.label}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="text-sm font-medium text-foreground">{item.label}</span>
        <StatusPill label={WORD[item.state]} tone={TONE[item.state]} />
        {item.notNow ? <StatusPill label="Not now" tone="muted" /> : null}
        {item.adapter ? (
          <StatusPill
            label={`${item.adapter}: ${item.inUse ? "in use" : "not in use"}`}
            tone={item.inUse ? "accent" : "muted"}
          />
        ) : null}
      </div>
      <p className="mt-1 text-meta text-muted-foreground">{item.why}</p>
      <p className="mt-1 text-meta text-foreground">{item.detail}</p>
      {item.hint ? <p className="mt-1 text-meta text-warning">{item.hint}</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {item.state !== "on" ? (
          <Button
            size="sm"
            onClick={onOpen}
            disabled={!item.canOpen}
            title={
              item.canOpen ? undefined : "Opens a page of Windows Settings, so it needs Windows"
            }
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            {item.pageLabel}
          </Button>
        ) : null}
        {item.action === "use-fast-card" ? (
          <Button size="sm" onClick={() => onAct("use-fast-card")}>
            Use the fast graphics card
          </Button>
        ) : null}
        {item.action === "retry-gpu" ? (
          <Button size="sm" onClick={() => onAct("retry-gpu")}>
            Try the graphics card again
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          onClick={onCheck}
          aria-label={`Check ${item.label} again`}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Check again
        </Button>
        {item.state === "off" && !item.notNow ? (
          <Button size="sm" variant="ghost" onClick={onNotNow}>
            Not now
          </Button>
        ) : null}
        {item.notNow ? (
          <Button size="sm" variant="ghost" onClick={onAskAgain}>
            Ask me again
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Permissions: what FRIDAY needs from Windows, why, whether it is on, and the page that turns it on. FRIDAY only asks,
 * explains, opens the page and checks again; it never changes a Windows setting. `firstRun` shows only what still
 * needs the owner and has not been postponed.
 */
export function PermissionsPanel({
  firstRun = false,
  onDone,
}: {
  firstRun?: boolean;
  onDone?: () => void;
}) {
  const { list, status, error, reload, open, notNow, askAgain, act } = usePermissions();
  const net = useNetwork();
  const offline = net.online === false;
  const checks = useWindowsChecks();
  const shown = (list?.items ?? []).filter((item) => !firstRun || needsAttention(item));
  /** Reads Windows again and says what came back, for one permission or for all. */
  const checkAgain = async (id?: string) => {
    const [read] = await Promise.all([reload(), id ? undefined : checks.recheck()]);
    if (!read) return void toast.error("Windows did not answer.");
    const one = read.items.find((item) => item.id === id);
    if (one)
      return void toast.message(`${one.label}: ${WORD[one.state].toLowerCase()}. ${one.detail}`);
    const off = read.items.filter((item) => item.state === "off").length;
    if (off) toast.warning(`Checked again: ${off} of ${read.items.length} are off.`);
    else {
      const unknown = read.items.filter((item) => item.state === "unknown").length;
      toast.success(
        unknown
          ? `Checked again: nothing is off, and Windows does not tell about ${unknown}.`
          : "Checked again: everything is on.",
      );
    }
  };
  const openPage = async (opened: Promise<{ ok: boolean; error?: string } | undefined>) => {
    const answer = await opened;
    if (!answer?.ok) toast.error(answer?.error || "Windows did not open that page.");
  };
  return (
    <HudPanel
      title={firstRun ? "Let FRIDAY work properly" : "Permissions"}
      hint="FRIDAY asks and guides; Windows decides"
      icon={ShieldAlert}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={status === "no-desktop"}
          title={
            status === "no-desktop" ? "Only the desktop app can read this" : "Read Windows again"
          }
          onClick={() => checkAgain()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Check all again
        </Button>
      }
    >
      {offline ? (
        <p className="mb-2 text-meta text-muted-foreground" role="status">
          You are offline. Everything here is read from this PC, so it still works.
        </p>
      ) : null}
      {status === "loading" ? <LoadingState label="Reading what Windows allows…" rows={3} /> : null}
      {status === "error" ? (
        <ErrorState title="Windows did not answer" error={error} onRetry={() => void reload()} />
      ) : null}
      {status === "no-desktop" ? (
        <EmptyState
          title="Open the FRIDAY desktop app"
          hint="Windows permissions can only be read and opened from the desktop app."
        />
      ) : null}
      {status === "ready" && shown.length === 0 ? (
        <EmptyState
          title={firstRun ? "Nothing needs you right now" : "No permissions to show"}
          hint="Everything FRIDAY needs is on, postponed by you, or not readable by an app."
        />
      ) : null}
      {status === "ready" && shown.length > 0 ? (
        <ul
          className={firstRun ? "space-y-2" : "grid gap-2 lg:grid-cols-2"}
          aria-label="Permissions FRIDAY asks for"
        >
          {shown.map((item) => (
            <Row
              key={item.id}
              item={item}
              onOpen={() => void openPage(open(item.id))}
              onCheck={() => void checkAgain(item.id)}
              onNotNow={() => notNow(item.id)}
              onAskAgain={() => askAgain(item.id)}
              onAct={(action) => void act(action)}
            />
          ))}
        </ul>
      ) : null}
      {!firstRun && status === "ready" && checks.rows.length > 0 ? (
        <ul className="mt-3 space-y-2" aria-label="Other Windows checks that are off">
          {checks.rows.map((row) => (
            <li
              key={row.id}
              className="rounded-surface border border-border p-3"
              aria-label={row.feature}
            >
              <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="text-sm font-medium text-foreground">{row.feature}</span>
                <StatusPill label="Off" tone="warning" />
              </div>
              <p className="mt-1 text-meta text-foreground">{row.found}</p>
              <p className="mt-1 text-meta text-warning">{row.fix}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {row.canOpen ? (
                  <Button size="sm" onClick={() => openPage(checks.open(row.settingsId))}>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    Open Windows settings
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => checks.recheck()}
                  aria-label={`Check ${row.feature} again`}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Check again
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {firstRun && onDone ? (
        <div className="mt-3 flex justify-end">
          <Button size="sm" onClick={onDone}>
            Continue
          </Button>
        </div>
      ) : null}
    </HudPanel>
  );
}

/**
 * A short prompt inside the feature that needs a permission. It appears only while that permission is off (a postponed
 * answer does not hide it here, because the feature needs it now), opens the page, and re-checks.
 */
export function PermissionPrompt({ id }: { id: string }) {
  const { item, recheck, open } = usePermissionNeed(id);
  if (!item || item.state !== "off") return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/5 px-3 py-2"
    >
      <ShieldAlert className="size-4 text-warning" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-meta text-foreground">
        {item.label} is off in Windows. {item.hint}
      </p>
      <Button size="sm" onClick={() => open()} disabled={!item.canOpen}>
        {item.pageLabel}
      </Button>
      <Button size="sm" variant="outline" onClick={() => recheck()}>
        Check again
      </Button>
    </div>
  );
}

/**
 * Shown once, the first time FRIDAY is open after setup and something it needs is off in Windows. Closing it (Continue)
 * is remembered; "Not now" on an item is remembered per item; nothing is nagging after that.
 */
export function PermissionsFirstRun() {
  const { list, status, firstRunDone } = usePermissions();
  const [closed, setClosed] = useState(false);
  const needing = (list?.items ?? []).some(needsAttention);
  const seen = closed || list?.firstRunSeen === true;
  useEffect(() => {
    if (status === "ready" && !needing && !seen) {
      void firstRunDone();
      return deferEffect(() => setClosed(true));
    }
    return undefined;
  }, [status, needing, seen, firstRunDone]);
  if (seen || status !== "ready" || !needing) return null;
  const done = () => {
    void firstRunDone();
    setClosed(true);
  };
  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-background/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Permissions FRIDAY asks for"
    >
      <div className="max-h-full w-full max-w-xl overflow-y-auto">
        <PermissionsPanel firstRun onDone={done} />
      </div>
    </div>
  );
}
