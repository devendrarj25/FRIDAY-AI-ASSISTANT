/** What each state of FRIDAY's own work means in colour, in one place for the Self-Management panels. */
import type { Tone } from "@/components/friday/tones";

export const levelTone: Record<string, Tone> = {
  ok: "accent",
  warn: "warning",
  error: "destructive",
  unknown: "muted",
};

export const stateTone: Record<string, Tone> = {
  done: "accent",
  running: "warning",
  "awaiting-approval": "warning",
  failed: "destructive",
  "rolled-back": "warning",
  queued: "muted",
  cancelled: "muted",
  timeout: "destructive",
  paused: "muted",
};

/** The small dot before a step. */
export const stepDot: Record<string, string> = {
  done: "bg-accent",
  running: "bg-warning animate-pulse",
  failed: "bg-destructive",
  skipped: "bg-muted-foreground/50",
  pending: "bg-muted-foreground/25",
};

/** One row of these panels. */
export const TILE = "hud-tile rounded-lg p-3";
