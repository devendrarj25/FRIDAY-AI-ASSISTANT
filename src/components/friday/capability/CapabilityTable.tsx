/**
 * The list of a capability page: one row per item, with its name and one plain line, the columns of its kind, its state,
 * how much it is used, what a search matched in it and the few steps used every day.
 */
import { Fragment, type ReactNode } from "react";
import { Download, FlaskConical, Loader2, Star, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, StatusPill } from "@/components/friday/ui";
import { CapabilityBadge } from "@/components/friday/CapabilityBadge";
import { SMALL_BUTTON } from "../tools/tool-button";
import {
  healthPill,
  installTargets,
  matchingActions,
  pausedActions,
  relativeTime,
  statePill,
  type ToolActionView,
  type ToolHealth,
  type ToolMissing,
  type ToolReliability,
  type ToolUsage,
} from "../tools/tool-model";
import type { CapabilityView } from "./capability-model";
import type { Lifecycle } from "./use-lifecycle";
import { useWords } from "./words";

/** Rows drawn before "Show more": a list stays within about three screens. */
export const LIST_STEP = 20;

/** Matching actions named under a row. */
const MATCHES = 3;

/** A column of this kind alone, between the name and State. */
export type OwnColumn = { title: string; cell: (row: CapabilityView) => ReactNode };

