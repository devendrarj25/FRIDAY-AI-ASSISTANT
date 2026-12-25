/** The dialog of one question from `askConfirm` or `askText`. Loaded with the first question. */
import { ConfirmDialog } from "@/components/friday/install/ConfirmDialog";
import { PromptDialog } from "@/components/friday/PromptDialog";
import type { OwnerQuestion } from "@/lib/friday/ask-owner";

export default function OwnerQuestionDialog({ question }: { question: OwnerQuestion }) {
  if (question.kind === "text")
    return <PromptDialog ask={question.ask} onAnswer={question.answer} />;
  const { ask, answer } = question;
  return (
    <ConfirmDialog
      pending={{
        title: ask.title,
        lines: ask.lines ?? [],
        confirmLabel: ask.confirmLabel,
        ...(ask.destructive ? { destructive: true } : {}),
        ...(ask.cancelLabel
          ? { decline: { label: ask.cancelLabel, run: () => answer(false) } }
          : {}),
        run: () => answer(true),
      }}
      // The dialog closes first and runs the yes right after it: a no waits one step, and an answered question stays
      // answered.
      onClose={() => queueMicrotask(() => answer(false))}
    />
  );
}
