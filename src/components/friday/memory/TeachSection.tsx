/** Telling FRIDAY something to keep: the layer, a title and the words, and what each layer is for. */
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FilterTabs, HudPanel } from "@/components/friday/ui";
import { Trouble } from "@/components/friday/capability/DetailsSheet";
import { memoryLayers, type MemoryLayer } from "@/lib/friday/brain-catalog";
import { brain } from "@/lib/friday/brain-engine";
import { vectorIndex } from "@/lib/friday/brain/vector-index";
import { MEMORY_ADDRESS } from "@/lib/friday/memory-sections";
import { setOffRecord } from "@/lib/friday/self/memory-controls";
import { teachDurable } from "@/lib/friday/self/memory-teach";
import { useMemory } from "@/lib/friday/self/use-self";
import { useBrain } from "@/lib/friday/use-brain";
import { usePreferences } from "@/lib/friday/use-preferences";
import { forgetOne } from "./forget-one";
import { memoryRows } from "./memory-rows";

export function TeachSection() {
  const navigate = useNavigate();
  const { memory: records } = useBrain();
  const { items } = useMemory();
  const offRecord = usePreferences().toggles["memIncognito"] === true;
  const [layer, setLayer] = useState<MemoryLayer>("long-term");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [why, setWhy] = useState("");

  const save = () => {
    try {
      const item = teachDurable(layer, title.trim(), text.trim());
      brain.remember(layer, title.trim(), text.trim(), layer === "long-term");
      void vectorIndex.add(`${item.title}\n\n${item.text}`, item.tier, item.title, item.id);
      setTitle("");
      setText("");
      setWhy("");
      toast.success(`Saved to ${item.tier} memory`, {
        action: {
          label: "Open",
          onClick: () =>
            void navigate({
              to: MEMORY_ADDRESS.path,
              search: MEMORY_ADDRESS.link({ section: "memories", item: item.id }).search as never,
            }),
        },
      });
    } catch (error) {
      setWhy(`Not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const taught = memoryRows(items, records)
    .filter((row) => row.source === "teach")
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <HudPanel title="Teach FRIDAY" hint="kept until you forget it">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <FilterTabs
            label="Layer"
            tabs={memoryLayers.map((row) => ({ key: row.id, label: row.id }))}
            value={layer}
            onChange={(key) => setLayer(key as MemoryLayer)}
          />
          <p className="text-note text-muted-foreground">
            {memoryLayers.find((row) => row.id === layer)?.note}
          </p>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Title"
            aria-label="Title"
            className="bg-surface text-sm"
          />
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="What should FRIDAY remember?"
            aria-label="What should FRIDAY remember?"
            className="min-h-32 bg-surface text-sm"
          />
          {why ? <Trouble>{why}</Trouble> : null}
          {offRecord ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-warning">
              Off the record is on, so nothing is kept.
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  setOffRecord(false);
                  toast.success("On the record again");
                }}
              >
                Turn it off
              </Button>
            </p>
          ) : null}
          <Button
            size="sm"
            type="submit"
            disabled={!title.trim() || !text.trim() || offRecord}
            title={
              offRecord
                ? "Off the record is on: nothing is remembered"
                : title.trim() && text.trim()
                  ? undefined
                  : "Write a title and what she should remember"
            }
          >
            Save to memory
          </Button>
          <p className="text-note text-muted-foreground">
            How she should work belongs into the rule book: Brain, tab Rules.
          </p>
        </form>
      </HudPanel>
      <div className="space-y-4">
        <HudPanel title="Layers">
          <ul className="space-y-2">
            {memoryLayers.map((row) => (
              <li key={row.id}>
                <p className="text-xs text-foreground">
                  {row.label}{" "}
                  <span className="text-meta-sm text-primary">
                    {records.filter((m) => m.layer === row.id).length}
                  </span>
                </p>
                <p className="text-meta-sm text-muted-foreground">{row.note}</p>
              </li>
            ))}
          </ul>
        </HudPanel>
        <HudPanel title="Taught last">
          {taught.length ? (
            <ul className="space-y-2">
              {taught.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-foreground" title={row.text}>
                    {row.title}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-note"
                    aria-label={`Forget ${row.title}`}
                    onClick={() => forgetOne(row)}
                  >
                    Forget
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-muted-foreground">You have not taught her anything yet.</p>
          )}
        </HudPanel>
      </div>
    </div>
  );
}
