import {
  createContext,
  forwardRef,
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  DOCK_LINE_H,
  useVoiceLevel,
  voiceDisplayLevel,
  type ChatLevel,
  type MainLayout,
} from "@/lib/friday/chat-level";
import { HudBadge } from "@/components/friday/NeuralCircuit";
import type { AssistantModeState } from "@/lib/friday/assistant-mode";
import { faultLanguage, plainFaultLine } from "@/lib/friday/mic-session";
import type { MicState } from "@/lib/friday/voice-audio";
import { shallowEqual, useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { DASH, useFridayHud, useLiveCaption, type FridayHud } from "@/lib/friday/use-friday-live";
import { usePreferences } from "@/lib/friday/use-preferences";
import { cn } from "@/lib/utils";

/**
 * The frame of the main window that Manual and Auto share: the box under the graphic, the box over it, and the row of
 * real numbers between. A mode fills the boxes; MainWindow.tsx decides where they stand (chat-level.ts `mainLayout`)
 * and moves them. Outside the main window (a test, another page) the boxes are plain containers.
 */

export type FrameParts = {
  top: number;
  chrome: number;
  need: number;
  /** The level these rows were measured at, and the fixed rows at Compact and Expanded where they differ (captions). */
  measuredAt?: ChatLevel;
  chromes?: readonly [number, number] | undefined;
};

/**
 * The rows as they will be at `level`. A box that closes keeps its old text until it has arrived, so what was measured
 * belongs to the level it leaves; aimed with those numbers it would stop short or too far and then move a second time.
 */
export function partsAt(parts: FrameParts, level: ChatLevel): FrameParts {
  const { chromes, need } = parts;
  if (!chromes) return parts;
  // The transcript hides the graphic, which keeps the place it has at Expanded.
  const at = level === 3 ? 2 : level;
  if (!parts.measuredAt || parts.measuredAt === at) return parts;
  const chrome = chromes[at - 1] as number;
  // Compact has no row that can grow: only its strip.
  const kept = need && level > 1 ? Math.max(0, need - parts.chrome + chrome) : 0;
  return { ...parts, chrome, need: kept };
}
type Frame = {
  /** The level on screen. While the box closes it stays the old one, so the text does not change under the owner. */
  level: ChatLevel;
  report: (parts: Partial<FrameParts>) => void;
  /** How tall the box is at this level when nothing asks for more (read when it is needed, never drawn from). */
  base: () => number;
};

export const FrameContext = createContext<Frame | null>(null);
export const DockPlaceContext = createContext<MainLayout["dock"] | null>(null);

export const useFrameLevel = (): ChatLevel | null => useContext(FrameContext)?.level ?? null;
export const useFrameBase = (): (() => number) | null => useContext(FrameContext)?.base ?? null;

/** Tell `run` the size of these elements now and after every change: one ResizeObserver, no polling. */
function useSizes(
  elements: () => (HTMLElement | null)[],
  run: () => void,
  on: boolean,
  key: unknown,
): void {
  const latest = useRef({ elements, run });
  useLayoutEffect(() => {
    latest.current = { elements, run };
  });
  useLayoutEffect(() => {
    if (!on) return;
    const tell = () => latest.current.run();
    tell();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(tell);
    for (const el of latest.current.elements()) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [on, key]);
}

/**
 * Report the rows of the box: `fixed` are the ones that are always there (its header, one line of the composer, the
 * toolbar), `rows` everything around the text as it is now. The text gets what is left, and only when not one line
 * would be left does the box itself grow.
 */
export function useDockRows(
  rows: readonly React.RefObject<HTMLElement | null>[],
  fixed: () => number,
  key?: unknown,
  /** The fixed rows at Compact and at Expanded, for a box whose rows are not the same at both. */
  levels?: () => readonly [number, number],
): void {
  const frame = useContext(FrameContext);
  useSizes(
    () => rows.map((row) => row.current),
    () => {
      const rem = remPx();
      const need = rows.reduce((sum, row) => sum + (row.current?.offsetHeight ?? 0), 0);
      frame?.report({
        chrome: Math.ceil(fixed()),
        need: need > 0 ? Math.ceil(need + (DOCK_LINE_H * rem) / 16 + 2) : 0,
        measuredAt: frame.level,
        ...(levels ? { chromes: levels() } : { chromes: undefined }),
      });
    },
    frame !== null,
    key,
  );
}

export function remPx(): number {
  if (typeof document === "undefined") return 16;
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(rem) && rem > 0 ? rem : 16;
}

/** The box under the graphic: the chat, or the captions. Its place moves with transforms only (MainWindow.tsx). */
export function DockBox({ children }: { children: ReactNode }) {
  const place = useContext(DockPlaceContext);
  if (!place) return <>{children}</>;
  return (
    <div
      data-main-dock
      className="main-dock absolute inset-x-0 z-10 flex flex-col"
      style={{ top: place.y, height: place.h }}
    >
      <div className="mode-enter flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

/** What stands over the graphic: the voice bar and its one notice row. The graphic starts right under it. */
export function TopBox({ children }: { children: ReactNode }) {
  const frame = useContext(FrameContext);
  const report = frame?.report;
  const ref = useRef<HTMLDivElement>(null);
  useSizes(
    () => [ref.current],
    () => report?.({ top: ref.current?.offsetHeight ?? 0 }),
    frame !== null,
    null,
  );
  useLayoutEffect(() => (report ? () => report({ top: 0 }) : undefined), [report]);
  if (!frame) return <>{children}</>;
  return (
    <div ref={ref} className="mode-enter absolute inset-x-0 top-0 z-20 flex flex-col">
      {children}
    </div>
  );
}

/* ------------------------------------------------------------ the voice window's level */

export type CaptionPanel = "diagnostics" | "pipeline" | "engine" | null;

/** The side pane that is open beside the captions. The bar, the strip and the layout all read it. */
let pane: CaptionPanel = null;
const paneListeners = new Set<() => void>();
export const voicePane = {
  get: (): CaptionPanel => pane,
  set(next: CaptionPanel) {
    if (pane === next) return;
    pane = next;
    paneListeners.forEach((fn) => fn());
  },
  toggle: (next: Exclude<CaptionPanel, null>) => voicePane.set(pane === next ? null : next),
  subscribe(fn: () => void) {
    paneListeners.add(fn);
    return () => {
      paneListeners.delete(fn);
    };
  },
};
export const useVoicePane = (): CaptionPanel =>
  useSyncExternalStore(voicePane.subscribe, voicePane.get, () => null);

const selectLift = (state: AssistantModeState) => state.expanded || state.pending !== null;

/**
 * The voice level on screen: the owner's saved one, lifted from Compact to Expanded while something needs the room (what
 * she shows, a command that waits for yes or no, an open side pane) and back when it is gone.
 */
export function useVoiceWindowLevel(): ChatLevel {
  const saved = useVoiceLevel();
  const lift = useAssistantSlice(selectLift);
  const open = useVoicePane() !== null;
  return voiceDisplayLevel(saved, lift || open);
}

/* ---------------------------------------------------------- the row under the graphic */

/**
 * The microphone class and whether FRIDAY is already retrying by herself, so a fault line names the real cause
 * (the same retry rule as the mic fault panel in VoiceControlBar).
 */
export function faultContext(voice: Pick<AssistantModeState, "mic">): {
  micState?: MicState;
  healing: boolean;
} {
  const state = voice.mic.state;
  return {
    ...(state !== "available" ? { micState: state } : {}),
    healing: state === "device-offline" || state === "no-microphone",
  };
}

const selectRunLabel = (hud: FridayHud) => hud.runLabel;
const selectSession = (hud: FridayHud) => hud.session;
const selectStatus = (state: AssistantModeState) => ({
  mode: state.mode,
  status: state.status,
  mic: state.mic,
});

/** Real session numbers, straight from the stores. A value nobody knows yet is a dash, never a zero. */
export const SessionNumbers = memo(function SessionNumbers() {
  const session = useFridayHud(selectSession);
  return (
    <div className="flex shrink-0 gap-x-3 whitespace-nowrap text-meta-sm tabular-nums text-muted-foreground">
      <span>
        runs <span className="text-primary">{session.runs}</span>
      </span>
      <span>
        avg <span className="text-primary">{session.avgMs ? `${session.avgMs}ms` : DASH}</span>
      </span>
      <span>
        tokens <span className="text-primary">{session.tokens ?? DASH}</span>
      </span>
      <span>
        tasks <span className="text-primary">{session.tasks}</span>
      </span>
      <span>
        errors{" "}
        <span className={session.errors ? "text-destructive" : "text-accent"}>
          {session.errors}
        </span>
      </span>
    </div>
  );
});

/** ACTION and EMOTION of the mark, for a graphic too low to carry them under it. */
const ActionLine = memo(function ActionLine() {
  const { action, emotion } = useLiveCaption();
  return (
    <p
      title={`ACTION: ${action} · EMOTION: ${emotion}`}
      className="min-w-0 flex-1 truncate font-mono text-[0.75rem]"
    >
      <span className="text-muted-foreground">ACTION:</span>{" "}
      <span className="text-accent">{action}</span>
      <span className="text-muted-foreground"> · EMOTION:</span>{" "}
      <span className="text-magenta">{emotion}</span>
    </p>
  );
});

/** What she is doing, in one line: the voice state in Auto, the step of the running turn in Manual. */
const StatusWord = memo(function StatusWord() {
  const voice = useAssistantSlice(selectStatus, shallowEqual);
  const run = useFridayHud(selectRunLabel);
  const faultLang = faultLanguage(usePreferences().voice);
  const line =
    voice.mode === "auto"
      ? plainFaultLine(voice.status, faultLang, faultContext(voice))
      : (run ?? "");
  return (
    <p
      title={line}
      className="ml-auto min-w-0 max-w-[45%] truncate text-right font-display text-xs font-bold uppercase tracking-[0.22em] text-primary glow-text"
    >
      {line}
    </p>
  );
});

/** The one row under the graphic, the same in Manual and Auto. It takes no room of the graphic's own box. */
export const HudStatusRow = memo(
  forwardRef<
    HTMLDivElement,
    {
      y: number;
      h: number;
      shown: boolean;
      /** The graphic is too low for the words under its mark: they stand here. */
      action: boolean;
    }
  >(function HudStatusRow({ y, h, shown, action }, ref) {
    return (
      <div
        ref={ref}
        className={cn(
          "hud-status absolute inset-x-0 flex select-none items-center gap-3 overflow-hidden px-3",
          !shown && "invisible",
        )}
        style={{ top: y, height: h }}
      >
        <SessionNumbers />
        {action ? <ActionLine /> : null}
        <StatusWord />
        <HudBadge className="shrink-0" />
      </div>
    );
  }),
);
