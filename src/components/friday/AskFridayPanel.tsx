/**
 * "Ask FRIDAY" on a page: one question about what is on this page, sent to the same chat as the main window with the
 * page's live facts. It is the last panel of a page, closed until it is wanted, and shows only what was asked here.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronUp, Eraser, Loader2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { brain } from "@/lib/friday/brain-engine";
import { pageChat, turnsOf } from "@/lib/friday/page-chat";
import { useBrain } from "@/lib/friday/use-brain";

export function AskFridayPanel({
  page,
  about,
  placeholder,
  extra,
  shape = (text) => text,
  answer,
  title = "Ask FRIDAY",
  open: startsOpen = false,
}: {
  /** The page's own key ("terminal", "project:<id>"): its turns stay apart from every other page's. */
  page: string;
  /** One or two sentences: what she can see here and what to ask. */
  about: string;
  placeholder: string;
  /** The page's live facts, read when the question is sent. */
  extra?: () => string;
  /** Adds the page's name to a question that does not say it. */
  shape?: (text: string) => string;
  /** A page that answers by itself (the import and hub commands) instead of the chat. */
  answer?: (text: string) => Promise<string>;
  title?: string;
  open?: boolean;
}) {
  const state = useBrain();
  const read = () => pageChat.get(page);
  const own = useSyncExternalStore(pageChat.subscribe, read, read);
  const [open, setOpen] = useState(startsOpen);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const running = state.activeRunId;
  const waiting = answer ? busy : running !== null;
  const lines = answer
    ? own.lines.map((line, index) => ({ ...line, id: String(index) }))
    : turnsOf(state.messages, own.turns);
  // The box is short: the newest line is the one that is read.
  const box = useRef<HTMLDivElement>(null);
  const newest = lines.at(-1)?.text;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length, newest, open]);

  const send = async () => {
    const question = text.trim();
    if (!question || waiting) return;
    setText("");
    setRefused("");
    if (answer) {
      pageChat.addLine(page, { role: "user", text: question });
      setBusy(true);
      try {
        pageChat.addLine(page, { role: "friday", text: await answer(question) });
      } catch (failure) {
        const why = failure instanceof Error && failure.message ? ` (${failure.message})` : "";
        setRefused(`That did not run${why}. Your question is back in the box.`);
        setText(question);
      } finally {
        setBusy(false);
      }
      return;
    }
    const facts = extra?.();
    const result = brain.send(shape(question), {
      ...(facts ? { extra: facts } : {}),
      promptOrigin: "typed",
    });
    if (result.runId) pageChat.addTurn(page, result.runId);
    if (!result.accepted) {
      setRefused(result.message || "FRIDAY could not take the question now.");
      setText(question);
    }
  };

  return (
    <HudPanel
      title={title}
      icon={MessageSquare}
      hint={
        waiting ? "thinking" : answer ? "answers about this page" : "same chat as the main window"
      }
      actions={
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-note"
          aria-expanded={open}
          onClick={() => setOpen((now) => !now)}
        >
          {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          {open ? "Close" : "Open"}
        </Button>
      }
      {...(open ? {} : { bodyClassName: "hidden" })}
    >
      <p className="mb-2 text-xs text-muted-foreground">{about}</p>
      {lines.length ? (
        <div ref={box} className="mb-3 max-h-48 space-y-2 overflow-auto text-sm" aria-live="polite">
          {lines.map((line) => (
            <p key={line.id} className="whitespace-pre-wrap break-words">
              <span className="mr-2 text-note-sm text-muted-foreground">
                {line.role === "user" ? "You" : "FRIDAY"}
              </span>
              {line.text}
            </p>
          ))}
        </div>
      ) : (
        <p className="mb-3 text-xs text-muted-foreground">Nothing asked from this page yet.</p>
      )}
      {refused ? (
        <p role="alert" className="mb-2 text-xs text-warning">
          {refused}
        </p>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={placeholder}
          aria-label={title}
          className="h-8 text-sm"
          disabled={waiting}
        />
        <Button size="sm" type="submit" disabled={!text.trim() || waiting}>
          {waiting ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <MessageSquare className="size-4" />
          )}
          Ask
        </Button>
        {lines.length && answer ? (
          <Button
            size="sm"
            type="button"
            variant="ghost"
            aria-label="Clear these lines"
            title="Clear these lines"
            disabled={waiting}
            onClick={() => pageChat.clear(page)}
          >
            <Eraser className="size-4" />
          </Button>
        ) : null}
      </form>
    </HudPanel>
  );
}
