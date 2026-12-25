import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import {
  Bell,
  BellOff,
  Check,
  Eraser,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  Sparkles,
  X,
} from "lucide-react";
import { notifications, routeTarget, type Notification } from "@/lib/friday/notifications";
import { groupNotices, matchesNotice, type NoticeFilter } from "@/lib/friday/notice-view";
import { stage } from "@/lib/friday/stage";
import { useNotifications } from "@/lib/friday/use-notifications";
import { useSecondsTick } from "@/lib/friday/use-clock-tick";
import { cn } from "@/lib/utils";
import { FilterTabs } from "@/components/friday/ui";

/**
 * The title-strip notification hub: one toggle for everything FRIDAY wants to
 * warn about, report or ask approval for. Content comes from the live
 * subsystems (doctor, governance, tasks, autonomy, network) — nothing here is
 * generated for display.
 */

const TONE: Record<string, string> = {
  info: "text-primary",
  success: "text-accent",
  warn: "text-warning",
  error: "text-destructive",
  action: "text-accent",
};

function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/**
 * The age of one alert. It rides the app's shared one-second clock (it stops while the window is hidden), a second
 * at a time while the age is in seconds and every 15 seconds after that, so no timer of its own is added.
 */
function Ago({ at }: { at: number }) {
  useSecondsTick(5);
  return <span>{ago(at)} ago</span>;
}

