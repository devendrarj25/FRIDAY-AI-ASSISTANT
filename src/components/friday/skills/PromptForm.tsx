/** A prompt as a form: its name, its word in chat, what it works on and the request with the parts that change. */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Save, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import { askText } from "@/lib/friday/ask-owner";
import {
  fieldNames,
  promptLibrary,
  type PromptMaterial,
  type SavedPrompt,
} from "@/lib/friday/prompt-library";
import type { PromptsLive } from "./use-prompts";

type Draft = {
  name: string;
  keyword: string;
  category: string;
  about: string;
  kind: "prompt" | "text";
  material: PromptMaterial;
  text: string;
};
const draftOf = (from: Partial<SavedPrompt>): Draft => ({
  name: from.name ?? "",
  keyword: from.keyword ?? "",
  category: from.category ?? "mine",
  about: from.about ?? "",
  kind: from.kind ?? "prompt",
  material: from.material ?? "maybe",
  text: from.text ?? "",
});

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="label-xs text-muted-foreground">{label}</span>
      {children}
      {hint ? <span className="block text-note text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export function PromptForm({
  prompt,
  start = {},
  live,
  onChanged,
  onSaved,
}: {
  prompt: SavedPrompt | null;
  start?: Partial<SavedPrompt>;
  live: PromptsLive;
  onChanged: (unsaved: boolean) => void;
  onSaved: (id: string) => void;
}) {
  const first = useMemo(() => draftOf(prompt ?? start), [prompt, start]);
  const [draft, setDraft] = useState<Draft>(first);
  const [goal, setGoal] = useState("");
  const [writing, setWriting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const changed =
    JSON.stringify(draft) !== JSON.stringify(first) || (!prompt && Boolean(start.text));

  const set = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setProblem("");
    onChanged(JSON.stringify(next) !== JSON.stringify(first));
  };
  const insert = (piece: string) => {
    const box = textRef.current;
    const at = box?.selectionStart ?? draft.text.length;
    set({ text: `${draft.text.slice(0, at)}${piece}${draft.text.slice(box?.selectionEnd ?? at)}` });
    // After the box holds the new words.
    window.setTimeout(() => {
      box?.focus();
      box?.setSelectionRange(at + piece.length, at + piece.length);
    });
  };

  const write = async () => {
    if (!goal.trim() || !live.library) return;
    setWriting(true);
    try {
      const { writePrompt } = await import("@/lib/friday/brain/prompt-manager");
      const made = await writePrompt(goal, live.library, prompt ? { before: prompt } : {});
      if (prompt && !made.byModel) {
        toast.error("No model answered, so nothing was changed. Connect one on the Models page.");
        return;
      }
      set(
        prompt
          ? { text: made.text }
          : {
              name: draft.name || made.name,
              about: made.about,
              category: live.categories.some((one) => one.key === made.category)
                ? made.category
                : "mine",
              material: made.material,
              text: made.text,
            },
      );
      setGoal("");
      if (made.byModel) toast.success("Written. Read it, then save.");
      else toast.info("No model answered, so this is a short version from your words.");
    } finally {
      setWriting(false);
    }
  };

  const save = async (overwrite = false) => {
    setSaving(true);
    try {
      const done = await live.hold("save", () =>
        promptLibrary.save({
          ...draft,
          ...(prompt ? { id: prompt.id } : {}),
          ...(overwrite ? { overwrite: true } : {}),
        }),
      );
      if (!done.ok) {
        setProblem(done.error || "It was not saved.");
        return;
      }
      onChanged(false);
      toast.success(`Saved ${done.name}.${done.keyword ? ` In chat it is /${done.keyword}.` : ""}`);
      onSaved(done.id ?? "");
    } finally {
      setSaving(false);
    }
  };

  const fields = fieldNames(draft.text);
  const busy = writing || saving;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="space-y-1.5 rounded-ctl border border-primary/20 p-2.5">
        <label className="label-xs text-muted-foreground" htmlFor="prompt-goal">
          {prompt ? "Say what should be different" : "Let FRIDAY write it: say what it should do"}
        </label>
        <div className="flex gap-2">
          <Input
            id="prompt-goal"
            value={goal}
            disabled={busy}
            placeholder={
              prompt
                ? "for example: always answer in a table"
                : "for example: turn my rough site notes into a mail for the client"
            }
            className="h-8 text-xs"
            onChange={(event) => setGoal(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void write();
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !goal.trim()}
            onClick={() => write()}
          >
            {writing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Sparkles className="size-4" />
            )}
            {writing ? "Writing…" : prompt ? "Change it" : "Write it"}
          </Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Row label="Name">
          <Input
            value={draft.name}
            maxLength={80}
            disabled={busy}
            className="h-8 text-xs"
            onChange={(event) => set({ name: event.target.value })}
          />
        </Row>
        <Row label="Word in chat, after /" hint="Empty: FRIDAY takes it from the name.">
          <Input
            value={draft.keyword}
            maxLength={40}
            disabled={busy}
            placeholder="for example weekly-report"
            className="h-8 font-mono text-xs"
            onChange={(event) => set({ keyword: event.target.value.replace(/\s/g, "-") })}
          />
        </Row>
        <Row label="Kind">
          <select
            value={draft.kind}
            disabled={busy}
            className={`${SELECT_CLASS} w-full`}
            onChange={(event) => set({ kind: event.target.value as Draft["kind"] })}
          >
            <option value="prompt">Prompt: FRIDAY answers it</option>
            <option value="text">Text: filled in and copied</option>
          </select>
        </Row>
        <Row label="Category">
          <select
            value={draft.category}
            disabled={busy}
            className={`${SELECT_CLASS} w-full`}
            onChange={(event) => set({ category: event.target.value })}
          >
            {live.categories.map((one) => (
              <option key={one.key} value={one.key}>
                {one.label}
              </option>
            ))}
          </select>
        </Row>
        {draft.kind === "prompt" ? (
          <Row label="Works on">
            <select
              value={draft.material}
              disabled={busy}
              className={`${SELECT_CLASS} w-full`}
              onChange={(event) => set({ material: event.target.value as PromptMaterial })}
            >
              <option value="text">A text or file, always</option>
              <option value="maybe">A text or file when I give one</option>
              <option value="none">My words only</option>
            </select>
          </Row>
        ) : null}
        <Row label="What it gives, in one line">
          <Input
            value={draft.about}
            maxLength={200}
            disabled={busy}
            className="h-8 text-xs"
            onChange={(event) => set({ about: event.target.value })}
          />
        </Row>
      </div>
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="label-xs mr-auto text-muted-foreground" htmlFor="prompt-text">
            {draft.kind === "text" ? "The text" : "The request"}
          </label>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={busy}
            title="A part that changes each time; you are asked for it"
            onClick={async () => {
              const name = await askText({
                title: "A part that changes",
                label: "What is it called?",
                placeholder: "customer",
                lines: [
                  "FRIDAY asks for it when you use the prompt. Add “=usual value” when there is one.",
                ],
                confirmLabel: "Put it in",
                check: (value) => (/[{}|]/.test(value) ? "Use only words." : ""),
              });
              if (name?.trim()) insert(`{field:${name.trim()}}`);
            }}
          >
            + Part to fill in
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={busy}
            onClick={() => insert("{date}")}
          >
            + Date
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={busy}
            title="What you copied last, put in when it is used"
            onClick={() => insert("{clipboard}")}
          >
            + What I copied
          </Button>
        </div>
        <Textarea
          id="prompt-text"
          ref={textRef}
          value={draft.text}
          disabled={busy}
          spellCheck={false}
          className="h-56 font-mono text-xs"
          onChange={(event) => set({ text: event.target.value })}
        />
        <p className="text-note text-muted-foreground">
          {fields.length ? `Asks for: ${fields.join(", ")}.` : "Asks for nothing."}
          {draft.kind === "prompt" && draft.material !== "none"
            ? " The text or file it works on goes beside it; write “the text I gave”."
            : ""}
        </p>
      </div>
      {problem ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span className="min-w-0 break-words">{problem}</span>
          {/is already saved/.test(problem) && !prompt ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => save(true)}
            >
              Replace that one
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="submit"
          disabled={busy || !draft.name.trim() || !draft.text.trim() || !changed}
        >
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Save
        </Button>
        {prompt ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || !changed}
            onClick={() => {
              setDraft(first);
              setProblem("");
              onChanged(false);
            }}
          >
            Undo my changes
          </Button>
        ) : null}
        {prompt?.origin === "friday" ? (
          <span className="text-note text-muted-foreground">
            Saving makes your version. The one that ships is kept, and you can put it back.
          </span>
        ) : null}
      </div>
    </form>
  );
}
