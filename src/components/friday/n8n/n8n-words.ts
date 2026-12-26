/** What n8n's own words mean on this page. Pure. */
import type { Tone } from "@/components/friday/tones";

export const executionTone = (status: string): Tone =>
  /^success$/i.test(status)
    ? "accent"
    : /^(error|crashed|failed)$/i.test(status)
      ? "destructive"
      : /^(waiting|running|new)$/i.test(status)
        ? "primary"
        : "muted";