export function CapabilityTable({
  rows,
  icon: Icon,
  columns = [],
  rowActions,
  query,
  health,
  reliability,
  usage,
  online,
  now,
  pinned,
  selected,
  busyIds,
  bulkBusy,
  testing,
  openId,
  supported,
  lifecycle,
  onSelect,
  onPin,
  onInstall,
  onToolkitSwitch,
  onOpen,
  onClose,
  onTest,
}: {
  rows: CapabilityView[];
  icon: LucideIcon;
  columns?: readonly OwnColumn[];
  /** More buttons of this kind, after Test. */
  rowActions?: ((row: CapabilityView) => ReactNode) | undefined;
  query: string;
  health: Record<string, ToolHealth>;
  reliability: Record<string, ToolReliability>;
  usage: ToolUsage | null;
  online: boolean;
  now: number;
  pinned: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  /** Rows whose switch is being saved. */
  busyIds: ReadonlySet<string>;
  bulkBusy: boolean;
  testing: boolean;
  openId: string | null;
  supported: boolean;
  lifecycle: Lifecycle;
  onSelect: (id: string, checked: boolean) => void;
  onPin: (t: CapabilityView) => void;
  onInstall: (missing: ToolMissing) => void;
  onToolkitSwitch: (t: CapabilityView) => void;
  onOpen: (t: CapabilityView, action?: ToolActionView) => void;
  onClose: () => void;
  onTest: (t: CapabilityView) => void;
}) {
  const words = useWords();
  const unit = words.unit.charAt(0).toUpperCase() + words.unit.slice(1);
  return (
    <DataTable
      pinLast
      step={LIST_STEP}
      rowKey={(index) => rows[index]?.id || index}
      columns={["", unit, ...columns.map((c) => c.title), "State", "Used", "Do"]}
      rows={rows.map((t) => {
        const busy = bulkBusy || busyIds.has(t.id);
        const h = health[t.id];
        const pill = healthPill(h, online);
        const install = installTargets(h)[0];
        const used = usage?.toolkits[t.id];
        const isPinned = pinned.has(t.id);
        const onCount = t.actions.filter((a) => a.enabled).length;
        const matches = matchingActions(t, query);
        const paused = pausedActions(t, reliability);
        const removing = lifecycle.working(t.id, "remove");
        const removeAsked = lifecycle.removeAsked === t.id;
        return [
          <Checkbox
            key="sel"
            checked={selected.has(t.id)}
            onCheckedChange={(next) => onSelect(t.id, next === true)}
            disabled={busy}
            aria-label={`Select ${t.name}`}
          />,
          <span
            key="n"
            className="flex min-w-[13rem] max-w-[28rem] 2xl:max-w-[42rem] flex-col gap-0.5 whitespace-normal"
          >
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
              <button
                type="button"
                aria-label={`${isPinned ? "Unpin" : "Pin"} ${t.name}`}
                aria-pressed={isPinned}
                title={isPinned ? "Pinned: shown first" : "Pin: show it first"}
                className="shrink-0 rounded-ctl text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => onPin(t)}
              >
                <Star className={`size-3.5 ${isPinned ? "fill-current text-primary" : ""}`} />
              </button>
              <Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 break-words font-medium">{t.name}</span>
              {t.version ? (
                <span className="font-mono text-note text-muted-foreground">v{t.version}</span>
              ) : null}
              <span className="text-note text-muted-foreground">{t.category}</span>
              <CapabilityBadge status={t.layer} origin={t.origin} />
              {t.recommended ? <StatusPill label="recommended" tone="accent" /> : null}
            </span>
            <span
              className="line-clamp-2 break-words text-note text-muted-foreground"
              title={t.summary}
            >
              {t.summary}
            </span>
            {matches.length ? (
              <span className="flex flex-wrap items-center gap-1 text-note text-muted-foreground">
                matches
                {matches.slice(0, MATCHES).map((a) => (
                  <button
                    key={a.name}
                    type="button"
                    title={`${a.summary}. Open it in Details`}
                    className="friday-btn rounded-ctl border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-mono text-note text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => onOpen(t, a)}
                  >
                    {a.name}
                  </button>
                ))}
                {matches.length > MATCHES ? `and ${matches.length - MATCHES} more` : ""}
              </span>
            ) : null}
          </span>,
          ...columns.map((column) => <Fragment key={column.title}>{column.cell(t)}</Fragment>),
          <span key="s" className="flex max-w-[12rem] flex-wrap items-center gap-1">
            <StatusPill {...statePill(t)} />
            {pill ? (
              <span title={pill.hint}>
                <StatusPill label={pill.label} tone={pill.tone} />
              </span>
            ) : (
              <span className="text-note text-muted-foreground">—</span>
            )}
            {paused.length ? (
              <span title={`Paused after failures: ${paused.map((a) => a.name).join(", ")}`}>
                <StatusPill label={`${paused.length} paused`} tone="warning" />
              </span>
            ) : null}
          </span>,
          <span key="u" className="flex flex-col">
            <span className="font-mono text-xs text-foreground">{used?.runs ?? 0}</span>
            <span className="text-note text-muted-foreground">
              {relativeTime(used?.lastAt ?? null, now)}
            </span>
          </span>,
          <span
            key="do"
            // Two even columns while the window is narrow, one line when it is wide.
            className="grid grid-cols-[auto_auto] items-center justify-start gap-1 xl:flex xl:min-w-[16rem] xl:max-w-[17rem] xl:flex-wrap min-[1400px]:max-w-[20rem]"
          >
            {install ? (
              <Button
                size="sm"
                variant="default"
                className={SMALL_BUTTON}
                title={`Install ${install.name} through the Install Manager`}
                aria-label={`Install ${install.name} for ${t.name}`}
                onClick={() => onInstall(install)}
              >
                <Download className="size-3" />
                Install
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              aria-label={`${onCount > 0 ? "Turn off" : "Turn on"} ${t.name}`}
              onClick={() => onToolkitSwitch(t)}
            >
              {busyIds.has(t.id) ? <Loader2 className="size-3 animate-spin" /> : null}
              {onCount > 0 ? "Turn off" : "Turn on"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-haspopup="dialog"
              aria-label={`${openId === t.id ? "Hide" : "Details"}: ${t.name}`}
              onClick={() => (openId === t.id ? onClose() : onOpen(t))}
            >
              {openId === t.id ? "Hide" : "Details"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={testing || t.draft}
              title={`Open the Test box with this ${words.one}'s example`}
              aria-label={`Test ${t.name}`}
              onClick={() => onTest(t)}
            >
              <FlaskConical className="size-3" />
              Test
            </Button>
            {rowActions?.(t)}
            {t.origin === "workspace" ? (
              <>
                <Button
                  size="sm"
                  variant={removeAsked ? "destructive" : "outline"}
                  className={SMALL_BUTTON}
                  disabled={!supported || removing}
                  aria-label={`${removeAsked ? "Confirm remove" : "Remove"} ${t.name}`}
                  title={
                    removing
                      ? "Waiting for your approval"
                      : `Delete this installed ${words.one} from your FRIDAY folder`
                  }
                  onClick={() => lifecycle.remove(t)}
                >
                  {removing ? <Loader2 className="size-3 animate-spin" /> : null}
                  {removeAsked ? "Confirm remove" : "Remove"}
                </Button>
                {removeAsked ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    onClick={() => lifecycle.cancelRemove()}
                  >
                    Cancel
                  </Button>
                ) : null}
              </>
            ) : null}
          </span>,
        ];
      })}
    />
  );
}
