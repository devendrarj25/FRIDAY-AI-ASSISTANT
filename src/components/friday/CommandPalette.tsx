/**
 * Ctrl+K: one box that finds a page, a section, a setting, an action or any installed item, and opens or runs it. The
 * lists come from the registries that already hold them (navigation, page addresses, the settings index, the listed
 * capabilities), so a new page or a new tool is found without a line here.
 */
import { useDeferredValue, useMemo, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  Blocks,
  Cable,
  CornerDownLeft,
  LayoutPanelTop,
  MessageSquare,
  OctagonX,
  Play,
  Plug,
  Power,
  RotateCw,
  Settings,
  Sparkles,
  Users,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { brain } from "@/lib/friday/brain-engine";
import { useCapabilities, type CapabilityItem } from "@/lib/friday/capability-trees";
import { isMcpService, useConnectors } from "@/lib/friday/connectors";
import { featureForPath } from "@/lib/friday/flow-page-features";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import { ALL_NAV_ITEMS, NAV_GROUPS, SETTINGS_NAV, navLabel } from "@/lib/friday/navigation";
import { notifications } from "@/lib/friday/notifications";
import { PAGE_ADDRESSES, capabilityLink } from "@/lib/friday/page-addresses";
import { palette, registeredPaletteActions, type PaletteAction } from "@/lib/friday/palette";
import { paletteRows, withRecent, type PaletteEntry } from "@/lib/friday/palette-search";
import { autonomy, describeStop } from "@/lib/friday/self/autonomy";
import { SETTINGS_PLACES } from "@/lib/friday/settings-index";
import { wiringPanel } from "@/lib/friday/wiring-panel";

/** The chosen row, in the same colours as the open entry of the sidebar. */
const ROW = "data-[selected=true]:bg-primary/12 data-[selected=true]:text-primary";
const ASK = "ask-friday";

const RECENT_KEY = "friday.palette.recent";

function readRecent(): string[] {
  try {
    const held: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(held) ? held.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const TREE: Record<string, { kind: string; icon: LucideIcon }> = {
  tools: { kind: "Tool", icon: Wrench },
  skills: { kind: "Skill", icon: Sparkles },
  plugins: { kind: "Plugin", icon: Plug },
  modules: { kind: "Module", icon: Blocks },
  agents: { kind: "Agent", icon: Users },
  workflows: { kind: "Workflow", icon: Workflow },
};

const words = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : value && typeof value === "object"
      ? Object.keys(value)
      : [];

/** A row: what is searched and shown, its icon, and what pressing it does. */
type Row = PaletteEntry & { icon: LucideIcon; shortcut?: string; act: () => void };

export default function CommandPalette({
  open,
  onLife,
}: {
  open: boolean;
  onLife: (mode: "restart" | "shutdown") => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => palette.setOpen(next)}>
      <DialogContent className="top-[12vh] translate-y-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">Find anything</DialogTitle>
        <DialogDescription className="sr-only">
          Type a page, a tool, an action or a setting. Up and Down choose, Enter opens, Esc closes.
        </DialogDescription>
        {/* Mounted while open: every opening starts with an empty box and the last used rows. */}
        <Finder onLife={onLife} />
      </DialogContent>
    </Dialog>
  );
}

function Finder({ onLife }: { onLife: (mode: "restart" | "shutdown") => void }) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { items } = useCapabilities();
  const { connectors } = useConnectors();
  const [query, setQuery] = useState("");
  const [recent] = useState(readRecent);
  const typed = useDeferredValue(query);

  const rows = useMemo(() => {
    const go = (to: string, search?: Record<string, unknown>) => () =>
      void navigate({ to, ...(search ? { search } : {}) } as never);
    const pages: Row[] = [...ALL_NAV_ITEMS, SETTINGS_NAV].map((item) => ({
      id: `page:${item.to}`,
      group: "Pages",
      label: item.label,
      kind: NAV_GROUPS.find((g) => g.items.includes(item))?.group ?? "Core",
      words: [item.to.slice(1)],
      icon: item.icon,
      ...(item.to === "/settings" ? { shortcut: "Ctrl ," } : {}),
      act: go(item.to),
    }));
    const sections: Row[] = PAGE_ADDRESSES.flatMap(({ path, sections: named }) =>
      named.slice(1).map((section) => ({
        id: `section:${path}:${section.key}`,
        group: "Pages" as const,
        label: `${navLabel(path)}: ${section.label}`,
        kind: "Section",
        words: [section.key],
        icon: LayoutPanelTop,
        act: go(path, { section: section.key }),
      })),
    );
    const settings: Row[] = SETTINGS_PLACES.map((row) => ({
      id: `settings:${row.id}`,
      group: "Settings" as const,
      label: row.label,
      kind: row.where === "Section" ? "Settings" : row.where,
      words: row.words,
      icon: Settings,
      act: go("/settings", row.place),
    }));
    const listed: Row[] = items
      .filter((item) => item.tree in TREE && !item.hidden)
      .map((item: CapabilityItem) => {
        const extra = item as unknown as Record<string, unknown>;
        const { to, search } = capabilityLink(item.id);
        return {
          id: item.id,
          group: "Items",
          label: item.name || item.id,
          kind: `${TREE[item.tree]!.kind}${item.enabled ? "" : ", off"}`,
          hint: item.summary || item.description,
          words: [
            item.id,
            item.category,
            ...words(item.aliases),
            ...words(extra["keywords"]),
            ...words(extra["phrases"]),
            ...(item.actions ?? []).flatMap((a) => [a.name.replace(/_/g, " "), ...a.keywords]),
          ],
          icon: TREE[item.tree]!.icon,
          act: go(to, search),
        };
      });
    const services: Row[] = connectors.map((service) => {
      const server = isMcpService(service);
      return {
        id: `connectors/${service.id}`,
        group: "Items",
        label: service.name,
        kind: `${server ? "MCP server" : "Service"}${service.connected ? "" : ", not connected"}`,
        hint: service.description,
        words: [service.id, service.category],
        icon: Cable,
        act: server
          ? go("/connectors", { section: "servers", item: service.id.slice(4) })
          : go("/connectors", { section: "services", item: service.id }),
      };
    });
    const own: PaletteAction[] = [
      {
        id: "stop-everything",
        label: "Stop everything",
        hint: "Stops every run, job, agent and answer now",
        icon: OctagonX,
        words: ["halt", "kill switch", "sab band karo", "ruko", "सब रोको"],
        run: () => {
          const report = autonomy.stopEverything();
          brain.stop();
          toast.success(describeStop(report.stopped));
        },
      },
      {
        id: "flow-chart",
        label: "Show this page as a flow chart",
        icon: Workflow,
        words: ["diagram"],
        run: () => flowStudio.open(featureForPath(pathname), "chart"),
      },
      {
        id: "wiring",
        label: "Show how FRIDAY is wired",
        icon: Cable,
        words: ["wiring", "connections"],
        run: () => wiringPanel.open(),
      },
      {
        id: "check-updates",
        label: "Check for updates",
        icon: RotateCw,
        words: ["upgrade", "new version"],
        to: "/settings",
        search: { section: "updates", tab: "check" },
      },
      {
        id: "pause-notifications",
        label: "Pause or resume notifications",
        icon: Bell,
        words: ["mute alerts", "bell"],
        run: () => {
          notifications.toggle();
          toast.info(
            notifications.getSnapshot().enabled
              ? "Notifications are on."
              : "Notifications are paused.",
          );
        },
      },
      {
        id: "restart",
        label: "Restart FRIDAY",
        hint: "Asks first",
        icon: RotateCw,
        run: () => onLife("restart"),
      },
      {
        id: "shutdown",
        label: "Shut FRIDAY down",
        hint: "Asks first",
        icon: Power,
        words: ["quit", "close", "band karo"],
        run: () => onLife("shutdown"),
      },
    ];
    const actions: Row[] = [...registeredPaletteActions(), ...own].map((action) => ({
      id: `action:${action.id}`,
      group: "Actions",
      label: action.label,
      kind: "Action",
      ...(action.hint ? { hint: action.hint } : {}),
      words: action.words ?? [],
      icon: action.icon ?? Play,
      ...(action.shortcut ? { shortcut: action.shortcut } : {}),
      act: () => {
        if (action.to) go(action.to, action.search)();
        action.run?.();
      },
    }));
    return [...pages, ...sections, ...actions, ...settings, ...listed, ...services];
  }, [items, connectors, navigate, onLife, pathname]);

  const groups = useMemo(() => {
    // With nothing typed only the sections are named: the settings inside them are far too many to read.
    const shown = typed.trim()
      ? rows
      : rows.filter(
          (row) => row.group !== "Settings" || !row.id.includes("/") || recent.includes(row.id),
        );
    return paletteRows(shown, typed, recent);
  }, [rows, typed, recent]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const question = query.trim();
  // The best row is chosen until the owner moves to another one.
  const [picked, setPicked] = useState("");
  const value = picked || groups[0]?.rows[0]?.id || (question ? ASK : "");

  const pick = (row: Row) => {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(withRecent(recent, row.id)));
    } catch {
      /* a full or closed store only costs the "recent" group */
    }
    palette.setOpen(false);
    row.act();
  };

  return (
    // The rows are already the ones that match, best first.
    <Command
      shouldFilter={false}
      loop
      value={value}
      onValueChange={setPicked}
      className="bg-transparent"
    >
      <CommandInput
        value={query}
        onValueChange={(text) => {
          setQuery(text);
          setPicked("");
        }}
        placeholder="Find a page, tool, action or setting…"
        aria-label="Find anything"
        className="my-2 mr-8 h-8 px-3 py-0"
      />
      <CommandList className="max-h-[min(60vh,28rem)]">
        <CommandEmpty>Nothing is called that.</CommandEmpty>
        {groups.map(({ group, rows: found }) => (
          <CommandGroup key={group} heading={group === "Items" ? "Installed" : group}>
            {found.map((entry) => {
              const row = byId.get(entry.id)!;
              return (
                <CommandItem key={row.id} value={row.id} className={ROW} onSelect={() => pick(row)}>
                  <row.icon aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate" title={row.hint}>
                    {row.label}
                    {row.hint ? <span className="ml-2 text-xs opacity-70">{row.hint}</span> : null}
                  </span>
                  <span className="shrink-0 text-xs opacity-70">{row.kind}</span>
                  {row.shortcut ? (
                    <CommandShortcut className="text-current">{row.shortcut}</CommandShortcut>
                  ) : null}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
        {question ? (
          <CommandGroup heading="Ask">
            <CommandItem
              value={ASK}
              className={ROW}
              onSelect={() => {
                palette.setOpen(false);
                void navigate({ to: "/", search: { draft: question } });
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Ask FRIDAY: {question}</span>
              <CornerDownLeft aria-hidden="true" />
            </CommandItem>
          </CommandGroup>
        ) : null}
      </CommandList>
    </Command>
  );
}
