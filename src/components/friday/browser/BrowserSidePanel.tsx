/** What opens beside the page: bookmarks, history, downloads, a question to FRIDAY about it, and the settings. */
import { useState } from "react";
import { toast } from "sonner";
import { BookMarked, Download, FolderOpen, History, Trash2 } from "lucide-react";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConfirm } from "@/lib/friday/ask-owner";
import { formatBrowserExtra } from "@/lib/friday/browser-awareness";
import type { BrowserPanel } from "@/lib/friday/browser-sections";
import {
  clearDownloads,
  clearVisits,
  removeBookmark,
  revealDownload,
  type BrowserVisit,
} from "@/lib/friday/live-browser";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { BrowserSettingsPanel } from "./BrowserSettingsPanel";
import type { Browser } from "./use-browser";

const tried = async (work: () => Promise<void>, failed: string) => {
  try {
    await work();
  } catch (error) {
    toast.error((error as Error)?.message || failed);
  }
};

export function BrowserSidePanel({
  browser,
  panel,
  now,
}: {
  browser: Browser;
  panel: Exclude<BrowserPanel, "page">;
  now: number;
}) {
  switch (panel) {
    case "bookmarks":
      return (
        <HudPanel title="Bookmarks" icon={BookMarked} hint={`${browser.bookmarks.length} kept`}>
          <Pages
            rows={browser.bookmarks}
            search="Search bookmarks"
            now={now}
            onOpen={browser.navigate}
            onRemove={(url) =>
              void tried(async () => {
                browser.setBookmarks(await removeBookmark(url));
                browser.setStatus("Bookmark removed");
              }, "The bookmark could not be removed.")
            }
            empty={
              <EmptyState
                icon={BookMarked}
                title="No bookmarks yet."
                hint="Press the star beside the address to keep a page."
              />
            }
          />
        </HudPanel>
      );
    case "history":
      return (
        <HudPanel
          title="History"
          icon={History}
          actions={
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={!browser.visits.length}
              onClick={() =>
                void askConfirm({
                  title: "Clear the history?",
                  lines: ["The list of visited pages is emptied. Bookmarks and sign-ins stay."],
                  confirmLabel: "Clear",
                  destructive: true,
                }).then((yes) => {
                  if (yes)
                    void tried(async () => {
                      browser.setVisits(await clearVisits());
                      toast.success("History cleared.");
                    }, "The history could not be cleared.");
                })
              }
            >
              Clear
            </Button>
          }
        >
          <Pages
            rows={browser.visits}
            search="Search history"
            now={now}
            onOpen={browser.navigate}
            empty={
              <EmptyState
                icon={History}
                title="No visits recorded."
                hint="Pages you open show here."
              />
            }
          />
        </HudPanel>
      );
    case "downloads":
      return (
        <HudPanel
          title="Downloads"
          icon={Download}
          actions={
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={!browser.downloads.length}
              title="Empties the list; the files stay"
              onClick={() =>
                void tried(async () => {
                  browser.setDownloads(await clearDownloads());
                  toast.success("The list is empty. The files are still there.");
                }, "The list could not be cleared.")
              }
            >
              Clear
            </Button>
          }
        >
          {browser.downloads.length ? (
            <ul className="space-y-2">
              {browser.downloads.map((item) => {
                const done = item.state === "completed";
                const going = item.state === "progressing" || item.state === "started";
                return (
                  <li key={item.id} className="space-y-1 rounded-ctl border border-primary/15 p-2">
                    <p className="truncate text-meta text-primary" title={item.name}>
                      {item.name}
                    </p>
                    <p className="flex items-center gap-2 text-note-sm text-muted-foreground">
                      <StatusPill
                        label={done ? "done" : going ? "downloading" : item.state}
                        tone={done ? "accent" : going ? "primary" : "warning"}
                      />
                      {Math.round(item.received / 1024).toLocaleString()} KB
                      {going && item.total
                        ? ` of ${Math.round(item.total / 1024).toLocaleString()}`
                        : ""}
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={!done || !item.file}
                      title={done ? undefined : "Not finished"}
                      onClick={() =>
                        void tried(async () => {
                          const answer = await revealDownload(item.file);
                          if (answer?.ok === false)
                            toast.error(answer.error || "The folder could not be opened.");
                        }, "The folder could not be opened.")
                      }
                    >
                      <FolderOpen className="size-3" /> Show in folder
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={Download} title="Nothing downloaded yet." />
          )}
        </HudPanel>
      );
    case "ask":
      return (
        <AskFridayPanel
          open
          page="browser"
          about="FRIDAY sees this tab (address, title, and the page when she reads it). Ask her to search, read, scroll, or summarise. Login and purchase still wait for you."
          placeholder="What is on this page?"
          extra={formatBrowserExtra}
        />
      );
    case "settings":
      return <BrowserSettingsPanel browser={browser} />;
  }
}

const SHOWN = 40;

/** Pages with their title, where they are and when, found by a word. */
function Pages({
  rows,
  search,
  now,
  onOpen,
  onRemove,
  empty,
}: {
  rows: readonly BrowserVisit[];
  search: string;
  now: number;
  onOpen: (url: string) => void;
  onRemove?: (url: string) => void;
  empty: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  if (!rows.length) return empty;
  const word = query.trim().toLowerCase();
  const found = rows.filter((row) => `${row.title} ${row.url}`.toLowerCase().includes(word));
  const shown = all ? found : found.slice(0, SHOWN);
  return (
    <div className="space-y-2">
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={`${search}…`}
        aria-label={search}
        className="h-7 font-mono text-xs"
      />
      {found.length ? (
        <ul className="divide-y divide-border/60">
          {shown.map((row) => (
            <li key={`${row.url}-${row.at}`} className="flex items-center gap-2 py-1">
              <button
                type="button"
                className="min-w-0 flex-1 rounded-ctl text-left text-xs hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                title={row.url}
                onClick={() => onOpen(row.url)}
              >
                <span className="block truncate">{row.title || row.url}</span>
                <span className="block truncate text-meta-sm text-muted-foreground">
                  {row.url.replace(/^https?:\/\/(?:www\.)?/, "").split("/")[0]}
                  {row.at ? ` · ${relativeTime(row.at, now)}` : ""}
                </span>
              </button>
              {onRemove ? (
                <button
                  type="button"
                  aria-label={`Remove bookmark ${row.title || row.url}`}
                  title="Remove bookmark"
                  className="rounded-ctl p-1 text-muted-foreground hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => onRemove(row.url)}
                >
                  <Trash2 className="size-3.5" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Nothing has that word.</p>
      )}
      {found.length > shown.length ? (
        <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={() => setAll(true)}>
          Show all {found.length}
        </Button>
      ) : null}
    </div>
  );
}
