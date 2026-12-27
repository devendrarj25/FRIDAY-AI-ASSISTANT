import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChatDock } from "@/components/friday/ChatDock";
import { NeuralCircuit } from "@/components/friday/NeuralCircuit";
import { RoutePending } from "@/components/friday/PageStates";
import {
  DockBox,
  DockPlaceContext,
  FrameContext,
  HudStatusRow,
  partsAt,
  remPx,
  useVoiceWindowLevel,
  type FrameParts,
} from "@/components/friday/main-frame";
import { assistantLive } from "@/lib/friday/assistant-live";
import {
  mainLayout,
  selectionHeldIn,
  useChatLevel,
  type ChatLevel,
  type MainLayout,
  type MainMode,
} from "@/lib/friday/chat-level";
import { afterFirstPaint } from "@/lib/friday/defer-effect";
import { hudLayout } from "@/lib/friday/hud-layout";
import { GLIDE_EASE, GLIDE_MS, motionOff } from "@/lib/friday/hud-motion";
import { stage } from "@/lib/friday/stage";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { ageOf, type LiveComponent } from "@/lib/friday/use-friday-live";
import { cn } from "@/lib/utils";

/**
 * FRIDAY's main window: one live graphic that is always there, and under it the chat (Manual) or the captions (Auto).
 *
 * The graphic belongs to neither mode and to no level, so nothing the owner presses here builds it again: its rings and
 * currents keep their clocks through a mode change and through level 3, where it stands still out of sight. Where the
 * parts stand comes from one rule (chat-level.ts `mainLayout`); how they get there is the glide below.
 */

// The voice screen and everything only it reads (voice session, captions, the pipeline panels) stay out of the first
// screen's parse. The chunk starts loading right after the first frame, in either mode, so the stop control and
// the autonomy dial are almost always there the moment Auto mode is shown; the waiting view is the one every other
// page uses. A failed load is dropped silently and retried by the next mount, with a fresh lazy component.
const loadAutoMode = () =>
  import("@/components/friday/AutoMode").then((m) => ({ default: m.AutoMode }));
let AutoMode = lazy(loadAutoMode);
let autoModeLoad: Promise<unknown> | null = null;

function preloadAutoMode(): void {
  if (autoModeLoad) return;
  autoModeLoad = loadAutoMode().catch(() => {
    autoModeLoad = null;
    AutoMode = lazy(loadAutoMode);
  });
}

/** A card of the graphic was pressed: its facts, in her caption box (Auto) or on the stage over the console (Manual). */
function showNode(node: LiveComponent) {
  const title = `${node.label} · ${node.state}`;
  const items = [
    node.active ? (node.action ?? node.status) : node.status,
    ...node.details.map((detail) => `${detail.k}: ${detail.v}`),
    node.active
      ? "last activity: now"
      : node.activeAt
        ? `last activity: ${ageOf(node.activeAt, Date.now()) ?? "now"}`
        : "",
  ].filter(Boolean);
  if (assistantLive.getSnapshot().mode === "auto") {
    assistantLive.engine()?.show({ kind: "list", title, items });
  } else
    stage.show({
      id: `hud:${node.id}`,
      kind: "text",
      title,
      body: items.join("\n"),
      source: "FRIDAY",
    });
}

type Room = { w: number; h: number; rem: number };
/** Used until the window has been measured (a static render never is). */
const FIRST_ROOM: Room = { w: 1200, h: 760, rem: 16 };
const NO_PARTS: FrameParts = { top: 0, chrome: 0, need: 0 };

type View = { layout: MainLayout; mode: MainMode; level: ChatLevel; gliding: boolean };
type Glide = { dock: [number, number]; status: [number, number] | null; end: View };

const sameLayout = (a: MainLayout, b: MainLayout) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Move from one layout to the next with transforms only. The browser lays the window out once, with the taller of the
 * two boxes; then the box's edge glides on the compositor while the words in it, the composer and the row of numbers
 * stand still or ride along. A box that closes keeps its height and its text until it has arrived. A press in the middle
 * starts from where the edge is now. A dragged window, a held selection and "no motion" go straight to the end.
 */
