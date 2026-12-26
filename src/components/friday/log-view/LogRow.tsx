/** One line of a log: time, level, where it came from, what it says. */
import { toneText } from "@/components/friday/tones";
import type { LogLine } from "@/lib/friday/log-stream";
import { LEVEL_TONE } from "./log-words";

export function LogWords({ line, times = 1 }: { line: LogLine; times?: number }) {
  return (
    <>
      <span className="text-muted-foreground">{line.at}</span>{" "}
      <span className={toneText(LEVEL_TONE[line.level])}>{`[${line.level}]`}</span>{" "}
      <span className="text-accent">{line.source}</span> <span>{line.message}</span>
      {times > 1 ? <span className="text-primary"> ×{times}</span> : null}
    </>
  );
}
