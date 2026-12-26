/** A question to one collection: the passages that answer it, each with its file, and the way to have it answered. */
import { useState } from "react";
import { Loader2, Lock, MessageSquare, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askCollections, placeOf } from "@/lib/friday/brain/collection-evidence";
import { brain } from "@/lib/friday/brain-engine";
import type { Collection, CollectionSearch } from "@/lib/friday/collections";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { CollectionsState } from "./use-collections";

export function AskCollection({ row, sets }: { row: Collection; sets: CollectionsState }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<(CollectionSearch & { question: string }) | null>(null);

  const look = async (question: string) => {
    const asked = question.trim();
    if (!asked || busy) return;
    setText(asked);
    setBusy(true);
    try {
      setFound({ ...(await askCollections(asked, [row.id])), question: asked });
    } finally {
      setBusy(false);
    }
  };
  const answer = (question: string) => {
    const sent = brain.send(`ask the ${row.name} collection: ${question}`, {
      promptOrigin: "typed",
    });
    if (sent.accepted) toast.success("Sent to Chat. The answer names its files.");
    else toast.error(sent.message || "FRIDAY is busy.");
  };

  if (!row.sources.length)
    return (
      <EmptyState
        icon={MessageSquare}
        title="There is nothing to ask yet"
        hint="Add files, a folder or a web page under Sources first."
      />
    );
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void look(text);
        }}
      >
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label={`Question to ${row.name}`}
          placeholder="Ask in English, Hinglish or Hindi"
          className="h-8 text-sm"
        />
        <Button
          size="sm"
          type="submit"
          disabled={!text.trim() || busy}
          title={text.trim() ? undefined : "Write a question first"}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Look
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!text.trim()}
          title={text.trim() ? undefined : "Write a question first"}
          onClick={() => answer(text.trim())}
        >
          <MessageSquare className="size-4" /> Answer in Chat
        </Button>
      </form>
      {row.questions.length ? (
        <div className="flex flex-wrap gap-1.5" aria-label="Examples">
          {row.questions.map((question) => (
            <Button
              key={question}
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() => look(question)}
            >
              {question}
            </Button>
          ))}
        </div>
      ) : null}
      <div aria-live="polite" className="space-y-2">
        {found && !found.ok ? (
          <ErrorState
            title="It could not be asked"
            error={found.error}
            onRetry={() => void look(found.question)}
          />
        ) : found && !found.passages.length ? (
          <EmptyState
            icon={Search}
            title="Nothing in it speaks of that"
            hint={`FRIDAY looked in ${row.files.toLocaleString()} ${row.files === 1 ? "file" : "files"}. Try the words the file itself uses.`}
          />
        ) : null}
        {found?.passages.map((passage) => (
          <article
            key={`${passage.where}:${passage.part}`}
            className="space-y-1 rounded-ctl border border-border bg-surface px-3 py-2"
          >
            <header className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
              <span className="min-w-0 break-words text-foreground">{placeOf(passage)}</span>
              {passage.private ? (
                <span title="Only a model on this PC reads it">
                  <StatusPill label="this PC only" tone="primary" icon={Lock} />
                </span>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                className={`${SMALL_BUTTON} ml-auto`}
                aria-label={`Open ${passage.title}`}
                onClick={() =>
                  sets.open(
                    passage.kind === "library"
                      ? passage.where.replace("library:", "")
                      : passage.where,
                  )
                }
              >
                Open
              </Button>
            </header>
            <p className="whitespace-pre-wrap break-words text-meta">{passage.text}</p>
          </article>
        ))}
        {found?.problems.length ? (
          <p className="text-note text-warning">
            Not read: {found.problems.map((item) => `${item.title} (${item.error})`).join("; ")}
          </p>
        ) : null}
      </div>
    </div>
  );
}
