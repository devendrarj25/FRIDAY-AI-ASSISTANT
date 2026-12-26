/**
 * Modules. They are small apps, so the page opens on them as tiles, and an open one takes the full width with its form,
 * its report and what it saved. Everything else is the shared capability page: Manage has the switches, the filters and
 * Details. The parts are in components/friday/modules.
 */
import { createFileRoute } from "@tanstack/react-router";
import { AppWindow, Boxes, LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import { wordsOf, type CapabilityConfig } from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { ModuleApps } from "@/components/friday/modules/ModuleApps";
import {
  ModuleCheckTab,
  ModuleDataTab,
  ModuleOverview,
} from "@/components/friday/modules/ModuleDetails";
import { runModuleForTest } from "@/components/friday/modules/module-test";
import {
  useModuleApps,
  type ModuleApps as Apps,
  type ModulesPage,
} from "@/components/friday/modules/use-module-apps";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import {
  MODULES_ADDRESS,
  parseModulesSearch,
  type ModulesLink,
} from "@/lib/friday/modules-sections";

const openButton = (row: CapabilityView, page: ModulesPage) => (
  <Button
    size="sm"
    variant="outline"
    className={SMALL_BUTTON}
    disabled={row.draft}
    aria-label={`Open ${page.extra.nameOf(row.id)}`}
    title="Open it as an app"
    onClick={() => page.extra.openApp(row.id)}
  >
    <AppWindow className="size-3" />
    Open
  </Button>
);

const config: CapabilityConfig<Apps> = {
  kind: "modules",
  words: wordsOf("module"),
  icon: Boxes,
  title: "Modules",
  subtitle:
    "Small apps: give one a file or fill in its form and get a full report (a tool does one action)",
  listTitle: "All Modules",
  address: MODULES_ADDRESS,
  opensOn: "apps",
  pinnedField: "modulesPinned",
  searchPlaceholder: "Search name, category, or summary…",
  desktopHint: "Open FRIDAY on your PC to open, switch on and add modules.",
  examples: [
    "Give it a folder of invoices and get a table with totals by month",
    "Track my reading: add a book, see a list and a chart by month",
  ],
  add: {
    drop: "Drop a zip, a module folder or a manifest.json here",
    shape:
      "A module is a folder with manifest.json (its form and its views) and its code, main.py or index.cjs.",
    rule: "After its test a module that only reads turns on. One that writes files, and every Python module, waits for your switch.",
    gitExample: "https://github.com/owner/modules-repo",
    samples: ["js", "python"],
  },
  useExtra: useModuleApps,
  tiles: (tiles) => tiles.map((tile) => (tile.key === "on" ? { ...tile, state: "ready" } : tile)),
  rowActions: openButton,
  details: {
    overview: (row, page) => <ModuleOverview row={row} page={page} />,
    actions: openButton,
    tabs: [
      { key: "test", render: (row, page) => <ModuleCheckTab row={row} page={page} /> },
      { key: "data", render: (row, page) => <ModuleDataTab key={row.id} row={row} page={page} /> },
    ],
  },
  sections: {
    apps: {
      icon: LayoutGrid,
      badge: (page) => (page.listRead ? { count: page.rows.length } : {}),
      render: (page) => <ModuleApps page={page} />,
    },
  },
  invoke: runModuleForTest,
};

export const Route = createFileRoute("/modules")({
  head: () => ({
    meta: [
      { title: "Modules — FRIDAY" },
      {
        name: "description",
        content:
          "FRIDAY's small apps: open one, fill in its form, read its report, and keep or export what it saved.",
      },
      { property: "og:title", content: "Modules — FRIDAY" },
      {
        property: "og:description",
        content: "Small local apps with a form, a report and their own saved data.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): ModulesLink => parseModulesSearch(search),
  component: () => <CapabilityPage config={config} />,
});
