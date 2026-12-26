import { useEffect, useMemo, useRef, useSyncExternalStore, type ComponentType } from "react";
import {
  Activity,
  Brain,
  ChevronRight,
  Ear,
  MemoryStick,
  ShieldCheck,
  Volume2,
  Wallet,
  type LucideProps,
} from "lucide-react";
import { specById } from "@/lib/friday/model-catalog";
import { modeContextFrom, resolveSelection } from "@/lib/friday/model-modes";
import {
  ACTIVITY_TILE_ID,
  STRIP_ORDER,
  activityPopover,
  activityTile,
  brainTile,
  earTile,
  memoryTile,
  paidTile,
  privacyTile,
  voiceTile,
  type StripTile,
  type StripTileId,
  type StripTone,
} from "@/lib/friday/models-strip";
import { voiceCard } from "@/lib/friday/models-voice";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useBilling } from "@/lib/friday/use-billing";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { useVoiceFacts } from "./voice/use-voice-facts";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

const TILE_ICONS: Record<StripTileId, ComponentType<LucideProps>> = {
  brain: Brain,
  ear: Ear,
  voice: Volume2,
  privacy: ShieldCheck,
  paid: Wallet,
  memory: MemoryStick,
  activity: Activity,
};

const DOT: Record<StripTone, string> = {
  primary: "bg-primary shadow-[0_0_8px_var(--color-primary)]",
  accent: "bg-accent shadow-[0_0_8px_var(--color-accent)]",
  warning: "bg-warning shadow-[0_0_8px_var(--color-warning)]",
  magenta: "bg-magenta",
  destructive: "bg-destructive shadow-[0_0_8px_var(--color-destructive)]",
  muted: "bg-muted-foreground",
};

const VALUE_TEXT: Record<StripTone, string> = {
  primary: "text-foreground",
  accent: "text-foreground",
  warning: "text-warning",
  magenta: "text-foreground",
  destructive: "text-destructive",
  muted: "text-foreground",
};

const METER: Record<StripTone, string> = {
  primary: "bg-primary",
  accent: "bg-accent",
  warning: "bg-warning",
  magenta: "bg-magenta",
  destructive: "bg-destructive",
  muted: "bg-muted-foreground",
};

/**
 * The seven tiles, from state the page already holds. Each is derived, never stored: the Brain from the router's own
 * selection preview, the Ear and Voice from the one read of the voice mode status, Privacy from the Private quality
 * target and the voice privacy mode, Paid from the billing record, In memory from the model runtime, Activity from the
 * download jobs. It runs no timer and makes no call that changes anything.
 */
export function useStripTiles(): StripTile[] {
  const { state, registry } = useModelsPage();
  const { billing: bill } = useBilling();
  const prefs = usePreferences();
  const voice = useSharedVoiceStatus();

  // A changed listening, speaking or privacy choice is read again once, never on a timer.
  const voiceKey = `${prefs.voice.earMode}|${prefs.voice.speakerMode}|${prefs.voice.engineMode}`;
  const first = useRef(true);
  const { refresh } = voice;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    refresh();
  }, [voiceKey, refresh]);

  const bridge = state.bridge === "desktop";
  const paidOpen = bill.paidAccess && !bill.killSwitch;
  const resolution = useMemo(
    () =>
      registry.at > 0
        ? resolveSelection(modeContextFrom(registry, { surface: "chat", paidOpen }))
        : null,
    [registry, paidOpen],
  );
  const voiceLead = useMemo(() => {
    if (registry.at === 0 || registry.voiceRoute.follow) return "";
    const own = resolveSelection(modeContextFrom(registry, { surface: "voice", paidOpen }));
    return own.order[0]?.label ?? "no model";
  }, [registry, paidOpen]);
  const voiceInput = {
    phase: voice.state.phase,
    status: voice.state.phase === "ready" ? voice.state.status : null,
    privacyMode: prefs.voice.privacyMode,
  } as const;
  const { facts } = useVoiceFacts();
  const speaking = useMemo(() => voiceCard(facts), [facts]);
  const runtimes = useMemo(() => Object.values(state.runtimes), [state.runtimes]);
  const tiles: Record<StripTileId, StripTile> = {
    brain: brainTile({
      loaded: registry.at > 0,
      bridge,
      resolution,
      routeMode: registry.routeMode,
      models: registry.models,
      voiceLead,
    }),
    ear: earTile(voiceInput),
    voice: voiceTile({
      ...voiceInput,
      now: speaking.engineKey
        ? {
            name: speaking.name,
            place: speaking.chips[0]?.label ?? "This PC",
            ready: !["Blocked", "Not installed"].includes(speaking.chips[1]?.label ?? ""),
          }
        : null,
    }),
    privacy: privacyTile({
      qualityTarget: registry.qualityTarget,
      voicePrivacy: prefs.voice.privacyMode,
    }),
    paid: paidTile({
      paidAccess: bill.paidAccess,
      killSwitch: bill.killSwitch,
      grantScope: bill.grantScope,
      grantUntil: bill.grantUntil,
    }),
    memory: memoryTile({
      bridge,
      runtimes,
      sizeGb: (id) =>
        state.ownSpecs.find((own) => own.id === id)?.sizeGb ?? specById(id)?.sizeGb ?? 0,
      vramTotalGb: state.system.vramGb,
    }),
    activity: activityTile(state.jobs),
  };
  return STRIP_ORDER.map((id) => tiles[id]);
}

