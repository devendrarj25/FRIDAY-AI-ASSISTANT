import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { useKeepLoaded } from "@/lib/friday/capability-runtime";
import { desktopApi, type CoreStatus } from "@/lib/friday/desktop";
import { modelCatalog } from "@/lib/friday/model-catalog";
import { costChip, placeChip } from "@/lib/friday/model-chips";
import {
  EARS_VOICES_LINE,
  ENGINE_CHOICE_LINE,
  INSTALLED_KINDS,
  installedCounts,
  installedModels,
  inventoryPhase,
  planInstalledMenu,
  planInstalledPrimary,
  type InstalledKind,
} from "@/lib/friday/models-local";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { ModelChipPill } from "../ModelChipPill";
import { ModelRow, ModelRowList } from "../ModelRow";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";
import { pinChatModel } from "../chat/chat-actions";
import { refreshLoaded } from "./local-actions";
import { toRowMenu, toRowPrimary } from "./local-menu";
import { useLocalRows } from "./use-local-rows";
import { VOICE_IDS } from "./voice-ids";

/**
 * FRIDAY Core is the local brain engine that is off until the owner turns it on. It is not a catalogue model, so it is a
 * read-only row here with its real state and the way to its switch in Engines.
 */
function CoreRow() {
  const jump = useModelsJump();
  const desktop = desktopApi() !== null;
  const [core, setCore] = useState<CoreStatus | null>(null);
  useLivePoll(
    "models.local.core-status",
    async () => {
      const read = desktopApi()?.brainCoreStatus;
      if (read) setCore(await read());
    },
    15_000,
    desktop,
  );
  const state = core?.running
    ? core.ready
      ? "Running"
      : "Starting"
    : core?.installed
      ? "Installed, off"
      : "Off by default";
  return (
    <li
      data-core-row=""
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-2 py-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="truncate font-medium">{core?.fridayName || "FRIDAY Core"}</span>
        <span className="text-meta-sm text-muted-foreground">Built in</span>
        <ModelChipPill chip={placeChip("local")} />
        <ModelChipPill chip={costChip({ access: "local" })} />
        <span className="text-meta text-muted-foreground" role="status">
          {state}
        </span>
      </div>
      <Button
        size="sm"
        variant="link"
        className="h-auto p-0"
        onClick={() => jump({ section: "local", open: "engines" })}
      >
        Open Engines
      </Button>
    </li>
  );
}

/**
 * Block "installed" (Local): what is on this PC, the one place that manages it. Every row is the shared ModelRow:
 * Load or Update as the primary button, and Test, Details, Load or Unload, Keep loaded, Benchmark, Official source, Hide and
 * Delete in More. Ears, voices and the speech helpers are in the Voice tab; picking the chat model is the Chat tab's job.
 */
export function InstalledModels() {
  const { state, statuses } = useModelsPage();
  const jump = useModelsJump();
  const keep = useKeepLoaded();
  const tools = useLocalRows();
  const [kind, setKind] = useState<InstalledKind>("all");
  const [query, setQuery] = useState("");
  const phase = inventoryPhase({
    bridge: state.bridge === "desktop" ? "desktop" : "simulated",
    lastScanAt: state.lastScanAt,
    log: state.log,
  });

  // The catalogue plus the models on this PC it does not list: his own, and the ones found online.
  const catalog = useMemo(() => [...modelCatalog, ...state.ownSpecs], [state.ownSpecs]);
  const kindCounts = useMemo(
    () => installedCounts(catalog, state.installed, VOICE_IDS),
    [catalog, state.installed],
  );
  const rows = useMemo(
    () =>
      installedModels(catalog, {
        installed: state.installed,
        voiceIds: VOICE_IDS,
        kind,
        query,
      }),
    [catalog, state.installed, kind, query],
  );
  const updates = useMemo(
    () =>
      installedModels(catalog, {
        installed: state.installed,
        voiceIds: VOICE_IDS,
        kind: "all",
        query: "",
      }).filter((spec) => statuses.get(spec.id) === "Update available").length,
    [catalog, state.installed, statuses],
  );

  // Update all counts the ears and voices too, so the two numbers are told apart here.
  const speechUpdates =
    [...statuses.values()].filter((status) => status === "Update available").length - updates;

  const body =
    phase.phase === "loading" && kindCounts.all === 0 ? (
      <LoadingState label="Reading your models..." rows={3} />
    ) : phase.phase === "error" && kindCounts.all === 0 ? (
      <ErrorState
        title="The installed models could not be read"
        error={phase.error}
        onRetry={refreshLoaded}
      />
    ) : kindCounts.all === 0 ? (
      <EmptyState
        title="Nothing installed yet."
        hint="Recommended for this PC is one click away."
        action={
          <Button size="sm" onClick={() => jump({ section: "local", open: "get" })}>
            Get models
          </Button>
        }
      />
    ) : rows.length === 0 ? (
      <EmptyState
        title="No installed model matches."
        hint="Clear the search or pick All to see the rest."
      />
    ) : (
      <ModelRowList label="Installed models">
        {rows.map((spec) => {
          const row = tools.installedRow(spec);
          const plan = tools.installedPlan(spec);
          const reg = tools.registryFor(spec);
          const handlers = {
            prefsId: reg?.id ?? spec.id,
            hidden: plan.hidden,
            toggleKeep: () => keep.toggle(spec.id),
            served: plan.served ?? null,
            ...(reg ? { use: () => pinChatModel(reg.id, row.name) } : {}),
          };
          return (
            <ModelRow
              key={spec.id}
              row={plan.hidden ? { ...row, words: [...row.words, "Hidden"] } : row}
              primary={toRowPrimary(planInstalledPrimary(plan), spec, handlers)}
              menu={toRowMenu(planInstalledMenu(plan), spec, handlers)}
            />
          );
        })}
        <CoreRow />
      </ModelRowList>
    );

  return (
    <HudPanel
      title="Installed models"
      hint={`${kindCounts.all} on this PC`}
      actions={
        <div className="relative min-w-[12rem] max-w-sm flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search models…"
            aria-label="Search installed models"
            className="h-8 pl-8 text-sm"
          />
        </div>
      }
      bodyClassName="@container space-y-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-meta text-muted-foreground">Kind</span>
        <FilterTabs
          tabs={INSTALLED_KINDS.map((item) => ({
            key: item.key,
            label: kindCounts[item.key] ? `${item.label} ${kindCounts[item.key]}` : item.label,
          }))}
          value={kind}
          onChange={(key) => setKind(key as InstalledKind)}
        />
        <span className="text-meta text-muted-foreground">
          {EARS_VOICES_LINE}{" "}
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0"
            onClick={() => jump({ section: "voice" })}
          >
            Open Voice
          </Button>
        </span>
      </div>
      {updates > 0 ? (
        <p
          role="status"
          data-update-note=""
          className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground"
        >
          <StatusPill label="Update available" tone="warning" />
          {updates} {updates === 1 ? "update is" : "updates are"} available here
          {speechUpdates > 0 ? `, and ${speechUpdates} for ears and voices` : ""}. Press Update on a
          row, or Update all in the page header.
        </p>
      ) : null}
      {body}
      <p className="text-meta-sm text-muted-foreground">
        {ENGINE_CHOICE_LINE}{" "}
        <Button
          size="sm"
          variant="link"
          className="h-auto p-0"
          onClick={() => jump({ section: "chat" })}
        >
          Open Chat
        </Button>
      </p>
    </HudPanel>
  );
}
