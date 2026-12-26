/** Find in the open page: Enter goes on, Shift+Enter goes back, Esc closes. */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Browser } from "./use-browser";

export function FindBar({ browser }: { browser: Browser }) {
  const { findText, findMatches } = browser;
  return (
    <div className="flex shrink-0 items-center gap-2 rounded-ctl border border-primary/20 bg-surface px-2 py-1.5">
      <Input
        autoFocus
        value={findText}
        placeholder="Find in page"
        aria-label="Find in page"
        onChange={(event) => browser.runFind(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") browser.closeFind();
          else if (event.key === "Enter" && findText) browser.findNext(!event.shiftKey);
        }}
        className="h-7 max-w-xs font-mono text-xs"
      />
      <span role="status" className="text-meta-sm text-muted-foreground">
        {findMatches === null
          ? ""
          : findMatches
            ? `${findMatches} matches`
            : findText
              ? "Not on this page"
              : ""}
      </span>
      <Button
        size="sm"
        variant="ghost"
        disabled={!findText}
        onClick={() => browser.findNext(false)}
      >
        Previous
      </Button>
      <Button size="sm" variant="ghost" disabled={!findText} onClick={() => browser.findNext(true)}>
        Next
      </Button>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={browser.closeFind}>
        Close
      </Button>
    </div>
  );
}
