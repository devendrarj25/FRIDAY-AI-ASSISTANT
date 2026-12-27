import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  Blocks,
  Bot,
  Boxes,
  Brain,
  Database,
  GitFork,
  ListTodo,
  Plug,
  Send,
  ShieldCheck,
  Sparkle,
  Target,
  Workflow,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { FridayOrb } from "@/components/friday/FridayOrb";
import { onVisibleFrame, onVisibleSecond } from "@/lib/friday/frame-clock";
import {
  CARD_IDS,
  HudParked,
  ageOf,
  holdLiveStore,
  rememberActive,
  useAnyActive,
  useLiveCaption,
  useLiveCard,
  useLiveWires,
  type ComponentId,
  type LiveComponent,
  type LiveWire,
} from "@/lib/friday/use-friday-live";
import {
  noteDisplayFrame,
  noteVoiceFrame,
  resetVoiceRenderRate,
  voiceDebugOn,
} from "@/lib/friday/voice-render-rate";
import {
  CAPTION_TOP_CSS,
  HUD_LOGO_SCALE,
  HUD_RINGS,
  hudLanes,
  hudLayout,
  hudPlanKey,
  hudWires,
  type HudCardBox,
  type HudLayout,
  type HudVariant,
  type WireSegment,
} from "@/lib/friday/hud-layout";
import {
  STAGE_SETTLE_MS,
  createSettledSize,
  fitView,
  glideHud,
  lockHudPhase,
  motionOff,
  viewOf,
  viewTransform,
  type HudView,
} from "@/lib/friday/hud-motion";
import { useCoreLive } from "@/lib/friday/use-kernel-status";
import { cn } from "@/lib/utils";

/**
 * FRIDAY's live execution surface: one graphic, the same in Chat and in Voice, that fills the box it stands in.
 *
 * The brand mark breathes in the centre. Around it stand the status cards of the core components, wired to the core
 * with thin neon circuits. Every wire carries a quiet standby current; the wires of the components the CURRENT work
 * really uses carry a bright, fast one. No simulated activity: use-friday-live.ts says what is real.
 *
 * It keeps moving while FRIDAY works: every loop is a transform or an opacity the compositor draws without the main
 * thread, no part draws again unless its own fact changed, and a change of size or arrangement glides (hud-motion.ts)
 * instead of rebuilding anything. hud-layout.ts decides, from the box alone, where everything stands.
 */

const ICONS: Record<ComponentId, LucideIcon> = {
  brain: Brain,
  intent: Target,
  planner: GitFork,
  agent: Bot,
  skill: Sparkle,
  tool: Wrench,
  plugin: Plug,
  module: Blocks,
  model: Boxes,
  memory: Database,
  workflow: Workflow,
  task: ListTodo,
  result: Send,
  verification: ShieldCheck,
};

const STATE_LABEL: Record<LiveComponent["state"], string> = {
  idle: "idle",
  listening: "listening",
  working: "working",
  speaking: "speaking",
  done: "done",
  blocked: "blocked",
};

function AgeLabel({
  id,
  active,
  at,
}: {
  id: ComponentId;
  active: boolean;
  at?: number | undefined;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const paint = (now: number) => {
      const el = ref.current;
      if (!el) return;
      const text = active ? "· now" : at ? `· ${ageOf(at, now) ?? ""}` : "";
      if (el.textContent !== text) el.textContent = text;
    };
    if (active) rememberActive(id, Date.now());
    paint(Date.now());
    if (active) return onVisibleSecond((now) => rememberActive(id, now));
    if (at) return onVisibleSecond(paint);
    return undefined;
  }, [active, at, id]);
  if (!active && !at) return null;
  return (
    <span ref={ref} className="text-muted-foreground/60">
      {active ? "· now" : ""}
    </span>
  );
}

/** How long a card's glow and a wire's bright current take to fade when their work ends (styles.css .hud-fade). */
const FADE_MS = 300;

/** Whether a thing that just ended is still on screen, fading out. While it is active it is always there. */
function useLinger(active: boolean): boolean {
  const [gone, setGone] = useState(!active);
  if (active && gone) setGone(false);
  useEffect(() => {
    if (active) return undefined;
    const timer = setTimeout(() => setGone(true), FADE_MS + 20);
    return () => clearTimeout(timer);
  }, [active]);
  return active || !gone;
}

/** A value of a card. Other words fade in; a number that counts on does not, or a streaming answer would flicker. */
function Said({ text }: { text: string }) {
  return (
    <span key={text.replace(/\d+/g, "#")} className="hud-said">
      {text}
    </span>
  );
}

