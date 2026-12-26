/**
 * The owner's prompts in the chat box: in the Commands menu, and as he types "/". The library is read the first time one
 * of the two is opened; nothing is sent here, a press only puts "/word " into the box.
 */
import { useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { byUse, promptStore } from "@/lib/friday/prompt-library";
import { promptsTyped, usable } from "./prompt-slash";

const IN_MENU = 8;

const useLibrary = () =>
  useSyncExternalStore(promptStore.subscribe, promptStore.get, promptStore.get).library;

/** The part of the Commands menu under the fixed commands. */
export function PromptMenu({ onPick }: { onPick: (command: string) => void }) {
  const navigate = useNavigate();
  const library = useLibrary();
  const prompts = (library?.prompts ?? []).filter(usable).sort(byUse).slice(0, IN_MENU);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Prompts</DropdownMenuLabel>
      {prompts.map((prompt) => (
        <DropdownMenuItem key={prompt.id} onSelect={() => onPick(`/${prompt.keyword} `)}>
          <span className="font-mono text-xs text-primary">/{prompt.keyword}</span>
          <span className="ml-2 truncate text-note text-muted-foreground">{prompt.name}</span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem
        onSelect={() => void navigate({ to: "/skills", search: { section: "prompts" } as never })}
      >
        All prompts
        {library ? (
          <span className="ml-auto text-meta-sm text-muted-foreground">
            {library.prompts.filter(usable).length}
          </span>
        ) : null}
      </DropdownMenuItem>
    </>
  );
}

/** Under the box while "/…" is typed: the prompts that fit, one press each. */
export function PromptsAsTyped({
  typed,
  onPick,
}: {
  typed: string;
  onPick: (command: string) => void;
}) {
  const library = useLibrary();
  const fits = promptsTyped(library?.prompts ?? [], typed);
  if (!fits.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1" role="group" aria-label="Prompts">
      <span className="text-meta-sm uppercase tracking-wider text-muted-foreground">prompts</span>
      {fits.map((prompt) => (
        <button
          key={prompt.id}
          type="button"
          title={prompt.about || prompt.name}
          aria-label={`Use the prompt ${prompt.name}`}
          onClick={() => onPick(`/${prompt.keyword} `)}
          className="flex items-center gap-1 rounded-ctl border border-primary/25 bg-surface px-1.5 py-0.5 text-meta-sm text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        >
          <span className="font-mono text-primary">/{prompt.keyword}</span>
          {prompt.name}
        </button>
      ))}
    </div>
  );
}
