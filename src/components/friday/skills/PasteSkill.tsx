/** "Paste a SKILL.md": a whole skill from a text, checked by FRIDAY, off until the owner turns it on. */
import { useState } from "react";
import { ClipboardPaste, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { bringSkillMd, type KeptSkill } from "@/lib/friday/self/skill-keep";
import { KeepChoice } from "./KeepChoice";
import { keptWords, renamed, slugOf } from "./kept-skill";

const STARTER = `---
name: weekly-report
description: Writes my weekly report from my notes. Use when I ask for the weekly report.
---

# Weekly report

1. Read the notes of this week.
2. Group them into done, waiting and next.
3. Write one short paragraph for each group, in plain words.
`;

export function PasteSkill({
  supported,
  onDone,
}: {
  supported: boolean;
  onDone: (id: string) => unknown;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [taken, setTaken] = useState<KeptSkill | null>(null);
  const [problem, setProblem] = useState("");

  const bring = async (skillMd: string, options: { replace?: boolean } = {}) => {
    setBusy(true);
    setProblem("");
    try {
      const done = await bringSkillMd(skillMd, options);
      if (done.exists) {
        setTaken(done);
        return;
      }
      setTaken(null);
      if (!done.ok) {
        setProblem(done.error || "The skill could not be added.");
        return;
      }
      toast.success(keptWords(done));
      setOpen(false);
      setText("");
      await onDone(done.id ?? "");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={!supported}>
          <ClipboardPaste className="size-4" />
          Paste a SKILL.md
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[min(90vh,40rem)] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Paste a SKILL.md</DialogTitle>
          <DialogDescription>
            A name, one line that says when to use it, then the steps. It is only text FRIDAY
            follows: it can allow itself nothing, and it stays off until you turn it on.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="SKILL.md"
          value={text}
          placeholder={STARTER}
          spellCheck={false}
          disabled={busy}
          onChange={(event) => {
            setText(event.target.value);
            setTaken(null);
            setProblem("");
          }}
          className="h-72 font-mono text-xs"
        />
        {problem ? (
          <p role="alert" className="whitespace-pre-wrap break-words text-xs text-destructive">
            {problem}
          </p>
        ) : null}
        {taken ? (
          <KeepChoice
            kept={taken}
            busy={busy}
            onReplace={() => void bring(text, { replace: true })}
            onBoth={() => void bring(renamed(text, slugOf(taken.suggestedId)))}
            onCancel={() => setTaken(null)}
          />
        ) : null}
        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || Boolean(text.trim())}
            onClick={() => setText(STARTER)}
          >
            Start from an example
          </Button>
          <Button
            size="sm"
            disabled={busy || !text.trim() || Boolean(taken)}
            onClick={() => bring(text)}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Check and add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
