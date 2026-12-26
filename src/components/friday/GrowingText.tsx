/**
 * A text field that looks like the one-line fields around it and keeps the lines of what is pasted into it. A plain
 * one-line input drops every line break, so notes, a mail or a list pasted there arrived as one line. It grows with its
 * text; Enter still sends the form (or calls `onEnter`), Shift+Enter starts a new line.
 */
import type { ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function GrowingText({
  className,
  onEnter,
  ...props
}: Omit<ComponentProps<"textarea">, "rows" | "onKeyDown"> & { onEnter?: () => void }) {
  return (
    <Textarea
      {...props}
      rows={1}
      className={cn(
        "field-sizing-content max-h-48 min-h-8 resize-none overflow-y-auto py-[7px] text-xs md:text-xs",
        className,
      )}
      onKeyDown={(event) => {
        // The Enter that ends a word of an input method (Hindi typing) belongs to that word.
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (onEnter) onEnter();
        else event.currentTarget.form?.requestSubmit();
      }}
    />
  );
}
