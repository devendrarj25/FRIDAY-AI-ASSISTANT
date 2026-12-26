/** Facts that hold for this project only. A ticked one is read in its chat; a pinned one stands first. */
import { useState } from "react";
import { BookOpen, Star } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/friday/ui";
import {
  projectWorkspaces,
  type ProjectKnowledge as Fact,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { SMALL_BUTTON } from "../tools/tool-button";

export function ProjectKnowledge({ row }: { row: ProjectWorkspace }) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const change = (id: string, patch: Partial<Fact>) =>
    projectWorkspaces.save({
      id: row.id,
      knowledge: row.knowledge.map((fact) => (fact.id === id ? { ...fact, ...patch } : fact)),
    });
  const facts = [...row.knowledge].sort(
    (a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false),
  );
  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          projectWorkspaces.addKnowledge(row.id, { title, text: text.trim(), useInChat: true });
          setTitle("");
          setText("");
          toast.success("Added. Chat in this project uses it.");
        }}
      >
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-label="Title of the fact"
          placeholder="Title"
          className="h-8 max-w-[160px] text-meta"
        />
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="Fact for this project"
          placeholder="Fact for this project only"
          className="h-8 min-w-[200px] flex-1 text-meta"
        />
        <Button
          size="sm"
          type="submit"
          disabled={!text.trim()}
          title={text.trim() ? undefined : "Write the fact first"}
        >
          Add + use in chat
        </Button>
      </form>
      {facts.length ? (
        <ul className="space-y-2 text-meta">
          {facts.map((fact) => (
            <li
              key={fact.id}
              className="flex items-start gap-2 rounded-ctl border border-border px-2 py-1.5"
            >
              <Checkbox
                className="mt-0.5"
                checked={fact.useInChat}
                aria-label={`Use ${fact.title} in chat`}
                onCheckedChange={(on) => change(fact.id, { useInChat: on === true })}
              />
              <span className="min-w-0 flex-1 break-words">
                <strong>{fact.title}</strong> — {fact.text}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-pressed={fact.pinned === true}
                aria-label={`${fact.pinned ? "Unpin" : "Pin"} ${fact.title}`}
                onClick={() => change(fact.id, { pinned: !fact.pinned })}
              >
                <Star className={`size-3.5 ${fact.pinned ? "fill-current text-primary" : ""}`} />
                {fact.pinned ? "Unpin" : "Pin"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-label={`Remove ${fact.title}`}
                onClick={() => {
                  const before = row.knowledge;
                  projectWorkspaces.save({
                    id: row.id,
                    knowledge: before.filter((item) => item.id !== fact.id),
                  });
                  toast.success(`Removed ${fact.title}.`, {
                    action: {
                      label: "Undo",
                      onClick: () => projectWorkspaces.save({ id: row.id, knowledge: before }),
                    },
                  });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={BookOpen}
          title="No facts for this project yet"
          hint="A rate, a contact, a rule of the site: what only this project needs to know."
        />
      )}
    </div>
  );
}
