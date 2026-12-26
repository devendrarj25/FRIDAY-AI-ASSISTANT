import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * FRIDAY's caption classes (styles.css) set a size, not a colour. The merge did not know them and read each as one more
 * text colour, so `cn("text-primary-foreground", "text-note")` lost the colour. They are a group of their own here: a
 * colour that stands before a caption is always kept.
 *
 * A colour that stands AFTER a caption still takes the caption's place, exactly as before: many chips and labels were
 * drawn, and approved, at the size that gives. To have both, name the colour first and the caption last.
 */
const merge = extendTailwindMerge<"friday-caption">({
  extend: {
    classGroups: {
      "friday-caption": [{ text: ["meta", "meta-sm", "data", "data-sm", "note", "note-sm"] }],
    },
    conflictingClassGroups: { "text-color": ["friday-caption"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
