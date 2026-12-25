/**
 * Write your own tool on the Tools page: a name, one or more actions (each with its tier, a strict JSON-schema for
 * its parameters and an example), and the CommonJS code that answers them. The pack is written disabled into
 * `<workspace>/tools/custom/<slug>` (`toolpacks:write`), then sandbox-tested with each example
 * (`capabilities:verify`). Only safe actions are turned on by a passing test; write and exec actions stay off until
 * the owner turns them on in Details, and FRIDAY may raise a tier after reading the code. A custom pack can never
 * reach a kernel tool.
 */
import { useState } from "react";
import { Loader2, Plus, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { desktopApi, isDesktopApp, safeCall } from "@/lib/friday/desktop";
import { describeVerification, verifyCapability } from "@/lib/friday/marketplace";
import {
  buildCustomPack,
  emptyDraft,
  newAction,
  type CustomActionDraft,
  type CustomToolDraft,
  type Tier,
} from "./tool-model";

type WriteBridge = {
  writeToolPack?: (
    pack: Record<string, unknown>,
  ) => Promise<{ ok: boolean; id?: string; error?: string } | null>;
};

export function CustomToolDialog({ onDone }: { onDone: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CustomToolDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const supported = isDesktopApp();

  const patchAction = (index: number, patch: Partial<CustomActionDraft>) =>
    setDraft((current) => ({
      ...current,
      actions: current.actions.map((a, i) => (i === index ? { ...a, ...patch } : a)),
    }));

  const save = async () => {
    const built = buildCustomPack(draft);
    if (!built.ok) {
      setProblem(built.error);
      return;
    }
    setProblem("");
    const api = desktopApi() as unknown as WriteBridge | null;
    if (!api?.writeToolPack) {
      toast.error("This change needs the FRIDAY desktop app.");
      return;
    }
    setBusy(true);
    try {
      const written = await safeCall(
        `toolpacks:write:${built.id}`,
        () => api.writeToolPack?.(built.pack),
        {
          fallback: null,
        },
      );
      if (!written?.ok) {
        setProblem(written?.error || "The tool could not be written. Nothing was changed.");
        return;
      }
      const id = written.id || built.id;
      const verified = await verifyCapability(id);
      await onDone();
      if (verified.ok) {
        toast.success(
          `${draft.name.trim()} passed its sandbox test. Safe actions are on; write and exec actions wait for you in Details.`,
        );
      } else {
        toast.error(describeVerification(verified), {
          duration: 20000,
          description: `${id} stays off until this passes. The reason is kept in its Details.`,
        });
      }
      setDraft(emptyDraft());
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={!supported}>
          <Wand2 className="size-4" />
          New custom tool
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[min(92vh,46rem)] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New custom tool</DialogTitle>
          <DialogDescription>
            Written into tools/custom in your FRIDAY folder, off, then tested in the sandbox with
            each example. Safe actions turn on when the test passes; write and exec actions wait for
            you.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-meta">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              placeholder="Tool name, e.g. Shout Text"
              aria-label="Tool name"
              className="h-8 text-xs"
              disabled={busy}
            />
            <Input
              value={draft.summary}
              onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
              placeholder="One line on what it does"
              aria-label="Tool summary"
              className="h-8 text-xs"
              disabled={busy}
            />
          </div>
          <label className="flex items-center gap-2 text-muted-foreground">
            <Checkbox
              checked={draft.network}
              onCheckedChange={(next) => setDraft({ ...draft, network: next === true })}
              disabled={busy}
              aria-label="Needs the network"
            />
            Needs the network (the sandbox stays offline without this)
          </label>

          {draft.actions.map((action, index) => (
            <div key={index} className="space-y-2 rounded-ctl border border-primary/15 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={action.name}
                  onChange={(event) => patchAction(index, { name: event.target.value })}
                  placeholder="action_name"
                  aria-label={`Action ${index + 1} name`}
                  className="h-8 w-40 font-mono text-xs"
                  disabled={busy}
                />
                <Input
                  value={action.summary}
                  onChange={(event) => patchAction(index, { summary: event.target.value })}
                  placeholder="What this action does"
                  aria-label={`Action ${index + 1} summary`}
                  className="h-8 min-w-[12rem] flex-1 text-xs"
                  disabled={busy}
                />
                <select
                  aria-label={`Action ${index + 1} risk`}
                  value={action.risk}
                  onChange={(event) => patchAction(index, { risk: event.target.value as Tier })}
                  disabled={busy}
                  className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
                >
                  <option value="safe">Safe: reads only</option>
                  <option value="write">Write: changes files or settings</option>
                  <option value="exec">Exec: runs programs or the network</option>
                </select>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 px-2"
                  aria-label={`Remove action ${index + 1}`}
                  title="Remove this action"
                  disabled={busy || draft.actions.length === 1}
                  onClick={() =>
                    setDraft({ ...draft, actions: draft.actions.filter((_, i) => i !== index) })
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-[2fr_1fr]">
                <Textarea
                  value={action.params}
                  onChange={(event) => patchAction(index, { params: event.target.value })}
                  aria-label={`Action ${index + 1} parameters (JSON schema)`}
                  className="h-36 font-mono text-xs"
                  spellCheck={false}
                  disabled={busy}
                />
                <Textarea
                  value={action.example}
                  onChange={(event) => patchAction(index, { example: event.target.value })}
                  aria-label={`Action ${index + 1} example (JSON)`}
                  placeholder='{"text":"hello"}'
                  className="h-36 font-mono text-xs"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-note"
            disabled={busy || draft.actions.length >= 12}
            onClick={() =>
              setDraft({
                ...draft,
                actions: [...draft.actions, newAction(`action_${draft.actions.length + 1}`)],
              })
            }
          >
            <Plus className="size-3.5" />
            Add action
          </Button>

          <Textarea
            value={draft.code}
            onChange={(event) => setDraft({ ...draft, code: event.target.value })}
            aria-label="Tool code (CommonJS)"
            className="h-56 font-mono text-xs"
            spellCheck={false}
            disabled={busy}
          />
          <p className="text-note text-muted-foreground">
            The code runs in FRIDAY&apos;s sandbox with a clean environment. If it writes files,
            starts programs or opens sockets, FRIDAY raises its tier to match.
          </p>
          {problem ? (
            <p role="alert" className="whitespace-pre-wrap text-destructive">
              {problem}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy || !draft.name.trim()} onClick={() => save()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Save and test
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
