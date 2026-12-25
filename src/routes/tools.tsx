/**
 * Tools & Runtimes. The page itself is the shared capability page; what stands here is what only tools have: an action
 * table with permissions, a form to write one, the settings file and the runtimes tab.
 */
import { createFileRoute } from "@tanstack/react-router";
import { Cpu, Wrench } from "lucide-react";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import {
  wordsOf,
  type CapabilityConfig,
  type Page,
} from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { CustomToolDialog } from "@/components/friday/tools/CustomToolDialog";
import { RuntimesPanel } from "@/components/friday/tools/RuntimesPanel";
import { ToolActionsTable } from "@/components/friday/tools/ToolActionsTable";
import { ToolRiskCell } from "@/components/friday/tools/ToolRiskCell";
import { ToolSettingsTransfer } from "@/components/friday/tools/ToolSettingsTransfer";
import { ToolkitSettingsFields } from "@/components/friday/tools/ToolkitSettingsFields";
import { TOOLKIT_SETTING_FIELDS } from "@/components/friday/tools/tool-model";
import { useToolRuntimes, type ToolRuntimes } from "@/components/friday/tools/use-tool-runtimes";
import { TOOLS_ADDRESS, parseToolsSearch, type ToolsLink } from "@/lib/friday/tool-sections";

type ToolsPageState = Page<ToolRuntimes>;

const takenBy = (page: ToolsPageState) => new Map(page.rows.map((t) => [t.id, t.name]));

const actionsTab = (tool: CapabilityView, page: ToolsPageState) => (
  <ToolActionsTable
    key={tool.id}
    tool={tool}
    busy={!page.supported || page.switches.bulkBusy !== null || page.switches.busyIds.has(tool.id)}
    health={page.health[tool.id]}
    reliability={page.reliability}
    highlight={page.open?.highlight ?? ""}
    trying={page.trying}
    testing={page.test.running !== null}
    resetting={page.lifecycle.working(tool.id, "reset")}
    onToggleAction={(a, next) => page.switches.onActionSwitch(tool, a, next)}
    onTestAction={(a) => {
      page.testItem(tool, a);
      // The button pressed goes away with its section: the keyboard moves to the arguments.
      window.setTimeout(() => document.getElementById("tool-test-input")?.focus(), 0);
    }}
    onTryAction={page.supported ? (a) => void page.tryAction(tool, a) : undefined}
    onResetPause={() => void page.lifecycle.resetPause(tool)}
  />
);

const config: CapabilityConfig<ToolRuntimes> = {
  kind: "tools",
  words: wordsOf("tool", { unit: "toolkit", part: "action" }),
  icon: Wrench,
  title: "Tools & Runtimes",
  subtitle: "What FRIDAY is allowed to do, and what it keeps installed for you",
  listTitle: "Tool permissions",
  address: TOOLS_ADDRESS,
  pinnedField: "toolsPinned",
  searchPlaceholder: "Search tools, actions, or old tool names…",
  desktopHint: "Open FRIDAY on your PC to see, switch on and add tools.",
  allSafe: true,
  pickOnCreate: true,
  add: {
    drop: "Drop a zip, a tool folder or a tool.json here",
    shape: "A tool is a folder with tool.json and its code (index.cjs or main.py).",
    rule: "After the test only safe actions turn on. Write and exec actions, and every Python tool, wait for your switch in Details.",
    gitExample: "https://github.com/owner/tools-repo",
    samples: ["js", "python"],
  },
  useExtra: useToolRuntimes,
  header: (page) => (
    <ToolSettingsTransfer
      toolkits={page.rows}
      pinned={page.pinnedIds}
      onPinned={page.setPinned}
      onDone={() => void page.refresh()}
      ask={page.ask}
      supported={page.supported}
    />
  ),
  columns: [{ title: "Actions", cell: (tool) => <ToolRiskCell tool={tool} /> }],
  details: {
    tabs: [{ key: "actions", count: (tool) => tool.actions.length, render: actionsTab }],
    settings: (tool) =>
      TOOLKIT_SETTING_FIELDS[tool.id] ? (
        <ToolkitSettingsFields toolkitId={tool.id} name={tool.name} />
      ) : null,
  },
  sections: {
    runtimes: {
      icon: Cpu,
      badge: ({ extra }) => (extra.updates ? { count: extra.updates } : {}),
      render: (page) => (
        <RuntimesPanel
          supported={page.supported}
          runtimes={page.extra.runtimes}
          scanning={page.extra.scanning}
          jobFor={page.extra.jobFor}
          onScan={page.extra.onScan}
          onRuntime={page.extra.onRuntime}
          onOpenInstallManager={() => page.openInstallManager()}
        />
      ),
    },
  },
  write: (page) => (
    <CustomToolDialog
      taken={takenBy(page)}
      onDone={async (id) => {
        await page.refresh();
        if (id) page.openItem(id);
      }}
    />
  ),
  edit: (request, page, close) => (
    <CustomToolDialog
      key={`edit:${request.id}`}
      edit={request}
      taken={takenBy(page)}
      onClose={close}
      onDone={async (id) => {
        if (id) page.setUnsaved(id, undefined);
        await page.refresh();
      }}
    />
  ),
};

export const Route = createFileRoute("/tools")({
  head: () => ({
    meta: [
      { title: "Tools & Runtimes — FRIDAY" },
      {
        name: "description",
        content:
          "Manage the tools FRIDAY may use and install developer runtimes like Python, Node, Git, CUDA, llama.cpp and Ollama from official sources.",
      },
      { property: "og:title", content: "Tools & Runtimes — FRIDAY" },
      {
        property: "og:description",
        content: "Tool permissions and self-installing developer runtimes.",
      },
    ],
  }),
  // Every key is always returned (undefined when invalid): the router merges this over the raw search, so a key left
  // out would let ?status=bogus through to the page.
  validateSearch: (search: Record<string, unknown>): ToolsLink => parseToolsSearch(search),
  component: () => <CapabilityPage config={config} />,
});
