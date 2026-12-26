/** "Create and test": FRIDAY writes a new item from a sentence, with every step shown live, and the Test box. */
import { useState, type ReactNode } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { forgeTool } from "@/lib/friday/brain/tool-forge";
import { SELECT_CLASS } from "../tools/tool-args";
import type { Tier } from "../tools/tool-model";
import type { CapabilityKind } from "./capability-model";
import { ForgeProgress } from "./ForgeProgress";
import { useForging } from "./use-forging";
import { aWord, useWords } from "./words";

export function CreatePanel({
  kind,
  supported,
  categories,
  examples = [],
  pickRisk,
  onOpen,
  refresh,
  children,
}: {
  kind: CapabilityKind;
  supported: boolean;
  /** The groups a new item may go into; none hides the choice. */
  categories: string[];
  /** Sentences that work as they are; a press puts one in the box. */
  examples?: readonly string[];
  /** The owner names the risk first (the code can only raise it). */
  pickRisk: boolean;
  onOpen: (id: string) => void;
  refresh: () => Promise<unknown>;
  /** The Test box, while no item is open. */
  children?: ReactNode;
}) {
  const words = useWords();
  const [forgeGoal, setForgeGoal] = useState("");
  const [category, setCategory] = useState("custom");
  const [risk, setRisk] = useState<Tier>("safe");
  const forging = useForging(kind);

  const onForge = async () => {
    const goal = forgeGoal.trim();
    if (!goal || forging || !supported) return;
    const failed = `The ${words.one} could not be created.`;
    try {
      const run = await forgeTool({
        goal,
        ...(kind === "tools" ? {} : { tree: kind }),
        ...(categories.length ? { category } : {}),
        ...(pickRisk ? { risk } : {}),
      });
      if (run.stage !== "done") {
        toast.error(run.error || failed);
        return;
      }
      setForgeGoal((now) => (now.trim() === goal ? "" : now));
      await refresh();
      const id = run.toolId;
      toast.success(run.summary || `The ${words.one} is installed.`, {
        ...(id ? { action: { label: "Open", onClick: () => onOpen(id) } } : {}),
      });
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : failed);
    }
  };

  return (
    <HudPanel title="Create and test" hint={`sandbox then owner approval — ${words.many} only`}>
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={forgeGoal}
              onChange={(event) => setForgeGoal(event.target.value)}
              placeholder={`Describe a new ${words.one} FRIDAY should write…`}
              aria-label={`What the new ${words.one} should do`}
              className="h-8 min-w-[16rem] flex-1 text-xs"
              disabled={forging}
              onKeyDown={(event) => {
                if (event.key === "Enter") void onForge();
              }}
            />
            {categories.length ? (
              <select
                aria-label={`Category of the new ${words.one}`}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                disabled={forging}
                className={SELECT_CLASS}
              >
                {[...new Set(["custom", ...categories])].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            ) : null}
            {pickRisk ? (
              <select
                aria-label={`Risk of the new ${words.one}`}
                title="FRIDAY may raise this after reading the code"
                value={risk}
                onChange={(event) => setRisk(event.target.value as Tier)}
                disabled={forging}
                className={SELECT_CLASS}
              >
                <option value="safe">Safe</option>
                <option value="write">Write</option>
                <option value="exec">Exec</option>
              </select>
            ) : null}
            <Button
              size="sm"
              className="h-8"
              disabled={!supported || forging || !forgeGoal.trim()}
              title={forgeGoal.trim() ? undefined : `Say first what the ${words.one} should do`}
              onClick={() => onForge()}
            >
              {forging ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Create {words.one}
            </Button>
          </div>
          {examples.length ? (
            <p className="flex flex-wrap items-center gap-1.5 text-note text-muted-foreground">
              For example
              {examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  disabled={forging}
                  className="friday-btn rounded-ctl border border-primary/25 px-1.5 py-0.5 text-note text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  onClick={() => setForgeGoal(example)}
                >
                  {example}
                </button>
              ))}
            </p>
          ) : null}
          <p className="text-note text-muted-foreground">
            {kind === "workflows"
              ? "FRIDAY checks every step first. A new workflow stays off until you turn it on."
              : words.part === words.unit
                ? `FRIDAY may raise the risk after reading what she wrote. ${aWord(words.one).replace(/^a/, "A")} that only reads turns on after the sandbox test; one that changes things waits for you.`
                : `FRIDAY may raise the risk after reading the code. Only safe ${words.parts} turn on after the sandbox test; the rest wait for you.`}
          </p>
          <ForgeProgress kind={kind} />
        </div>
        {children ? <div className="border-t border-primary/15 pt-3">{children}</div> : null}
      </div>
    </HudPanel>
  );
}
