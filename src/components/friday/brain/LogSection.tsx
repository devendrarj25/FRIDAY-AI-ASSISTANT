/** What the brain wrote down while it worked, newest first, with a level filter, a search and a copy. */
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Copy, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { toneText, type Tone } from "@/components/friday/tones";
import { copyText } from "@/lib/friday/clipboard";
import { useBrain } from "@/lib/friday/use-brain";

const LEVELS = [
  { key: "all", label: "All" },
  { key: "ok", label: "Done" },
  { key: "info", label: "Info" },
  { key: "warn", label: "Warnings" },
  { key: "error", label: "Errors" },
] as const;

const TONE: Record<string, Tone> = { ok: "accent", warn: "warning", error: "destructive" };

export function LogSection() {
  const { log } = useBrain();
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const wanted = query.trim().toLowerCase();
  const shown = log.filter(
    (row) =>
      (level === "all" || row.level === level) &&
      (!wanted || row.line.toLowerCase().includes(wanted)),
  );
  const clear = () => {
    setQuery("");
    setLevel("all");
  };
  return (
    <HudPanel
      title="Brain log"
      icon={ScrollText}
      hint={`${shown.length} of ${log.length} lines`}
      className="overflow-visible"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!shown.length}
          title={shown.length ? undefined : "There is no line to copy"}
          onClick={async () =>
            (await copyText(shown.map((row) => `${row.at} ${row.level} ${row.line}`).join("\n")))
              ? toast.success(`${shown.length} lines copied`)
              : toast.error("Copying was blocked")
          }
        >
          <Copy className="size-4" /> Copy
        </Button>
      }
    >
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search the brain log",
          placeholder: "Search the log…",
        }}
        searchRef={searchRef}
        status={{
          value: level,
          onChange: setLevel,
          tabs: LEVELS.map((tab) => ({
            key: tab.key,
            label: `${tab.label} (${tab.key === "all" ? log.length : log.filter((row) => row.level === tab.key).length})`,
          })),
        }}
        filtered={wanted !== "" || level !== "all"}
        onClear={clear}
      />
      {shown.length ? (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data leading-relaxed">
          {shown.map((row) => (
            <div key={row.id} className={toneText(TONE[row.level] ?? "muted")}>
              <span className="text-primary/60">{row.at}</span> {row.line}
            </div>
          ))}
        </pre>
      ) : (
        <EmptyState
          icon={ScrollText}
          title={log.length ? "No line matches" : "Nothing logged yet"}
          hint={log.length ? "Change the search or the level." : "Lines appear as FRIDAY works."}
        />
      )}
    </HudPanel>
  );
}
