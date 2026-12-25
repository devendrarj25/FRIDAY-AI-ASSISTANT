/** The Tools page's small button, in every variant. */

const SMALL = "h-7 px-2 text-note";

/**
 * `text-note` is a size, but the class merge in `cn` reads it as a colour and drops the filled button's own text
 * colour, which left dark words on a dark button in Daylight. The filled variants name it again, marked important so
 * the merge keeps both.
 */
const FILLED: Record<string, string> = {
  default: "text-primary-foreground!",
  destructive: "text-destructive-foreground!",
};

export const smallButton = (
  variant: "default" | "destructive" | "outline" | "ghost" = "outline",
) => (FILLED[variant] ? `${SMALL} ${FILLED[variant]}` : SMALL);
