/** One log line in full, with what every source wrote just before and after it. */
import { useState } from "react";
import { Copy, ListFilter, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { lineText, linesAround, type LogLine } from "@/lib/friday/log-stream";
import { cn } from "@/lib/utils";
import { LogWords } from "./LogRow";
import { LEVEL_TONE, LEVEL_WORD } from "./log-words";

export function LineDetails({
  line,
  lines,
  onCopy,
  onAsk,
  onSource,
  onClose,
}: {
  line: LogLine;
  lines: readonly LogLine[];
  onCopy: (text: string, what: string) => void;
  onAsk: (line: LogLine) => void;
  onSource: (source: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("around");
  const near = linesAround(lines, line.id);
  return (
    <DetailsSheet
      title={`${LEVEL_WORD[line.level]} from ${line.source}`}
      badges={<StatusPill label={line.level} tone={LEVEL_TONE[line.level]} />}
      summary={`Written at ${line.at}`}
      idPrefix="log-line"
      backTo={`[data-log-line="${line.id}"]`}
      tabs={[
        { key: "around", label: "Around it", count: near.length },
        { key: "line", label: "Full line" },
      ]}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      header={
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => onCopy(lineText(line), "The line")}
          >
            <Copy className="size-3.5" /> Copy line
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => onCopy(near.map(lineText).join("\n"), `${near.length} lines`)}
          >
            <Copy className="size-3.5" /> Copy with context
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => onSource(line.source)}
          >
            <ListFilter className="size-3.5" /> Only {line.source}
          </Button>
          <Button size="sm" className={SMALL_BUTTON} onClick={() => onAsk(line)}>
            <MessageSquare className="size-3.5" /> Ask FRIDAY about it
          </Button>
        </div>
      }
    >
      {tab === "around" ? (
        <div className="rounded-ctl bg-background p-2 font-mono text-xs leading-relaxed">
          {near.map((row) => (
            <p
              key={row.id}
              aria-current={row.id === line.id ? "true" : undefined}
              className={cn(
                "break-words rounded-ctl px-1",
                row.id === line.id && "border border-primary/40 bg-primary/10",
              )}
            >
              <LogWords line={row} />
            </p>
          ))}
        </div>
      ) : (
        <pre className="whitespace-pre-wrap break-words rounded-ctl bg-background p-3 font-mono text-xs leading-relaxed">
          {line.message}
        </pre>
      )}
    </DetailsSheet>
  );
}
