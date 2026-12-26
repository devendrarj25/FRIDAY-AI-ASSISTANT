/** One question with a text answer, on the app's own dialog: what `window.prompt` cannot do in the desktop app. */
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { TextQuestion } from "@/lib/friday/ask-owner";

/** Mounted while the question is open; `onAnswer(null)` is Cancel, Esc or a press outside. */
export function PromptDialog({
  ask,
  onAnswer,
}: {
  ask: TextQuestion;
  onAnswer: (text: string | null) => void;
}) {
  const [text, setText] = useState(ask.value ?? "");
  const [tried, setTried] = useState(false);
  const id = useId();
  const empty = !ask.optional && !text.trim();
  const problem = empty ? "" : (ask.check?.(text) ?? "");
  const send = () => {
    setTried(true);
    if (!empty && !problem) onAnswer(text);
  };
  const field = {
    id,
    value: text,
    placeholder: ask.placeholder,
    autoFocus: true,
    "aria-invalid": (tried && Boolean(problem)) || undefined,
    "aria-describedby": tried && problem ? `${id}-problem` : undefined,
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onAnswer(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ask.title}</DialogTitle>
          <DialogDescription asChild>
            <div className={ask.lines?.length ? "space-y-1.5" : "sr-only"}>
              {(ask.lines?.length ? ask.lines : [ask.label]).map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            // The page behind may hold a form of its own; this answer is not its submit.
            event.stopPropagation();
            send();
          }}
        >
          <label htmlFor={id} className="block text-sm text-foreground">
            {ask.label}
          </label>
          {ask.multiline ? (
            <Textarea
              {...field}
              spellCheck={false}
              className="h-48 font-mono text-xs"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  send();
                }
              }}
            />
          ) : (
            <Input {...field} onChange={(event) => setText(event.target.value)} />
          )}
          {tried && problem ? (
            <p id={`${id}-problem`} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" onClick={() => onAnswer(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={empty}>
              {ask.confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
