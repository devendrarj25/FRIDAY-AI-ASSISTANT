/**
 * Write your own tool, or change one you added: a name, one or more actions (each with its tier, a strict JSON-schema
 * for its parameters and an example), and the code that answers them, in JavaScript or Python. The pack is written
 * with every switch off (`toolpacks:write`) and sandbox-tested with each example. Only safe actions are turned on by a
 * passing test; write and exec actions stay off until the owner turns them on in Details, and FRIDAY may raise a tier
 * after reading the code. A test that fails keeps this window open with everything that was typed; a name that is
 * taken is never written over without a yes. A custom pack can never reach a kernel tool.
 */
import { useState } from "react";
import { Loader2, Plus, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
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
import { isDesktopApp } from "@/lib/friday/desktop";
import { SELECT_CLASS } from "./tool-args";
import type { EditRequest } from "../capability/CodePanel";
import {
  TOOL_TEMPLATES,
  diffLines,
  draftFromTemplate,
  isUntouched,
  nextFreeName,
  packDiff,
} from "./tool-authoring";
import {
  buildCustomPack,
  newAction,
  permissionLines,
  type CustomActionDraft,
  type CustomToolDraft,
  type Tier,
  type ToolLanguage,
} from "./tool-model";
import { savePack } from "../capability/save-pack";

export function CustomToolDialog({
  taken,
  onDone,
  edit,
  onClose,
}: {
  /** The ids that are in use, with their names. */
  taken: ReadonlyMap<string, string>;
  /** The list changed; `id` is the tool that was saved and passed. */
  onDone: (id?: string) => void | Promise<void>;
  /** With a tool the dialog is open and edits it; without one it is "New custom tool" behind its button. */
  edit?: EditRequest;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(Boolean(edit));
  const [templateId, setTemplateId] = useState<string>("text");
  const [draft, setDraft] = useState<CustomToolDraft>(
    () => edit?.draft ?? draftFromTemplate("text", "js"),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [asking, setAsking] = useState<Confirm | null>(null);
  /** The copy this window wrote that failed its test: the next save goes over it without a question. */
  const [ownId, setOwnId] = useState<string | null>(null);
  /** What had the focus when an edit opened: it gets it back, as the button of a new tool does on its own. */
  const [opener] = useState(() => (edit ? (document.activeElement as HTMLElement | null) : null));
  const supported = isDesktopApp();

  const patchAction = (index: number, patch: Partial<CustomActionDraft>) =>
    setDraft((current) => ({
      ...current,
      actions: current.actions.map((a, i) => (i === index ? { ...a, ...patch } : a)),
    }));

  const startFrom = (id: string, language: ToolLanguage) => {
    const go = () => {
      setTemplateId(id);
      setDraft((current) => draftFromTemplate(id, language, current));
      setProblem("");
    };
    if (isUntouched(draft, templateId)) {
      go();
      return;
    }
    setAsking({
      title: "Replace what you wrote?",
      lines: ["The actions and the code in this window change to the template. The name stays."],
      confirmLabel: "Replace it",
      destructive: true,
      run: go,
    });
  };

  const close = () => {
    setOpen(false);
    onClose?.();
  };

  const save = async (options: { name?: string; replace?: boolean } = {}) => {
    const wanted = options.name ? { ...draft, name: options.name } : draft;
    if (options.name) setDraft(wanted);
    const built = buildCustomPack(wanted, edit);
    if (!built.ok) {
      setProblem(built.error);
      return;
    }
    const mine = edit?.id === built.id || ownId === built.id;
    const askReplace = (id: string, name: string) =>
      setAsking({
        title: `Replace ${name}?`,
        lines: [
          `${id} is already installed. Replace it and its old version moves to Versions, or keep both under a new name.`,
          ...permissionLines({
            permissions: built.pack["permissions"] as string[],
            actions: wanted.actions.map((a) => ({ name: a.name, risk: a.risk })),
          }),
        ],
        confirmLabel: "Replace",
        destructive: true,
        run: () => void save({ ...options, replace: true }),
        decline: {
          label: "Keep both",
          run: () => void save({ name: nextFreeName(wanted.name, new Set([...taken.keys(), id])) }),
        },
      });
    if (!mine && !options.replace && taken.has(built.id)) {
      askReplace(built.id, taken.get(built.id) ?? built.id);
      return;
    }
    setProblem("");
    setBusy(true);
    try {
      const result = await savePack(built.id, built.pack, {
        ...(mine || options.replace ? { replace: true } : {}),
        reason: edit ? "Edited on the Tools page" : "Written on the Tools page",
      });
      if (result.ok) {
        const changes = edit ? diffLines(packDiff(edit.manifest, built.pack)) : [];
        toast.success(
          `${wanted.name.trim()} passed its sandbox test. Safe actions are on; write and exec actions wait for you in Details.`,
          changes.length ? { description: changes.join("\n") } : undefined,
        );
        setOwnId(null);
        if (!edit) setDraft(draftFromTemplate(templateId, draft.language));
        close();
        await onDone(result.id);
        return;
      }
      if (result.exists) {
        askReplace(result.id, result.name);
        return;
      }
      if (result.written && !edit) setOwnId(result.id);
      setProblem(
        `${result.error}\n${
          result.restored
            ? "The version you had is live again, and your text is still here."
            : result.written
              ? "It is saved but stays off. Fix it here and save again."
              : "Nothing was saved. Your text is still here."
        }`,
      );
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  const python = draft.language === "python";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      {edit ? null : (
        <DialogTrigger asChild>
          <Button size="sm" variant="outline" disabled={!supported}>
            <Wand2 className="size-4" />
            New custom tool
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        className="max-h-[min(92vh,46rem)] max-w-3xl overflow-y-auto bg-card!"
        onCloseAutoFocus={() => opener?.isConnected && opener.focus()}
      >
        <DialogHeader>
          <DialogTitle>{edit ? `Edit ${edit.draft.name}` : "New custom tool"}</DialogTitle>
          <DialogDescription>
            {edit
              ? "The new version is tested in the sandbox with each example before it goes live. If it fails, the version you have keeps running."
              : "Written into tools/custom in your FRIDAY folder, off, then tested in the sandbox with each example. Safe actions turn on when the test passes; write and exec actions wait for you."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-meta">
          {edit ? null : (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-muted-foreground">
                  Start from
                  <select
                    value={templateId}
                    onChange={(event) => startFrom(event.target.value, draft.language)}
                    disabled={busy}
                    className={SELECT_CLASS}
                  >
                    {TOOL_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-muted-foreground">
                  Language
                  <select
                    value={draft.language}
                    onChange={(event) => startFrom(templateId, event.target.value as ToolLanguage)}
                    disabled={busy}
                    className={SELECT_CLASS}
                  >
                    <option value="js">JavaScript</option>
                    <option value="python">Python</option>
                  </select>
                </label>
              </div>
              <p className="text-note text-muted-foreground">
                {TOOL_TEMPLATES.find((t) => t.id === templateId)?.hint}
                {python ? " A Python tool is always rated exec, so it asks before every run." : ""}
              </p>
            </div>
          )}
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
                  disabled={busy || python}
                  className={SELECT_CLASS}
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
                <div className="space-y-1">
                  <p className="label-xs text-muted-foreground" aria-hidden="true">
                    Parameters (JSON schema)
                  </p>
                  <Textarea
                    value={action.params}
                    onChange={(event) => patchAction(index, { params: event.target.value })}
                    aria-label={`Action ${index + 1} parameters (JSON schema)`}
                    className="h-36 font-mono text-xs"
                    spellCheck={false}
                    disabled={busy}
                  />
                </div>
                <div className="space-y-1">
                  <p className="label-xs text-muted-foreground" aria-hidden="true">
                    Example (JSON)
                  </p>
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
                actions: [
                  ...draft.actions,
                  {
                    ...newAction(`action_${draft.actions.length + 1}`),
                    ...(python ? { risk: "exec" as const } : {}),
                  },
                ],
              })
            }
          >
            <Plus className="size-3.5" />
            Add action
          </Button>

          <p className="label-xs text-muted-foreground" aria-hidden="true">
            Code
          </p>
          <Textarea
            value={draft.code}
            onChange={(event) => setDraft({ ...draft, code: event.target.value })}
            aria-label={python ? "Tool code (Python)" : "Tool code (CommonJS)"}
            className="h-64 whitespace-pre font-mono text-xs"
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
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => close()}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy || !draft.name.trim()} onClick={() => save()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Save and test
          </Button>
        </DialogFooter>
        <ConfirmDialog pending={asking} onClose={() => setAsking(null)} />
      </DialogContent>
    </Dialog>
  );
}
