/**
 * The custom instructions and the personality notes of Settings, open in the rule book. Same store, one text: what is
 * saved here is what Settings shows. Their lines can become rules, which can be switched and placed one by one.
 */
import { useState } from "react";
import { toast } from "sonner";
import { ListPlus, Settings2 } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { askConfirm } from "@/lib/friday/ask-owner";
import { identity, INSTRUCTIONS_CAP, VOICE_INSTRUCTION_CHARS } from "@/lib/friday/brain/identity";
import { createRule, readRulesFile } from "@/lib/friday/brain/rule-book";
import { NOTES, type NoteKey } from "./rule-notes";

export function InstructionsSheet({ note, onClose }: { note: NoteKey; onClose: () => void }) {
  const navigate = useNavigate();
  const spec = NOTES[note];
  const [saved, setSaved] = useState(spec.read);
  const [text, setText] = useState(saved);
  const lines = readRulesFile(text).rules;

  const close = async () => {
    if (
      text !== saved &&
      !(await askConfirm({
        title: "Leave without saving?",
        lines: ["What you changed here is not saved yet."],
        confirmLabel: "Leave",
        cancelLabel: "Go on",
      }))
    )
      return;
    onClose();
  };

  const makeRules = async () => {
    const yes = await askConfirm({
      title: `Make ${lines.length} rule${lines.length === 1 ? "" : "s"} of these lines?`,
      lines: [
        ...lines.slice(0, 5).map((line) => line.text),
        ...(lines.length > 5 ? [`and ${lines.length - 5} more`] : []),
        `Each one is on afterwards, and ${spec.title.toLowerCase()} are emptied so nothing is said twice.`,
      ],
      confirmLabel: "Make rules",
    });
    if (!yes) return;
    const made = lines.flatMap((line) => {
      const out = createRule({ text: line.text });
      return out.ok ? [out] : [];
    });
    // Only what became a rule may leave the text.
    if (made.length !== lines.length) {
      toast.error(`${made.length} of ${lines.length} lines became rules. The text stays as it is.`);
      return;
    }
    const before = saved;
    spec.write("");
    toast.success(`${made.length} rule${made.length === 1 ? "" : "s"} added and on`, {
      action: {
        label: "Undo",
        onClick: () => {
          for (const row of made) if (!row.known) identity.removeRule(row.rule.id);
          spec.write(before);
        },
      },
    });
    onClose();
  };

  return (
    <DetailsSheet
      title={spec.title}
      summary={spec.summary}
      header={
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate({ to: "/settings", search: { section: "ai" } as never })}
          >
            <Settings2 className="size-4" /> Open AI Settings
          </Button>
        </div>
      }
      tabs={[{ key: "text", label: "Text" }]}
      value="text"
      onTab={() => undefined}
      onClose={() => void close()}
      idPrefix="instructions-sheet"
      focusId="instructions-text"
    >
      <div className="space-y-3">
        <Textarea
          id="instructions-text"
          value={text}
          maxLength={INSTRUCTIONS_CAP}
          onChange={(event) => setText(event.target.value)}
          aria-label={spec.title}
          placeholder={spec.placeholder}
          className="min-h-48 bg-surface text-sm"
        />
        <p className="text-note text-muted-foreground">
          {text.length} of {INSTRUCTIONS_CAP} characters.{" "}
          {text.length > VOICE_INSTRUCTION_CHARS
            ? `In Auto mode only the first ${VOICE_INSTRUCTION_CHARS} are read: as rules every line is kept.`
            : "Read with every answer, in chat and in Auto mode."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={text === saved}
            onClick={() => {
              const before = saved;
              spec.write(text);
              setSaved(text);
              toast.success("Saved. Settings shows the same text.", {
                action: { label: "Undo", onClick: () => spec.write(before) },
              });
              onClose();
            }}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!lines.length || text !== saved}
            title={
              text !== saved
                ? "Save the text first"
                : lines.length
                  ? undefined
                  : "There is no line to make a rule of"
            }
            onClick={() => void makeRules()}
          >
            <ListPlus className="size-4" /> Make rules of the lines
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void close()}>
            Cancel
          </Button>
        </div>
      </div>
    </DetailsSheet>
  );
}
