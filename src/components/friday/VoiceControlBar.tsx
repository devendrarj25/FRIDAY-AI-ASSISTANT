import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Bluetooth,
  ChevronDown,
  ChevronUp,
  Ear,
  MicOff,
  MoreHorizontal,
  PenLine,
  RotateCcw,
  Settings2,
  Timer,
  X,
  type LucideIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  barOverflow,
  CHAT_LEVELS,
  VOICE_LEVEL_LABELS,
  type ChatLevel,
} from "@/lib/friday/chat-level";
import { PANEL_BUTTON, useSlidingThumb } from "@/components/friday/ui";
import {
  micFaultPanelModel,
  micLiveText,
  micPanelState,
  OPEN_PRIVACY_LABEL,
  showBluetoothNotice,
} from "@/components/friday/mic-fault-panel-model";
import { desktopApi } from "@/lib/friday/desktop";
import { faultView, type MicAccess } from "@/lib/friday/mic-faults";
import { useNetwork } from "@/lib/friday/use-network";
import { voiceGate, type MicState } from "@/lib/friday/voice-audio";
import type { VoicePhase, VoiceState } from "@/lib/friday/voice-state";
import { LATENCY_BUDGET_MS, type LatencySummary } from "@/lib/friday/voice-engine/latency-monitor";
import {
  latencyChipModel,
  phaseChipModel,
  type PhaseChipModel,
} from "@/components/friday/voice-live-status-model";
import { useListening } from "@/lib/friday/use-listening";
import { EarFaultPanel, MicCheckRow } from "@/components/friday/EarFaultPanel";
import { cn } from "@/lib/utils";

/**
 * Building blocks for the Auto (voice) window's control bar: one HUD button
 * shape, labelled groups (Listen, Speak, Safety, Tools), the Compact /
 * Expanded / Transcript switch, the one row with its More panel for what does
 * not fit, and the one notice row.
 * The bar itself is assembled in AutoMode.tsx
 * from the live stores; nothing here holds voice state.
 *
 * Labels stay in the DOM right after their icon. On a narrow bar styles.css
 * hides the text (never removes it) and slides the label out on hover or
 * keyboard focus instead.
 */

/** One HUD control: icon + label, one height, clear pressed and focus states. */
export function HudButton({
  icon: Icon,
  label,
  title,
  active = false,
  flips = false,
  stableLabel,
  disabled = false,
  onClick,
  className,
  ...pointer
}: {
  icon: LucideIcon;
  label: string;
  /** A fixed accessible name for a control whose visible text is live status; it then keeps aria-pressed. */
  stableLabel?: string;
  title?: string;
  active?: boolean;
  /** A control that cannot act now says why in its title; it stays in the row and in the tab order is skipped. */
  disabled?: boolean;
  /** The visible label itself flips with the state (Pause, Resume), so aria-pressed is left off: never both. */
  flips?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  className?: string;
  onPointerDown?: () => void;
  onPointerUp?: () => void;
  onPointerLeave?: () => void;
}) {
  return (
    <button
      type="button"
      title={title ?? label}
      aria-label={stableLabel ?? label}
      {...(flips && !stableLabel ? {} : { "aria-pressed": active })}
      data-label={label}
      disabled={disabled}
      onClick={onClick}
      {...pointer}
      className={cn(
        "voice-btn friday-btn inline-flex h-6 items-center gap-1.5 rounded-ctl border px-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 relative before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
        active
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-primary/20 text-muted-foreground hover:border-primary/35 hover:text-primary active:bg-primary/15",
        disabled &&
          "cursor-not-allowed opacity-50 hover:border-primary/20 hover:text-muted-foreground",
        className,
      )}
    >
      <Icon className="size-3" />
      {label}
    </button>
  );
}

/** Thin separator between HUD groups. */
export function HudDivider() {
  return <span aria-hidden data-bar-divider className="mx-0.5 h-4 w-px shrink-0 bg-primary/15" />;
}

/**
 * A named group of controls. It does not box its children: the bar is one row
 * and moves control by control into More.
 */