/** Human label for where an alert takes you, shown on the entry itself. */
function whereLabel(route: string): string {
  const name = routeTarget(route).to.replace(/^\//, "").replace(/-/g, " ") || "main screen";
  return name;
}

function omitKey(map: Record<string, string>, key: string): Record<string, string> {
  const { [key]: _dropped, ...rest } = map;
  return rest;
}

export function NotificationCenter() {
  const state = useNotifications();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<NoticeFilter>("all");
  const [asking, setAsking] = useState<string | null>(null);
  // A failed Explain lives here only: it is never stored on the alert, so the same button asks again.
  const [explainFailed, setExplainFailed] = useState<Record<string, string>>({});
  const box = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLParagraphElement>(null);
  // Where the list opens: under the bell, measured when it opens and when the window is resized.
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);

  // The wiring reads the doctor, the task graph and the autonomy core: it loads right after the first paint, not in
  // the first bundle.
  useEffect(() => {
    let live = true;
    void import("@/lib/friday/notification-wiring").then((m) => {
      if (live) m.wireNotifications();
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = box.current?.getBoundingClientRect();
      if (rect)
        setAnchor({
          top: Math.round(rect.bottom + 8),
          right: Math.round(window.innerWidth - rect.right),
        });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  // The list is a dialog: when it opens, focus moves to its heading so a keyboard or screen reader owner lands in it.
  const placed = anchor !== null;
  useEffect(() => {
    if (open && placed) headingRef.current?.focus();
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!box.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        // Escape hands focus back to the bell it came from.
        bellRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const unread = state.unread;
  const groups = groupNotices(state.items);
  const shown = groups.filter((group) => matchesNotice(group.item, filter));
  const filterTab = (key: NoticeFilter, label: string) => ({
    key,
    label: `${label} (${groups.filter((group) => matchesNotice(group.item, key)).length})`,
  });

  /** Take the owner to exactly where this alert came from. */
  const openItem = useCallback(
    (item: Notification) => {
      notifications.markRead(item.id);
      if (!item.route) return;
      setOpen(false);
      const target = routeTarget(item.route);
      void navigate({
        to: target.to,
        ...(target.search ? { search: target.search as never } : {}),
      });
    },
    [navigate],
  );

  /**
   * FRIDAY explains the alert herself: what it means, what it affects and the
   * exact steps to fix it. The answer is stored on the alert, so it is written
   * once and stays available afterwards.
   */
  const explain = useCallback(async (item: Notification) => {
    if (item.advice) return;
    setAsking(item.id);
    setExplainFailed((prev) => omitKey(prev, item.id));
    try {
      // Loaded on the first Explain: asking a model brings the sandbox reader with it, which the first screen never needs.
      const { askVerified, canAsk } = await import("@/lib/friday/ask");
      if (!canAsk()) throw new Error("models answer in the FRIDAY desktop app");
      const result = await askVerified(
        [
          "One of my own subsystems raised this alert. Explain it to my owner.",
          `Source: ${item.source}`,
          `Where: ${item.route ?? "no page linked"}`,
          `Title: ${item.title}`,
          `Detail: ${item.detail || "(none recorded)"}`,
          "",
          "Answer in at most 6 short lines: what it means, what it affects, and",
          "numbered steps to fix it. If it needs no action, say so plainly.",
        ].join("\n"),
        { system: "You are FRIDAY explaining your own system alerts.", timeoutMs: 60_000 },
      );
      if (!result.answer) {
        throw new Error(result.attempts.at(-1)?.error ?? "no model answered");
      }
      notifications.attachAdvice(item.id, result.answer);
    } catch (error) {
      setExplainFailed((prev) => ({
        ...prev,
        [item.id]: `I could not reach a model to explain this: ${(error as Error).message}`,
      }));
    } finally {
      setAsking(null);
    }
  }, []);

  /** Put an alert on the main screen — with its visual when it carries one. */
  const showOnScreen = (item: Notification) => {
    // The stage is drawn on the home page only, so the alert is shown where it can be seen.
    void navigate({ to: "/" });
    if (item.present) {
      stage.show({ ...item.present, id: `notify-${item.id}` });
    } else {
      stage.show({
        id: `notify-${item.id}`,
        kind: "text",
        title: item.title,
        body: item.detail || "No further detail was recorded.",
        source: item.source,
      });
    }
    notifications.markRead(item.id);
    setOpen(false);
  };

  return (
    <div className="relative" ref={box}>
      <button
        ref={bellRef}
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          if (!open) notifications.markAllRead();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          notifications.toggle();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          state.enabled
            ? `Notifications${unread ? ` — ${unread} unread` : ""}`
            : "Notifications paused"
        }
        title={
          state.enabled
            ? `FRIDAY notifications${unread ? ` — ${unread} unread` : ""} · right-click to pause`
            : "Notifications paused — right-click to resume"
        }
        className={cn(
          // 32 px (it was 24): the bell sits among small controls and was hard to hit.
          "relative grid size-8 place-items-center rounded-ctl transition-colors",
          state.enabled ? "text-muted-foreground hover:text-primary" : "text-muted-foreground/50",
          open && "bg-primary/15 text-primary",
        )}
      >
        {state.enabled ? (
          <Bell className="size-[1.125rem]" />
        ) : (
          <BellOff className="size-[1.125rem]" />
        )}
        {state.enabled && unread > 0 ? (
          <span className="absolute top-0 right-0 grid min-w-[1.125rem] place-items-center rounded-full bg-accent px-1 text-[0.75rem] leading-[1.125rem] font-bold text-background">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>

      {open && anchor && typeof document !== "undefined"
        ? // The title strip clips what hangs below it (its row is overflow-hidden), so the list opened but could not
          // be seen and the bell looked dead. It is drawn on the page itself, under the bell, above everything else.
          createPortal(
            <div
              ref={panelRef}
              role="dialog"
              aria-labelledby="friday-notifications-heading"
              style={{
                top: anchor.top,
                right: Math.max(8, anchor.right),
                maxHeight: `calc(100vh - ${anchor.top + 12}px)`,
              }}
              className={cn(
                "friday-interactive-region hud-panel glass-menu glass-backdrop-blur fixed z-[80] flex flex-col",
                expanded ? "w-[min(40rem,calc(100vw-1rem))]" : "w-[min(22rem,calc(100vw-1rem))]",
                " rounded-surface border border-primary/25 bg-popover shadow-[0_10px_40px_-10px_var(--color-primary)]",
              )}
            >
              <div className="flex items-center justify-between border-b border-primary/15 px-3 py-2">
                <p
                  ref={headingRef}
                  id="friday-notifications-heading"
                  tabIndex={-1}
                  className="label-xs text-primary/70 outline-none"
                >
                  FRIDAY NOTIFICATIONS
                </p>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setExpanded((e) => !e)}
                    aria-label={expanded ? "Collapse notifications" : "Expand notifications"}
                    title={expanded ? "Collapse notifications" : "Expand notifications"}
                    className="friday-btn grid size-5 place-items-center rounded-ctl text-muted-foreground hover:text-primary"
                  >
                    {expanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => notifications.toggle()}
                    title={state.enabled ? "Pause notifications" : "Resume notifications"}
                    className="friday-btn inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-note-sm tracking-wider text-muted-foreground hover:text-primary"
                  >
                    {state.enabled ? <Pause className="size-3" /> : <Play className="size-3" />}
                    {state.enabled ? "PAUSE" : "RESUME"}
                  </button>
                  <button
                    type="button"
                    onClick={() => notifications.clear()}
                    title="Clear all notifications"
                    className="friday-btn inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-note-sm tracking-wider text-muted-foreground hover:text-destructive"
                  >
                    <Eraser className="size-3" />
                    CLEAR
                  </button>
                </div>
              </div>

              {state.items.length ? (
                <div className="shrink-0 border-b border-primary/10 px-3 py-1.5">
                  <FilterTabs
                    label="Show notifications"
                    value={filter}
                    onChange={(key) => setFilter(key as NoticeFilter)}
                    tabs={[
                      filterTab("all", "All"),
                      filterTab("needs", "Needs you"),
                      filterTab("errors", "Errors"),
                    ]}
                  />
                </div>
              ) : null}

              <div className="min-h-0 flex-1 overflow-y-auto">
                {state.items.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    {state.enabled
                      ? "Nothing needs your attention."
                      : "Notifications are paused — FRIDAY is not recording alerts."}
                  </p>
                ) : !shown.length ? (
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    {filter === "errors" ? "No errors." : "Nothing here needs you."}
                  </p>
                ) : (
                  shown.map(({ item, ids }) => (
                    <div
                      key={item.id}
                      className="group border-b border-primary/10 px-3 py-2 last:border-b-0 hover:bg-primary/5"
                    >
                      <div className="flex items-start gap-2">
                        <span
                          className={cn(
                            "mt-1 size-1.5 shrink-0 rounded-full bg-current",
                            TONE[item.level],
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className={cn(item.route && "cursor-pointer")}
                            role={item.route ? "button" : undefined}
                            tabIndex={item.route ? 0 : undefined}
                            onClick={() => openItem(item)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                openItem(item);
                              }
                            }}
                          >
                            <p
                              className={cn("truncate text-xs font-medium", TONE[item.level])}
                              title={item.title}
                            >
                              {item.title}
                            </p>
                            {item.detail ? (
                              <p
                                className={cn(
                                  "mt-0.5 text-note text-muted-foreground",
                                  expanded ? "whitespace-pre-wrap" : "line-clamp-3",
                                )}
                              >
                                {item.detail}
                              </p>
                            ) : null}
                          </div>
                          {item.advice ? (
                            <p className="mt-1 border-l border-accent/40 pl-2 text-note whitespace-pre-wrap text-accent/90">
                              {item.advice}
                            </p>
                          ) : null}
                          {!item.advice && explainFailed[item.id] ? (
                            <p className="mt-1 border-l border-accent/40 pl-2 text-note whitespace-pre-wrap text-accent/90">
                              {explainFailed[item.id]}{" "}
                              <button
                                type="button"
                                className="friday-btn rounded-ctl text-primary underline-offset-2 hover:underline"
                                onClick={() => {
                                  setOpen(false);
                                  void navigate({ to: "/models" });
                                }}
                              >
                                Connect a model
                              </button>
                            </p>
                          ) : null}
                          {asking === item.id ? (
                            <p className="mt-1 text-note-sm text-muted-foreground">
                              FRIDAY is working out what this means…
                            </p>
                          ) : null}
                          {/* The steps sit under the text, so a title has the whole width. */}
                          <div className="relative mt-1 flex items-center gap-2 text-meta-sm text-muted-foreground">
                            <span className="shrink-0">{item.source}</span>
                            <span>·</span>
                            <span className="shrink-0">
                              <Ago at={item.at} />
                            </span>
                            {ids.length > 1 ? (
                              <span className="shrink-0" title="Equal alerts are shown once">
                                · {ids.length} times
                              </span>
                            ) : null}
                            {item.route ? (
                              <>
                                <span>·</span>
                                <span className="truncate">
                                  {whereLabel(item.route)}{" "}
                                  <span className="text-primary">open</span>
                                </span>
                              </>
                            ) : null}
                            <span className="absolute right-0 flex items-center gap-1 rounded-ctl bg-popover opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                              {!item.advice ? (
                                <button
                                  type="button"
                                  onClick={() => explain(item)}
                                  disabled={asking === item.id}
                                  aria-label="Ask FRIDAY to explain and fix this"
                                  title="Ask FRIDAY what this means and how to fix it"
                                  className="grid size-5 place-items-center rounded-ctl text-muted-foreground hover:text-accent disabled:opacity-40"
                                >
                                  <Sparkles className="size-3" />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => showOnScreen(item)}
                                aria-label="Show on main screen"
                                title="Show this on the main screen"
                                className="grid size-5 place-items-center rounded-ctl text-muted-foreground hover:text-primary"
                              >
                                <Monitor className="size-3" />
                              </button>
                              {!item.read ? (
                                <button
                                  type="button"
                                  onClick={() => ids.forEach((id) => notifications.markRead(id))}
                                  aria-label="Mark as read"
                                  title="Mark as read"
                                  className="grid size-5 place-items-center rounded-ctl text-muted-foreground hover:text-accent"
                                >
                                  <Check className="size-3" />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => ids.forEach((id) => notifications.dismiss(id))}
                                aria-label="Dismiss"
                                title={ids.length > 1 ? `Dismiss all ${ids.length}` : "Dismiss"}
                                className="grid size-5 place-items-center rounded-ctl text-muted-foreground hover:text-destructive"
                              >
                                <X className="size-3" />
                              </button>
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
