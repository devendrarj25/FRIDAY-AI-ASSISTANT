/**
 * Plugins: small helpers that react to what happens on this PC. The page is the shared capability page; what stands here
 * is what only plugins have: the events they hear, the notes they write, and what they ask the owner for.
 */
import { createFileRoute } from "@tanstack/react-router";
import { Boxes, Loader2, Plug, RadioTower, RefreshCw, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import { wordsOf, type CapabilityConfig } from "@/components/friday/capability/capability-config";
import { PackSettingsFields } from "@/components/friday/capability/PackSettingsFields";
import { RunButtons } from "@/components/friday/CapabilityRunControls";
import { EventsPanel } from "@/components/friday/plugins/EventsPanel";
import { NotesPanel } from "@/components/friday/plugins/NotesPanel";
import { PacksPanel } from "@/components/friday/plugins/PacksPanel";
import { PluginHearsCell } from "@/components/friday/plugins/PluginHearsCell";
import { PluginOverview } from "@/components/friday/plugins/PluginOverview";
import { PluginTestBox } from "@/components/friday/plugins/PluginTestBox";
import { eventWords, pluginMayDo } from "@/components/friday/plugins/plugin-model";
import { settlePlugins } from "@/components/friday/plugins/plugin-settle";
import { usePluginsLive, type PluginsLive } from "@/components/friday/plugins/use-plugins-live";
import { PLUGINS_ADDRESS } from "@/lib/friday/plugins-sections";

const config: CapabilityConfig<PluginsLive> = {
  kind: "plugins",
  words: wordsOf("plugin"),
  icon: Plug,
  title: "Plugins",
  subtitle: "Small helpers that react to what happens and tell you when it matters",
  listTitle: "All Plugins",
  address: PLUGINS_ADDRESS,
  pinnedField: "pluginsPinned",
  searchPlaceholder: "Search plugins or events…",
  desktopHint: "Open FRIDAY on your PC to see, switch on and add plugins.",
  // The switch of a shipped plugin asks in main, in plain words, for exactly what the plugin wants.
  mainAsks: (row) => row.origin === "app",
  examples: [
    "Tell me when a download is finished and what it is",
    "Jab main wapas aaun to batao kya hua",
    "Remind me to rest after an hour of work",
  ],
  add: {
    drop: "Drop a zip, a plugin folder or a plugin.json here",
    shape: "A plugin is a folder with plugin.json and its code (index.cjs).",
    rule: "A plugin that only reads turns on after its test. One that changes things, or wants to see something private, waits for your yes.",
    gitExample: "https://github.com/owner/plugins-repo",
    samples: ["js"],
  },
  useExtra: usePluginsLive,
  header: ({ supported, extra }) => (
    <Button
      size="sm"
      variant="outline"
      disabled={!supported || extra.checking}
      title="Ask the source of every plugin you added for a newer version"
      onClick={() => extra.checkUpdates()}
    >
      {extra.checking ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <RefreshCw className="size-4" />
      )}
      Check updates
    </Button>
  ),
  tiles: (tiles, { extra, section, setSection }) => {
    const look = extra.notes?.filter((note) => note.level === "warn").length ?? 0;
    return [
      ...tiles,
      {
        key: "notes",
        label: "Notes",
        value: extra.notes ? extra.notes.length : null,
        state: look ? `${look} to look at` : "nothing to look at",
        tone: look ? "warning" : "muted",
        on: section === "notes",
        does: "Open Notes and cards",
        onPress: () => setSection("notes"),
      },
    ];
  },
  settle: settlePlugins,
  actionWords: (action, page) => eventWords(page.extra.facts, action),
  selects: [
    {
      key: "event",
      label: "Hears",
      options: (_rows, page) => [
        { key: "all", label: "Any event" },
        ...[...new Set(page.rows.flatMap((row) => page.itemOf(row.id)?.hooks ?? []))]
          .map((hook) => ({
            key: hook,
            label: eventWords(page.extra.facts, hook),
          }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      ],
      match: (row, hook, page) => Boolean(page.itemOf(row.id)?.hooks?.includes(hook)),
    },
  ],
  columns: [
    {
      title: "Reacts to",
      cell: (row, page) => (
        <PluginHearsCell
          plugin={page.extra.plugins?.get(row.id)}
          hooks={page.itemOf(row.id)?.hooks ?? []}
          facts={page.extra.facts}
        />
      ),
    },
  ],
  test: (page, row) => <PluginTestBox key={row?.id ?? "pick"} page={page} row={row} />,
  details: {
    overview: (row, page) => <PluginOverview row={row} page={page} />,
    mayDo: (row, page) => {
      const plugin = page.extra.plugins?.get(row.id);
      return plugin && pluginMayDo(plugin);
    },
    settings: (row, page) =>
      page.extra.settingsOf === row.id ? (
        <PackSettingsFields key={row.id} id={row.id} name={row.name} />
      ) : null,
    actions: (row) =>
      row.actions.some((action) => action.enabled) ? (
        <RunButtons id={row.id} name={row.name} />
      ) : null,
  },
  sections: {
    packs: { icon: Boxes, render: (page) => <PacksPanel page={page} /> },
    notes: {
      icon: StickyNote,
      badge: ({ extra }) => {
        const look = extra.notes?.filter((note) => note.level === "warn").length ?? 0;
        return {
          ...(extra.notes ? { count: extra.notes.length } : {}),
          ...(look ? { warning: `${look} to look at` } : {}),
        };
      },
      render: (page) => <NotesPanel page={page} />,
    },
    events: { icon: RadioTower, render: (page) => <EventsPanel page={page} /> },
  },
};

export const Route = createFileRoute("/plugins")({
  head: () => ({
    meta: [
      { title: "Plugins — FRIDAY Console" },
      {
        name: "description",
        content:
          "Small local helpers that react to events on this PC: their notes, what they hear, what they may do, and how to add one.",
      },
      { property: "og:title", content: "Plugins — FRIDAY Console" },
      {
        property: "og:description",
        content: "Local plugins with their notes, events and permissions.",
      },
    ],
  }),
  validateSearch: PLUGINS_ADDRESS.parse,
  component: () => <CapabilityPage config={config} />,
});
