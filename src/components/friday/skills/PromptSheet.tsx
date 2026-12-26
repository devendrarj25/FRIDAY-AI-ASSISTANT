/**
 * One prompt opened over the list: Use (its fields, the text or file it works on, the answer), Text (change it) and
 * About. With no prompt it is the form for a new one.
 */
import { useState } from "react";
import { EyeOff, FileDown, Loader2, Pin, PinOff, Puzzle, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import type { SavedPrompt } from "@/lib/friday/prompt-library";
import { PromptForm } from "./PromptForm";
import { PromptUse } from "./PromptUse";
import type { PromptsLive } from "./use-prompts";

export type PromptTab = "use" | "text" | "about";
const TABS: { key: PromptTab; label: string }[] = [
  { key: "use", label: "Use" },
  { key: "text", label: "Text" },
  { key: "about", label: "About" },
];

const WORKS: Record<SavedPrompt["material"], string> = {
  text: "a text or a file you give it",
  maybe: "your words, and a text or a file when you give one",
  none: "your words only",
};

function About({ prompt, live }: { prompt: SavedPrompt; live: PromptsLive }) {
  const category = live.categories.find((one) => one.key === prompt.category)?.label ?? "Mine";
  const facts: [string, string][] = [
    [
      "Where it is from",
      prompt.origin === "friday"
        ? "comes with FRIDAY"
        : prompt.base
          ? "your version of one that comes with FRIDAY"
          : "yours",
    ],
    ["Category", category],
    [
      "In chat",
      prompt.keyword ? `/${prompt.keyword}` : "it has no word yet; give it one under Text",
    ],
    ["By voice", `“use the ${prompt.name} prompt”`],
    ...(prompt.names.length
      ? ([["Also called", prompt.names.join(", ")]] as [string, string][])
      : []),
    [
      "Works on",
      prompt.kind === "text" ? "nothing: it is filled in and copied" : WORKS[prompt.material],
    ],
    [
      "Asks for",
      prompt.fields.length ? prompt.fields.map((field) => field.name).join(", ") : "nothing",
    ],
    ["Used", `${prompt.uses} ${prompt.uses === 1 ? "time" : "times"}`],
  ];
  return (
    <dl className="divide-y divide-border/60">
      {facts.map(([name, value]) => (
        <div key={name} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-note text-muted-foreground">{name}</dt>
          <dd className="break-words text-sm text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PromptSheet({
  prompt,
  start,
  tab,
  onTab,
  live,
  onClose,
  onSaved,
}: {
  prompt: SavedPrompt | null;
  /** What a new prompt starts with. */
  start?: Partial<SavedPrompt>;
  tab: PromptTab;
  onTab: (tab: PromptTab) => void;
  live: PromptsLive;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  /** The form holds something that is not saved. */
  const [unsaved, setUnsaved] = useState(false);
  const leave = async (go: () => void) => {
    if (
      unsaved &&
      !(await askConfirm({
        title: "Leave without saving?",
        lines: ["What you changed in this prompt is not saved yet."],
        confirmLabel: "Leave",
        destructive: true,
      }))
    )
      return;
    setUnsaved(false);
    go();
  };
  const busy = prompt ? live.working(prompt.id) : false;

  return (
    <DetailsSheet
      title={prompt ? prompt.name : "New prompt"}
      summary={
        prompt
          ? prompt.about || "Your own."
          : "A request you use again and again. FRIDAY can write it from one sentence, or write it yourself."
      }
      badges={
        prompt ? (
          <>
            {prompt.keyword ? (
              <span className="font-mono text-note text-primary">/{prompt.keyword}</span>
            ) : null}
            {prompt.origin === "mine" ? (
              <StatusPill label={prompt.base ? "your version" : "yours"} tone="accent" />
            ) : null}
            {prompt.hidden ? <StatusPill label="hidden" tone="muted" /> : null}
          </>
        ) : null
      }
      header={
        prompt ? (
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() => void live.mark(prompt, { pinned: !prompt.pinned })}
            >
              {prompt.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
              {prompt.pinned ? "Unpin" : "Pin"}
            </Button>
            {prompt.kind === "prompt" ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={live.working(`skill:${prompt.id}`)}
                title="A skill is a method FRIDAY finds and follows by herself"
                onClick={() => void live.makeSkill(prompt)}
              >
                {live.working(`skill:${prompt.id}`) ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Puzzle className="size-3.5" />
                )}
                Make a skill
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={live.working("export")}
              onClick={() => void live.exportFile([prompt.id])}
            >
              <FileDown className="size-3.5" />
              Export
            </Button>
            {prompt.hidden ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy}
                onClick={() => void live.mark(prompt, { hidden: false })}
              >
                <RotateCcw className="size-3.5" />
                Show again
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy}
                onClick={() =>
                  void live.remove(prompt).then((gone) => {
                    if (gone && !prompt.base) onClose();
                  })
                }
              >
                {prompt.origin === "friday" ? (
                  <EyeOff className="size-3.5" />
                ) : prompt.base ? (
                  <RotateCcw className="size-3.5" />
                ) : (
                  <Trash2 className="size-3.5" />
                )}
                {prompt.origin === "friday"
                  ? "Hide"
                  : prompt.base
                    ? "Put the original back"
                    : "Delete"}
              </Button>
            )}
          </div>
        ) : null
      }
      tabs={prompt ? TABS : [{ key: "text", label: "Text" }]}
      value={prompt ? tab : "text"}
      onTab={(next) => void leave(() => onTab(next as PromptTab))}
      onClose={() => void leave(onClose)}
      idPrefix="prompt"
    >
      {prompt && tab === "use" ? (
        <PromptUse prompt={prompt} onUsed={() => void live.reload()} />
      ) : prompt && tab === "about" ? (
        <About prompt={prompt} live={live} />
      ) : (
        <PromptForm
          key={prompt?.text ?? "new"}
          prompt={prompt}
          {...(start ? { start } : {})}
          live={live}
          onChanged={setUnsaved}
          onSaved={onSaved}
        />
      )}
    </DetailsSheet>
  );
}
