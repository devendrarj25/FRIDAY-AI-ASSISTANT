/**
 * Events and permissions: every event FRIDAY tells plugins about, who hears it and the switch it waits for; and every
 * permission a plugin can ask for, who asks and whether the owner allowed it.
 */
import { useState, type ReactNode } from "react";
import { KeyRound, RadioTower } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
  ToggleRow,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { Page } from "@/components/friday/capability/capability-config";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { TIER_TONE } from "@/components/friday/tools/tool-model";
import { senseSwitch } from "@/lib/friday/senses";
import { PluginChips } from "./Chips";
import { eventRows, permissionRows } from "./plugin-model";
import type { EventsPart, PluginsLive } from "./use-plugins-live";

/** Plugins that ask for a yes shown before "Show all". */
const FIRST_YES = 10;

function Row({ children }: { children: ReactNode }) {
  return (
    <li className="grid gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      {children}
    </li>
  );
}

export function EventsPanel({ page }: { page: Page<PluginsLive> }) {
  const [filter, setFilter] = useState("heard");
  const [everyYes, setEveryYes] = useState(false);
  const live = page.extra;
  const { facts, plugins, list, toggles, eventsPart: part } = live;

  if (!page.supported)
    return (
      <HudPanel title="Events and permissions" icon={RadioTower}>
        <EmptyState
          icon={RadioTower}
          title="Plugins hear events in the desktop app"
          hint="Open FRIDAY on your PC to see what each one hears and may do."
        />
      </HudPanel>
    );
  if (live.error && !facts)
    return (
      <HudPanel title="Events and permissions" icon={RadioTower}>
        <ErrorState
          title="The events could not be read"
          error={live.error}
          onRetry={() => void live.load()}
        />
      </HudPanel>
    );
  if (!facts || !plugins)
    return (
      <HudPanel title="Events and permissions" icon={RadioTower}>
        <LoadingState label="Reading what plugins hear…" rows={4} />
      </HudPanel>
    );

  const events = eventRows(facts, list, toggles);
  const heard = events.filter((row) => row.hearers.length);
  const switched = events.filter((row) => row.sense);
  const shown = filter === "heard" ? heard : filter === "switch" ? switched : events;
  const permissions = permissionRows(facts, list);
  // What still waits comes first, the ones that are on before the ones that are off.
  const weight = (plugin: (typeof list)[number]) =>
    (plugin.needsGrant ? 0 : 2) + (plugin.enabled ? 0 : 1);
  const asking = list
    .filter((plugin) => plugin.needsGrant || plugin.granted)
    .sort((a, b) => weight(a) - weight(b));
  const shownAsking = everyYes ? asking : asking.slice(0, FIRST_YES);

  return (
    <div className="space-y-3">
      <FilterTabs
        label="Events and permissions"
        value={part}
        onChange={(key) => live.showEvents(key as EventsPart)}
        tabs={[
          { key: "yes", label: `Your yes (${asking.length})` },
          { key: "events", label: `Events (${events.length})` },
          { key: "permissions", label: `Permissions (${permissions.length})` },
        ]}
      />
      {part === "yes" ? (
        <HudPanel
          title="Your yes"
          icon={KeyRound}
          hint={`${asking.length} ${asking.length === 1 ? "plugin asks" : "plugins ask"} for something only you can allow`}
        >
          {asking.length ? (
            <>
              <ul className="divide-y divide-border/60">
                {shownAsking.map((plugin) => {
                  const busy = live.working(`grant:${plugin.id}`);
                  return (
                    <li
                      key={plugin.id}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                          {plugin.name}
                          <StatusPill
                            label={plugin.granted ? "allowed" : "not allowed"}
                            tone={plugin.granted ? "accent" : "muted"}
                          />
                        </p>
                        <p className="text-note text-muted-foreground">
                          {[
                            ...(plugin.permissionInfo ?? [])
                              .filter((entry) => entry.risk !== "safe" || entry.private)
                              .map((entry) => entry.label),
                            ...(plugin.uses?.length
                              ? [`${plugin.uses.length} of FRIDAY's tools`]
                              : []),
                          ].join(", ")}
                        </p>
                      </div>
                      <span className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          className={SMALL_BUTTON}
                          aria-label={`Details: ${plugin.name}`}
                          onClick={() => page.openItem(plugin.id)}
                        >
                          Details
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className={SMALL_BUTTON}
                          disabled={busy}
                          aria-label={`${plugin.granted ? "Take back your yes to" : "Allow"} ${plugin.name}`}
                          onClick={() => live.allow(plugin.id, !plugin.granted)}
                        >
                          {plugin.granted ? "Take it back" : "Allow…"}
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {asking.length > shownAsking.length ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  onClick={() => setEveryYes(true)}
                >
                  Show all {asking.length}
                </Button>
              ) : null}
            </>
          ) : (
            <EmptyState
              icon={KeyRound}
              title="Nothing to allow"
              hint="No plugin here asks for more than its own notes and FRIDAY's safe events."
            />
          )}
        </HudPanel>
      ) : null}

      {part === "events" ? (
        <HudPanel
          title="Events"
          icon={RadioTower}
          hint="what plugins hear, and the switch that lets them"
          actions={
            <FilterTabs
              label="Which events"
              value={filter}
              onChange={setFilter}
              tabs={[
                { key: "heard", label: `Heard (${heard.length})` },
                { key: "switch", label: `Needs a switch (${switched.length})` },
                { key: "all", label: `All (${events.length})` },
              ]}
            />
          }
        >
          {shown.length ? (
            <ul className="divide-y divide-border/60">
              {shown.map((row) => {
                const sense = row.sense ? senseSwitch(row.sense) : null;
                return (
                  <Row key={row.hook}>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm text-foreground">{row.summary}</p>
                      <p className="text-note text-muted-foreground">
                        <span className="font-mono">{row.hook}</span>
                        {row.permission
                          ? ` · needs “${facts.permissions.find((p) => p.name === row.permission)?.label ?? row.permission}”`
                          : ""}
                      </p>
                      <p className="break-words text-note text-muted-foreground">
                        Tells it: {Object.values(row.fields).join(", ")}
                      </p>
                    </div>
                    <div className="min-w-0 space-y-2">
                      <PluginChips
                        plugins={row.hearers}
                        onOpen={(id) => page.openItem(id)}
                        none="No plugin hears this one."
                      />
                      {row.sense ? (
                        <ToggleRow
                          label={`${sense?.label ?? row.sense} switch`}
                          hint={
                            row.switchedOn
                              ? (sense?.hint ?? "")
                              : `Off, so this event is silent. ${sense?.hint ?? ""}`
                          }
                          on={row.switchedOn === true}
                          onToggle={() => live.setSense(row.sense!, row.switchedOn !== true)}
                        />
                      ) : null}
                    </div>
                  </Row>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              icon={RadioTower}
              title="No plugin hears an event yet"
              hint="Add a plugin, or look at All to see what one could hear."
            />
          )}
        </HudPanel>
      ) : null}

      {part === "permissions" ? (
        <HudPanel
          title="Permissions"
          icon={KeyRound}
          hint="what a plugin may ask for, and who does"
        >
          <ul className="divide-y divide-border/60">
            {permissions.map((row) => (
              <Row key={row.name}>
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                    {row.label}
                    <StatusPill label={row.risk} tone={TIER_TONE[row.risk]} />
                    {row.private ? <StatusPill label="private" tone="muted" /> : null}
                  </p>
                  <p className="text-note text-muted-foreground">
                    A plugin with it {row.meaning}.
                    {row.risk !== "safe" || row.private ? " It waits for your yes." : ""}
                  </p>
                </div>
                <PluginChips
                  plugins={row.askers}
                  onOpen={(id) => page.openItem(id)}
                  none="No plugin asks for it."
                />
              </Row>
            ))}
          </ul>
        </HudPanel>
      ) : null}
    </div>
  );
}
