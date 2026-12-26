/**
 * What a colour means, in the theme's own tokens: the one place that maps a tone to its classes, so no page names a
 * fixed colour (emerald, amber, rose) that stays the same when the theme changes.
 */
export type Tone = "primary" | "accent" | "warning" | "magenta" | "destructive" | "muted";

const TEXT: Record<Tone, string> = {
  primary: "text-primary",
  accent: "text-accent",
  warning: "text-warning",
  magenta: "text-magenta",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

const CHIP: Record<Tone, string> = {
  primary: "bg-primary/12 text-primary border-primary/30",
  accent: "bg-accent/12 text-accent border-accent/30",
  warning: "bg-warning/12 text-warning border-warning/30",
  magenta: "bg-magenta/12 text-magenta border-magenta/30",
  destructive: "bg-destructive/12 text-destructive border-destructive/30",
  muted: "bg-muted text-muted-foreground border-border",
};

/** Words in the tone's colour. */
export const toneText = (tone: Tone): string => TEXT[tone];

/** Words, border and a light fill in the tone's colour: a chip, or a note that must stand out. */
export const toneChip = (tone: Tone): string => CHIP[tone];
