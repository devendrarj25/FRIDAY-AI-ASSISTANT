/** Search the web and read the first pages, without leaving the Brain. What comes back is only shown, never learned. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Globe, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { HudPanel } from "@/components/friday/ui";
import { browserAvailable, research, type SearchResult } from "@/lib/friday/browser-engine";

export function WebResearchPanel() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [reading, setReading] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = browserAvailable();

  const go = async () => {
    if (!query.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const found = await research(query.trim(), 2);
      setResults(found.results);
      setReading(
        found.pages
          .filter((page) => page.ok)
          .map((page) => `— ${page.title ?? page.url}\n${(page.text ?? "").slice(0, 800)}`)
          .join("\n\n"),
      );
      if (!found.ok) setError(found.error ?? "search failed");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <HudPanel
      title="FRIDAY's browser"
      hint={available ? "live web access" : "desktop app only"}
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link to="/browser">Open Browser</Link>
        </Button>
      }
    >
      <div className="space-y-3">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void go();
          }}
        >
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              available ? "Search and read the web…" : "Open FRIDAY on your PC to search"
            }
            aria-label="Search and read the web"
            className="h-8 font-mono text-xs"
            disabled={!available || busy}
          />
          <Button
            size="sm"
            className="h-8"
            type="submit"
            disabled={!available || busy || !query.trim()}
            title={available && !busy && !query.trim() ? "Write what to look for" : undefined}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Globe className="size-3.5" />}
            {busy ? "Reading…" : "Search"}
          </Button>
        </form>
        {error ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-meta text-destructive">
            {error}
            <Button size="sm" variant="outline" onClick={() => go()}>
              Retry
            </Button>
          </p>
        ) : null}
        {results && !results.length && !error ? (
          <p className="text-meta text-muted-foreground">Nothing was found.</p>
        ) : null}
        <div className="max-h-40 space-y-1.5 overflow-auto pr-1">
          {(results ?? []).map((result) => (
            <a
              key={result.url}
              href={result.url}
              target="_blank"
              rel="noreferrer"
              className="block rounded-ctl border border-border/60 bg-background/60 p-2 text-data hover:border-primary/60"
            >
              <span className="text-primary">{result.title}</span>
              <span className="block truncate text-note-sm text-muted-foreground">
                {result.snippet}
              </span>
            </a>
          ))}
        </div>
        {reading ? (
          <Textarea
            readOnly
            value={reading}
            aria-label="What the pages say"
            className="h-32 resize-none text-data-sm leading-relaxed"
          />
        ) : null}
      </div>
    </HudPanel>
  );
}