function useGlide(target: MainLayout, mode: MainMode, level: ChatLevel, room: Room) {
  const [view, setView] = useState<View>({ layout: target, mode, level, gliding: false });
  const shown = useRef(view);
  const lastRoom = useRef(room);
  const plan = useRef<Glide | null>(null);
  const running = useRef<Animation[]>([]);
  const layerRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  const dockOf = () => layerRef.current?.querySelector<HTMLElement>("[data-main-dock]") ?? null;
  const commit = (next: View) => {
    shown.current = next;
    setView(next);
  };

  useLayoutEffect(() => {
    const now = shown.current;
    const resized = lastRoom.current !== room;
    lastRoom.current = room;
    const goal = plan.current?.end ?? now;
    if (goal.mode === mode && goal.level === level && sameLayout(goal.layout, target)) return;
    const hidden = target.parked;
    // Out of sight the graphic keeps the place it had, so coming back lays nothing out again.
    const keep = hidden && !resized && now.mode === mode && now.layout.hud.h > 0;
    const layout = keep ? { ...target, hud: now.layout.hud, status: now.layout.status } : target;
    const end: View = { layout, mode, level, gliding: false };
    const dock = dockOf();
    const layer = layerRef.current;
    const from =
      now.gliding && dock && layer
        ? dock.getBoundingClientRect().top - layer.getBoundingClientRect().top
        : now.layout.dock.y;
    const to = target.dock.y;
    const straight =
      resized ||
      typeof dock?.animate !== "function" ||
      Math.abs(from - to) < 1 ||
      motionOff() ||
      selectionHeldIn(dock as Parameters<typeof selectionHeldIn>[0], window.getSelection());
    if (straight) {
      plan.current = null;
      commit(end);
      return;
    }
    const base = Math.min(now.layout.dock.y, to);
    const closing = to > base;
    plan.current = {
      dock: [from - base, to - base],
      status: hidden ? null : [from - to, 0],
      end,
    };
    commit({
      layout: {
        stage: { h: Math.max(now.layout.stage.h, target.stage.h) },
        // The graphic stays where it is while the box covers it.
        hud: hidden ? now.layout.hud : target.hud,
        status: hidden ? now.layout.status : target.status,
        dock: { y: base, h: room.h - base },
        parked: hidden && now.layout.parked,
      },
      mode,
      level: closing && mode === now.mode ? now.level : level,
      gliding: true,
    });
  }, [target, mode, level, room]);

  // After the layout above is in the page: move, and put the end in place when the edge has arrived.
  useLayoutEffect(() => {
    const old = running.current;
    running.current = [];
    const glide = plan.current;
    const dock = dockOf();
    if (view.gliding && glide && dock) {
      const go = (el: Element, a: number, b: number) =>
        running.current.push(
          el.animate([{ transform: `translateY(${a}px)` }, { transform: `translateY(${b}px)` }], {
            duration: GLIDE_MS,
            easing: GLIDE_EASE,
            fill: "both",
          }),
        );
      const [a, b] = glide.dock;
      go(dock, a, b);
      for (const el of dock.querySelectorAll("[data-glide-hold]")) go(el, -a, -b);
      for (const el of dock.querySelectorAll("[data-glide-text]")) {
        // Words that fill their box stand still while the edge passes over them; a short chat rides under its header.
        const scroller = el.firstElementChild;
        if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) go(el, -a, -b);
      }
      if (statusRef.current && glide.status) go(statusRef.current, ...glide.status);
      const first = running.current[0];
      if (first)
        first.onfinish = () => {
          if (plan.current !== glide) return;
          plan.current = null;
          commit(glide.end);
        };
    }
    for (const animation of old) animation.cancel();
  }, [view]);

  useEffect(
    () => () => {
      for (const animation of running.current) animation.cancel();
    },
    [],
  );

  return { view, layerRef, statusRef };
}

export const MainWindow = memo(function MainWindow() {
  const mode: MainMode = useAssistantSlice((state) => state.mode) === "auto" ? "auto" : "manual";
  const chat = useChatLevel();
  const voice = useVoiceWindowLevel();
  const level = mode === "auto" ? voice : chat;
  const [room, setRoom] = useState<Room>(FIRST_ROOM);
  const [parts, setParts] = useState<FrameParts>(NO_PARTS);

  const target = useMemo(
    () => mainLayout({ mode, level, ...room, ...partsAt(parts, level) }),
    [mode, level, room, parts],
  );
  const { view, layerRef, statusRef } = useGlide(target, mode, level, room);
  // The height the box has when no row in it asks for more: the composer grows within it.
  const base = useRef(0);
  useLayoutEffect(() => {
    base.current = mainLayout({ mode, level, ...room, ...partsAt(parts, level), need: 0 }).dock.h;
  }, [mode, level, room, parts]);

  // Before the first paint, so the graphic never shows at a size it will not keep.
  useLayoutEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight, rem: remPx() };
      if (!next.w || !next.h) return;
      setRoom((prev) =>
        prev.w === next.w && prev.h === next.h && prev.rem === next.rem ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layerRef]);

  useEffect(() => afterFirstPaint(preloadAutoMode), []);

  const report = useCallback((next: Partial<FrameParts>) => {
    setParts((prev) => {
      const merged = { ...prev, ...next };
      return merged.top === prev.top &&
        merged.chrome === prev.chrome &&
        merged.need === prev.need &&
        merged.measuredAt === prev.measuredAt &&
        merged.chromes?.join() === prev.chromes?.join()
        ? prev
        : merged;
    });
  }, []);
  const frame = useMemo(
    () => ({ level: view.level, report, base: () => base.current }),
    [view.level, report],
  );

  const { layout } = view;
  const parked = layout.parked;
  const { w: hudW, h: hudH } = layout.hud;
  const captioned = useMemo(() => hudLayout(hudW, hudH, room.rem).caption, [hudW, hudH, room.rem]);
  return (
    <FrameContext.Provider value={frame}>
      <DockPlaceContext.Provider value={layout.dock}>
        <div
          ref={layerRef}
          data-mode={mode}
          data-level={view.level}
          data-gliding={view.gliding || undefined}
          className="main-layer relative h-full min-h-0"
        >
          {layout.stage.h > 0 ? (
            <div
              aria-hidden="true"
              className={cn(
                "hud-panel absolute inset-x-0 top-0 rounded-lg",
                mode === "manual" && "rounded-b-none border-b-0",
                parked && "voice-glass",
              )}
              style={{ height: layout.stage.h }}
            />
          ) : null}
          <div
            className="hud-viewport absolute select-none overflow-hidden"
            style={{
              left: layout.hud.x,
              top: layout.hud.y,
              width: layout.hud.w,
              height: layout.hud.h,
            }}
            {...(parked ? { "aria-hidden": true, inert: true } : {})}
          >
            <NeuralCircuit parked={parked} onSelectNode={showNode} />
          </div>
          <HudStatusRow
            ref={statusRef}
            y={layout.status.y}
            h={layout.status.h}
            shown={!parked && layout.status.h > 0}
            action={!captioned}
          />
          {mode === "auto" ? (
            <Suspense
              fallback={
                <DockBox>
                  <RoutePending />
                </DockBox>
              }
            >
              <AutoMode />
            </Suspense>
          ) : (
            <ChatDock />
          )}
        </div>
      </DockPlaceContext.Provider>
    </FrameContext.Provider>
  );
});
