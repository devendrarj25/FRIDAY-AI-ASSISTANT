/** Give an agent work: who, what, and where. It looks first; what it would change waits for a yes in its run. */
import { useId, useState } from "react";
import { FolderOpen, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GrowingText } from "@/components/friday/GrowingText";
import { pickFolder } from "@/lib/friday/desktop";
import { agentMemory } from "@/lib/friday/self/agent-memory";
import { SELECT_CLASS } from "../tools/tool-args";
import type { AgentsPage } from "./use-agent-work";

const CHIP =
  "friday-btn rounded-ctl border border-primary/25 px-1.5 py-0.5 text-left text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

export function StartBox({
  page,
  agentId,
  onStarted,
}: {
  page: AgentsPage;
  /** The one agent this box is for; without it the owner picks. */
  agentId?: string;
  onStarted?: (runId: string) => void;
}) {
  const work = page.extra;
  const id = useId();
  const [picked, setPicked] = useState("");
  const [goal, setGoal] = useState("");
  const [folder, setFolder] = useState("");
  const [starting, setStarting] = useState(false);
  const who = agentId ?? picked;
  const row = page.byId.get(who);
  const spec = work.agentOf(who)?.spec;
  const phrases = (row?.phrases ?? []).slice(0, 4);
  const usual = agentMemory.choice(who).folder ?? spec?.folder.default ?? "";
  const start = async () => {
    if (!who || starting) return;
    setStarting(true);
    try {
      const run = await work.start({
        agentId: who,
        goal,
        ...(folder.trim() ? { folder: folder.trim() } : {}),
      });
      if (run) {
        setGoal("");
        onStarted?.(run);
      }
    } finally {
      setStarting(false);
    }
  };
  const blocked = !page.supported || starting || work.halted;
  return (
    <form
      className="space-y-2 text-meta"
      aria-label="Give an agent work"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {agentId ? null : (
          <select
            aria-label="Agent to run"
            value={picked}
            disabled={blocked}
            className={`${SELECT_CLASS} max-w-[16rem]`}
            onChange={(event) => setPicked(event.target.value)}
          >
            <option value="">Pick an agent</option>
            {[...page.rows]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
          </select>
        )}
        <GrowingText
          id={agentId ? "tool-test-input" : `${id}-goal`}
          value={goal}
          disabled={blocked}
          aria-label="What it should do"
          placeholder={phrases[0] ? `For example: ${phrases[0]}` : "What should it do?"}
          className="min-w-[14rem] flex-[2]"
          onChange={(event) => setGoal(event.target.value)}
        />
        <Input
          value={folder}
          disabled={blocked}
          aria-label="Folder to work in (optional)"
          placeholder={usual ? `Folder: ${usual}` : "Folder (optional)"}
          className="h-8 min-w-[9rem] flex-1 text-xs"
          onChange={(event) => setFolder(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 px-2.5"
          aria-label="Choose a folder"
          title="Choose a folder"
          disabled={blocked}
          onClick={() => {
            void pickFolder().then((path) => {
              if (path) setFolder(path);
            });
          }}
        >
          <FolderOpen className="size-4" />
        </Button>
        <Button
          type="submit"
          size="sm"
          className="h-8"
          disabled={blocked || !who}
          title={who ? undefined : "Pick an agent first"}
        >
          {starting ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-3.5" />}
          Run agent
        </Button>
      </div>
      {phrases.length ? (
        <p className="flex flex-wrap items-center gap-1.5 text-note text-muted-foreground">
          Try
          {phrases.map((phrase) => (
            <button
              key={phrase}
              type="button"
              className={CHIP}
              disabled={blocked}
              onClick={() => setGoal(phrase)}
            >
              {phrase}
            </button>
          ))}
        </p>
      ) : null}
      <p className="text-note text-muted-foreground">
        {work.halted
          ? "Stop everything is on, so no agent runs. Resume FRIDAY to run one."
          : "It looks first. Anything it would change waits in its run, and you tick what it may do."}
      </p>
    </form>
  );
}
