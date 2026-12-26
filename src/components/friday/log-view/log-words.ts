/** The colour and the word of each log level. */
import type { Tone } from "@/components/friday/tones";
import type { LogLevel } from "@/lib/friday/log-stream";

export const LEVEL_TONE: Record<LogLevel, Tone> = {
  error: "destructive",
  warn: "warning",
  info: "muted",
  debug: "accent",
};
export const LEVEL_WORD: Record<LogLevel, string> = {
  error: "Error",
  warn: "Warning",
  info: "Info",
  debug: "Debug",
};
