import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Blocks,
  Bot,
  Boxes,
  Brain,
  CheckCircle2,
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
  ageOf,
  circuitReadoutLines,
  rememberActive,
  useFridayLive,
  type ComponentId,
  type LiveComponent,
} from "@/lib/friday/use-friday-live";
import {
  noteDisplayFrame,
  noteVoiceFrame,
  resetVoiceRenderRate,
  voiceDebugOn,
} from "@/lib/friday/voice-doctor";
import {
  CAPTION_TOP_CSS,
  HUD_LOGO_SCALE,
  ORB_BOX_CSS,
  circuitDesignSize,
  circuitLayoutFor,
  compactFit,
  createSettledSize,
  compactCardRows,
  largeCardRows,
  largeCircuitDesignSize,
  largeCircuitFitScale,
  wireSegments,
} from "@/lib/friday/chat-level";
import { useKernelLive, useKernelStatus } from "@/lib/friday/use-kernel-status";
import { cn } from "@/lib/utils";

/**
 * FRIDAY's live execution surface.
 *
 * The large brand mark breathes in the centre. Around it sit compact status
 * boxes for every core component, wired to the core with thin neon circuits.
 * Every wire carries a quiet standby current while the core is connected; the
 * wires of the components the CURRENT run actually uses carry a bright, fast
 * current. Offline, the traces stay still and grey. No simulated activity.
 * The current moves with transforms only, so it never waits on the main thread.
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

const ComponentBox = memo(function ComponentBox({
  node,
  large = false,
  onSelect,
  maxDetails = 3,
  dense = false,
}: {
  node: LiveComponent;
  large?: boolean;
  onSelect?: (node: LiveComponent) => void;
  maxDetails?: number;
  /** Compact cards on a short stage: a one-line summary, so seven rows never touch (chat-level.ts compactFit). */
  dense?: boolean;
}) {
  const Icon = ICONS[node.id];
  const { active, tone } = node;
  const details = large ? node.details.slice(0, Math.max(0, maxDetails)) : node.details;

  return (
    <div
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
        "pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-md border transition-[border-color] duration-300",
        large ? "w-[13.5rem] px-2.5 py-2" : "w-[8.6rem] px-2 py-1.5",
        onSelect && "cursor-pointer",
        // Only a glowing card gets its own layer: fourteen idle cards are static paint inside the stage's layer.
        active && "node-glow gpu-layer",
      )}
      style={{
        left: `${node.x}%`,
        top: `${node.y}%`,
        borderColor: active
          ? `color-mix(in oklab, ${tone} 75%, transparent)`
          : `color-mix(in oklab, ${tone} 26%, transparent)`,
        background: active
          ? `color-mix(in oklab, ${tone} 14%, var(--color-surface))`
          : `color-mix(in oklab, ${tone} 5%, var(--color-surface))`,
        // The glow breathes on the card's ::after layer (opacity only); the text stays at full strength.
        ...(active ? ({ "--node-tone": tone } as CSSProperties) : {}),
      }}
    >
      <div className={cn("flex items-center gap-1.5", node.side === "right" && "flex-row-reverse")}>
        <Icon className={cn("shrink-0", large ? "size-3.5" : "size-3")} style={{ color: tone }} />
        <span
          className={cn(
            "label-xs min-w-0 flex-1 truncate",
            large ? "text-[0.75rem]" : "text-[0.75rem]",
            node.side === "right" && "text-right",
          )}
          style={{ color: tone }}
        >
          {node.label}
        </span>
        {active ? (
          <span
            className="size-1.5 shrink-0 rounded-full pulse-dot"
            style={{ background: tone, color: tone }}
          />
        ) : null}
      </div>

      {/* One-line live summary: what this component is doing right now. */}
      <p
        className={cn(
          // A summary such as "9 installed · 6 routed" is longer than the compact card is wide: it wraps to a second
          // line instead of ending in "6 r…". The full text stays in the tooltip.
          // One line on a dense compact card, and on a large card that shows readout lines (chat-level.ts LARGE_CARD).
          dense || (large && maxDetails > 0)
            ? "line-clamp-1 break-words font-mono leading-tight"
            : "line-clamp-2 break-words font-mono leading-tight",
          large ? "text-[0.75rem]" : "text-[0.75rem]",
          active ? "text-foreground/85" : "text-muted-foreground",
          node.side === "right" && "text-right",
        )}
        title={active ? node.action : node.status}
      >
        {(active ? node.action : node.status) ?? node.status}
      </p>

      {/* Real per-component readouts — Auto Mode stage only, so Manual mode
          keeps its exact compact layout. */}
      {large && details.length ? (
        <div
          className={cn(
            "mt-1 space-y-0.5 border-t border-border/50 pt-1",
            node.side === "right" && "text-right",
          )}
        >
          {details.map((d) => (
            <p
              key={d.k}
              className="flex items-baseline gap-1.5 truncate font-mono text-[0.75rem] leading-tight"
              style={node.side === "right" ? { flexDirection: "row-reverse" } : undefined}
              title={`${d.k}: ${d.v}`}
            >
              <span className="shrink-0 text-muted-foreground/70">{d.k}</span>
              <span className="min-w-0 flex-1 truncate text-foreground/85">{d.v}</span>
            </p>
          ))}
        </div>
      ) : null}

      {large && typeof node.progress === "number" ? (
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

      {large ? (
        <div
          className={cn(
            "mt-1 flex items-center gap-1 font-mono text-[0.75rem] uppercase tracking-wider",
            node.side === "right" && "flex-row-reverse",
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
});

export type WireNode = Pick<LiveComponent, "id" | "side" | "x" | "y" | "active" | "tone">;

/**
 * The electric wires: static traces in one SVG, and the current on top as HTML pieces that move with transforms
 * only. Every wire carries a quiet standby current while the core is connected; an active component's wire carries
 * the bright one. The pieces are measured once per stage size, not per frame.
 */
const sameWires = (a: readonly WireNode[], b: readonly WireNode[]) =>
  a.length === b.length &&
  a.every((n, i) => {
    const m = b[i];
    return (
      !!m &&
      n.id === m.id &&
      n.side === m.side &&
      n.x === m.x &&
      n.y === m.y &&
      n.active === m.active &&
      n.tone === m.tone
    );
  });

export const CircuitWires = memo(
  function CircuitWires({
    nodes,
    width,
    height,
    live,
  }: {
    nodes: readonly WireNode[];
    width: number;
    height: number;
    live: boolean;
  }) {
    const wires = wireSegments(nodes, width, height);
    return (
      <>
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 size-full"
          aria-hidden="true"
        >
          {nodes.map((c) => (
            <path
              key={c.id}
              d={`M ${c.side === "left" ? c.x + 5 : c.x - 5} ${c.y} H ${c.side === "left" ? 34 : 66} L 50 50`}
              fill="none"
              stroke={live || c.active ? c.tone : "var(--color-muted-foreground)"}
              strokeOpacity={c.active ? 0.45 : 0.18}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div className="circuit-current pointer-events-none absolute inset-0" aria-hidden="true">
          {wires.map((wire, i) => {
            const node = nodes[i] as WireNode;
            return wire.segments.map((seg) => (
              <span
                key={seg.key}
                className="wire-seg"
                style={
                  {
                    left: seg.left,
                    top: seg.top,
                    width: seg.length,
                    transform: `rotate(${seg.angle}deg)`,
                    "--wire-tone": node.tone,
                  } as CSSProperties
                }
              >
                {live ? (
                  <span
                    className="wire-current circuit-flow"
                    style={{ backgroundPosition: `${-seg.phase}px 50%` }}
                  />
                ) : null}
                {node.active ? (
                  <span
                    className="wire-current wire-current-live circuit-live"
                    style={{ backgroundPosition: `${-seg.phase}px 50%` }}
                  />
                ) : null}
              </span>
            ));
          })}
        </div>
      </>
    );
  },
  // Only a wire's own fields re-render the layer: a card's text or progress changing does not.
  (a, b) =>
    a.width === b.width &&
    a.height === b.height &&
    a.live === b.live &&
    sameWires(a.nodes, b.nodes),
);

/** ACTION and EMOTION under the mark: their own small render, so a line change never touches the graph. */
const CircuitCaption = memo(function CircuitCaption({
  big,
  action,
  emotion,
  step,
}: {
  big: boolean;
  action: string;
  emotion: string;
  step: string;
}) {
  return (
    // Just under the scaled logo's tracery, whatever the orb's size (chat-level.ts CAPTION_DROP_OF_ORB).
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
        <span className="text-muted-foreground">ACTION:</span> {action}
        {step}
      </p>
      <p className="truncate font-mono text-[0.75rem] text-magenta">
        <span className="text-muted-foreground">EMOTION:</span> {emotion}
      </p>
    </div>
  );
});

/**
 * `large` only changes presentation (bigger boxes, wider spread, bigger rings
 * and mark) for the Auto Mode stage. The data, wiring and animations stay
 * identical, and Manual mode renders exactly as before.
 *
 * `fit` (Manual chat level 2, Expanded) scales the compact graphic down as one
 * piece when its stage is shorter than the graphic needs, so boxes and the
 * mark never touch. At full size it lays out exactly like Compact.
 *
 * The Auto Mode stage (`large`) fits itself: readout lines hide first, and
 * only when a box with no readout lines still cannot fit does the whole
 * graphic scale down as one piece. When that scale would make the text
 * unreadable (captions or diagnostics open on a short window), the stage uses
 * the compact presentation instead, which fits larger (circuitLayoutFor).
 */
type NeuralCircuitProps = {
  large?: boolean;
  fit?: boolean;
  onSelectNode?: (node: LiveComponent) => void;
};

type StageSize = { w: number; h: number; vh: number; rem: number };

/** Placed Auto cards by id: a card keeps its object while its source card and slot are unchanged. */
const placedCards = new Map<ComponentId, { src: LiveComponent; node: LiveComponent }>();

export const NeuralCircuit = memo(function NeuralCircuit({
  large = false,
  fit = false,
  onSelectNode,
}: NeuralCircuitProps) {
  const liveRaw = useFridayLive();
  // The mark, its rings and the standby current move only while the core answers; before the first answer it is not
  // called down. Offline everything stands still, so the HUD never shows activity that is not there.
  const kernel = useKernelStatus();
  const kernelLive = useKernelLive();
  const coreLive = kernel.connected || kernelLive.at === null;
  const [heldLines, setHeldLines] = useState(large ? 0 : 3);
  useEffect(() => {
    if (voiceDebugOn()) noteVoiceFrame();
    else resetVoiceRenderRate();
  });
  useEffect(() => {
    if (!voiceDebugOn()) return;
    return onVisibleFrame((now) => noteDisplayFrame(now));
  }, []);
  // Auto Mode slots are height-bound: measure the stage once (and on resize)
  // and show only as many readout lines as fit without boxes ever touching.
  // Whole pixels only, and an unchanged size is no update, so a panel that
  // animates its height does not re-render the graph on every frame.
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<StageSize>({ w: 0, h: 0, vh: 0, rem: 16 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // The first size lays the graph out at once; a size that keeps changing (the caption box animating its height)
    // lays it out once, after it has settled, instead of on every frame of the transition.
    const settled = createSettledSize<StageSize>(
      (next) =>
        setStage((prev) =>
          prev.w === next.w && prev.h === next.h && prev.vh === next.vh && prev.rem === next.rem
            ? prev
            : next,
        ),
      { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as number) },
    );
    const ro = new ResizeObserver(([entry]) => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      settled.push({
        w: Math.round(entry?.contentRect.width ?? 0),
        h: Math.round(entry?.contentRect.height ?? 0),
        vh: typeof window === "undefined" ? 0 : window.innerHeight,
        rem: Number.isFinite(rem) && rem > 0 ? rem : 16,
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      settled.stop();
    };
  }, []);
  const { w: stageW, h: stageH, vh: viewportH, rem } = stage;
  // Seven measured cards per column (chat-level.ts LARGE_CARD): as many readout lines as fit without two cards or a
  // card and the stage edge ever touching.
  const maxDetails = circuitReadoutLines(stageH, large, heldLines, rem);
  // Auto Mode hides readout lines first; only when a bare box still cannot
  // fit does the whole graphic scale down. Manual scales only when asked.
  const fitted = large
    ? maxDetails === 0
      ? largeCircuitFitScale(stageW, stageH, viewportH, rem)
      : 1
    : fit
      ? compactFit(stageW, stageH, viewportH, rem).scale
      : 1;
  const {
    large: big,
    scale,
    dense,
  } = circuitLayoutFor(large, fitted, stageW, stageH, viewportH, rem, fit);
  if (maxDetails !== heldLines) setHeldLines(maxDetails);
  // The unscaled graphic's size in px: the stage divided by the scale, or the
  // design size before the first measurement.
  const design = big
    ? largeCircuitDesignSize(viewportH, rem)
    : circuitDesignSize(viewportH, dense, rem);
  const frameW = stageW > 0 ? Math.round(stageW / scale) : design.width;
  const frameH = stageH > 0 ? Math.round(stageH / scale) : design.height;
  // Rows (percent of the graphic's height) for the evenly spread columns: the large cards, and the compact ones when the
  // graph is fitted (Expanded, or Auto's compact fallback). Compact chat keeps its fixed staggered rows.
  // Before the first measurement a fitted compact graph draws exactly like Compact.
  const spread = big || ((fit || large) && stageH > 0);
  const rowsKey = big
    ? largeCardRows(frameH, maxDetails, rem).join(",")
    : spread
      ? compactCardRows(frameH, dense, rem).join(",")
      : "";
  // Auto Mode boxes are much taller (they carry real readouts), so they are
  // laid out as two fixed-slot columns: evenly spaced, never overlapping. A
  // placed card keeps its object while its source card and slot are unchanged.
  const components = useMemo(() => {
    if (!rowsKey) return liveRaw.components;
    const bySide = { left: [] as LiveComponent[], right: [] as LiveComponent[] };
    for (const c of [...liveRaw.components].sort((a, b) => a.y - b.y)) bySide[c.side].push(c);
    const slot = new Map<ComponentId, { x: number; y: number }>();
    const rows = rowsKey.split(",").map(Number);
    const place = (list: LiveComponent[], x: number) =>
      list.forEach((c, i) =>
        slot.set(c.id, {
          x,
          y:
            list.length === rows.length
              ? (rows[i] as number)
              : list.length > 1
                ? (rows[0] as number) + (i * (100 - 2 * (rows[0] as number))) / (list.length - 1)
                : 50,
        }),
      );
    place(bySide.left, 12);
    place(bySide.right, 88);
    return liveRaw.components.map((c) => {
      const row = slot.get(c.id);
      // Large cards sit in straight columns; compact ones keep their staggered x.
      const at = row ? { x: big ? row.x : c.x, y: row.y } : { x: c.x, y: c.y };
      const held = placedCards.get(c.id);
      if (held && held.src === c && held.node.x === at.x && held.node.y === at.y) return held.node;
      const node = { ...c, x: at.x, y: at.y };
      placedCards.set(c.id, { src: c, node });
      return node;
    });
  }, [big, rowsKey, liveRaw.components]);
  const anyActive = components.some((c) => c.active);
  const graphic = (
    <>
      {/* Neon circuit wires: a quiet standby current on every wire while the
          core is connected, the bright current only where the current run is
          genuinely working. */}
      <CircuitWires nodes={components} width={frameW} height={frameH} live={coreLive} />

      {/* Component boxes hugging both sides of the mark */}
      <div className="pointer-events-none absolute inset-0">
        {components.map((c) => (
          <ComponentBox
            key={c.id}
            node={c}
            large={big}
            dense={dense}
            maxDetails={maxDetails}
            {...(onSelectNode ? { onSelect: onSelectNode } : {})}
          />
        ))}
      </div>

      {/* The FRIDAY mark: a square orb at any window height, the logo centred in it */}
      <div className="pointer-events-none relative grid size-full place-items-center">
        <div
          className="relative grid place-items-center"
          style={{ "--hud-orb": big ? ORB_BOX_CSS.large : ORB_BOX_CSS.compact } as CSSProperties}
        >
          {/* The core glow: round at any stage shape (a stretched SVG drew it as an ellipse). */}
          <span
            className={cn(
              "absolute aspect-square rounded-full",
              big ? "w-[600px] max-w-[52vh]" : "w-[420px] max-w-[38vh]",
            )}
            style={{
              background:
                "radial-gradient(closest-side, color-mix(in oklab, var(--color-primary) 30%, transparent), transparent)",
            }}
          />
          <span
            className={cn(
              "absolute aspect-square rounded-full border border-primary/15 gpu-layer",
              coreLive && "orb-spin-slow",
              big ? "w-[600px] max-w-[52vh]" : "w-[420px] max-w-[38vh]",
            )}
          />
          <span
            className={cn(
              "absolute aspect-square rounded-full border border-accent/20 gpu-layer",
              coreLive && "orb-spin-rev",
              big ? "w-[470px] max-w-[41vh]" : "w-[330px] max-w-[30vh]",
            )}
          />
          <span
            className={cn(
              "absolute aspect-square rounded-full border border-magenta/20 gpu-layer",
              coreLive && "orb-spin-slow",
              big ? "w-[340px] max-w-[30vh]" : "w-[240px] max-w-[22vh]",
            )}
          />
          {/* The logo's ring fills HUD_RING_OF_ORB of the orb box, the box is the accent ring (chat-level.ts). */}
          <FridayOrb size="var(--hud-orb)" live={coreLive} logoScale={HUD_LOGO_SCALE} />

          {/* REAL action + emotion, directly under the logo */}
          <CircuitCaption
            big={big}
            action={liveRaw.action}
            emotion={liveRaw.emotion}
            step={
              anyActive && liveRaw.stageCount
                ? ` · ${liveRaw.stageIndex + 1}/${liveRaw.stageCount}`
                : ""
            }
          />
        </div>
      </div>
    </>
  );

  return (
    <div
      ref={stageRef}
      className={cn(
        "neural-circuit relative isolate size-full overflow-hidden rounded-lg",
        !large && "neural-circuit-compact",
      )}
    >
      <span className="panel-grid pointer-events-none absolute inset-0 opacity-[0.12]" />
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={
          scale < 1
            ? {
                width: frameW,
                height: frameH,
                transform: `scale(${scale})`,
              }
            : { width: "100%", height: "100%" }
        }
      >
        {graphic}
      </div>

      {/* Manual mode keeps the corner badge. Auto Mode parks the same badge
          on the HUD row so it cannot sit on the Verification box. */}
      {large ? null : (
        <span
          className={cn(
            "absolute right-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[0.75rem]",
            anyActive
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-primary/25 bg-primary/8 text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              anyActive ? "bg-accent pulse-dot" : "bg-muted-foreground",
            )}
          />
          {anyActive ? "WORKING" : "IDLE"}
        </span>
      )}
    </div>
  );
});