export function HudGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="contents">
      {children}
    </div>
  );
}

/** Compact | Expanded | Transcript. Alt+1/2/3 in the voice window does the same. */
export function VoiceLevelSwitch({
  level,
  onSelect,
}: {
  level: ChatLevel;
  onSelect: (level: ChatLevel) => void;
}) {
  const { listRef, thumbRef } = useSlidingThumb(level);
  return (
    <div
      ref={listRef}
      role="radiogroup"
      aria-label="Voice window size"
      className="voice-level-switch friday-seg inline-flex shrink-0 items-stretch whitespace-nowrap rounded-ctl border border-primary/25 text-meta-sm [html:not([data-ui-style='glass'])_&]:h-6 [html:not([data-ui-style='glass'])_&]:overflow-hidden"
    >
      <span ref={thumbRef} aria-hidden="true" className="friday-seg-thumb" />
      {CHAT_LEVELS.map((value, index) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={level === value}
          aria-label={`${VOICE_LEVEL_LABELS[value]} (Alt+${value})`}
          title={`${VOICE_LEVEL_LABELS[value]} (Alt+${value})`}
          onClick={() => onSelect(value)}
          className={cn(
            "friday-btn px-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/60",
            index > 0 && "border-l border-primary/15",
            level === value
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-primary/5 hover:text-primary",
          )}
        >
          {VOICE_LEVEL_LABELS[value]}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ one row at every width */

type BarRow = {
  hidden: ReadonlySet<string>;
  /** The open More panel: the controls that do not fit are drawn in there, with the very same handlers. */
  more: HTMLElement | null;
  enter: (id: string, rank: number, el: HTMLElement | null, wish?: number) => void;
  leave: (id: string) => void;
};
const BarRowContext = createContext<BarRow | null>(null);

/**
 * One control of the bar. `rank` 0 never leaves the row; the higher the rank, the earlier it goes into More. Outside a
 * bar it is just its children.
 */
export function BarItem({
  id,
  rank,
  wish,
  children,
}: {
  id: string;
  rank: number;
  /** Its width in rem when there is room. It gives way below that, down to its icon, before a control leaves the row. */
  wish?: number;
  children: ReactNode;
}) {
  const row = useContext(BarRowContext);
  const enter = row?.enter;
  const leave = row?.leave;
  useEffect(() => () => leave?.(id), [leave, id]);
  const ref = useCallback(
    (el: HTMLElement | null) => enter?.(id, rank, el, wish),
    [enter, id, rank, wish],
  );
  if (!row) return <>{children}</>;
  if (!row.hidden.has(id)) {
    return (
      // An empty chip (no named engine yet) takes no place at all, not even its gap.
      <span
        ref={ref}
        data-bar-item={id}
        className={cn(
          "inline-flex items-center gap-1.5 empty:hidden",
          wish ? "min-w-8 shrink" : "shrink-0",
        )}
      >
        {children}
      </span>
    );
  }
  return row.more
    ? createPortal(<div className="flex max-w-full flex-wrap gap-1.5">{children}</div>, row.more)
    : null;
}

/** The room between two controls (gap-1.5) and the More button, in px at 16 px root text. */
const BAR_GAP = 6;
const MORE_PX = 34;
/**
 * At this width of the bar and below, its buttons show icons (`data-icons`, styles.css), and on a wider one too while
 * the controls that never leave the row do not fit with their labels.
 */
const BAR_LABELS_REM = 60;
/** This much empty row is enough to measure the first control of More again. */
const REMEASURE_REM = 3.5;
/** The width a kept control is given before it was ever seen ("Stop speaking" with its icon). */
const KEPT_REM = 7.4;

/**
 * The one row of the voice bar. It measures its controls and moves what does not fit into More, by rank; nothing wraps,
 * so the graphic under the bar always has the same room. One ResizeObserver, no polling.
 */
export function BarRowBox({
  children,
  className,
  keep,
}: {
  children: ReactNode;
  className?: string;
  /** A rank 0 control that comes and goes: its room is counted also while it is away. */
  keep?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const items = useRef(
    new Map<
      string,
      { rank: number; width: number; el: HTMLElement | null; wish?: number | undefined }
    >(),
  );
  const observer = useRef<ResizeObserver | null>(null);
  const tight = useRef<boolean | null>(null);
  /** The width of `keep` when it was last there, with labels and with icons. */
  const kept = useRef({ labels: 0, icons: 0 });
  const tried = useRef("");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [more, setMore] = useState<HTMLElement | null>(null);

  const fit = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const style = getComputedStyle(el);
    // The separators stand between the groups whatever is shown (their pixel, its margins and one gap).
    const lines = el.querySelectorAll("[data-bar-divider]").length * (5 + (BAR_GAP * rem) / 16);
    const room =
      el.clientWidth -
      lines -
      (Number.parseFloat(style.paddingLeft) || 0) -
      (Number.parseFloat(style.paddingRight) || 0);
    const gap = (BAR_GAP * rem) / 16;
    const widthOf = (item: { el: HTMLElement | null; wish?: number | undefined }) =>
      Math.max(item.el?.offsetWidth ?? 0, item.el ? (item.wish ?? 0) * rem : 0);
    // Labels are shown when the row that never leaves the bar fits with them. Asked with them on, in one go before the
    // paint, so what is seen never flips.
    const fitsWithLabels = () => {
      el.removeAttribute("data-icons");
      let used = (MORE_PX * rem) / 16;
      let keeps = !keep;
      for (const [id, item] of items.current) {
        const width = item.rank === 0 ? widthOf(item) : 0;
        if (width) used += width + gap;
        if (id === keep && width) keeps = true;
      }
      return used + (keeps ? 0 : (kept.current.labels || KEPT_REM * rem) + gap) <= room;
    };
    // The labels just went away or came back: what is in More has another width now, so it is measured on the bar once
    // more.
    const nowTight = el.clientWidth <= BAR_LABELS_REM * rem || !fitsWithLabels();
    el.toggleAttribute("data-icons", nowTight);
    const turned = tight.current !== null && tight.current !== nowTight;
    tight.current = nowTight;
    const rows: { id: string; rank: number; width: number }[] = [];
    for (const [id, item] of items.current) {
      if (turned && !item.el) item.width = 0;
      // A control in More keeps the width it had on the bar.
      if (item.el) item.width = widthOf(item);
      if (item.width > 0) rows.push({ id, rank: item.rank, width: item.width });
      if (id === keep && item.width) kept.current[nowTight ? "icons" : "labels"] = item.width;
    }
    if (keep && !rows.some((row) => row.id === keep)) {
      const width = nowTight
        ? kept.current.icons || 2 * rem
        : kept.current.labels || KEPT_REM * rem;
      rows.push({ id: keep, rank: 0, width });
    }
    const next = barOverflow(rows, room, gap, (MORE_PX * rem) / 16);
    // A control in More was last measured when it left the row, perhaps before the labels or the fonts were there. When
    // a good piece of the row stands empty, the next one is measured on it once more; `tried` keeps that to one time.
    const shown = rows.filter((item) => !next.includes(item.id));
    const free = room - shown.reduce((sum, item) => sum + item.width + gap, (MORE_PX * rem) / 16);
    const first = rows
      .filter((item) => next.includes(item.id))
      .sort((a, b) => a.rank - b.rank)
      .at(0);
    const mark = first ? `${first.id} ${Math.round(free / rem)}` : "";
    if (first && free > REMEASURE_REM * rem && tried.current !== mark) {
      tried.current = mark;
      const held = items.current.get(first.id);
      if (held && !held.el) {
        held.width = 0;
        next.splice(next.indexOf(first.id), 1);
      }
    }
    setHidden((prev) =>
      prev.size === next.length && next.every((id) => prev.has(id)) ? prev : new Set(next),
    );
  }, [keep]);

  const enter = useCallback<BarRow["enter"]>((id, rank, el, wish) => {
    const held = items.current.get(id);
    if (held?.el && observer.current) observer.current.unobserve(held.el);
    items.current.set(id, { rank, width: held?.width ?? 0, el, wish });
    if (el) observer.current?.observe(el);
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    fit();
    const ro = new ResizeObserver(fit);
    observer.current = ro;
    ro.observe(el);
    for (const item of items.current.values()) if (item.el) ro.observe(item.el);
    return () => {
      observer.current = null;
      ro.disconnect();
    };
  }, [fit]);

  const leave = useCallback(
    (id: string) => {
      items.current.delete(id);
      fit();
    },
    [fit],
  );

  const row = useMemo(() => ({ hidden, more, enter, leave }), [hidden, more, enter, leave]);
  return (
    <BarRowContext.Provider value={row}>
      <div ref={box} className={cn("voice-bar", className)}>
        {children}
        {hidden.size ? (
          <Popover onOpenChange={(open) => !open && setMore(null)}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="More voice tools"
                title="More voice tools"
                className="inline-flex h-6 shrink-0 items-center rounded-ctl border border-primary/20 px-2 text-muted-foreground transition-colors hover:border-primary/35 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
              >
                <MoreHorizontal className="size-3" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="voice-glass-menu w-80 p-2.5"
              // The controls in here belong to the bar in React's eyes, so a press on one (or in a panel one of them
              // opened) counts as "outside" there. It must not close the panel under the press.
              onInteractOutside={(event) => {
                const at = event.target as Element | null;
                if (at?.closest?.("[data-radix-popper-content-wrapper]")) event.preventDefault();
              }}
            >
              <div
                ref={setMore}
                role="group"
                aria-label="More voice tools"
                className="friday-voice flex max-h-80 flex-wrap gap-1.5 overflow-y-auto text-meta-sm"
              />
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </BarRowContext.Provider>
  );
}

/**
 * The one notice row between the bar and the graphic. Everything that is wrong or under way stands in it, the most
 * important first; it shows one line, and the rest opens on a press, so a fault never pushes the graphic away by itself.
 */
export function NoticeRow({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** How much of the notices is seen while they are folded: the first line, whole, and nothing of the next. */
  const [fold, setFold] = useState(NOTICE_PX);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const look = () => {
      const first = Math.ceil(firstLineEnd(el) - el.getBoundingClientRect().top);
      const line = first > 0 ? Math.min(NOTICE_PX, first) : NOTICE_PX;
      setFold(line);
      setMore(el.offsetHeight > line + 12);
    };
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="flex items-start gap-1.5 pr-3 text-meta-sm" data-voice-notices>
      <div
        className={cn(
          "min-w-0 flex-1",
          open && more ? "max-h-40 overflow-y-auto" : more ? "overflow-hidden" : "max-h-16",
        )}
        style={more && !open ? { maxHeight: fold } : undefined}
      >
        <div ref={inner}>{children}</div>
      </div>
      {more ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={cn(PANEL_BUTTON, "mt-2.5 shrink-0 text-muted-foreground")}
        >
          {open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          {open ? "Less" : "All notices"}
        </button>
      ) : null}
    </div>
  );
}
/** The most one folded notice line takes with its space above, in px. */
const NOTICE_PX = 52;

/** Where the first line of the notices ends: the notices are boxes that stand in rows, some of them in a panel. */
function firstLineEnd(el: Element): number {
  const box = el.getBoundingClientRect();
  const rows = [...el.children]
    .map((child) => ({ child, box: child.getBoundingClientRect() }))
    .filter((row) => row.box.height > 2);
  if (!rows.length || Number.parseFloat(getComputedStyle(el).borderTopWidth) > 0) return box.bottom;
  const top = Math.min(...rows.map((row) => row.box.top));
  return Math.max(
    ...rows.filter((row) => row.box.top < top + 4).map((row) => firstLineEnd(row.child)),
  );
}

const PHASE_TONE: Record<PhaseChipModel["tone"], string> = {
  idle: "border-primary/25 bg-primary/5 text-muted-foreground",
  active: "border-accent/40 bg-accent/10 text-accent",
  warn: "border-warning/40 bg-warning/10 text-warning",
  stopped: "border-primary/20 bg-transparent text-muted-foreground",
};

/** What FRIDAY is doing right now, in one word. Only the confirm and stopped chips are polite live regions (four extra announcements a turn otherwise); it shows state and opens nothing. */
export function PhaseChip({
  phase,
  voiceState,
  pending,
}: {
  phase: VoicePhase;
  voiceState: VoiceState;
  pending: boolean;
}) {
  const listening = useListening();
  const chip = phaseChipModel({ phase, voiceState, pending, listening: listening.chip });
  const announce = chip.key === "confirm" || chip.key === "stopped" || chip.key === "paused";
  return (
    <span
      {...(announce ? { role: "status", "aria-live": "polite" as const } : {})}
      data-phase={chip.key}
      title={chip.title}
      className={cn(
        "voice-phase-chip inline-flex h-6 items-center gap-1.5 rounded-ctl border px-2",
        PHASE_TONE[chip.tone],
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full bg-current",
          chip.tone === "active" && "pulse-dot",
        )}
      />
      {chip.label}
    </span>
  );
}

/** The mode chips that only exist while the mode is on: Hands-free and Dictating. State only, no controls. */
export function ModeChips({ handsFree, dictating }: { handsFree: boolean; dictating: boolean }) {
  if (!handsFree && !dictating) return null;
  const chip =
    "inline-flex h-6 items-center gap-1.5 rounded-ctl border border-primary/25 bg-primary/5 px-2 text-primary";
  return (
    <>
      {handsFree ? (
        <span data-chip="hands-free" className={chip}>
          <Ear className="size-3" aria-hidden />
          Hands-free
        </span>
      ) : null}
      {dictating ? (
        <span data-chip="dictating" className={chip}>
          <PenLine className="size-3" aria-hidden />
          Dictating
        </span>
      ) : null}
    </>
  );
}

export function LatencyChip({ summary }: { summary: Pick<LatencySummary, "last"> | null }) {
  const chip = latencyChipModel(summary);
  if (!chip) return null;
  return (
    <span
      data-chip="latency"
      aria-label={`Last reply took ${chip.label} to her first sound, against ${LATENCY_BUDGET_MS} ms`}
      title={`Time from the end of your words to her first sound, against ${LATENCY_BUDGET_MS} ms`}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-ctl border px-2",
        chip.overBudget
          ? "border-warning/40 bg-warning/10 text-warning"
          : "border-primary/25 bg-primary/5 text-muted-foreground",
      )}
    >
      <Timer className="size-3" aria-hidden />
      {chip.label}
    </span>
  );
}

/** The gate's fault and Bluetooth notice as one string, so the store read stays stable between renders. */
function gateKey(): string {
  const failure = voiceGate.lastCaptureFailure();
  return `${failure ? `${failure.state}\u0001${failure.reason}` : ""}\u0002${voiceGate.bluetoothNotice()}`;
}

/**
 * Plain-words microphone fault panel for Auto mode. A denied or restricted Windows switch gets the privacy
 * button and Retry, a busy or ended device gets Retry and the wait, a Bluetooth headset gets a one-time
 * dismissible note. The words are announced politely through one live region. It draws `micFaultPanelModel`.
 */
export function MicFaultPanel({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <MicFaultBody onRetry={onRetry} />
      <EarFaultPanel />
    </>
  );
}

function MicFaultBody({ onRetry }: { onRetry: () => void }) {
  const key = useSyncExternalStore(
    (fn) => voiceGate.subscribe(() => fn()),
    gateKey,
    () => "\u0002",
  );
  const net = useNetwork();
  const [failureText = "", btLine = ""] = key.split("\u0002");
  const [state = "", ...reason] = failureText.split("\u0001");
  const fault = state
    ? faultView({ state: state as MicState, reason: reason.join("\u0001") })
    : null;
  const [answer, setAnswer] = useState<{ for: string; status: MicAccess } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [tries, setTries] = useState({ for: "", n: 0 });
  const attempt = tries.for === state ? tries.n : 0;
  const [dismissed, setDismissed] = useState("");

  /** Ask Windows why the microphone did not open, so the message names the real cause. */
  const checkAccess = async () => {
    const ask = desktopApi()?.micAccessStatus;
    if (!ask) return;
    setChecking(true);
    setCheckError("");
    try {
      const reply = await ask();
      setAnswer(reply.ok ? { for: state, status: reply.status } : null);
    } catch {
      setCheckError("Windows did not answer the microphone check.");
    } finally {
      setChecking(false);
    }
  };

  // A new fault kind is the trigger; its text alone does not re-ask Windows.
  useEffect(() => {
    if (state) queueMicrotask(() => void checkAccess());
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Windows' answer belongs to the fault it was asked for; a different or cleared fault drops it.
  const access = state && answer?.for === state ? answer.status : null;

  const model = micFaultPanelModel(fault, access, {
    attempt,
    autoRetry: fault?.state === "device-offline" || fault?.state === "no-microphone",
  });
  const page = micPanelState({ model, checking, online: net.online, checkError });
  const retry = () => {
    setTries({ for: state, n: attempt + 1 });
    onRetry();
    void checkAccess();
  };
  const openPrivacy = () => {
    const open = desktopApi()?.openMicPrivacySettings;
    if (!open) return Promise.resolve();
    return open().then((result) => {
      if (!result.ok)
        setCheckError("Windows Settings did not open. Open Privacy, then Microphone.");
    });
  };
  const bluetooth = showBluetoothNotice(btLine, dismissed) ? btLine : "";
  if (page.page === "none" && !bluetooth) return null;

  return (
    <div className="flex max-w-full flex-col gap-1.5 px-3 pt-2 text-meta-sm" data-mic-fault-panel>
      <p role="status" aria-live="polite" className="sr-only">
        {micLiveText(model)}
      </p>
      {page.page === "loading" ? (
        <p className="text-muted-foreground">Checking the microphone…</p>
      ) : null}
      {page.page === "offline" ? (
        <p className="text-muted-foreground">
          Offline. The microphone and local voice keep working.
        </p>
      ) : null}
      {page.page === "error" ? (
        <div className="flex flex-wrap items-center gap-1.5 text-destructive" role="alert">
          <span className="min-w-0 break-words">{page.detail}</span>
          <button type="button" onClick={retry} className={PANEL_BUTTON}>
            <RotateCcw className="size-3" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : null}
      {page.page === "fault" ? (
        <div
          data-mic-fault={page.model.kind}
          className="flex flex-wrap items-center gap-1.5 rounded-ctl border border-warning/40 bg-warning/10 px-2 py-1 text-warning"
        >
          <MicOff className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{page.model.message}</span>
          {page.model.backoff ? (
            <span className="text-muted-foreground">{page.model.backoff}</span>
          ) : null}
          {page.model.showSettings ? (
            <button type="button" onClick={openPrivacy} className={PANEL_BUTTON}>
              <Settings2 className="size-3" aria-hidden="true" />
              {OPEN_PRIVACY_LABEL}
            </button>
          ) : null}
          {page.model.retry ? (
            <button type="button" onClick={retry} className={PANEL_BUTTON}>
              <RotateCcw className="size-3" aria-hidden="true" />
              Retry
            </button>
          ) : null}
          <MicCheckRow />
        </div>
      ) : null}
      {bluetooth ? (
        <div
          data-mic-bluetooth
          className="flex flex-wrap items-center gap-1.5 rounded-ctl border border-primary/25 bg-primary/5 px-2 py-1 text-muted-foreground"
        >
          <Bluetooth className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{bluetooth}</span>
          <button
            type="button"
            aria-label="Dismiss Bluetooth notice"
            onClick={() => setDismissed(bluetooth)}
            className={PANEL_BUTTON}
          >
            <X className="size-3" aria-hidden="true" />
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
