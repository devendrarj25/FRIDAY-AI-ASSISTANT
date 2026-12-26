/** One row: move through pages, the address, keep this page, the side panels, and the rest under More. */
import { Fragment } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  Bug,
  Download,
  ExternalLink,
  History,
  Home,
  Maximize2,
  MessageSquare,
  MoreHorizontal,
  Percent,
  RotateCcw,
  RotateCw,
  Settings2,
  Star,
  TextSearch,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { ActionButton } from "@/components/friday/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { BrowserPanel } from "@/lib/friday/browser-sections";
import { openExternal } from "@/lib/friday/live-browser";
import { cn } from "@/lib/utils";
import type { Browser } from "./use-browser";

const ADDRESS_ID = "friday-browser-address";

const PANELS: { key: Exclude<BrowserPanel, "page">; label: string; icon: LucideIcon }[] = [
  { key: "bookmarks", label: "Bookmarks", icon: BookMarked },
  { key: "history", label: "History", icon: History },
  { key: "downloads", label: "Downloads", icon: Download },
  { key: "ask", label: "Ask FRIDAY about this page", icon: MessageSquare },
  { key: "settings", label: "Browser settings", icon: Settings2 },
];

const openOutside = async (url: string) => {
  const answer = (await openExternal(url).catch(() => null)) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (answer?.ok) toast.success("Opened in your system browser.");
  else toast.error(answer?.error || "It could not be opened.");
};

export function BrowserToolbar({
  browser,
  panel,
  onPanel,
}: {
  browser: Browser;
  panel: BrowserPanel;
  onPanel: (panel: BrowserPanel) => void;
}) {
  const { active, desktop } = browser;
  const zoom = Math.round((active?.zoom ?? 1) * 100);
  const live = desktop && Boolean(active);
  const menu: {
    label: string;
    icon: LucideIcon;
    run: () => void;
    off?: boolean;
    /** The menu stays open, so the size can be pressed until it fits. */
    stays?: boolean;
    /** A line above it. */
    line?: boolean;
  }[] = [
    { label: "Find in page", icon: TextSearch, run: () => browser.setFindOpen(true) },
    {
      label: "Reopen closed tab",
      icon: RotateCcw,
      off: !browser.canReopen,
      run: browser.reopenTab,
    },
    { label: "Zoom in", icon: ZoomIn, stays: true, line: true, run: () => browser.zoomBy(0.1) },
    { label: "Zoom out", icon: ZoomOut, stays: true, run: () => browser.zoomBy(-0.1) },
    {
      label: `Actual size (now ${zoom}%)`,
      icon: Percent,
      off: !live || zoom === 100,
      run: () => browser.setZoom(1),
    },
    { label: "Fullscreen", icon: Maximize2, run: browser.goFullscreen },
    {
      label: "Open in system browser",
      icon: ExternalLink,
      line: true,
      off: !/^https?:/i.test(active?.url ?? ""),
      run: () => void openOutside(active!.url),
    },
    { label: "Developer tools", icon: Bug, run: browser.toggleDevTools },
  ];
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <ActionButton
        icon={ArrowLeft}
        label="Back"
        variant="ghost"
        labelSide="below"
        disabled={!active?.canGoBack}
        onClick={browser.back}
      />
      <ActionButton
        icon={ArrowRight}
        label="Forward"
        variant="ghost"
        labelSide="below"
        disabled={!active?.canGoForward}
        onClick={browser.forward}
      />
      {active?.loading ? (
        <ActionButton
          icon={X}
          label="Stop"
          variant="ghost"
          labelSide="below"
          onClick={browser.stop}
        />
      ) : (
        <ActionButton
          icon={RotateCw}
          label="Reload"
          variant="ghost"
          labelSide="below"
          disabled={!live}
          onClick={browser.reload}
        />
      )}
      <ActionButton
        icon={Home}
        label="Home"
        variant="ghost"
        labelSide="below"
        disabled={!desktop}
        onClick={() => browser.navigate(browser.settings.homepage)}
      />
      <form
        className="flex min-w-[240px] flex-1 items-center"
        onSubmit={(event) => {
          event.preventDefault();
          if (browser.address.trim()) browser.navigate(browser.address);
        }}
      >
        <Input
          id={ADDRESS_ID}
          value={browser.address}
          onChange={(event) => browser.setAddress(event.target.value)}
          onFocus={(event) => event.target.select()}
          spellCheck={false}
          autoComplete="off"
          placeholder="Search or enter address"
          aria-label="Search or enter address"
          enterKeyHint="go"
          title="Ctrl+L, then Enter to go"
          className="h-8 font-mono text-xs"
        />
      </form>
      <ActionButton
        icon={Star}
        label={browser.bookmarked ? "Remove bookmark" : "Bookmark this page"}
        variant="ghost"
        labelSide="below"
        disabled={!live}
        aria-pressed={browser.bookmarked}
        className={cn(browser.bookmarked && "text-primary [&>svg]:fill-current")}
        onClick={() => void browser.toggleBookmark()}
      />
      <span className="mx-0.5 h-5 w-px bg-border/60" aria-hidden="true" />
      {PANELS.map(({ key, label, icon }) => (
        <ActionButton
          key={key}
          icon={icon}
          label={label}
          labelSide="below"
          variant={panel === key ? "default" : "ghost"}
          aria-pressed={panel === key}
          onClick={() => onPanel(panel === key ? "page" : key)}
        />
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <ActionButton icon={MoreHorizontal} label="More" variant="ghost" labelSide="below" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {menu.map((item) => (
            <Fragment key={item.label.replace(/\d+/, "")}>
              {item.line ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem
                disabled={item.off ?? !live}
                onSelect={(event) => {
                  if (item.stays) event.preventDefault();
                  item.run();
                }}
              >
                <item.icon className="size-4" /> {item.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
