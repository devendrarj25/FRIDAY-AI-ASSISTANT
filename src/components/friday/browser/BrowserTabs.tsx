/** The strip of open tabs. The middle mouse button closes one, as in every browser. */
import { Globe, Plus, X } from "lucide-react";
import { ActionButton } from "@/components/friday/ui";
import { cn } from "@/lib/utils";
import type { Browser } from "./use-browser";

export function BrowserTabs({ browser }: { browser: Browser }) {
  return (
    <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-primary/15 pb-1">
      {browser.tabs.map((tab) => {
        const open = tab.id === browser.activeId;
        const title = tab.title || "New tab";
        return (
          <div
            key={tab.id}
            onAuxClick={(event) => {
              if (event.button === 1) browser.closeTab(tab.id);
            }}
            className={cn(
              "group flex max-w-[220px] shrink-0 items-center gap-2 rounded-ctl border px-2.5 py-1.5 text-xs",
              open
                ? "border-primary/50 bg-primary/12 text-primary"
                : "border-transparent bg-surface text-muted-foreground hover:border-primary/25",
            )}
          >
            <button
              type="button"
              className="flex min-w-0 items-center gap-2 rounded-ctl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-current={open ? "page" : undefined}
              title={`${title}\n${tab.url}`}
              onClick={() => browser.activateTab(tab.id)}
            >
              <Globe className={cn("size-3.5 shrink-0", tab.loading && "animate-pulse")} />
              <span className="truncate">{title}</span>
            </button>
            <button
              type="button"
              aria-label={`Close tab ${title}`}
              title="Close tab"
              className="rounded-ctl focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => browser.closeTab(tab.id)}
            >
              <X className="size-3 opacity-60 hover:opacity-100" />
            </button>
          </div>
        );
      })}
      <ActionButton icon={Plus} label="New tab" onClick={() => browser.openTab()} />
    </div>
  );
}