/** The dot of a card that works. */
const Dot = ({ tone }: { tone: string }) => (
  <span
    className="size-1.5 shrink-0 rounded-full pulse-dot"
    style={{ background: tone, color: tone }}
  />
);

/** What each arrangement draws on a card. */
const CARD_LOOK: Record<HudVariant, { card: string; icon: string; said: string }> = {
  full: { card: "px-2.5 py-2", icon: "size-3.5", said: "line-clamp-2 break-words" },
  compact: { card: "px-2 py-1.5", icon: "size-3", said: "line-clamp-2 break-words" },
  dense: { card: "px-2 py-1.5", icon: "size-3", said: "truncate" },
  "dense-4": { card: "px-2 py-1.5", icon: "size-3", said: "truncate" },
  "chip-4": { card: "px-2", icon: "size-3", said: "truncate" },
};

/** One card's drawing, from its facts and its place. Pure, so a test can draw any arrangement. */
export function HudCard({
  node,
  box,
  variant,
  lines,
  onSelect,
}: {
  node: LiveComponent;
  box: HudCardBox;
  variant: HudVariant;
  lines: number;
  onSelect?: ((node: LiveComponent) => void) | undefined;
}) {
  const Icon = ICONS[node.id];
  const { active, tone } = node;
  const look = CARD_LOOK[variant];
  const right = box.side === "right";
  const full = variant === "full";
  const chip = variant === "chip-4";
  const glow = useLinger(active);
  const long = (active ? node.action : undefined) ?? node.status;
  const details = full ? node.details.slice(0, lines) : [];
  const said = (
    <span className="min-w-0 truncate font-mono text-[0.75rem] leading-tight">
      <Said text={node.short} />
    </span>
  );

  return (
    <div
      data-hud-card={node.id}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onClick={onSelect ? () => onSelect(node) : undefined}
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") onSelect(node);
            }
          : undefined
      }
      className={cn(
        "hud-card pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-md border transition-[border-color] duration-300",
        look.card,
        chip && cn("flex items-center gap-1.5", right && "flex-row-reverse"),
        onSelect && "cursor-pointer",
      )}
      title={chip || variant.startsWith("dense") ? `${node.label}: ${long}` : undefined}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        ...(chip ? { height: box.h } : {}),
        borderColor: active
          ? `color-mix(in oklab, ${tone} 75%, transparent)`
          : `color-mix(in oklab, ${tone} 26%, transparent)`,
        background: active
          ? `color-mix(in oklab, ${tone} 14%, var(--color-surface))`
          : `color-mix(in oklab, ${tone} 5%, var(--color-surface))`,
      }}
    >
      {/* The glow breathes on its own layer (opacity only) and fades out with the work: the text stays at full
          strength, and an idle card is static paint inside the stage's layer. */}
      {glow ? (
        <span
          className="node-glow hud-fade gpu-layer pointer-events-none absolute inset-0 rounded-[inherit]"
          data-on={active ? 1 : 0}
          style={{ "--node-tone": tone } as CSSProperties}
          aria-hidden="true"
        />
      ) : null}
      <div
        className={cn(
          "flex items-center gap-1.5",
          chip ? "min-w-0 flex-1" : null,
          right && "flex-row-reverse",
        )}
      >
        <Icon className={cn("shrink-0", look.icon)} style={{ color: tone }} />
        <span
          className={cn(
            "label-xs min-w-0 truncate text-[0.75rem]",
            chip ? "shrink-0" : "flex-1",
            right && "text-right",
          )}
          style={{ color: tone }}
        >
          {node.label}
        </span>
        {chip ? (
          <span
            className={cn(
              "flex min-w-0 flex-1",
              right ? "justify-start" : "justify-end",
              active ? "text-foreground/85" : "text-muted-foreground",
            )}
          >
            {said}
          </span>
        ) : null}
        {active ? <Dot tone={tone} /> : null}
      </div>

      {/* One-line live summary: what this component is doing right now. The small cards take the short words, so a
          number is never cut; the full words stand in the tooltip. */}
      {chip ? null : (
        <p
          className={cn(
            full && lines > 0 ? "truncate" : look.said,
            "font-mono text-[0.75rem] leading-tight",
            active ? "text-foreground/85" : "text-muted-foreground",
            right && "text-right",
          )}
          title={long}
        >
          <Said text={full || variant === "compact" ? long : node.short} />
        </p>
      )}

      {/* Real readouts of this component, as many as the stage has room for. */}
      {details.length ? (
        <div
          className={cn("mt-1 space-y-0.5 border-t border-border/50 pt-1", right && "text-right")}
        >
          {details.map((d) => (
            <p
              key={d.k}
              className="flex items-baseline gap-1.5 truncate font-mono text-[0.75rem] leading-tight tabular-nums"
              style={right ? { flexDirection: "row-reverse" } : undefined}
              title={`${d.k}: ${d.v}`}
            >
              <span className="shrink-0 text-muted-foreground/70">{d.k}</span>
              <span className="min-w-0 flex-1 truncate text-foreground/85">{d.v}</span>
            </p>
          ))}
        </div>
      ) : null}

      {full && typeof node.progress === "number" ? (
        <span className="mt-1 block h-0.5 w-full overflow-hidden rounded-full bg-border">
          <span
            className="block h-full w-full origin-left rounded-full transition-transform duration-200"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(100, node.progress)) / 100})`,
              background: tone,
            }}
          />
        </span>
      ) : null}

      {full ? (
        <div
          className={cn(
            "mt-1 flex items-center gap-1 font-mono text-[0.75rem] uppercase tracking-wider",
            right && "flex-row-reverse",
          )}
        >
          <span
            className={cn(
              "size-1 rounded-full",
              (node.state === "working" ||
                node.state === "listening" ||
                node.state === "speaking") &&
                "pulse-dot",
            )}
            style={{
              background: node.state === "idle" ? "var(--color-muted-foreground)" : tone,
            }}
          />
          <span
            style={{ color: node.state === "idle" ? undefined : tone }}
            className={node.state === "idle" ? "text-muted-foreground/70" : undefined}
          >
            {STATE_LABEL[node.state]}
          </span>
          <AgeLabel id={node.id} active={node.active} at={node.activeAt} />
        </div>
      ) : null}
    </div>
  );
}

/** One card on the stage: it draws only when its own facts or its own place change. */
const LiveCard = memo(function LiveCard({
  id,
  ...rest
}: {
  id: ComponentId;
  box: HudCardBox;
  variant: HudVariant;
  lines: number;
  onSelect?: ((node: LiveComponent) => void) | undefined;
}) {
  return <HudCard node={useLiveCard(id)} {...rest} />;
});

/** One straight piece of a wire: the standby current, and the bright one while (and just after) its card works. */
function WirePiece({ seg, wire, from }: { seg: WireSegment; wire: LiveWire; from: number }) {
  const bright = useLinger(wire.active);
  const phase = { backgroundPosition: `${-seg.phase}px 50%` };
  return (
    <span
      className="wire-seg"
      style={
        {
          left: seg.left - from,
          top: seg.top,
          width: seg.length,
          transform: `rotate(${seg.angle}deg)`,
          "--wire-tone": wire.tone,
        } as CSSProperties
      }
    >
      <span className="wire-current circuit-flow" style={phase} />
      {bright ? (
        <span className="wire-bright hud-fade" data-on={wire.active ? 1 : 0}>
          <span className="wire-current wire-current-live circuit-live" style={phase} />
        </span>
      ) : null}
    </span>
  );
}

/**
 * The electric wires: still traces in one SVG, and the current on top as HTML pieces that move with transforms only.
 * The slanted pieces of a side share one upright clip box (.wire-lane): a clip that is itself turned would cost the
 * compositor a surface of its own for every piece, on every frame. Offline the traces are grey and the current stands
 * still where it was.
 */
export const CircuitWires = memo(function CircuitWires({
  layout,
  wires,
  live,
}: {
  layout: HudLayout;
  wires: readonly LiveWire[];
  live: boolean;
}) {
  const drawn = useMemo(() => hudWires(layout), [layout]);
  const lanes = hudLanes(layout);
  const { w, h } = layout.frame;
  const pieces = (part: 0 | 1, side?: "left" | "right") =>
    drawn.map((line, i) => {
      const wire = wires[i];
      if (!wire || (side && line.side !== side)) return null;
      const seg = line.segments[part];
      return <WirePiece key={wire.id} seg={seg} wire={wire} from={side ? lanes[side].left : 0} />;
    });
  return (
    <div data-hud-wires className="pointer-events-none absolute inset-0" aria-hidden="true">
      <svg viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 size-full">
        {drawn.map((line, i) => {
          const wire = wires[i];
          return wire ? (
            <path
              key={wire.id}
              d={line.path}
              fill="none"
              stroke={live || wire.active ? wire.tone : "var(--color-muted-foreground)"}
              strokeOpacity={wire.active ? 0.45 : 0.18}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ) : null;
        })}
      </svg>
      <div className="circuit-current absolute inset-0">
        {pieces(0)}
        {(["left", "right"] as const).map((side) => (
          <div key={side} className="wire-lane" style={lanes[side]}>
            {pieces(1, side)}
          </div>
        ))}
      </div>
    </div>
  );
});

/** The wires with what is live, and the one clock of every loop that a change of it may have started. */
function LiveWires({
  layout,
  live,
  stage,
}: {
  layout: HudLayout;
  live: boolean;
  stage: RefObject<HTMLDivElement | null>;
}) {
  const wires = useLiveWires();
  useLayoutEffect(() => {
    if (stage.current) lockHudPhase(stage.current);
  }, [wires, layout, stage]);
  return <CircuitWires layout={layout} wires={wires} live={live} />;
}

/** ACTION and EMOTION under the mark: their own small render, so a line change never touches the graph. */
function CircuitCaption({ big }: { big: boolean }) {
  const { action, emotion, step } = useLiveCaption();
  return (
    // Just under the scaled logo's tracery, whatever the orb's size (hud-layout.ts CAPTION_DROP_OF_ORB).
    <div className="absolute w-64 text-center" style={{ top: CAPTION_TOP_CSS }}>
      <p
        className={cn(
          "font-display font-bold tracking-[0.3em] text-primary glow-text",
          big ? "text-lg" : "text-base",
        )}
      >
        FRIDAY
      </p>
      <p className="mt-0.5 truncate font-mono text-[0.75rem] text-accent">
        <span className="text-muted-foreground">ACTION:</span> <Said text={action} />
        {step}
      </p>
      <p className="truncate font-mono text-[0.75rem] text-magenta">
        <span className="text-muted-foreground">EMOTION:</span> <Said text={emotion} />
      </p>
    </div>
  );
}

/** WORKING while anything works, else IDLE. It stands on the status row, so it can never cover a card. */
export const HudBadge = memo(function HudBadge({ className }: { className?: string }) {
  const working = useAnyActive();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[0.75rem]",
        working
          ? "border-accent/40 bg-accent/10 text-accent"
          : "border-primary/25 bg-primary/8 text-muted-foreground",
        className,
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          working ? "bg-accent pulse-dot" : "bg-muted-foreground",
        )}
      />
      {working ? "WORKING" : "IDLE"}
    </span>
  );
});

/** One of the three rings around the mark, by its share of the orb box. */
const Ring = ({ of, tone, spin }: { of: number; tone: string; spin: string }) => (
  <span
    className={cn("absolute aspect-square rounded-full border gpu-layer", tone, spin)}
    style={{ width: `calc(var(--hud-orb) * ${of})` }}
  />
);

/** The FRIDAY mark: a square orb, the logo centred in it, the core glow behind and the rings around. */
const Mark = memo(function Mark({
  orb,
  core,
  caption,
  big,
  live,
}: {
  orb: number;
  core: HudLayout["core"];
  caption: boolean;
  big: boolean;
  live: boolean;
}) {
  return (
    <div
      data-hud-mark
      className="pointer-events-none absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center"
      style={{ left: core.x, top: core.y, "--hud-orb": `${orb}px` } as CSSProperties}
    >
      {/* The core glow: round at any stage shape (a stretched SVG drew it as an ellipse). */}
      <span
        className="absolute aspect-square rounded-full"
        style={{
          width: `calc(var(--hud-orb) * ${HUD_RINGS.outer})`,
          background:
            "radial-gradient(closest-side, color-mix(in oklab, var(--color-primary) 30%, transparent), transparent)",
        }}
      />
      <Ring of={HUD_RINGS.outer} tone="border-primary/15" spin="orb-spin-slow" />
      <Ring of={1} tone="border-accent/20" spin="orb-spin-rev" />
      <Ring of={HUD_RINGS.inner} tone="border-magenta/20" spin="orb-spin-slow" />
      {/* The logo's ring fills HUD_RING_OF_ORB of the orb box, the box is the accent ring (hud-layout.ts). */}
      <FridayOrb size="var(--hud-orb)" live={live} logoScale={HUD_LOGO_SCALE} />
      {/* REAL action + emotion, directly under the logo */}
      {caption ? <CircuitCaption big={big} /> : null}
    </div>
  );
});

type StageSize = { w: number; h: number; rem: number };

const rootRem = (): number => {
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(rem) && rem > 0 ? rem : 16;
};

/**
 * The arrangement for the box the graphic stands in, and its way from one to the next. The box is measured before the
 * first paint, so a wrong size never flashes. A box that changes in one step (a level, a panel) is laid out at once
 * and everything glides to its new place; a box that keeps changing (the window's edge under the mouse) carries the
 * graphic along as one piece, without React, and is laid out once it holds still.
 */
function useHudStage(parked: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const shown = useRef<HudView | null>(null);
  const still = useRef(parked);
  const [layout, setLayout] = useState<HudLayout>(() => hudLayout(0, 0));

  useLayoutEffect(() => {
    still.current = parked;
  }, [parked]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return undefined;
    let size: StageSize = { w: 0, h: 0, rem: 0 };
    let last = Number.NEGATIVE_INFINITY;
    const commit = (next: StageSize) => {
      if (next.w === size.w && next.h === size.h && next.rem === size.rem) return;
      const held = size.w > 0;
      size = next;
      setLayout((now) => hudLayout(next.w, next.h, next.rem, held ? hudPlanKey(now) : undefined));
    };
    const settled = createSettledSize<StageSize>(commit, {
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as number),
    });
    const measure = (): StageSize | null => {
      const next = { w: el.clientWidth, h: el.clientHeight, rem: rootRem() };
      // A box without room (a panel folded away) says nothing about the next one.
      return next.w > 0 && next.h > 0 ? next : null;
    };
    const first = measure();
    if (first) settled.push(first);
    if (typeof ResizeObserver === "undefined") return () => settled.stop();
    const ro = new ResizeObserver(() => {
      const next = measure();
      if (!next) return;
      const at = performance.now();
      const step = at - last > STAGE_SETTLE_MS + 20;
      last = at;
      const same = next.w === size.w && next.h === size.h && next.rem === size.rem;
      if (step && !same) {
        // A size that still waits is an old one: a busy page runs its timer late, and it would undo this one.
        settled.stop();
        flushSync(() => commit(next));
        return;
      }
      const view = shown.current;
      if (view && frame.current) {
        // An edge that comes back to the size on screen puts the graphic back as it was laid out: nothing is committed.
        shown.current = same ? viewOf(view.layout) : fitView(view.layout, next.w, next.h);
        frame.current.style.transform = viewTransform(shown.current);
      }
      settled.push(next);
    });
    ro.observe(el);
    // The root text size changes every card without changing the box: one rem of nothing tells of it.
    if (probe.current) ro.observe(probe.current);
    return () => {
      ro.disconnect();
      settled.stop();
    };
  }, []);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const before = shown.current;
    const now = viewOf(layout);
    shown.current = now;
    // Written here too: a drag moved the frame without React.
    el.style.transform = viewTransform(now);
    if (before && before.layout !== layout && !still.current && !motionOff())
      glideHud(el, before, now);
  }, [layout]);

  return { stage, frame, probe, layout };
}

export type NeuralCircuitProps = {
  /** The full chat covers the graphic: it fades, stands still and draws nothing, but stays as it is. */
  parked?: boolean;
  onSelectNode?: ((node: LiveComponent) => void) | undefined;
};

export const NeuralCircuit = memo(function NeuralCircuit({
  parked = false,
  onSelectNode,
}: NeuralCircuitProps) {
  // The mark, its rings and the current move while the core answers. One late answer changes nothing
  // (use-kernel-status.ts); when the service is really down everything stands still and grey where it is.
  const coreLive = useCoreLive();
  const { stage, frame, probe, layout } = useHudStage(parked);
  useEffect(holdLiveStore, []);
  useEffect(() => {
    if (voiceDebugOn()) noteVoiceFrame();
    else resetVoiceRenderRate();
  });
  useEffect(() => {
    if (!voiceDebugOn()) return;
    return onVisibleFrame((now) => noteDisplayFrame(now));
  }, []);
  return (
    <HudParked.Provider value={parked}>
      <div
        ref={stage}
        className={cn(
          "neural-circuit relative isolate size-full overflow-hidden",
          !coreLive && "core-off",
          parked && "hud-parked",
        )}
        data-hud-variant={layout.variant}
        aria-hidden={parked ? true : undefined}
      >
        <span ref={probe} className="invisible absolute size-[1rem]" aria-hidden="true" />
        <span className="panel-grid pointer-events-none absolute inset-0 rounded-lg opacity-[0.12]" />
        <div
          ref={frame}
          className="absolute left-0 top-0 origin-top-left"
          style={{ width: layout.frame.w, height: layout.frame.h }}
        >
          <LiveWires layout={layout} live={coreLive} stage={stage} />
          {CARD_IDS.map((id, i) => (
            <LiveCard
              key={id}
              id={id}
              box={layout.cards[i] as HudCardBox}
              variant={layout.variant}
              lines={layout.lines}
              onSelect={onSelectNode}
            />
          ))}
          <Mark
            orb={layout.orb}
            core={layout.core}
            caption={layout.caption}
            big={layout.variant === "full"}
            live={coreLive}
          />
        </div>
      </div>
    </HudParked.Provider>
  );
});