/** The accessible name of a tile: what it says, then where a press goes. */
export const tileLabel = (t: StripTile) =>
  `${t.label}: ${t.value}${t.sub ? `, ${t.sub}` : ""}. Open ${t.targetName}`;

function Tile({
  tile,
  expanded,
  onPress,
}: {
  tile: StripTile;
  expanded: boolean;
  onPress: () => void;
}) {
  const Icon = TILE_ICONS[tile.id];
  const isActivity = tile.id === "activity";
  return (
    <button
      type="button"
      id={isActivity ? ACTIVITY_TILE_ID : undefined}
      data-strip-tile={tile.id}
      data-unknown={tile.unknown || undefined}
      aria-label={tileLabel(tile)}
      {...(isActivity ? { "aria-haspopup": "dialog" as const, "aria-expanded": expanded } : {})}
      onClick={onPress}
      className="hud-tile friday-btn flex min-w-[7.5rem] flex-1 shrink-0 flex-col rounded-surface px-3 py-1.5 text-left transition-colors hover:border-primary/45 aria-expanded:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="flex items-center justify-between gap-2 text-primary">
        <span className="label-xs flex items-center gap-1.5">
          <Icon className="size-3.5" aria-hidden="true" />
          {tile.label}
        </span>
        <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        {tile.dot ? (
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT[tile.tone])} />
        ) : null}
        <span
          className={cn(
            "truncate font-display text-sm font-bold",
            VALUE_TEXT[tile.tone],
            tile.unknown && "text-muted-foreground",
          )}
          title={tile.value}
        >
          {tile.value}
        </span>
      </span>
      <span className="truncate text-meta-sm text-muted-foreground" title={tile.sub}>
        {tile.sub}
      </span>
      {tile.meter ? (
        <span aria-hidden="true" className="mt-0.5 block h-1 overflow-hidden rounded-full bg-muted">
          <span
            className={cn("block h-full rounded-full", METER[tile.meter.tone])}
            style={{ width: `${tile.meter.percent}%` }}
          />
        </span>
      ) : null}
    </button>
  );
}

/**
 * "In use now": who answers, who listens, who speaks, privacy, paid access, what is in memory and what is downloading.
 * Read-only: a tile never selects a model or changes a mode, it shows the state and takes you to the block that owns
 * it. In a narrow window the seven tiles stay in one row and scroll sideways, so none is cut or wrapped away.
 */
export function ModelsStrip() {
  const tiles = useStripTiles();
  const jump = useModelsJump();
  const popoverOpen = useSyncExternalStore(
    activityPopover.subscribe,
    activityPopover.getSnapshot,
    () => false,
  );
  return (
    <div
      role="group"
      aria-label="In use now"
      className="flex gap-2 overflow-x-auto"
      data-models-strip=""
    >
      {tiles.map((tile) => (
        <Tile
          key={tile.id}
          tile={tile}
          expanded={tile.id === "activity" && popoverOpen}
          onPress={() => {
            if (tile.id === "activity") activityPopover.toggle();
            else jump(tile.target);
          }}
        />
      ))}
    </div>
  );
}
